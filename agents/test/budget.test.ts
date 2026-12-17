import { test } from 'node:test'
import assert from 'node:assert/strict'
import { traces } from '../src/mastra/lib/db'
import { budgetAtteint, initialiserTraces } from '../src/mastra/lib/trace'

test('le plafond quotidien de dépense LLM coupe l’assistant une fois atteint', async () => {
  await initialiserTraces()
  process.env.COUT_MAX_JOUR_EUR = '1000'
  const avant = await budgetAtteint()
  assert.equal(avant.atteint, false)
  const { rows: [r] } = await traces.query(`INSERT INTO mastra.cout_appel (agent, mode, cout_eur) VALUES ('test-budget', 'test', 5000) RETURNING id`)
  try {
    const apres = await budgetAtteint()
    assert.equal(apres.atteint, true)
    assert.ok(apres.depense >= 5000)
  } finally {
    await traces.query('DELETE FROM mastra.cout_appel WHERE id = $1', [r.id])
    delete process.env.COUT_MAX_JOUR_EUR
  }
})
