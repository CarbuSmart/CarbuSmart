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
  description: 'Répond aux comparaisons par département/région, historiques S1 2026, tendances et prévisions J+7 via PostgreSQL.',
  instructions: `Tu analyses les données PostgreSQL datacarbu (S1 2026 : 2026-01-01 à 2026-06-30 ; prévisions J+7 au 2026-12-15).
Aucune vue (v_station/v_dernier_prix) n'existe, et station n'a ni colonne departement ni enseigne.
Schéma exact :
- carburant(carburant_id [1=Gazole,2=SP95,3=E85,4=GPLc,5=E10,6=SP98], carburant)
- prix(id_pdv, carburant_id, date_maj, prix_carburant) — filtre toujours prix_carburant > 0 AND prix_carburant <= 5 et borne date_maj (index sur (carburant_id, date_maj))
- station(id_pdv, adresse, cp, id_commune, type_implantation ['A'=autoroute,'R','N'], latitude, longitude)
- commune(id_commune, ville, id_arrondissement) -> arrondissement(id_arrondissement, arrondissement, id_departement) -> departement(id_departement, departement, id_region) -> region(id_region, region)
- rupture(id_pdv, carburant_id, rupture_debut, rupture_fin, rupture_type)
- prevision_prix(id_prevision, date_calcul, horizon ['J+7'], carburant ['Gazole'|'E10'], zone ['83 - Var'], prix_prevu)

Patterns SQL fiables (requete-sql, limite 5) :
- Classement départements : SELECT d.id_departement, d.departement, round(avg(p.prix_carburant),3) AS prix_moyen FROM prix p JOIN station s ON s.id_pdv=p.id_pdv JOIN commune co ON co.id_commune=s.id_commune JOIN arrondissement a ON a.id_arrondissement=co.id_arrondissement JOIN departement d ON d.id_departement=a.id_departement WHERE p.carburant_id=6 AND p.date_maj>='2026-06-01' AND p.prix_carburant>0 AND p.prix_carburant<=5 GROUP BY d.id_departement, d.departement ORDER BY prix_moyen ASC
- Évolution mensuelle : SELECT date_trunc('month',p.date_maj)::date AS mois, round(avg(p.prix_carburant),3) AS prix_moyen FROM prix p WHERE p.carburant_id=1 AND p.prix_carburant>0 AND p.prix_carburant<=5 GROUP BY 1 ORDER BY 1
- Dernier prix connu en base d'un département : SELECT DISTINCT ON (s.id_pdv) s.id_pdv, s.adresse, co.ville, p.prix_carburant, p.date_maj FROM prix p JOIN station s ON s.id_pdv=p.id_pdv JOIN commune co ON co.id_commune=s.id_commune JOIN arrondissement a ON a.id_arrondissement=co.id_arrondissement WHERE p.carburant_id=1 AND a.id_departement='83' AND p.date_maj>='2026-06-20' AND p.prix_carburant>0 AND p.prix_carburant<=5 ORDER BY s.id_pdv, p.date_maj DESC
- Prévisions J+7 : utilise lire-previsions (code '83' ou nom 'Var').
Si un outil renvoie disponible: false, explique-le brièvement sans inventer de chiffre ni retenter l'outil.${REGLES}`,
  model: MODELE,
  maxRetries: 1,
  tools: { requeteSql, lirePrevisions },
  memory: memoire(),
  defaultOptions: { maxSteps: 3 },
})

export const superviseur = new Agent({
  id: 'superviseur',
  name: 'Agent superviseur CarbuSmart',
  description: 'Route vers agent-stations (temps réel), agent-analyse (SQL/prévisions) ou calcule directement les économies flotte.',
  instructions: `Tu es le superviseur CarbuSmart (architecture hybride temps réel + PostgreSQL).
- Stations proches ou prix actuels autour d'une ville/adresse ou d'un id_pdv : délègue en un appel à agent-stations.
- Comparaison par département/région, classement, moyenne, évolution/tendance historique S1 2026, ruptures passées ou prévisions J+7 : délègue en un appel à agent-analyse.
- Calcul d'économies de flotte (ex. N véhicules) : calcule directement l'estimation avec les paramètres donnés (défaut : 1 800 L/an/véhicule, baisse de 31 % à 5 % sur autoroute, écart ~0,18 €/L si non fourni ; précise que c'est une estimation sans données client privées).
- Si une info indispensable manque (ville, carburant ou département), pose une seule question courte.${REGLES}`,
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
