import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webSessionMethod, verificationPage, webCookie, webRequest } from '../lib/web-session.mjs'
import plugin from '../index.mjs'

const originalFetch = globalThis.fetch
const id = 'a'.repeat(43), claim = 'b'.repeat(43), page = 'c'.repeat(43)
const old = { type: 'oauth', access: 'synthetic-gateway', refresh: '', userId: 'synthetic-user', uid: 'synthetic-user', accountId: '138****8000' }
function challenge(extra = {}) {
  return { challengeId: id, claimToken: claim, verificationUrl: `/api/workspace/auth/sms-verification#challengeId=${id}&pageToken=${page}`, expiresAt: Date.now() + 120000, ...extra }
}
function fixture(options = {}) {
  const seen = []
  let polls = 0
  const request = async (path, init = {}) => {
    seen.push({ path, ...init })
    init.signal?.throwIfAborted()
    if (path === '/api/auth/sms-challenges') return { data: options.challenge ?? challenge() }
    if (path.endsWith('/status')) return { data: options.status ?? { status: polls++ ? 'verified' : 'pending' } }
    if (path.endsWith('/cancel')) return { data: {} }
    if (path === '/api/auth/sms-code') {
      if (options.sendError) throw Error('短信发送结果未确认')
      return { data: { messageId: 'synthetic-msg', expiresIn: 300 } }
    }
    if (path === '/api/auth/login') return { data: { userId: options.uid ?? old.userId }, headers: new Headers(options.missingCookie ? {} : { 'set-cookie': 'loomy_web_session=synthetic-web; Path=/; HttpOnly; Secure' }) }
    if (path === '/api/auth/me') return { data: { userId: options.uid ?? old.userId } }
    throw Error('Unexpected request')
  }
  return { seen, method: webSessionMethod({ request, sleep: async () => {}, ...options.methodOptions }) }
}
beforeEach(() => { globalThis.fetch = () => { throw Error('test must not contact live services') } })
afterEach(() => { globalThis.fetch = originalFetch })

test('official verification page never contains the private claim token', () => {
  const url = new URL(verificationPage(challenge()))
  assert.equal(url.origin, 'https://loomy.xunfei.cn')
  assert.equal(new URLSearchParams(url.hash.slice(1)).get('pageToken'), page)
  assert.ok(!url.href.includes(claim))
})

test('foreign, malformed, mixed and expired verification pages are refused before opening', async () => {
  for (const verificationUrl of [
    `https://evil.test/#challengeId=${id}&pageToken=${page}`,
    `//evil.test/#challengeId=${id}&pageToken=${page}`,
    `/api/workspace/auth/sms-verification#challengeId=${id}&pageToken=${claim}`,
    `/api/workspace/auth/sms-verification#challengeId=${page}&pageToken=${page}`,
    `/api/workspace/auth/sms-verification#challengeId=${id}&pageToken=${page}&extra=1`,
    `/api/workspace/auth/sms-verification?next=https://evil.test#challengeId=${id}&pageToken=${page}`,
    `/api/auth/sms-verification#challengeId=${id}&pageToken=${page}`,
  ]) assert.throws(() => verificationPage(challenge({ verificationUrl })))
  const { method, seen } = fixture({ challenge: challenge({ expiresAt: Date.now() - 1 }) })
  const result = await method.authorize({ phone: '13800138000' }, { account: old })
  assert.equal(result.type, 'failed')
  assert.ok(!seen.some(s => s.path === '/api/auth/sms-code'))
})

test('only an existing identified account can request web-session synchronization', async () => {
  const { method, seen } = fixture()
  for (const account of [undefined, { ...old, userId: '', uid: '' }, { type: 'api', key: 'synthetic' }]) {
    const result = await method.authorize({ phone: '13800138000' }, { account })
    assert.equal(result.type, 'failed')
  }
  assert.equal((await method.authorize({ phone: 'invalid' }, { account: old })).type, 'failed')
  assert.equal(seen.length, 0)
})

test('human verification precedes one SMS and the same account is kept on success', async () => {
  const { method, seen } = fixture()
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  assert.equal(flow.method, 'code')
  assert.match(flow.instructions, /安全验证/)
  assert.ok(!flow.instructions.includes('13800138000'))
  const result = await flow.callback('123456')
  assert.deepEqual(result, { ...old, type: 'success', webSession: 'synthetic-web' })
  assert.equal(old.webSession, undefined)
  const sends = seen.filter(s => s.path === '/api/auth/sms-code')
  assert.equal(sends.length, 1)
  assert.equal(seen.filter(s => s.path.endsWith('/status')).length, 2)
  assert.equal(sends[0].body.claimToken, claim)
  const login = seen.find(s => s.path === '/api/auth/login')
  assert.equal(login.body.messageId, 'synthetic-msg')
  assert.equal(login.body.code, '123456')
  assert.equal(seen.find(s => s.path === '/api/auth/me').cookie, 'synthetic-web')
  assert.equal((await flow.callback('123456')).type, 'failed')
  assert.equal(seen.filter(s => s.path === '/api/auth/login').length, 1)
})

test('a different account never replaces the existing check-in session', async () => {
  const { method } = fixture({ uid: 'different-user' })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  const result = await flow.callback('123456')
  assert.equal(result.type, 'failed')
  assert.match(result.error, /账号不一致/)
  assert.ok(!JSON.stringify(result).includes('synthetic-web'))
  assert.equal(old.webSession, undefined)
})

test('missing cookie cannot be replaced with gateway token or login JSON', async () => {
  const { method, seen } = fixture({ missingCookie: true })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  const result = await flow.callback('123456')
  assert.equal(result.type, 'failed')
  assert.match(result.error, /没有返回有效/)
  assert.ok(!seen.some(s => s.path === '/api/auth/me'))
})

test('old hosts can resolve the authenticated user without passing ctx.account', async () => {
  const { method } = fixture({ methodOptions: {
    hasAccounts: async () => true,
    resolveAccount: async uid => uid === old.userId ? old : undefined,
  } })
  const flow = await method.authorize({ phone: '13800138000' })
  assert.equal(flow.method, 'code')
  const result = await flow.callback('123456')
  assert.deepEqual(result, { ...old, type: 'success', webSession: 'synthetic-web' })
})

test('old hosts never fall back to a different registered account', async () => {
  for (const target of [undefined, { ...old, userId: 'another-user', uid: 'another-user' }]) {
    const { method } = fixture({ methodOptions: { hasAccounts: async () => true, resolveAccount: async () => target } })
    const flow = await method.authorize({ phone: '13800138000' })
    const result = await flow.callback('123456')
    assert.equal(result.type, 'failed')
    assert.ok(!JSON.stringify(result).includes('synthetic-web'))
  }
})

test('a rejected or unknown security decision sends no SMS', async () => {
  for (const status of ['failed', 'cancelled', 'expired', 'unrecognized']) {
    const { method, seen } = fixture({ status: { status } })
    const flow = await method.authorize({ phone: '13800138000' }, { account: old })
    const result = await flow.callback('123456')
    assert.equal(result.type, 'failed')
    assert.ok(!seen.some(s => s.path === '/api/auth/sms-code'))
    assert.ok(seen.some(s => s.path.endsWith('/cancel')))
  }
})

test('an uncertain send is never retried automatically', async () => {
  const { method, seen } = fixture({ sendError: true })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  const result = await flow.callback('123456')
  assert.equal(result.type, 'failed')
  assert.equal(seen.filter(s => s.path === '/api/auth/sms-code').length, 1)
})

test('cancellation while waiting cancels the challenge and never sends a code', async () => {
  const controller = new AbortController()
  const { method, seen } = fixture({ status: { status: 'pending' }, methodOptions: { sleep: (_ms, _v, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })
    if (signal.aborted) reject(Error('aborted'))
  }) } })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old, signal: controller.signal })
  controller.abort()
  const result = await flow.callback('123456')
  assert.equal(result.type, 'failed')
  assert.ok(!seen.some(s => s.path === '/api/auth/sms-code'))
  assert.ok(seen.some(s => s.path.endsWith('/cancel')))
})

test('an invalid OTP aborts the flow before accepting login results', async () => {
  const { method, seen } = fixture()
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  const result = await flow.callback('bad')
  assert.equal(result.type, 'failed')
  assert.ok(!seen.some(s => s.path === '/api/auth/login'))
})

test('cookie extraction isolates the exact session cookie and rejects a deletion', () => {
  const h = new Headers()
  h.append('set-cookie', 'unrelated=abc; Path=/')
  h.append('set-cookie', 'loomy_web_session=synthetic-xyz; Expires=Wed, 21 Oct 2030 07:28:00 GMT; HttpOnly; Secure')
  assert.equal(webCookie(h), 'synthetic-xyz')
  assert.equal(webCookie({ get: () => 'other=abc, loomy_web_session=synthetic-fallback; Path=/' }), 'synthetic-fallback')
  assert.throws(() => webCookie(new Headers({ 'set-cookie': 'loomy_web_session=; Max-Age=0' })))
  assert.throws(() => webCookie(new Headers({ 'set-cookie': 'other=loomy_web_session=synthetic' })))
})

test('HTTP errors, redirects and vendor errors cannot be shown as successful web login', async () => {
  let last
  globalThis.fetch = async (url, init) => { last = { url, init }; return Response.json({ success: true, data: { userId: old.userId } }) }
  await webRequest('/api/auth/me', { cookie: 'synthetic-cookie' })
  assert.equal(last.url, 'https://loomy.xunfei.cn/api/workspace/auth/me')
  assert.equal(last.init.redirect, 'manual')
  assert.equal(last.init.headers.Cookie, 'loomy_web_session=synthetic-cookie')
  for (const res of [new Response('', { status: 302, headers: { location: 'https://evil.test/' } }), Response.json({ success: false, error: 'secret-server-content' }, { status: 401 })]) {
    globalThis.fetch = async () => res
    await assert.rejects(webRequest('/api/auth/login', { body: {} }), error => !error.message.includes('secret-server-content'))
  }
  await assert.rejects(webRequest('/api/auth/../../other'))
})

test('the installed plugin supports an old host after refreshing a card, then confirms check-in', async () => {
  const paths = []
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname.replace('/api/workspace/auth/', '/api/auth/')
    paths.push(path)
    if (path === '/api/auth/sms-challenges') return Response.json({ success: true, data: challenge() })
    if (path.endsWith('/status')) return Response.json({ success: true, data: { status: 'verified' } })
    if (path === '/api/auth/sms-code') return Response.json({ success: true, data: { messageId: 'synthetic-msg', expiresIn: 300 } })
    if (path === '/api/auth/login') return Response.json({ success: true, data: { userId: old.userId } }, { headers: { 'set-cookie': 'loomy_web_session=synthetic-installed-web; HttpOnly; Secure; Path=/' } })
    if (path === '/api/auth/me') return Response.json({ success: true, data: { userId: old.userId } })
    assert.equal(path, '/api/workspace/points/daily-check-in')
    assert.equal(init.headers.Cookie, 'loomy_web_session=synthetic-installed-web')
    return Response.json({ success: true, data: { dailyCheckIn: { status: 'claimed', businessDate: JSON.parse(init.body).businessDate, amount: 5000 } } })
  }
  const p = await plugin()
  const cold = await p.auth.methods.at(-1).authorize({ phone: '13800138000' })
  assert.equal(cold.type, 'failed')
  assert.match(cold.error, /刷新余额或立即签到/)
  assert.equal(paths.length, 0)
  await p.auth.checkin(async () => old)
  const flow = await p.auth.methods.at(-1).authorize({ phone: '13800138000' })
  const signed = await flow.callback('123456')
  assert.equal(signed.type, 'success')
  const result = await p.auth.checkin(async () => ({ ...signed, type: 'oauth' }))
  assert.equal(result.outcome, 'done')
  assert.equal(result.credit, undefined)
  assert.equal(paths.filter(p => p === '/api/auth/sms-code').length, 1)
})
