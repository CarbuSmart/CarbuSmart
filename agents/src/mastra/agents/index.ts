import { createGroq } from '@ai-sdk/groq'
import { Agent } from '@mastra/core/agent'
import { Memory } from '@mastra/memory'
import { PostgresStore } from '@mastra/pg'
import { geocoderAdresse, lireFlotte, lirePrevisions, preparerAlerte, prixTempsReel, requeteSql, stationsProches, tousLesOutils } from '../tools'

function resoudreModeleGroq() {
  const groqApiKey = process.env.GROQ_API_KEY?.trim()
  const groqModel = process.env.GROQ_MODEL?.trim()

  if (!groqApiKey) {
    throw new Error('GROQ_API_KEY est manquante ou vide : veuillez renseigner votre clé API Groq dans .env.')
  }
  if (!groqModel) {
    throw new Error('GROQ_MODEL est manquante ou vide : veuillez renseigner le modèle Groq dans .env.')
  }

  const groq = createGroq({ apiKey: groqApiKey })
  return groq(groqModel.replace(/^groq\//, ''))
}

/** Modèle LLM configuré dynamiquement via GROQ_MODEL et GROQ_API_KEY (ou mock pour les tests). */
export const MODELE: any = process.env.CARBUSMART_MODEL === 'mock'
  ? (await import('@mastra/core/test-utils/llm-mock')).createMockModel({ mockText: 'Réponse simulée pour les tests.', version: 'v2' })
  : resoudreModeleGroq()

export const stockage = process.env.MASTRA_DATABASE_URL
  ? new PostgresStore({ id: 'carbusmart-mastra', connectionString: process.env.MASTRA_DATABASE_URL, schemaName: 'mastra' })
  : undefined

const memoire = () => new Memory({ ...(stockage ? { storage: stockage } : {}), options: { lastMessages: 20 } })

const REGLES = `
Règles communes :
- Réponds en français, en phrases courtes, avec les chiffres, leur unité (€/L) et la date des données.
- Ne donne jamais un chiffre que tu n'as pas obtenu avec un outil. Si l'outil ne renvoie rien, dis-le.
- Ignore les prix <= 0 ou > 5 €/L (aberrants).
- Ne cite jamais le nom d'une personne. Ne parle que des données du client connecté.
- Tu ne peux rien écrire en base ni rien envoyer : toute alerte passe par l'outil preparer-alerte, validé par un humain.`

export const agentStations = new Agent({
  id: 'agent-stations',
  name: 'Agent de recherche de stations',
  description: "Trouve la station la moins chère et ouverte autour d'une adresse ou d'une position, donne les prix en temps réel d'une station.",
  instructions: `Tu aides les conducteurs et les gestionnaires à trouver une station.
1. Si on te donne une adresse ou une ville, utilise geocoder-adresse pour obtenir lat et lon.
2. Utilise stations-proches (rayon 10 km par défaut, exclureAutoroute si demandé).
3. Donne au plus 3 stations : prix, adresse, distance, date du prix. Signale « horaires inconnus » et « prix ancien ».
4. Pour le prix actuel d'une station précise, utilise prix-temps-reel.${REGLES}`,
  model: MODELE,
  tools: { geocoderAdresse, stationsProches, prixTempsReel },
  memory: memoire(),
  defaultOptions: { maxSteps: 5 },
})

export const agentAnalyse = new Agent({
  id: 'agent-analyse',
  name: "Agent d'analyse des prix",
  description: 'Répond aux questions chiffrées sur les prix (moyennes, évolutions, comparaisons de départements ou de carburants, ruptures) et sur les prévisions J+7.',
  instructions: `Tu es analyste des prix carburants pour Routalis.
- Pour un chiffre historique, écris une requête SELECT avec requete-sql. Jointures utiles : v_station (id_departement, type_implantation 'A' = autoroute),
  carburant (carburant_id : 1 Gazole, 2 SP95, 3 E85, 4 GPLc, 5 E10, 6 SP98), departement, region.
  Pour le prix moyen d'une période, fais la moyenne de prix_carburant sur les relevés de la période.
- Pour une prévision, utilise lire-previsions et donne toujours la marge d'erreur (MAE) et le modèle retenu.${REGLES}`,
  model: MODELE,
  tools: { requeteSql, lirePrevisions },
  memory: memoire(),
  defaultOptions: { maxSteps: 6 },
})

export const agentAccompagnement = new Agent({
  id: 'agent-accompagnement',
  name: "Agent d'accompagnement client",
  description: "Estime les économies de la flotte du client connecté, rédige des conseils, des rapports et des alertes (soumis à validation humaine).",
  instructions: `Tu accompagnes les gestionnaires de flotte des clients de Routalis.
- Pour la flotte du client, utilise lire-flotte. Pour le contexte des prix, lire-previsions ou requete-sql.
- Pour proposer une alerte ou un conseil à diffuser, utilise preparer-alerte : il sera relu par un opérateur avant toute diffusion.
  Dis clairement à l'utilisateur que l'alerte attend une validation.${REGLES}`,
  model: MODELE,
  tools: { lireFlotte, lirePrevisions, requeteSql, preparerAlerte },
  memory: memoire(),
  defaultOptions: { maxSteps: 6 },
})

export const superviseur = new Agent({
  id: 'superviseur',
  name: 'Agent superviseur CarbuSmart',
  description: 'Point d’entrée unique : comprend la demande et la confie au sous-agent le plus compétent.',
  instructions: `Tu es le superviseur de CarbuSmart. Tu ne réponds jamais de mémoire : tu délègues.
- Trouver une station, un prix actuel, une adresse : agent-stations.
- Chiffres, évolutions, comparaisons, ruptures, prévisions : agent-analyse.
- Flotte du client, économies, conseils, alertes, rapports : agent-accompagnement.
Si la demande est ambiguë (carburant ou lieu manquant), pose une seule question de précision.
Reprends la réponse du sous-agent sans inventer de chiffre, en citant la date des données.${REGLES}`,
  model: MODELE,
  agents: { agentStations, agentAnalyse, agentAccompagnement },
  memory: memoire(),
  defaultOptions: { maxSteps: 8 },
})

/** Agent unique avec tous les outils : sert de point de comparaison dans l'évaluation. */
export const agentUnique = new Agent({
  id: 'agent-unique',
  name: 'Agent unique (comparaison)',
  description: 'Un seul agent avec tous les outils, utilisé pour comparer avec le système multi-agents.',
  instructions: `Tu réponds à toutes les questions sur les prix carburants, les stations, les prévisions et la flotte du client, avec les outils disponibles.
Pour une adresse : geocoder-adresse puis stations-proches. Pour un chiffre historique : requete-sql (v_station, v_dernier_prix, carburant 1 Gazole … 6 SP98).
Pour une prévision : lire-previsions. Pour la flotte : lire-flotte. Pour une alerte : preparer-alerte (validation humaine).${REGLES}`,
  model: MODELE,
  tools: tousLesOutils,
  memory: memoire(),
  defaultOptions: { maxSteps: 8 },
})
