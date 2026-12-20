import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountRegistry } from '../lib/accounts.mjs'

test('account lookup re-reads the host, refusing removed, changed and expired logins', async () => {
  for (const replacement of [undefined, { type: 'oauth', access: 'changed', userId: 'other' }, { type: 'oauth', access: 'expired', userId: 'one', expires: Date.now() - 1 }]) {
    const registry = accountRegistry()
    let current = { type: 'oauth', access: 'first', userId: 'one' }
    await registry.observe(async () => current)
    assert.equal(await registry.hasKnown(), true)
    current = replacement
    assert.equal(await registry.resolve('one'), undefined)
    assert.equal(await registry.hasKnown(), false)
  }
})

test('exact user ids separate accounts whose masked names are the same', async () => {
  const registry = accountRegistry()
  await registry.observe(async () => ({ type: 'oauth', access: 'first', userId: 'one', accountId: '138****8000' }))
  await registry.observe(async () => ({ type: 'oauth', access: 'second', userId: 'two', accountId: '138****8000' }))
  assert.equal((await registry.resolve('two')).access, 'second')
  assert.equal(await registry.resolve('unknown'), undefined)
})
