import { createGroq } from '@ai-sdk/groq'
import { Agent } from '@mastra/core/agent'
import { InMemoryStore } from '@mastra/core/storage'
import { Memory } from '@mastra/memory'
import { geocoderAdresse, lirePrevisions, prixTempsReel, requeteSql, stationsProches, tousLesOutils } from '../tools'

function nettoyerErreurGroq(err: unknown): string {
  return String((err as Error)?.message ?? err ?? 'Erreur inconnue').replace(/gsk_[A-Za-z0-9_-]+/g, 'gsk_***')
}

function creerFetchGroqJournalise(): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const t0 = Date.now()
    try {
      const res = await fetch(input, init)
      const ms = Date.now() - t0
      if (!res.ok) {
        const clone = res.clone()
        const body = await clone.text().catch(() => '')
        console.error('[groq] HTTP error', {
          ts: new Date().toISOString(),
          status: res.status,
          durationMs: ms,
          retryAfter: res.headers.get('retry-after'),
          remainingTokens: res.headers.get('x-ratelimit-remaining-tokens'),
          body: nettoyerErreurGroq(body).slice(0, 300),
          url: url.split('?')[0],
        })
      } else {
        console.log('[groq] OK', {
          ts: new Date().toISOString(),
          status: res.status,
          durationMs: ms,
          remainingTokens: res.headers.get('x-ratelimit-remaining-tokens'),
        })
      }
      return res
    } catch (err: any) {
      console.error('[groq] fetch error', {
        ts: new Date().toISOString(),
        durationMs: Date.now() - t0,
        name: err?.name,
        code: err?.code,
        message: nettoyerErreurGroq(err),
      })
      throw err
    }
  }
}

function resoudreModeleGroq() {
  const groqApiKey = process.env.GROQ_API_KEY?.trim()
  const groqModel = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b'

  if (!groqApiKey) {
    throw new Error('GROQ_API_KEY est manquante ou vide : veuillez renseigner votre clé API Groq.')
  }

  const groq = createGroq({ apiKey: groqApiKey, fetch: creerFetchGroqJournalise() })
  return groq(groqModel.replace(/^groq\//, ''))
}

/** Modèle LLM configuré dynamiquement via GROQ_MODEL (défaut openai/gpt-oss-120b) et GROQ_API_KEY (ou mock pour les tests). */
export const MODELE: any = process.env.CARBUSMART_MODEL === 'mock'
  ? (await import('@mastra/core/test-utils/llm-mock')).createMockModel({ mockText: 'Réponse simulée pour les tests.', version: 'v2' })
  : () => resoudreModeleGroq()

export const stockage = new InMemoryStore()

const memoire = () => new Memory({ storage: stockage, options: { lastMessages: 4 } })

const REGLES = `
Règles :
- Réponds en français, court, uniquement avec les chiffres (€/L), adresses et dates des outils (ignore prix <= 0 ou > 5 €/L).
- Pour une réponse issue de la table prix (requete-sql), précise toujours qu'il s'agit des données historiques S1 2026 (jusqu'au 30/06/2026).
- N'invente jamais un chiffre. Si un outil échoue ou renvoie disponible: false, dis-le brièvement sans réessayer en boucle.`

export const agentStations = new Agent({
  id: 'agent-stations',
  name: 'Agent de recherche de stations',
  description: "Stations temps réel autour d'une ville, adresse ou code postal, ou prix d'un id_pdv.",
  instructions: `Recherche temps réel (API officielles) :
- Ville/adresse/CP : geocoder-adresse puis stations-proches (rayon 10 km, max 3 stations : prix, adresse, ville, distance, date).
- Station précise (id_pdv) : prix-temps-reel.${REGLES}`,
  model: MODELE,
  maxRetries: 0,
  tools: { geocoderAdresse, stationsProches, prixTempsReel },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

export const agentAnalyse = new Agent({
  id: 'agent-analyse',
  name: "Agent d'analyse des prix",
  description: 'Classements/comparaisons par département, station la moins chère d’un département, tendances S1 2026 et prévisions J+7 (PostgreSQL).',
  instructions: `Analyse PostgreSQL datacarbu (S1 2026 jusqu'au 2026-06-30). Pour éviter tout timeout sur prix (2,7 M lignes), filtre TOUJOURS p.carburant_id, p.date_maj >= '2026-06-23' (fin S1 2026) et p.prix_carburant > 0 AND p.prix_carburant <= 5.
Patterns SQL rapides (requete-sql, limite 5) :
- Top 5 départements les moins chers (ex. SP98=6, Gazole=1) :
  SELECT d.id_departement, d.departement, round(avg(p.prix_carburant),3) AS prix_moyen FROM prix p JOIN station s ON s.id_pdv=p.id_pdv JOIN commune co ON co.id_commune=s.id_commune JOIN arrondissement a ON a.id_arrondissement=co.id_arrondissement JOIN departement d ON d.id_departement=a.id_departement WHERE p.carburant_id=6 AND p.date_maj>='2026-06-23' AND p.prix_carburant>0 AND p.prix_carburant<=5 GROUP BY d.id_departement, d.departement ORDER BY prix_moyen ASC
- Station la moins chère dans un département (ex. '83' Var) :
  SELECT s.id_pdv, s.adresse, co.ville, p.prix_carburant AS prix, p.date_maj FROM prix p JOIN station s ON s.id_pdv=p.id_pdv JOIN commune co ON co.id_commune=s.id_commune JOIN arrondissement a ON a.id_arrondissement=co.id_arrondissement WHERE p.carburant_id=1 AND a.id_departement='83' AND p.date_maj>='2026-06-23' AND p.prix_carburant>0 AND p.prix_carburant<=5 ORDER BY p.prix_carburant ASC, p.date_maj DESC
- Évolution mensuelle :
  SELECT date_trunc('month',p.date_maj)::date AS mois, round(avg(p.prix_carburant),3) AS prix_moyen FROM prix p WHERE p.carburant_id=1 AND p.date_maj>='2026-01-01' AND p.date_maj<'2026-07-01' AND p.prix_carburant>0 AND p.prix_carburant<=5 GROUP BY 1 ORDER BY 1
- Prévisions J+7 (Gazole et E10 en métropole uniquement) : lire-previsions (code '83' ou nom 'Var').${REGLES}`,
  model: MODELE,
  maxRetries: 0,
  tools: { requeteSql, lirePrevisions },
  memory: memoire(),
  defaultOptions: { maxSteps: 3 },
})

export const superviseur = new Agent({
  id: 'superviseur',
  name: 'Agent superviseur CarbuSmart',
  description: 'Route entre agent-stations (ville/adresse temps réel), agent-analyse (département/SQL/prévisions) et calcul direct flotte.',
  instructions: `Superviseur CarbuSmart. Traite chaque question en relançant l'outil adapté sans jamais recopier une ancienne erreur de l'historique :
- Ville, adresse, code postal ou proximité (« près de », « autour de ») → délègue en 1 appel à agent-stations.
- Département, région, classement national ou zone large (« dans le Var », « quel département », « en France » — même pour trouver une station), historique S1 2026 ou prévisions J+7 → délègue en 1 appel à agent-analyse.
- Économies flotte (N véhicules) → calcule directement (1 800 L/an/véhicule, baisse 31 % → 5 % autoroute, écart ~0,18 €/L si non fourni ; précise que c'est une estimation).
- Si lieu ou carburant manque, pose une seule question courte.${REGLES}`,
  model: MODELE,
  maxRetries: 0,
  agents: { agentStations, agentAnalyse },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

/** Agent unique avec tous les outils actifs (point de comparaison). */
export const agentUnique = new Agent({
  id: 'agent-unique',
  name: 'Agent unique (comparaison)',
  description: 'Agent direct disposant des outils temps réel et analytiques.',
  instructions: `Tu réponds avec geocoder-adresse, stations-proches, prix-temps-reel (temps réel), requete-sql et lire-previsions (PostgreSQL). Si un outil renvoie disponible: false, explique-le brièvement sans inventer de chiffre.${REGLES}`,
  model: MODELE,
  maxRetries: 0,
  tools: tousLesOutils,
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})
