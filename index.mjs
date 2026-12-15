import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { adapt } from './lib/adapter.mjs'
// This package pins the verified upstream layout; no downloaded code or eval.
const root = dirname(createRequire(import.meta.url).resolve('@magpie-community/opencode-zcode-auth'))
const { ZCodeAuthPlugin } = await import(pathToFileURL(join(root, 'index.mjs')).href)
export default async function ZCodeMobile(input = {}, options = {}) {
  return adapt(await ZCodeAuthPlugin(adaptInput(input), options))
}
function adaptInput(input) {
  const magpie = input.magpie ? { ...input.magpie, ...(input.magpie.options ? {
    options: id => input.magpie.options(id === 'zcode' ? 'zcode-mobile' : id),
  } : {}) } : undefined
  const auth = input.client?.auth ? { ...input.client.auth } : undefined
  if (auth) for (const method of ['set', 'remove', 'lock']) {
    if (typeof input.client.auth[method] === 'function') auth[method] = (arg, ...rest) =>
      input.client.auth[method]({ ...arg, path: { ...arg?.path, id: arg?.path?.id === 'zcode' ? 'zcode-mobile' : arg?.path?.id } }, ...rest)
  }
  return { ...input, ...(magpie ? { magpie } : {}), ...(auth ? { client: { ...input.client, auth } } : {}) }
}
