import 'reflect-metadata'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { instantReference } from '../src/db'
import { AnalyseController, AnalyseService } from '../src/analyse'
import { RechercheZ, valider } from '../src/stations'

describe('instantReference (#15)', () => {
  it('privilégie DATE_REFERENCE si défini', async () => {
    const prev = process.env.DATE_REFERENCE
    process.env.DATE_REFERENCE = '2026-01-31 14:20'
    try {
      const r = await instantReference({ lire: async () => { throw new Error('ne doit pas requêter') } })
      assert.equal(r, '2026-01-31 14:20')
    } finally {
      if (prev === undefined) delete process.env.DATE_REFERENCE
      else process.env.DATE_REFERENCE = prev
    }
  })

  it('lit le dernier SUCCES de journal_collecte et se replie proprement si vide ou erreur', async () => {
    const prev = process.env.DATE_REFERENCE
    delete process.env.DATE_REFERENCE
    try {
      const ok = await instantReference({
        lire: (async (sql: string) => {
          assert.match(sql, /journal_collecte/)
          assert.match(sql, /SUCCES/)
          return [{ instant: new Date('2026-12-17T10:05:00Z') }]
        }) as any,
      })
      assert.equal(ok, '2026-12-17 11:05')

      const vide = await instantReference({ lire: async () => [] })
      assert.match(vide, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)

      const err = await instantReference({ lire: async () => { throw new Error('db down') } })
      assert.match(err, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    } finally {
      if (prev !== undefined) process.env.DATE_REFERENCE = prev
    }
  })
})

describe('ecartAutoroute et simulateur (#14)', () => {
  it('retourne fallbackNational=false si le département a des stations autoroute, sinon true avec avertissement', async () => {
    const svcDept = new AnalyseService({ lire: async () => [{ ecart: 0.14 }] } as any)
    assert.deepEqual(await svcDept.ecartAutoroute('83', 1), { ecart: 0.14, fallbackNational: false })

    let appel = 0
    const svcFallback = new AnalyseService({
      lire: async () => {
        appel += 1
        return appel === 1 ? [{ ecart: null }] : [{ ecart: 0.129 }]
      },
    } as any)
    const ctrl = new AnalyseController(svcFallback)
    const res = await ctrl.simulateur({
      vehicules: 10,
      litresParVehicule: 2000,
      partAutoroute: 30,
      objectifAutoroute: 5,
      departement: '974',
      carburant: 'Gazole',
    })
    assert.equal(res.fallbackNational, true)
    assert.equal(res.ecartEurL, 0.129)
    assert.match(res.avertissement, /moyenne nationale/)
  })
})

describe('RechercheZ bornes DROM (#9)', () => {
  it('accepte métropole et DROM (971–976) et rejette les coordonnées hors bornes', () => {
    assert.equal(valider(RechercheZ, { lat: 43.1, lon: 5.88 }).lat, 43.1)
    assert.equal(valider(RechercheZ, { lat: 16.25, lon: -61.55 }).lat, 16.25) // Guadeloupe 971
    assert.equal(valider(RechercheZ, { lat: 14.6, lon: -61.07 }).lon, -61.07) // Martinique 972
    assert.equal(valider(RechercheZ, { lat: 4.94, lon: -52.33 }).lat, 4.94) // Guyane 973
    assert.equal(valider(RechercheZ, { lat: -20.88, lon: 55.45 }).lat, -20.88) // La Réunion 974
    assert.equal(valider(RechercheZ, { lat: -12.78, lon: 45.23 }).lon, 45.23) // Mayotte 976
    assert.throws(() => valider(RechercheZ, { lat: 10, lon: 200 }))
    assert.throws(() => valider(RechercheZ, { lat: -25, lon: 55 }))
    assert.throws(() => valider(RechercheZ, { lat: 48, lon: 60 }))
  })
})
