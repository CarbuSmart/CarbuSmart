import { traces } from './db'

/** Crée les tables de traçabilité (schéma mastra) si besoin. */
export async function initialiserTraces() {
  if (!process.env.MASTRA_DATABASE_URL) return
  await traces.query(`
    CREATE TABLE IF NOT EXISTS mastra.journal_outil (
      id BIGSERIAL PRIMARY KEY, appele_le TIMESTAMPTZ NOT NULL DEFAULT now(),
      outil TEXT NOT NULL, agent TEXT, run_id TEXT, utilisateur TEXT, entreprise_id INT,
      entree JSONB, statut TEXT NOT NULL, duree_ms INT, erreur TEXT, lignes INT);
    CREATE TABLE IF NOT EXISTS mastra.cout_appel (
      id BIGSERIAL PRIMARY KEY, appele_le TIMESTAMPTZ NOT NULL DEFAULT now(),
      agent TEXT NOT NULL, run_id TEXT, utilisateur TEXT, entreprise_id INT, mode TEXT,
      jetons_entree INT, jetons_sortie INT, jetons_total INT, cout_eur NUMERIC(10,6), etapes INT, duree_ms INT,
      finish_reason TEXT);`)
}

type Contexte = { requestContext?: { get(k: string): unknown }; agent?: { agentId?: string }; runId?: string; agentName?: string }

/** Enregistre chaque appel d'outil (garde-fou : traçabilité). Ne bloque jamais l'outil si la trace échoue. */
export async function tracerOutil(outil: string, entree: unknown, ctx: Contexte | undefined, statut: 'ok' | 'erreur' | 'refuse',
                                   duree: number, erreur?: string, lignes?: number) {
  if (!process.env.MASTRA_DATABASE_URL) return
  const rc = ctx?.requestContext
  try {
    await traces.query(
      `INSERT INTO mastra.journal_outil (outil, agent, run_id, utilisateur, entreprise_id, entree, statut, duree_ms, erreur, lignes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [outil, (ctx as any)?.agent?.agentId ?? null, (ctx as any)?.agent?.runId ?? ctx?.runId ?? null,
       (rc?.get('utilisateur') as string) ?? null, (rc?.get('entreprise_id') as number) ?? null,
       JSON.stringify(entree ?? null), statut, duree, erreur ?? null, lignes ?? null])
  } catch (e) {
    console.warn('[trace] journal_outil indisponible', (e as Error).message)
  }
}

/** Prix en euros par million de jetons (Mistral Small) : à ajuster sur la grille tarifaire en vigueur. */
const PRIX_ENTREE = Number(process.env.PRIX_EUR_MILLION_ENTREE ?? '0.1')
const PRIX_SORTIE = Number(process.env.PRIX_EUR_MILLION_SORTIE ?? '0.3')

export function coutEur(entree = 0, sortie = 0) {
  return (entree * PRIX_ENTREE + sortie * PRIX_SORTIE) / 1e6
}

export async function tracerCout(v: { agent: string; runId?: string; utilisateur?: string; entrepriseId?: number; mode: string;
  entree?: number; sortie?: number; total?: number; etapes?: number; duree: number; finishReason?: string }) {
  const cout = coutEur(v.entree, v.sortie)
  if (process.env.MASTRA_DATABASE_URL) {
    await traces.query(
      `INSERT INTO mastra.cout_appel (agent, run_id, utilisateur, entreprise_id, mode, jetons_entree, jetons_sortie, jetons_total,
         cout_eur, etapes, duree_ms, finish_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [v.agent, v.runId ?? null, v.utilisateur ?? null, v.entrepriseId ?? null, v.mode, v.entree ?? null, v.sortie ?? null,
       v.total ?? null, cout, v.etapes ?? null, v.duree, v.finishReason ?? null]).catch(e => console.warn('[trace] cout_appel', e.message))
  }
  return cout
}

/** Enveloppe une fonction d'outil pour tracer durée, statut et erreur. */
export function trace<I, O>(outil: string, fn: (entree: I, ctx: any) => Promise<O>) {
  return async (entree: I, ctx: any): Promise<O> => {
    const t0 = Date.now()
    try {
      const sortie = await fn(entree, ctx)
      const lignes = Array.isArray((sortie as any)?.lignes) ? (sortie as any).lignes.length
        : Array.isArray((sortie as any)?.stations) ? (sortie as any).stations.length : undefined
      await tracerOutil(outil, entree, ctx, 'ok', Date.now() - t0, undefined, lignes)
      return sortie
    } catch (e) {
      const refus = (e as Error).name === 'RequeteRefusee' || (e as any) instanceof Error && /autorisé|interdit|client/.test((e as Error).message)
      await tracerOutil(outil, entree, ctx, refus ? 'refuse' : 'erreur', Date.now() - t0, (e as Error).message)
      throw e
    }
  }
}

/**
 * Plafond de dépense quotidien du modèle de langage (durcissement, recette décembre 2026).
 * COUT_MAX_JOUR_EUR (défaut 2 €) : au-delà, l'assistant refuse les nouvelles questions jusqu'à minuit (heure de Paris).
 * Sans base de traces, on ne peut pas compter : on laisse passer et l'API garde sa limite par utilisateur.
 */
export async function depenseDuJour(): Promise<number> {
  if (!process.env.MASTRA_DATABASE_URL) return 0
  const r = await traces.query(
    `SELECT coalesce(sum(cout_eur), 0)::float AS total FROM mastra.cout_appel
      WHERE appele_le >= date_trunc('day', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris'`)
  return Number(r.rows[0]?.total ?? 0)
}

export function plafondJour(): number {
  const v = Number(process.env.COUT_MAX_JOUR_EUR ?? '2')
  return Number.isFinite(v) && v > 0 ? v : 2
}

export async function budgetAtteint(): Promise<{ atteint: boolean; depense: number; plafond: number }> {
  const plafond = plafondJour()
  const depense = await depenseDuJour().catch(() => 0)
  return { atteint: depense >= plafond, depense, plafond }
}
