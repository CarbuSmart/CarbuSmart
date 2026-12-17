import { createTool } from '@mastra/core/tools'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import {
  estBaseConfiguree,
  LIMITE_LIGNES,
  lire,
  messageErreurPg,
  nettoyerErreurPg,
  RequeteRefusee,
  selectLimite,
} from '../lib/db'
import { trace } from '../lib/trace'

export const CARBURANTS = ['Gazole', 'SP95', 'E85', 'GPLc', 'E10', 'SP98'] as const
export type CarburantNom = (typeof CARBURANTS)[number]

const Carburant = z.enum(CARBURANTS).describe('Carburant : Gazole, SP95, E85, GPLc, E10 ou SP98')

const ID_CARBURANT: Record<CarburantNom, number> = {
  Gazole: 1,
  SP95: 2,
  E85: 3,
  GPLc: 4,
  E10: 5,
  SP98: 6,
}

const COLONNE_CARBURANT: Record<CarburantNom, string> = {
  Gazole: 'gazole',
  SP95: 'sp95',
  E85: 'e85',
  GPLc: 'gplc',
  E10: 'e10',
  SP98: 'sp98',
}

export function normaliserCarburant(valeur?: string | null): CarburantNom {
  const brut = (valeur ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase()
  if (!brut || brut === 'GAZOLE' || brut === 'DIESEL' || brut === 'GASOIL' || brut === 'B7') return 'Gazole'
  if (brut === 'E10' || brut === 'SP95-E10' || brut === 'SP95 E10') return 'E10'
  if (brut === 'SP95' || brut === 'E5') return 'SP95'
  if (brut === 'SP98') return 'SP98'
  if (brut === 'E85' || brut === 'SUPERETHANOL') return 'E85'
  if (brut === 'GPLC' || brut === 'GPL') return 'GPLc'
  return 'Gazole'
}

const ALIAS_DEPARTEMENTS: Record<string, string> = {
  var: '83',
  'bouches-du-rhone': '13',
  'alpes-maritimes': '06',
  vaucluse: '84',
  'alpes-de-haute-provence': '04',
  'hautes-alpes': '05',
}

export const DEFAULT_API_PRIX_URL =
  'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/records'
export const DEFAULT_API_ADRESSE_URL = 'https://api-adresse.data.gouv.fr/search/'

function urlApiPrix(): string {
  return process.env.API_PRIX_URL?.trim() || DEFAULT_API_PRIX_URL
}

function urlApiAdresse(): string {
  return process.env.API_ADRESSE_URL?.trim() || DEFAULT_API_ADRESSE_URL
}

function timeoutApiMs(plafondMs = 8000): number {
  const brut = Number(process.env.CARBUSMART_TIMEOUT_MS)
  if (Number.isFinite(brut) && brut > 0) return Math.min(brut, plafondMs)
  return plafondMs
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180
  const x =
    Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2
  return Math.round(12742 * Math.asin(Math.sqrt(x)) * 100) / 100
}

function normaliserDepartement(valeur: string | null | undefined): string | null {
  const brut = (valeur ?? '').trim()
  if (!brut) return null
  const upper = brut.toUpperCase()
  if (/^(\d{2}|2A|2B|97\d)$/.test(upper)) return upper
  const cle = brut.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '-')
  if (ALIAS_DEPARTEMENTS[cle]) return ALIAS_DEPARTEMENTS[cle]
  return brut.length >= 2 ? brut : null
}

async function httpJson(url: string, timeoutMs = timeoutApiMs()): Promise<any> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error(`Timeout API après ${timeoutMs} ms`)), timeoutMs)
  try {
    const r = await fetch(url, {
      signal: ac.signal,
      headers: { 'User-Agent': 'CarbuSmart-agents/1.0' },
    })
    if (!r.ok) {
      throw new Error(`HTTP ${r.status} ${r.statusText}`.trim())
    }
    return await r.json()
  } catch (e) {
    console.error(`[httpJson] Échec appel API (${url}):`, (e as Error)?.message ?? e)
    throw new Error(`Service externe indisponible : ${(e as Error)?.message ?? String(e)}`)
  } finally {
    clearTimeout(timer)
  }
}

export type StationProche = {
  idPdv: number
  adresse: string
  ville: string
  cp: string
  autoroute: boolean
  distanceKm: number
  prix: number
  maj: string
  automate24?: boolean
  ouverture?: 'ouvert' | 'inconnu'
}

const JOURS_FR = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'] as const

function parserJson(v: unknown): any {
  if (!v) return null
  if (typeof v === 'object') return v
  if (typeof v !== 'string') return null
  try {
    return JSON.parse(v)
  } catch {
    return null
  }
}

function hhmmVersMinutes(val: unknown): number | null {
  const m = /^(\d{1,2})[.:h](\d{2})$/.exec(String(val ?? '').trim())
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

function plagesDuJour(jourObj: any): Array<[number, number]> {
  if (!jourObj || jourObj['@ferme'] === '1') return []
  const brut = jourObj.horaire
  const arr = Array.isArray(brut) ? brut : brut ? [brut] : []
  const out: Array<[number, number]> = []
  for (const p of arr) {
    const o = hhmmVersMinutes(p?.['@ouverture'])
    const f = hhmmVersMinutes(p?.['@fermeture'])
    if (o !== null && f !== null) out.push([o, f])
  }
  if (out.length === 1 && out[0][0] === 0 && out[0][1] === 0) return [[0, 1440]]
  return out
}

export function evaluerOuvertureOpenData(rec: any, instantIso: string): 'ouvert' | 'ferme' | 'inconnu' {
  const hor = parserJson(rec?.horaires)
  if (rec?.horaires_automate_24_24 === 'Oui' || hor?.['@automate-24-24'] === '1') {
    return 'ouvert'
  }
  const joursRaw = hor?.jour
  const jours: any[] = Array.isArray(joursRaw) ? joursRaw : joursRaw ? [joursRaw] : []
  if (!jours.length) return 'inconnu'

  const d = new Date(instantIso)
  const parisStr = Number.isNaN(d.getTime())
    ? new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Paris' })
    : d.toLocaleString('sv-SE', { timeZone: 'Europe/Paris' })
  const [datePart, timePart] = parisStr.split(' ')
  const [hh, mm] = (timePart ?? '12:00').split(':').map(Number)
  const minutes = (hh || 0) * 60 + (mm || 0)
  const jourIdx = new Date(`${datePart}T12:00:00Z`).getUTCDay()
  const nomAuj = JOURS_FR[jourIdx]
  const nomHier = JOURS_FR[(jourIdx + 6) % 7]

  const jHier = jours.find(j => j?.['@nom'] === nomHier)
  for (const [o, f] of plagesDuJour(jHier)) {
    if (f < o && minutes <= f) return 'ouvert'
  }

  const jAuj = jours.find(j => j?.['@nom'] === nomAuj)
  if (!jAuj) return 'inconnu'
  if (jAuj['@ferme'] === '1') return 'ferme'
  const plages = plagesDuJour(jAuj)
  if (!plages.length) return 'inconnu'
  for (const [o, f] of plages) {
    if (o <= f ? minutes >= o && minutes <= f : minutes >= o || minutes <= f) {
      return 'ouvert'
    }
  }
  return 'ferme'
}

/** Recherche temps réel de stations autour de (lat, lon) via API_PRIX_URL. */
export async function chercherStations(o: {
  lat: number
  lon: number
  rayonKm: number
  carburant: CarburantNom
  exclureAutoroute: boolean
  instant?: string
  limite?: number
}): Promise<StationProche[]> {
  const col = COLONNE_CARBURANT[o.carburant]
  const limite = Math.min(Math.max(1, o.limite ?? 5), 5)
  const instant = o.instant ?? new Date().toISOString()
  const refMs = Date.parse(instant)
  const clauses = [
    `within_distance(geom, geom'POINT(${o.lon} ${o.lat})', ${o.rayonKm}km)`,
    `${col}_prix > 0`,
    `${col}_prix <= 5`,
    `${col}_rupture_type is null`,
  ]
  if (o.exclureAutoroute) {
    clauses.push(`pop != 'A'`)
  }

  const select = [
    'id',
    'adresse',
    'ville',
    'cp',
    'pop',
    'geom',
    `${col}_prix`,
    `${col}_maj`,
    'horaires',
    'horaires_automate_24_24',
  ].join(',')

  const url =
    `${urlApiPrix()}?where=${encodeURIComponent(clauses.join(' AND '))}` +
    `&order_by=${encodeURIComponent(`${col}_prix ASC`)}` +
    `&limit=20` +
    `&select=${encodeURIComponent(select)}`

  const j = await httpJson(url, timeoutApiMs(8000))
  const rows: any[] = Array.isArray(j?.results) ? j.results : []

  const stations: StationProche[] = []
  for (const rec of rows) {
    const prix = Number(rec?.[`${col}_prix`])
    const sLat = Number(rec?.geom?.lat)
    const sLon = Number(rec?.geom?.lon)
    if (!(prix > 0 && prix <= 5) || !Number.isFinite(sLat) || !Number.isFinite(sLon)) continue

    const majRaw = String(rec?.[`${col}_maj`] ?? '')
    const majMs = Date.parse(majRaw)
    if (Number.isFinite(refMs) && Number.isFinite(majMs) && refMs - majMs > 7 * 864e5) continue

    const ouverture = evaluerOuvertureOpenData(rec, instant)
    if (ouverture === 'ferme') continue

    const hor = parserJson(rec?.horaires)
    const automate24 = rec?.horaires_automate_24_24 === 'Oui' || hor?.['@automate-24-24'] === '1'
    stations.push({
      idPdv: Number(rec.id),
      adresse: String(rec.adresse ?? ''),
      ville: String(rec.ville ?? ''),
      cp: String(rec.cp ?? ''),
      autoroute: rec.pop === 'A',
      distanceKm: distanceKm(o.lat, o.lon, sLat, sLon),
      prix,
      maj: majRaw,
      ...(automate24 ? { automate24: true } : {}),
      ouverture,
    })
  }

  stations.sort((a, b) => a.prix - b.prix || a.distanceKm - b.distanceKm)
  return stations.slice(0, limite)
}

// 1. Géocoder une adresse, ville ou code postal (API_ADRESSE_URL uniquement)
export const geocoderAdresse = createTool({
  id: 'geocoder-adresse',
  description: 'Convertit une adresse, ville ou code postal français en (lat, lon) via la Base Adresse Nationale.',
  inputSchema: z.object({
    adresse: z.string().nullish().describe('Adresse, ville ou code postal français'),
  }),
  outputSchema: z.object({
    trouve: z.boolean(),
    libelle: z.string().optional(),
    lat: z.number().optional(),
    lon: z.number().optional(),
    erreur: z.string().optional(),
  }),
  execute: trace('geocoder-adresse', async ({ adresse }) => {
    const q = (adresse ?? '').trim()
    if (q.length < 2) {
      return { trouve: false, erreur: 'Adresse, ville ou code postal manquant (au moins 2 caractères).' }
    }
    try {
      const j = await httpJson(`${urlApiAdresse()}?q=${encodeURIComponent(q)}&limit=1`, timeoutApiMs(6000))
      const f = j?.features?.[0]
      const coords = f?.geometry?.coordinates
      if (!f || !Array.isArray(coords) || coords.length < 2) {
        return { trouve: false, erreur: `Aucun résultat géographique pour « ${q} ».` }
      }
      if (typeof f.properties?.score === 'number' && f.properties.score <= 0.4) {
        return { trouve: false, erreur: `Adresse trop imprécise pour « ${q} ».` }
      }
      return {
        trouve: true,
        libelle: String(f.properties?.label ?? q),
        lon: Number(coords[0]),
        lat: Number(coords[1]),
      }
    } catch (e) {
      console.error('[geocoder-adresse] Erreur BAN:', (e as Error)?.message ?? e)
      return { trouve: false, erreur: 'Service de géocodage temporairement indisponible.' }
    }
  }),
})

// 2. Trouver les stations les moins chères autour d'une position (API_PRIX_URL uniquement)
export const stationsProches = createTool({
  id: 'stations-proches',
  description: 'Top 5 stations temps réel sans rupture autour de (lat, lon), triées par prix.',
  inputSchema: z.object({
    lat: z.number().nullish().describe('Latitude en France métropolitaine (41 à 52)'),
    lon: z.number().nullish().describe('Longitude en France métropolitaine (-6 à 10)'),
    rayonKm: z.number().min(1).max(50).nullish().describe('Rayon en km (1 à 50, défaut 10)'),
    carburant: z.string().nullish().describe('Carburant : Gazole, SP95, E85, GPLc, E10 ou SP98 (défaut Gazole)'),
    exclureAutoroute: z.boolean().nullish().describe('Exclure autoroutes (défaut false)'),
    instant: z.string().nullish().describe('Optionnel (ignoré en flux temps réel)'),
    limite: z.number().int().min(1).max(20).nullish().describe('Nombre max (défaut 5, plafonné à 5)'),
  }),
  outputSchema: z.object({
    carburant: z.string(),
    stations: z.array(
      z.object({
        idPdv: z.number(),
        adresse: z.string(),
        ville: z.string(),
        cp: z.string(),
        autoroute: z.boolean(),
        distanceKm: z.number(),
        prix: z.number(),
        maj: z.string(),
        automate24: z.boolean().optional(),
        ouverture: z.enum(['ouvert', 'inconnu']).optional(),
      }),
    ),
    erreur: z.string().optional(),
  }),
  execute: trace('stations-proches', async e => {
    const carburant = normaliserCarburant(e.carburant)
    const exclureAutoroute = e.exclureAutoroute ?? false
    const instant = e.instant ?? new Date().toISOString()
    if (e.lat == null || e.lon == null) {
      return {
        carburant,
        stations: [],
        erreur: "Coordonnées lat/lon manquantes : appelle d'abord geocoder-adresse ou demande la ville.",
      }
    }
    let lat = e.lat
    let lon = e.lon
    if (lat >= -6 && lat <= 10 && lon >= 41 && lon <= 52) {
      ;[lat, lon] = [lon, lat]
    }
    const rayonInitial = e.rayonKm ?? 10
    try {
      let stations = await chercherStations({
        lat,
        lon,
        rayonKm: rayonInitial,
        carburant,
        exclureAutoroute,
        instant,
        limite: e.limite ?? 5,
      })
      if (stations.length === 0 && rayonInitial < 20) {
        stations = await chercherStations({
          lat,
          lon,
          rayonKm: 20,
          carburant,
          exclureAutoroute,
          instant,
          limite: e.limite ?? 5,
        })
      }
      if (stations.length === 0) {
        console.error('[stations-proches] 0 stations retournées:', { lat, lon, rayonInitial, carburant, exclureAutoroute })
      }
      return { carburant, stations }
    } catch (err) {
      console.error('[stations-proches] Erreur API prix:', (err as Error)?.message ?? err)
      return {
        carburant,
        stations: [],
        erreur: 'API temps réel des prix carburants temporairement indisponible.',
      }
    }
  }),
})

// 3. Prix en temps réel d'une station précise par id_pdv (API_PRIX_URL uniquement)
export const prixTempsReel = createTool({
  id: 'prix-temps-reel',
  description: "Donne les prix actuels et ruptures d'une station précise (id_pdv) depuis le flux officiel temps réel.",
  inputSchema: z.object({
    idPdv: z.number().int().positive().nullish().describe('Identifiant numérique de la station (id_pdv)'),
  }),
  outputSchema: z.object({
    idPdv: z.number(),
    adresse: z.string().optional(),
    ville: z.string().optional(),
    cp: z.string().optional(),
    autoroute: z.boolean().optional(),
    prix: z.array(z.object({ carburant: z.string(), prix: z.number(), maj: z.string() })),
    ruptures: z.array(z.string()),
    erreur: z.string().optional(),
  }),
  execute: trace('prix-temps-reel', async ({ idPdv }) => {
    if (!idPdv) {
      return { idPdv: 0, prix: [], ruptures: [], erreur: 'Identifiant station (idPdv) manquant.' }
    }
    try {
      const select = 'id,adresse,ville,cp,pop,prix,rupture'
      const url = `${urlApiPrix()}?where=${encodeURIComponent(`id=${idPdv}`)}&limit=1&select=${encodeURIComponent(select)}`
      const j = await httpJson(url, timeoutApiMs(8000))
      const rec = j?.results?.[0]
      if (!rec) {
        return { idPdv, prix: [], ruptures: [], erreur: `Station ${idPdv} introuvable dans le flux officiel.` }
      }

      const rawPrix = typeof rec.prix === 'string' ? JSON.parse(rec.prix) : rec.prix ?? []
      const arrPrix = Array.isArray(rawPrix) ? rawPrix : [rawPrix]
      const prix = arrPrix
        .map((p: any) => ({
          carburant: String(p['@nom'] ?? ''),
          prix: Number(p['@valeur']),
          maj: String(p['@maj'] ?? ''),
        }))
        .filter((p: { carburant: string; prix: number }) => p.carburant && p.prix > 0 && p.prix <= 5)

      const rawRup = typeof rec.rupture === 'string' ? JSON.parse(rec.rupture) : rec.rupture ?? []
      const arrRup = Array.isArray(rawRup) ? rawRup : rawRup ? [rawRup] : []
      const ruptures = arrRup.filter((r: any) => r && !r['@fin'] && r['@nom']).map((r: any) => String(r['@nom']))

      return {
        idPdv,
        adresse: String(rec.adresse ?? ''),
        ville: String(rec.ville ?? ''),
        cp: String(rec.cp ?? ''),
        autoroute: rec.pop === 'A',
        prix,
        ruptures,
      }
    } catch (e) {
      console.error(`[prix-temps-reel] Erreur station ${idPdv}:`, (e as Error)?.message ?? e)
      return {
        idPdv,
        prix: [],
        ruptures: [],
        erreur: 'Impossible de lire les prix temps réel pour cette station.',
      }
    }
  }),
})

function detecterCarburantDepuisSql(sql: string): CarburantNom {
  const norm = sql.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  for (const c of CARBURANTS) {
    if (norm.includes(c.toLowerCase())) return c
  }
  const matchId = /\bcarburant_id\s*=\s*([1-6])\b/i.exec(sql)
  if (matchId) {
    const trouve = CARBURANTS.find(c => ID_CARBURANT[c] === Number(matchId[1]))
    if (trouve) return trouve
  }
  return 'Gazole'
}

async function chargerDepJsonFallback(sql: string) {
  if (!/\b(departement|dep)\b/i.test(sql)) return null
  const depUrl = process.env.DEP_JSON_URL?.trim()
  let brut: any = null

  if (depUrl) {
    try {
      brut = await httpJson(depUrl, timeoutApiMs(6000))
    } catch (e) {
      console.error('[dep_json] Échec chargement DEP_JSON_URL:', (e as Error)?.message ?? e)
      return null
    }
  } else {
    const candidats = [
      process.env.CARBUSMART_DEP_JSON_PATH?.trim(),
      resolve(process.cwd(), 'dep.json'),
      resolve(process.cwd(), 'site/dep.json'),
      resolve(process.cwd(), '../site/dep.json'),
    ].filter((x): x is string => Boolean(x))
    for (const p of candidats) {
      if (!existsSync(p)) continue
      try {
        const parsed = JSON.parse(readFileSync(p, 'utf8'))
        if (parsed && parsed.type !== 'FeatureCollection') {
          brut = parsed
          break
        }
      } catch (e) {
        console.error(`[dep_json] Lecture impossible (${p}):`, (e as Error)?.message ?? e)
      }
    }
  }

  if (!brut || typeof brut !== 'object' || brut.type === 'FeatureCollection') return null
  const carburant = detecterCarburantDepuisSql(sql)
  const bloc = brut[carburant] ?? brut.dep?.[carburant]
  if (!bloc || typeof bloc !== 'object' || Array.isArray(bloc)) return null

  const lignes = Object.entries<any>(bloc)
    .map(([dep, val]) => {
      if (Array.isArray(val)) {
        return { departement: dep, carburant, prix_moyen: Number(val[0]), prix_min: Number(val[1]), nb_stations: Number(val[2] ?? 0) }
      }
      if (typeof val === 'number') {
        return { departement: dep, carburant, prix_moyen: val }
      }
      if (val && typeof val === 'object') {
        return {
          departement: dep,
          carburant,
          prix_moyen: Number(val.prixMoyen ?? val.prix_moyen ?? val.moyen),
        }
      }
      return null
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x && x.prix_moyen > 0 && x.prix_moyen <= 5))
    .sort((a, b) => a.prix_moyen - b.prix_moyen)
    .slice(0, 5)

  if (!lignes.length) return null
  return {
    disponible: true as const,
    source: 'dep_json' as const,
    colonnes: Object.keys(lignes[0]),
    lignes,
    tronque: Object.keys(bloc).length > 5,
  }
}

// 4. Requête SQL analytique en lecture seule (PostgreSQL READER_DATABASE_URL, repli optionnel DEP_JSON_URL)
export const requeteSql = createTool({
  id: 'requete-sql',
  description:
    'SELECT lecture seule sur datacarbu (S1 2026 : 2026-01-01..2026-06-30 ; aucune vue v_station/v_dernier_prix). ' +
    'Tables : carburant(carburant_id[1=Gazole,2=SP95,3=E85,4=GPLc,5=E10,6=SP98],carburant), ' +
    'prix(id_pdv,carburant_id,date_maj,prix_carburant), ' +
    'station(id_pdv,adresse,cp,id_commune,type_implantation), ' +
    'commune(id_commune,ville,id_arrondissement), ' +
    'arrondissement(id_arrondissement,id_departement), ' +
    'departement(id_departement,departement,id_region), ' +
    'prevision_prix(date_calcul,id_departement,carburant_id,date_cible,modele,horizon_j,prix_prevu,borne_basse,borne_haute,mae,modele_retenu). ' +
    "Filtrer prix_carburant > 0 AND prix_carburant <= 5 et borner date_maj (ex. >= '2026-06-23').",
  inputSchema: z.object({
    sql: z.string().nullish().describe('Requête SELECT ou WITH … SELECT, sans point-virgule final'),
    limite: z.number().int().min(1).max(50).nullish().describe('Max lignes (défaut 5, plafonné à 10)'),
  }),
  outputSchema: z.object({
    disponible: z.boolean(),
    raison: z.string().optional(),
    source: z.enum(['postgres', 'dep_json']).optional(),
    colonnes: z.array(z.string()),
    lignes: z.array(z.record(z.string(), z.unknown())),
    tronque: z.boolean(),
  }),
  execute: trace('requete-sql', async ({ sql, limite }) => {
    const reqSql = (sql ?? '').trim()
    if (reqSql.length < 10) {
      return { disponible: false, raison: 'Requête SQL manquante ou invalide.', colonnes: [], lignes: [], tronque: false }
    }

    if (!estBaseConfiguree()) {
      console.error('[requete-sql] READER_DATABASE_URL absente ou vide : connexion PostgreSQL désactivée.')
      const repli = await chargerDepJsonFallback(reqSql)
      if (repli) return repli
      return {
        disponible: false,
        raison: "La base de données analytique PostgreSQL n'est pas configurée.",
        colonnes: [],
        lignes: [],
        tronque: false,
      }
    }

    try {
      const r = await selectLimite(reqSql, [], limite ?? 5)
      if (!r.lignes.length) {
        const repli = await chargerDepJsonFallback(reqSql)
        if (repli) return repli
        return {
          disponible: false,
          raison: 'Aucune donnée analytique disponible en base pour cette requête.',
          source: 'postgres' as const,
          colonnes: r.colonnes,
          lignes: [],
          tronque: false,
        }
      }
      return { disponible: true, source: 'postgres' as const, ...r }
    } catch (err) {
      const info = nettoyerErreurPg(err)
      console.error('[requete-sql] Erreur PostgreSQL:', {
        code: info.code ?? 'UNKNOWN',
        message: info.message,
      })
      if (err instanceof RequeteRefusee) {
        return { disponible: false, raison: info.message, colonnes: [], lignes: [], tronque: false }
      }
      const repli = await chargerDepJsonFallback(reqSql)
      if (repli) return repli
      return {
        disponible: false,
        raison: messageErreurPg(err),
        colonnes: [],
        lignes: [],
        tronque: false,
      }
    }
  }),
})

// 5. Lire les prévisions J+7 sur PostgreSQL (table réelle prevision_prix)
export const lirePrevisions = createTool({
  id: 'lire-previsions',
  description: "Lit la prévision J+7 d'un carburant ('Gazole' ou 'E10') pour un département (code ex. '83' ou nom ex. 'Var') dans prevision_prix.",
  inputSchema: z.object({
    departement: z.string().nullish().describe("Code département à 2 chiffres (ex. '83') ou nom (ex. 'Var')"),
    carburant: z.string().nullish().describe('Carburant demandé (seuls Gazole et E10 sont couverts)'),
  }),
  outputSchema: z.object({
    disponible: z.boolean(),
    raison: z.string().optional(),
    departement: z.string().optional(),
    carburant: z.string().optional(),
    dateCalcul: z.string().nullable(),
    previsions: z.array(
      z.object({
        horizon: z.string(),
        zone: z.string(),
        prixPrevu: z.number(),
        borneBasse: z.number().optional(),
        borneHaute: z.number().optional(),
        mae: z.number().nullable().optional(),
        modele: z.string().optional(),
        dateCible: z.string().optional(),
      }),
    ),
  }),
  execute: trace('lire-previsions', async ({ departement, carburant }) => {
    const dep = normaliserDepartement(departement)
    const carb = normaliserCarburant(carburant)
    if (!dep) {
      return {
        disponible: false,
        carburant: carb,
        raison: "Département manquant ou invalide (attendu : code '83' ou nom 'Var').",
        dateCalcul: null,
        previsions: [],
      }
    }
    if (carb !== 'Gazole' && carb !== 'E10') {
      return {
        disponible: false,
        departement: dep,
        carburant: carb,
        raison: `Le modèle de prévision J+7 ne couvre que Gazole et E10 en métropole (aucune prévision disponible pour le ${carb}).`,
        dateCalcul: null,
        previsions: [],
      }
    }
    if (!estBaseConfiguree()) {
      console.error('[lire-previsions] READER_DATABASE_URL absente ou vide : prévisions PostgreSQL indisponibles.')
      return {
        disponible: false,
        departement: dep,
        carburant: carb,
        raison: "Les prévisions à 7 jours nécessitent la base PostgreSQL (non configurée actuellement).",
        dateCalcul: null,
        previsions: [],
      }
    }

    try {
      const estCode = /^(\d{2}|2A|2B|97\d)$/i.test(dep)
      const codeDep = estCode ? dep.toUpperCase() : ''
      const motifNom = `%${dep}%`
      let rows: Array<{
        date_calcul: string
        horizon: string
        zone: string
        prix_prevu: number
        borne_basse?: number
        borne_haute?: number
        mae?: number | null
        modele?: string
        date_cible?: string
      }>
      try {
        rows = await lire(
          `SELECT p.date_calcul::text,
                  ('J+' || p.horizon_j) AS horizon,
                  (p.id_departement || ' - ' || d.departement) AS zone,
                  p.prix_prevu::float AS prix_prevu,
                  p.borne_basse::float AS borne_basse,
                  p.borne_haute::float AS borne_haute,
                  p.mae::float AS mae,
                  p.modele,
                  p.date_cible::text
           FROM prevision_prix p
           JOIN departement d ON d.id_departement = p.id_departement
           WHERE p.carburant_id = $1
             AND (($2 <> '' AND p.id_departement = $2) OR d.departement ILIKE $3)
             AND p.modele_retenu = TRUE
             AND p.date_calcul = (
               SELECT max(p2.date_calcul)
               FROM prevision_prix p2
               JOIN departement d2 ON d2.id_departement = p2.id_departement
               WHERE p2.carburant_id = $1
                 AND (($2 <> '' AND p2.id_departement = $2) OR d2.departement ILIKE $3)
             )
           ORDER BY p.horizon_j
           LIMIT 7`,
          [ID_CARBURANT[carb], codeDep, motifNom],
        )
      } catch (errSchema: any) {
        if (errSchema?.code !== '42703') throw errSchema
        const motifZone = estCode ? `${dep.toUpperCase()} - %` : motifNom
        rows = await lire(
          `SELECT date_calcul::text, horizon, zone, prix_prevu::float AS prix_prevu
           FROM prevision_prix
           WHERE carburant = $1
             AND zone ILIKE $2
             AND date_calcul = (SELECT max(date_calcul) FROM prevision_prix WHERE carburant = $1 AND zone ILIKE $2)
           ORDER BY horizon, zone
           LIMIT 5`,
          [carb, motifZone],
        )
      }
      if (!rows.length) {
        return {
          disponible: false,
          departement: dep,
          carburant: carb,
          raison: `Aucune prévision disponible en base pour le ${carb} dans la zone « ${dep} » (prévisions disponibles uniquement pour Gazole et E10 en métropole).`,
          dateCalcul: null,
          previsions: [],
        }
      }
      return {
        disponible: true,
        departement: dep,
        carburant: carb,
        dateCalcul: rows[0].date_calcul,
        previsions: rows.map(r => ({
          horizon: r.horizon,
          zone: r.zone,
          prixPrevu: r.prix_prevu,
          ...(r.borne_basse != null ? { borneBasse: r.borne_basse } : {}),
          ...(r.borne_haute != null ? { borneHaute: r.borne_haute } : {}),
          ...(r.mae !== undefined ? { mae: r.mae } : {}),
          ...(r.modele ? { modele: r.modele } : {}),
          ...(r.date_cible ? { dateCible: r.date_cible } : {}),
        })),
      }
    } catch (err) {
      const info = nettoyerErreurPg(err)
      console.error('[lire-previsions] Erreur PostgreSQL:', {
        code: info.code ?? 'UNKNOWN',
        message: info.message,
      })
      return {
        disponible: false,
        departement: dep,
        carburant: carb,
        raison: messageErreurPg(err),
        dateCalcul: null,
        previsions: [],
      }
    }
  }),
})

export const tousLesOutils = { geocoderAdresse, stationsProches, prixTempsReel, requeteSql, lirePrevisions }
