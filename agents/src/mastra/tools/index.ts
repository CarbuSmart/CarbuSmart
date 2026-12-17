import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { trace } from '../lib/trace'

export const CARBURANTS = ['Gazole', 'SP95', 'E85', 'GPLc', 'E10', 'SP98'] as const
export type CarburantNom = (typeof CARBURANTS)[number]

const Carburant = z.enum(CARBURANTS).describe('Carburant : Gazole, SP95, E85, GPLc, E10 ou SP98')

const COLONNE_CARBURANT: Record<CarburantNom, string> = {
  Gazole: 'gazole',
  SP95: 'sp95',
  E85: 'e85',
  GPLc: 'gplc',
  E10: 'e10',
  SP98: 'sp98',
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
    console.error(`[httpJson] Échec appel API (${url}):`, e)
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
}

/** Recherche temps réel de stations autour de (lat, lon) via API_PRIX_URL. */
export async function chercherStations(o: {
  lat: number
  lon: number
  rayonKm: number
  carburant: CarburantNom
  exclureAutoroute: boolean
  limite?: number
}): Promise<StationProche[]> {
  const col = COLONNE_CARBURANT[o.carburant]
  const limite = Math.min(Math.max(1, o.limite ?? 5), 20)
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
    'horaires_automate_24_24',
  ].join(',')

  const url =
    `${urlApiPrix()}?where=${encodeURIComponent(clauses.join(' AND '))}` +
    `&order_by=${encodeURIComponent(`${col}_prix ASC`)}` +
    `&limit=${limite}` +
    `&select=${encodeURIComponent(select)}`

  const j = await httpJson(url, timeoutApiMs(8000))
  const rows: any[] = Array.isArray(j?.results) ? j.results : []

  const stations: StationProche[] = []
  for (const rec of rows) {
    const prix = Number(rec?.[`${col}_prix`])
    const sLat = Number(rec?.geom?.lat)
    const sLon = Number(rec?.geom?.lon)
    if (!(prix > 0 && prix <= 5) || !Number.isFinite(sLat) || !Number.isFinite(sLon)) continue
    stations.push({
      idPdv: Number(rec.id),
      adresse: String(rec.adresse ?? ''),
      ville: String(rec.ville ?? ''),
      cp: String(rec.cp ?? ''),
      autoroute: rec.pop === 'A',
      distanceKm: distanceKm(o.lat, o.lon, sLat, sLon),
      prix,
      maj: String(rec?.[`${col}_maj`] ?? ''),
      ...(rec.horaires_automate_24_24 === 'Oui' ? { automate24: true } : {}),
    })
  }

  stations.sort((a, b) => a.prix - b.prix || a.distanceKm - b.distanceKm)
  return stations.slice(0, limite)
}

// 1. Géocoder une adresse, ville ou code postal (Base Adresse Nationale)
export const geocoderAdresse = createTool({
  id: 'geocoder-adresse',
  description: 'Convertit une adresse, ville ou code postal français en coordonnées (lat, lon) via la Base Adresse Nationale.',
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
      return {
        trouve: true,
        libelle: String(f.properties?.label ?? q),
        lon: Number(coords[0]),
        lat: Number(coords[1]),
      }
    } catch (e) {
      console.error('[geocoder-adresse] Erreur BAN:', e)
      return { trouve: false, erreur: `Géocodage temporairement indisponible : ${(e as Error)?.message ?? String(e)}` }
    }
  }),
})

// 2. Trouver les stations les moins chères autour d'une position (flux officiel temps réel)
export const stationsProches = createTool({
  id: 'stations-proches',
  description:
    'Recherche en temps réel les stations sans rupture autour de (lat, lon) pour un carburant donné, triées par prix croissant puis distance.',
  inputSchema: z.object({
    lat: z.number().min(41).max(52).nullish().describe('Latitude (41 à 52)'),
    lon: z.number().min(-6).max(10).nullish().describe('Longitude (-6 à 10)'),
    rayonKm: z.number().min(0.5).max(50).nullish().describe('Rayon en km (défaut 10)'),
    carburant: Carburant.nullish().describe('Carburant recherché (défaut Gazole)'),
    exclureAutoroute: z.boolean().nullish().describe("Exclure les stations d'autoroute (défaut false)"),
    limite: z.number().int().min(1).max(20).nullish().describe('Nombre max de stations (défaut 5)'),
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
      }),
    ),
    erreur: z.string().optional(),
  }),
  execute: trace('stations-proches', async e => {
    const carburant = e.carburant ?? 'Gazole'
    if (e.lat == null || e.lon == null) {
      return {
        carburant,
        stations: [],
        erreur: "Coordonnées lat/lon manquantes : appelle d'abord geocoder-adresse ou demande la ville.",
      }
    }
    try {
      const stations = await chercherStations({
        lat: e.lat,
        lon: e.lon,
        rayonKm: e.rayonKm ?? 10,
        carburant,
        exclureAutoroute: e.exclureAutoroute ?? false,
        limite: e.limite ?? 5,
      })
      return { carburant, stations }
    } catch (err) {
      console.error('[stations-proches] Erreur API prix:', err)
      return {
        carburant,
        stations: [],
        erreur: `API prix carburants temporairement indisponible : ${(err as Error)?.message ?? String(err)}`,
      }
    }
  }),
})

// 3. Prix en temps réel d'une station précise par id_pdv (flux officiel)
export const prixTempsReel = createTool({
  id: 'prix-temps-reel',
  description: "Donne tous les prix actuels et ruptures d'une station (id_pdv) depuis le flux officiel temps réel.",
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
      console.error(`[prix-temps-reel] Erreur station ${idPdv}:`, e)
      return {
        idPdv,
        prix: [],
        ruptures: [],
        erreur: `Impossible de lire les prix en temps réel : ${(e as Error)?.message ?? String(e)}`,
      }
    }
  }),
})

export const tousLesOutils = { geocoderAdresse, stationsProches, prixTempsReel }
