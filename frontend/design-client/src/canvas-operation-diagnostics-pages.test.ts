import { expect, test } from 'vitest'
import { CanvasOperationDiagnostics } from './canvas-operation-diagnostics'

function pageEntries(diagnostics: CanvasOperationDiagnostics) {
  return (diagnostics as unknown as { pages: Map<string, unknown> }).pages
}

test('pending page references survive eviction of an older operation on the same page', () => {
  const diagnostics = new CanvasOperationDiagnostics(2), first = {}, second = {}
  const op = (revision: number, document: object, page: string) => {
    const operation = diagnostics.begin(0, revision, 'move', 1)
    diagnostics.finish(operation, 'committed', 0, revision + 1, document, page)
  }
  op(0, first, 'PAGE-A')
  op(1, first, 'PAGE-A')
  expect(pageEntries(diagnostics).size).toBe(1)
  op(2, second, 'PAGE-B')
  expect(pageEntries(diagnostics).size).toBe(2)
  expect(diagnostics.snapshot()).toMatchObject({ pendingCount: 2, totals: { started: 3, committed: 3, exactAcknowledged: 0, evictedUnobserved: 1 } })
  diagnostics.acknowledge(0, 1, first, 'PAGE-A', false)
  expect(diagnostics.snapshot().totals.exactAcknowledged).toBe(0)
  diagnostics.acknowledge(0, 2, first, 'PAGE-A', false)
  expect(diagnostics.snapshot()).toMatchObject({ pendingCount: 1, totals: { exactAcknowledged: 1, evictedUnobserved: 1 } })
  expect(pageEntries(diagnostics).size).toBe(1)
  diagnostics.acknowledge(0, 3, second, 'PAGE-B', false)
  expect(diagnostics.snapshot()).toMatchObject({ pendingCount: 0, totals: { exactAcknowledged: 2, evictedUnobserved: 1 } })
  expect(pageEntries(diagnostics).size).toBe(0)
})

test('one acknowledgement retires every matching pending operation and rejects mismatches', () => {
  const diagnostics = new CanvasOperationDiagnostics(3), document = {}, other = {}
  for (let i = 0; i < 2; i++) {
    const operation = diagnostics.begin(7, i, 'resize', 1)
    diagnostics.finish(operation, 'committed', 7, 10, document, 'PAGE-X')
  }
  diagnostics.acknowledge(7, 10, document, 'PAGE-X', true)
  diagnostics.acknowledge(7, 9, document, 'PAGE-X', false)
  diagnostics.acknowledge(6, 10, document, 'PAGE-X', false)
  diagnostics.acknowledge(7, 10, other, 'PAGE-X', false)
  diagnostics.acknowledge(7, 10, document, 'PAGE-Y', false)
  expect(diagnostics.snapshot()).toEqual({
    totals: { started: 2, committed: 2, cancelled: 0, rejected: 0, exactAcknowledged: 0, evictedUnobserved: 0 },
    pendingCount: 2,
    records: [],
  })
  diagnostics.acknowledge(7, 10, document, 'PAGE-X', false)
  expect(diagnostics.snapshot()).toEqual({
    totals: { started: 2, committed: 2, cancelled: 0, rejected: 0, exactAcknowledged: 2, evictedUnobserved: 0 },
    pendingCount: 0,
    records: [],
  })
  expect(pageEntries(diagnostics).size).toBe(0)
})

test('session end clears pending page references while preserving terminal totals', () => {
  const diagnostics = new CanvasOperationDiagnostics(2), document = {}
  const cancelled = diagnostics.begin(1, 0, 'move', 2)
  diagnostics.finish(cancelled, 'cancelled', 1, 1, document, 'PAGE-CANCEL')
  const rejected = diagnostics.begin(1, 1, 'text', 1)
  diagnostics.finish(rejected, 'rejected', 1, 2, document, 'PAGE-REJECTED')
  const committed = diagnostics.begin(1, 2, 'property', 1)
  diagnostics.finish(committed, 'committed', 1, 3, document, 'PAGE-COMMITTED')
  expect(pageEntries(diagnostics).size).toBe(1)
  expect(diagnostics.snapshot()).toEqual({
    totals: { started: 3, committed: 1, cancelled: 1, rejected: 1, exactAcknowledged: 0, evictedUnobserved: 0 },
    pendingCount: 1,
    records: [],
  })
  diagnostics.endSession()
  expect(pageEntries(diagnostics).size).toBe(0)
  expect(diagnostics.snapshot()).toEqual({
    totals: { started: 3, committed: 1, cancelled: 1, rejected: 1, exactAcknowledged: 0, evictedUnobserved: 0 },
    pendingCount: 0,
    records: [],
  })
})
