import { Mastra } from '@mastra/core/mastra'
import { RequestContext } from '@mastra/core/request-context'
import { registerApiRoute, SimpleAuth } from '@mastra/core/server'
import { MCPServer } from '@mastra/mcp'
import { agentAccompagnement, agentAnalyse, agentStations, agentUnique, stockage, superviseur } from './agents'
import { initialiserTraces, tracerCout } from './lib/trace'
import { geocoderAdresse, lirePrevisions, prixTempsReel, requeteSql, stationsProches } from './tools'
import { rapportHebdo, surveillanceCollecte } from './workflows'

/**
 * Serveur Mastra de CarbuSmart.
 * - Joignable uniquement depuis le réseau privé Docker de Coolify (aucun domaine public), et protégé par un jeton
 *   partagé avec l'API de la plateforme (MASTRA_API_TOKEN).
 * - Construit avec `mastra build` SANS l'option --studio : Mastra Studio n'est jamais servi en production.
 */

const JETON = process.env.MASTRA_API_TOKEN
if (!JETON && process.env.NODE_ENV === 'production') throw new Error('MASTRA_API_TOKEN obligatoire en production')

/** Serveur MCP (bonus) : outils en lecture seule pour les autres assistants IA de Routalis. Pas d'outil d'écriture ni d'alerte. */
export const mcpCarbuSmart = new MCPServer({
  id: 'carbusmart-outils',
  name: 'CarbuSmart — outils prix carburants',
  version: '1.0.0',
  description: 'Prix des carburants, stations proches, prévisions J+7 (lecture seule).',
  tools: { requeteSql, prixTempsReel, geocoderAdresse, stationsProches, lirePrevisions },
})

type Contexte = { utilisateur: string; entrepriseId: number | null; role: string }

/** L'API de la plateforme transmet l'identité vérifiée par Keycloak dans ces en-têtes (jamais le navigateur). */
function contexte(c: any): Contexte {
  const e = Number(c.req.header('x-carbusmart-entreprise'))
  return {
    utilisateur: c.req.header('x-carbusmart-utilisateur') ?? 'inconnu',
    entrepriseId: Number.isInteger(e) && e > 0 ? e : null,
    role: c.req.header('x-carbusmart-role') ?? 'client',
  }
}

function requestContext(ctx: Contexte) {
  const rc = new RequestContext()
  rc.set('utilisateur', ctx.utilisateur)
  rc.set('entreprise_id', ctx.entrepriseId)
  rc.set('role', ctx.role)
  return rc
}

/** Outils appelés pendant un run (supervision + sous-agents), pour la trace et l'évaluation. */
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
  const agent = m.getAgent(mode === 'multi' ? 'superviseur' : 'agentUnique')
  const t0 = Date.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error("Délai d'attente dépassé")), CHAT_TIMEOUT_MS)
  let r: any
  try {
    r = await agent.generate(message, {
      memory: { thread: threadId, resource: `${ctx.entrepriseId ?? 'routalis'}:${ctx.utilisateur}` },
      requestContext: requestContext(ctx),
      abortSignal: ac.signal,
    })
  } finally {
    clearTimeout(timer)
  }
  const duree = Date.now() - t0
  const u = r.totalUsage ?? r.usage ?? {}
  const cout = await tracerCout({ agent: agent.id, runId: r.runId, utilisateur: ctx.utilisateur, entrepriseId: ctx.entrepriseId ?? undefined,
    mode, entree: u.inputTokens, sortie: u.outputTokens, total: u.totalTokens, etapes: r.steps?.length, duree, finishReason: r.finishReason })
  return {
    texte: r.text ?? '',
    enAttenteValidation: r.finishReason === 'suspended',
    runId: r.runId,
    outils: outilsAppeles(r),
    jetons: { entree: u.inputTokens ?? null, sortie: u.outputTokens ?? null, total: u.totalTokens ?? null },
    coutEur: cout,
    dureeMs: duree,
  }
}

const WORKFLOWS = ['rapportHebdo', 'surveillanceCollecte'] as const

export const mastra = new Mastra({
  agents: { superviseur, agentStations, agentAnalyse, agentAccompagnement, agentUnique },
  workflows: { rapportHebdo, surveillanceCollecte },
  ...(stockage ? { storage: stockage } : {}),
  mcpServers: { mcpCarbuSmart },
  server: {
    port: Number(process.env.PORT ?? 4111),
    host: process.env.HOST ?? '0.0.0.0',
    ...(JETON ? { auth: new SimpleAuth({ tokens: { [JETON]: { id: 'plateforme', role: 'service' } } }) } : {}),
    apiRoutes: [
      registerApiRoute('/carbusmart/sante', {
        method: 'GET', requiresAuth: false,
        handler: async c => c.json({ ok: true }),
      }),

      // Espace de discussion : agent superviseur (ou agent unique pour la comparaison)
      registerApiRoute('/carbusmart/chat', {
        method: 'POST',
        handler: async c => {
          const corps = await c.req.json().catch(() => ({}))
          const message = String(corps.message ?? '').slice(0, 2000)
          if (!message.trim()) return c.json({ erreur: 'message vide' }, 400)
          const mode = corps.mode === 'unique' ? 'unique' : 'multi'
          const ctx = contexte(c)
          const threadId = String(corps.threadId ?? `${ctx.utilisateur}-defaut`).slice(0, 100)
          try {
            return c.json(await discuter(mode, message, ctx, threadId, c.get('mastra')))
          } catch (e) {
            const brut = nettoyerMessageErreur(e)
            const estQuota = /429|rate limit|tokens per minute|TPM/i.test(brut)
            const estTimeout = /abort|timeout|délai|etimedout/i.test(brut)
            const erreur = estQuota
              ? "Le modèle d'IA atteint momentanément sa limite de requêtes. Veuillez réessayer dans quelques secondes."
              : estTimeout
                ? "La recherche a pris trop de temps. Reformulez plus simplement ou précisez une ville / un carburant."
                : "L'assistant n'a pas pu répondre pour le moment."
            return c.json({ erreur, texte: erreur, enAttenteValidation: false, outils: [], fallback: true }, estQuota ? 429 : 503)
          }
        },
      }),

      // Écran de validation : toutes les actions proposées par les agents et les workflows, en attente
      registerApiRoute('/carbusmart/validations', {
        method: 'GET',
        handler: async c => {
          const m = c.get('mastra')
          const actions: any[] = []
          for (const id of ['superviseur', 'agentAccompagnement', 'agentUnique'] as const) {
            const { runs } = await m.getAgent(id).listSuspendedRuns().catch(() => ({ runs: [] as any[] }))
            for (const run of runs) for (const tc of run.toolCalls) {
              if (!tc.requiresApproval) continue
              actions.push({ source: 'agent', id, runId: run.runId, toolCallId: tc.toolCallId, outil: tc.toolName,
                             proposition: tc.args, depuis: run.suspendedAt, resource: run.resourceId })
            }
          }
          for (const id of WORKFLOWS) {
            const wf = m.getWorkflow(id)
            const { runs } = await wf.listWorkflowRuns({ status: 'suspended' }).catch(() => ({ runs: [] as any[] }))
            for (const run of runs) {
              const snap = typeof run.snapshot === 'string' ? JSON.parse(run.snapshot) : run.snapshot
              const etape = Object.entries<any>(snap?.context ?? {}).find(([, v]) => v?.status === 'suspended')
              const charge = etape?.[1]?.suspendPayload ?? {}
              const chemin: string[] = charge.__workflow_meta?.path ?? []
              // Étape imbriquée (sous-workflow) : le chemin complet est nécessaire pour reprendre
              const cible = etape ? (chemin.length && chemin[0] !== etape[0] ? [etape[0], ...chemin] : etape[0]) : undefined
              const { __workflow_meta, ...proposition } = charge
              actions.push({ source: 'workflow', id, runId: run.runId, etape: cible, proposition, depuis: run.updatedAt })
            }
          }
          return c.json({ actions })
        },
      }),

      // Décision humaine : approuver ou rejeter (seule voie pour débloquer une action)
      registerApiRoute('/carbusmart/validations/decision', {
        method: 'POST',
        handler: async c => {
          const d = await c.req.json()
          const m = c.get('mastra')
          const validePar = String(d.validePar ?? '').slice(0, 100)
          if (!validePar) return c.json({ erreur: 'validePar obligatoire' }, 400)
          if (d.source === 'agent') {
            const agent = m.getAgent(d.id)
            const r: any = d.approuve
              ? await agent.approveToolCallGenerate({ runId: d.runId, toolCallId: d.toolCallId })
              : await agent.declineToolCallGenerate({ runId: d.runId, toolCallId: d.toolCallId, reason: d.motif ?? 'Rejeté par un opérateur' })
            const resultat = (r.toolResults ?? []).map((t: any) => t.payload?.result ?? t.result).find((x: any) => x?.statut === 'validee')
            return c.json({ ok: true, approuve: !!d.approuve, publication: d.approuve ? resultat ?? null : null, texte: r.text })
          }
          if (d.source === 'workflow' && (WORKFLOWS as readonly string[]).includes(d.id)) {
            const run = await m.getWorkflow(d.id).createRun({ runId: d.runId })
            const r: any = await run.resume({ step: d.etape ?? 'validation-humaine',
              resumeData: { approuve: !!d.approuve, validePar, contenuModifie: d.contenuModifie, motif: d.motif } })
            const sortie = r.result ?? null
            return c.json({ ok: r.status === 'success', approuve: !!d.approuve, statut: r.status,
                            publication: d.approuve && sortie?.statut === 'pret_a_publier' ? sortie : null })
          }
          return c.json({ erreur: 'source inconnue' }, 400)
        },
      }),

      // Démarrage des workflows (planifiés par Coolify via l'API, ou à la demande d'un opérateur)
      registerApiRoute('/carbusmart/workflows/:id/demarrer', {
        method: 'POST',
        handler: async c => {
          const id = c.req.param('id')
          if (!(WORKFLOWS as readonly string[]).includes(id)) return c.json({ erreur: 'workflow inconnu' }, 404)
          const corps = await c.req.json().catch(() => ({}))
          const run = await c.get('mastra').getWorkflow(id).createRun()
          const r: any = await run.start({ inputData: corps })
          return c.json({ runId: run.runId, statut: r.status, erreur: r.error?.message })
        },
      }),
    ],
  },
})

initialiserTraces().catch(e => console.warn('[trace] initialisation impossible', e.message))
