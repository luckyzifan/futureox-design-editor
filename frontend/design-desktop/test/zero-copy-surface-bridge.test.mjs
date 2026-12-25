import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSharedTextureDescriptor,
  importDirectGpuSurface,
  isDirectSurfaceEnabled,
  isMslTileBlendEnabled,
} from '../src/zero-copy-surface-bridge.mjs'

test('direct surface and MSL tile blend flags default OFF (negative control)', () => {
  assert.equal(isDirectSurfaceEnabled({}), false)
  assert.equal(isDirectSurfaceEnabled({ DESIGN_GPU_DIRECT_SURFACE: '0' }), false)
  assert.equal(isDirectSurfaceEnabled({ DESIGN_GPU_DIRECT_SURFACE: '1' }), true)
  assert.equal(isMslTileBlendEnabled({}), false)
  assert.equal(isMslTileBlendEnabled({ DESIGN_GPU_MSL_TILE_BLEND: '1' }), true)

  const disabled = importDirectGpuSurface({
    env: {},
    platform: 'darwin',
    width: 64,
    height: 64,
    iosurfaceId: 42,
  })
  assert.equal(disabled.imported, false)
  assert.equal(disabled.reason, 'disabled-by-default')
})

test('builds validated cross-platform Electron sharedTexture descriptors and fails closed on bad inputs', () => {
  const mac = buildSharedTextureDescriptor({
    platform: 'darwin',
    width: 1920,
    height: 1080,
    iosurfaceId: 9001,
  })
  assert.equal(mac.transport, 'macos-iosurface')
  assert.deepEqual(mac.handle, { iosurfaceId: 9001 })

  const win = buildSharedTextureDescriptor({
    platform: 'win32',
    width: 1280,
    height: 720,
    ntHandle: 0x1234n,
  })
  assert.equal(win.transport, 'windows-dxgi-nt-handle')
  assert.equal(win.handle.ntHandle, 0x1234n)

  const linux = buildSharedTextureDescriptor({
    platform: 'linux',
    width: 800,
    height: 600,
    dmabuf: { fd: 17, stride: 3200, offset: 0, modifier: 0n },
  })
  assert.equal(linux.transport, 'linux-vulkan-dmabuf')
  assert.equal(linux.handle.nativePixmap.planes[0].fd, 17)
  assert.equal(linux.handle.nativePixmap.planes[0].size, 3200 * 600)

  // Fail closed on stdio fds, zero IOSurfaceID, or invalid dimensions.
  assert.throws(() => buildSharedTextureDescriptor({ platform: 'darwin', width: 64, height: 64, iosurfaceId: 0 }))
  assert.throws(() => buildSharedTextureDescriptor({ platform: 'linux', width: 64, height: 64, dmabuf: { fd: 2, stride: 256 } }))
  assert.throws(() => buildSharedTextureDescriptor({ platform: 'win32', width: 0, height: 64, ntHandle: 1n }))

  let received = null
  const mockSharedTexture = {
    importSharedTexture(info) {
      received = info
      return { release() {} }
    },
  }
  const imported = importDirectGpuSurface({
    env: { DESIGN_GPU_DIRECT_SURFACE: '1' },
    sharedTexture: mockSharedTexture,
    platform: 'darwin',
    width: 256,
    height: 256,
    iosurfaceId: 77,
  })
  assert.equal(imported.imported, true)
  assert.equal(imported.reason, 'macos-iosurface')
  assert.deepEqual(received.handle, { iosurfaceId: 77 })
})
