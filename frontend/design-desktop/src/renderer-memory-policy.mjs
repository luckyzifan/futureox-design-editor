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

/**
 * Windows has no host-owned V8 ceiling today, so a large document can balloon
 * the renderer to Chromium's own heuristic limit. Keep a third of the sampled
 * physical memory for the GPU/compositor processes, other children and the OS
 * (the same shape as the document allowance), clamped to a usable range.
 */
export function defaultRendererMaxOldSpaceMb({ platform, total, available, constrained } = {}) {
  if (platform !== 'win32') return undefined
  const usable = [total, available, constrained].filter(value => Number.isSafeInteger(value) && value > 0)
  if (!usable.length) return undefined
  const budget = Math.floor(Math.min(...usable) / 3 / MIB)
  return Math.max(WINDOWS_DEFAULT_FLOOR_MB, Math.min(WINDOWS_DEFAULT_CEILING_MB, budget))
}

/** An explicit value wins on every platform; the derived default is Windows-only. */
export function selectRendererMaxOldSpaceMb(value, options = {}) {
  const configured = parseRendererMaxOldSpaceMb(value)
  return configured === undefined ? defaultRendererMaxOldSpaceMb(options) : configured
}

export function rendererJsFlags(maxOldSpaceMb) {
  return maxOldSpaceMb === undefined ? [] : [`--max-old-space-size=${maxOldSpaceMb}`]
}