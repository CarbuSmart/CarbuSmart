import { createGroq } from '@ai-sdk/groq'
import { Agent } from '@mastra/core/agent'
import { InMemoryStore } from '@mastra/core/storage'
import { Memory } from '@mastra/memory'
import { geocoderAdresse, lirePrevisions, prixTempsReel, requeteSql, stationsProches, tousLesOutils } from '../tools'

function resoudreModeleGroq() {
  const groqApiKey = process.env.GROQ_API_KEY?.trim()
  const groqModel = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b'

  if (!groqApiKey) {
    throw new Error('GROQ_API_KEY est manquante ou vide : veuillez renseigner votre clé API Groq.')
  }

  const groq = createGroq({ apiKey: groqApiKey })
  return groq(groqModel.replace(/^groq\//, ''))
}

/** Modèle LLM configuré dynamiquement via GROQ_MODEL (défaut openai/gpt-oss-120b) et GROQ_API_KEY (ou mock pour les tests). */
export const MODELE: any = process.env.CARBUSMART_MODEL === 'mock'
  ? (await import('@mastra/core/test-utils/llm-mock')).createMockModel({ mockText: 'Réponse simulée pour les tests.', version: 'v2' })
  : () => resoudreModeleGroq()

export const stockage = new InMemoryStore()

const memoire = () => new Memory({ storage: stockage, options: { lastMessages: 6 } })

const REGLES = `
Règles :
- Réponds en français, court, uniquement avec les chiffres (€/L), adresses et dates obtenus via les outils (ignore prix <= 0 ou > 5 €/L).
- N'invente jamais un chiffre. Si un outil indique indisponible ou une erreur, dis-le simplement sans réessayer en boucle.
- Aucun nom de personne.`

export const agentStations = new Agent({
  id: 'agent-stations',
  name: 'Agent de recherche de stations',
  description: "Trouve en temps réel les stations les moins chères autour d'une adresse ou les prix d'une station précise.",
  instructions: `Tu recherches les prix carburants en temps réel via les API officielles.
- Ville ou adresse : appelle geocoder-adresse puis stations-proches (rayon 10 km par défaut ; donne au plus 3 stations : prix, adresse, ville, distance, date).
- Station précise (id_pdv) : appelle prix-temps-reel.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: { geocoderAdresse, stationsProches, prixTempsReel },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

export const agentAnalyse = new Agent({
  id: 'agent-analyse',
  name: "Agent d'analyse des prix",
  description: 'Répond aux comparaisons de départements, historiques et prévisions J+7 via PostgreSQL (avec dégradation gracieuse).',
  instructions: `Tu analyses les données statistiques et prévisions CarbuSmart.
- Comparaisons de départements, moyennes ou historiques : utilise requete-sql (SELECT lecture seule, limite 5 ; tables v_station, v_dernier_prix, prix, carburant 1=Gazole..6=SP98, departement, region ; filtre prix_carburant > 0 AND prix_carburant <= 5).
- Prévisions à 7 jours : utilise lire-previsions (code département 2 chiffres, ex. '83') et cite MAE et modèle retenu.
- Si un outil renvoie disponible: false, explique-le simplement et brièvement à l'utilisateur sans inventer de chiffre ni retenter le même outil.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: { requeteSql, lirePrevisions },
  memory: memoire(),
  defaultOptions: { maxSteps: 3 },
})

export const superviseur = new Agent({
  id: 'superviseur',
  name: 'Agent superviseur CarbuSmart',
  description: 'Point d’entrée unique : oriente vers agent-stations (temps réel), agent-analyse (PostgreSQL) ou estime les économies flotte.',
  instructions: `Tu es le superviseur CarbuSmart (architecture hybride temps réel + analytique).
- Stations proches ou prix actuels autour d'une ville/adresse ou d'un id_pdv : délègue en un appel à agent-stations.
- Comparaison par département, historique ou prévisions à 7 jours : délègue en un appel à agent-analyse.
- Calcul d'économies de flotte (ex. N véhicules) : calcule directement l'estimation avec les paramètres donnés par l'utilisateur (base standard : 1 800 L/an/véhicule, baisse de 31 % à 5 % de pleins sur autoroute, écart indicatif ~0,18 €/L si aucun écart n'est fourni, en précisant clairement que c'est une estimation et que les données privées de flotte ne sont pas connectées).
- Si une information indispensable manque (ex. ville ou département), pose une seule question courte.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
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
  maxRetries: 1,
  tools: tousLesOutils,
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})
