import 'reflect-metadata'
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { AddressInfo } from 'node:net'
import { NestFactory } from '@nestjs/core'
import { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { Pool } from 'pg'

process.env.APP_DATABASE_URL ??= 'postgresql://app_datacarbu@localhost:5432/datacarbu_test'
process.env.DATE_REFERENCE = '2026-01-31 14:20'
process.env.GEOCODAGE_URL = 'http://127.0.0.1:9' // force le repli sur la base (tests hors ligne)
process.env.WEB_DIST = 'aucun'

import { creerModule } from '../src/app'
import { classer, RechercheZ, valider } from '../src/stations'
import { simuler, SimulateurZ } from '../src/analyse'
import { entrepriseAutorisee } from '../src/auth'

// Jetons de test : le vérificateur remplace Keycloak
const JETONS: Record<string, any> = {
  conducteur: { sub: 'u-cond', preferred_username: 'lucas', realm_access: { roles: ['conducteur'] }, entreprise_id: 1 },
  gestionnaire1: { sub: 'u-g1', preferred_username: 'sarah', realm_access: { roles: ['gestionnaire'] }, entreprise_id: 1 },
  gestionnaire2: { sub: 'u-g2', preferred_username: 'karim', realm_access: { roles: ['gestionnaire'] }, entreprise_id: 2 },
  adam: { sub: 'u-cc', preferred_username: 'adam', realm_access: { roles: ['charge_clientele'] } },
  sansrole: { sub: 'u-x', realm_access: { roles: ['offline_access'] } },
}
const verifier = async (j: string) => { if (!JETONS[j]) throw new Error('invalide'); return JETONS[j] }
const auth = (j: string) => ({ Authorization: `Bearer ${j}` })

// Faux serveur Mastra : une action en attente pour l'entreprise 1
let decisions: any[] = []
const faux = http.createServer((req, res) => {
  let corps = ''
  req.on('data', c => (corps += c))
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    if (req.headers.authorization !== 'Bearer jeton-service') { res.statusCode = 401; return res.end('{}') }
    if (req.url === '/carbusmart/validations') {
      return res.end(JSON.stringify({ actions: [{ source: 'workflow', id: 'rapportHebdo', runId: 'run-1', etape: 'validation-humaine',
        proposition: { titre: 'Rapport semaine 5', contenu: 'Brouillon', typeAlerte: 'rapport', entrepriseId: 1 } }] }))
    }
    if (req.url === '/carbusmart/validations/decision') {
      const d = JSON.parse(corps); decisions.push(d)
      return res.end(JSON.stringify({ ok: true, publication: d.approuve ? { statut: 'pret_a_publier', titre: 'Rapport semaine 5', contenu: 'Brouillon', typeAlerte: 'rapport', entrepriseId: 1 } : null }))
    }
    if (req.url === '/carbusmart/chat') {
      return res.end(JSON.stringify({ texte: `entreprise=${req.headers['x-carbusmart-entreprise']}`, outils: [] }))
    }
    res.statusCode = 404; res.end('{}')
  })
})

let app: INestApplication
let srv: any
const admin = new Pool({ connectionString: 'postgresql://postgres@localhost:5432/datacarbu_test' })

before(async () => {
  await new Promise<void>(r => faux.listen(0, '127.0.0.1', () => r()))
  process.env.MASTRA_URL = `http://127.0.0.1:${(faux.address() as AddressInfo).port}`
  process.env.MASTRA_API_TOKEN = 'jeton-service'
  app = await NestFactory.create(creerModule(verifier), { logger: false })
  app.setGlobalPrefix('api')
  await app.init()
  srv = app.getHttpServer()
})
after(async () => {
  await admin.query(`DELETE FROM alerte_client WHERE run_id_mastra = 'run-1'`)
  await admin.end(); await app.close(); faux.close()
})

describe('Gestion des accès', () => {
  it('santé publique, données protégées', async () => {
    await request(srv).get('/api/sante').expect(200)
    await request(srv).get('/api/stations?adresse=Toulon').expect(401)
    await request(srv).get('/api/stations?adresse=Toulon').set(auth('faux')).expect(401)
    await request(srv).get('/api/stations?adresse=Toulon').set(auth('sansrole')).expect(403)
  })
  it('un conducteur ne voit pas les données de flotte', async () => {
    await request(srv).get('/api/flotte').set(auth('conducteur')).expect(403)
  })
  it('cloisonnement : un gestionnaire ne peut pas lire une autre entreprise', async () => {
    const r = await request(srv).get('/api/flotte?entreprise=2').set(auth('gestionnaire1')).expect(200)
    assert.equal(r.body.entrepriseId, 1)
    const a = await request(srv).get('/api/flotte?entreprise=2').set(auth('adam')).expect(200)
    assert.equal(a.body.entrepriseId, 2)
  })
  it('entreprise_id du jeton, jamais du navigateur', () => {
    assert.equal(entrepriseAutorisee({ id: 'x', nom: 'x', roles: ['gestionnaire'], entrepriseId: 3 }, 9), 3)
  })
})

describe('Stations', () => {
  it('autour d’une ville : la moins chère est ouverte, sans rupture et récente', async () => {
    const r = await request(srv).get('/api/stations?adresse=La%20Seyne-sur-Mer&rayon=10&carburant=Gazole&autoroute=exclure').set(auth('conducteur')).expect(200)
    assert.ok(r.body.stations.length > 5)
    const m = r.body.moinsChere
    assert.ok(m)
    assert.equal(m.raisonExclusion, null)
    assert.equal(m.autoroute, false)
    assert.notEqual(m.ouverture, 'ferme')
    assert.equal(m.prix, 1.616) // valeur vérifiée en SQL sur l'extrait du 31/01/2026
    for (const s of r.body.stations.filter((s: any) => !s.raisonExclusion)) assert.ok(s.prix >= m.prix)
  })
  it('paramètres invalides refusés et DROM (971–976) acceptés', async () => {
    await request(srv).get('/api/stations?lat=10&lon=200').set(auth('conducteur')).expect(400)
    await request(srv).get('/api/stations?adresse=Toulon&carburant=Kerosene').set(auth('conducteur')).expect(400)
    assert.equal(valider(RechercheZ, { lat: -20.88, lon: 55.45 }).lat, -20.88) // La Réunion (974)
    assert.equal(valider(RechercheZ, { lat: 16.25, lon: -61.55 }).lon, -61.55) // Guadeloupe (971)
    assert.equal(valider(RechercheZ, { lat: 4.94, lon: -52.33 }).lat, 4.94) // Guyane (973)
    assert.equal(valider(RechercheZ, { lat: -12.78, lon: 45.23 }).lon, 45.23) // Mayotte (976)
  })
  it('fiche station et points de la carte', async () => {
    const r = await request(srv).get('/api/stations/carte?carburant=SP98').set(auth('conducteur')).expect(200)
    assert.ok(r.body.stations.length > 1000)
    assert.ok(r.body.stations.every((s: any) => s.p > 0 && s.p <= 5))
    const f = await request(srv).get(`/api/stations/${r.body.stations[0].id}`).set(auth('conducteur')).expect(200)
    assert.ok(Array.isArray(f.body.prix) && Array.isArray(f.body.horaires))
  })
  it('règle de classement', () => {
    const base = { id: '1', adresse: '', ville: '', cp: '', lat: 0, lon: 0, distance_km: 1, prix: 1.6, mise_a_jour: '2026-01-31T10:00:00Z', autoroute: false, rupture: false, fermeture_temporaire: false, ouverture: 'ouvert' }
    const [a, b, c, d] = classer([{ ...base, rupture: true }, { ...base, ouverture: 'ferme' }, { ...base, mise_a_jour: '2026-01-10T10:00:00Z' }, { ...base, autoroute: true }], '2026-01-31 14:20', true)
    assert.deepEqual([a.raisonExclusion, b.raisonExclusion, c.raisonExclusion, d.raisonExclusion], ['rupture', 'fermee_a_cette_heure', 'prix_ancien', 'autoroute'])
  })
})

describe('Analyse', () => {
  it('historique et prévisions', async () => {
    const h = await request(srv).get('/api/prix/historique?departement=83&carburant=Gazole&jours=31').set(auth('conducteur')).expect(200)
    assert.ok(h.body.jours.length >= 20)
    assert.ok(h.body.jours.every((j: any) => j.prix > 1 && j.prix < 3))
    const p = await request(srv).get('/api/previsions?departement=83&carburant=Gazole').set(auth('conducteur')).expect(200)
    assert.ok('jours' in p.body)
  })
  it('simulateur', async () => {
    const r = await request(srv).post('/api/simulateur').set(auth('gestionnaire1'))
      .send({ vehicules: 10, litresParVehicule: 2000, partAutoroute: 30, objectifAutoroute: 5 }).expect(201)
    assert.equal(r.body.litresDeplaces, 5000)
    assert.equal(r.body.fallbackNational, false)
    assert.ok(Math.abs(r.body.economieAnnuelleEur - 5000 * Math.max(0, r.body.ecartEurL)) <= 3)
    const paris = await request(srv).post('/api/simulateur').set(auth('gestionnaire1'))
      .send({ vehicules: 10, litresParVehicule: 2000, partAutoroute: 30, objectifAutoroute: 5, departement: '75' }).expect(201)
    assert.equal(paris.body.fallbackNational, true)
    assert.match(paris.body.avertissement, /moyenne nationale/)
    await request(srv).post('/api/simulateur').set(auth('gestionnaire1')).send({ vehicules: 0, litresParVehicule: 1, partAutoroute: 1 }).expect(400)
    const s = valider(SimulateurZ, { vehicules: 2, litresParVehicule: 1000, partAutoroute: 50, objectifAutoroute: 10 })
    assert.equal(simuler(s, -0.1).economieAnnuelleEur, 0)
  })
})

describe('Assistant et validation humaine', () => {
  it('le chat transmet l’entreprise du jeton', async () => {
    const r = await request(srv).post('/api/assistant/chat').set(auth('gestionnaire2')).send({ message: 'bonjour' }).expect(201)
    assert.equal(r.body.texte, 'entreprise=2')
  })
  it('une autre entreprise ne voit pas l’action et ne peut pas la valider', async () => {
    const v = await request(srv).get('/api/validations').set(auth('gestionnaire2')).expect(200)
    assert.equal(v.body.actions.length, 0)
    await request(srv).post('/api/validations/decision').set(auth('gestionnaire2'))
      .send({ source: 'workflow', id: 'rapportHebdo', runId: 'run-1', approuve: true }).expect(403)
    assert.equal(decisions.length, 0)
  })
  it('validation : l’alerte est publiée en base avec le nom du validateur', async () => {
    const r = await request(srv).post('/api/validations/decision').set(auth('gestionnaire1'))
      .send({ source: 'workflow', id: 'rapportHebdo', runId: 'run-1', etape: 'validation-humaine', approuve: true, contenuModifie: 'Texte relu' }).expect(201)
    assert.ok(r.body.alertePubliee)
    const { rows } = await admin.query(`SELECT valide_par, contenu, entreprise_id FROM alerte_client WHERE id_alerte = $1`, [r.body.alertePubliee])
    assert.deepEqual(rows[0], { valide_par: 'sarah', contenu: 'Texte relu', entreprise_id: 1 })
  })
  it('rejet : rien n’est écrit', async () => {
    const r = await request(srv).post('/api/validations/decision').set(auth('gestionnaire1'))
      .send({ source: 'workflow', id: 'rapportHebdo', runId: 'run-1', approuve: false, motif: 'Pas maintenant' }).expect(201)
    assert.equal(r.body.alertePubliee, null)
  })
})
