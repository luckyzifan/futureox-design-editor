import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import { PresenterPayloadLedger } from './presenter-payload-ledger'
import { PresenterTexturePool } from './presenter-texture-pool'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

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

test('idle pool never displaces a required reservation and a late fence cannot refill after cleanup', async () => {
  const pool = new PresenterTexturePool(16384)
  const ledger = new PresenterPayloadLedger(() => Promise.resolve(), 16384, undefined, undefined, pool)
  const texture = { destroy: vi.fn(), width: 16, height: 16 }
  const tile = { texture: texture as unknown as GPUTexture, bind: {} as GPUBindGroup, bytes: 1024 }
  const token = ledger.reserve(1024)
  ledger.commit(token)
  ledger.retire(token, pool.retire(tile))
  await Promise.resolve()
  expect(pool.bytes).toBe(1024)
  ledger.cancel(ledger.reserve(16384))
  expect(pool.bytes).toBe(0)
  expect(texture.destroy).toHaveBeenCalledOnce()
  const late = pool.retire({ ...tile, texture: { destroy: vi.fn() } as unknown as GPUTexture })
  ledger.close('lost')
  late?.()
  expect(pool.bytes).toBe(0)
})
