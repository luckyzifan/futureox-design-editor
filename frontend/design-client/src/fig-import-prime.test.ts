import { afterEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { primeFigImporter, consumeFigImporter } from './fig-import-prime'

const spies = vi.hoisted(() => ({ share: true }))
vi.mock('./kernel/module', async importOriginal => ({
  ...await importOriginal<typeof import('./kernel/module')>(),
  kernelModuleShareDescriptor: () => ({})
}))
vi.mock('./kernel/module-sharing', async importOriginal => ({
  ...await importOriginal<typeof import('./kernel/module-sharing')>(),
  admissibleSharedKernelModule: () => spies.share ? {} : undefined,
  postKernelModuleShare: () => true
}))

class Importer {
  static instances: Importer[] = []
  postMessage = vi.fn()
  terminate = vi.fn()
  constructor() { Importer.instances.push(this) }
}
function start() {
  vi.useFakeTimers()
  installTestGlobals({Worker: Importer, navigator: {hardwareConcurrency: 6}})
  const controller = new AbortController(), file = {} as File
  const stop = primeFigImporter(file, controller.signal)
  return {controller, file, stop, worker:Importer.instances.at(-1)}
}
afterEach(() => {
  spies.share = true
  Importer.instances = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
test('priming carries the host budget and no document data, and can be adopted exactly once', () => {
  const {controller,file,stop,worker} = start()
  expect(Object.keys(worker?.postMessage.mock.calls[0][0]).sort()).toEqual(['command','memoryBytes'])
  const job = {file,format:'fig',prepareRuntime:{}}
  expect(consumeFigImporter(controller.signal,job)).toBe(worker)
  expect(consumeFigImporter(controller.signal,job)).toBeUndefined()
  controller.abort()
  stop?.()
  expect(worker?.terminate).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
test.each(['abort','timeout','mismatch','replacement','loadFailure'])('the original owner retires on %s', mode => {
  const {controller,file,stop,worker} = start()
  if (mode === 'abort') controller.abort()
  if (mode === 'timeout') vi.advanceTimersByTime(15000)
  if (mode === 'mismatch') expect(consumeFigImporter(controller.signal,{file:{},format:'fig',prepareRuntime:{}})).toBeUndefined()
  if (mode === 'replacement') {
    const next = primeFigImporter(file, controller.signal)
    stop?.()
    expect(Importer.instances.at(-1)?.terminate).not.toHaveBeenCalled()
    next?.()
  }
  if (mode === 'loadFailure') (worker as unknown as Worker).onerror?.(new Event('error'))
  expect(worker?.terminate).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
test('unproven WASM is never warmed speculatively', () => {
  spies.share = false
  expect(start().stop).toBeUndefined()
  expect(Importer.instances).toHaveLength(0)
})
