/**
 * Main-process only. A texture handle must be acquired locally from a
 * trusted native producer. Never accept pointers, grants, or policy from IPC.
 * In particular, an IOSurfaceID is not an IOSurfaceRef in this process.
 */
const MAX_DIM = 16384
const MAX_BYTES = 128 * 1024 * 1024
const MAX_SLOTS = 2

export function isDirectSurfaceEnabled(env = process.env) {
  return env?.DESIGN_GPU_DIRECT_SURFACE === '1'
}

export function isMslTileBlendEnabled(env = process.env) {
  return env?.DESIGN_GPU_MSL_TILE_BLEND === '1'
}

function pointer(value, bytes) {
  if (!Buffer.isBuffer(value) || value.length !== bytes ||
      value.every(b => b === 0) || value.every(b => b === 255)) {
    throw Error('DIRECT_SURFACE_INVALID_HANDLE')
  }
  return Buffer.from(value)
}

function describe(lease, platform, bytes) {
  const { width, height, pixelFormat, allocationBytes } = lease
  if (lease.purpose !== 'interactive-sdr' || lease.ready !== true || lease.opaque !== true ||
      lease.exact === true || lease.readback === true || lease.hdr === true) {
    throw Error('DIRECT_SURFACE_INELIGIBLE_FRAME')
  }
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > MAX_DIM || height > MAX_DIM ||
      !Number.isSafeInteger(allocationBytes) || allocationBytes < width * height * 4 ||
      allocationBytes > MAX_BYTES) throw Error('DIRECT_SURFACE_INVALID_DIMENSIONS')
  if (pixelFormat !== 'rgba' && pixelFormat !== 'bgra') throw Error('DIRECT_SURFACE_INVALID_PIXEL_FORMAT')
  let handle
  if (platform === 'darwin') {
    handle = { ioSurface: pointer(lease.ioSurface, bytes) }
  } else if (platform === 'win32') {
    handle = { ntHandle: pointer(lease.ntHandle, bytes) }
  } else if (platform === 'linux') {
    const { fd, offset, stride, modifier, kernelDmaBuf } = lease
    if (kernelDmaBuf !== true || !Number.isSafeInteger(fd) || fd < 3 || fd > 0x7fffffff ||
        !Number.isSafeInteger(stride) || stride < 4 * width || stride > allocationBytes ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > allocationBytes - stride * height ||
        typeof modifier !== 'bigint' || modifier < 0n || modifier > 0xffffffffffffffffn) {
      throw Error('DIRECT_SURFACE_INVALID_DMABUF')
    }
    handle = { nativePixmap: {
      planes: [{ fd, stride, offset, size: allocationBytes }],
      modifier: String(modifier), supportsZeroCopyWebGpuImport: false,
    } }
  } else {
    throw Error('DIRECT_SURFACE_UNSUPPORTED_PLATFORM')
  }
  return { pixelFormat, codedSize: { width, height }, handle }
}

/**
 * Bind once for the lifetime of a host-selected destination. acquireReady
 * returns null or an exclusive, already GPU-complete native lease. The
 * producer must pin its storage and not reuse it until lease.release().
 * The destination must already have registered a shared texture receiver.
 * Returning true means the transfer succeeded, not display scanout.
 */
export function createDirectSurfacePresenter({
  sharedTexture, acquireReady, frame, env = process.env,
  platform = process.platform, arch = process.arch, budgetBytes = MAX_BYTES,
}) {
  const enabled = isDirectSurfaceEnabled(env)
  const bytes = arch === 'ia32' ? 4 : 8
  const supported = frame && typeof sharedTexture?.importSharedTexture === 'function' &&
    typeof sharedTexture?.sendSharedTexture === 'function' && typeof acquireReady === 'function' &&
    (arch === 'arm64' || arch === 'x64' || (platform === 'win32' && arch === 'ia32')) &&
    ['win32', 'linux', 'darwin'].includes(platform)
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 1 || budgetBytes > MAX_BYTES) {
    throw new RangeError('DIRECT_SURFACE_INVALID_BUDGET')
  }
  let closed = false, retainedBytes = 0, transferring = false
  const active = new Set()
  return Object.freeze({
    get pending() { return active.size },
    close() { closed = true },
    async present() {
      if (arguments.length) throw new TypeError('DIRECT_SURFACE_NO_CALLER_DATA')
      if (!enabled || !supported || closed || transferring || active.size >= MAX_SLOTS) return false
      let lease, imported, accepted = false, reserved = 0, released = false
      const retire = () => {
        if (released) return
        released = true
        active.delete(retire)
        retainedBytes -= reserved
        try { lease?.release() } catch { closed = true }
      }
      transferring = true
      try {
        lease = acquireReady(budgetBytes - retainedBytes)
        if (!lease) return false
        if (typeof lease.release !== 'function') throw Error('DIRECT_SURFACE_INVALID_OWNER')
        const textureInfo = describe(lease, platform, bytes)
        if (closed || lease.allocationBytes > budgetBytes - retainedBytes) return false
        reserved = lease.allocationBytes
        retainedBytes += reserved
        active.add(retire)
        imported = sharedTexture.importSharedTexture({ textureInfo, allReferencesReleased: retire })
        if (!imported || typeof imported.release !== 'function') throw Error('DIRECT_SURFACE_IMPORT_FAILED')
        accepted = true
        if (closed || released) return false
        await sharedTexture.sendSharedTexture({ frame, importedSharedTexture: imported })
        return true
      } finally {
        // A send rejection/timeout is not proof that the renderer has
        // released its VideoFrame. Only Electron can retire accepted leases.
        try {
          if (!accepted) retire()
          else imported.release()
        } finally { transferring = false }
      }
    },
  })
}
