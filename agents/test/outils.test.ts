import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { RequestContext } from '@mastra/core/request-context'
import { geocoderAdresse, prixTempsReel, stationsProches, tousLesOutils } from '../src/mastra/tools'

const ctx = () => {
  const rc = new RequestContext()
  rc.set('utilisateur', 'test')
  return { requestContext: rc } as any
}

test('tous les inputSchema des outils utilisent .nullish() sans .default()', () => {
  const src = readFileSync(new URL('../src/mastra/tools/index.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /\.default\(/)
  assert.deepEqual(Object.keys(tousLesOutils).sort(), ['geocoderAdresse', 'prixTempsReel', 'stationsProches'])
})

test('geocoder-adresse interroge API_ADRESSE_URL et gère les erreurs proprement', async () => {
  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ features: [{ properties: { label: '83500 La Seyne-sur-Mer' }, geometry: { coordinates: [5.8788, 43.1007] } }] }))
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

    const court: any = await geocoderAdresse.execute!({ adresse: null }, ctx())
    assert.equal(court.trouve, false)
    assert.ok(court.erreur)
  } finally {
    if (prev === undefined) delete process.env.API_ADRESSE_URL
    else process.env.API_ADRESSE_URL = prev
    await new Promise<void>(r => srv.close(() => r()))
  }
})

test('stations-proches interroge API_PRIX_URL, trie par prix et supporte les paramètres nullish', async () => {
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
            gazole_maj: '2026-12-17T08:00:00+00:00',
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
            gazole_maj: '2026-12-17T09:00:00+00:00',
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
      { lat: 43.1007, lon: 5.8788, rayonKm: null, carburant: null, exclureAutoroute: null, limite: null },
      ctx(),
    )
    assert.equal(r.carburant, 'Gazole')
    assert.equal(r.stations.length, 2)
    assert.equal(r.stations[0].idPdv, 83500001)
    assert.equal(r.stations[0].prix, 1.749)
    assert.equal(r.stations[1].automate24, true)

    const sansCoords: any = await stationsProches.execute!(
      { lat: null, lon: null, rayonKm: null, carburant: null, exclureAutoroute: null, limite: null },
      ctx(),
    )
    assert.deepEqual(sansCoords.stations, [])
    assert.ok(sansCoords.erreur)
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
