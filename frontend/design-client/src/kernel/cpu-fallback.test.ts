import { afterEach, expect, test } from 'vitest'
import {
  GPU_CONTENTION_FALLBACK_MESSAGE,
  isSessionGpuUnavailable,
  markSessionGpuUnavailable,
  resetSessionGpuUnavailableForTests,
  shouldAllowTransientDeviceRecovery,
  shouldUseExactCpuFallback,
} from './cpu-fallback'

afterEach(() => resetSessionGpuUnavailableForTests())

test.each(['auto', 'webgpu', 'webgl2'] as const)('%s application surface recovers exact CPU on unavailable or lost GPU', backend => {
  for (const error of [
    '浏览器未提供 WebGPU',
    '没有可用的 WebGPU 适配器',
    'GPU_UNAVAILABLE: NotSupportedError',
    'WebGPU Canvas 不可用',
    'WebGPU 设备已丢失',
    'GPU device lost',
    'WebGL2 context lost',
    'GPUOutOfMemoryError: out of memory',
    'GPUInternalError: driver reset',
    'SHADER_COMPILE failed',
    'GPU 画布程序准备超时',
    'GPU 显示队列等待超时',
    GPU_CONTENTION_FALLBACK_MESSAGE,
    'KERNEL_RESET_LOOP',
    '渲染线程连续异常重置，已停止自动重启，请重新加载页面',
  ])
    expect(shouldUseExactCpuFallback(backend, new Error(error))).toBe(true)
  expect(shouldUseExactCpuFallback(backend, Object.assign(new Error('loop'), { code: 'KERNEL_RESET_LOOP' }))).toBe(true)
})
test('cancellation, invalid input, CPU failure and unrelated errors never start fallback', () => {
  for (const error of ['PREVIEW_CANCELLED: device lost', 'AbortError: GPU_UNAVAILABLE:', 'Invalid tile request device lost', 'invalid document', 'GPU texture feedback loop'])
    expect(shouldUseExactCpuFallback('webgpu', error)).toBe(false)
  expect(shouldUseExactCpuFallback('cpu', 'GPU device lost')).toBe(false)
  expect(shouldUseExactCpuFallback('webgpu', 'PREVIEW_CPU_FALLBACK: budget')).toBe(false)
  expect(shouldUseExactCpuFallback('auto', 'PREVIEW_CPU_FALLBACK: budget')).toBe(true)
})

test('transient device loss permits one bounded recovery attempt per 30s window before latching CPU', () => {
  const state = { count: 0, since: 0 }
  expect(shouldAllowTransientDeviceRecovery(state, 'webgpu', new Error('WebGPU 设备已丢失'), 1000)).toBe(true)
  // Second loss within 30s refuses retry so surface latches exact CPU immediately.
  expect(shouldAllowTransientDeviceRecovery(state, 'webgpu', new Error('GPU device lost'), 5000)).toBe(false)
  // Permanent/OOM/unavailable errors never retry.
  expect(shouldAllowTransientDeviceRecovery({ count: 0, since: 0 }, 'webgpu', new Error('GPU_UNAVAILABLE: none'), 1000)).toBe(false)
  expect(shouldAllowTransientDeviceRecovery({ count: 0, since: 0 }, 'webgpu', new Error('GPUOutOfMemoryError: device lost'), 1000)).toBe(false)
  // Once host latches session GPU unavailable, transient retry is disabled.
  markSessionGpuUnavailable()
  expect(isSessionGpuUnavailable()).toBe(true)
  expect(shouldAllowTransientDeviceRecovery({ count: 0, since: 0 }, 'webgpu', new Error('GPU device lost'), 50_000)).toBe(false)
})
