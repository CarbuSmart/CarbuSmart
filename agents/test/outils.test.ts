import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { RequestContext } from '@mastra/core/request-context'
import { messageErreurPg, nettoyerErreurPg, normaliserUrlPg, RequeteRefusee, verifierSelect } from '../src/mastra/lib/db'
import { chercherStations, evaluerOuvertureOpenData, geocoderAdresse, lirePrevisions, normaliserCarburant, prixTempsReel, requeteSql, stationsProches, tousLesOutils } from '../src/mastra/tools'

const ctx = () => {
  const rc = new RequestContext()
  rc.set('utilisateur', 'test')
  return { requestContext: rc } as any
}

test('tous les inputSchema des outils utilisent .nullish() sans .default()', () => {
  const src = readFileSync(new URL('../src/mastra/tools/index.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /\.default\(/)
  assert.deepEqual(Object.keys(tousLesOutils).sort(), [
    'geocoderAdresse',
    'lirePrevisions',
    'prixTempsReel',
    'requeteSql',
    'stationsProches',
  ])
})

test('db.ts normalise postgresql+psycopg://, masque les secrets et bloque le SQL non-SELECT', () => {
  assert.equal(normaliserUrlPg('postgresql+psycopg://u:p@h:5432/db'), 'postgresql://u:p@h:5432/db')
  assert.equal(normaliserUrlPg('   '), null)

  const nettoye = nettoyerErreurPg(new Error('connect failed postgresql+psycopg://reader:monSecret@db:5432/carbu password=abc'))
  assert.doesNotMatch(nettoye.message, /monSecret|abc/)
  assert.match(nettoye.message, /postgresql:\/\/\*\*\*/)

  for (const sql of [
    'DELETE FROM prix',
    'SELECT 1; DROP TABLE prix',
    'select * from flotte',
    'select pg_sleep(5)',
    'select $$x$$',
    'select * from U&"fl\\006Ftte"',
  ]) {
    assert.throws(() => verifierSelect(sql), RequeteRefusee, sql)
  }
  assert.equal(verifierSelect('SELECT count(*) FROM station'), 'SELECT count(*) FROM station')

  assert.match(messageErreurPg({ code: '42703', message: 'column x does not exist' }), /42703/)
  assert.match(messageErreurPg({ code: '42P01', message: 'relation missing' }), /42P01/)
  assert.match(messageErreurPg({ code: '42501', message: 'permission denied' }), /42501/)
  assert.match(messageErreurPg({ code: '57014', message: 'statement timeout' }), /57014/)
  assert.match(messageErreurPg({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }), /injoignable/)
})

test('geocoder-adresse interroge API_ADRESSE_URL, applique le seuil score > 0.4 et gère les erreurs', async () => {
  let scoreCourant: number | undefined
  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      features: [{
        properties: { label: '83500 La Seyne-sur-Mer', ...(scoreCourant !== undefined ? { score: scoreCourant } : {}) },
        geometry: { coordinates: [5.8788, 43.1007] },
      }],
    }))
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const { port } = srv.address() as any
  const prev = process.env.API_ADRESSE_URL
  process.env.API_ADRESSE_URL = `http://127.0.0.1:${port}/`
  try {
    const ok: any = await geocoderAdresse.execute!({ adresse: '83500' }, ctx())
    assert.equal(ok.trouve, true)
    assert.equal(ok.lat, 43.1007)
    assert.equal(ok.lon, 5.8788)

    scoreCourant = 0.25
    const faible: any = await geocoderAdresse.execute!({ adresse: 'truc flou' }, ctx())
    assert.equal(faible.trouve, false)
    assert.match(faible.erreur, /imprécise/)

    const court: any = await geocoderAdresse.execute!({ adresse: null }, ctx())
    assert.equal(court.trouve, false)
    assert.ok(court.erreur)
  } finally {
    if (prev === undefined) delete process.env.API_ADRESSE_URL
    else process.env.API_ADRESSE_URL = prev
    await new Promise<void>(r => srv.close(() => r()))
  }
})

test('stations-proches interroge API_PRIX_URL avec instant nullish et trie par prix', async () => {
  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        results: [
          {
            id: 83500002,
            adresse: '10 Av Gambetta',
            ville: 'La Seyne-sur-Mer',
            cp: '83500',
            pop: 'R',
            geom: { lat: 43.1, lon: 5.88 },
            gazole_prix: 1.799,
            gazole_maj: new Date().toISOString(),
            horaires_automate_24_24: 'Oui',
          },
          {
            id: 83500001,
            adresse: '2 Bd Jean Jaurès',
            ville: 'La Seyne-sur-Mer',
            cp: '83500',
            pop: 'R',
            geom: { lat: 43.101, lon: 5.879 },
            gazole_prix: 1.749,
            gazole_maj: new Date().toISOString(),
            horaires_automate_24_24: 'Non',
          },
        ],
      }),
    )
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const { port } = srv.address() as any
  const prev = process.env.API_PRIX_URL
  process.env.API_PRIX_URL = `http://127.0.0.1:${port}/records`
  try {
    const r: any = await stationsProches.execute!(
      { lat: 43.1007, lon: 5.8788, rayonKm: null, carburant: null, exclureAutoroute: null, instant: null, limite: null },
      ctx(),
    )
    assert.equal(r.carburant, 'Gazole')
    assert.equal(r.stations.length, 2)
    assert.equal(r.stations[0].idPdv, 83500001)
    assert.equal(r.stations[0].prix, 1.749)
    assert.equal(r.stations[1].automate24, true)

    const sansCoords: any = await stationsProches.execute!(
      { lat: null, lon: null, rayonKm: null, carburant: null, exclureAutoroute: null, instant: null, limite: null },
      ctx(),
    )
    assert.deepEqual(sansCoords.stations, [])
    assert.ok(sansCoords.erreur)

    assert.equal(normaliserCarburant('SP95-E10'), 'E10')
    assert.equal(normaliserCarburant('diesel'), 'Gazole')
    const inverse: any = await stationsProches.execute!(
      { lat: 5.8788, lon: 43.1007, rayonKm: 10, carburant: 'SP95-E10', exclureAutoroute: null, instant: null, limite: null },
      ctx(),
    )
    assert.equal(inverse.carburant, 'E10')
  } finally {
    if (prev === undefined) delete process.env.API_PRIX_URL
    else process.env.API_PRIX_URL = prev
    await new Promise<void>(r => srv.close(() => r()))
  }
})

test('prix-temps-reel filtre les prix aberrants et gère les erreurs API', async () => {
  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        results: [
          {
            id: 83500001,
            adresse: '2 Bd Jean Jaurès',
            ville: 'La Seyne-sur-Mer',
            cp: '83500',
            pop: 'R',
            prix: JSON.stringify([
              { '@nom': 'Gazole', '@valeur': '1.749', '@maj': '2026-12-17 09:00:00' },
              { '@nom': 'SP98', '@valeur': '9.999', '@maj': '2026-12-17 09:00:00' },
            ]),
            rupture: JSON.stringify([{ '@nom': 'E85', '@fin': '' }]),
          },
        ],
      }),
    )
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const { port } = srv.address() as any
  const prev = process.env.API_PRIX_URL
  process.env.API_PRIX_URL = `http://127.0.0.1:${port}/records`
  try {
    const r: any = await prixTempsReel.execute!({ idPdv: 83500001 }, ctx())
    assert.equal(r.prix.length, 1)
    assert.equal(r.prix[0].carburant, 'Gazole')
    assert.deepEqual(r.ruptures, ['E85'])

    const vide: any = await prixTempsReel.execute!({ idPdv: null }, ctx())
    assert.ok(vide.erreur)
  } finally {
    if (prev === undefined) delete process.env.API_PRIX_URL
    else process.env.API_PRIX_URL = prev
    await new Promise<void>(r => srv.close(() => r()))
  }
})

test('chercherStations et evaluerOuvertureOpenData gèrent automate 24/24, créneaux minuit et prix > 7 j', async () => {
  // 2026-12-17 22:30 UTC -> 23:30 Europe/Paris (Jeudi)
  assert.equal(
    evaluerOuvertureOpenData(
      { horaires_automate_24_24: 'Non', horaires: JSON.stringify({ jour: [{ '@nom': 'Jeudi', '@ferme': '1' }] }) },
      '2026-12-17T22:30:00Z',
    ),
    'ferme',
  )
  assert.equal(
    evaluerOuvertureOpenData(
      { horaires_automate_24_24: 'Oui', horaires: JSON.stringify({ jour: [{ '@nom': 'Jeudi', '@ferme': '1' }] }) },
      '2026-12-17T22:30:00Z',
    ),
    'ouvert',
  )
  assert.equal(
    evaluerOuvertureOpenData(
      {
        horaires_automate_24_24: 'Non',
        horaires: JSON.stringify({ jour: [{ '@nom': 'Jeudi', '@ferme': '', horaire: { '@ouverture': '06.00', '@fermeture': '01.00' } }] }),
      },
      '2026-12-17T22:30:00Z',
    ),
    'ouvert',
  )

  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        results: [
          {
            id: 1,
            adresse: 'Fermée la nuit',
            ville: 'Toulon',
            cp: '83000',
            pop: 'R',
            geom: { lat: 43.1, lon: 5.9 },
            gazole_prix: 1.5,
            gazole_maj: '2026-12-17T10:00:00Z',
            horaires_automate_24_24: 'Non',
            horaires: JSON.stringify({ jour: [{ '@nom': 'Jeudi', '@ferme': '', horaire: { '@ouverture': '07.00', '@fermeture': '20.00' } }] }),
          },
          {
            id: 2,
            adresse: 'Prix ancien',
            ville: 'Toulon',
            cp: '83000',
            pop: 'R',
            geom: { lat: 43.1, lon: 5.9 },
            gazole_prix: 1.55,
            gazole_maj: '2026-12-01T10:00:00Z',
            horaires_automate_24_24: 'Oui',
          },
          {
            id: 3,
            adresse: 'Automate 24/24',
            ville: 'Toulon',
            cp: '83000',
            pop: 'R',
            geom: { lat: 43.1, lon: 5.9 },
            gazole_prix: 1.7,
            gazole_maj: '2026-12-17T10:00:00Z',
            horaires_automate_24_24: 'Oui',
            horaires: JSON.stringify({ jour: [{ '@nom': 'Jeudi', '@ferme': '1' }] }),
          },
        ],
      }),
    )
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const { port } = srv.address() as any
  const prev = process.env.API_PRIX_URL
  process.env.API_PRIX_URL = `http://127.0.0.1:${port}/records`
  try {
    const res = await chercherStations({
      lat: 43.1,
      lon: 5.9,
      rayonKm: 10,
      carburant: 'Gazole',
      exclureAutoroute: false,
      instant: '2026-12-17T22:30:00Z',
    })
    assert.equal(res.length, 1)
    assert.equal(res[0].idPdv, 3)
    assert.equal(res[0].automate24, true)
  } finally {
    if (prev === undefined) delete process.env.API_PRIX_URL
    else process.env.API_PRIX_URL = prev
    await new Promise<void>(r => srv.close(() => r()))
  }
})

test('requete-sql et lire-previsions se dégradent gracieusement sans READER_DATABASE_URL et gèrent DEP_JSON_URL', async () => {
  const prevDb = process.env.READER_DATABASE_URL
  const prevDep = process.env.DEP_JSON_URL
  delete process.env.READER_DATABASE_URL
  delete process.env.DEP_JSON_URL

  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        SP98: {
          '83': [1.813, 1.722, 142],
          '84': [1.815, 1.706, 78],
          '13': [1.819, 1.719, 221],
          '04': [1.838, 1.749, 37],
          '06': [1.856, 1.755, 125],
        },
      }),
    )
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const { port } = srv.address() as any

  try {
    const sqlSansDb: any = await requeteSql.execute!({ sql: 'SELECT count(*) FROM station', limite: null }, ctx())
    assert.equal(sqlSansDb.disponible, false)
    assert.ok(sqlSansDb.raison)

    const prevSp98: any = await lirePrevisions.execute!({ departement: '83', carburant: 'SP98' }, ctx())
    assert.equal(prevSp98.disponible, false)
    assert.match(prevSp98.raison, /Gazole et E10/)

    const prevSansDb: any = await lirePrevisions.execute!({ departement: '83', carburant: null }, ctx())
    assert.equal(prevSansDb.disponible, false)
    assert.deepEqual(prevSansDb.previsions, [])
    assert.ok(prevSansDb.raison)

    process.env.DEP_JSON_URL = `http://127.0.0.1:${port}/dep.json`
    const sqlDep: any = await requeteSql.execute!(
      { sql: 'SELECT id_departement, avg(prix_carburant) FROM prix JOIN departement USING(id_departement) WHERE carburant_id = 6 GROUP BY 1', limite: null },
      ctx(),
    )
    assert.equal(sqlDep.disponible, true)
    assert.equal(sqlDep.source, 'dep_json')
    assert.equal(sqlDep.lignes[0].departement, '83')
  } finally {
    if (prevDb !== undefined) process.env.READER_DATABASE_URL = prevDb
    if (prevDep === undefined) delete process.env.DEP_JSON_URL
    else process.env.DEP_JSON_URL = prevDep
    await new Promise<void>(r => srv.close(() => r()))
  }
})
