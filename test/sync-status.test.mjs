import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { newAttempt, statusRecord, statusMessage, syncStatusStore } from '../lib/sync-status.mjs'
import plugin from '../index.mjs'

const account = { type: 'oauth', access: 'synthetic-gateway', refresh: '', userId: 'synthetic-user' }
const challenge = { challengeId: 'a'.repeat(43), claimToken: 'b'.repeat(43), verificationUrl: `/api/workspace/auth/sms-verification#challengeId=${'a'.repeat(43)}&pageToken=${'c'.repeat(43)}`, expiresAt: Date.now() + 120000 }
const record = extra => ({ ...newAttempt(), phase: 'failed', stage: 'sms', at: Date.now(), httpStatus: 503, ...extra })

test('persisted diagnostics survive a fresh plugin process without another SMS request', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'loomy-status-'))
  const original = globalThis.fetch
  let sends = 0
  globalThis.fetch = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/sms-challenges')) return Response.json({ success: true, data: challenge })
    if (path.endsWith('/status')) return Response.json({ success: true, data: { status: 'verified' } })
    if (path.endsWith('/cancel')) return Response.json({ success: true, data: {} })
    if (path.endsWith('/sms-code')) { sends++; return Response.json({ success: false, code: 'SMS_RATE_LIMITED', error: 'sensitive-server-response' }, { status: 429 }) }
    throw Error('No other request expected')
  }
  try {
    const p = await plugin({ directory, magpie: { cardActions: true } })
    const flow = await p.auth.methods.at(-1).authorize({ phone: '13800138000' }, { account })
    assert.equal((await flow.callback('123456')).type, 'failed')
    const child = `
      import plugin from ${JSON.stringify(new URL('../index.mjs', import.meta.url).href)};
      globalThis.fetch = () => { throw Error('No network permitted when reading status') };
      const p = await plugin({ directory: process.argv[1], magpie: { cardActions: true } });
      const result = await p.auth.action(async () => (${JSON.stringify(account)}), {}, { id: 'loomy-sms-status' });
      process.stdout.write(JSON.stringify(result));
    `
    const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', child, directory], { encoding: 'utf8' }))
    assert.match(result.message, /限制了短信请求频率/)
    assert.match(result.message, /HTTP 429/)
    assert.equal(sends, 1)
    const folder = join(directory, 'loomy-mobile-status')
    assert.equal(statSync(folder).mode & 0o777, 0o700)
    for (const name of readdirSync(folder)) {
      const path = join(folder, name)
      assert.equal(statSync(path).mode & 0o777, 0o600)
      const text = readFileSync(path, 'utf8')
      assert.equal(JSON.parse(text).smsState, 'rejected')
      for (const secret of ['13800138000', '123456', account.access, challenge.claimToken, 'sensitive-server-response']) assert.ok(!text.includes(secret))
    }
  } finally { globalThis.fetch = original; rmSync(directory, { recursive: true, force: true }) }
})

test('OpenCode project directories are never used for Magpie diagnostic storage', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'loomy-project-'))
  try {
    await plugin({ directory })
    assert.deepEqual(readdirSync(directory), [])
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('the store keeps only allowlisted fields and does not persist raw errors or server codes', () => {
  const value = statusRecord(record({ phone: 'secret-phone', message: 'secret-response', code: 'SECRET_TOKEN', traceId: 'f'.repeat(32), cookie: 'secret-cookie' }))
  assert.equal(value.phone, undefined)
  assert.equal(value.message, undefined)
  assert.equal(value.cookie, undefined)
  assert.equal(value.code, undefined)
  assert.equal(value.traceId, 'f'.repeat(32))
  assert.match(statusMessage(value), /请求发送短信/)
  assert.match(statusMessage(value), /HTTP 503/)
  assert.equal(statusRecord(record({ stage: 'untrusted' })), undefined)
  assert.equal(statusRecord(record({ attemptId: '../outside' })), undefined)
})

test('a late update of an older attempt never hides the latest attempt', () => {
  const directory = mkdtempSync(join(tmpdir(), 'loomy-order-'))
  try {
    const store = syncStatusStore(directory)
    const earlier = record({ startedAt: Date.now() - 1000 })
    const latest = record()
    assert.equal(store.write(earlier), true)
    assert.equal(store.write(latest), true)
    assert.equal(store.write({ ...earlier, at: Date.now(), phase: 'requested' }), true)
    assert.equal(store.read().value.attemptId, latest.attemptId)
    const olderRead = syncStatusStore(directory, () => Date.now() + 700_000).read().value
    assert.equal(olderRead.phase, 'failed')
    assert.match(statusMessage({ ...olderRead, phase: 'sending' }, Date.now() + 700_000), /结果未知/)
    assert.deepEqual(syncStatusStore(directory, () => Date.now() + 86_400_001).read(), {})
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('bounded cleanup preserves unrelated files and tolerates corrupt records', () => {
  const directory = mkdtempSync(join(tmpdir(), 'loomy-bounds-'))
  try {
    const store = syncStatusStore(directory)
    const startedAt = Date.now() - 100
    for (let i = 0; i < 20; i++) store.write(record({ startedAt: startedAt + i }))
    const folder = join(directory, 'loomy-mobile-status')
    writeFileSync(join(folder, 'unrelated.txt'), 'preserve')
    store.write(record())
    const names = readdirSync(folder).filter(n => n.endsWith('.json')).sort().reverse()
    assert.equal(names.length, 16)
    writeFileSync(join(folder, names[0]), '{invalid')
    assert.ok(store.read().value)
    assert.equal(readFileSync(join(folder, 'unrelated.txt'), 'utf8'), 'preserve')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('an unwritable diagnostic directory does not turn failed SMS into a successful login', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'loomy-io-'))
  const original = globalThis.fetch
  try {
    writeFileSync(join(directory, 'loomy-mobile-status'), 'blocks-directory')
    const store = syncStatusStore(directory)
    assert.equal(store.write(record()), false)
    assert.equal(store.read().unavailable, true)
    const p = await plugin({ directory, magpie: { cardActions: true } })
    globalThis.fetch = async () => Response.json({ success: false }, { status: 503 })
    assert.equal((await p.auth.methods.at(-1).authorize({ phone: '13800138000' }, { account })).type, 'failed')
    const status = await p.auth.action(async () => account, {}, { id: 'loomy-sms-status' })
    assert.match(status.message, /状态未能保存/)
  } finally { globalThis.fetch = original; rmSync(directory, { recursive: true, force: true }) }
})
