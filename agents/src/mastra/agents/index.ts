import { createGroq } from '@ai-sdk/groq'
import { Agent } from '@mastra/core/agent'
import { Memory } from '@mastra/memory'
import { PostgresStore } from '@mastra/pg'
import { geocoderAdresse, lireFlotte, lirePrevisions, preparerAlerte, prixTempsReel, requeteSql, stationsProches, tousLesOutils } from '../tools'

function resoudreModeleGroq() {
  const groqApiKey = process.env.GROQ_API_KEY?.trim()
  const groqModel = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b'

  if (!groqApiKey) {
    throw new Error('GROQ_API_KEY est manquante ou vide : veuillez renseigner votre clé API Groq dans .env.')
  }

  const groq = createGroq({ apiKey: groqApiKey })
  return groq(groqModel.replace(/^groq\//, ''))
}

/** Modèle LLM configuré dynamiquement via GROQ_MODEL (défaut openai/gpt-oss-120b) et GROQ_API_KEY (ou mock pour les tests). */
export const MODELE: any = process.env.CARBUSMART_MODEL === 'mock'
  ? (await import('@mastra/core/test-utils/llm-mock')).createMockModel({ mockText: 'Réponse simulée pour les tests.', version: 'v2' })
  : () => resoudreModeleGroq()

export const stockage = process.env.MASTRA_DATABASE_URL
  ? new PostgresStore({ id: 'carbusmart-mastra', connectionString: process.env.MASTRA_DATABASE_URL, schemaName: 'mastra' })
  : undefined

const memoire = () => new Memory({ ...(stockage ? { storage: stockage } : {}), options: { lastMessages: 6 } })

const REGLES = `
Règles :
- Réponds en français, court, avec chiffres (€/L) et date des données.
- N'invente aucun chiffre : appuie-toi uniquement sur les résultats d'outils (ignore prix <= 0 ou > 5 €/L).
- Si un outil renvoie une erreur ou aucun résultat, dis-le clairement sans réessayer en boucle.
- Aucun nom de personne ; cloisonnement strict au client connecté ; toute alerte passe par preparer-alerte.`

export const agentStations = new Agent({
  id: 'agent-stations',
  name: 'Agent de recherche de stations',
  description: "Trouve les stations les moins chères et ouvertes autour d'une adresse ou les prix temps réel d'une station.",
  instructions: `Tu aides à trouver des stations-service.
- Ville/adresse : geocoder-adresse puis stations-proches (rayon 10 km, max 3 stations : prix, adresse, distance, date ; signale horaires inconnus et prix ancien).
- Station précise (id_pdv) : prix-temps-reel.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: { geocoderAdresse, stationsProches, prixTempsReel },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

export const agentAnalyse = new Agent({
  id: 'agent-analyse',
  name: "Agent d'analyse des prix",
  description: 'Répond aux questions chiffrées sur les prix (moyennes, évolutions, comparaisons, ruptures) et prévisions J+7.',
  instructions: `Tu analyses les prix carburants pour Routalis.
- Chiffre historique : SELECT via requete-sql (v_station, v_dernier_prix, carburant 1=Gazole,2=SP95,3=E85,4=GPLc,5=E10,6=SP98, departement, region).
- Prévision J+7 : lire-previsions (code département 2 chiffres, ex. '83') ; cite MAE et modèle retenu.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: { requeteSql, lirePrevisions },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

export const agentAccompagnement = new Agent({
  id: 'agent-accompagnement',
  name: "Agent d'accompagnement client",
  description: 'Estime les économies de flotte, rédige conseils, rapports et alertes (soumis à validation humaine).',
  instructions: `Tu accompagnes les gestionnaires de flotte.
- Flotte connectée : lire-flotte. Contexte prix : lire-previsions ou requete-sql.
- Alerte/conseil : preparer-alerte (en attente de validation humaine).${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: { lireFlotte, lirePrevisions, requeteSql, preparerAlerte },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

export const superviseur = new Agent({
  id: 'superviseur',
  name: 'Agent superviseur CarbuSmart',
  description: 'Point d’entrée unique : oriente vers le sous-agent compétent.',
  instructions: `Tu es le superviseur CarbuSmart. Délègue en un seul appel au sous-agent adapté sans boucler :
- Station, prix actuel, adresse : agent-stations.
- Chiffres, comparaisons, ruptures, prévisions : agent-analyse.
- Flotte, économies, conseils, alertes : agent-accompagnement.
Si lieu ou carburant manque, pose une seule question courte. Reprends la réponse du sous-agent sans inventer de chiffre.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  agents: { agentStations, agentAnalyse, agentAccompagnement },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

/** Agent unique avec tous les outils : sert de point de comparaison dans l'évaluation. */
export const agentUnique = new Agent({
  id: 'agent-unique',
  name: 'Agent unique (comparaison)',
  description: 'Un seul agent avec tous les outils, utilisé pour comparer avec le système multi-agents.',
  instructions: `Tu réponds aux questions prix carburants, stations, prévisions et flotte avec les outils disponibles (geocoder-adresse, stations-proches, prix-temps-reel, requete-sql, lire-previsions, lire-flotte, preparer-alerte).${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: tousLesOutils,
  memory: memoire(),
  defaultOptions: { maxSteps: 5 },
})
