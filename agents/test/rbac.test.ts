import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.CARBUSMART_MODEL = 'mock'

const { agentPourRole, discuter, listerValidationsEnAttente, mastra, pseudonymiserId, traiterDecisionValidation } = await import('../src/mastra/index')

test('RBAC routage (#7) : conducteur limité à agentStations, gestionnaire accède au superviseur', async () => {
  assert.equal(agentPourRole('conducteur', 'multi'), 'agentStations')
  assert.equal(agentPourRole('conducteur', 'unique'), 'agentStations')
  assert.equal(agentPourRole('inconnu', 'multi'), 'agentStations')
  assert.equal(agentPourRole('gestionnaire', 'multi'), 'superviseur')
  assert.equal(agentPourRole('charge_clientele', 'multi'), 'superviseur')
  assert.equal(agentPourRole('admin', 'unique'), 'agentUnique')

  const rCond = await discuter(
    'multi',
    'Bonjour',
    { utilisateur: 'keycloak-sub-1234', entrepriseId: 1, role: 'conducteur' },
    'thread-cond-1',
    mastra,
  )
  assert.equal(typeof rCond.texte, 'string')
})

test('pseudonymisation (#6) : l’ID Keycloak brut est haché de manière déterministe', () => {
  const p1 = pseudonymiserId('123e4567-e89b-12d3-a456-426614174000')
  const p2 = pseudonymiserId('123e4567-e89b-12d3-a456-426614174000')
  assert.match(p1, /^usr_[0-9a-f]{16}$/)
  assert.equal(p1, p2)
  assert.equal(pseudonymiserId(p1), p1)
})

test('validations humaines (#13) : lister, appliquer contenuModifie et bloquer double soumission', async () => {
  const actions = await listerValidationsEnAttente(mastra)
  assert.ok(Array.isArray(actions))

  const fauxAgent = {
    approveToolCallGenerate: async () => ({
      text: 'ok',
      toolResults: [{ result: { statut: 'validee', titre: 'Alerte', contenu: 'Brouillon initial', typeAlerte: 'alerte', entrepriseId: 1 } }],
    }),
  }
  const fauxMastra = { getAgent: () => fauxAgent } as any
  const r1 = await traiterDecisionValidation(
    { source: 'agent', id: 'superviseur', runId: 'run-test-13', toolCallId: 'tc-1', approuve: true, contenuModifie: 'Texte modifié par Sarah', validePar: 'sarah' },
    fauxMastra,
  )
  assert.equal(r1.status, 200)
  assert.equal(r1.body.publication.contenu, 'Texte modifié par Sarah')

  const r2 = await traiterDecisionValidation(
    { source: 'agent', id: 'superviseur', runId: 'run-test-13', toolCallId: 'tc-1', approuve: true, validePar: 'sarah' },
    fauxMastra,
  )
  assert.equal(r2.status, 409)
})
