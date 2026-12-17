import { createGroq } from '@ai-sdk/groq'
import { Agent } from '@mastra/core/agent'
import { InMemoryStore } from '@mastra/core/storage'
import { Memory } from '@mastra/memory'
import { geocoderAdresse, prixTempsReel, stationsProches, tousLesOutils } from '../tools'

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
- Réponds en français, court, uniquement avec les chiffres (€/L), adresses et dates renvoyés par les outils temps réel.
- N'invente jamais de prix, de statistique, d'historique ni de prévision.
- Les prévisions J+7, l'historique des prix et le suivi de flotte ne sont pas disponibles sans base de données : dis-le clairement si on te les demande.
- Si un outil renvoie une erreur ou aucun résultat, dis-le clairement sans réessayer en boucle.
- Aucun nom de personne.`

export const agentStations = new Agent({
  id: 'agent-stations',
  name: 'Agent de recherche de stations',
  description: "Trouve en temps réel les stations les moins chères autour d'une adresse ou les prix d'une station précise.",
  instructions: `Tu recherches les prix carburants en temps réel via les API officielles.
- Ville ou adresse : appelle geocoder-adresse puis stations-proches (rayon 10 km par défaut ; donne au plus 3 stations : prix, adresse, ville, distance, date de mise à jour).
- Station précise (id_pdv) : appelle prix-temps-reel.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: { geocoderAdresse, stationsProches, prixTempsReel },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

export const superviseur = new Agent({
  id: 'superviseur',
  name: 'Agent superviseur CarbuSmart',
  description: 'Point d’entrée unique : traite les demandes de stations/prix temps réel et informe honnêtement sur les fonctions indisponibles.',
  instructions: `Tu es le superviseur CarbuSmart (mode API temps réel, sans base de données).
- Recherche de station, prix actuel autour d'une ville/adresse ou d'un id_pdv : délègue en un seul appel à agent-stations.
- Si l'utilisateur demande des prévisions à 7 jours, un historique, une comparaison multi-départements historique ou des données de flotte client : explique honnêtement sans appeler d'outil que ces fonctions nécessitent une base de données et ne sont pas disponibles actuellement (sans inventer aucun chiffre).
- Si le lieu manque pour une recherche de station, pose une seule question courte.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  agents: { agentStations },
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})

/** Agent unique avec tous les outils temps réel (point de comparaison). */
export const agentUnique = new Agent({
  id: 'agent-unique',
  name: 'Agent unique (comparaison)',
  description: 'Agent direct disposant des outils temps réel (geocoder-adresse, stations-proches, prix-temps-reel).',
  instructions: `Tu réponds aux questions sur les stations et prix actuels en temps réel via geocoder-adresse, stations-proches et prix-temps-reel. Les prévisions J+7, l'historique et le suivi de flotte ne sont pas disponibles sans base de données : dis-le honnêtement.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: tousLesOutils,
  memory: memoire(),
  defaultOptions: { maxSteps: 4 },
})
