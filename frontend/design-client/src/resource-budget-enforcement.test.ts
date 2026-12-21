import { afterEach, expect, test, vi } from 'vitest'
import { resetResourceLimitsForTests, resourceLimits } from './resource-budget'

const MiB = 1024 * 1024
const GiB = 1024 * MiB

afterEach(() => {
  resetResourceLimitsForTests()
  Reflect.deleteProperty(globalThis, 'window')
})

async function loadModelWithBudget(memoryBytes: number) {
  resetResourceLimitsForTests()
  vi.resetModules()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      coreDesktop: {
        documentCapacity: Object.freeze({ memoryBytes }),
        resourceBudget: Object.freeze({
          memoryBytes,
          diskAvailableBytes: 64 * GiB,
          diskTotalBytes: 128 * GiB,
        }),
      },
    },
  })
  return import('./model')
}

test('layer and design-system validation budgets scale with the pinned host memory', async () => {
  const low = await loadModelWithBudget(512 * MiB)
  expect(resourceLimits().maxFillsPerLayer).toBe(16)
  const base = low.blank('budget')
  const n = low.node('rectangle', 0, 0, 10, 10)
  n.fills = Array.from({ length: 17 }, (_, index) => low.paint(index % 2 ? '#ffffff' : '#000000'))
  base.nodes[n.id] = n
  base.pages[0].children = [n.id]
  expect(() => low.validateDocument(base)).toThrow()

  const high = await loadModelWithBudget(4 * GiB)
  expect(resourceLimits().maxFillsPerLayer).toBe(128)
  expect(() => high.validateDocument(base)).not.toThrow()
  const heavy = high.blank('budget')
  const m = high.node('rectangle', 0, 0, 10, 10)
  m.fills = Array.from({ length: 129 }, () => high.paint('#ffffff'))
  heavy.nodes[m.id] = m
  heavy.pages[0].children = [m.id]
  expect(() => high.validateDocument(heavy)).toThrow()
}, 30_000)
