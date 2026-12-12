import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import {
  MAX_GPU_COLD_START_FALLBACK_MS, MIN_GPU_COLD_START_FALLBACK_MS, PREVIEW_SILENCE_MS, gpuColdStartFallbackMs, previewSilenceMs,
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
  const commands = source.slice(source.indexOf("if (request.command === 'warm-canvas-preparation')"), source.indexOf("if (request.command === 'park-gpu')"))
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

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test('a preview still constructing GPU programs is reset at the launch budget, not the silence bound', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('GPU 画布程序准备超时')
    const stop = vi.spyOn(worker, 'terminate')
    await vi.advanceTimersByTimeAsync(20000)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(7999)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(stop).toHaveBeenCalledTimes(1)
  } finally { client.dispose() }
})

test('the ordinary 30-second silence bound stays in force without a build announcement', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const rejected = expect(pending).rejects.toThrow('画布预览超时')
    await vi.advanceTimersByTimeAsync(29999)
    expect(WorkerStub.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    await rejected
  } finally { client.dispose() }
})

test('a host without a launch budget ignores a build announcement entirely', async () => {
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
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rejected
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
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 8000)
    await rejected
  } finally { client.dispose() }
})

test('the first proof of constructed programs restores the ordinary silence bound', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    const stop = vi.spyOn(worker, 'terminate')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(6000)
    worker.onmessage?.({ data: { id: worker.messages[0].id, workProgress: 1, workStage: 1 } })
    const rejected = expect(pending).rejects.toThrow('画布瓦片预览超时')
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 1)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stop).toHaveBeenCalledTimes(1)
    await rejected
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
    const stop = vi.spyOn(worker, 'terminate')
    await waitForPosted(worker)
    worker.onmessage?.({ data: { id: worker.messages[0].id + 1, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 8000)
    await rejected
  } finally { client.dispose() }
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
