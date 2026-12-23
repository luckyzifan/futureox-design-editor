import { expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'
import { deviceBoundary, finish, nextTurn, type Boundary } from './fresh-initialize-boundary'

/** Wrap the harness adapter boundary so every requestAdapter/requestDevice call
 * records its exact arguments while the rest of the fresh-initialization path
 * stays untouched. The presentation branch reads adapter.info/limits, which
 * the base harness adapter omits. */
function captureAdapterRequests(options: { displayLimit?: number; omitInfo?: boolean } = {}) {
  const gpu = (navigator as unknown as { gpu: { requestAdapter: (options: unknown) => Promise<Record<string, unknown>> } }).gpu
  const requests: unknown[] = []
  const deviceRequests: unknown[] = []
  let call = 0
  vi.stubGlobal('navigator', { gpu: {
    ...gpu,
    requestAdapter: async (requestOptions: unknown) => {
      requests.push(requestOptions)
      const base = await gpu.requestAdapter(requestOptions)
      const original = base.requestDevice as (descriptor?: unknown) => Promise<unknown>
      const adapter: Record<string, unknown> = {
        ...base,
        requestDevice: async (descriptor?: unknown) => {
          deviceRequests.push(descriptor)
          return original(descriptor)
        },
      }
      if (!options.omitInfo) adapter.info = { isFallbackAdapter: false }
      if (call++ === 1 && options.displayLimit !== undefined) adapter.limits = { maxTextureDimension2D: options.displayLimit }
      return adapter
    },
  } })
  return { requests, deviceRequests }
}

async function createWithPreference(boundary: Boundary, preference?: 'integrated' | 'discrete') {
  let settled = false
  const pending = WebGpuDriver.create(true, false, true, false, false, undefined, preference).then(
    value => {
      settled = true
      return { ok: true as const, value }
    },
    error => {
      settled = true
      return { ok: false as const, error }
    },
  )
  for (let turns = 0; turns < 32 && !settled; turns++) await nextTurn()
  boundary.fulfillFence()
  for (let turns = 0; turns < 32 && !settled; turns++) await nextTurn()
  const outcome = await pending
  expect(outcome.ok, 'ADAPTER_PREFERENCE_CREATE_MUST_SUCCEED').toBe(true)
  return outcome
}

test('an unnamed host requests its adapter without any power preference', async () => {
  const boundary = deviceBoundary('off', false)
  const { requests } = captureAdapterRequests()
  try {
    const outcome = await createWithPreference(boundary)
    expect(requests, 'AUTO_MUST_SEND_NO_POWER_PREFERENCE').toEqual([undefined])
    expect(outcome.ok && outcome.value.gpuAdapterPreference).toBeUndefined()
  } finally { await finish(boundary) }
})

test('a discrete host maps the renderer and presentation adapters to high-performance', async () => {
  vi.stubEnv('VITE_DESIGN_SEPARATE_PRESENT_DEVICE', '1')
  const boundary = deviceBoundary('off', false)
  const { requests } = captureAdapterRequests()
  try {
    await createWithPreference(boundary, 'discrete')
    expect(requests, 'DISCRETE_MUST_REQUEST_HIGH_PERFORMANCE_TWICE')
      .toEqual([{ powerPreference: 'high-performance' }, { powerPreference: 'high-performance' }])
  } finally { await finish(boundary) }
})

test('an integrated host maps the renderer and presentation adapters to low-power', async () => {
  vi.stubEnv('VITE_DESIGN_SEPARATE_PRESENT_DEVICE', '1')
  const boundary = deviceBoundary('off', false)
  const { requests } = captureAdapterRequests()
  try {
    await createWithPreference(boundary, 'integrated')
    expect(requests, 'INTEGRATED_MUST_REQUEST_LOW_POWER_TWICE')
      .toEqual([{ powerPreference: 'low-power' }, { powerPreference: 'low-power' }])
  } finally { await finish(boundary) }
})

test('without the presentation opt-in a discrete host requests exactly one adapter', async () => {
  const boundary = deviceBoundary('off', false)
  const { requests } = captureAdapterRequests()
  try {
    await createWithPreference(boundary, 'discrete')
    expect(requests, 'DEFAULT_MUST_REQUEST_ONE_ADAPTER').toEqual([{ powerPreference: 'high-performance' }])
  } finally { await finish(boundary) }
})

test('separate presentation device clamps required texture limits to its own adapter', async () => {
  vi.stubEnv('VITE_DESIGN_SEPARATE_PRESENT_DEVICE', '1')
  const boundary = deviceBoundary('off', false)
  const { deviceRequests } = captureAdapterRequests({ displayLimit: 12288 })
  try {
    await createWithPreference(boundary, 'discrete')
    expect(deviceRequests[1]).toEqual({ requiredLimits: { maxTextureDimension2D: 12288 } })
  } finally { await finish(boundary) }
})

test('separate presentation device omits baseline texture limits and tolerates missing adapter info', async () => {
  vi.stubEnv('VITE_DESIGN_SEPARATE_PRESENT_DEVICE', '1')
  const boundary = deviceBoundary('off', false)
  const { deviceRequests } = captureAdapterRequests({ displayLimit: 8192, omitInfo: true })
  try {
    await createWithPreference(boundary, 'discrete')
    expect(deviceRequests[1]).toBeUndefined()
  } finally { await finish(boundary) }
})

test('rejects a software fallback primary WebGPU adapter immediately without requesting a device', async () => {
  const boundary = deviceBoundary('off', false)
  const requestDevice = vi.fn()
  vi.stubGlobal('navigator', {
    gpu: {
      requestAdapter: async () => ({
        info: { isFallbackAdapter: true, description: 'Google SwiftShader' },
        features: new Set(),
        limits: {},
        requestDevice,
      }),
    },
  })
  try {
    await expect(WebGpuDriver.create(true, false, true, false, false)).rejects.toThrow(
      /GPU_UNAVAILABLE:.*fallback adapter rejected/,
    )
    expect(requestDevice).not.toHaveBeenCalled()
  } finally {
    await finish(boundary)
  }
})
