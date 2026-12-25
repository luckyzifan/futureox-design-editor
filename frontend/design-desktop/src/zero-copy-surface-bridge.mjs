/**
 * Phase 3B Electron `sharedTexture` zero-copy GPU surface presentation bridge.
 *
 * Host-owned policy (`AGENTS.md` Rules 2 & 3):
 * - Strictly opt-in behind `DESIGN_GPU_DIRECT_SURFACE=1` (default-OFF negative
 *   control keeps existing swapchain / IPC frame transport untouched).
 * - Builds validated platform-native `sharedTexture.importSharedTexture(...)`
 *   descriptors for macOS (`IOSurface`), Windows (`DXGI NT Handle`), and Linux
 *   (`DMA-BUF` planes) and fails closed on invalid dimensions or handles.
 */

export const MAX_DIRECT_SURFACE_DIM = 16384

export function isDirectSurfaceEnabled(env = process.env) {
  return env?.DESIGN_GPU_DIRECT_SURFACE === '1'
}

export function isMslTileBlendEnabled(env = process.env) {
  return env?.DESIGN_GPU_MSL_TILE_BLEND === '1'
}

function validateDimensions(width, height) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_DIRECT_SURFACE_DIM ||
    height > MAX_DIRECT_SURFACE_DIM
  ) {
    throw new RangeError('DIRECT_SURFACE_INVALID_DIMENSIONS')
  }
}

export function buildSharedTextureDescriptor({
  platform = process.platform,
  width,
  height,
  pixelFormat = 'rgba',
  iosurfaceId = 0,
  ntHandle = null,
  dmabuf = null,
}) {
  validateDimensions(width, height)
  if (pixelFormat !== 'rgba' && pixelFormat !== 'bgra') {
    throw new TypeError('DIRECT_SURFACE_INVALID_PIXEL_FORMAT')
  }

  if (platform === 'darwin') {
    if (!Number.isSafeInteger(iosurfaceId) || iosurfaceId <= 0 || iosurfaceId > 0xffffffff) {
      throw new RangeError('DIRECT_SURFACE_INVALID_IOSURFACE_ID')
    }
    return {
      pixelFormat,
      codedSize: { width, height },
      handle: {
        iosurfaceId,
      },
      transport: 'macos-iosurface',
    }
  }

  if (platform === 'win32') {
    const validBigInt = typeof ntHandle === 'bigint' && ntHandle > 0n
    const validBuf = Buffer.isBuffer(ntHandle) && (ntHandle.byteLength === 4 || ntHandle.byteLength === 8)
    if (!validBigInt && !validBuf) {
      throw new TypeError('DIRECT_SURFACE_INVALID_DXGI_NT_HANDLE')
    }
    return {
      pixelFormat,
      codedSize: { width, height },
      handle: {
        ntHandle,
      },
      transport: 'windows-dxgi-nt-handle',
    }
  }

  if (platform === 'linux') {
    if (
      !dmabuf ||
      !Number.isSafeInteger(dmabuf.fd) ||
      dmabuf.fd < 3 ||
      !Number.isSafeInteger(dmabuf.stride) ||
      dmabuf.stride < width * 4
    ) {
      throw new TypeError('DIRECT_SURFACE_INVALID_DMABUF')
    }
    return {
      pixelFormat,
      codedSize: { width, height },
      handle: {
        nativePixmap: {
          planes: [
            {
              stride: dmabuf.stride,
              offset: Number.isSafeInteger(dmabuf.offset) && dmabuf.offset >= 0 ? dmabuf.offset : 0,
              size: dmabuf.stride * height,
              fd: dmabuf.fd,
            },
          ],
          modifier: typeof dmabuf.modifier === 'bigint' ? dmabuf.modifier : BigInt(dmabuf.modifier ?? 0),
        },
      },
      transport: 'linux-vulkan-dmabuf',
    }
  }

  throw new Error('DIRECT_SURFACE_UNSUPPORTED_PLATFORM')
}

export function importDirectGpuSurface({ env = process.env, sharedTexture = null, ...descriptorArgs } = {}) {
  if (!isDirectSurfaceEnabled(env)) {
    return { imported: false, reason: 'disabled-by-default', texture: null }
  }
  if (!sharedTexture || typeof sharedTexture.importSharedTexture !== 'function') {
    return { imported: false, reason: 'electron-shared-texture-unavailable', texture: null }
  }
  const descriptor = buildSharedTextureDescriptor(descriptorArgs)
  const texture = sharedTexture.importSharedTexture({
    pixelFormat: descriptor.pixelFormat,
    codedSize: descriptor.codedSize,
    handle: descriptor.handle,
  })
  return { imported: true, reason: descriptor.transport, descriptor, texture }
}
