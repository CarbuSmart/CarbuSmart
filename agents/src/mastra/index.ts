import { createHash } from 'node:crypto'
import { Mastra } from '@mastra/core/mastra'
import { RequestContext } from '@mastra/core/request-context'
import { registerApiRoute, SimpleAuth } from '@mastra/core/server'
import { MCPServer } from '@mastra/mcp'
import { agentAnalyse, agentStations, agentUnique, stockage, superviseur } from './agents'
import { tracerCout } from './lib/trace'
import { geocoderAdresse, lirePrevisions, prixTempsReel, requeteSql, stationsProches } from './tools'

/**
 * Serveur Mastra de CarbuSmart (architecture hybride : API publiques temps réel + PostgreSQL analytique optionnel).
 * - Protégé par un jeton partagé (MASTRA_API_TOKEN) lorsque NODE_ENV=production.
 * - Stockage mémoire (InMemoryStore) sans dépendance à MASTRA_DATABASE_URL.
 * - Construit avec `mastra build` SANS l'option --studio.
 */

const JETON = process.env.MASTRA_API_TOKEN
if (!JETON && process.env.NODE_ENV === 'production') throw new Error('MASTRA_API_TOKEN obligatoire en production')

/** Serveur MCP (bonus) : outils temps réel et analytiques en lecture seule. */
export const mcpCarbuSmart = new MCPServer({
  id: 'carbusmart-outils',
  name: 'CarbuSmart — outils prix carburants',
  version: '1.0.0',
  description: 'Stations temps réel (API officielles) et analyses/prévisions en lecture seule.',
  tools: { prixTempsReel, geocoderAdresse, stationsProches, requeteSql, lirePrevisions },
})

type Contexte = { utilisateur: string; entrepriseId: number | null; role: string }

const ROLES_GESTION = new Set(['gestionnaire', 'charge_clientele', 'admin'])

export function pseudonymiserId(id: string): string {
  const brut = (id ?? 'inconnu').trim()
  if (/^usr_[0-9a-f]{16}$/.test(brut)) return brut
  return 'usr_' + createHash('sha256').update(brut).digest('hex').slice(0, 16)
}

/** RBAC strict : un conducteur est limité à agentStations (jamais d'accès SQL analytique ou superviseur). */
export function agentPourRole(role: string, mode: 'multi' | 'unique'): 'superviseur' | 'agentUnique' | 'agentStations' {
  if (!ROLES_GESTION.has(role)) return 'agentStations'
  return mode === 'multi' ? 'superviseur' : 'agentUnique'
}

function contexte(c: any): Contexte {
  const e = Number(c.req.header('x-carbusmart-entreprise'))
  return {
    utilisateur: pseudonymiserId(c.req.header('x-carbusmart-utilisateur') ?? 'inconnu'),
    entrepriseId: Number.isInteger(e) && e > 0 ? e : null,
    role: c.req.header('x-carbusmart-role') ?? 'conducteur',
  }
}

function requestContext(ctx: Contexte) {
  const rc = new RequestContext()
  rc.set('utilisateur', ctx.utilisateur)
  rc.set('entreprise_id', ctx.entrepriseId)
  rc.set('role', ctx.role)
  return rc
}

/** Outils appelés pendant un run (supervision + sous-agents), pour la réponse API. */
export function outilsAppeles(resultat: any): string[] {
  const noms = new Set<string>()
  const visiter = (o: any, prof = 0) => {
    if (!o || prof > 6) return
    if (Array.isArray(o)) return o.forEach(x => visiter(x, prof + 1))
    if (typeof o === 'object') {
      if (typeof o.toolName === 'string') noms.add(o.toolName)
      if (o.payload && typeof o.payload.toolName === 'string') noms.add(o.payload.toolName)
      for (const k of ['steps', 'toolCalls', 'toolResults', 'subAgentToolResults', 'result', 'payload', 'output']) visiter(o[k], prof + 1)
    }
  }
  visiter(resultat)
  return [...noms]
}

const CHAT_TIMEOUT_MS = Number(process.env.CARBUSMART_TIMEOUT_MS ?? 45000)

function nettoyerMessageErreur(err: unknown): string {
  return String((err as Error)?.message ?? err ?? 'Erreur inconnue').replace(/gsk_[A-Za-z0-9_-]+/g, 'gsk_***')
}

export async function discuter(mode: 'multi' | 'unique', message: string, ctx: Contexte, threadId: string, m: Mastra) {
  const pseudo = pseudonymiserId(ctx.utilisateur)
  const agentId = agentPourRole(ctx.role, mode)
  const agent = m.getAgent(agentId)
  const t0 = Date.now()
  const ac = new AbortController()
  const timer = setTimeout(() => {
    console.error('[superviseur] timeout reached', { ts: new Date().toISOString(), timeoutMs: CHAT_TIMEOUT_MS, agent: agent.id })
    ac.abort(new Error("Délai d'attente dépassé"))
  }, CHAT_TIMEOUT_MS)

  console.log('[superviseur] start', { ts: new Date().toISOString(), agent: agent.id, mode, role: ctx.role })
  let r: any
  try {
    r = await agent.generate(message, {
      memory: { thread: threadId, resource: `${ctx.entrepriseId ?? 'routalis'}:${pseudo}` },
      requestContext: requestContext({ ...ctx, utilisateur: pseudo }),
      abortSignal: ac.signal,
    })
  } catch (err: any) {
    console.error('[superviseur] error', {
      ts: new Date().toISOString(),
      durationMs: Date.now() - t0,
      agent: agent.id,
      name: err?.name,
      code: err?.code,
      statusCode: err?.statusCode ?? err?.status,
      message: nettoyerMessageErreur(err),
    })
    throw err
  } finally {
    clearTimeout(timer)
  }

  const duree = Date.now() - t0
  const outils = outilsAppeles(r)
  console.log('[superviseur] end', {
    ts: new Date().toISOString(),
    durationMs: duree,
    agent: agent.id,
    finishReason: r?.finishReason,
    steps: r?.steps?.length ?? 0,
    outils,
  })

  if (ac.signal.aborted || r?.finishReason === 'aborted') {
    const errTimeout = new Error("Délai d'attente dépassé")
    console.error('[superviseur] aborted', { ts: new Date().toISOString(), durationMs: duree, finishReason: r?.finishReason })
    throw errTimeout
  }
  if (r?.error) {
    console.error('[superviseur] result error', {
      ts: new Date().toISOString(),
      durationMs: duree,
      name: r.error?.name,
      code: r.error?.code,
      statusCode: r.error?.statusCode ?? r.error?.status,
      message: nettoyerMessageErreur(r.error),
    })
    throw r.error
  }

  const u = r.totalUsage ?? r.usage ?? {}
  const cout = await tracerCout({
    agent: agent.id,
    runId: r.runId,
    utilisateur: pseudo,
    entrepriseId: ctx.entrepriseId ?? undefined,
    mode,
    entree: u.inputTokens,
    sortie: u.outputTokens,
    total: u.totalTokens,
    etapes: r.steps?.length,
    duree,
    finishReason: r.finishReason,
  })
  const texte =
    (r.text ?? '').trim() ||
    (r.finishReason === 'suspended'
      ? 'Action en attente de validation humaine.'
      : "Je n'ai pas pu finaliser la réponse. Précisez une ville, un département ou un carburant.")
  return {
    texte,
    enAttenteValidation: r.finishReason === 'suspended',
    runId: r.runId,
    outils,
    jetons: { entree: u.inputTokens ?? null, sortie: u.outputTokens ?? null, total: u.totalTokens ?? null },
    coutEur: cout,
    dureeMs: duree,
  }
}

const AGENTS_VALIDATION = ['superviseur', 'agentStations', 'agentAnalyse', 'agentUnique'] as const
const decisionsEnCours = new Set<string>()
const decisionsTraitees = new Set<string>()

export async function listerValidationsEnAttente(m: Mastra) {
  const actions: any[] = []
  for (const id of AGENTS_VALIDATION) {
    const agent = m.getAgent(id)
    const { runs } = await agent.listSuspendedRuns().catch(() => ({ runs: [] as any[] }))
    for (const run of runs) {
      for (const tc of run.toolCalls ?? []) {
        if (!tc.requiresApproval) continue
        actions.push({
          source: 'agent',
          id,
          runId: run.runId,
          toolCallId: tc.toolCallId,
          outil: tc.toolName,
          proposition: tc.args,
          depuis: run.suspendedAt,
          resource: run.resourceId,
        })
      }
    }
  }
  return actions
}

export async function traiterDecisionValidation(d: any, m: Mastra): Promise<{ status: number; body: Record<string, any> }> {
  const validePar = String(d?.validePar ?? '').slice(0, 100)
  if (!validePar) return { status: 400, body: { erreur: 'validePar obligatoire' } }

  const cle = `${d?.runId ?? ''}:${d?.toolCallId ?? ''}:${d?.id ?? ''}`
  if (!d?.runId || !d?.id) return { status: 400, body: { erreur: 'runId et id obligatoires' } }
  if (decisionsEnCours.has(cle) || decisionsTraitees.has(cle)) {
    return { status: 409, body: { erreur: 'Action déjà traitée ou en cours de validation' } }
  }

  decisionsEnCours.add(cle)
  try {
    if (d.source === 'agent') {
      if (!(AGENTS_VALIDATION as readonly string[]).includes(d.id)) {
        return { status: 404, body: { erreur: 'Agent inconnu' } }
      }
      const agent = m.getAgent(d.id)
      const r: any = d.approuve
        ? await agent.approveToolCallGenerate({ runId: d.runId, toolCallId: d.toolCallId })
        : await agent.declineToolCallGenerate({ runId: d.runId, toolCallId: d.toolCallId, reason: d.motif ?? 'Rejeté par un opérateur' })
      const brut = (r.toolResults ?? []).map((t: any) => t.payload?.result ?? t.result).find((x: any) => x?.statut === 'validee')
      const publication = d.approuve && brut
        ? { ...brut, ...(d.contenuModifie ? { contenu: String(d.contenuModifie) } : {}) }
        : null
      decisionsTraitees.add(cle)
      return { status: 200, body: { ok: true, approuve: !!d.approuve, publication, texte: r.text } }
    }
    if (d.source === 'workflow') {
      return { status: 404, body: { erreur: 'Workflows désactivés sur cette instance' } }
    }
    return { status: 400, body: { erreur: 'source inconnue' } }
  } finally {
    decisionsEnCours.delete(cle)
  }
}

export const mastra = new Mastra({
  agents: { superviseur, agentStations, agentAnalyse, agentUnique },
  storage: stockage,
  mcpServers: { mcpCarbuSmart },
  server: {
    port: Number(process.env.PORT ?? 4111),
    host: process.env.HOST ?? '0.0.0.0',
    ...(JETON ? { auth: new SimpleAuth({ tokens: { [JETON]: { id: 'plateforme', role: 'service' } } }) } : {}),
    apiRoutes: [
      registerApiRoute('/carbusmart/sante', {
        method: 'GET',
        requiresAuth: false,
        handler: async c => c.json({ ok: true }),
      }),

      registerApiRoute('/carbusmart/validations', {
        method: 'GET',
        handler: async c => c.json({ actions: await listerValidationsEnAttente(c.get('mastra')) }),
      }),

      registerApiRoute('/carbusmart/validations/decision', {
        method: 'POST',
        handler: async c => {
          const d = await c.req.json().catch(() => ({}))
          const res = await traiterDecisionValidation(d, c.get('mastra'))
          return c.json(res.body, res.status as any)
        },
      }),

      // Espace de discussion : agent superviseur (ou agent unique pour la comparaison)
      registerApiRoute('/carbusmart/chat', {
        method: 'POST',
        handler: async c => {
          const tChat = Date.now()
          const corps = await c.req.json().catch(err => {
            console.error('[chat] JSON invalide:', { ts: new Date().toISOString(), message: nettoyerMessageErreur(err) })
            return {}
          })
          const message = String(corps.message ?? '').slice(0, 2000)
          if (!message.trim()) return c.json({ erreur: 'message vide' }, 400)
          const mode = corps.mode === 'unique' ? 'unique' : 'multi'
          const ctx = contexte(c)
          const rawThread = String(corps.threadId ?? `${ctx.utilisateur}-defaut`).slice(0, 100)
          const threadId = rawThread.startsWith(ctx.utilisateur) ? rawThread : `${ctx.utilisateur}-${rawThread}`.slice(0, 100)
          console.log('[chat] start', { ts: new Date().toISOString(), mode, role: ctx.role, msgLen: message.length })
          try {
            const res = await discuter(mode, message, ctx, threadId, c.get('mastra'))
            console.log('[chat] end', { ts: new Date().toISOString(), durationMs: Date.now() - tChat, status: 200, outils: res.outils })
            return c.json(res)
          } catch (e: any) {
            const durationMs = Date.now() - tChat
            const brut = nettoyerMessageErreur(e)
            console.error('[chat] error', {
              ts: new Date().toISOString(),
              durationMs,
              name: e?.name,
              code: e?.code,
              statusCode: e?.statusCode ?? e?.status,
              message: brut,
            })
            const estQuota = e?.statusCode === 429 || e?.status === 429 || /429|rate limit|tokens per minute|TPM/i.test(brut)
            const estTimeout = /abort|timeout|délai|etimedout/i.test(brut)
            const status = estQuota ? 429 : 503
            const erreur = estQuota
              ? "Le modèle d'IA atteint momentanément sa limite de requêtes. Veuillez réessayer dans quelques secondes."
              : estTimeout
                ? 'La recherche a pris trop de temps. Reformulez plus simplement ou précisez une ville / un carburant.'
                : "L'assistant n'a pas pu répondre pour le moment."
            console.log('[chat] end', { ts: new Date().toISOString(), durationMs, status, fallback: true })
            return c.json({ erreur, texte: erreur, enAttenteValidation: false, outils: [], fallback: true }, status)
          }
        },
      }),
    ],
  },
})
