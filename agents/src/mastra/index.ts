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
  const cout = await tracerCout({
    agent: agent.id,
    runId: r.runId,
    utilisateur: ctx.utilisateur,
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
    outils: outilsAppeles(r),
    jetons: { entree: u.inputTokens ?? null, sortie: u.outputTokens ?? null, total: u.totalTokens ?? null },
    coutEur: cout,
    dureeMs: duree,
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

      // Espace de discussion : agent superviseur (ou agent unique pour la comparaison)
      registerApiRoute('/carbusmart/chat', {
        method: 'POST',
        handler: async c => {
          const corps = await c.req.json().catch(err => {
            console.error('[carbusmart/chat] JSON invalide:', err)
            return {}
          })
          const message = String(corps.message ?? '').slice(0, 2000)
          if (!message.trim()) return c.json({ erreur: 'message vide' }, 400)
          const mode = corps.mode === 'unique' ? 'unique' : 'multi'
          const ctx = contexte(c)
          const threadId = String(corps.threadId ?? `${ctx.utilisateur}-defaut`).slice(0, 100)
          try {
            return c.json(await discuter(mode, message, ctx, threadId, c.get('mastra')))
          } catch (e) {
            console.error('[carbusmart/chat] Erreur execution agent:', e)
            const brut = nettoyerMessageErreur(e)
            const estQuota = /429|rate limit|tokens per minute|TPM/i.test(brut)
            const estTimeout = /abort|timeout|délai|etimedout/i.test(brut)
            const erreur = estQuota
              ? "Le modèle d'IA atteint momentanément sa limite de requêtes. Veuillez réessayer dans quelques secondes."
              : estTimeout
                ? 'La recherche a pris trop de temps. Reformulez plus simplement ou précisez une ville / un carburant.'
                : "L'assistant n'a pas pu répondre pour le moment."
            return c.json({ erreur, texte: erreur, enAttenteValidation: false, outils: [], fallback: true }, estQuota ? 429 : 503)
          }
        },
      }),
    ],
  },
})
