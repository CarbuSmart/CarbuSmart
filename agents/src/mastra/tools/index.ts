import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { estBaseConfiguree, lire, selectLimite, LIMITE_LIGNES, RequeteRefusee } from '../lib/db'
import { trace } from '../lib/trace'

export const CARBURANTS = ['Gazole', 'SP95', 'E85', 'GPLc', 'E10', 'SP98'] as const
const Carburant = z.enum(CARBURANTS).describe('Carburant : Gazole, SP95, E85, GPLc, E10 ou SP98')
const ID_CARBURANT: Record<(typeof CARBURANTS)[number], number> = { Gazole: 1, SP95: 2, E85: 3, GPLc: 4, E10: 5, SP98: 6 }
const API_PRIX = process.env.API_PRIX_URL
  ?? 'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/records'
const API_ADRESSE = process.env.API_ADRESSE_URL ?? 'https://api-adresse.data.gouv.fr/search/'

const ALIAS_DEPARTEMENTS: Record<string, string> = {
  var: '83',
  'bouches-du-rhone': '13',
  'alpes-maritimes': '06',
  vaucluse: '84',
  'alpes-de-haute-provence': '04',
  'hautes-alpes': '05',
}

function normaliserDepartement(valeur: string | null | undefined): string | null {
  const brut = (valeur ?? '').trim()
  if (!brut) return null
  const upper = brut.toUpperCase()
  if (/^(\d{2}|2A|2B|97\d)$/.test(upper)) return upper
  const cle = brut.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '-')
  return ALIAS_DEPARTEMENTS[cle] ?? null
}

async function httpJson(url: string, timeoutMs = 6000, tentatives = 1): Promise<any> {
  let derniere: unknown
  for (let i = 0; i < tentatives; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'CarbuSmart-agents/1.0' } })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return await r.json()
    } catch (e) {
      derniere = e
    }
  }
  throw new Error(`Service externe indisponible : ${(derniere as Error)?.message}`)
}

// 1. Interroger la base (lecture seule, SELECT uniquement, 200 lignes maximum)
export const requeteSql = createTool({
  id: 'requete-sql',
  description:
    'Exécute un SELECT en lecture seule (rôle reader_datacarbu). Tables : prix (id_pdv, carburant_id, date_maj, prix_carburant), ' +
    'station, commune, departement, region, carburant, rupture, horaire, prevision_prix, vues v_station (lat, lon, id_departement), v_dernier_prix, v_rupture_en_cours. ' +
    `Filtrer prix_carburant > 0 AND prix_carburant <= 5. Max ${LIMITE_LIGNES} lignes. Tables clients interdites.`,
  inputSchema: z.object({
    sql: z.string().nullish().describe('Une seule requête SELECT ou WITH … SELECT, sans point-virgule final'),
    limite: z.number().int().min(1).max(LIMITE_LIGNES).nullish().describe('Nombre maximum de lignes renvoyées (défaut 20)'),
  }),
  outputSchema: z.object({
    colonnes: z.array(z.string()),
    lignes: z.array(z.record(z.string(), z.unknown())),
    tronque: z.boolean().describe('Vrai si le résultat a été coupé à la limite'),
  }),
  execute: trace('requete-sql', async ({ sql, limite }) => {
    const reqSql = (sql ?? '').trim()
    if (reqSql.length < 10) {
      return { colonnes: ['erreur'], lignes: [{ erreur: 'Requête SQL manquante ou trop courte.' }], tronque: false }
    }
    if (!estBaseConfiguree()) {
      return { colonnes: ['erreur'], lignes: [{ erreur: 'Base PostgreSQL indisponible (READER_DATABASE_URL absente).' }], tronque: false }
    }
    try {
      return await selectLimite(reqSql, [], limite ?? 20)
    } catch (e) {
      return { colonnes: ['erreur'], lignes: [{ erreur: (e as Error).message }], tronque: false }
    }
  }),
})

// 2. Prix en temps réel d'une station (flux instantané officiel, repli sur la base)
export const prixTempsReel = createTool({
  id: 'prix-temps-reel',
  description: "Donne les prix actuels d'une station (id_pdv) depuis le flux officiel instantané, avec date et ruptures. Repli sur la base si le flux échoue.",
  inputSchema: z.object({
    idPdv: z.number().int().positive().nullish().describe('Identifiant de la station (id_pdv)'),
  }),
  outputSchema: z.object({
    idPdv: z.number(),
    source: z.enum(['flux_officiel', 'base']),
    prix: z.array(z.object({ carburant: z.string(), prix: z.number(), miseAJour: z.string() })),
    ruptures: z.array(z.string()),
    erreur: z.string().optional(),
  }),
  execute: trace('prix-temps-reel', async ({ idPdv }) => {
    if (!idPdv) {
      return { idPdv: 0, source: 'base' as const, prix: [], ruptures: [], erreur: 'Identifiant station (idPdv) manquant.' }
    }
    try {
      const j = await httpJson(`${API_PRIX}?where=id%3D${idPdv}&limit=1&select=id,prix,rupture`, 6000, 1)
      const rec = j.results?.[0]
      if (!rec) throw new Error('station absente du flux')
      const prix = (JSON.parse(rec.prix ?? '[]') as any[])
        .map(p => ({ carburant: p['@nom'], prix: Number(p['@valeur']), miseAJour: p['@maj'] }))
        .filter(p => p.prix > 0 && p.prix <= 5)
      const ruptures = (JSON.parse(rec.rupture ?? '[]') as any[]).filter(r => !r['@fin']).map(r => r['@nom'])
      return { idPdv, source: 'flux_officiel' as const, prix, ruptures }
    } catch {
      if (!estBaseConfiguree()) {
        return { idPdv, source: 'base' as const, prix: [], ruptures: [], erreur: 'Flux officiel et base PostgreSQL indisponibles.' }
      }
      try {
        const prix = await lire<{ carburant: string; prix: string; maj: Date }>(
          `SELECT carburant, prix_carburant AS prix, date_maj AS maj FROM v_dernier_prix WHERE id_pdv = $1 ORDER BY carburant`, [idPdv])
        const rup = await lire<{ carburant: string }>(
          `SELECT c.carburant FROM v_rupture_en_cours r JOIN carburant c USING (carburant_id) WHERE r.id_pdv = $1`, [idPdv])
        return { idPdv, source: 'base' as const, prix: prix.map(p => ({ carburant: p.carburant, prix: Number(p.prix), miseAJour: new Date(p.maj).toISOString() })),
                 ruptures: rup.map(r => r.carburant) }
      } catch (e) {
        return { idPdv, source: 'base' as const, prix: [], ruptures: [], erreur: `Impossible de lire les prix : ${(e as Error).message}` }
      }
    }
  }),
})

// 3. Géocoder une adresse (Base Adresse Nationale)
export const geocoderAdresse = createTool({
  id: 'geocoder-adresse',
  description: "Convertit une adresse, ville ou code postal français en (lat, lon) via la Base Adresse Nationale (repli sur la base).",
  inputSchema: z.object({
    adresse: z.string().nullish().describe('Adresse, ville ou code postal'),
  }),
  outputSchema: z.object({
    trouve: z.boolean(), libelle: z.string().optional(), lat: z.number().optional(), lon: z.number().optional(),
    source: z.enum(['ban', 'base']).optional(),
    erreur: z.string().optional(),
  }),
  execute: trace('geocoder-adresse', async ({ adresse }) => {
    const q = (adresse ?? '').trim()
    if (q.length < 2) {
      return { trouve: false, erreur: 'Adresse, ville ou code postal manquant (minimum 2 caractères).' }
    }
    try {
      const j = await httpJson(`${API_ADRESSE}?q=${encodeURIComponent(q)}&limit=1`, 5000, 1)
      const f = j.features?.[0]
      if (f) return { trouve: true, libelle: f.properties.label, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], source: 'ban' as const }
    } catch { /* repli ci-dessous */ }
    if (!estBaseConfiguree()) {
      return { trouve: false, erreur: 'Adresse introuvable via la BAN et base PostgreSQL indisponible.' }
    }
    try {
      const r = await lire<{ ville: string; cp: string; lat: number; lon: number }>(
        `SELECT ville, min(cp) AS cp, avg(lat)::float AS lat, avg(lon)::float AS lon FROM v_station
         WHERE ville ILIKE $1 OR cp = $2 GROUP BY ville ORDER BY count(*) DESC LIMIT 1`,
        [q, q])
      if (!r.length) return { trouve: false, erreur: `Aucune commune trouvée pour « ${q} ».` }
      return { trouve: true, libelle: `${r[0].ville} (${r[0].cp})`, lat: r[0].lat, lon: r[0].lon, source: 'base' as const }
    } catch (e) {
      return { trouve: false, erreur: `Géocodage impossible : ${(e as Error).message}` }
    }
  }),
})

const SQL_PROCHES = `
WITH params AS (SELECT $1::float AS lat, $2::float AS lon, $3::float AS rayon, $4::smallint AS carb,
                       $6::timestamp AS instant),
     cand AS (
  SELECT s.id_pdv, s.adresse, s.ville, s.cp, s.type_implantation, s.lat, s.lon, s.fermeture_type, s.fermeture_debut, s.fermeture_fin,
         2 * 6371 * asin(sqrt(power(sin(radians(s.lat - p.lat) / 2), 2)
              + cos(radians(p.lat)) * cos(radians(s.lat)) * power(sin(radians(s.lon - p.lon) / 2), 2))) AS distance_km
  FROM v_station s, params p
  WHERE s.lat BETWEEN p.lat - p.rayon / 111.0 AND p.lat + p.rayon / 111.0
    AND s.lon BETWEEN p.lon - p.rayon / (111.0 * cos(radians(p.lat))) AND p.lon + p.rayon / (111.0 * cos(radians(p.lat)))
)
SELECT c.id_pdv, c.adresse, c.ville, c.cp, c.type_implantation, c.lat, c.lon, round(c.distance_km::numeric, 2)::float AS distance_km,
       d.prix_carburant::float AS prix, d.date_maj,
       CASE
         WHEN h.statut IS NULL OR h.statut = 'Non renseigne' THEN 'inconnu'
         WHEN h.statut = 'Ferme' THEN 'ferme'
         WHEN (p.instant::time BETWEEN h.ouverture_1 AND h.fermeture_1)
           OR (h.ouverture_2 IS NOT NULL AND p.instant::time BETWEEN h.ouverture_2 AND h.fermeture_2) THEN 'ouvert'
         ELSE 'ferme'
       END AS ouverture
FROM cand c
CROSS JOIN params p
JOIN v_dernier_prix d ON d.id_pdv = c.id_pdv AND d.carburant_id = p.carb
LEFT JOIN horaire h ON h.id_pdv = c.id_pdv
     AND h.jour = (ARRAY['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'])[extract(dow FROM p.instant)::int + 1]
WHERE c.distance_km <= p.rayon
  AND NOT EXISTS (SELECT 1 FROM rupture r WHERE r.id_pdv = c.id_pdv AND r.carburant_id = p.carb
                  AND r.rupture_debut <= p.instant AND (r.rupture_fin IS NULL OR r.rupture_fin > p.instant))
  AND NOT (c.fermeture_type IS NOT NULL AND c.fermeture_debut <= p.instant AND (c.fermeture_fin IS NULL OR c.fermeture_fin >= p.instant))
  AND ($5::boolean IS FALSE OR c.type_implantation <> 'A')
ORDER BY d.prix_carburant, c.distance_km
`

export type StationProche = {
  idPdv: number; adresse: string; ville: string; cp: string; autoroute: boolean; lat: number; lon: number
  distanceKm: number; prix: number; miseAJour: string; ouverture: 'ouvert' | 'ferme' | 'inconnu'; prixAncien: boolean
}

/** Recherche partagée par l'outil des agents et l'API de la plateforme. */
export async function chercherStations(o: { lat: number; lon: number; rayonKm: number; carburant: (typeof CARBURANTS)[number];
  exclureAutoroute: boolean; instant?: string; inclureFermees?: boolean; limite?: number }): Promise<StationProche[]> {
  const instant = o.instant ?? new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Paris' })
  const rows = await lire<any>(SQL_PROCHES, [o.lat, o.lon, o.rayonKm, ID_CARBURANT[o.carburant], o.exclureAutoroute, instant])
  const ref = new Date(instant.replace(' ', 'T')).getTime()
  return rows
    .filter(r => o.inclureFermees || r.ouverture !== 'ferme')
    .slice(0, o.limite ?? 20)
    .map(r => ({
      idPdv: Number(r.id_pdv), adresse: r.adresse, ville: r.ville, cp: r.cp, autoroute: r.type_implantation === 'A',
      lat: r.lat, lon: r.lon, distanceKm: r.distance_km, prix: r.prix,
      miseAJour: new Date(r.date_maj).toISOString(), ouverture: r.ouverture,
      prixAncien: ref - new Date(r.date_maj).getTime() > 7 * 864e5,
    }))
}

// 4. Trouver les stations proches (ouvertes, sans rupture, triées par prix)
export const stationsProches = createTool({
  id: 'stations-proches',
  description:
    'Liste les stations ouvertes et sans rupture autour de (lat, lon), triées par prix puis distance.',
  inputSchema: z.object({
    lat: z.number().min(41).max(52).nullish().describe('Latitude (41 à 52)'),
    lon: z.number().min(-6).max(10).nullish().describe('Longitude (-6 à 10)'),
    rayonKm: z.number().min(0.5).max(50).nullish().describe('Rayon en km (défaut 10)'),
    carburant: Carburant.nullish().describe('Carburant recherché (défaut Gazole)'),
    exclureAutoroute: z.boolean().nullish().describe("Exclure les autoroutes (défaut false)"),
    instant: z.string().nullish().describe("Date/heure locale 'AAAA-MM-JJ HH:MM'"),
    limite: z.number().int().min(1).max(50).nullish().describe('Nombre max de stations (défaut 5)'),
  }),
  outputSchema: z.object({
    stations: z.array(z.object({
      idPdv: z.number(), adresse: z.string(), ville: z.string(), cp: z.string(), autoroute: z.boolean(),
      lat: z.number(), lon: z.number(), distanceKm: z.number(), prix: z.number(), miseAJour: z.string(),
      ouverture: z.enum(['ouvert', 'ferme', 'inconnu']), prixAncien: z.boolean(),
    })),
    erreur: z.string().optional(),
  }),
  execute: trace('stations-proches', async (e) => {
    if (e.lat == null || e.lon == null) {
      return { stations: [], erreur: "Coordonnées lat/lon manquantes : appelle d'abord geocoder-adresse ou demande la ville." }
    }
    if (!estBaseConfiguree()) {
      return { stations: [], erreur: 'Base PostgreSQL indisponible (READER_DATABASE_URL absente).' }
    }
    try {
      const stations = await chercherStations({
        lat: e.lat,
        lon: e.lon,
        rayonKm: e.rayonKm ?? 10,
        carburant: e.carburant ?? 'Gazole',
        exclureAutoroute: e.exclureAutoroute ?? false,
        instant: e.instant ?? undefined,
        limite: e.limite ?? 5,
      })
      return { stations }
    } catch (err) {
      return { stations: [], erreur: `Recherche stations impossible : ${(err as Error).message}` }
    }
  }),
})
// 5. Lire les prévisions J+7
export const lirePrevisions = createTool({
  id: 'lire-previsions',
  description: "Donne la prévision J+1 à J+7 d'un carburant dans un département (code à 2 chiffres, ex. '83'), avec MAE et modèle retenu.",
  inputSchema: z.object({
    departement: z.string().nullish().describe("Code du département à 2 chiffres (ex. '83')"),
    carburant: Carburant.nullish().describe('Carburant (défaut Gazole)'),
  }),
  outputSchema: z.object({
    dateCalcul: z.string().nullable(), modeleRetenu: z.string().nullable(), maeRetenu: z.number().nullable(), maeNaive: z.number().nullable(),
    jours: z.array(z.object({ date: z.string(), horizon: z.number(), prix: z.number(), bas: z.number(), haut: z.number() })),
    erreur: z.string().optional(),
  }),
  execute: trace('lire-previsions', async ({ departement, carburant }) => {
    const dep = normaliserDepartement(departement)
    if (!dep) {
      return {
        dateCalcul: null, modeleRetenu: null, maeRetenu: null, maeNaive: null, jours: [],
        erreur: "Code département manquant ou invalide (attendu : 2 chiffres, ex. '83'). Demande à l'utilisateur de préciser le département.",
      }
    }
    if (!estBaseConfiguree()) {
      return {
        dateCalcul: null, modeleRetenu: null, maeRetenu: null, maeNaive: null, jours: [],
        erreur: 'Base PostgreSQL indisponible (READER_DATABASE_URL absente).',
      }
    }
    const carb = carburant ?? 'Gazole'
    try {
      const rows = await lire<any>(
        `SELECT date_calcul::text, date_cible::text, horizon_j, modele, prix_prevu::float, borne_basse::float, borne_haute::float, mae::float, modele_retenu
         FROM prevision_prix WHERE id_departement = $1 AND carburant_id = $2
           AND date_calcul = (SELECT max(date_calcul) FROM prevision_prix WHERE id_departement = $1 AND carburant_id = $2)
         ORDER BY horizon_j`, [dep, ID_CARBURANT[carb]])
      const retenus = rows.filter(r => r.modele_retenu)
      const naive = rows.filter(r => r.modele === 'naive')
      return {
        dateCalcul: rows[0]?.date_calcul ?? null,
        modeleRetenu: retenus[0]?.modele ?? null,
        maeRetenu: retenus.length ? retenus.reduce((s, r) => s + r.mae, 0) / retenus.length : null,
        maeNaive: naive.length ? naive.reduce((s, r) => s + r.mae, 0) / naive.length : null,
        jours: retenus.map(r => ({ date: r.date_cible, horizon: r.horizon_j, prix: r.prix_prevu, bas: r.borne_basse, haut: r.borne_haute })),
      }
    } catch (e) {
      return {
        dateCalcul: null, modeleRetenu: null, maeRetenu: null, maeNaive: null, jours: [],
        erreur: `Lecture des prévisions impossible : ${(e as Error).message}`,
      }
    }
  }),
})

// 6. Lire la flotte du client connecté (cloisonnement : entreprise_id vient de l'API, jamais du modèle)
export const lireFlotte = createTool({
  id: 'lire-flotte',
  description: "Lit la flotte du client connecté (véhicules, litres/an, part autoroute, économie estimée à 5 %).",
  inputSchema: z.object({}),
  outputSchema: z.object({
    trouve: z.boolean(), nbVehicules: z.number().optional(), litresAnnuels: z.number().optional(), partAutoroute: z.number().optional(),
    carburant: z.string().optional(), departement: z.string().optional(), ecartAutorouteRoute: z.number().optional(), economieAnnuelleEur: z.number().optional(),
    erreur: z.string().optional(),
  }),
  execute: trace('lire-flotte', async (_e, ctx) => {
    const entreprise = Number(ctx?.requestContext?.get('entreprise_id'))
    if (!Number.isInteger(entreprise) || entreprise <= 0) throw new RequeteRefusee('Aucun client connecté : flotte inaccessible.')
    if (!estBaseConfiguree()) return { trouve: false, erreur: 'Base PostgreSQL indisponible (READER_DATABASE_URL absente).' }
    try {
      const f = await lire<any>(
        `SELECT f.nb_vehicules, f.litres_annuels, f.part_autoroute::float, c.carburant, f.id_departement, f.carburant_id
         FROM flotte f JOIN carburant c USING (carburant_id) WHERE f.entreprise_id = $1`, [entreprise])
      if (!f.length) return { trouve: false }
      const e = await lire<{ ecart: number }>(
        `SELECT (avg(d.prix_carburant) FILTER (WHERE s.type_implantation = 'A') - avg(d.prix_carburant) FILTER (WHERE s.type_implantation <> 'A'))::float AS ecart
         FROM v_dernier_prix d JOIN v_station s USING (id_pdv) WHERE d.carburant_id = $1 AND s.id_departement = $2`, [f[0].carburant_id, f[0].id_departement])
      const ecart = e[0]?.ecart ?? 0
      const economie = Math.max(0, f[0].part_autoroute / 100 - 0.05) * f[0].litres_annuels * Math.max(0, ecart)
      return { trouve: true, nbVehicules: f[0].nb_vehicules, litresAnnuels: f[0].litres_annuels, partAutoroute: f[0].part_autoroute,
               carburant: f[0].carburant, departement: f[0].id_departement, ecartAutorouteRoute: Math.round(ecart * 1000) / 1000,
               economieAnnuelleEur: Math.round(economie) }
    } catch (err) {
      return { trouve: false, erreur: `Lecture flotte impossible : ${(err as Error).message}` }
    }
  }),
})

// 7. Préparer une alerte : ne s'exécute JAMAIS sans validation humaine (requireApproval)
export const preparerAlerte = createTool({
  id: 'preparer-alerte',
  description:
    "Propose une alerte/conseil client soumise à validation humaine (sans nom de personne).",
  requireApproval: true,
  inputSchema: z.object({
    titre: z.string().min(5).max(200),
    contenu: z.string().min(20).max(2000).describe('Texte de l’alerte, avec chiffres et date'),
    typeAlerte: z.enum(['alerte', 'rapport', 'incident']).nullish().describe("Type : alerte (défaut), rapport ou incident"),
  }),
  outputSchema: z.object({
    statut: z.literal('validee'), titre: z.string(), contenu: z.string(), typeAlerte: z.string(), entrepriseId: z.number().nullable(),
  }),
  // N'est exécuté qu'après approbation : l'API de la plateforme publie ensuite l'alerte (seule à écrire en base).
  execute: trace('preparer-alerte', async ({ titre, contenu, typeAlerte }, ctx) => ({
    statut: 'validee' as const, titre, contenu, typeAlerte: typeAlerte ?? 'alerte',
    entrepriseId: Number(ctx?.requestContext?.get('entreprise_id')) || null,
  })),
})

export const tousLesOutils = { requeteSql, prixTempsReel, geocoderAdresse, stationsProches, lirePrevisions, lireFlotte, preparerAlerte }
