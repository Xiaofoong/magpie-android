export const ID = 'zcode-mobile'
export const NAME = 'ZCode 手机版'
const titles = new Map([
  ['ZCode: Z.ai GLM Coding Plan', 'Z.ai 国际账号登录'],
  ['ZCode: Z.ai China (国内) GLM Coding Plan', 'Z.ai 国内账号登录'],
  ['ZCode: BigModel (智谱) GLM Coding Plan', '智谱 BigModel 账号登录'],
  ["ZCode: a team's GLM Coding Plan", '团队套餐账号登录'],
  ['GLM Coding Plan API key', '使用 GLM Coding Plan API Key'],
])
export function message(value) {
  if (typeof value !== 'string') return value
  return value
    .replaceAll('no ZCode gift plan to claim', '当前账号没有可领取的 ZCode 赠送套餐')
    .replaceAll("ZCode's gift plans are claimed with a ZCode sign-in; this account has none", '领取赠送套餐需要使用浏览器登录 ZCode；仅填写 API Key 无法领取')
    .replaceAll('the sign-in expired; start again', '登录授权已超时，请重新登录')
    .replaceAll('not signed in', '请先登录账号')
}
function modelsOf(models) {
  if (!models || typeof models !== 'object') return models
  return Object.fromEntries(Object.entries(models).map(([id, model]) => [id,
    model?.providerID === 'zcode' ? { ...model, providerID: ID } : model]))
}
export function adapt(core) {
  const hooks = { ...core }
  hooks.config = async cfg => {
    const shadow = { ...cfg, provider: { ...cfg.provider } }
    shadow.provider.zcode = cfg.provider?.[ID] ?? {}
    await core.config(shadow)
    cfg.provider ??= {}
    cfg.provider[ID] = { ...shadow.provider.zcode, name: NAME, models: modelsOf(shadow.provider.zcode.models) }
  }
  hooks.provider = { ...core.provider, id: ID, async models(provider, context) {
    return modelsOf(await core.provider.models(provider, context))
  } }
  hooks.auth = { ...core.auth, provider: ID,
    methods: core.auth.methods.filter(m => m.label !== "ZCode app's sign-in").map(method => {
      const next = { ...method, label: titles.get(method.label) ?? method.label }
      if (method.prompts) next.prompts = method.prompts.map(prompt => ({ ...prompt,
        message: prompt.message === "Where is the team's plan?" ? '团队套餐在哪个站点？'
          : prompt.message === 'Where is the key from?' ? 'API Key 来自哪个站点？' : prompt.message,
      }))
      if (method.authorize && method.type === 'oauth') next.authorize = async (...args) => {
        const flow = await method.authorize(...args)
        if (flow?.type === 'failed') return { ...flow, error: message(flow.error) }
        let url
        try { url = new URL(flow.url) } catch { throw new Error('ZCode 未返回有效的授权页面，请重试。') }
        if (url.protocol !== 'https:' || url.username || url.password || !['z.ai','bigmodel.cn'].some(h => url.hostname === h || url.hostname.endsWith('.'+h))) {
          throw new Error('ZCode 返回了不受支持的授权地址，已停止登录。')
        }
        return { ...flow, instructions: '请在官方授权页面登录；完成后返回 Magpie，插件会自动确认。请勿把验证码、API Key 或登录信息发给他人。',
          async callback(...cbArgs) {
            const result = await flow.callback(...cbArgs)
            return result?.type === 'failed' ? { ...result, error: message(result.error) } : result
          } }
      }
      return next
    }),
    async usage(getAuth, provider) {
      const result = await core.auth.usage(getAuth, provider ?? { id: ID })
      return result ? { ...result, ...(result.error ? { error: message(result.error) } : {}) } : result
    },
    async checkin(getAuth) {
      const result = await core.auth.checkin(getAuth)
      return result ? { ...result, ...(result.message ? { message: message(result.message) } : {}) } : result
    },
    async loader(getAuth, provider) { return core.auth.loader(getAuth, provider ?? { id: ID }) },
  }
  if (core['chat.headers']) hooks['chat.headers'] = (input, output) => core['chat.headers']({ ...input,
    ...(input.model?.providerID === ID ? { model: { ...input.model, providerID: 'zcode' } } : {}),
    ...(input.provider?.info?.id === ID ? { provider: { ...input.provider, info: { ...input.provider.info, id: 'zcode' } } } : {}),
  }, output)
  return hooks
}
