import { LoomyAuthPlugin } from './vendor/loomy/index.mjs'
import { adapt } from './lib/mobile.mjs'
import { syncStatusStore } from './lib/sync-status.mjs'
import { isAbsolute } from 'node:path'

// Export one plugin only, as Magpie and OpenCode 1.x expect.
export default async function LoomyMobile(input = {}) {
  return adapt(await LoomyAuthPlugin(input), {
    cardActions: input.magpie?.cardActions === true,
    statusStore: input.magpie && isAbsolute(input.directory ?? '') ? syncStatusStore(input.directory) : undefined,
    notify: status => input.client?.tui?.showToast?.({ body: {
      title: 'Loomy 同步', message: status.message,
      variant: ['failed', 'expired'].includes(status.phase) ? 'error' : 'info',
    } }),
  })
}

