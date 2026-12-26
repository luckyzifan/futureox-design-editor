// Launch-only V8 heap ceiling for renderer and utility processes. The policy
// comes only from the trusted host environment or the startup memory sample;
// documents, renderer settings and MCP cannot raise it.
export const MIN_RENDERER_MAX_OLD_SPACE_MB = 512
export const MAX_RENDERER_MAX_OLD_SPACE_MB = 8192
const MIB = 1024 * 1024
const WINDOWS_DEFAULT_FLOOR_MB = 1024
const WINDOWS_DEFAULT_CEILING_MB = 4096

export function parseRendererMaxOldSpaceMb(value) {
  if (value === undefined || value === 'auto') return undefined
  const message = `CORE_RENDERER_MAX_OLD_SPACE_MB must be auto or a decimal integer from ${MIN_RENDERER_MAX_OLD_SPACE_MB} to ${MAX_RENDERER_MAX_OLD_SPACE_MB} MiB`
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new TypeError(message)
  const mb = Number(value)
  if (!Number.isSafeInteger(mb) || String(mb) !== value || mb < MIN_RENDERER_MAX_OLD_SPACE_MB || mb > MAX_RENDERER_MAX_OLD_SPACE_MB)
    throw new TypeError(message)
  return mb
}

function hostCeilingMb({ total, available, constrained }) {
  const samples = [total, available, constrained].filter(value => Number.isSafeInteger(value) && value > 0)
  if (!samples.length) return undefined
  const limit = Math.floor(Math.min(...samples) / MIB)
  if (limit < 1) throw new TypeError('Invalid renderer memory constraint')
  return limit
}

/**
 * Windows has no host-owned V8 ceiling by default, so a large document can
 * balloon the renderer to Chromium's own heuristic limit. Keep two thirds of
 * sampled physical memory for the GPU/compositor processes, sidecars and the OS,
 * normally clamped to 1024–4096 MiB without exceeding sampled headroom.
 */
export function defaultRendererMaxOldSpaceMb({ platform, total, available, constrained } = {}) {
  if (platform !== 'win32') return undefined
  const limit = hostCeilingMb({ total, available, constrained })
  if (limit === undefined) return undefined
  return Math.min(limit, WINDOWS_DEFAULT_CEILING_MB, Math.max(WINDOWS_DEFAULT_FLOOR_MB, Math.floor(limit / 3)))
}

/** An explicit value must fit on every platform; the derived default is Windows-only. */
export function selectRendererMaxOldSpaceMb(value, options = {}) {
  const configured = parseRendererMaxOldSpaceMb(value)
  if (configured === undefined) return defaultRendererMaxOldSpaceMb(options)
  const limit = hostCeilingMb(options)
  if (limit !== undefined && configured > limit) throw new TypeError('CORE_RENDERER_MAX_OLD_SPACE_MB exceeds host memory')
  return configured
}

export function rendererJsFlags(maxOldSpaceMb) {
  return maxOldSpaceMb === undefined ? [] : [`--max-old-space-size=${maxOldSpaceMb}`]
}
