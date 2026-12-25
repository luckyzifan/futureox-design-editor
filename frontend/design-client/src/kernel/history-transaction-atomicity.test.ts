import { expect, test } from 'vitest'
import { blank, node } from '../model'
import { freezeOwnedDocument } from '../immutable-document'
import { createGraphHistoryState, type EditingGraph } from './graph-history-state'

function fixture() {
  const base = blank('base')
  const shape = node('rectangle')
  base.nodes[shape.id] = shape
  base.pages[0].children = [shape.id]
  expect(freezeOwnedDocument(base)).toBe(true)
  const named = (name: string) => {
    const next = { ...base, name }
    expect(freezeOwnedDocument(next)).toBe(true)
    return next
  }
  return { base, one: named('one'), two: named('two') }
}

function historyGraph() {
  let past = 0, future = 0, failReplace = false, failApply = false
  const graph: EditingGraph = {
    free() {},
    replaceDocument() {
      if (failReplace) { failReplace = false; throw Error('replace failed') }
      past++; future = 0
      return past + 1
    },
    undo() { if (!past) return false; past--; future++; return true },
    redo() { if (!future) return false; future--; past++; return true },
    undoDepth() { return past },
    redoDepth() { return future },
    opsFrame() { return new Uint8Array() },
    decodeOpsFrame() { return { revision: 0, ops: [] } },
    applyOps() {
      if (failApply) { failApply = false; throw Error('apply failed') }
      past++; future = 0
    },
  }
  return {
    graph,
    state: {
      get past() { return past },
      get future() { return future },
      failReplaceNext() { failReplace = true },
      failApplyNext() { failApply = true },
      mutateDepth() { past++ },
    },
  }
}

test('amend checks kernel history alignment before mutating authored snapshots', () => {
  const { base, one, two } = fixture(), fake = historyGraph()
  const history = createGraphHistoryState(base, fake.graph)
  try {
    history.apply(0, one)
    fake.state.mutateDepth()
    expect(() => history.amend(1, two)).toThrow(/记录不一致/)
    expect(history.document).toBe(one)
    expect(history.revision).toBe(1)
    expect(fake.state.past).toBe(2)
    expect(fake.state.future).toBe(0)
  } finally { history.free() }
})

test('failed amend restores kernel head and authored history atomically', () => {
  const { base, one, two } = fixture(), fake = historyGraph()
  const history = createGraphHistoryState(base, fake.graph)
  try {
    history.apply(0, one)
    fake.state.failReplaceNext()
    expect(() => history.amend(1, two)).toThrow('replace failed')
    expect(history.document).toBe(one)
    expect(history.revision).toBe(1)
    expect(fake.state.past).toBe(1)
    expect(fake.state.future).toBe(0)
    expect(history.undo().document).toBe(base)
    expect(history.redo().document).toBe(one)
  } finally { history.free() }
})

test('failed rollback restores kernel head and authored history atomically', () => {
  const { base, one } = fixture(), fake = historyGraph()
  const history = createGraphHistoryState(base, fake.graph)
  try {
    history.apply(0, one)
    fake.state.failReplaceNext()
    expect(() => history.rollbackLast(1)).toThrow('replace failed')
    expect(history.document).toBe(one)
    expect(history.revision).toBe(1)
    expect(fake.state.past).toBe(1)
    expect(fake.state.future).toBe(0)
    expect(history.undo().document).toBe(base)
  } finally { history.free() }
})
