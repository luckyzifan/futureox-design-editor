import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import {
  MAX_GPU_COLD_START_FALLBACK_MS, MIN_GPU_COLD_START_FALLBACK_MS, PREVIEW_SILENCE_MS, gpuColdStartFallbackMs, gpuColdStartPrograms, gpuColdStartReference, previewSilenceMs,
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
  const commands = source.slice(source.indexOf("if (request.command === 'warm-canvas-preparation')"), source.indexOf("if (request.command === 'park-gpu')"))
  expect(commands).toContain('createGpu(')
  expect(commands).not.toContain('announceGpuBuild')
  // Only the request id and a counter leave the worker.
  expect(source).toContain("if (diagnosticRequestId) self.postMessage({ id: diagnosticRequestId, gpuBuild: ++gpuBuildSequence })")
})

// The worker stub never answers on its own. Each case drives the messages the
// real worker posts around GPU program construction and reads only the reset.
// A reset gives up a worker that announced GPU program construction instead of
// ending it: the worker is asked to end itself (`quiesce`), the client closing
// does not end it either, and only the deadline of a worker that never settles
// does. A worker that made no such announcement is ended at the reset.
async function launch(gpuColdStartFallbackMs?: unknown) {
  vi.resetModules()
  WorkerStub.instances = []
  vi.stubGlobal('Worker', WorkerStub)
  vi.stubGlobal('window', { coreDesktop: { renderPolicy: { cpuOnly: false }, ...(gpuColdStartFallbackMs === undefined ? {} : { gpuColdStartFallbackMs }) } })
  return (await import('./client')).KernelClient
}
const preview = () =>
  ({ pageId: blank().pages[0].id, width: 20, height: 20, view: { x: 0, y: 0, zoom: 1 }, transparent: false, grid: false, tileViewport: [] })
const timesGivenUp = (worker: WorkerStub) => worker.messages.filter(message => message.command === 'quiesce').length

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test('a preview still constructing GPU programs is reset at the launch budget, not the silence bound', async () => {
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
    // A worker that was building programs is not ended while they can still run.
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

test('a host without a launch budget ignores a build announcement entirely', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
    // The request's own 30-second bound answers, never re-armed by the announcement.
    const rejected = expect(pending).rejects.toThrow('画布预览超时')
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 1)
    expect(timesGivenUp(worker)).toBe(0)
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
    worker.onmessage?.({ data: { id: worker.messages[0].id, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    expect(timesGivenUp(worker)).toBe(0)
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 8000)
    await rejected
  } finally { client.dispose() }
})

test('the first proof of constructed programs restores the ordinary silence bound', async () => {
  vi.useFakeTimers()
  const KernelClient = await launch(8000), client = new KernelClient(), worker = WorkerStub.instances[0]
  try {
    const pending = client.render(blank(), preview(), false, 'cpu')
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
    worker.onmessage?.({ data: { id: worker.messages[0].id + 1, gpuBuild: 1 } })
    await vi.advanceTimersByTimeAsync(8000)
    expect(timesGivenUp(worker)).toBe(0)
    await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 8000)
    await rejected
  } finally { client.dispose() }
})
