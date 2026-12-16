import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mastra } from '../src/mastra'

test('rapport hebdo : pause avant validation, puis prêt à publier après accord', async () => {
  const wf = mastra.getWorkflow('rapportHebdo')
  const run = await wf.createRun()
  const r: any = await run.start({ inputData: { entrepriseId: 1, semaineFin: '2026-01-31' } })
  assert.equal(r.status, 'suspended', JSON.stringify(r.error ?? r.steps?.['indicateurs-sql']))
  const payload = r.steps['validation-humaine'].suspendPayload
  assert.match(payload.contenu, /Prix moyen/); assert.equal(payload.typeAlerte, 'rapport')
  // reprise depuis un nouvel objet run (comme le ferait l'API après redémarrage) : le stockage Postgres garde l'état
  const reprise = await wf.createRun({ runId: run.runId })
  const fin: any = await reprise.resume({ step: 'validation-humaine', resumeData: { approuve: true, validePar: 'operateur-test' } })
  assert.equal(fin.status, 'success'); assert.equal(fin.result.statut, 'pret_a_publier')
})

test('rapport hebdo : un rejet arrête le workflow sans publication', async () => {
  const wf = mastra.getWorkflow('rapportHebdo')
  const run = await wf.createRun()
  await run.start({ inputData: { entrepriseId: 2, semaineFin: '2026-01-31' } })
  const fin: any = await run.resume({ step: 'validation-humaine', resumeData: { approuve: false, validePar: 'operateur-test', motif: 'chiffres à revoir' } })
  assert.notEqual(fin.result?.statut, 'pret_a_publier')
})

test('surveillance : une anomalie de collecte produit une note d’incident en attente', async () => {
  const run = await mastra.getWorkflow('surveillanceCollecte').createRun()
  const r: any = await run.start({ inputData: { heures: 24 } })
  assert.equal(r.status, 'suspended', JSON.stringify(r.error))
})
