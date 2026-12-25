import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDirectSurfacePresenter, isDirectSurfaceEnabled, isMslTileBlendEnabled,
} from '../src/zero-copy-surface-bridge.mjs'

function harness({ platform = 'darwin', env = { DESIGN_GPU_DIRECT_SURFACE: '1' },
  patch = {}, send, acquire, failImport, budgetBytes } = {}) {
  const stats = { acquisitions: 0, retired: 0, released: 0, transfers: 0 }
  const pending = [], frame = {}
  const sharedTexture = {
    importSharedTexture(options) {
      if (failImport) throw Error('rejected')
      pending.push(options)
      return { release() { stats.released++ } }
    },
    async sendSharedTexture(options) {
      stats.transfers++
      assert.equal(options.frame, frame)
      assert.equal(typeof options.importedSharedTexture.release, 'function')
      if (send) await send()
    },
  }
  const presenter = createDirectSurfacePresenter({
    sharedTexture, frame, env, platform, arch: 'arm64', budgetBytes,
    acquireReady(remaining) {
      stats.acquisitions++
      if (acquire) return acquire(remaining)
      return {
        width: 65, height: 37, allocationBytes: 16384,
        pixelFormat: 'rgba', purpose: 'interactive-sdr', ready: true, opaque: true,
        ioSurface: Buffer.alloc(8, stats.acquisitions), release() { stats.retired++ },
        ...patch,
      }
    },
  })
  return { presenter, pending, stats }
}

test('host launch bits are strict and cannot be widened by a presentation call', async () => {
  for (const value of [undefined, '0', 'yes', true, 1]) {
    const env = { DESIGN_GPU_DIRECT_SURFACE: value, DESIGN_GPU_MSL_TILE_BLEND: value }
    assert.equal(isDirectSurfaceEnabled(env), false)
    assert.equal(isMslTileBlendEnabled(env), false)
    const { presenter, stats } = harness({ env })
    env.DESIGN_GPU_DIRECT_SURFACE = '1'
    await assert.rejects(presenter.present({ env }), /NO_CALLER_DATA/)
    assert.equal(await presenter.present(), false)
    assert.equal(stats.acquisitions, 0)
  }
})

test('binds Electron 44 textureInfo with a local reference and retires only on allReferencesReleased', async () => {
  const { presenter, pending, stats } = harness()
  assert.equal(await presenter.present(), true)
  assert.deepEqual(pending[0].textureInfo, {
    pixelFormat: 'rgba', codedSize: { width: 65, height: 37 }, handle: { ioSurface: Buffer.alloc(8, 1) },
  })
  assert.equal(stats.released, 1)
  assert.equal(stats.retired, 0)
  assert.equal(presenter.pending, 1)
  presenter.close()
  assert.equal(await presenter.present(), false)
  pending[0].allReferencesReleased()
  pending[0].allReferencesReleased()
  assert.equal(stats.retired, 1)
  assert.equal(presenter.pending, 0)
})

test('two-slot ownership and byte limits do not release or replace older surfaces prematurely', async () => {
  const { presenter, pending, stats } = harness()
  assert.equal(await presenter.present(), true)
  assert.equal(await presenter.present(), true)
  assert.equal(await presenter.present(), false)
  assert.equal(stats.acquisitions, 2)
  pending[1].allReferencesReleased()
  assert.equal(await presenter.present(), true)
  pending[0].allReferencesReleased()
  assert.equal(presenter.pending, 1)
  pending[2].allReferencesReleased()
  assert.equal(stats.retired, 3)
  const limited = harness({ budgetBytes: 16384 })
  assert.equal(await limited.presenter.present(), true)
  assert.equal(await limited.presenter.present(), false)
  assert.equal(limited.stats.retired, 1)
  assert.equal(limited.pending.length, 1)
  limited.pending[0].allReferencesReleased()
  assert.equal(limited.presenter.pending, 0)
})

test('import rejection rolls back, send failure keeps the lease, reentrant sends are blocked', async () => {
  const rejected = harness({ failImport: true })
  await assert.rejects(rejected.presenter.present(), /rejected/)
  assert.equal(rejected.presenter.pending, 0)
  assert.equal(rejected.stats.retired, 1)
  const timeOut = harness({ send: async () => {
    assert.equal(await timeOut.presenter.present(), false)
    throw Error('timeout')
  } })
  await assert.rejects(timeOut.presenter.present(), /timeout/)
  assert.equal(timeOut.stats.released, 1)
  assert.equal(timeOut.stats.retired, 0)
  timeOut.pending[0].allReferencesReleased()
  assert.equal(timeOut.stats.retired, 1)
})

test('rejects unsupported purposes, dimensions, nonlocal handles, invalid lengths and memfd before import', async () => {
  for (const patch of [
    { ready: false }, { opaque: false }, { purpose: 'exact-export' }, { purpose: undefined },
    { exact: true }, { readback: true }, { hdr: true }, { pixelFormat: 'rgbaf16' },
    { width: 0 }, { width: 1.2 }, { height: 16385 }, { allocationBytes: 5 },
    { ioSurface: undefined, iosurfaceId: 22 }, { ioSurface: Buffer.alloc(8) }, { ioSurface: Buffer.alloc(4,1) },
    { platform:'win32', ntHandle: 5n }, { platform:'win32', ntHandle: Buffer.alloc(8,255) },
    { platform:'linux', fd:5, stride:260, offset:0, modifier:0n, kernelDmaBuf:false },
    { platform:'linux', fd:1, stride:260, offset:0, modifier:0n, kernelDmaBuf:true },
    { platform:'linux', fd:3, stride:260, offset:-1, modifier:0n, kernelDmaBuf:true },
    { platform:'linux', fd:3, stride:260, offset:16384, modifier:0n, kernelDmaBuf:true },
  ]) {
    const { presenter, stats, pending } = harness({ platform: patch.platform, patch })
    await assert.rejects(presenter.present(), /DIRECT_SURFACE/)
    assert.equal(stats.retired, 1)
    assert.equal(pending.length, 0)
  }
})

test('Windows and Linux descriptors use process-local Electron buffer and plane types', async () => {
  const win = harness({ platform: 'win32', patch: { ntHandle: Buffer.alloc(8,1) } })
  await win.presenter.present()
  assert.deepEqual(win.pending[0].textureInfo.handle, { ntHandle: Buffer.alloc(8,1) })
  win.pending[0].allReferencesReleased()
  const linux = harness({ platform: 'linux', patch: {
    fd:17, stride:320, offset:32, modifier:0n, kernelDmaBuf:true,
  } })
  await linux.presenter.present()
  assert.deepEqual(linux.pending[0].textureInfo.handle.nativePixmap, {
    planes: [{ fd:17, stride:320, offset:32, size:16384 }],
    modifier:'0', supportsZeroCopyWebGpuImport:false,
  })
  linux.pending[0].allReferencesReleased()
})
