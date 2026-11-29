import { expect, test } from 'vitest'
import { assertFigSourceLayerCount } from './import-fig-limits'
import { capacityFromMemory } from './document-capacity'

test('FIG source layers follow the session node allowance', () => {
  // Issue #1339: 20,000 vector leaves, plus groups, the other page and containers.
  const session = capacityFromMemory(4 * 1024 * 1024 * 1024)
  expect(session.nodeCount).toBeGreaterThan(20_001)
  expect(() => assertFigSourceLayerCount(20_001, session.nodeCount)).not.toThrow()
  expect(() => assertFigSourceLayerCount(23_200, session.nodeCount)).not.toThrow()
  expect(() => assertFigSourceLayerCount(20_001, 20_000)).toThrow(/可容纳的 20000 个/)
  expect(() => assertFigSourceLayerCount(session.nodeCount, session.nodeCount)).not.toThrow()
  expect(() => assertFigSourceLayerCount(session.nodeCount + 1, session.nodeCount)).toThrow(/DOCUMENT_RESOURCE_LIMIT|可容纳的/)
  expect(() => assertFigSourceLayerCount(1.5, session.nodeCount)).toThrow(/数量无效/)
})
