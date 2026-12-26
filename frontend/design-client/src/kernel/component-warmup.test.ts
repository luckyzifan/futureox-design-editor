import { afterEach, expect, test, vi } from 'vitest'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { blank, node } from '../model'
import { scheduleComponentWarmup } from './component-warmup'

function source() {
  const doc = blank()
  doc.schemaVersion = 21
  const master = node('frame'), child = node('rectangle'), instance = node('frame')
  master.component = { variants: {}, properties: {} }
  master.children.push(child.id)
  instance.instance = { componentId: master.id, propertyValues: {}, overrides: {} }
  doc.pages[0].children.push(master.id, instance.id)
  doc.nodes = Object.fromEntries([master, child, instance].map(item => [item.id, item]))
  return JSON.stringify(doc)
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('multi-turn component admission publishes the same exact expansion as the ordinary entry', async () => {
  vi.useFakeTimers()
  const wire = source(), engine = new VectorEngine(), oracle = new VectorEngine()
  try {
    const publish = vi.fn()
    scheduleComponentWarmup(engine, () => wire, () => true, publish)
    await vi.advanceTimersToNextTimerAsync()
    expect(publish).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith(oracle.resolve_components_full(wire))
  } finally { engine.free(); oracle.free() }
})

test('retiring a warmup cannot change the active receipt or complete an abandoned request', async () => {
  vi.useFakeTimers()
  const wire = source(), engine = new VectorEngine()
  try {
    const publish = vi.fn()
    const cancel = scheduleComponentWarmup(engine, () => wire, () => true, publish)
    await vi.advanceTimersToNextTimerAsync()
    cancel()
    await vi.runAllTimersAsync()
    expect(publish).not.toHaveBeenCalled()
    const token = engine.start_component_warmup(wire)
    const full = JSON.parse(engine.resolve_components_full(wire))
    expect(() => engine.advance_component_warmup(token)).toThrow()
    expect(JSON.parse(engine.resolve_components_patch('{"fields":{},"nodes":{}}', full.receipt)).receipt).toBeGreaterThan(full.receipt)
  } finally { engine.free() }
})

test('thin display turns yield but cannot starve admission, and a retired callback cannot publish', () => {
  const idle: IdleRequestCallback[] = [], frames: FrameRequestCallback[] = []
  const request = Object.getOwnPropertyDescriptor(globalThis, 'requestIdleCallback')
  const frame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  Object.defineProperty(globalThis, 'requestIdleCallback', { configurable: true, value: (fn: IdleRequestCallback) => idle.push(fn) })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (fn: FrameRequestCallback) => frames.push(fn) })
  const start = vi.fn(() => 17), cancel = vi.fn(), publish = vi.fn()
  try {
    const stop = scheduleComponentWarmup({start_component_warmup: start, cancel_component_warmup: cancel,
      advance_component_warmup: () => 'done'}, () => '{}', () => true, publish)
    for (let i = 0; i < 4; i++) {
      idle.shift()?.({didTimeout:false, timeRemaining: () => 1})
      expect(start).toHaveBeenCalledTimes(i === 3 ? 1 : 0)
      frames.shift()?.(i)
    }
    stop()
    idle.shift()?.({didTimeout:true, timeRemaining: () => 0})
    expect(cancel).toHaveBeenCalledWith(17)
    expect(publish).not.toHaveBeenCalled()
  } finally {
    if (request) Object.defineProperty(globalThis, 'requestIdleCallback', request)
    else Reflect.deleteProperty(globalThis, 'requestIdleCallback')
    if (frame) Object.defineProperty(globalThis, 'requestAnimationFrame', frame)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
  }
})
