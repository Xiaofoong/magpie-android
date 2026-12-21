import { LoomyAuthPlugin } from './vendor/loomy/index.mjs'
import { adapt } from './lib/mobile.mjs'

// Export one plugin only, as Magpie and OpenCode 1.x expect.
export default async function LoomyMobile(input = {}) {
  return adapt(await LoomyAuthPlugin(input), {
    cardActions: input.magpie?.cardActions === true,
    notify: status => input.client?.tui?.showToast?.({ body: {
      title: 'Loomy 同步', message: status.message,
      variant: status.phase === 'failed' ? 'error' : 'info',
    } }),
  })
}
