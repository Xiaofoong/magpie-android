import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import plugin from '../index.mjs'
import { adapt, ID } from '../lib/mobile.mjs'

const nativeFetch = globalThis.fetch
const account = { type: 'oauth', access: 'synthetic-gateway-session', accountId: 'test-account', userId: 'test-user' }
const fallback = Symbol.for('magpie.fellBack')
const reply = data => Response.json({ code: '000000', data })
beforeEach(() => { globalThis.fetch = () => { throw Error('unexpected external request in offline test') } })
afterEach(() => { globalThis.fetch = nativeFetch })

test('plugin loads with an isolated provider and preserves original configuration', async () => {
  const p = await plugin()
  const previous = { name: 'original provider', models: { custom: { name: 'custom' } } }
  const cfg = { provider: { loomy: previous } }
  await p.config(cfg)
  assert.equal(cfg.provider.loomy, previous)
  assert.equal(p.auth.provider, ID)
  assert.equal(p.provider.id, ID)
  assert.equal(cfg.provider[ID].name, 'Loomy 手机版')
  assert.ok(Object.keys(cfg.provider[ID].models).length > 0)
  assert.equal(p.auth.methods.length, 3)
  assert.equal(p.auth.methods[1].prompts.find(p => p.key === 'session').type, 'password')
})

test('invalid phone or verification code sends no request', async () => {
  const p = await plugin()
  const invalid = await p.auth.methods[0].authorize({ phone: 'invalid' })
  assert.equal(invalid.type, 'failed')
  let requests = 0
  globalThis.fetch = async () => { requests++; return reply({ msgid: 'synthetic-message-id' }) }
  const flow = await p.auth.methods[0].authorize({ phone: '13800138000' })
  const badCode = await flow.callback('invalid')
  assert.equal(badCode.type, 'failed')
  assert.equal(requests, 1)
})

test('SMS stays in the code input and preserves actual account fields', async () => {
  const seen = []
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    seen.push(path)
    if (path.endsWith('/sendMsgCode')) return reply({ msgid: 'synthetic-message-id' })
    assert.ok(path.endsWith('/checkCode'))
    const body = JSON.parse(init.body)
    assert.equal(body.param.mcode, '123456')
    return reply({ session: 'synthetic-result-session', userid: 'synthetic-uid' })
  }
  const p = await plugin()
  const flow = await p.auth.methods[0].authorize({ phone: '13800138000' })
  assert.equal(flow.url, '')
  assert.equal(flow.method, 'code')
  assert.match(flow.instructions, /138\*{4}8000/)
  const result = await flow.callback('123456')
  assert.equal(result.type, 'success')
  assert.equal(result.access, 'synthetic-result-session')
  assert.equal(result.uid, 'synthetic-uid')
  assert.ok(result.expires > Date.now())
  assert.equal(seen.length, 2)
})

test('updating the web session retains the same account and rejects a new account', async () => {
  const p = await plugin()
  const method = p.auth.methods[2]
  const missing = await method.authorize({ webSession: 'synthetic-web-session' })
  assert.equal(missing.type, 'failed')
  const flow = await method.authorize({ webSession: 'synthetic-web-session' }, { account })
  const result = await flow.callback()
  assert.deepEqual(result, { ...account, type: 'success', webSession: 'synthetic-web-session' })
})

test('online models and rates update without touching the calling provider', async () => {
  let rate = '3.0'
  globalThis.fetch = async url => {
    assert.equal(new URL(url).pathname, '/api/v1/models')
    return reply([{ id: 'test-model', name: `Test Model (x${rate})`, context_length: 100000, capabilities: { function_calling: true } }])
  }
  const p = await plugin()
  const cfg = {}; await p.config(cfg)
  const input = { id: ID, models: { ...cfg.provider[ID].models } }
  const before = Object.keys(input.models)
  const models = await p.provider.models(input, { auth: account })
  assert.equal(models['test-model'].rate, 'x3.0')
  assert.equal(models['test-model'].name, 'Test Model')
  assert.deepEqual(Object.keys(input.models), before)
  assert.ok(!models[fallback])
  rate = '5.0'
  const updated = await p.provider.models({ id: ID, models }, { auth: account })
  assert.equal(updated['test-model'].rate, 'x5.0')
})

test('fallback symbol reaches the host and clears on a subsequent live lookup', async () => {
  const p = await plugin()
  const cfg = {}; await p.config(cfg)
  const retained = await p.provider.models({ models: cfg.provider[ID].models }, { auth: account })
  assert.equal(retained[fallback], true)
  globalThis.fetch = async () => reply([{ id: 'test-live-model', name: 'Live' }])
  const recovered = await p.provider.models({ models: retained }, { auth: account })
  assert.ok(!recovered[fallback])
  assert.ok(recovered['test-live-model'])
})

test('model provider ids are mapped but symbols are not discarded by the mobile adapter', async () => {
  const core = {
    provider: { id: 'loomy', models: async p => Object.defineProperty(p.models, fallback, { value: true, configurable: true }) },
    auth: { methods: [] },
  }
  const p = adapt(core)
  const source = { one: { providerID: ID, rate: 'x2.0' } }
  const value = await p.provider.models({ models: source }, {})
  assert.equal(value.one.providerID, ID)
  assert.equal(value.one.rate, 'x2.0')
  assert.equal(value[fallback], true)
  assert.equal(source.one.providerID, ID)
})

test('daily and permanent wallets remain usable together; missing balances are unknown', async () => {
  globalThis.fetch = async () => reply({ dailyLimitPoints: 500, dailyRemainingPoints: 200, dailyBalance: 200, balance: 100 })
  const p = await plugin()
  const result = await p.auth.usage(async () => account)
  assert.equal(result.windows.length, 3)
  const total = result.windows.find(w => w.name === '积分合计')
  assert.equal(total.limit - total.amount, 300)
  assert.equal(result.signIn, undefined)
  globalThis.fetch = async () => reply({ records: [] })
  const missing = await p.auth.usage(async () => account)
  assert.match(missing.error, /没有返回余额/)
  assert.equal(missing.windows, undefined)
  globalThis.fetch = async () => Response.json({ code: '020002', desc: 'expired' })
  const expired = await p.auth.usage(async () => account)
  assert.equal(expired.signIn, 'expired')
})

test('missing web session never submits a check-in or claims credits', async () => {
  const p = await plugin()
  const result = await p.auth.checkin(async () => account)
  assert.equal(result.outcome, 'failed')
  assert.match(result.message, /只更新签到网页会话/)
  assert.equal(result.credit, undefined)
})

test('only the current Beijing business day confirms an idempotent check-in', async () => {
  let calls = 0
  globalThis.fetch = async (url, init) => {
    calls++
    assert.equal(new URL(url).hostname, 'loomy.xunfei.cn')
    assert.equal(new URL(url).pathname, '/api/workspace/points/daily-check-in')
    assert.equal(init.redirect, 'manual')
    assert.equal(init.headers.Cookie, 'loomy_web_session=synthetic-web-session')
    const { businessDate } = JSON.parse(init.body)
    assert.equal(businessDate, new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10))
    return Response.json({ success: true, data: { dailyCheckIn: { status: 'claimed', businessDate, amount: 5000 } } })
  }
  const p = await plugin()
  for (let i = 0; i < 2; i++) {
    const result = await p.auth.checkin(async () => ({ ...account, webSession: 'synthetic-web-session' }))
    assert.equal(result.outcome, 'done')
    assert.equal(result.credit, undefined)
    assert.match(result.message, /5000/)
  }
  assert.equal(calls, 2)
  globalThis.fetch = async () => Response.json({ success: true, data: { dailyCheckIn: { status: 'claimed', businessDate: '2000-01-01' } } })
  const wrongDay = await p.auth.checkin(async () => ({ ...account, webSession: 'synthetic-web-session' }))
  assert.equal(wrongDay.outcome, 'failed')
})

test('a stale web session does not expire the independent chat login', async () => {
  globalThis.fetch = async () => new Response('unauthorized', { status: 401 })
  const p = await plugin()
  const result = await p.auth.checkin(async () => ({ ...account, webSession: 'synthetic-web-session' }))
  assert.equal(result.outcome, 'failed')
  assert.equal(result.signIn, undefined)
  assert.match(result.message, /网页会话/)
})

test('streaming chat is forwarded with Chinese text intact', async () => {
  const event = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n'
  globalThis.fetch = async (url, init) => {
    assert.ok(new URL(url).pathname.endsWith('/chat/completions'))
    assert.match(init.headers['Content-Type'], /charset=utf-8/)
    assert.equal(JSON.parse(init.body).messages[0].content, '你好')
    return new Response(event, { headers: { 'content-type': 'text/event-stream' } })
  }
  const p = await plugin()
  const transport = await p.auth.loader(async () => account)
  const result = await transport.fetch('https://unused.test/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '你好' }], stream: true }) })
  assert.equal(result.status, 200)
  assert.equal(await result.text(), event)
})
