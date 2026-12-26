import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import {
  MAX_GPU_COLD_START_FALLBACK_MS, MAX_GPU_COLD_START_HOLD_MS, MIN_GPU_COLD_START_FALLBACK_MS, MIN_GPU_COLD_START_HOLD_MS, PREVIEW_SILENCE_MS, gpuColdStartFallbackMs, gpuColdStartHoldMs, gpuColdStartPrograms, gpuColdStartReference, previewSilenceMs,
} from './gpu-cold-start'
import { renderFailureFields } from './render-failure-telemetry'
import { blank } from '../model'

class WorkerStub {
  static instances: WorkerStub[] = []
  messages: { id: number; command?: string }[] = []
  onmessage?: (event: { data: unknown }) => void
  onerror?: unknown
  constructor() { WorkerStub.instances.push(this) }
  postMessage(value: { id: number; command?: string }) { this.messages.push(value) }
  terminate() {}
}

test('the cold-start budget is launch policy from the bridge alone', () => {
  expect(gpuColdStartFallbackMs(undefined)).toBeUndefined()
  expect(gpuColdStartFallbackMs({})).toBeUndefined()
  for (const value of [8000, MIN_GPU_COLD_START_FALLBACK_MS, MAX_GPU_COLD_START_FALLBACK_MS])
    expect(gpuColdStartFallbackMs({ gpuColdStartFallbackMs: value })).toBe(value)
  // A malformed value keeps the ordinary silence bound. Nothing coerces or clamps.
  for (const value of [undefined, null, '8000', 0, 999, 29001, 8000.5, NaN, Infinity, true, {}, []])
    expect(gpuColdStartFallbackMs({ gpuColdStartFallbackMs: value })).toBeUndefined()
})

test('the CPU picture first is launch policy from the bridge alone', () => {
  expect(gpuColdStartReference(undefined)).toBe(false)
  expect(gpuColdStartReference({})).toBe(false)
  expect(gpuColdStartReference({ gpuColdStartReference: true })).toBe(true)
  // A malformed value keeps the GPU as the only display. Nothing coerces.
  for (const value of [undefined, null, 'true', 'on', 1, {}, []])
    expect(gpuColdStartReference({ gpuColdStartReference: value })).toBe(false)
  // No other bridge field, and no document field, allows it.
  const elsewhere = { renderPolicy: { gpuColdStartReference: true }, gpuColdStartFallbackMs: 8000 } as unknown as { gpuColdStartReference?: unknown }
  expect(gpuColdStartReference(elsewhere)).toBe(false)
  expect(gpuColdStartReference({ gpuColdStartReference: elsewhere })).toBe(false)
})

test('the cold-start program policy comes from the bridge alone and stays off by default', () => {
  expect(gpuColdStartPrograms(undefined)).toBe(false)
  expect(gpuColdStartPrograms({})).toBe(false)
  expect(gpuColdStartPrograms({ gpuColdStartPrograms: true })).toBe(true)
  for (const value of [undefined, null, 'true', 'on', 1, {}, []])
    expect(gpuColdStartPrograms({ gpuColdStartPrograms: value })).toBe(false)
})

test('only a preview constructing its GPU programs waits for the cold-start budget', () => {
  expect(previewSilenceMs({}, undefined)).toBe(PREVIEW_SILENCE_MS)
  expect(previewSilenceMs({ gpuBuild: 1 }, undefined)).toBe(PREVIEW_SILENCE_MS)
  expect(previewSilenceMs({}, 8000)).toBe(PREVIEW_SILENCE_MS)
  expect(previewSilenceMs({ gpuBuild: 1 }, 8000)).toBe(8000)
  // The first compiled region, submitted work or tile ends the build phase.
  expect(previewSilenceMs({ gpuBuild: undefined }, 8000)).toBe(PREVIEW_SILENCE_MS)
})

test('the cold-start timeout keeps a content-free code distinct from the silence watchdog', () => {
  expect(renderFailureFields(new Error('GPU 画布程序准备超时，请重试'))).toMatchObject({ failureCategory: 3, failureCode: 146 })
  expect(renderFailureFields(new Error('画布瓦片预览超时，请重试'))).toMatchObject({ failureCategory: 3, failureCode: 137 })
  expect(renderFailureFields(new Error('GPU 画布程序准备超时，请重试'))).not.toHaveProperty('failureCode', 137)
})

test('the worker announces GPU program construction before every preview device creation', () => {
  const source = readFileSync(new URL('./render-worker.ts', import.meta.url), 'utf8')
  const preview = source.slice(source.indexOf('let preference:'))
  const creations = [...preview.matchAll(/gpu = await createGpu\(/g)]
  expect(creations).toHaveLength(3)
  for (const { index } of creations) expect(preview.slice(index - 40, index)).toMatch(/announceGpuBuild\(\)\s+$/)
  // Optional warm-up and source-display commands are not previews: no launch budget applies to them.
  const warm = source.indexOf("if (request.command === 'warm-canvas-preparation' || request.command === 'prepare-source-display')")
  const park = source.indexOf("if (request.command === 'park-gpu')", warm)
  expect(warm).toBeGreaterThan(0)
  expect(park).toBeGreaterThan(warm)
  const commands = source.slice(warm, park)
  expect(commands).toContain("const canvas = request.command === 'warm-canvas-preparation'")
  const cold = commands.slice(commands.indexOf('if (canvas && coldStartProgramsEnabled())'), commands.indexOf('if (!gpu && preparation'))
  expect(cold).toContain("allowsResidentSdr(executionPolicy)) await engine(lanes.get('canvas'))")
  expect(cold).toContain('self.postMessage({ id: request.id }); return')
  expect(cold).not.toContain('createGpu(')
  expect(commands).toContain('createGpu(')
  expect(commands).not.toContain('announceGpuBuild')
  // Only the request id and a counter leave the worker.
  expect(source).toContain("if (diagnosticRequestId) self.postMessage({ id: diagnosticRequestId, gpuBuild: ++gpuBuildSequence })")
})

// The worker stub never answers on its own. Each case drives the messages the
// real worker posts around GPU program construction and reads only the reset.
async function launch(gpuColdStartFallbackMs?: unknown, extraHost: Record<string, unknown> = {}) {
  vi.resetModules()
  WorkerStub.instances = []
  vi.stubGlobal('Worker', WorkerStub)
  vi.stubGlobal('window', {
    coreDesktop: {
      renderPolicy: { cpuOnly: false },
      ...(gpuColdStartFallbackMs === undefined ? {} : { gpuColdStartFallbackMs }),
      ...extraHost,
    },
  })
  return (await import('./client')).KernelClient
}
async function waitForPosted(worker: WorkerStub) {
  for (let i = 0; i < 8 && worker.messages.length === 0; i++) await Promise.resolve()
}
const preview = () =>
  ({ pageId: blank().pages[0].id, width: 20, height: 20, view: { x: 0, y: 0, zoom: 1 }, transparent: false, grid: false, tileViewport: [] })
const timesGivenUp = (worker: WorkerStub) => worker.messages.filter(message => message.command === 'quiesce').length

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test('a preview still constructing GPU programs is reset at the launch budget and quiesces instead of hard-terminating', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  const stop = vi.spyOn(worker, 'terminate')
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('GPU 画布程序准备超时')
    await vi.advanceTimersByTimeAsync(20000)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(7999)
    expect(timesGivenUp(worker)).toBe(0)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(timesGivenUp(worker)).toBe(1)
    // A worker that was building programs is not ended while they can still run,
    // even after the GPU surface unmounts and disposes its client.
    expect(stop).not.toHaveBeenCalled()
  } finally { client.dispose() }
  expect(stop).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(180_000)
  expect(stop).toHaveBeenCalledTimes(1)
})

test('the ordinary 30-second silence bound stays in force without a build announcement', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  const stop = vi.spyOn(worker, 'terminate')
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('画布预览超时')
    await vi.advanceTimersByTimeAsync(29999)
    expect(WorkerStub.instances).toHaveLength(1)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    // No GPU program was ever announced for this worker: it is ended at once.
    expect(timesGivenUp(worker)).toBe(0)
    expect(stop).toHaveBeenCalledTimes(1)
  } finally { client.dispose() }
})

test('a host without a launch budget ignores a build announcement and terminates immediately (macOS/Linux negative control)', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    // The request's own 30-second bound answers, never re-armed by the announcement.
    const rejected = expect(pending).rejects.toThrow('画布预览超时')
    const stop = vi.spyOn(worker, 'terminate')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 1)
    expect(timesGivenUp(worker)).toBe(0)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(timesGivenUp(worker)).toBe(0)
    expect(stop).toHaveBeenCalledTimes(1)
  } finally { client.dispose() }
})

test('a malformed launch budget ignores a build announcement entirely', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch('8000'), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('画布预览超时')
    const stop = vi.spyOn(worker, 'terminate')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    expect(timesGivenUp(worker)).toBe(0)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 8000)
    await rejected
    expect(stop).toHaveBeenCalledTimes(1)
  } finally { client.dispose() }
})

test('the first proof of constructed programs restores the ordinary silence bound', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(6000)
    worker.onmessage?.({ data: { id: worker.messages[0].id, workProgress: 1, workStage: 1 } })
    const rejected = expect(pending).rejects.toThrow('画布瓦片预览超时')
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 1)
    expect(timesGivenUp(worker)).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(timesGivenUp(worker)).toBe(1)
  } finally { client.dispose() }
})

test('duplicate or stale build announcements never renew the cold-start budget', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('GPU 画布程序准备超时')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 2 } })
    await vi.advanceTimersByTimeAsync(6000)
    for (const gpuBuild of [2, 1, 0, NaN, '3'])
      worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild } })
    await vi.advanceTimersByTimeAsync(2000)
    await rejected
  } finally { client.dispose() }
})

test('a build announcement for an unknown request changes nothing', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('画布预览超时')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id + 1, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    expect(timesGivenUp(worker)).toBe(0)
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 8000)
    await rejected
  } finally { client.dispose() }
})

test('cold-start quiesce lets a replacement exact CPU worker serve immediately without waiting for retired GPU builds', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartPrograms: true })
  const gpuClient = new KernelClient(), cpuClient = new KernelClient()
  const [gpuWorker, cpuWorker] = WorkerStub.instances
  const gpuStop = vi.spyOn(gpuWorker, 'terminate')
  try {
    const gpuPending = gpuClient.render(blank(), preview(), false, 'webgpu')
    const gpuRejected = expect(gpuPending).rejects.toThrow('GPU 画布程序准备超时')
    await waitForPosted(gpuWorker)
    expect((gpuWorker.messages[0] as { coldStartPrograms?: boolean }).coldStartPrograms).toBe(true)
    gpuWorker.onmessage?.({ data: { id: gpuWorker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    await gpuRejected
    expect(gpuWorker.messages.at(-1)).toEqual({ command: 'quiesce' })
    expect(gpuStop).not.toHaveBeenCalled()
    // Disposing the retired GPU surface does not hard-terminate the quiescing worker.
    gpuClient.dispose()
    expect(gpuStop).not.toHaveBeenCalled()
    // Meanwhile the replacement exact CPU client submits and resolves immediately.
    const cpuPending = cpuClient.render(blank(), preview(), false, 'cpu')
    await waitForPosted(cpuWorker)
    expect(cpuWorker.messages).toHaveLength(1)
    cpuWorker.onmessage?.({ data: { id: cpuWorker.messages[0].id, backend: 'cpu', buffer: new ArrayBuffer(0), milliseconds: 12 } })
    expect((await cpuPending).backend).toBe('cpu')
    // Once the retired worker finishes builds and acks quiescence, it terminates cleanly.
    gpuWorker.onmessage?.({ data: { quiesced: true } } as MessageEvent)
    expect(gpuStop).toHaveBeenCalledTimes(1)
  } finally {
    gpuClient.dispose()
    cpuClient.dispose()
  }
})

test('opted-in gpuColdStartReference quiesces a compiling worker instead of hard-terminating immediately', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartReference: true }), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('GPU 画布程序准备超时')
    const stop = vi.spyOn(worker, 'terminate')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    await rejected
    // Worker was told to quiesce rather than hard-terminated mid-Dawn-compile.
    expect(worker.messages.at(-1)).toEqual({ command: 'quiesce' })
    expect(stop).not.toHaveBeenCalled()
    // Once the worker acks quiescence, it terminates cleanly.
    worker.onmessage?.({ data: { quiesced: true } } as MessageEvent)
    expect(stop).toHaveBeenCalledTimes(1)
  } finally { client.dispose() }
})

test('a quiescing worker owns its GPU permit until termination', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartReference: true })
  const clients = [new KernelClient(), new KernelClient(), new KernelClient()]
  const [retiring, active, waiting] = WorkerStub.instances
  const render = (client: InstanceType<typeof KernelClient>) => client.render(blank(), preview(), false, 'webgpu').catch(error => error)
  const timeout = render(clients[0])
  void render(clients[1])
  try {
    await waitForPosted(retiring)
    await waitForPosted(active)
    expect(retiring.messages).toHaveLength(1)
    expect(active.messages).toHaveLength(1)
    void render(clients[2])
    const terminated = vi.spyOn(retiring, 'terminate')
    retiring.onmessage?.({ data: { id: retiring.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    expect(retiring.messages.at(-1)).toEqual({ command: 'quiesce' })
    expect(await timeout).toEqual(new Error('GPU 画布程序准备超时，请重试'))
    expect(terminated).not.toHaveBeenCalled()
    expect(waiting.messages).toHaveLength(0)

    retiring.onmessage?.({ data: { quiesced: true } } as MessageEvent)
    await waitForPosted(waiting)
    expect(terminated).toHaveBeenCalledOnce()
    expect(waiting.messages).not.toHaveLength(0)
  } finally {
    for (const client of clients) client.dispose()
  }
})

test('the build hold is launch policy from the bridge alone', () => {
  expect(gpuColdStartHoldMs(undefined)).toBeUndefined()
  expect(gpuColdStartHoldMs({})).toBeUndefined()
  for (const value of [120000, MIN_GPU_COLD_START_HOLD_MS, MAX_GPU_COLD_START_HOLD_MS])
    expect(gpuColdStartHoldMs({ gpuColdStartHoldMs: value })).toBe(value)
  // A malformed value keeps the launch budget as the only bound. Nothing coerces or clamps.
  for (const value of [undefined, null, '120000', 0, 999, 180001, 1000.5, NaN, Infinity, true, {}, []])
    expect(gpuColdStartHoldMs({ gpuColdStartHoldMs: value })).toBeUndefined()
  // No other bridge field, and no document field, allows it.
  const elsewhere = { renderPolicy: { gpuColdStartHoldMs: 120000 }, gpuColdStartFallbackMs: 8000 } as unknown as { gpuColdStartHoldMs?: unknown }
  expect(gpuColdStartHoldMs(elsewhere)).toBeUndefined()
  expect(gpuColdStartHoldMs({ gpuColdStartHoldMs: elsewhere })).toBeUndefined()
})

test('the worker pins the launch hold from the request flag, as it does the program policy', () => {
  const source = readFileSync(new URL('./render-worker.ts', import.meta.url), 'utf8')
  expect(source).toContain("if (request.coldStartHold === true) enableColdStartHold(() => diagnosticRequestId, request.coldStartFallbackMs)")
})

test('only a host with the launch hold asks the worker for build pulses', async () => {
  vi.useFakeTimers()
  const Held = await launch(8000, { gpuColdStartHoldMs: 120000 })
  const held = new Held(), worker = WorkerStub.instances[0]
  try {
    void held.render(blank(), preview(), false, 'webgpu').catch(() => {})
    await waitForPosted(worker)
    expect(worker.messages[0]).toMatchObject({ coldStartHold: true, coldStartFallbackMs: 8000 })
  } finally { held.dispose() }
  // A host without the hold forwards nothing, so its worker stays silent as before.
  const Plain = await launch(8000)
  const plain = new Plain(), plainWorker = WorkerStub.instances[0]
  try {
    void plain.render(blank(), preview(), false, 'webgpu').catch(() => {})
    await waitForPosted(plainWorker)
    expect(Object.hasOwn(plainWorker.messages[0], 'coldStartHold')).toBe(false)
    expect(Object.hasOwn(plainWorker.messages[0], 'coldStartFallbackMs')).toBe(false)
  } finally { plain.dispose() }
})

test('a legal short fallback budget reaches the worker and stays alive through adaptive pulses', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(MIN_GPU_COLD_START_FALLBACK_MS, { gpuColdStartHoldMs: 120000 })
  const client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'webgpu')
    await waitForPosted(worker)
    expect(worker.messages[0]).toMatchObject({ coldStartHold: true, coldStartFallbackMs: MIN_GPU_COLD_START_FALLBACK_MS })
    const id = worker.messages[0].id
    worker.onmessage?.({ data: { id, gpuBuild: 1 } })
    for (let pulse = 1; pulse <= 4; pulse++) {
      await vi.advanceTimersByTimeAsync(500)
      worker.onmessage?.({ data: { id, gpuBuildPulse: pulse } })
      expect(timesGivenUp(worker)).toBe(0)
    }
    worker.onmessage?.({ data: { id, backend: 'gpu', buffer: new ArrayBuffer(0), milliseconds: 1 } })
    expect((await pending).backend).toBe('gpu')
  } finally { client.dispose() }
})

test('under the launch hold a compiling worker keeps its GPU attempt far past the budget until its first frame', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartHoldMs: 120000 }), client = new KernelClient(), worker = WorkerStub.instances[0]
  const stop = vi.spyOn(worker, 'terminate')
  try {
    const pending = client.render(blank(), preview(), false, 'webgpu')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    // 36 seconds in, and every pulse says the programs are still compiling.
    for (let pulse = 1; pulse <= 18; pulse++) {
      await vi.advanceTimersByTimeAsync(2000)
      worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuildPulse: pulse } })
    }
    expect(timesGivenUp(worker)).toBe(0)
    expect(stop).not.toHaveBeenCalled()
    // The programs finish and the same request answers with its first GPU frame.
    worker.onmessage?.({ data: { id: worker.messages[0].id, workProgress: 1, workStage: 1 } })
    worker.onmessage?.({ data: { id: worker.messages[0].id, backend: 'gpu', buffer: new ArrayBuffer(0), milliseconds: 20 } })
    expect((await pending).backend).toBe('gpu')
    expect(timesGivenUp(worker)).toBe(0)
  } finally { client.dispose() }
})

test('the launch hold still ends a build that never finishes', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartHoldMs: 20000 }), client = new KernelClient(), worker = WorkerStub.instances[0]
  const stop = vi.spyOn(worker, 'terminate')
  try {
    const pending = client.render(blank(), preview(), false, 'webgpu')
    const rejected = expect(pending).rejects.toThrow('GPU 画布程序准备超时')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    for (let pulse = 1; pulse <= 9; pulse++) {
      await vi.advanceTimersByTimeAsync(2000)
      worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuildPulse: pulse } })
    }
    await vi.advanceTimersByTimeAsync(1999)
    expect(timesGivenUp(worker)).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(timesGivenUp(worker)).toBe(1)
    // A later pulse renews nothing: the worker was asked to quiesce and is not ended at once.
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuildPulse: 10 } })
    await vi.advanceTimersByTimeAsync(8000)
    expect(timesGivenUp(worker)).toBe(1)
    expect(worker.messages.at(-1)).toEqual({ command: 'quiesce' })
    expect(stop).not.toHaveBeenCalled()
  } finally { client.dispose() }
})

test('without the launch hold build pulses change nothing (negative control)', async () => {
  for (const hold of [undefined, '120000']) {
    vi.useFakeTimers()
    const KernelClient = await launch(8000, { gpuColdStartHoldMs: hold })
    const client = new KernelClient(), worker = WorkerStub.instances[0]
    try {
      const pending = client.render(blank(), preview(), false, 'webgpu')
      const rejected = expect(pending).rejects.toThrow('GPU 画布程序准备超时')
      await waitForPosted(worker)
      worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
      for (const pulse of [1, 2, 3]) {
        await vi.advanceTimersByTimeAsync(2000)
        worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuildPulse: pulse } })
      }
      await vi.advanceTimersByTimeAsync(2000)
      await rejected
      expect(timesGivenUp(worker)).toBe(1)
    } finally { client.dispose() }
  }
})

test('a repeated or malformed pulse is not liveness', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartHoldMs: 120000 }), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'webgpu')
    const rejected = expect(pending).rejects.toThrow('GPU 画布程序准备超时')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(2000)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuildPulse: 1 } })
    for (const stale of [1, 0, NaN, '2', 2.5]) {
      await vi.advanceTimersByTimeAsync(1500)
      worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuildPulse: stale } })
    }
    // 8 seconds after the one real pulse the budget ran out.
    await vi.advanceTimersByTimeAsync(500)
    await rejected
    expect(timesGivenUp(worker)).toBe(1)
  } finally { client.dispose() }
})

test('a pulse without a live owner renews nothing', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartHoldMs: 120000 }), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'webgpu')
    await waitForPosted(worker)
    const rejected = expect(pending).rejects.toThrow('画布预览超时')
    await waitForPosted(worker)
    for (let pulse = 1; pulse <= 15; pulse++) {
      worker.onmessage?.({ data: { id: worker.messages[0].id + 1, gpuBuildPulse: pulse } })
      await vi.advanceTimersByTimeAsync(2000)
    }
    await rejected
    expect(timesGivenUp(worker)).toBe(0)
  } finally { client.dispose() }
})

test('the first proof of constructed programs restores normal silence despite unrelated pulses', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartHoldMs: 20000 }), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'webgpu')
    const rejected = expect(pending).rejects.toThrow('画布瓦片预览超时')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(6000)
    worker.onmessage?.({ data: { id: worker.messages[0].id, workProgress: 1, workStage: 1 } })
    for (let pulse = 1; pulse <= 14; pulse++) {
      worker.onmessage?.({ data: { id: worker.messages[0].id + 1, gpuBuildPulse: pulse } })
      await vi.advanceTimersByTimeAsync(2000)
    }
    await vi.advanceTimersByTimeAsync(1999)
    // The ordinary 30-second silence bound counted from the proof answers at 36 seconds.
    expect(timesGivenUp(worker)).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(timesGivenUp(worker)).toBe(1)
  } finally { client.dispose() }
})

test.each(['finished', 'cancelled'])('a %s preview cannot reset the next request at its former build deadline', async outcome => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartHoldMs: 5000 })
  const client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const first = client.render(blank(), preview(), false, 'webgpu')
    await waitForPosted(worker)
    const id = worker.messages[0].id
    worker.onmessage?.({ data: { id, gpuBuild: 1 } })
    if (outcome === 'cancelled') {
      client.cancelPreview()
      await expect(first).rejects.toThrow()
    } else {
      worker.onmessage?.({ data: { id, backend: 'gpu', buffer: new ArrayBuffer(0), milliseconds: 1 } })
      await first
    }
    const second = client.render(blank(), preview(), false, 'webgpu')
    await vi.advanceTimersByTimeAsync(5001)
    expect(timesGivenUp(worker)).toBe(0)
    const next = worker.messages.at(-1)!.id
    expect(next).not.toBe(id)
    worker.onmessage?.({ data: { id: next, backend: 'gpu', buffer: new ArrayBuffer(0), milliseconds: 1 } })
    expect((await second).backend).toBe('gpu')
  } finally { client.dispose() }
})

test('a late pipeline can keep the same preview alive after device startup', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000, { gpuColdStartHoldMs: 60000 })
  const client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'webgpu')
    await waitForPosted(worker)
    const id = worker.messages[0].id
    worker.onmessage?.({ data: { id, workProgress: 1, workStage: 1 } })
    for (let pulse = 1; pulse <= 16; pulse++) {
      await vi.advanceTimersByTimeAsync(2000)
      worker.onmessage?.({ data: { id, gpuBuildPulse: pulse } })
    }
    worker.onmessage?.({ data: { id, backend: 'gpu', buffer: new ArrayBuffer(0), milliseconds: 1 } })
    expect((await pending).backend).toBe('gpu')
  } finally { client.dispose() }
})
