import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { lire } from '../lib/db'
import { tracerCout } from '../lib/trace'

/* ---------------------------------------------------------------------------
 * Workflow 1 — Rapport hebdomadaire client
 * indicateurs SQL -> anomalies détectées en parallèle par région -> commentaire
 * rédigé par un agent -> validation humaine (pause / reprise) -> prêt à publier.
 * ------------------------------------------------------------------------- */

const Indicateurs = z.object({
  entrepriseId: z.number(),
  semaineFin: z.string(),
  carburant: z.string(),
  departement: z.string(),
  prixMoyen: z.number().nullable(),
  prixMoyenSemainePrecedente: z.number().nullable(),
  variationCentimes: z.number().nullable(),
  ecartAutorouteRoute: z.number().nullable(),
  nbVehicules: z.number(),
  economieAnnuelleEur: z.number(),
  regions: z.array(z.string()),
})

const Anomalie = z.object({ region: z.string(), departement: z.string(), variationCentimes: z.number(), type: z.string() })

const SuspensionValidation = z.object({
  raison: z.string(),
  titre: z.string(),
  contenu: z.string(),
  entrepriseId: z.number().nullable(),
  typeAlerte: z.enum(['alerte', 'rapport', 'incident']),
})
const DecisionHumaine = z.object({
  approuve: z.boolean(),
  validePar: z.string().min(1),
  contenuModifie: z.string().optional(),
  motif: z.string().optional(),
})
const PretAPublier = z.object({
  statut: z.enum(['pret_a_publier', 'rejete']),
  titre: z.string(), contenu: z.string(), typeAlerte: z.string(), entrepriseId: z.number().nullable(), validePar: z.string(),
})

const extraireIndicateurs = createStep({
  id: 'indicateurs-sql',
  description: 'Calcule en SQL les indicateurs de la semaine pour la flotte du client.',
  inputSchema: z.object({ entrepriseId: z.number().int().positive(), semaineFin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  outputSchema: Indicateurs,
  execute: async ({ inputData }) => {
    const { entrepriseId, semaineFin } = inputData
    const f = await lire<any>(
      `SELECT f.nb_vehicules, f.litres_annuels, f.part_autoroute::float, f.carburant_id, c.carburant, f.id_departement
       FROM flotte f JOIN carburant c USING (carburant_id) WHERE f.entreprise_id = $1`, [entrepriseId])
    if (!f.length) throw new Error(`Aucune flotte enregistrée pour le client ${entrepriseId}`)
    const fl = f[0]
    const [m] = await lire<any>(
      `SELECT avg(p.prix_carburant) FILTER (WHERE p.date_maj >  $3::date - 7 AND p.date_maj <= $3::date + 1)::float AS semaine,
              avg(p.prix_carburant) FILTER (WHERE p.date_maj >  $3::date - 14 AND p.date_maj <= $3::date - 6)::float AS precedente
       FROM prix p JOIN v_station s USING (id_pdv)
       WHERE p.carburant_id = $1 AND s.id_departement = $2 AND p.prix_carburant > 0 AND p.prix_carburant <= 5
         AND p.date_maj > $3::date - 14 AND p.date_maj <= $3::date + 1`, [fl.carburant_id, fl.id_departement, semaineFin])
    const [e] = await lire<any>(
      `SELECT (avg(d.prix_carburant) FILTER (WHERE s.type_implantation = 'A') - avg(d.prix_carburant) FILTER (WHERE s.type_implantation <> 'A'))::float AS ecart
       FROM v_dernier_prix d JOIN v_station s USING (id_pdv) WHERE d.carburant_id = $1 AND s.id_departement = $2`, [fl.carburant_id, fl.id_departement])
    // Les 13 régions métropolitaines (codes INSEE 11 à 94), analysées en parallèle à l'étape suivante
    const regions = await lire<{ id_region: string }>(
      `SELECT id_region FROM region WHERE id_region ~ '^[0-9]+$' AND id_region::int BETWEEN 11 AND 94 ORDER BY id_region`)
    const variation = m.semaine != null && m.precedente != null ? Math.round((m.semaine - m.precedente) * 1000) / 10 : null
    const ecart = e?.ecart ?? null
    return {
      entrepriseId, semaineFin, carburant: fl.carburant, departement: fl.id_departement,
      prixMoyen: m.semaine, prixMoyenSemainePrecedente: m.precedente, variationCentimes: variation, ecartAutorouteRoute: ecart,
      nbVehicules: fl.nb_vehicules,
      economieAnnuelleEur: Math.round(Math.max(0, fl.part_autoroute / 100 - 0.05) * fl.litres_annuels * Math.max(0, ecart ?? 0)),
      regions: regions.map(r => r.id_region),
    }
  },
})

const detecterAnomaliesRegion = createStep({
  id: 'anomalies-region',
  description: "Détecte, pour une région, les départements dont le prix a bougé de plus de 3 c€/L en une semaine.",
  inputSchema: z.object({ region: z.string(), carburant: z.string(), semaineFin: z.string() }),
  outputSchema: z.array(Anomalie),
  execute: async ({ inputData }) => {
    const rows = await lire<any>(
      `WITH p AS (
         SELECT s.id_departement,
                avg(x.prix_carburant) FILTER (WHERE x.date_maj > $3::date - 7) AS semaine,
                avg(x.prix_carburant) FILTER (WHERE x.date_maj <= $3::date - 6) AS precedente
         FROM prix x JOIN v_station s USING (id_pdv) JOIN departement d ON d.id_departement = s.id_departement
         JOIN carburant c ON c.carburant_id = x.carburant_id
         WHERE d.id_region = $1 AND c.carburant = $2 AND x.prix_carburant > 0 AND x.prix_carburant <= 5
           AND x.date_maj > $3::date - 14 AND x.date_maj <= $3::date + 1
         GROUP BY s.id_departement)
       SELECT id_departement, round(((semaine - precedente) * 100)::numeric, 1)::float AS var FROM p
       WHERE semaine IS NOT NULL AND precedente IS NOT NULL AND abs(semaine - precedente) >= 0.03`,
      [inputData.region, inputData.carburant, inputData.semaineFin])
    return rows.map(r => ({ region: inputData.region, departement: r.id_departement, variationCentimes: r.var,
                            type: r.var > 0 ? 'hausse' : 'baisse' }))
  },
})

const rediger = createStep({
  id: 'commentaire-agent',
  description: "Fait rédiger le commentaire du rapport par l'agent d'accompagnement (sans donnée nominative).",
  inputSchema: z.object({ indicateurs: Indicateurs, anomalies: z.array(Anomalie) }),
  outputSchema: SuspensionValidation.omit({ raison: true }),
  execute: async ({ inputData, mastra }) => {
    const { indicateurs: i, anomalies } = inputData
    const fmt = (v: number | null) => (v == null ? 'n.d.' : v.toFixed(3).replace('.', ','))
    const faits = [
      `Semaine se terminant le ${i.semaineFin}, carburant ${i.carburant}, département ${i.departement}.`,
      `Prix moyen : ${fmt(i.prixMoyen)} €/L (semaine précédente : ${fmt(i.prixMoyenSemainePrecedente)} €/L, variation ${i.variationCentimes ?? 'n.d.'} c€/L).`,
      `Écart autoroute / route : ${fmt(i.ecartAutorouteRoute)} €/L. Flotte : ${i.nbVehicules} véhicules, économie estimée ${i.economieAnnuelleEur} €/an si 5 % des pleins sur autoroute.`,
      anomalies.length ? `Variations fortes : ${anomalies.map(a => `${a.departement} ${a.variationCentimes > 0 ? '+' : ''}${a.variationCentimes} c€/L`).join(', ')}.`
                       : 'Aucune variation de plus de 3 c€/L dans les régions suivies.',
    ].join('\n')
    const agent = mastra?.getAgent('agentAccompagnement')
    let commentaire = ''
    if (agent) {
      const t0 = Date.now()
      const r = await agent.generate(
        `Rédige en 5 phrases maximum le commentaire du rapport hebdomadaire d'un client gestionnaire de flotte, à partir de ces faits uniquement :\n${faits}\n` +
        `N'utilise aucun outil. Termine par un conseil concret.`, { maxSteps: 1, toolChoice: 'none' })
      commentaire = r.text
      await tracerCout({ agent: 'agent-accompagnement', mode: 'workflow-rapport', entrepriseId: i.entrepriseId,
        entree: r.totalUsage?.inputTokens, sortie: r.totalUsage?.outputTokens, total: r.totalUsage?.totalTokens, duree: Date.now() - t0 })
    }
    return {
      titre: `Rapport hebdomadaire ${i.carburant} — semaine du ${i.semaineFin}`,
      contenu: `${faits}\n\n${commentaire}`.trim(),
      entrepriseId: i.entrepriseId,
      typeAlerte: 'rapport' as const,
    }
  },
})

/** Étape commune : met le workflow en pause tant qu'un humain n'a pas décidé. */
const validationHumaine = createStep({
  id: 'validation-humaine',
  description: "Pause jusqu'à la décision d'un opérateur Routalis (approuver, modifier ou rejeter).",
  inputSchema: SuspensionValidation.omit({ raison: true }),
  outputSchema: PretAPublier,
  suspendSchema: SuspensionValidation,
  resumeSchema: DecisionHumaine,
  execute: async ({ inputData, resumeData, suspend, bail }) => {
    if (!resumeData) {
      return await suspend({ raison: 'Validation humaine obligatoire avant toute diffusion (INV-3).', ...inputData })
    }
    if (!resumeData.approuve) {
      return bail({ statut: 'rejete' as const, ...inputData, validePar: resumeData.validePar })
    }
    return { statut: 'pret_a_publier' as const, ...inputData, contenu: resumeData.contenuModifie ?? inputData.contenu, validePar: resumeData.validePar }
  },
})

export const rapportHebdo = createWorkflow({
  id: 'rapport-hebdo',
  description: 'Rapport hebdomadaire client : indicateurs SQL, anomalies par région en parallèle, commentaire rédigé par un agent, validation humaine.',
  inputSchema: extraireIndicateurs.inputSchema,
  outputSchema: PretAPublier,
})
  .then(extraireIndicateurs)
  .map(async ({ inputData }) => ({ indicateurs: inputData, cibles: inputData.regions.map(region => ({ region, carburant: inputData.carburant, semaineFin: inputData.semaineFin })) }))
  .map(async ({ inputData }) => inputData.cibles)
  .foreach(detecterAnomaliesRegion, { concurrency: 4 })
  .map(async ({ inputData, getStepResult }) => ({ indicateurs: getStepResult(extraireIndicateurs), anomalies: inputData.flat() }))
  .then(rediger)
  .then(validationHumaine)
  .commit()

/* ---------------------------------------------------------------------------
 * Workflow 2 — Surveillance quotidienne de la collecte
 * lecture du journal -> détection d'anomalies -> si anomalie : note d'incident
 * rédigée par un agent -> validation humaine -> prête à publier.
 * ------------------------------------------------------------------------- */

const Bilan = z.object({
  passages: z.number(), echecs: z.number(), partiels: z.number(), tauxSucces: z.number(),
  derniereInsertionHeures: z.number().nullable(), stationsInconnues: z.number(), anomalies: z.array(z.string()),
})

const lireJournal = createStep({
  id: 'lire-journal',
  description: 'Lit journal_collecte sur les dernières 24 h et calcule les indicateurs de santé.',
  inputSchema: z.object({ heures: z.number().int().min(1).max(168).default(24) }),
  outputSchema: Bilan,
  execute: async ({ inputData }) => {
    const [b] = await lire<any>(
      `SELECT count(*)::int AS passages,
              count(*) FILTER (WHERE statut = 'ECHEC')::int AS echecs,
              count(*) FILTER (WHERE statut = 'PARTIEL')::int AS partiels,
              COALESCE(sum(stations_inconnues), 0)::int AS inconnues,
              extract(epoch FROM now() - max(fin) FILTER (WHERE prix_inseres > 0)) / 3600 AS h
       FROM journal_collecte WHERE debut > now() - make_interval(hours => $1)`, [inputData.heures])
    const attendus = Math.floor(inputData.heures * 2) // un passage toutes les 30 min
    const taux = b.passages ? (b.passages - b.echecs) / b.passages : 0
    const anomalies: string[] = []
    if (b.passages < attendus * 0.9) anomalies.push(`${b.passages} passages sur ${attendus} attendus`)
    if (taux < 0.98) anomalies.push(`taux de succès ${(taux * 100).toFixed(1)} % (objectif 98 %)`)
    if (b.h == null || b.h > 2) anomalies.push(b.h == null ? 'aucun prix inséré sur la période' : `dernier prix inséré il y a ${Number(b.h).toFixed(1)} h`)
    if (b.inconnues > 0) anomalies.push(`${b.inconnues} stations reçues sans commune reconnue`)
    return { passages: b.passages, echecs: b.echecs, partiels: b.partiels, tauxSucces: Math.round(taux * 1000) / 10,
             derniereInsertionHeures: b.h == null ? null : Math.round(Number(b.h) * 10) / 10, stationsInconnues: b.inconnues, anomalies }
  },
})

const noteIncident = createStep({
  id: 'note-incident',
  description: "Fait rédiger la note d'incident par l'agent d'analyse.",
  inputSchema: Bilan,
  outputSchema: SuspensionValidation.omit({ raison: true }),
  execute: async ({ inputData, mastra }) => {
    const faits = `Collecte des dernières 24 h : ${inputData.passages} passages, ${inputData.echecs} échecs, ${inputData.partiels} partiels, ` +
      `taux de succès ${inputData.tauxSucces} %. Anomalies : ${inputData.anomalies.join(' ; ')}.`
    let texte = ''
    const agent = mastra?.getAgent('agentAnalyse')
    if (agent) {
      const t0 = Date.now()
      const r = await agent.generate(`Rédige une note d'incident courte (constat, impact pour les clients, action proposée) à partir de ces faits uniquement :\n${faits}\nN'utilise aucun outil.`,
        { maxSteps: 1, toolChoice: 'none' })
      texte = r.text
      await tracerCout({ agent: 'agent-analyse', mode: 'workflow-surveillance', entree: r.totalUsage?.inputTokens,
        sortie: r.totalUsage?.outputTokens, total: r.totalUsage?.totalTokens, duree: Date.now() - t0 })
    }
    return { titre: `Incident de collecte du ${new Date().toISOString().slice(0, 10)}`, contenu: `${faits}\n\n${texte}`.trim(),
             entrepriseId: null, typeAlerte: 'incident' as const }
  },
})

const Sortie = z.object({ anomalie: z.boolean(), bilan: Bilan.optional(), publication: PretAPublier.optional() })

export const surveillanceCollecte = createWorkflow({
  id: 'surveillance-collecte',
  description: "Surveillance quotidienne de la collecte : en cas d'anomalie, un agent rédige une note d'incident soumise à validation humaine.",
  inputSchema: lireJournal.inputSchema,
  outputSchema: z.any(),
})
  .then(lireJournal)
  .branch([
    [async ({ inputData }) => inputData.anomalies.length > 0,
      createWorkflow({ id: 'traiter-incident', inputSchema: Bilan, outputSchema: PretAPublier }).then(noteIncident).then(validationHumaine).commit()],
    [async ({ inputData }) => inputData.anomalies.length === 0,
      createStep({ id: 'collecte-saine', inputSchema: Bilan, outputSchema: Sortie, execute: async ({ inputData }) => ({ anomalie: false, bilan: inputData }) })],
  ])
  .commit()
