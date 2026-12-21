import { setTimeout as delay } from 'node:timers/promises'
import { newAttempt } from './sync-status.mjs'

const ORIGIN = 'https://loomy.xunfei.cn'
const AUTH_PATH = '/api/workspace/auth/'
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const PHONE = /^1[3-9]\d{9}$/
export const WEB_LOGIN_LABEL = '同步签到登录（免复制 Cookie）'

function failure(error) {
  return { type: 'failed', error: error?.message || 'Loomy 网页登录失败，请重新发起。' }
}
function safeError(status, code, traceId) {
  const diagnostic = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? `，${code}` : ''
  const message = status === 429 || code === 'SMS_RATE_LIMITED' ? '操作过于频繁，请稍后重新同步签到登录。'
    : status === 401 ? 'Loomy 网页登录已失效，请重新同步签到登录。'
      : code === 'CAPTCHA_REJECTED' ? '官网安全验证未通过，请重新同步签到登录。'
        : code === 'SMS_VERIFICATION_EXPIRED' ? '官网安全验证已过期，请重新同步签到登录。'
          : code === 'CAPTCHA_RESTART_REQUIRED' ? '官网验证设置已变化，请重新同步签到登录。'
            : `Loomy 官网请求未完成${status ? `（HTTP ${status}${diagnostic}）` : diagnostic}，请稍后重新同步；不要连续获取验证码。`
  return Object.assign(Error(message), { code, httpStatus: status, traceId: /^[a-f0-9]{32}$/.test(traceId ?? '') ? traceId : undefined,
    retryable: (status === 408 || status >= 500) && !['SMS_RATE_LIMITED', 'CAPTCHA_REJECTED', 'CAPTCHA_RESTART_REQUIRED', 'SMS_VERIFICATION_EXPIRED'].includes(code) })
}

export async function webRequest(path, { body, cookie, signal } = {}) {
  // Only fixed API paths assembled below may be called. No redirect can
  // carry a login cookie or challenge's private claim token off this site.
  if (!/^\/api\/auth\/(?:sms-challenges(?:\/[A-Za-z0-9_-]{43}\/(?:status|cancel))?|sms-code|login|me)$/.test(path)) throw Error('官网请求地址无效。')
  const timeout = path === '/api/auth/sms-code' ? 70_000 : path.endsWith('/status') ? 10_000 : 20_000
  let res
  try {
    res = await fetch(ORIGIN + path.replace('/api/auth/', AUTH_PATH), {
      method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
      headers: { Accept: 'application/json', Origin: ORIGIN,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(cookie ? { Cookie: `loomy_web_session=${cookie}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    })
  } catch (error) {
    const code = signal?.aborted ? 'REQUEST_ABORTED' : error?.name === 'TimeoutError' ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR'
    throw Object.assign(Error(signal?.aborted ? '已取消或超时，请重新同步签到登录。' : '官网连接中断，结果未确认；请稍后重试，不要连续获取验证码。'), { code, retryable: !signal?.aborted })
  }
  const traceId = res.headers.get('X-Trace-Id')
  let json
  try { json = await res.json() } catch { throw safeError(res.status, undefined, traceId) }
  if (!res.ok || json?.success !== true || !json.data || typeof json.data !== 'object') throw safeError(res.status, json?.code, traceId)
  return { data: json.data, headers: res.headers }
}

export function verificationPage(challenge) {
  const { challengeId, claimToken, verificationUrl, expiresAt } = challenge ?? {}
  if (!TOKEN.test(challengeId ?? '') || !TOKEN.test(claimToken ?? '') || claimToken === challengeId || !Number.isSafeInteger(expiresAt)) throw Error('官网验证会话无效，请重试。')
  if (typeof verificationUrl !== 'string' || verificationUrl.length > 4096 || !verificationUrl.startsWith('/') || verificationUrl.startsWith('//') || /[\\\s]/.test(verificationUrl)) throw Error('官网验证页面地址无效，已停止登录。')
  const url = new URL(verificationUrl, ORIGIN)
  const args = new URLSearchParams(url.hash.slice(1))
  const pageToken = args.get('pageToken')
  if (url.origin !== ORIGIN || url.pathname !== AUTH_PATH + 'sms-verification' || url.search || args.size !== 2 || args.get('challengeId') !== challengeId || !TOKEN.test(pageToken ?? '') || pageToken === claimToken) throw Error('官网验证页面地址无效，已停止登录。')
  return url.href
}

export function webCookie(headers) {
  const rows = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie() : [headers?.get?.('set-cookie') ?? '']
  for (const row of rows) {
    if (typeof row !== 'string' || /[\r\n]/.test(row)) continue
    const value = /(?:^|,\s*)loomy_web_session=([^;\s,]*)/.exec(row)?.[1]
    if (value && value.length <= 12000 && /^[\x21-\x7E]+$/.test(value) && !/[;,"\\]/.test(value)) return value
  }
  throw Error('官网没有返回有效的签到网页会话，本次未更新账号。')
}

export function webSessionMethod({ request = webRequest, sleep = delay, interval = 1000, lifetime = 180_000, resolveAccount, hasAccounts, onStatus } = {}) {
  return {
    type: 'oauth', label: WEB_LOGIN_LABEL,
    prompts: [{ type: 'text', key: 'phone', message: '与当前 Loomy 账号相同的中国大陆手机号（浏览器完成安全验证后发送短信）',
      validate: value => PHONE.test(String(value ?? '').trim()) ? undefined : '请填写 11 位中国大陆手机号' }],
    async authorize(inputs, ctx = {}) {
      const was = ctx.account
      const direct = was?.type === 'oauth' && !!was.access
      const uid = direct ? String(was.userId || was.uid || '').trim() : ''
      if (direct && !uid) return failure(Error('当前账号缺少用户编号，请先用手机号验证码重新登录，再同步签到登录。'))
      if (!direct && !(await hasAccounts?.())) return failure(Error('请先返回已登录的 Loomy 账号卡片，点一次刷新余额或立即签到，再选择同步签到登录。账号没有用户编号时，请先用手机号验证码重新登录。'))
      const phone = String(inputs?.phone ?? '').trim()
      if (!PHONE.test(phone)) return failure(Error('请填写 11 位中国大陆手机号'))
      const controller = new AbortController()
      const attempt = newAttempt()
      let stage = 'challenge'
      let smsState = 'not-requested'
      const report = (phase, message, error) => {
        try { Promise.resolve(onStatus?.({ ...attempt, phase, stage, smsState, message, at: Date.now(),
          ...(error ? { code: error.code, httpStatus: error.httpStatus, traceId: error.traceId } : {}),
        })).catch(() => {}) } catch { /* UI notification cannot fail authentication. */ }
      }
      const stop = () => { report('cancelled', '同步已取消，请稍后重新发起。'); controller.abort() }
      ctx.signal?.addEventListener('abort', stop, { once: true })
      let timer
      const arm = (ms, message) => {
        clearTimeout(timer)
        timer = setTimeout(() => { report('expired', message); controller.abort() }, ms); timer.unref?.()
      }
      arm(lifetime, '官网安全验证等待超时，本次没有确认同步成功。')
      let challenge, sent = false, used = false
      const cancel = async () => {
        if (!challenge || sent) return
        try { await request(`/api/auth/sms-challenges/${challenge.challengeId}/cancel`, { body: { claimToken: challenge.claimToken } }) } catch { /* best effort, no secret logging */ }
      }
      const close = () => { clearTimeout(timer); ctx.signal?.removeEventListener('abort', stop); controller.abort() }
      try {
        ctx.signal?.throwIfAborted()
        report('verification', '正在等待官网确认安全验证；验证通过后才会请求短信。')
        challenge = (await request('/api/auth/sms-challenges', { body: { phone, purpose: 'sms_login' }, signal: controller.signal })).data
        const url = verificationPage(challenge)
        if (challenge.expiresAt <= Date.now()) throw Error('官网安全验证已过期，请重新同步签到登录。')

        // Human verification is performed on the official page. We only
        // poll its server decision; no captcha response or device proof
        // is fabricated. Send exactly one SMS after status=verified.
        const issued = (async () => {
          try {
            stage = 'status'
            report('verification', '正在等待官网确认安全验证；尚未请求发送短信。')
            let retries = 0
            for (;;) {
              controller.signal.throwIfAborted()
              if (Date.now() >= challenge.expiresAt) throw Error('官网安全验证已过期，请重新同步签到登录。')
              let result
              try {
                result = (await request(`/api/auth/sms-challenges/${challenge.challengeId}/status`, {
                  body: { claimToken: challenge.claimToken }, signal: controller.signal,
                })).data
              } catch (error) {
                controller.signal.throwIfAborted()
                // Match the official client's bounded recovery for a read of
                // verification state. Challenge creation and SMS sends are not
                // retried: an uncertain send may already have delivered a code.
                if (!error?.retryable || ++retries > 3) throw error
                report('retrying', '查询安全验证结果时连接暂时失败，正在重新查询；没有重复请求短信。', error)
                await sleep(interval, undefined, { signal: controller.signal })
                continue
              }
              retries = 0
              if (result.status === 'verified') break
              if (!['pending', 'verifying'].includes(result.status)) throw safeError(0, result.code === 'SMS_RATE_LIMITED' ? result.code : result.status === 'expired' ? 'SMS_VERIFICATION_EXPIRED' : 'CAPTCHA_REJECTED')
              await sleep(interval, undefined, { signal: controller.signal })
            }
            controller.signal.throwIfAborted()
            // Like the official client, end the verification timer before
            // giving the SMS send its own 70-second request budget.
            stage = 'sms'
            arm(71_000, '短信请求超时，未确认发送结果。请稍后重试，不要连续获取验证码。')
            smsState = 'uncertain'
            report('sending', '官网已确认验证通过，正在请求发送短信，最多等待 70 秒。')
            // No retry on a send whose delivery is uncertain.
            const data = (await request('/api/auth/sms-code', { body: { phone, challengeId: challenge.challengeId, claimToken: challenge.claimToken }, signal: controller.signal })).data
            sent = true
            if (typeof data.messageId !== 'string' || !/^[\x21-\x7E]{1,1024}$/.test(data.messageId) || !Number.isSafeInteger(data.expiresIn) || data.expiresIn <= 0) throw Error('官网短信发送结果未确认，请稍后重新同步，不要连续发码。')
            smsState = 'accepted'
            stage = 'code'
            arm(Math.min(data.expiresIn, 300) * 1000, '短信验证码等待超时，请稍后重新同步。')
            report('requested', '官网已受理短信请求，但尚未确认送达手机。收到后请回到 Magpie 填写验证码。')
            return { ok: true, data }
          } catch (error) {
            if (stage === 'sms' && (error?.code === 'SMS_RATE_LIMITED' || [400, 401, 403, 409, 422, 429].includes(error?.httpStatus))) smsState = 'rejected'
            if (!controller.signal.aborted) report('failed', error?.message || '短信请求失败，未确认发送结果。', error)
            close(); await cancel()
            return { ok: false, error: controller.signal.aborted && !error?.message ? Error('同步签到登录已取消或超时。') : error }
          }
        })()
        return {
          url, method: 'code',
          instructions: `请先在打开的 Loomy 官方页面完成安全验证。随后插件才请求短信到 ${phone.slice(0, 3)}****${phone.slice(-4)}，发码请求最多等待 70 秒；收到后返回 Magpie 填写 6 位验证码。若一直收不到，请返回账号卡片点「查看同步短信状态」，或按一次签到查看结果，不要连续发码。`,
          async callback(code, callbackCtx = {}) {
            if (used) return failure(Error('此登录步骤已结束，请重新发起。'))
            used = true
            const codeText = String(code ?? '').trim()
            if (!/^\d{6}$/.test(codeText)) { close(); await issued; return failure(Error('请输入 6 位短信验证码，再重新发起同步。')) }
            const onAbort = () => controller.abort()
            callbackCtx.signal?.addEventListener('abort', onAbort, { once: true })
            try {
              callbackCtx.signal?.throwIfAborted()
              const status = await issued
              if (!status.ok) return failure(status.error)
              controller.signal.throwIfAborted()
              stage = 'login'
              const login = await request('/api/auth/login', { body: { phone, code: codeText, messageId: status.data.messageId, channel: '', visitedId: '', deviceId: '' }, signal: controller.signal })
              const cookie = webCookie(login.headers)
              stage = 'identity'
              const me = (await request('/api/auth/me', { cookie, signal: controller.signal })).data
              const actual = String(me.userId ?? '').trim()
              if (!actual || (direct && actual !== uid)) throw Error('官网返回的账号与当前 Loomy 账号不一致，未更新签到会话。请使用同一个账号。')
              const target = direct ? was : await resolveAccount?.(actual)
              if (target?.type !== 'oauth' || !target.access || String(target.userId || target.uid || '').trim() !== actual) throw Error('未找到仍在登录的同一 Loomy 账号，未更新会话。请先刷新该账号余额后重试。')
              controller.signal.throwIfAborted()
              report('complete', '签到网页登录已同步，请返回账号卡片按立即签到。')
              return { ...target, type: 'success', refresh: target.refresh ?? '', webSession: cookie }
            } catch (error) {
              if (!controller.signal.aborted) report('failed', error?.message || '签到网页登录失败。', error)
              return failure(controller.signal.aborted ? Error('同步签到登录已取消或超时，请重新发起。') : error)
            } finally {
              callbackCtx.signal?.removeEventListener('abort', onAbort)
              close()
            }
          },
        }
      } catch (error) {
        if (!controller.signal.aborted) report('failed', error?.message || '官网验证请求未完成。', error)
        close(); await cancel()
        return failure(ctx.signal?.aborted ? Error('已取消同步签到登录。') : error)
      }
    },
  }
}

