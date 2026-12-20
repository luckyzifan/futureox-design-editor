import { expect, test, vi } from 'vitest'
import { blank, node } from '../model'
import { Graph, type Op } from './graph'
import { transformDelta } from './transform-delta'

function fixture() {
  const document = blank()
  const ops: Op[] = []
  for (let i = 0; i < 8; i++) {
    const layer = node('rectangle')
    layer.id = '图层🔵' + i
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
    ops.push({ type: 'setTransform', id: layer.id, matrix: [1, 0, 0, 1, i * .125, i - 3.5] })
  }
  return { json: JSON.stringify(document), ops }
}

test('binary AI edits use the same WASM graph, scoped journal and exact snapshots as JSON', () => {
  const { json, ops } = fixture()
  const candidate = Graph.open(json), control = Graph.open(json)
  try {
    const wire = vi.spyOn(candidate.api, 'apply_transform_delta')
    const before = candidate.documentJson()
    candidate.applyOps(ops, { source: 'ai' })
    expect(wire).toHaveBeenCalledOnce()
    control.api.apply_ops_json(JSON.stringify({ ops, source: 'ai' }))
    expect(candidate.documentJson()).toBe(control.documentJson())
    expect(JSON.parse(candidate.api.last_edit_scope_json()).source).toBe('ai')
    expect(() => candidate.api.apply_transform_delta(wire.mock.calls[0][0], true)).toThrow(/Stale/)
    expect(candidate.undoDepth()).toBe(1)
    expect(candidate.undo()).toBe(true)
    expect(candidate.documentJson()).toBe(before)
    expect(candidate.redo()).toBe(true)
    expect(candidate.documentJson()).toBe(control.documentJson())
  } finally { candidate.free(); control.free() }
})

test('ineligible scopes, mixed edits and signed zeros keep the ordinary codec', () => {
  const { ops } = fixture()
  const revision = () => 1n
  expect(transformDelta(ops, { source: 'ai', ignoreUndoRedo: true }, revision)).toBeUndefined()
  expect(transformDelta(ops, { source: 'user', writeInReadonly: true }, revision)).toBeUndefined()
  expect(transformDelta([...ops, { type: 'removeNode', id: 'x' }], { source: 'user' }, revision)).toBeUndefined()
  expect(transformDelta([...ops, { type: 'setTransform', id: 'x', matrix: [1, -0, 0, 1, 0, 0] }], { source: 'ai' }, revision)).toBeUndefined()
})
