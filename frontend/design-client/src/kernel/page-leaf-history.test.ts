import { expect, test, vi } from 'vitest'
import { blank, node, uid, type DesignDocument } from '../model'
import { Editor } from '../engine'
import { defaultBrush, freehandNode } from '../freehand'
import { Graph } from './graph'
import { createGraphHistoryState } from './graph-history-state'
import { augmentedDocumentJson } from './op-sync'

function fixture() {
  const doc = blank()
  doc.schemaVersion = 38
  const rect = node('rectangle', 0, 0, 25, 25)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return doc
}

function stroke() {
  return freehandNode(uid(), [
    { x: 30, y: 35, pressure: .35 }, { x: 65, y: 48, pressure: .6 },
    { x: 90, y: 36, pressure: .72 },
  ], { ...defaultBrush(), style: 'heist' }, 1, 'brush', 'figma')
}

function append(doc: DesignDocument) {
  const next = structuredClone(doc), ink = stroke()
  next.nodes[ink.id] = ink
  next.pages[0].children.push(ink.id)
  return next
}

function projected(doc: DesignDocument) {
  const graph = Graph.open(augmentedDocumentJson(doc))
  try { return graph.documentJson() } finally { graph.free() }
}

test('appending page ink updates both projections and restores exact snapshots across undo and redo', () => {
  const d = fixture(), a = append(d), b = append(a)
  const graph = Graph.open(augmentedDocumentJson(d))
  const history = createGraphHistoryState(d, graph)
  const insert = vi.spyOn(graph, 'appendPageLeaf')
  const replace = vi.spyOn(graph, 'replaceDocument')
  try {
    history.apply(0, a)
    history.apply(1, b, { source: 'ai' })
    expect(insert).toHaveBeenCalledTimes(2)
    expect(insert.mock.calls[1][3].source).toBe('ai')
    expect(replace).not.toHaveBeenCalled()
    expect(graph.documentJson()).toBe(projected(b))
    history.undo()
    expect(graph.documentJson()).toBe(projected(a))
    history.undo()
    expect(graph.documentJson()).toBe(projected(d))
    history.redo()
    history.redo()
    expect(graph.documentJson()).toBe(projected(b))
  } finally { history.free() }
})

test('removing the final page leaf commits both projections and preserves undo with no document replacement', () => {
  const d = fixture(), a = append(d)
  const graph = Graph.open(augmentedDocumentJson(a))
  const history = createGraphHistoryState(a, graph)
  const remove = vi.spyOn(graph, 'removePageLeaf')
  const replace = vi.spyOn(graph, 'replaceDocument')
  try {
    graph.api.set_document_readonly(true)
    expect(() => history.apply(0, d)).toThrow()
    expect(history.document).toBe(a)
    expect(history.revision).toBe(0)
    graph.api.set_document_readonly(false)
    history.apply(0, d)
    expect(remove).toHaveBeenCalledTimes(2)
    expect(replace).not.toHaveBeenCalled()
    expect(graph.documentJson()).toBe(projected(d))
    history.undo()
    expect(graph.documentJson()).toBe(projected(a))
    history.redo()
    expect(graph.documentJson()).toBe(projected(d))
  } finally { history.free() }
})

test('deleting a root alongside metadata changes preserves both edits', () => {
  const d = fixture(), a = append(d)
  const graph = Graph.open(augmentedDocumentJson(a))
  const history = createGraphHistoryState(a, graph)
  const remove = vi.spyOn(graph, 'removePageLeaf')
  try {
    d.pages[0].name += ' changed'
    history.apply(0, d)
    expect(remove).not.toHaveBeenCalled()
    expect(graph.documentJson()).toBe(projected(d))
  } finally { history.free() }
})

test('an append with other edits or a different insertion position preserves the complete publication', () => {
  const d = fixture()
  for (const change of [
    (doc: DesignDocument) => { doc.name += ' changed' },
    (doc: DesignDocument) => { doc.pages[0].name += ' changed' },
    (doc: DesignDocument) => { doc.pages[0].children.reverse() },
    (doc: DesignDocument) => { doc.nodes[d.pages[0].children[0]].width++ },
  ]) {
    const graph = Graph.open(augmentedDocumentJson(d))
    const history = createGraphHistoryState(d, graph)
    const insert = vi.spyOn(graph, 'appendPageLeaf')
    try {
      const next = append(d)
      change(next)
      history.apply(0, next)
      expect(insert).not.toHaveBeenCalled()
      expect(graph.documentJson()).toBe(projected(next))
    } finally { history.free() }
  }
})

test('a rejected page append cannot advance the editor journal', () => {
  const d = fixture(), graph = Graph.open(augmentedDocumentJson(d))
  const history = createGraphHistoryState(d, graph)
  try {
    graph.api.set_document_readonly(true)
    expect(() => history.apply(0, append(d))).toThrow()
    expect(history.revision).toBe(0)
    expect(history.document).toBe(d)
    expect(graph.undoDepth()).toBe(0)
    expect(graph.documentJson()).toBe(projected(d))
  } finally { history.free() }
})

test('freehand placement respects a clipped target and retains local coordinates after a mask break', () => {
  for (const target of ['page', 'masked', 'frame']) {
    const d = fixture()
    const mask = d.nodes[d.pages[0].children[0]]
    mask.mask = true
    const frame = node('frame', 15, 20, 200, 100)
    if (target !== 'page') {
      // The brush centre lies outside the 25 x 25 page mask. Only the
      // explicit chain break makes this part of the frame a drop target.
      if (target === 'frame') frame.maskChain = 'break'
      d.nodes[frame.id] = frame
      d.pages[0].children.push(frame.id)
    }
    const editor = new Editor(d)
    try {
      const ink = stroke()
      editor.addFreehand(ink)
      const result = editor.state.doc.nodes[ink.id]
      if (target === 'frame') {
        expect(editor.state.doc.nodes[frame.id].children).toEqual([ink.id])
        expect(result.transform.slice(4)).toEqual([ink.transform[4] - 15, ink.transform[5] - 20])
      } else {
        expect(result.maskChain).toBe('break')
        expect(editor.state.doc.pages[0].children.at(-1)).toBe(ink.id)
        if (target === 'masked') expect(editor.state.doc.nodes[frame.id].children).toEqual([])
      }
      editor.undo()
      expect(editor.state.doc.nodes[ink.id]).toBeUndefined()
      editor.redo()
      expect(editor.state.doc.nodes[ink.id]).toEqual(result)
    } finally { editor.dispose() }
  }
})
