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
  return { seen, request, method: webSessionMethod({ request, sleep: async () => {}, ...options.methodOptions }) }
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

test('a delayed SMS response can finish after the old request timeout', async () => {
  const timeout = AbortSignal.timeout
  const timers = []
  // Scale real request budgets down for a behavior test: the old 20 s
  // budget ends at 80 ms, while the official 70 s budget ends at 280 ms.
  AbortSignal.timeout = ms => {
    const c = new AbortController()
    const timer = setTimeout(() => c.abort(), ms / 250); timer.unref?.(); timers.push(timer)
    return c.signal
  }
  globalThis.fetch = async (_url, init) => new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(replyTimer); reject(Error('aborted')) }
    const replyTimer = setTimeout(() => {
      init.signal.removeEventListener('abort', abort)
      resolve(Response.json({ success: true, data: { messageId: 'slow-synthetic-message', expiresIn: 300 } }))
    }, 140)
    init.signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const result = await webRequest('/api/auth/sms-code', { body: { phone: 'synthetic' } })
    assert.equal(result.data.messageId, 'slow-synthetic-message')
  } finally { AbortSignal.timeout = timeout; for (const t of timers) clearTimeout(t) }
})

test('verification completion gives SMS a separate budget instead of expiring it early', async () => {
  const f = fixture({ status: { status: 'verified' } })
  const method = webSessionMethod({ lifetime: 40, request: async (path, init) => {
    if (path.endsWith('/status')) await new Promise(r => setTimeout(r, 10))
    if (path === '/api/auth/sms-code') await new Promise(r => setTimeout(r, 80))
    init.signal?.throwIfAborted()
    return f.request(path, init)
  } })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  assert.equal((await flow.callback('123456')).type, 'success')
})

test('progress distinguishes verification, SMS acceptance and failure without exposing secrets', async () => {
  for (const sendError of [false, true]) {
    const progress = []
    const { method } = fixture({ sendError, methodOptions: { onStatus: value => progress.push(value) } })
    const flow = await method.authorize({ phone: '13800138000' }, { account: old })
    await flow.callback('123456')
    assert.ok(progress.some(p => p.phase === 'verification'))
    assert.ok(progress.some(p => p.phase === 'sending'))
    assert.equal(progress.some(p => p.phase === 'requested'), !sendError)
    assert.equal(progress.some(p => p.phase === 'failed'), sendError)
    assert.ok(!JSON.stringify(progress).includes('13800138000'))
    for (const token of [claim, page, old.access, 'synthetic-web', '123456']) assert.ok(!JSON.stringify(progress).includes(token))
  }
})

test('a failed send remains visible from a read-only card action and check-in', async () => {
  const toasts = []
  let smsRequests = 0
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname
    if (path.endsWith('/points/records')) return Response.json({ code: '000000', data: { dailyBalance: 1, balance: 2 } })
    if (path.endsWith('/sms-challenges')) return Response.json({ success: true, data: challenge() })
    if (path.endsWith('/status')) return Response.json({ success: true, data: { status: 'verified' } })
    if (path.endsWith('/cancel')) return Response.json({ success: true, data: {} })
    if (path.endsWith('/sms-code')) { smsRequests++; return Response.json({ success: false, code: 'SMS_RATE_LIMITED' }, { status: 429 }) }
    throw Error('unexpected request')
  }
  const p = await plugin({ magpie: { cardActions: true }, client: { tui: { showToast: async value => { toasts.push(value) } } } })
  const usage = await p.auth.usage(async () => old)
  assert.ok(usage.actions.some(a => a.id === 'loomy-sms-status'))
  const flow = await p.auth.methods.at(-1).authorize({ phone: '13800138000' }, { account: old })
  assert.equal((await flow.callback('123456')).type, 'failed')
  const status = await p.auth.action(async () => old, {}, { id: 'loomy-sms-status' })
  assert.match(status.message, /过于频繁/)
  const checkin = await p.auth.checkin(async () => old)
  assert.match(checkin.message, /过于频繁/)
  assert.equal(smsRequests, 1)
  assert.ok(toasts.some(t => t.body.variant === 'error'))
})

test('transient verification reads recover before exactly one SMS is requested', async () => {
  const f = fixture({ status: { status: 'verified' } })
  const progress = []
  let reads = 0
  const method = webSessionMethod({ sleep: async () => {}, onStatus: value => progress.push(value), request: async (path, init) => {
    if (path.endsWith('/status') && ++reads <= 2) throw Object.assign(Error('temporary network failure'), { retryable: true, code: 'NETWORK_ERROR' })
    return f.request(path, init)
  } })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  assert.equal((await flow.callback('123456')).type, 'success')
  assert.equal(reads, 3)
  assert.equal(f.seen.filter(s => s.path === '/api/auth/sms-code').length, 1)
  assert.equal(f.seen.filter(s => s.path === '/api/auth/sms-challenges').length, 1)
  assert.equal(progress.filter(p => p.phase === 'retrying').length, 2)
})

test('repeated read failures stop after three retries and preserve the failing stage', async () => {
  const f = fixture()
  const progress = []
  let reads = 0
  const method = webSessionMethod({ sleep: async () => {}, onStatus: value => progress.push(value), request: async (path, init) => {
    if (path.endsWith('/status')) { reads++; throw Object.assign(Error('temporary upstream failure'), { retryable: true, httpStatus: 503 }) }
    return f.request(path, init)
  } })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old })
  assert.equal((await flow.callback('123456')).type, 'failed')
  assert.equal(reads, 4)
  assert.equal(f.seen.filter(s => s.path === '/api/auth/sms-code').length, 0)
  assert.equal(progress.at(-1).phase, 'failed')
  assert.equal(progress.at(-1).stage, 'status')
  assert.equal(progress.at(-1).httpStatus, 503)
})

test('a refusal is never retried and an uncertain SMS send is never repeated', async () => {
  for (const failedStage of ['status', 'sms']) {
    const f = fixture({ status: { status: 'verified' } })
    let failures = 0
    const method = webSessionMethod({ sleep: async () => {}, request: async (path, init) => {
      if (failedStage === 'status' && path.endsWith('/status')) { failures++; throw Object.assign(Error('refused'), { retryable: false, httpStatus: 429 }) }
      if (failedStage === 'sms' && path === '/api/auth/sms-code') { failures++; throw Object.assign(Error('uncertain send'), { retryable: true, code: 'NETWORK_ERROR' }) }
      return f.request(path, init)
    } })
    const flow = await method.authorize({ phone: '13800138000' }, { account: old })
    assert.equal((await flow.callback('123456')).type, 'failed')
    assert.equal(failures, 1)
  }
})

test('cancelling during read recovery never resumes polling or sends SMS', async () => {
  const f = fixture()
  const controller = new AbortController()
  let reads = 0
  const method = webSessionMethod({ request: async (path, init) => {
    if (path.endsWith('/status')) { reads++; throw Object.assign(Error('temporary network failure'), { retryable: true }) }
    return f.request(path, init)
  }, sleep: async (_ms, _value, { signal }) => { controller.abort(); signal.throwIfAborted() } })
  const flow = await method.authorize({ phone: '13800138000' }, { account: old, signal: controller.signal })
  assert.equal((await flow.callback('123456')).type, 'failed')
  assert.equal(reads, 1)
  assert.ok(!f.seen.some(s => s.path === '/api/auth/sms-code'))
})

test('request errors carry bounded diagnostic fields and classify transient failures', async () => {
  for (const [status, code, retryable] of [[503, 'SMS_VERIFICATION_UNAVAILABLE', true], [429, 'SMS_RATE_LIMITED', false], [403, 'CAPTCHA_REJECTED', false]]) {
    globalThis.fetch = async () => Response.json({ success: false, code, error: 'sensitive-server-message' }, { status, headers: { 'X-Trace-Id': 'd'.repeat(32) } })
    await assert.rejects(webRequest('/api/auth/sms-challenges/' + id + '/status', { body: { claimToken: claim } }), error => {
      assert.equal(error.retryable, retryable)
      assert.equal(error.httpStatus, status)
      assert.equal(error.traceId, 'd'.repeat(32))
      assert.ok(!error.message.includes('sensitive-server-message'))
      return true
    })
  }
})

test('leaving the login window retains whether the SMS was accepted or remains uncertain', async () => {
  for (const accepted of [true, false]) {
    const f = fixture({ status: { status: 'verified' } })
    const controller = new AbortController()
    const progress = []
    let ready
    const waiting = new Promise(resolve => { ready = resolve })
    const method = webSessionMethod({
      onStatus: value => { progress.push(value); if (accepted && value.phase === 'requested') ready() },
      request: async (path, init) => {
        if (!accepted && path === '/api/auth/sms-code') {
          ready()
          await new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })
          })
        }
        return f.request(path, init)
      },
    })
    const flow = await method.authorize({ phone: '13800138000' }, { account: old, signal: controller.signal })
    await waiting
    controller.abort()
    assert.equal((await flow.callback('123456')).type, 'failed')
    assert.equal(progress.at(-1).phase, 'cancelled')
    assert.equal(progress.at(-1).smsState, accepted ? 'accepted' : 'uncertain')
  }
})

