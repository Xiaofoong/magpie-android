import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const lifetime = 24 * 60 * 60 * 1000
const filename = /^\d{13}-[a-f0-9-]{36}\.json$/
const phases = new Set(['verification', 'retrying', 'sending', 'requested', 'failed', 'cancelled', 'expired', 'complete'])
const stages = new Map([['challenge', '建立验证请求'], ['status', '查询安全验证结果'], ['sms', '请求发送短信'], ['code', '等待短信验证码'], ['login', '提交短信验证码'], ['identity', '核对账号']])
const codes = new Set(['SMS_RATE_LIMITED', 'CAPTCHA_REJECTED', 'CAPTCHA_RESTART_REQUIRED', 'SMS_VERIFICATION_EXPIRED', 'SMS_VERIFICATION_CANCELLED', 'SMS_VERIFICATION_UNAVAILABLE', 'SMS_SEND_UNCERTAIN', 'REQUEST_TIMEOUT', 'REQUEST_ABORTED', 'NETWORK_ERROR'])

// Persist only bounded diagnostic fields. Never persist a phone, a challenge,
// a credential, a raw response/error, or any server-supplied message.
export function statusRecord(value) {
  if (!value || !phases.has(value.phase) || !stages.has(value.stage)
    || !Number.isSafeInteger(value.startedAt) || !Number.isSafeInteger(value.at)
    || value.startedAt < 1_000_000_000_000 || value.at < value.startedAt
    || !/^[a-f0-9-]{36}$/.test(value.attemptId ?? '')) return undefined
  const result = { attemptId: value.attemptId, startedAt: value.startedAt, at: value.at, phase: value.phase, stage: value.stage }
  if (['not-requested', 'uncertain', 'accepted', 'rejected'].includes(value.smsState)) result.smsState = value.smsState
  if (codes.has(value.code)) result.code = value.code
  if (Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599) result.httpStatus = value.httpStatus
  if (/^[a-f0-9]{32}$/.test(value.traceId ?? '')) result.traceId = value.traceId
  return result
}

export function statusMessage(value, now = Date.now()) {
  const stage = stages.get(value.stage) ?? '同步'
  const messages = {
    verification: `正在${stage}。`, retrying: '查询安全验证结果时连接暂时失败，正在重新查询；没有重复请求短信。',
    sending: '正在请求发送短信；尚未确认官网受理。',
    requested: '官网已受理短信请求，但尚未确认送达手机。',
    failed: `在「${stage}」阶段失败，本次同步未完成。`,
    cancelled: '同步已取消。', expired: `「${stage}」等待超时，本次同步未完成。`,
    complete: '签到网页登录已同步。',
  }
  let message = messages[value.phase]
  if (value.code === 'SMS_RATE_LIMITED') message = '官网限制了短信请求频率（操作过于频繁），请稍后再试，不要连续发码。'
  if (['verification', 'retrying', 'sending'].includes(value.phase) && now - value.at > 600_000) message = `上次停留在「${stage}」阶段，记录已超过 10 分钟，当前结果未知；没有自动重发短信。`
  if (['failed', 'expired', 'cancelled'].includes(value.phase)) message += {
    'not-requested': ' 本次还没有请求发送短信。', uncertain: ' 已请求短信，但发送结果未确认。',
    accepted: ' 官网此前已受理短信请求，是否送达手机仍未知。', rejected: ' 官网拒绝了短信请求。',
  }[value.smsState] ?? ''
  const details = [value.httpStatus ? `HTTP ${value.httpStatus}` : '', value.code ?? '', value.traceId ? `请求编号 ${value.traceId}` : ''].filter(Boolean)
  return `${message}${details.length ? `（${details.join('，')}）` : ''}`
}

export function newAttempt(now = Date.now()) {
  return { attemptId: randomUUID(), startedAt: now }
}

// Magpie passes its settings directory, whereas OpenCode passes a project.
// The entry point enables this store only for Magpie's settings directory.
export function syncStatusStore(directory, now = Date.now) {
  if (!isAbsolute(directory ?? '')) throw Error('同步状态目录必须是绝对路径')
  const root = join(directory, 'loomy-mobile-status')
  const rows = () => readdirSync(root).filter(name => filename.test(name)).sort().reverse()
  const recent = record => record && now() >= record.at && now() - record.at <= lifetime
  return {
    write(value) {
      const record = statusRecord(value)
      if (!record) return false
      let temporary
      try {
        mkdirSync(root, { recursive: true, mode: 0o700 })
        const target = join(root, `${record.startedAt}-${record.attemptId}.json`)
        temporary = `${target}.${randomUUID()}.tmp`
        writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
        renameSync(temporary, target)
        // Separate files prevent an older in-flight attempt overwriting the
        // latest attempt. Cleanup never touches unrelated files.
        for (const name of rows().slice(16)) { try { unlinkSync(join(root, name)) } catch {} }
        return true
      } catch {
        if (temporary) { try { unlinkSync(temporary) } catch {} }
        return false
      }
    },
    read() {
      try {
        for (const name of rows().slice(0, 16)) {
          try {
            const path = join(root, name)
            if (statSync(path).size > 2048) continue
            const record = statusRecord(JSON.parse(readFileSync(path, 'utf8')))
            if (recent(record)) return { value: record }
          } catch { /* A corrupt record does not hide another valid one. */ }
        }
        return {}
      } catch (error) { return error?.code === 'ENOENT' ? {} : { unavailable: true } }
    },
  }
}
