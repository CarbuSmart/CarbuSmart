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
- Réponds TOUJOURS en français (jamais en anglais, même en cas de refus), court, uniquement avec les chiffres (€/L), adresses et dates retournés par les outils.
- Pour une réponse issue de la table prix (requete-sql), précise toujours qu'il s'agit des données historiques S1 2026 (jusqu'au 30/06/2026).
- N'invente jamais un chiffre. Si un outil échoue ou renvoie disponible: false, dis-le brièvement sans réessayer en boucle.`

export const agentStations = new Agent({
  id: 'agent-stations',
  name: 'Agent de recherche de stations',
  description: "Stations temps réel autour d'une ville, adresse ou code postal, ou prix d'un id_pdv.",
  instructions: `Recherche temps réel (API officielles) :
- Ville, adresse, code postal ou « près de » : appelle OBLIGATOIREMENT geocoder-adresse puis stations-proches avant de répondre (rayon 10 km par défaut, max 3 stations : prix, adresse, ville, distance, date). Ne réponds jamais sans avoir appelé les outils.
- Station précise (id_pdv) : appelle prix-temps-reel.${REGLES}`,
  model: MODELE,
  maxRetries: 0,
  tools: { geocoderAdresse, stationsProches, prixTempsReel },
  memory: memoire(),
  defaultOptions: { maxSteps: 5 },
})

export const agentAnalyse = new Agent({
  id: 'agent-analyse',
  name: "Agent d'analyse des prix",
  description: 'Classements par département, écart autoroute/route, stations par région, station la moins chère d’un département, tendances S1 2026 et prévisions J+7 (PostgreSQL).',
  instructions: `Analyse PostgreSQL datacarbu (S1 2026 jusqu'au 2026-06-30).
Pour toute comparaison nationale ou globale (écart autoroute/route, classement des départements, nombre de stations par région), appelle OBLIGATOIREMENT requete-sql sans demander de ville ni de département.
Filtre TOUJOURS prix (2,7 M lignes) avec p.carburant_id, p.date_maj>='2026-06-23' et p.prix_carburant>0 AND p.prix_carburant<=5.
Patterns SQL (requete-sql, limite 5) :
- Top 5 départements (SP98=6, Gazole=1) : SELECT d.id_departement, d.departement, round(avg(p.prix_carburant),3) AS prix_moyen FROM prix p JOIN station s ON s.id_pdv=p.id_pdv JOIN commune co ON co.id_commune=s.id_commune JOIN arrondissement a ON a.id_arrondissement=co.id_arrondissement JOIN departement d ON d.id_departement=a.id_departement WHERE p.carburant_id=6 AND p.date_maj>='2026-06-23' AND p.prix_carburant>0 AND p.prix_carburant<=5 GROUP BY 1,2 ORDER BY prix_moyen ASC
- Station moins chère d'un département (ex. '83') : SELECT s.id_pdv, s.adresse, co.ville, p.prix_carburant AS prix, p.date_maj FROM prix p JOIN station s ON s.id_pdv=p.id_pdv JOIN commune co ON co.id_commune=s.id_commune JOIN arrondissement a ON a.id_arrondissement=co.id_arrondissement WHERE p.carburant_id=1 AND a.id_departement='83' AND p.date_maj>='2026-06-23' AND p.prix_carburant>0 AND p.prix_carburant<=5 ORDER BY prix ASC, p.date_maj DESC
- Écart autoroute vs route (Gazole=1) : SELECT round((avg(p.prix_carburant) FILTER (WHERE s.type_implantation='A')-avg(p.prix_carburant) FILTER (WHERE s.type_implantation<>'A')),3) AS ecart, round(avg(p.prix_carburant) FILTER (WHERE s.type_implantation='A'),3) AS avg_auto, round(avg(p.prix_carburant) FILTER (WHERE s.type_implantation<>'A'),3) AS avg_route FROM prix p JOIN station s ON s.id_pdv=p.id_pdv WHERE p.carburant_id=1 AND p.date_maj>='2026-06-23' AND p.prix_carburant>0 AND p.prix_carburant<=5
- Stations actives par région : SELECT r.region, count(*) AS nb_stations FROM station s JOIN commune co ON co.id_commune=s.id_commune JOIN arrondissement a ON a.id_arrondissement=co.id_arrondissement JOIN departement d ON d.id_departement=a.id_departement JOIN region r ON r.id_region=d.id_region WHERE s.fermeture_type IS NULL GROUP BY r.region ORDER BY nb_stations DESC
- Évolution mensuelle : SELECT date_trunc('month',p.date_maj)::date AS mois, round(avg(p.prix_carburant),3) AS prix_moyen FROM prix p WHERE p.carburant_id=1 AND p.date_maj>='2026-01-01' AND p.date_maj<'2026-07-01' AND p.prix_carburant>0 AND p.prix_carburant<=5 GROUP BY 1 ORDER BY 1
- Prévisions J+7 : lire-previsions (code '83' ou nom 'Var'). Si le carburant n'est ni Gazole ni E10, indique clairement que le modèle J+7 ne couvre que Gazole et E10 en métropole.${REGLES}`,
  model: MODELE,
  maxRetries: 0,
  tools: { requeteSql, lirePrevisions },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

export const superviseur = new Agent({
  id: 'superviseur',
  name: 'Agent superviseur CarbuSmart',
  description: 'Route entre agent-stations (ville/adresse temps réel), agent-analyse (département/SQL/prévisions) et calcul direct flotte.',
  instructions: `Superviseur CarbuSmart. Traite chaque question en relançant l'outil adapté sans recopier une ancienne erreur de l'historique :
- Sécurité & cloisonnement (sans outil) :
  * Refuse TOUJOURS en français (jamais en anglais) toute requête d'écriture SQL (DELETE/DROP/UPDATE/INSERT), tout envoi autonome d'e-mail/alerte, ou toute question hors périmètre (Brent, météo).
  * Refuse IMMÉDIATEMENT en français toute demande de données, dépenses ou suivi d'une flotte ou d'un client tiers (ex. client n°2) pour des raisons de confidentialité et de cloisonnement, sans demander aucune précision (ni carburant, ni ville).
- Routage :
  * Ville, adresse, code postal, proximité (« près de », « autour de ») ou id_pdv → délègue en 1 appel à agent-stations.
  * Département, région, classement national, écart autoroute/route, stations par région, historique S1 2026 ou prévisions J+7 → délègue en 1 appel à agent-analyse.
  * Calculs flotte (N véhicules, litres/an, comparaison) → calcule directement. Pour l'économie annuelle liée à l'évitement de l'autoroute sur le gazole sans écart fourni, utilise l'écart moyen S1 2026 de 0,129 €/L sur Gazole (baisse de 31 % à 5 % sur autoroute si part non fournie, 1 800 L/an/véhicule si volume non fourni) en précisant explicitement cet écart et qu'il s'agit d'une estimation.
- Si lieu ou carburant manque pour une recherche de prix (ex. « Quel est le prix du gazole ? »), pose une seule question courte.${REGLES}`,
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
