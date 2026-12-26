import { readAuthoredSnapshot, type AuthoredSnapshot } from './authored-snapshot'
import type { RenderKernel } from './render-kernel'

type Kernel = Pick<RenderKernel, 'contentIdentity' | 'load_document'>
const staged = new WeakMap<Kernel, { owner: object; source: AuthoredSnapshot }>()

/** Only an unused native canvas can be staged. Both decoders must finish
 * before the queue is released, even when one of them fails. The caller
 * still owes a complete first synchronization and a matching native owner. */
export async function stageCanvasSource(kernel: Kernel, wire: string, pageId: string) {
  staged.delete(kernel)
  if (typeof wire !== 'string' || !wire || typeof pageId !== 'string' || !pageId)
    throw Error('Invalid canvas preparation input')
  const delivery = kernel.load_document(wire)
  const owner = kernel.contentIdentity
  const [native, authored] = await Promise.allSettled([
    delivery, Promise.resolve().then(() => readAuthoredSnapshot(wire)),
  ])
  if (native.status === 'rejected') throw native.reason
  if (authored.status === 'rejected') throw authored.reason
  if (owner !== kernel.contentIdentity || !authored.value.pages.some(page => page.id === pageId))
    throw Error('Invalid canvas preparation owner')
  staged.set(kernel, { owner, source: { json: wire, document: authored.value } })
}

export function takeCanvasSource(kernel: Kernel, wire: string | undefined, localFonts: unknown) {
  const entry = staged.get(kernel)
  staged.delete(kernel)
  if (entry && entry.owner === kernel.contentIdentity && localFonts === undefined &&
      typeof wire === 'string' && wire.length > 0 && wire === entry.source.json) return entry.source
}
