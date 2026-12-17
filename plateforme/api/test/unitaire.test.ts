import 'reflect-metadata'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { instantReference } from '../src/db'
import { AnalyseController, AnalyseService } from '../src/analyse'
import { AssistantController, pseudonymiserUtilisateur, rolePrincipal } from '../src/assistant'
import { choisirMoinsChere, classer, RechercheZ, StationsService, valider } from '../src/stations'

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

describe('classer, choisirMoinsChere et cache pointsCarte (#3, #2)', () => {
  it('privilégie automate 24/24 et station ouverte, et n’élit pas inconnu en moinsChere', () => {
    const base = {
      id: '1', adresse: '', ville: '', cp: '', lat: 43.1, lon: 5.9, distance_km: 1,
      mise_a_jour: '2026-01-31T10:00:00Z', autoroute: false, rupture: false, fermeture_temporaire: false,
    }
    const stations = classer([
      { ...base, id: '1', prix: 1.5, ouverture: 'inconnu', automate_24: false },
      { ...base, id: '2', prix: 1.6, ouverture: 'ferme', automate_24: true },
      { ...base, id: '3', prix: 1.65, ouverture: 'ferme', automate_24: false },
    ], '2026-01-31 22:30', false)
    assert.equal(stations[0].ouverture, 'inconnu')
    assert.equal(stations[1].ouverture, 'ouvert')
    assert.equal(stations[1].automate24, true)
    assert.equal(stations[1].raisonExclusion, null)
    assert.equal(stations[2].raisonExclusion, 'fermee_a_cette_heure')
    assert.equal(choisirMoinsChere(stations)?.id, '2')
  })

  it('invalide le cache pointsCarte dès qu’un nouveau journal_collecte SUCCES/PARTIEL apparaît', async () => {
    let journal = 10
    let appelsStations = 0
    const svc = new StationsService({
      lire: (async (sql: string) => {
        if (sql.includes('journal_collecte') && sql.includes('max(id_journal)')) return [{ id: journal }]
        if (sql.includes('journal_collecte')) return [{ instant: new Date('2026-12-17T10:00:00Z') }]
        appelsStations += 1
        return [{ id: '1', lat: 43.1, lon: 5.9, a: false, ad: '1 rue', v: 'Toulon', p: 1.7 + appelsStations * 0.01, m: '2026-12-17' }]
      }) as any,
    } as any, {} as any)

    const p1: any = await svc.pointsCarte('Gazole')
    const p2: any = await svc.pointsCarte('Gazole')
    assert.equal(appelsStations, 1)
    assert.equal(p1.stations[0].p, p2.stations[0].p)

    journal = 11
    const p3: any = await svc.pointsCarte('Gazole')
    assert.equal(appelsStations, 2)
    assert.notEqual(p3.stations[0].p, p1.stations[0].p)
  })
})

describe('pseudonymiserUtilisateur et rolePrincipal (#6, #7)', () => {
  it('pseudonymise le sub Keycloak et sélectionne le rôle le plus élevé', () => {
    const raw = 'sub-keycloak-alice-999'
    const p = pseudonymiserUtilisateur(raw)
    assert.match(p, /^usr_[0-9a-f]{16}$/)
    assert.notEqual(p, raw)
    assert.equal(p, pseudonymiserUtilisateur(raw))
    assert.equal(rolePrincipal(['conducteur', 'gestionnaire']), 'gestionnaire')
    assert.equal(rolePrincipal(['conducteur']), 'conducteur')
  })
})

describe('validation humaine anti-double-soumission (#13)', () => {
  it('bloque une deuxième soumission simultanée ou un runId déjà publié avec ConflictException', async () => {
    let debloquer!: () => void
    const attente = new Promise<void>(r => (debloquer = r))
    const ctrl = new AssistantController(
      {
        appeler: async (chemin: string) => {
          if (chemin === '/carbusmart/validations') {
            await attente
            return { actions: [{ source: 'agent', id: 'superviseur', runId: 'run-dup', toolCallId: 'tc-1', proposition: { entrepriseId: 1 } }] }
          }
          return { ok: true, publication: { titre: 'T', contenu: 'C', typeAlerte: 'alerte', entrepriseId: 1 } }
        },
      } as any,
      {
        lire: (async (sql: string) => {
          if (sql.includes('SELECT id_alerte')) return []
          return [{ id_alerte: 99 }]
        }) as any,
      } as any,
    )

    const user = { id: 'u1', nom: 'sarah', roles: ['gestionnaire' as const], entrepriseId: 1 }
    const p1 = ctrl.decision(user, { source: 'agent', id: 'superviseur', runId: 'run-dup', toolCallId: 'tc-1', approuve: true })
    await assert.rejects(
      () => ctrl.decision(user, { source: 'agent', id: 'superviseur', runId: 'run-dup', toolCallId: 'tc-1', approuve: true }),
      /en cours de traitement/,
    )
    debloquer()
    const ok = await p1
    assert.equal(ok.alertePubliee, 99)

    const ctrlDejaPublie = new AssistantController(
      {
        appeler: async () => ({ actions: [{ source: 'agent', id: 'superviseur', runId: 'run-deja', toolCallId: 'tc-2', proposition: { entrepriseId: 1 } }] }),
      } as any,
      { lire: (async () => [{ id_alerte: 7 }]) as any } as any,
    )
    await assert.rejects(
      () => ctrlDejaPublie.decision(user, { source: 'agent', id: 'superviseur', runId: 'run-deja', toolCallId: 'tc-2', approuve: true }),
      /déjà été validée/,
    )
  })
})
