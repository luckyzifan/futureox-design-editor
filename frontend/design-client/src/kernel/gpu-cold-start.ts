/** Ordinary preview silence bound. A preview whose worker stays silent this
 * long is reset, which hands an application surface to exact CPU presentation. */
export const PREVIEW_SILENCE_MS = 30000
export const MIN_GPU_COLD_START_FALLBACK_MS = 1000
export const MAX_GPU_COLD_START_FALLBACK_MS = 29000

/** The budget is launch policy. Only the immutable preload bridge supplies it;
 * a malformed value keeps the ordinary silence bound, and neither storage nor
 * a render request can set one. */
export function gpuColdStartFallbackMs(host: { gpuColdStartFallbackMs?: unknown } | undefined): number | undefined {
  const value = host?.gpuColdStartFallbackMs
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= MIN_GPU_COLD_START_FALLBACK_MS && value <= MAX_GPU_COLD_START_FALLBACK_MS ? value : undefined
}

/** Launch policy. Only the immutable preload bridge supplies it: an application
 * canvas may show its exact CPU picture while its first GPU programs compile,
 * and the GPU takes over when its first frame is ready. A malformed value
 * keeps the GPU as the only display; neither storage nor a document nor a
 * render request can allow it, and it never selects the renderer of a
 * request. */
export function gpuColdStartReference(host: { gpuColdStartReference?: unknown } | undefined): boolean {
  return host?.gpuColdStartReference === true
}

/** Launch policy. Only the immutable preload bridge supplies it: the render
 * worker specializes compositor entries, compacts multi-call sampling loops for
 * the HLSL/DXC translator, and lets the first displayed frame run ahead of
 * `exactShadowOver` and `analyticSolidFragment`. Off on macOS/Linux/Web unless
 * explicitly enabled at host launch. */
export function gpuColdStartPrograms(host: { gpuColdStartPrograms?: unknown } | undefined): boolean {
  return host?.gpuColdStartPrograms === true
}

/** Silence bound for one preview. Windows compiles this product's canvas
 * programs for a minute or more on a cold cache, so a preview whose worker has
 * announced GPU program construction waits only for the launch budget. The
 * first compiled region, submitted work or tile proves the programs exist and
 * restores the ordinary bound; pixels are never produced differently. */
export function previewSilenceMs(pending: { gpuBuild?: number }, coldStartFallbackMs: number | undefined): number {
  return coldStartFallbackMs !== undefined && pending.gpuBuild !== undefined ? coldStartFallbackMs : PREVIEW_SILENCE_MS
}
