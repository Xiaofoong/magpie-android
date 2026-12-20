// Keep only the host's own getters for this provider. No auth files are read
// or written and no credentials are logged. The getter is checked again at
// completion so an account removed during a login cannot be resurrected.
const identity = a => String(a?.userId || a?.uid || '').trim()
const usable = a => a?.type === 'oauth' && typeof a.access === 'string' && !!a.access && !!identity(a)
  && !(Number(a.expires) > 0 && Number(a.expires) <= Date.now())

export function accountRegistry() {
  const readers = new Map()
  async function observe(read) {
    const auth = await read()
    if (usable(auth)) {
      const uid = identity(auth)
      readers.delete(uid); readers.set(uid, read)
      if (readers.size > 64) readers.delete(readers.keys().next().value)
    }
    return auth
  }
  async function resolve(uid) {
    const read = readers.get(uid)
    if (!read) return undefined
    try {
      const auth = await read()
      if (usable(auth) && identity(auth) === uid) return { ...auth }
    } catch { /* A removed/unavailable account must not be reused. */ }
    readers.delete(uid)
    return undefined
  }
  async function hasKnown() {
    for (const uid of readers.keys()) if (await resolve(uid)) return true
    return false
  }
  return { observe, resolve, hasKnown }
}
