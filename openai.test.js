import test from 'node:test'
import assert from 'node:assert/strict'
import { summarize } from './openai.js'

for (const [status, payload, expected] of [
  [401, {}, 'configuration'],
  [400, { error: { code: 'context_length_exceeded' } }, 'context'],
  [429, { error: { code: 'rate_limit_exceeded' } }, 'rate_limit'],
  [503, {}, 'provider'],
  [200, { choices: [{ finish_reason: 'length' }] }, 'truncated'],
  [200, { choices: [{ message: { refusal: 'refused' } }] }, 'refusal']
]) {
  test('OpenAI error: ' + expected, async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json(payload, { status }))
    await assert.rejects(summarize({ body: '{}' }, 'test'), { code: expected })
  })
}
