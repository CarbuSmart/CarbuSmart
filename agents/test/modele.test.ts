import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Agent } from '@mastra/core/agent'
import { cleRequise } from '../src/mastra/lib/modele'

test('la clé attendue dépend du fournisseur choisi', () => {
  assert.equal(cleRequise(undefined), 'MISTRAL_API_KEY')
  assert.equal(cleRequise('mistral/mistral-small-latest'), 'MISTRAL_API_KEY')
  assert.equal(cleRequise('groq/openai/gpt-oss-120b'), 'GROQ_API_KEY')
  assert.equal(cleRequise('mock'), null)
  assert.throws(() => cleRequise('autre/modele'), /non prévu/)
})

test('le routeur Mastra résout un modèle Groq sans appel réseau', async () => {
  const avant = process.env.GROQ_API_KEY
  process.env.GROQ_API_KEY = avant ?? 'cle-de-test'
  const agent = new Agent({ id: 't', name: 't', instructions: 't', model: 'groq/openai/gpt-oss-120b' as any })
  const m: any = await agent.getModel()
  assert.equal(m.provider, 'groq'); assert.equal(m.modelId, 'openai/gpt-oss-120b')
  if (avant === undefined) delete process.env.GROQ_API_KEY
})
