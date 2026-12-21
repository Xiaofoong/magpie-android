import { webSessionMethod } from './web-session.mjs'
import { accountRegistry } from './accounts.mjs'
import { statusMessage } from './sync-status.mjs'

export const ID = 'loomy-mobile'
export const NAME = 'Loomy 手机版'
const SOURCE_ID = 'loomy'
const fallback = Symbol.for('magpie.fellBack')
const labels = new Map([
  ['短信验证码登录（SMS sign-in）', '手机号验证码登录'],
  ['手动粘贴 session 或 JSON（Paste token / JSON）', '粘贴已有会话或账号 JSON'],
  ['只更新网页会话（Web session only）', '只更新签到网页会话'],
])

// Keep symbols/non-enumerable properties: the host must know when the
// upstream could not return a live catalog rather than silently trust it.
function mobileModels(models) {
  if (!models || typeof models !== 'object') return models
  const descriptors = Object.getOwnPropertyDescriptors(models)
  for (const key of Object.keys(descriptors)) {
    const d = descriptors[key]
    if (d.value?.providerID === SOURCE_ID) d.value = { ...d.value, providerID: ID }
  }
  return Object.defineProperties({}, descriptors)
}

function sourceModels(models) {
  if (!models || typeof models !== 'object') return {}
  const descriptors = Object.getOwnPropertyDescriptors(models)
  for (const key of Object.keys(descriptors)) {
    const d = descriptors[key]
    if (d.value && typeof d.value === 'object') d.value = {
      ...d.value,
      ...(d.value.providerID === ID ? { providerID: SOURCE_ID } : {}),
    }
  }
  // An earlier fallback is not evidence that the next online lookup failed.
  delete descriptors[fallback]
  return Object.defineProperties({}, descriptors)
}

function mobileMessage(value) {
  if (value === 'not signed in') return '请先登录 Loomy 账号'
  if (typeof value !== 'string') return value
  return value.replaceAll('「只更新网页会话」', '「只更新签到网页会话」')
}

function prompt(p) {
  if (p.key === 'session') return { ...p, type: 'password' }
  if (p.key === 'webSession') return { ...p, message: p.required
    ? '签到网页会话 loomy_web_session（仅填写你自己的会话值）'
    : '签到网页会话（可选；留空也能登录和聊天，签到时再补充）' }
  return p
}

export function adapt(core, { cardActions = false, notify, statusStore } = {}) {
  const accounts = accountRegistry()
  let progress
  let statusWriteFailed = false
  const status = () => {
    let saved
    try { saved = statusStore?.read() } catch { saved = { unavailable: true } }
    const memory = progress && Date.now() - progress.at <= 86_400_000 ? progress : undefined
    const record = saved?.value && (!memory || saved.value.startedAt > memory.startedAt || (saved.value.attemptId === memory.attemptId && saved.value.at > memory.at)) ? saved.value : memory
    if (record) return { present: true, message: `最近一次同步（${new Date(record.at).toISOString()}）：${statusMessage(record)}${statusWriteFailed ? ' 状态未能保存，重启后可能无法查看。' : ''}` }
    return { present: false, message: saved?.unavailable ? '无法读取上次同步记录，未确认短信发送结果。' : '当前没有可读取的同步记录，不能据此确认短信有没有发出。' }
  }
  const report = value => {
    progress = value
    try { statusWriteFailed = !!statusStore && statusStore.write(value) === false } catch { statusWriteFailed = true }
    if (['retrying', 'sending', 'requested', 'failed', 'expired'].includes(value.phase)) return notify?.(value)
  }
  return {
    ...core,
    async config(config) {
      const shadow = { ...config, provider: { ...config.provider } }
      shadow.provider[SOURCE_ID] = { ...(config.provider?.[ID] ?? {}) }
      await core.config(shadow)
      config.provider ??= {}
      config.provider[ID] = {
        ...shadow.provider[SOURCE_ID], name: NAME,
        models: mobileModels(shadow.provider[SOURCE_ID].models),
      }
    },
    provider: {
      ...core.provider, id: ID,
      async models(provider, context) {
        const scoped = { ...provider, id: SOURCE_ID, models: sourceModels(provider.models) }
        return mobileModels(await core.provider.models(scoped, context))
      },
    },
    auth: {
      ...core.auth, provider: ID,
      methods: [...core.auth.methods.map(method => ({
        ...method, label: labels.get(method.label) ?? method.label,
        ...(method.prompts ? { prompts: method.prompts.map(prompt) } : {}),
        async authorize(...args) {
          const flow = await method.authorize(...args)
          if (flow?.type === 'failed') return { ...flow, error: mobileMessage(flow.error) }
          return {
            ...flow,
            instructions: mobileMessage(flow.instructions),
            // Leave method=code and url="" intact: SMS has no browser handoff.
            async callback(...callbackArgs) {
              const result = await flow.callback(...callbackArgs)
              return result?.type === 'failed' ? { ...result, error: mobileMessage(result.error) } : result
            },
          }
        },
      })), webSessionMethod({ resolveAccount: accounts.resolve, hasAccounts: accounts.hasKnown, onStatus: report })],
      async loader(getAuth, ...rest) {
        return core.auth.loader(() => accounts.observe(getAuth), ...rest)
      },
      async usage(getAuth, ...rest) {
        const value = await core.auth.usage(() => accounts.observe(getAuth), ...rest)
        const result = value?.error ? { ...value, error: mobileMessage(value.error) } : value
        return cardActions && result ? { ...result, actions: [...(result.actions ?? []), { id: 'loomy-sms-status', label: '查看同步短信状态' }] } : result
      },
      async action(getAuth, provider, options = {}) {
        if (options.id === 'loomy-sms-status' && cardActions) {
          const auth = await accounts.observe(getAuth)
          if (auth?.type !== 'oauth' || !auth.access) throw Error('请先登录 Loomy 账号。')
          return { message: status().message }
        }
        if (typeof core.auth.action === 'function') return core.auth.action(getAuth, provider, options)
        throw Error('当前操作不可用。')
      },
      async checkin(getAuth, ...rest) {
        const auth = await accounts.observe(getAuth)
        if (auth?.type === 'oauth' && auth.access && !String(auth.webSession ?? '').trim()) {
          const last = status()
          return {
          outcome: 'failed',
          message: `${last.present ? last.message + ' ' : ''}未签到：请在此账号右上角 ⋯ → 重新登录，选择「同步签到登录（免复制 Cookie）」，完成官网安全验证并输入短信验证码，保存后再按签到。也可选择「只更新签到网页会话」手动填入自己的 loomy_web_session。`,
          }
        }
        const value = await core.auth.checkin(() => accounts.observe(getAuth), ...rest)
        return value?.message ? { ...value, message: mobileMessage(value.message) } : value
      },
    },
  }
}

