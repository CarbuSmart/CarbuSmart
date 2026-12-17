import { Body, Controller, Get, Injectable, Post, Query } from '@nestjs/common'
import { z } from 'zod'
import { entrepriseAutorisee, Roles, User, Utilisateur } from './auth'
import { Db, ID_CARBURANT, instantReference } from './db'
import { CarburantZ, valider } from './stations'

const DepZ = z.string().regex(/^(\d{2}|2A|2B|97\d)$/, 'code département invalide')

const HistoriqueZ = z.object({
  departement: DepZ.default('83'),
  carburant: CarburantZ.default('Gazole'),
  jours: z.coerce.number().int().min(7).max(365).default(60),
})

export const SimulateurZ = z.object({
  vehicules: z.coerce.number().int().min(1).max(10000),
  litresParVehicule: z.coerce.number().min(100).max(200000),
  partAutoroute: z.coerce.number().min(0).max(100),
  objectifAutoroute: z.coerce.number().min(0).max(100).default(5),
  departement: DepZ.default('83'),
  carburant: CarburantZ.default('Gazole'),
}).refine(s => s.objectifAutoroute <= s.partAutoroute, { message: "l'objectif doit être inférieur ou égal à la part actuelle", path: ['objectifAutoroute'] })

/** Économie = litres déplacés de l'autoroute vers la route × écart de prix mesuré (jamais négatif). */
export function simuler(s: z.infer<typeof SimulateurZ>, ecart: number) {
  const litres = s.vehicules * s.litresParVehicule
  const litresDeplaces = litres * (s.partAutoroute - s.objectifAutoroute) / 100
  const economie = litresDeplaces * Math.max(0, ecart)
  return {
    litresAnnuels: Math.round(litres),
    litresDeplaces: Math.round(litresDeplaces),
    ecartEurL: Math.round(ecart * 1000) / 1000,
    economieAnnuelleEur: Math.round(economie),
    economieParVehiculeEur: Math.round(economie / s.vehicules),
  }
}

@Injectable()
export class AnalyseService {
  constructor(private readonly db: Db) {}

  async historique(q: z.infer<typeof HistoriqueZ>) {
    const fin = (await instantReference(this.db)).slice(0, 10)
    const jours = await this.db.lire(
      `SELECT p.date_maj::date::text AS date, round(avg(p.prix_carburant)::numeric, 4)::float AS prix, count(*)::int AS releves
       FROM prix p JOIN v_station s USING (id_pdv)
       WHERE p.carburant_id = $1 AND s.id_departement = $2 AND p.prix_carburant > 0 AND p.prix_carburant <= 5
         AND p.date_maj >= $3::date - $4::int AND p.date_maj < $3::date + 1
       GROUP BY 1 ORDER BY 1`, [ID_CARBURANT[q.carburant], q.departement, fin, q.jours])
    return { departement: q.departement, carburant: q.carburant, jours }
  }

  async previsions(departement: string, carburant: z.infer<typeof CarburantZ>) {
    const rows = await this.db.lire(
      `SELECT date_calcul::text, date_cible::text, horizon_j, modele, prix_prevu::float, borne_basse::float, borne_haute::float, mae::float, modele_retenu
       FROM prevision_prix WHERE id_departement = $1 AND carburant_id = $2
         AND date_calcul = (SELECT max(date_calcul) FROM prevision_prix WHERE id_departement = $1 AND carburant_id = $2)
       ORDER BY horizon_j`, [departement, ID_CARBURANT[carburant]])
    const retenu = rows.filter(r => r.modele_retenu)
    const moy = (l: any[]) => (l.length ? Math.round((l.reduce((a, r) => a + r.mae, 0) / l.length) * 10000) / 10000 : null)
    return {
      departement, carburant,
      dateCalcul: rows[0]?.date_calcul ?? null,
      modeleRetenu: retenu[0]?.modele ?? null,
      maeRetenu: moy(retenu),
      maeNaive: moy(rows.filter(r => r.modele === 'naive')),
      jours: retenu.map(r => ({ date: r.date_cible, horizon: r.horizon_j, prix: r.prix_prevu, bas: r.borne_basse, haut: r.borne_haute })),
    }
  }

  async ecartAutoroute(departement: string, carburantId: number): Promise<{ ecart: number; fallbackNational: boolean }> {
    const [r] = await this.db.lire(
      `SELECT (avg(d.prix_carburant) FILTER (WHERE s.type_implantation = 'A') - avg(d.prix_carburant) FILTER (WHERE s.type_implantation <> 'A'))::float AS ecart
       FROM v_dernier_prix d JOIN v_station s USING (id_pdv) WHERE d.carburant_id = $1 AND s.id_departement = $2`, [carburantId, departement])
    if (r?.ecart != null) return { ecart: r.ecart, fallbackNational: false }
    const [n] = await this.db.lire(
      `SELECT (avg(d.prix_carburant) FILTER (WHERE s.type_implantation = 'A') - avg(d.prix_carburant) FILTER (WHERE s.type_implantation <> 'A'))::float AS ecart
       FROM v_dernier_prix d JOIN v_station s USING (id_pdv) WHERE d.carburant_id = $1`, [carburantId])
    return { ecart: n?.ecart ?? 0, fallbackNational: true }
  }

  async flotte(entrepriseId: number) {
    const [f] = await this.db.lire(
      `SELECT e.nom, f.nb_vehicules, f.litres_annuels, f.part_autoroute::float, c.carburant, f.id_departement, f.carburant_id
       FROM entreprise e LEFT JOIN flotte f USING (entreprise_id) LEFT JOIN carburant c USING (carburant_id)
       WHERE e.entreprise_id = $1 AND e.actif`, [entrepriseId])
    if (!f) return { entrepriseId, trouve: false }
    const alertes = await this.db.lire(
      `SELECT id_alerte::int, type_alerte, titre, contenu, valide_par, valide_le FROM alerte_client
       WHERE entreprise_id = $1 ORDER BY valide_le DESC LIMIT 20`, [entrepriseId])
    return {
      entrepriseId, trouve: !!f.nb_vehicules, nom: f.nom, vehicules: f.nb_vehicules, litresAnnuels: f.litres_annuels,
      partAutoroute: f.part_autoroute, carburant: f.carburant, departement: f.id_departement, alertes,
    }
  }
}

@Controller()
export class AnalyseController {
  constructor(private readonly svc: AnalyseService) {}

  @Get('prix/historique')
  historique(@Query() q: unknown) {
    return this.svc.historique(valider(HistoriqueZ, q))
  }

  @Get('previsions')
  previsions(@Query() q: unknown) {
    const v = valider(z.object({ departement: DepZ.default('83'), carburant: CarburantZ.default('Gazole') }), q)
    return this.svc.previsions(v.departement, v.carburant)
  }

  @Post('simulateur')
  async simulateur(@Body() b: unknown) {
    const s = valider(SimulateurZ, b)
    const { ecart, fallbackNational } = await this.svc.ecartAutoroute(s.departement, ID_CARBURANT[s.carburant])
    return {
      hypotheses: s,
      ...simuler(s, ecart),
      fallbackNational,
      avertissement: fallbackNational
        ? `Aucune station autoroutière dans le département ${s.departement} : écart calculé sur la moyenne nationale (estimation, pas une garantie).`
        : 'Estimation à partir des prix relevés, pas une garantie.',
    }
  }

  /** Flotte du client connecté ; l'équipe Routalis peut consulter une entreprise précise (?entreprise=). */
  @Get('flotte')
  @Roles('gestionnaire', 'charge_clientele')
  flotte(@User() u: Utilisateur, @Query('entreprise') e?: string) {
    return this.svc.flotte(entrepriseAutorisee(u, e))
  }

  @Get('entreprises')
  @Roles('charge_clientele')
  entreprises() {
    return this.svc['db'].lire(`SELECT entreprise_id AS id, nom FROM entreprise WHERE actif ORDER BY nom`)
  }
}
