import { BadRequestException, Controller, Get, Injectable, NotFoundException, Param, Query } from '@nestjs/common'
import { z } from 'zod'
import { CARBURANTS, Carburant, Db, ID_CARBURANT, instantReference } from './db'

export const CarburantZ = z.enum(CARBURANTS)

export function valider<T extends z.ZodTypeAny>(schema: T, v: unknown): z.infer<T> {
  const r = schema.safeParse(v)
  if (!r.success) throw new BadRequestException(r.error.issues.map(i => `${i.path.join('.') || 'requête'} : ${i.message}`).join(' ; '))
  return r.data
}

export const RechercheZ = z.object({
  // Bornes couvrant la France métropolitaine et les DROM (971–976)
  lat: z.coerce.number().min(-22).max(52).optional(),
  lon: z.coerce.number().min(-63).max(57).optional(),
  adresse: z.string().trim().min(2).max(120).optional(),
  rayon: z.coerce.number().min(1).max(50).default(10),
  carburant: CarburantZ.default('Gazole'),
  autoroute: z.enum(['inclure', 'exclure']).default('inclure'),
}).refine(q => q.adresse || (q.lat !== undefined && q.lon !== undefined), 'donnez une adresse ou une position (lat, lon)')

/** Stations du rayon avec leur statut : la recherche ne masque rien, elle explique pourquoi une station est écartée. */
const SQL_AUTOUR = `
WITH p AS (SELECT $1::float lat, $2::float lon, $3::float rayon, $4::smallint carb, $5::timestamp instant),
cand AS (
  SELECT s.*, 2 * 6371 * asin(sqrt(power(sin(radians(s.lat - p.lat) / 2), 2)
         + cos(radians(p.lat)) * cos(radians(s.lat)) * power(sin(radians(s.lon - p.lon) / 2), 2))) AS distance_km
  FROM v_station s, p
  WHERE s.lat BETWEEN p.lat - p.rayon / 111.0 AND p.lat + p.rayon / 111.0
    AND s.lon BETWEEN p.lon - p.rayon / (111.0 * cos(radians(p.lat))) AND p.lon + p.rayon / (111.0 * cos(radians(p.lat))))
SELECT c.id_pdv::text AS id, c.adresse, c.ville, c.cp, c.type_implantation = 'A' AS autoroute, c.lat, c.lon,
       round(c.distance_km::numeric, 2)::float AS distance_km,
       d.prix_carburant::float AS prix, d.date_maj AS mise_a_jour,
       EXISTS (SELECT 1 FROM rupture r WHERE r.id_pdv = c.id_pdv AND r.carburant_id = p.carb
               AND r.rupture_debut <= p.instant AND (r.rupture_fin IS NULL OR r.rupture_fin > p.instant)) AS rupture,
       (c.fermeture_type IS NOT NULL AND c.fermeture_debut <= p.instant AND (c.fermeture_fin IS NULL OR c.fermeture_fin >= p.instant)) AS fermeture_temporaire,
       EXISTS (SELECT 1 FROM station_service ss JOIN service sv USING (service_id)
               WHERE ss.id_pdv = c.id_pdv AND sv.service = 'Automate CB 24/24') AS automate_24,
       CASE WHEN EXISTS (SELECT 1 FROM station_service ss JOIN service sv USING (service_id)
                         WHERE ss.id_pdv = c.id_pdv AND sv.service = 'Automate CB 24/24') THEN 'ouvert'
            WHEN hy.statut = 'Ouvert' AND (
                 (hy.ouverture_1 IS NOT NULL AND hy.fermeture_1 < hy.ouverture_1 AND p.instant::time <= hy.fermeture_1)
              OR (hy.ouverture_2 IS NOT NULL AND hy.fermeture_2 < hy.ouverture_2 AND p.instant::time <= hy.fermeture_2)
            ) THEN 'ouvert'
            WHEN h.statut IS NULL OR h.statut = 'Non renseigne' THEN 'inconnu'
            WHEN h.statut = 'Ferme' THEN 'ferme'
            WHEN (h.ouverture_1 IS NOT NULL AND (
                   (h.ouverture_1 <= h.fermeture_1 AND p.instant::time BETWEEN h.ouverture_1 AND h.fermeture_1)
                OR (h.fermeture_1 < h.ouverture_1 AND (p.instant::time >= h.ouverture_1 OR p.instant::time <= h.fermeture_1))
                 ))
              OR (h.ouverture_2 IS NOT NULL AND (
                   (h.ouverture_2 <= h.fermeture_2 AND p.instant::time BETWEEN h.ouverture_2 AND h.fermeture_2)
                OR (h.fermeture_2 < h.ouverture_2 AND (p.instant::time >= h.ouverture_2 OR p.instant::time <= h.fermeture_2))
                 )) THEN 'ouvert'
            ELSE 'ferme' END AS ouverture
FROM cand c CROSS JOIN p
LEFT JOIN v_dernier_prix d ON d.id_pdv = c.id_pdv AND d.carburant_id = p.carb
LEFT JOIN horaire h ON h.id_pdv = c.id_pdv
     AND h.jour = (ARRAY['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'])[extract(dow FROM p.instant)::int + 1]
LEFT JOIN horaire hy ON hy.id_pdv = c.id_pdv
     AND hy.jour = (ARRAY['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'])[extract(dow FROM (p.instant - interval '1 day'))::int + 1]
WHERE c.distance_km <= p.rayon
ORDER BY d.prix_carburant NULLS LAST, c.distance_km
LIMIT 300`

export type StationAutour = {
  id: string; adresse: string; ville: string; cp: string; autoroute: boolean; lat: number; lon: number; distanceKm: number
  prix: number | null; miseAJour: string | null; ouverture: 'ouvert' | 'ferme' | 'inconnu'; automate24: boolean; prixAncien: boolean
  raisonExclusion: null | 'rupture' | 'fermeture_temporaire' | 'fermee_a_cette_heure' | 'autoroute' | 'sans_prix' | 'prix_ancien'
}

/** Règle métier de la « station la moins chère » : ouverte (ou automate 24/24), sans rupture, prix de moins de 7 jours. */
export function classer(rows: any[], instant: string, exclureAutoroute: boolean): StationAutour[] {
  const ref = new Date(instant.replace(' ', 'T')).getTime()
  return rows.map(r => {
    const maj = r.mise_a_jour ? new Date(r.mise_a_jour) : null
    const prixAncien = !!maj && ref - maj.getTime() > 7 * 864e5
    const automate24 = Boolean(r.automate_24)
    const ouverture: StationAutour['ouverture'] = automate24 ? 'ouvert' : r.ouverture
    const raison: StationAutour['raisonExclusion'] =
      r.prix == null ? 'sans_prix'
      : r.rupture ? 'rupture'
      : r.fermeture_temporaire ? 'fermeture_temporaire'
      : ouverture === 'ferme' ? 'fermee_a_cette_heure'
      : exclureAutoroute && r.autoroute ? 'autoroute'
      : prixAncien ? 'prix_ancien'
      : null
    return {
      id: r.id, adresse: r.adresse, ville: r.ville, cp: r.cp, autoroute: r.autoroute, lat: r.lat, lon: r.lon,
      distanceKm: r.distance_km, prix: r.prix, miseAJour: maj?.toISOString() ?? null, ouverture, automate24, prixAncien,
      raisonExclusion: raison,
    }
  })
}

/** Sélectionne la moins chère confirmée ouverte (n'oriente jamais en tête vers des horaires inconnus). */
export function choisirMoinsChere(stations: StationAutour[]): StationAutour | null {
  const eligibles = stations.filter(s => !s.raisonExclusion)
  return eligibles.find(s => s.ouverture === 'ouvert') ?? null
}

@Injectable()
export class Geocodeur {
  constructor(private readonly db: Db) {}

  /** Base Adresse Nationale (adresse seule, aucune donnée personnelle), repli sur les communes de la base. */
  async localiser(adresse: string): Promise<{ lat: number; lon: number; libelle: string; source: string }> {
    try {
      const url = `${process.env.GEOCODAGE_URL ?? 'https://api-adresse.data.gouv.fr'}/search/?limit=1&q=${encodeURIComponent(adresse)}`
      const r = await fetch(url, { signal: AbortSignal.timeout(4000) })
      if (r.ok) {
        const f = (await r.json()).features?.[0]
        if (f && f.properties?.score > 0.4) {
          const [lon, lat] = f.geometry.coordinates
          return { lat, lon, libelle: f.properties.label, source: 'ban' }
        }
      }
    } catch { /* repli ci-dessous */ }
    const cp = adresse.match(/\b\d{5}\b/)?.[0] ?? ''
    const ville = adresse.replace(/\b\d{5}\b/, '').trim()
    const rows = await this.db.lire(
      `SELECT avg(lat)::float lat, avg(lon)::float lon, min(ville) ville, min(cp) cp FROM v_station
       WHERE ($1 <> '' AND cp = $1) OR ($2 <> '' AND upper(ville) = upper($2))`, [cp, ville])
    if (rows[0]?.lat == null) throw new NotFoundException(`Adresse introuvable : ${adresse}`)
    return { lat: rows[0].lat, lon: rows[0].lon, libelle: `${rows[0].ville} (${rows[0].cp})`, source: 'base' }
  }
}

@Injectable()
export class StationsService {
  private carte = new Map<Carburant, { t: number; journalId: number | null; data: unknown }>()
  constructor(private readonly db: Db, private readonly geo: Geocodeur) {}

  async autour(q: z.infer<typeof RechercheZ>) {
    const centre = q.adresse ? await this.geo.localiser(q.adresse) : { lat: q.lat!, lon: q.lon!, libelle: 'Ma position', source: 'navigateur' }
    const instant = await instantReference(this.db)
    const rows = await this.db.lire(SQL_AUTOUR, [centre.lat, centre.lon, q.rayon, ID_CARBURANT[q.carburant], instant])
    const stations = classer(rows, instant, q.autoroute === 'exclure')
    return {
      centre, instant, carburant: q.carburant, rayonKm: q.rayon,
      moinsChere: choisirMoinsChere(stations),
      stations,
      ecartees: stations.reduce<Record<string, number>>((a, s) => (s.raisonExclusion && (a[s.raisonExclusion] = (a[s.raisonExclusion] ?? 0) + 1), a), {}),
    }
  }

  private async dernierJournalCollecte(): Promise<number | null> {
    try {
      const rows = await this.db.lire<{ id: number | null }>(
        `SELECT max(id_journal)::int AS id FROM journal_collecte WHERE statut IN ('SUCCES', 'PARTIEL')`,
      )
      return rows[0]?.id ?? null
    } catch {
      return null
    }
  }

  /** Points compacts de toutes les stations pour la carte de France (invalidés dès qu'une nouvelle collecte aboutit, max 10 min). */
  async pointsCarte(carburant: Carburant) {
    const c = this.carte.get(carburant)
    const journalId = await this.dernierJournalCollecte()
    const collecteIdentique = journalId === null || c?.journalId === journalId
    if (c && collecteIdentique && Date.now() - c.t < 600_000) return c.data
    const rows = await this.db.lire(
      `SELECT s.id_pdv::text id, round(s.lat::numeric, 5)::float lat, round(s.lon::numeric, 5)::float lon, s.type_implantation = 'A' a, s.adresse ad, s.ville v,
              d.prix_carburant::float p, d.date_maj m
       FROM v_station s JOIN v_dernier_prix d ON d.id_pdv = s.id_pdv AND d.carburant_id = $1
       WHERE s.lat IS NOT NULL`, [ID_CARBURANT[carburant]])
    const data = { carburant, instant: await instantReference(this.db), stations: rows }
    this.carte.set(carburant, { t: Date.now(), journalId, data })
    return data
  }

  async fiche(id: string) {
    if (!/^\d{6,9}$/.test(id)) throw new BadRequestException('identifiant de station invalide')
    const instant = await instantReference(this.db)
    const [s] = await this.db.lire(`SELECT id_pdv::text id, adresse, ville, cp, type_implantation = 'A' autoroute, lat, lon FROM v_station WHERE id_pdv = $1`, [id])
    if (!s) throw new NotFoundException('station inconnue')
    const [prix, ruptures, horaires, services] = await Promise.all([
      this.db.lire(`SELECT c.carburant, d.prix_carburant::float prix, d.date_maj mise_a_jour FROM v_dernier_prix d JOIN carburant c USING (carburant_id) WHERE d.id_pdv = $1 ORDER BY c.carburant_id`, [id]),
      this.db.lire(`SELECT c.carburant, r.rupture_debut debut, r.rupture_type type FROM rupture r JOIN carburant c USING (carburant_id)
                    WHERE r.id_pdv = $1 AND r.rupture_debut <= $2 AND (r.rupture_fin IS NULL OR r.rupture_fin > $2)`, [id, instant]),
      this.db.lire(`SELECT jour, statut, ouverture_1::text, fermeture_1::text, ouverture_2::text, fermeture_2::text FROM horaire WHERE id_pdv = $1
                    ORDER BY array_position(ARRAY['Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi','Dimanche']::varchar[], jour)`, [id]),
      this.db.lire(`SELECT sv.service FROM station_service ss JOIN service sv USING (service_id) WHERE ss.id_pdv = $1 ORDER BY 1`, [id]).catch(() => []),
    ])
    return { ...s, instant, prix, ruptures, horaires, services: services.map((x: any) => x.service) }
  }
}

@Controller('stations')
export class StationsController {
  constructor(private readonly svc: StationsService) {}

  /** Carte et liste autour d'une position ou d'une adresse, avec la moins chère du rayon. */
  @Get()
  autour(@Query() q: unknown) {
    return this.svc.autour(valider(RechercheZ, q))
  }

  @Get('carte')
  carte(@Query('carburant') c: unknown) {
    return this.svc.pointsCarte(valider(CarburantZ.default('Gazole'), c))
  }

  @Get(':id')
  fiche(@Param('id') id: string) {
    return this.svc.fiche(id)
  }
}
