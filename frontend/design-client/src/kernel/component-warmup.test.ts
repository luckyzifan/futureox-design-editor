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
