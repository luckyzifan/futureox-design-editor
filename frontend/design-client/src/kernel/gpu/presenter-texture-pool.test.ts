import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import { PresenterPayloadLedger } from './presenter-payload-ledger'
import { PresenterTexturePool, type PresenterTextureAttachment, type PresenterTextureKey } from './presenter-texture-pool'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const layout = {} as GPUBindGroupLayout
const key = (overrides: Partial<PresenterTextureKey> = {}): PresenterTextureKey => ({
  width: 16, height: 16, format: 'rgba8unorm', linear: false, samples: 1, usage: 15, layout, ...overrides,
})
function tile(entryKey: PresenterTextureKey, bytes = 256) {
  const texture = { width: entryKey.width, height: entryKey.height, destroy: vi.fn() } as unknown as GPUTexture
  const view = {} as GPUTextureView
  const bind = {} as GPUBindGroup
  const attachment: PresenterTextureAttachment = { key: entryKey, texture, view, bind, bytes }
  return { attachment, texture, view, bind }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve() }

test.each(['0', undefined, '1'])('only completed full-overwrite SDR slots can be reused (%s)', flag => {
  vi.stubEnv('VITE_DESIGN_PRESENTER_TEXTURE_POOL', flag)
  const { presenter, queue } = descriptorPresenter(() => {})
  const capture = () => presenter.capture(16, 16, undefined, undefined, false, 1, true)
  const a = capture(), token = presenter.contentToken(a.id)
  queue.submit([{ uses: new Set() }])
  presenter.release([a.id])
  expect(capture().texture).not.toBe(a.texture)
  queue.completeThrough(queue.epoch)
  return Promise.resolve().then(() => {
    expect(presenter.capture(16, 16).texture).not.toBe(a.texture)
    expect(presenter.capture(16, 16, undefined, undefined, true, 1, true).texture).not.toBe(a.texture)
    const b = capture()
    expect(b.texture === a.texture).toBe(flag !== '0')
    expect(presenter.contentToken(b.id)).not.toBe(token)
    presenter.dispose()
    expect(queue.resources.filter(r => r.owner === 'owned-texture').every(r => r.destroyCalls === 1)).toBe(true)
  })
})

test.each([
  ['0', true, 1],
  [undefined, true, 1],
  ['1', true, 1],
  ['0', true, 4],
  [undefined, true, 4],
  ['1', true, 4],
] as const)('full-overwrite linear/MSAA capture reuse is gated by flag and queue prefix (%s, %s, %s)', async (flag, linear, samples) => {
  vi.stubEnv('VITE_DESIGN_PRESENTER_TEXTURE_POOL', flag)
  const { presenter, queue, device } = descriptorPresenter(() => {})
  const createTexture = vi.spyOn(device, 'createTexture')
  const createBindGroup = vi.spyOn(device, 'createBindGroup')
  const capture = (fullOverwrite = true) => presenter.capture(16, 16, undefined, undefined, linear, samples, fullOverwrite)
  const a = capture()
  expect(createTexture).toHaveBeenCalledTimes(1)
  expect(createBindGroup).toHaveBeenCalledTimes(1)
  queue.submit([{ uses: new Set() }])
  presenter.release([a.id])
  const pending = capture()
  expect(pending.texture).not.toBe(a.texture)
  queue.completeThrough(queue.epoch)
  await flush()
  const partial = capture(false)
  expect(partial.texture).not.toBe(a.texture)
  const before = { textures: createTexture.mock.calls.length, binds: createBindGroup.mock.calls.length }
  const b = capture()
  expect(b.texture === a.texture).toBe(flag === '1')
  expect(createTexture.mock.calls.length).toBe(before.textures + (flag === '1' ? 0 : 1))
  expect(createBindGroup.mock.calls.length).toBe(before.binds + (flag === '1' ? 0 : 1))
  presenter.dispose()
  expect(queue.resources.filter(r => r.owner === 'owned-texture').every(r => r.destroyCalls === 1)).toBe(true)
})

test('pool keys include dimensions, format/kind, sample count, usage and bind layout', () => {
  const pool = new PresenterTexturePool(16384)
  const base = key(), sdr = tile(base, 128)
  const complete = pool.retire(sdr.attachment)
  expect(complete).toBeTypeOf('function')
  complete?.()
  expect(pool.bytes).toBe(128)
  const mismatches = [
    key({ width: 32 }),
    key({ height: 32 }),
    key({ format: 'bgra8unorm' }),
    key({ format: 'rgba16float', linear: true }),
    key({ linear: true }),
    key({ linear: true, format: 'rgba16float', samples: 4 }),
    key({ usage: 31 }),
    key({ layout: {} as GPUBindGroupLayout }),
  ]
  for (const mismatch of mismatches) expect(pool.take(mismatch)).toBeUndefined()
  const reused = pool.take(base)
  expect(reused?.texture).toBe(sdr.texture)
  expect(reused?.view).toBe(sdr.view)
  expect(reused?.bind).toBe(sdr.bind)
  expect(reused?.bytes).toBe(128)
  expect(pool.bytes).toBe(0)
  expect(pool.take(base)).toBeUndefined()
})

test('linear and four-sample attachments stay separate from each other and SDR', () => {
  const pool = new PresenterTexturePool(16384 * 16)
  const sdr = tile(key(), 128)
  const linearKey = key({ linear: true, format: 'rgba16float' })
  const linear = tile(linearKey, 256)
  const sampleKey = key({ linear: true, format: 'rgba16float', samples: 4 })
  const msaa = tile(sampleKey, 1024)
  for (const entry of [sdr, linear, msaa]) pool.retire(entry.attachment)?.()
  expect(pool.bytes).toBe(128 + 256 + 1024)
  expect(pool.take(sampleKey)?.texture).toBe(msaa.texture)
  expect(pool.take(linearKey)?.texture).toBe(linear.texture)
  expect(pool.take(key())?.texture).toBe(sdr.texture)
  expect(pool.take(sampleKey)).toBeUndefined()
  expect(pool.take(linearKey)).toBeUndefined()
  expect(pool.take(key())).toBeUndefined()
})

test('pending attachments become reusable only after their completion callback and cannot be taken early', () => {
  const pool = new PresenterTexturePool(16384)
  const entry = tile(key(), 512)
  const complete = pool.retire(entry.attachment)
  expect(complete).toBeTypeOf('function')
  expect(pool.bytes).toBe(0)
  expect(pool.take(key())).toBeUndefined()
  pool.trim(512)
  expect(entry.texture.destroy).not.toHaveBeenCalled()
  complete?.()
  expect(pool.bytes).toBe(512)
  expect(entry.texture.destroy).not.toHaveBeenCalled()
  const reused = pool.take(key())
  expect(reused?.texture).toBe(entry.texture)
  expect(reused?.view).toBe(entry.view)
  expect(reused?.bind).toBe(entry.bind)
  expect(pool.bytes).toBe(0)
  complete?.()
  expect(pool.bytes).toBe(0)
  expect(entry.texture.destroy).not.toHaveBeenCalled()
  expect(pool.take(key())).toBeUndefined()
})

test('byte limit trims idle entries, evicts them for new retirements, and rejects overflow', () => {
  const pool = new PresenterTexturePool(16384) // limit = 1024
  const a = tile(key({ width: 8 }), 512), b = tile(key({ height: 8 }), 512)
  pool.retire(a.attachment)?.()
  pool.retire(b.attachment)?.()
  expect(pool.bytes).toBe(1024)
  pool.trim(512)
  expect(a.texture.destroy).toHaveBeenCalledOnce()
  expect(b.texture.destroy).not.toHaveBeenCalled()
  expect(pool.bytes).toBe(512)
  const c = tile(key({ width: 4, height: 4 }), 1024)
  const complete = pool.retire(c.attachment)
  expect(b.texture.destroy).toHaveBeenCalledOnce()
  expect(c.texture.destroy).not.toHaveBeenCalled()
  expect(pool.bytes).toBe(0)
  const overflow = tile(key({ width: 2, height: 2 }), 1)
  expect(pool.retire(overflow.attachment)).toBeUndefined()
  expect(overflow.texture.destroy).not.toHaveBeenCalled()
  complete?.()
  expect(pool.bytes).toBe(1024)
  expect(pool.take(key({ width: 4, height: 4 }))?.texture).toBe(c.texture)
  const huge = new PresenterTexturePool(1024 * 1024 * 1024)
  expect(huge.retire(tile(key(), 16 * 1024 * 1024 + 1).attachment)).toBeUndefined()
})

test('reclaim destroys idle entries immediately and pending entries only after the prefix completes', () => {
  const pool = new PresenterTexturePool(16384)
  const idle = tile(key({ width: 8 }), 128)
  pool.retire(idle.attachment)?.()
  const kept = tile(key({ height: 8 }), 256)
  const completeKept = pool.retire(kept.attachment)
  pool.reclaim()
  expect(idle.texture.destroy).toHaveBeenCalledOnce()
  expect(kept.texture.destroy).not.toHaveBeenCalled()
  expect(pool.bytes).toBe(0)
  completeKept?.()
  expect(kept.texture.destroy).toHaveBeenCalledOnce()
  expect(pool.bytes).toBe(0)
  expect(pool.take(key({ height: 8 }))).toBeUndefined()
  completeKept?.()
  expect(kept.texture.destroy).toHaveBeenCalledOnce()
})

test('clear destroys idle and pending attachments once and ignores late completions', () => {
  const pool = new PresenterTexturePool(16384)
  const idle = tile(key({ width: 8 }), 128)
  pool.retire(idle.attachment)?.()
  const pending = tile(key({ height: 8 }), 256)
  const complete = pool.retire(pending.attachment)
  pool.clear()
  expect(idle.texture.destroy).toHaveBeenCalledOnce()
  expect(pending.texture.destroy).toHaveBeenCalledOnce()
  expect(pool.bytes).toBe(0)
  complete?.()
  complete?.()
  expect(pending.texture.destroy).toHaveBeenCalledOnce()
  expect(pool.bytes).toBe(0)
  expect(pool.take(key({ height: 8 }))).toBeUndefined()
  pool.clear()
  expect(pending.texture.destroy).toHaveBeenCalledOnce()
})

test('idle pool never displaces a required reservation and a late fence cannot refill after cleanup', async () => {
  const pool = new PresenterTexturePool(16384)
  const ledger = new PresenterPayloadLedger(() => Promise.resolve(), 16384, undefined, undefined, pool)
  const entry = tile(key(), 1024)
  const token = ledger.reserve(1024)
  ledger.commit(token)
  ledger.retire(token, pool.retire(entry.attachment))
  await Promise.resolve()
  expect(pool.bytes).toBe(1024)
  ledger.cancel(ledger.reserve(16384))
  expect(pool.bytes).toBe(0)
  expect(entry.texture.destroy).toHaveBeenCalledOnce()
  const lateTexture = { destroy: vi.fn(), width: 16, height: 16 } as unknown as GPUTexture
  const late = pool.retire({ ...entry.attachment, texture: lateTexture })
  ledger.close('lost')
  late?.()
  expect(pool.bytes).toBe(0)
  expect(lateTexture.destroy).toHaveBeenCalledOnce()
})

test('reclaimIdle keeps queued pooled textures alive until their queue prefix completes', async () => {
  vi.stubEnv('VITE_DESIGN_PRESENTER_TEXTURE_POOL', '1')
  const { presenter, queue } = descriptorPresenter(() => {})
  const a = presenter.capture(16, 16, undefined, undefined, false, 1, true)
  const texture = a.texture as unknown as { destroyCalls: number }
  queue.submit([{ uses: new Set() }])
  presenter.release([a.id])
  presenter.reclaimIdle()
  expect(texture.destroyCalls).toBe(0)
  queue.completeThrough(queue.epoch)
  await flush()
  expect(texture.destroyCalls).toBe(1)
  expect(presenter.payloadStats.retiringBytes).toBe(0)
  presenter.dispose()
})

test.each(['dispose', 'lost'] as const)('%s destroys pending pooled textures once and late completion cannot refill', async reason => {
  vi.stubEnv('VITE_DESIGN_PRESENTER_TEXTURE_POOL', '1')
  const { presenter, queue } = descriptorPresenter(() => {})
  const a = presenter.capture(16, 16, undefined, undefined, true, 4, true)
  const texture = a.texture as unknown as { destroyCalls: number }
  queue.submit([{ uses: new Set() }])
  presenter.release([a.id])
  expect(texture.destroyCalls).toBe(0)
  if (reason === 'dispose') presenter.dispose()
  else presenter.lost('test loss')
  expect(texture.destroyCalls).toBe(1)
  queue.completeThrough(queue.epoch)
  await flush()
  expect(texture.destroyCalls).toBe(1)
  expect((presenter as unknown as { pool?: PresenterTexturePool }).pool?.bytes).toBe(0)
})
