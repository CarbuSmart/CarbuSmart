/** Initialisation conservée en no-op (aucune base de données utilisée). */
export async function initialiserTraces(): Promise<void> {}

type Contexte = { requestContext?: { get(k: string): unknown }; agent?: { agentId?: string }; runId?: string; agentName?: string }

/** Journalisation mémoire/console des appels d'outils (sans base PostgreSQL). */
export async function tracerOutil(
  outil: string,
  _entree: unknown,
  _ctx: Contexte | undefined,
  statut: 'ok' | 'erreur' | 'refuse',
  duree: number,
  erreur?: string,
): Promise<void> {
  if (statut !== 'ok') {
    console.error(`[outil:${outil}] statut=${statut} dureeMs=${duree} erreur=${erreur ?? 'inconnue'}`)
  }
}

const PRIX_ENTREE = Number(process.env.PRIX_EUR_MILLION_ENTREE ?? '0.1')
const PRIX_SORTIE = Number(process.env.PRIX_EUR_MILLION_SORTIE ?? '0.3')

export function coutEur(entree = 0, sortie = 0): number {
  return (entree * PRIX_ENTREE + sortie * PRIX_SORTIE) / 1e6
}

export async function tracerCout(v: {
  agent: string
  runId?: string
  utilisateur?: string
  entrepriseId?: number
  mode: string
  entree?: number
  sortie?: number
  total?: number
  etapes?: number
  duree: number
  finishReason?: string
}): Promise<number> {
  return coutEur(v.entree, v.sortie)
}

/** Enveloppe une fonction d'outil pour tracer durée, statut et erreur en console. */
export function trace<I, O>(outil: string, fn: (entree: I, ctx: any) => Promise<O>) {
  return async (entree: I, ctx: any): Promise<O> => {
    const t0 = Date.now()
    try {
      const sortie = await fn(entree, ctx)
      await tracerOutil(outil, entree, ctx, 'ok', Date.now() - t0)
      return sortie
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e)
      console.error(`[outil:${outil}] exception:`, e)
      await tracerOutil(outil, entree, ctx, 'erreur', Date.now() - t0, msg)
      throw e
    }
  }
}
