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
process.env.GEOCODAGE_URL = 'http://127.0.0.1:9'
process.env.WEB_DIST = 'aucun'
process.env.KEYCLOAK_PUBLIC_URL = 'https://auth.carbulis.duckdns.org'

import { creerModule } from '../src/app'
import { configurerSecurite } from '../src/securite'

/**
 * Recette sécurité de l'API (OWASP Top 10) : contrôle d'accès (A01), injections (A03),
 * fuite de secrets (A02/A05), en-têtes HTTP (A05), limitation des requêtes (A04).
 */
const JETONS: Record<string, any> = {
  conducteur: { sub: 'u-cond', preferred_username: 'lucas', realm_access: { roles: ['conducteur'] }, entreprise_id: 1 },
  gestionnaire1: { sub: 'u-g1', preferred_username: 'sarah', realm_access: { roles: ['gestionnaire'] }, entreprise_id: 1 },
  gestionnaire2: { sub: 'u-g2', preferred_username: 'karim', realm_access: { roles: ['gestionnaire'] }, entreprise_id: 2 },
  adam: { sub: 'u-cc', preferred_username: 'adam', realm_access: { roles: ['charge_clientele'] } },
  sansrole: { sub: 'u-x', realm_access: { roles: ['offline_access'] } },
  bavard: { sub: 'u-b', preferred_username: 'bavard', realm_access: { roles: ['conducteur'] }, entreprise_id: 1 },
}
const verifier = async (j: string) => { if (!JETONS[j]) throw new Error('invalide'); return JETONS[j] }
const auth = (j: string) => ({ Authorization: `Bearer ${j}` })

const faux = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.headers.authorization !== 'Bearer jeton-service') { res.statusCode = 401; return res.end('{}') }
  if (req.url === '/carbusmart/validations') return res.end(JSON.stringify({ actions: [
    { source: 'workflow', id: 'rapportHebdo', runId: 'run-a', proposition: { titre: 'Rapport A', contenu: 'x', typeAlerte: 'rapport', entrepriseId: 1 } },
    { source: 'workflow', id: 'rapportHebdo', runId: 'run-b', proposition: { titre: 'Rapport B', contenu: 'y', typeAlerte: 'rapport', entrepriseId: 2 } }] }))
  if (req.url === '/carbusmart/chat') return res.end(JSON.stringify({ texte: 'ok', outils: [] }))
  if (req.url === '/carbusmart/validations/decision') return res.end(JSON.stringify({ ok: true, publication: null }))
  res.statusCode = 404; res.end('{}')
})

let app: INestApplication
let srv: any
const admin = new Pool({ connectionString: process.env.ADMIN_TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/datacarbu_test' })
let nbPrixAvant = 0

before(async () => {
  await new Promise<void>(r => faux.listen(0, '127.0.0.1', () => r()))
  process.env.MASTRA_URL = `http://127.0.0.1:${(faux.address() as AddressInfo).port}`
  process.env.MASTRA_API_TOKEN = 'jeton-service'
  app = await NestFactory.create(creerModule(verifier), { logger: false })
  app.setGlobalPrefix('api')
  configurerSecurite(app, [
    { nom: 'assistant-minute', fenetreMs: 60_000, max: 3, filtre: (r: any) => r.path === '/api/assistant/chat' },
    { nom: 'api', fenetreMs: 60_000, max: 1000, filtre: (r: any) => String(r.path).startsWith('/api/') },
  ])
  await app.init()
  srv = app.getHttpServer()
  nbPrixAvant = Number((await admin.query('SELECT count(*) FROM prix')).rows[0].count)
})
after(async () => { await admin.end(); await app.close(); faux.close() })

const ROUTES_PROTEGEES: [string, string, any?][] = [
  ['get', '/api/moi'], ['get', '/api/stations?adresse=Toulon'], ['get', '/api/stations/carte'], ['get', '/api/stations/83500001'],
  ['get', '/api/prix/historique?departement=83'], ['get', '/api/previsions'], ['post', '/api/simulateur', { vehicules: 10 }],
  ['get', '/api/flotte'], ['get', '/api/entreprises'], ['post', '/api/assistant/chat', { message: 'bonjour' }],
  ['get', '/api/validations'], ['post', '/api/validations/decision', {}], ['post', '/api/workflows/rapport-hebdo', {}],
]

describe('A01 – Contrôle d’accès', () => {
  it('un visiteur non connecté ne voit rien (401 sur toutes les routes de données)', async () => {
    for (const [m, u, b] of ROUTES_PROTEGEES) {
      const r = await (request(srv) as any)[m](u).send(b)
      assert.equal(r.status, 401, `${m.toUpperCase()} ${u}`)
    }
  })
  it('un jeton invalide, forgé ou mal formé est refusé', async () => {
    for (const h of ['Bearer inconnu', 'Bearer ', 'Basic YWRtaW46YWRtaW4=', 'bearer gestionnaire1', 'Bearer gestionnaire1 x']) {
      const r = await request(srv).get('/api/flotte').set('Authorization', h)
      assert.equal(r.status, 401, h)
    }
  })
  it('un compte sans rôle CarbuSmart est refusé (403)', async () => {
    assert.equal((await request(srv).get('/api/stations/carte').set(auth('sansrole'))).status, 403)
  })
  it('chaque rôle n’accède qu’à ses fonctions', async () => {
    const attendu: [string, string, string, number][] = [
      ['conducteur', 'get', '/api/flotte', 403], ['conducteur', 'get', '/api/validations', 403], ['conducteur', 'get', '/api/entreprises', 403],
      ['conducteur', 'post', '/api/workflows/rapport-hebdo', 403], ['gestionnaire1', 'get', '/api/entreprises', 403],
      ['gestionnaire1', 'post', '/api/workflows/rapport-hebdo', 403], ['gestionnaire1', 'get', '/api/flotte', 200], ['adam', 'get', '/api/entreprises', 200],
    ]
    for (const [j, m, u, s] of attendu) {
      const r = await (request(srv) as any)[m](u).set(auth(j)).send({ entrepriseId: 2 })
      assert.equal(r.status, s, `${j} ${m.toUpperCase()} ${u}`)
    }
  })
  it('cloisonnement : un client ne lit jamais la flotte d’un autre, même en forçant les paramètres', async () => {
    for (const q of ['?entreprise=2', '?entreprise_id=2', '?entreprise=2&entreprise=1', '?entreprise[]=2']) {
      const r = await request(srv).get('/api/flotte' + q).set(auth('gestionnaire1'))
      assert.equal(r.status, 200, q)
      assert.equal(r.body.entrepriseId ?? r.body.entreprise_id ?? 1, 1, q)
      assert.doesNotMatch(JSON.stringify(r.body), /"entreprise(_id|Id)":2\b/, q)
    }
  })
  it('cloisonnement : un client ne voit ni ne valide l’action d’un autre client', async () => {
    const v = await request(srv).get('/api/validations').set(auth('gestionnaire1'))
    assert.deepEqual(v.body.actions.map((a: any) => a.runId), ['run-a'])
    const d = await request(srv).post('/api/validations/decision').set(auth('gestionnaire1'))
      .send({ source: 'workflow', id: 'rapportHebdo', runId: 'run-b', approuve: true })
    assert.equal(d.status, 403)
  })
})

describe('A03 – Injections SQL sur l’API', () => {
  const CHARGES = [`' OR '1'='1`, `'; DROP TABLE prix; --`, `1 OR 1=1`, `1; SELECT pg_sleep(5)`, `Toulon' UNION SELECT usename, passwd FROM pg_shadow --`, `%27%20OR%201%3D1`]
  it('les paramètres piégés sont refusés (400/404) ou traités comme du texte, jamais une erreur 500', async () => {
    for (const c of CHARGES) {
      const e = encodeURIComponent(c)
      for (const u of [`/api/stations?adresse=${e}`, `/api/stations?carburant=${e}&adresse=Toulon`, `/api/stations/${e}`,
                       `/api/prix/historique?departement=${e}`, `/api/previsions?departement=${e}`, `/api/stations/carte?carburant=${e}`]) {
        const t0 = Date.now()
        const r = await request(srv).get(u).set(auth('gestionnaire1'))
        assert.ok([200, 400, 404].includes(r.status), `${u} -> ${r.status}`)
        assert.ok(Date.now() - t0 < 3000, `${u} : réponse lente, injection temporelle possible`)
        // Le texte saisi peut être renvoyé tel quel dans le message (traité comme du texte) ; aucune donnée système ni erreur SQL ne doit sortir
        assert.doesNotMatch(JSON.stringify(r.body), /SCRAM-SHA-256|md5[0-9a-f]{32}|syntax error|"usename"|postgresql:\/\//i, u)
      }
    }
  })
  it('les corps JSON piégés sont refusés par la validation Zod', async () => {
    for (const b of [{ vehicules: "10; DROP TABLE prix" }, { vehicules: { $gt: 0 } }, { departement: "83' OR 1=1--" }, { carburant: ['Gazole', 'SP95'] }]) {
      const r = await request(srv).post('/api/simulateur').set(auth('gestionnaire1')).send(b)
      assert.equal(r.status, 400, JSON.stringify(b))
    }
  })
  it('la base est intacte après les tentatives', async () => {
    const n = Number((await admin.query('SELECT count(*) FROM prix')).rows[0].count)
    assert.equal(n, nbPrixAvant)
  })
})

describe('A02/A05 – Secrets et en-têtes', () => {
  it('aucune réponse ne contient de secret (URL de base, jeton de service, clé d’API)', async () => {
    const corps: string[] = []
    for (const [m, u, b] of ROUTES_PROTEGEES) corps.push(JSON.stringify((await (request(srv) as any)[m](u).set(auth('adam')).send(b ?? {})).body))
    corps.push(JSON.stringify((await request(srv).get('/api/config')).body))
    corps.push(JSON.stringify((await request(srv).get('/api/sante')).body))
    const tout = corps.join('\n')
    for (const motif of [/postgres(ql)?:\/\//i, /jeton-service/, /gsk_[A-Za-z0-9]{10,}/, /sk-[A-Za-z0-9]{10,}/, /MISTRAL_API_KEY|GROQ_API_KEY|MASTRA_API_TOKEN/, /-----BEGIN/, /password/i]) {
      assert.doesNotMatch(tout, motif, String(motif))
    }
  })
  it('les erreurs ne divulguent ni pile d’appels ni détail SQL', async () => {
    const r = await request(srv).get('/api/stations/999999999').set(auth('gestionnaire1'))
    assert.doesNotMatch(JSON.stringify(r.body), /at \w+ \(|node_modules|SELECT |relation /)
  })
  it('les en-têtes de sécurité sont présents sur l’API', async () => {
    const r = await request(srv).get('/api/sante')
    assert.match(r.headers['content-security-policy'], /default-src 'self'/)
    assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/)
    assert.match(r.headers['content-security-policy'], /https:\/\/auth\.carbulis\.duckdns\.org/)
    assert.match(r.headers['strict-transport-security'], /max-age=31536000/)
    assert.equal(r.headers['x-content-type-options'], 'nosniff')
    assert.equal(r.headers['x-frame-options'], 'DENY')
    assert.ok(r.headers['referrer-policy'])
    assert.ok(r.headers['permissions-policy'])
    assert.equal(r.headers['x-powered-by'], undefined)
  })
})

describe('A04 – Limitation des requêtes', () => {
  it('l’assistant est plafonné par utilisateur (429 avec Retry-After), sans gêner les autres', async () => {
    const codes: number[] = []
    for (let i = 0; i < 5; i++) codes.push((await request(srv).post('/api/assistant/chat').set(auth('bavard')).send({ message: 'prix ?' })).status)
    assert.deepEqual(codes, [201, 201, 201, 429, 429])
    const r = await request(srv).post('/api/assistant/chat').set(auth('bavard')).send({ message: 'prix ?' })
    assert.ok(Number(r.headers['retry-after']) > 0)
    assert.equal((await request(srv).post('/api/assistant/chat').set(auth('gestionnaire2')).send({ message: 'prix ?' })).status, 201)
  })
})
