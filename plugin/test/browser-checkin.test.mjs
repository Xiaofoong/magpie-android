import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import pluginFactory from '../index.mjs'
import { saveAccount, loadAccount } from '../lib/vault.mjs'
import { androidCheckinDirectory, androidLogin } from '../lib/android-login.mjs'

const AUTH = { type: 'api', key: JSON.stringify({ version: 1, uid: '900', bot: '777' }) }
const getAuth = async () => AUTH
const ACTION = { id: 'browser-checkin' }

async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'doubao-browser-checkin-'))
  const previous = { vault: process.env.DOUBAO_WORK_VAULT, bridge: process.env.MAGPIE_ANDROID_DOUBAO_CHECKIN_V1, fetch: globalThis.fetch }
  const ipc = join(dir, 'ipc'); await mkdir(ipc)
  process.env.DOUBAO_WORK_VAULT = join(dir, 'vault')
  process.env.MAGPIE_ANDROID_DOUBAO_CHECKIN_V1 = ipc
  const state = { claimed: false, mismatch: false, fail: false, log: [] }
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    state.log.push(path)
    if (path.includes('/passport/account/info')) {
      if (state.fail) throw new Error('sessionid=synthetic-secret; token=synthetic-token')
      return Response.json({ code: 0, data: { user_id_str: state.mismatch && init.headers.Cookie.includes('browser-cookie') ? '901' : '900', screen_name: 'Test' } })
    }
    if (path.includes('/alice/user/launch')) return Response.json({ code: 0, data: { assistant_bot_id: '777', config: { web_id: '9', ttwid: 'tt' }, ug_campaign_info: { campaign_group_code: 'account-campaign' } } })
    if (path.includes('/campaign/v3/detail/')) return Response.json({ code: 0, data: { tasks: [{
      campaign_code: 'daily_signin', task_status: state.claimed ? 3 : 2,
      daily_checkin: { checked_in_today: state.claimed, continuous_days: 1, reward: { reward_amount: 200 } },
    }] } })
    return Response.json({ code: 0, data: {} })
  }
  try {
    await saveAccount({ uid: '900', name: 'Test', profile: 'pasted', bot: '777', cookies: [{ name: 'sessionid', value: 'old-cookie', domain: 'doubao.com', path: '/', secure: true }] })
    await run({ state, ipc, plugin: await pluginFactory({ magpie: { cardActions: true } }) })
    assert.ok(state.log.every(p => !/landing\/checkin|reward\/claim/.test(p)), 'Plugin must never submit a direct claim')
  } finally {
    globalThis.fetch = previous.fetch
    if (previous.vault === undefined) delete process.env.DOUBAO_WORK_VAULT; else process.env.DOUBAO_WORK_VAULT = previous.vault
    if (previous.bridge === undefined) delete process.env.MAGPIE_ANDROID_DOUBAO_CHECKIN_V1; else process.env.MAGPIE_ANDROID_DOUBAO_CHECKIN_V1 = previous.bridge
    await rm(dir, { recursive: true, force: true })
  }
}

async function pending(ipc) {
  for (let n = 0; n < 300; n++) {
    for (const name of await readdir(ipc)) {
      const folder = join(ipc, name)
      try { return { folder, request: JSON.parse(await readFile(join(folder, 'request.json'), 'utf8')) } } catch {}
    }
    await delay(5)
  }
  throw new Error('No browser request')
}
async function reply(folder, request, status = 'success') {
  await writeFile(join(folder, 'reply.tmp'), JSON.stringify({ version: 1, state: request.state, status, cookie: 'sessionid=browser-cookie' }))
  await rename(join(folder, 'reply.tmp'), join(folder, 'response.json'))
}

test('Only the separate check-in capability enables a user-confirmed card action', { timeout: 3000 }, async () => fixture(async ({ plugin }) => {
  assert.equal(androidCheckinDirectory({ MAGPIE_ANDROID_DOUBAO_LOGIN_V1: '/login' }), undefined)
  assert.equal(androidCheckinDirectory({ MAGPIE_ANDROID_DOUBAO_CHECKIN_V1: 'relative' }), undefined)
  const usage = await plugin.auth.usage(getAuth)
  assert.equal(usage.actions[0].id, ACTION.id)
  assert.match(usage.actions[0].confirm, /损失当天/)
  const oldHost = await pluginFactory({})
  assert.equal((await oldHost.auth.usage(getAuth)).actions, undefined)
  await assert.rejects(oldHost.auth.action(getAuth, '', ACTION), /不支持/)
  delete process.env.MAGPIE_ANDROID_DOUBAO_CHECKIN_V1
  assert.equal((await plugin.auth.usage(getAuth)).actions, undefined)
}))

test('The automatic hook only reads state and never opens a browser', { timeout: 3000 }, async () => fixture(async ({ plugin, ipc }) => {
  const result = await plugin.auth.checkin(getAuth)
  assert.equal(result.outcome, 'ineligible')
  assert.deepEqual(await readdir(ipc), [])
}))

test('Explicit browser completion requires the selected account and fresh official confirmation', { timeout: 3000 }, async () => fixture(async ({ plugin, ipc, state }) => {
  const result = plugin.auth.action(getAuth, '', ACTION)
  const { folder, request } = await pending(ipc)
  assert.equal(request.purpose, 'checkin')
  assert.equal(request.accountId, '900')
  assert.equal(request.expiresAt - request.createdAt, 90_000)
  assert.equal(JSON.stringify(request).includes('old-cookie'), false)
  state.claimed = true // Synthetic official response; no real check-in is performed.
  await reply(folder, request)
  assert.match((await result).message, /官方状态确认今日已签到/)
  assert.equal((await loadAccount('900')).cookies.find(c => c.name === 'sessionid').value, 'browser-cookie')
  assert.deepEqual(await readdir(ipc), [])
}))

test('A completed window and HTTP 200 alone do not report check-in success', { timeout: 3000 }, async () => fixture(async ({ plugin, ipc }) => {
  const result = plugin.auth.action(getAuth, '', ACTION)
  const { folder, request } = await pending(ipc)
  await reply(folder, request)
  assert.match((await result).message, /本次不记为成功/)
}))

test('Another browser account cannot overwrite the selected saved account', { timeout: 3000 }, async () => fixture(async ({ plugin, ipc, state }) => {
  const result = plugin.auth.action(getAuth, '', ACTION)
  const rejected = assert.rejects(result, /未能完成账号核对/)
  const { folder, request } = await pending(ipc)
  state.mismatch = true
  await reply(folder, request)
  await rejected
  assert.equal((await loadAccount('900')).cookies.find(c => c.name === 'sessionid').value, 'old-cookie')
  assert.deepEqual(await readdir(ipc), [])
}))

test('Duplicate clicks do not open concurrent windows; cancellation unlocks and refreshes the account', { timeout: 3000 }, async () => fixture(async ({ plugin, ipc, state }) => {
  await plugin.auth.usage(getAuth) // Seed today's unsigned state in the usage cache.
  const first = plugin.auth.action(getAuth, '', ACTION)
  const { folder, request } = await pending(ipc)
  await assert.rejects(plugin.auth.action(getAuth, '', ACTION), /已打开/)
  await reply(folder, request, 'cancelled')
  assert.match((await first).message, /已取消/)
  state.claimed = true // The user may have signed on the page before pressing Back.
  assert.ok((await plugin.auth.usage(getAuth)).windows.some(w => /今日已签/.test(w.name)))
  const second = plugin.auth.action(getAuth, '', ACTION)
  const next = await pending(ipc); await reply(next.folder, next.request, 'cancelled')
  await second
  assert.deepEqual(await readdir(ipc), [])
}))

test('Raw upstream secrets never enter browser check-in errors', { timeout: 3000 }, async () => fixture(async ({ plugin, ipc, state }) => {
  state.fail = true
  await assert.rejects(plugin.auth.action(getAuth, '', ACTION), error => {
    assert.doesNotMatch(error.message, /synthetic-secret|synthetic-token|sessionid=/)
    return true
  })
  assert.deepEqual(await readdir(ipc), [])
}))

test('Malformed purpose and missing account fail before a request is created', { timeout: 3000 }, async () => fixture(async ({ ipc }) => {
  await assert.rejects(androidLogin({ directory: ipc, purpose: 'checkin' }), /无效/)
  await assert.rejects(androidLogin({ directory: ipc, purpose: 'claim' }), /无效/)
  assert.deepEqual(await readdir(ipc), [])
}))
