import type { RenderBackend } from './render-policy'

/** Process-scoped monotonic latch set when the trusted desktop host reports
 * repeated GPU process crashes (never widens GPU access; strictly narrows). */
let sessionGpuUnavailable = false

export function markSessionGpuUnavailable(): void {
  sessionGpuUnavailable = true
}

export function isSessionGpuUnavailable(): boolean {
  return sessionGpuUnavailable
}

/** Test-only reset for isolated unit tests. */
export function resetSessionGpuUnavailableForTests(): void {
  sessionGpuUnavailable = false
}

const TRANSIENT_DEVICE_LOST = /device lost|has been lost|设备已丢失|上下文已丢失/i
/** Host-owned narrowing policy for auxiliary preview surfaces: when the page GPU
 * holder budget is full, they take the exact CPU reference path immediately
 * instead of waiting in the FIFO queue behind primary canvases. */
export const GPU_CONTENTION_FALLBACK_MESSAGE = 'GPU 显示队列繁忙，已切换精确 CPU 渲染'
const PERMANENT_GPU_LOSS = /GPU_UNAVAILABLE:|recovery failed|KERNEL_RESET_LOOP|渲染线程连续异常重置|PREVIEW_CPU_FALLBACK:|Out of memory|GPUOutOfMemoryError|GPUInternalError/i
const FALLBACK_ERROR_PATTERN = new RegExp(
  [
    'GPU_UNAVAILABLE:',
    '浏览器未提供 WebGPU',
    '没有可用的 WebGPU 适配器',
    'WebGPU Canvas 不可用',
    'device lost',
    'has been lost',
    '设备已丢失',
    '上下文已丢失',
    'WebGL2? (?:context|上下文) (?:lost|unavailable|不可用|已丢失)',
    'Out of memory',
    'GPUOutOfMemoryError',
    'GPUInternalError',
    'SHADER_COMPILE',
    'shader module',
    'dynamic uniform',
    'GPU 画布程序准备超时',
    '画布瓦片预览超时',
    '画布预览超时',
    'GPU 显示队列等待超时',
    'GPU 显示队列繁忙',
    'KERNEL_RESET_LOOP',
    '渲染线程连续异常重置',
  ].join('|'),
  'i',
)

export function isTransientDeviceLostError(error: unknown): boolean {
  const message = String(error)
  if (/PREVIEW_CANCELLED|AbortError|Invalid tile request/.test(message)) return false
  return TRANSIENT_DEVICE_LOST.test(message) && !PERMANENT_GPU_LOSS.test(message)
}

export type TransientDeviceRecoveryState = { count: number; since: number }
const TRANSIENT_RECOVERY_WINDOW_MS = 30_000

/** Allow one bounded in-place GPU device recovery attempt within a 30s window
 * on a single transient device loss (e.g. macOS sleep/wake or single Win TDR)
 * before latching permanent exact CPU fallback. */
export function shouldAllowTransientDeviceRecovery(
  state: TransientDeviceRecoveryState,
  backend: RenderBackend,
  error: unknown,
  now = Date.now(),
): boolean {
  if (backend !== 'webgpu' || sessionGpuUnavailable || !isTransientDeviceLostError(error)) return false
  if (state.count > 0 && now - state.since <= TRANSIENT_RECOVERY_WINDOW_MS) {
    state.count++
    return false
  }
  state.count = 1
  state.since = now
  return true
}

/** Application surface recovery only. Explicit worker/reference GPU requests
 * remain strict. A new ReferenceSurface owns a fresh CPU worker and canvases;
 * a transferred resident WebGPU canvas is never reused for Canvas2D.
 * Do not turn invalid scenes, cancellations or generic renderer bugs into
 * apparently successful fallback. Surface owns a one-way, exact-frame handoff. */
export function shouldUseExactCpuFallback(backend: RenderBackend, error: unknown): boolean {
  if (backend === 'cpu') return false
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : ''
  if (code === 'KERNEL_RESET_LOOP') return true
  const message = String(error)
  if (/PREVIEW_CANCELLED|AbortError|Invalid tile request/.test(message)) return false
  if (backend === 'auto' && message.includes('PREVIEW_CPU_FALLBACK:')) return true
  return FALLBACK_ERROR_PATTERN.test(message)
}
