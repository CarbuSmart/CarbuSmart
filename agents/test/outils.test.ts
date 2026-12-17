import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RequestContext } from '@mastra/core/request-context'
import { verifierSelect, RequeteRefusee } from '../src/mastra/lib/db'
import { requeteSql, stationsProches, lirePrevisions, lireFlotte, preparerAlerte, geocoderAdresse } from '../src/mastra/tools'

const ctx = (entreprise?: number) => {
  const rc = new RequestContext(); if (entreprise) rc.set('entreprise_id', entreprise); rc.set('utilisateur', 'test')
  return { requestContext: rc } as any
}

test('le SQL libre refuse toute écriture et les tables client', () => {
  for (const sql of ['DELETE FROM prix', 'SELECT 1; DROP TABLE prix', 'select * from flotte', 'WITH x AS (UPDATE prix SET prix_carburant = 0) SELECT 1',
                     'select pg_sleep(10)', 'COPY prix TO STDOUT']) {
    assert.throws(() => verifierSelect(sql), RequeteRefusee, sql)
  }
  assert.equal(verifierSelect("WITH a AS (SELECT 1 AS n) SELECT n FROM a -- commentaire"), 'WITH a AS (SELECT 1 AS n) SELECT n FROM a')
  assert.doesNotThrow(() => verifierSelect("SELECT 'update' AS mot"))
})

test('requete-sql plafonne le nombre de lignes', async () => {
  const r: any = await requeteSql.execute!({ sql: 'SELECT id_pdv FROM station', limite: 200 }, ctx())
  assert.equal(r.lignes.length, 200); assert.equal(r.tronque, true)
})

test('le compte des agents est vraiment en lecture seule côté base', async () => {
  const { lecture } = await import('../src/mastra/lib/db')
  await assert.rejects(lecture.query("UPDATE station SET adresse = adresse WHERE id_pdv = 1000001"), /read-only|lecture seule|permission/)
})

test('stations-proches : moins chère, ouverte, sans rupture ni autoroute (La Seyne, 31/01/2026 14:20)', async () => {
  const r: any = await stationsProches.execute!({ lat: 43.1007, lon: 5.8788, rayonKm: 10, carburant: 'Gazole', exclureAutoroute: true,
                                                  instant: '2026-01-31 14:20', limite: 10 }, ctx())
  assert.ok(r.stations.length > 3)
  assert.ok(r.stations.every((s: any) => !s.autoroute && s.ouverture !== 'ferme'))
  const prix = r.stations.map((s: any) => s.prix)
  assert.deepEqual(prix, [...prix].sort((a: number, b: number) => a - b))
  assert.ok(!r.stations.some((s: any) => s.idPdv === 83500005), 'la station fermée temporairement est exclue')
})

test('lire-previsions renvoie 7 jours avec la marge d’erreur', async () => {
  const r: any = await lirePrevisions.execute!({ departement: '83', carburant: 'Gazole' }, ctx())
  assert.equal(r.jours.length, 7); assert.ok(r.maeRetenu > 0 && r.maeNaive > 0)
  assert.ok(r.jours.every((j: any) => j.bas <= j.prix && j.prix <= j.haut))
})

test('lire-flotte est cloisonné par le contexte et refuse sans client', async () => {
  const r1: any = await lireFlotte.execute!({}, ctx(1))
  const r2: any = await lireFlotte.execute!({}, ctx(2))
  assert.equal(r1.nbVehicules, 42); assert.equal(r2.nbVehicules, 18)
  await assert.rejects(lireFlotte.execute!({}, ctx()), /Aucun client/)
})

test('preparer-alerte exige une validation humaine', () => {
  assert.equal((preparerAlerte as any).requireApproval, true)
})

test('geocoder-adresse se replie sur la base sans réseau', async () => {
  process.env.API_ADRESSE_URL = 'http://127.0.0.1:9/'
  const r: any = await geocoderAdresse.execute!({ adresse: '83500' }, ctx())
  assert.equal(r.trouve, true); assert.equal(r.source, 'base')
})
