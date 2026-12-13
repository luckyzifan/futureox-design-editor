import { expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'
import { deviceBoundary, finish, nextTurn, type Boundary } from './fresh-initialize-boundary'

/** Wrap the harness adapter boundary so every requestAdapter call records its
 * exact arguments while the rest of the fresh-initialization boundary stays
 * the untouched production path. The presentation-device branch reads
 * adapter.info, which the base harness adapter omits. */
function captureAdapterRequests() {
  const gpu = (navigator as unknown as { gpu: { requestAdapter: (options: unknown) => Promise<Record<string, unknown>> } }).gpu
  const requests: unknown[] = []
  vi.stubGlobal('navigator', { gpu: {
    ...gpu,
    requestAdapter: async (options: unknown) => {
      requests.push(options)
      return { ...(await gpu.requestAdapter(options)), info: { isFallbackAdapter: false } }
    },
  } })
  return requests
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
  const requests = captureAdapterRequests()
  try {
    const outcome = await createWithPreference(boundary)
    expect(requests, 'AUTO_MUST_SEND_NO_POWER_PREFERENCE').toEqual([undefined])
    expect(outcome.ok && outcome.value.gpuAdapterPreference).toBeUndefined()
  } finally { await finish(boundary) }
})

test('a discrete host maps the renderer and presentation adapters to high-performance', async () => {
  vi.stubEnv('VITE_DESIGN_SEPARATE_PRESENT_DEVICE', '1')
  const boundary = deviceBoundary('off', false)
  const requests = captureAdapterRequests()
  try {
    await createWithPreference(boundary, 'discrete')
    expect(requests, 'DISCRETE_MUST_REQUEST_HIGH_PERFORMANCE_TWICE')
      .toEqual([{ powerPreference: 'high-performance' }, { powerPreference: 'high-performance' }])
  } finally { await finish(boundary) }
})

test('an integrated host maps the renderer and presentation adapters to low-power', async () => {
  vi.stubEnv('VITE_DESIGN_SEPARATE_PRESENT_DEVICE', '1')
  const boundary = deviceBoundary('off', false)
  const requests = captureAdapterRequests()
  try {
    await createWithPreference(boundary, 'integrated')
    expect(requests, 'INTEGRATED_MUST_REQUEST_LOW_POWER_TWICE')
      .toEqual([{ powerPreference: 'low-power' }, { powerPreference: 'low-power' }])
  } finally { await finish(boundary) }
})

test('without the presentation opt-in a discrete host requests exactly one adapter', async () => {
  const boundary = deviceBoundary('off', false)
  const requests = captureAdapterRequests()
  try {
    await createWithPreference(boundary, 'discrete')
    expect(requests, 'DEFAULT_MUST_REQUEST_ONE_ADAPTER').toEqual([{ powerPreference: 'high-performance' }])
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
