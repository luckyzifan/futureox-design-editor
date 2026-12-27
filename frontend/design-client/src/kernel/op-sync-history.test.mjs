/** Pure data/transaction-boundary tests. No WASM initialization, renderer,
 * browser, GPU device or GPU-shaped mock is loaded. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEditOps, augmentedDocumentJson, scopeStructure, PAGES_ROOT_ID } from './op-sync.ts'
import { createGraphHistoryState } from './graph-history-state.ts'
import { applyDocumentPatch, documentPatch, equalValue, inheritDocumentTransition, producePoseDocument, rememberDocumentTransition } from '../document-patch.ts'
import { captureImmutable, captureImmutableTransition, freezeOwnedDocument } from '../immutable-document.ts'

const clone = value => structuredClone(value)
function node(id, children = []) {
  return { id, name: id, kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 100, height: 80,
    children, visible: true, locked: false, opacity: 1, blend: 'normal', fills: [], strokes: [],
    effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: false, mask: false, points: 0,
    innerRadius: 0, text: '', fontSize: 28 }
}
function document() {
  return { id: 'imported', name: 'Imported document', schemaVersion: 1,
    pages: [{ id: 'page', name: 'Imported page', children: ['frame'], background: '#fff' }],
    nodes: { frame: node('frame', ['a', 'b']), a: node('a'), b: node('b') },
    fonts: {}, colorManagement: { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 1000 }, prototype: {}, animations: [] }
}

/** Independent model of the CPU Graph transaction boundary. All failed batches
 * leave its store and history untouched, matching graph_api.rs::apply staging. */
class MemoryGraph {
  constructor(doc) { this.doc = JSON.parse(augmentedDocumentJson(doc)); this.past = []; this.future = []; this.commits = 0; this.frees = 0; this.appliedScopes = []; this.frameCalls = 0; this.decodeCalls = 0 }
  free() { this.frees++ }
  commit(doc) { this.past.push(clone(this.doc)); if (this.past.length > 128) this.past.shift(); this.doc = doc; this.future = []; this.commits++ }
  replaceDocument(json, scope) {
    if (this.rejectReplace) throw Error('replacement rejected')
    this.appliedScopes.push(scope ?? null)
    if (scope?.ignoreUndoRedo) { this.doc = JSON.parse(json); this.future = []; this.commits++ }
    else this.commit(JSON.parse(json))
    return this.commits + 1
  }
  undoDepth() { return this.past.length }
  redoDepth() { return this.future.length }
  undo() { if (this.rejectUndo) throw Error('undo rejected'); if (!this.past.length) return false; this.future.push(this.doc); this.doc = this.past.pop(); return true }
  redo() { if (this.rejectRedo) throw Error('redo rejected'); if (!this.future.length) return false; this.past.push(this.doc); this.doc = this.future.pop(); return true }
  opsFrame(ops, revision) { this.frameCalls++; return new TextEncoder().encode(JSON.stringify({ ops, revision })) }
  decodeOpsFrame(frame) { this.decodeCalls++; const value = JSON.parse(new TextDecoder().decode(frame)); if (this.badFrameRevision) value.revision++; return value }
  applyOps(ops, scope) {
    if (this.rejectOps) throw Error('batch rejected')
    const next = clone(this.doc)
    for (const op of ops) {
      const n = next.nodes[op.id]
      switch (op.type) {
        case 'setName': n.name = op.name; break
        case 'setVisible': n.visible = op.visible; break
        case 'setOpacity': n.opacity = op.opacity; break
        case 'setTransform': n.transform = clone(op.matrix); break
        case 'resize': n.width = op.width; n.height = op.height; break
        case 'removeNode':
          assert.ok(n); delete next.nodes[op.id]
          for (const parent of Object.values(next.nodes)) parent.children = parent.children.filter(id => id !== op.id)
          break
        case 'insertNode': {
          assert.ok(next.nodes[op.parent]); assert.equal(next.nodes[op.node.id], undefined)
          next.nodes[op.node.id] = clone(op.node)
          const children = next.nodes[op.parent].children
          children.splice(Math.min(op.index, children.length), 0, op.node.id)
          break
        }
        case 'reorderChild': {
          const children = next.nodes[op.parent].children
          if (op.from < children.length) { const moved = children.splice(op.from, 1)[0]; children.splice(Math.min(op.to, children.length), 0, moved) }
          break
        }
        case 'updateNodeContent': {
          assert.equal(op.node.id, op.id)
          assert.ok(n, `content update target ${op.id} is missing`)
          assert.deepEqual(op.node.children, n.children)
          const parents = Object.values(next.nodes).map(parent => parent.children.join('\0')).join('|')
          next.nodes[op.id] = clone(op.node)
          assert.equal(Object.values(next.nodes).map(parent => parent.children.join('\0')).join('|'), parents)
          break
        }
        default: throw Error(`test model intentionally lacks ${op.type}`)
      }
    }
    this.appliedScopes.push(scope ?? null)
    // Mirror graph_api.rs: an ignoreUndoRedo batch installs without an undo
    // entry but still invalidates the redo chain.
    if (scope?.ignoreUndoRedo) { this.doc = next; this.future = []; this.commits++ }
    else this.commit(next)
  }
}
function assertProjection(graph, expected) { assert.deepEqual(graph.doc, JSON.parse(augmentedDocumentJson(expected))) }

test('document/page edits route complete data, with no false anchor or assumed schema admission', () => {
  const before = document()
  for (const patch of [
    { name: 'Renamed' }, { schemaVersion: 9 }, { fonts: { imported: { family: 'Imported Font', data: 'AA==' } } },
    { colorManagement: { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 } }, { prototype: { startNode: 'a' } }, { animations: [{ id: 'anim' }] },
    { designSystem: { components: ['symbol'] } }, { rasterProfile: 'figma' },
    { futureCompatibility: { source: 'figma' } },
    { pages: [{ ...before.pages[0], name: 'Renamed page', background: '#123456', children: ['b', 'frame'] }] },
  ]) {
    const after = { ...clone(before), ...patch }
    assert.equal(compileEditOps(before, after).mode, 'replace')
    const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
    assert.equal(history.apply(0, after).revision, 1)
    assertProjection(graph, after)
    assert.equal(history.undo().revision, 2); assertProjection(graph, before)
    assert.equal(history.redo().revision, 3); assertProjection(graph, after)
  }
})

test('Node pose edits use the default budget outside Vite', () => {
  const before = document()
  const patch = { transform: [1, 0, 0, 1, 5, 7] }
  const after = producePoseDocument(before, { a: patch })
  assert.deepEqual(after.nodes.a.transform, patch.transform)
  const ids = Array.from({length:257}, (_, index) => 'shape-' + index)
  for (const id of ids) before.nodes[id] = node(id)
  const patches = count => Object.fromEntries(ids.slice(0,count).map(id => [id,patch]))
  assert.ok(producePoseDocument(before, patches(256)))
  assert.equal(producePoseDocument(before, patches(257)), undefined)
})

test('new nested child keeps final sibling position and exact transform payload', () => {
  const before = document(), after = clone(before)
  after.nodes.c = { ...node('c'), transform: [-1, 0.3, 0.2, 1, 14.25, -7.5] }
  after.nodes.frame.children = ['a', 'c', 'b']
  const batch = compileEditOps(before, after)
  assert.equal(batch.mode, 'ops')
  assert.deepEqual(batch.ops.find(op => op.type === 'insertNode').index, 1)
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  history.apply(0, after); assertProjection(graph, after)
  history.undo(); assertProjection(graph, before); history.redo(); assertProjection(graph, after)
})

test('permutations and nested reparenting reproduce the exact final tree', () => {
  for (const order of [['b', 'a'], ['a', 'b']]) {
    const before = document(), after = clone(before)
    after.nodes.frame.children = order
    const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
    history.apply(0, after); assertProjection(graph, after)
  }
  const before = document(), after = clone(before)
  after.nodes.frame.children = ['a']; after.nodes.a.children = ['b']
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  history.apply(0, after); assertProjection(graph, after)
})

test('text, curves, component and layout payloads are carried exactly to the graph boundary', () => {
  const before = document(), after = clone(before)
  Object.assign(after.nodes.a, { text: '你好 e\u0301', textRuns: [{ start: 0, end: 2, fontFamily: 'Imported' }],
    network: { vertices: [{ x: 0.25, y: 2.5 }], edges: [] }, componentKey: 'sketch-symbol',
    layout: { horizontal: true, gap: 9.5 }, constraints: { horizontal: 'scale', vertical: 'max' },
    fills: [{ kind: 'solid', color: '#abcdef' }], futureNodeData: { source: 'figma' } })
  const batch = compileEditOps(before, after)
  assert.equal(batch.mode, 'ops')
  assert.deepEqual(batch.ops.map(op => op.type), ['updateNodeContent'])
  assert.equal(batch.ops[0].id, 'a')
  assert.deepEqual(batch.ops[0].node.children, before.nodes.a.children)
  assert.deepEqual(batch.ops[0].node.futureNodeData, { source: 'figma' })
  assert.ok(!batch.ops.some(op => op.type === 'removeNode' || op.type === 'insertNode'))
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  history.apply(0, after); assertProjection(graph, after)
  history.undo(); assertProjection(graph, before); history.redo(); assertProjection(graph, after)
})

test('rejected op batch propagates without replacement, mutation or lost redo; the same revision retries', () => {
  const before = document(), first = clone(before); first.nodes.a.name = 'first'
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  history.apply(0, first)
  graph.rejectOps = true
  const second = clone(first); second.nodes.b.name = 'second'
  assert.throws(() => history.apply(1, second), /batch rejected/)
  assert.equal(history.revision, 1); assert.equal(history.document.nodes.b.name, 'b')
  assert.equal(graph.commits, 1); assertProjection(graph, first)
  history.undo(); assertProjection(graph, before)
  assert.throws(() => history.apply(2, second), /batch rejected/)
  assert.equal(history.revision, 2); assert.equal(graph.redoDepth(), 1)
  graph.rejectOps = false
  history.redo(); assertProjection(graph, first)
  const result = history.apply(3, second)
  assert.equal(result.undoDepth, 2); assert.equal(graph.commits, 2); assertProjection(graph, second)
  history.undo(); assertProjection(graph, first); history.undo(); assertProjection(graph, before)
})

test('replacement and op failures never advance revision or snapshots and the same revision retries', () => {
  for (const failure of ['metadata', 'op']) {
    const before = document(), after = clone(before)
    if (failure === 'metadata') after.fonts = { imported: { family: 'Imported', data: 'AA==' } }
    else after.nodes.a.name = 'pending'
    const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
    graph.rejectOps = true; graph.rejectReplace = true
    assert.throws(() => history.apply(0, after), failure === 'metadata' ? /replacement rejected/ : /batch rejected/)
    assertProjection(graph, before); assert.equal(graph.commits, 0)
    assert.equal(history.undo().revision, 0)
    graph.rejectReplace = false; graph.rejectOps = false
    const result = history.apply(0, after)
    assert.equal(result.revision, 1); assert.equal(result.undoDepth, 1); assertProjection(graph, after)
  }
})

test('local commits do not build a transport frame; a consumer checks revision before apply', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  assert.equal(history.apply(0, before).revision, 0)
  assert.throws(() => history.apply(0, { ...before, id: 'other' }), /文件标识/)
  const after = clone(before); after.nodes.a.name = 'changed'
  history.apply(0, after)
  assert.equal(graph.frameCalls, 0)
  assert.equal(graph.decodeCalls, 0)
  assert.equal(history.frameBytes, 0)
  assert.equal(history.mode, 'op-batch')
  assertProjection(graph, after)
  history.undo(); assertProjection(graph, before)
  const delivered = []
  history.setSyncFrameConsumer({ onFrame(frame, revision) { delivered.push({ bytes: frame.byteLength, revision }) } })
  graph.badFrameRevision = true
  assert.throws(() => history.apply(2, after), /版本不一致/)
  assert.equal(graph.commits, 1)
  assert.equal(delivered.length, 0)
  assertProjection(graph, before)
  graph.badFrameRevision = false
  history.apply(2, after)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].revision, 3)
  assert.ok(delivered[0].bytes > 0)
  assert.equal(history.frameBytes, delivered[0].bytes)
  assertProjection(graph, after)
  history.setSyncFrameConsumer({ onFrame() { throw Error('consumer rejected the frame') } })
  const blocked = clone(after); blocked.nodes.b.name = 'blocked'
  assert.throws(() => history.apply(3, blocked), /consumer rejected/)
  assert.equal(history.revision, 3)
  assertProjection(graph, after)
  history.setSyncFrameConsumer(null)
  const again = clone(after); again.nodes.b.name = 'local'
  const calls = graph.frameCalls
  history.apply(3, again)
  assert.equal(graph.frameCalls, calls)
  assert.equal(history.frameBytes, 0)
  assertProjection(graph, again)
})

test('unexpressible disconnected edits use replacement and cycles cannot hang compilation', () => {
  const before = document(), after = clone(before)
  after.nodes.orphan = node('orphan')
  assert.equal(compileEditOps(before, after).mode, 'replace')
  const cyclic = document(); cyclic.nodes.x = node('x', ['y']); cyclic.nodes.y = node('y', ['x'])
  const next = clone(cyclic); delete next.nodes.x; delete next.nodes.y
  assert.equal(compileEditOps(cyclic, next).mode, 'replace')
})

test('bounded mixed history retains exactly the last 128 complete graph and TS states', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  let after = before
  for (let i = 0; i < 140; i++) { after = clone(after); if (i % 2) after.name = `metadata-${i}`; else after.nodes.a.name = `node-${i}`; history.apply(i, after) }
  assert.equal(graph.undoDepth(), 128)
  for (let i = 0; i < 128; i++) {
    const undo = history.undo()
    assert.ok(Object.keys(undo.patch.nodes).length || Object.keys(undo.patch.fields).length)
    assertProjection(graph, undo.document)
  }
  const noUndo = history.undo(); assert.equal(noUndo.undoDepth, 0); assert.equal(noUndo.revision, 268)
  for (let i = 0; i < 128; i++) history.redo()
  assertProjection(graph, after)
  assert.ok(graph.doc.nodes[PAGES_ROOT_ID])
})

test('typed history shares untouched records and preserves authored null, absent and unknown fields', () => {
  const before = document()
  before.nodes.a.network = null
  before.nodes.a.futureNodeData = { source: 'sketch', nullable: null }
  before.futureCompatibility = { source: 'sketch', nullable: null }
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const after = clone(before)
  after.nodes.a.name = 'changed'
  after.nodes.a.fills = [{ kind: 'solid', color: '#123456', image: null }]
  const committed = history.apply(0, after)
  assert.deepEqual(committed.changedIds, ['a'])
  assert.strictEqual(committed.document, history.document)
  assert.strictEqual(committed.document.nodes.b, before.nodes.b)
  assert.strictEqual(committed.document.pages, before.pages)
  assert.strictEqual(committed.document.futureCompatibility, before.futureCompatibility)
  assert.equal(committed.document.nodes.a.network, null)
  assert.equal(Object.hasOwn(committed.document.nodes.a, 'layout'), false)
  assert.deepEqual(committed.document.nodes.a.futureNodeData, before.nodes.a.futureNodeData)
  const undo = history.undo()
  assert.strictEqual(undo.document, before)
  assert.equal(undo.document.nodes.a.network, null)
  assert.equal(Object.hasOwn(undo.document.nodes.a, 'layout'), false)
  const redo = history.redo()
  assert.strictEqual(redo.document, committed.document)
  assert.equal(redo.document.nodes.a.fills[0].image, null)
  assert.equal(committed.document.nodes.a.fills[0].image, null)
})

test('metadata removal and authored null survive undo and redo without reconstructing patches', () => {
  const before = document(); before.futureCompatibility = { from: 'sketch' }
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const removed = clone(before); delete removed.futureCompatibility
  const first = history.apply(0, removed)
  assert.equal(Object.hasOwn(first.document, 'futureCompatibility'), false)
  assert.deepEqual(first.changedIds, [])
  assert.deepEqual(history.undo().document.futureCompatibility, { from: 'sketch' })
  assert.equal(Object.hasOwn(history.redo().document, 'futureCompatibility'), false)
  const nullable = { ...history.document, futureCompatibility: null }
  assert.equal(history.apply(3, nullable).document.futureCompatibility, null)
  assert.equal(Object.hasOwn(history.undo().document, 'futureCompatibility'), false)
  assert.equal(history.redo().document.futureCompatibility, null)
})

test('no-op commits preserve the exact authored snapshot and do not discard redo', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const after = clone(before); after.nodes.a.name = 'changed'
  history.apply(0, after); history.undo()
  const noop = history.apply(2, clone(before))
  assert.strictEqual(noop.document, before)
  assert.equal(noop.revision, 2); assert.equal(noop.redoDepth, 1)
  assert.deepEqual(noop.changedIds, [])
  assert.deepEqual(noop.patch, { nodes: {}, fields: {} })
  assert.equal(graph.commits, 1)
  history.redo(); assertProjection(graph, after)
})

test('a new commit after undo discards redo and reports inserted and deleted node ids', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const first = clone(before); first.nodes.a.name = 'first'
  history.apply(0, first); history.undo()
  const branch = clone(before)
  delete branch.nodes.b; branch.nodes.c = node('c'); branch.nodes.frame.children = ['a', 'c']
  const result = history.apply(2, branch)
  assert.deepEqual(new Set(result.changedIds), new Set(['frame', 'b', 'c']))
  assert.equal(result.redoDepth, 0); assert.equal(result.undoDepth, 1)
  assert.strictEqual(history.redo().document, result.document)
  history.undo(); assertProjection(graph, before)
})

test('failed undo and redo preserve revision, snapshots and exact document references', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const after = clone(before); after.nodes.a.name = 'changed'
  const committed = history.apply(0, after)
  graph.rejectUndo = true
  assert.throws(() => history.undo(), /undo rejected/)
  assert.equal(history.revision, 1); assert.strictEqual(history.document, committed.document)
  graph.rejectUndo = false; history.undo(); graph.rejectRedo = true
  assert.throws(() => history.redo(), /redo rejected/)
  assert.equal(history.revision, 2); assert.strictEqual(history.document, before)
  graph.rejectRedo = false
  assert.strictEqual(history.redo().document, committed.document)
})

test('unexpected projection depth fails before moving the authored timeline; disposal is idempotent', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  graph.replaceDocument(augmentedDocumentJson(before))
  assert.throws(() => history.undo(), /记录不一致/)
  assert.equal(history.revision, 0); assert.strictEqual(history.document, before)
  history.free(); history[Symbol.dispose]()
  assert.equal(graph.frees, 1)
  assert.throws(() => history.apply(0, before), /已释放/)
  assert.throws(() => history.undo(), /已释放/)
  assert.throws(() => history.redo(), /已释放/)
})

test('every user edit submits with an explicit user edit scope', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const after = clone(before); after.nodes.a.name = 'renamed'
  history.apply(0, after)
  assert.deepEqual(graph.appliedScopes, [{ source: 'user' }])
})

test('declared scopes reach the kernel; ignoreUndoRedo stays out of both histories', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const first = clone(before); first.nodes.a.name = 'first'
  history.apply(0, first)
  assert.equal(graph.undoDepth(), 1)
  const silent = clone(first); silent.nodes.b.name = 'ai-fix'
  const result = history.apply(1, silent, { source: 'ai', ignoreUndoRedo: true })
  assert.deepEqual(graph.appliedScopes.at(-1), { source: 'ai', ignoreUndoRedo: true })
  assertProjection(graph, silent)
  assert.equal(graph.undoDepth(), 1, 'ignored batch must not grow kernel history')
  assert.equal(result.undoDepth, 1)
  // Undo after an ignored commit reverts to the last undoable state on both
  // sides — the ignored edit itself is not recoverable, by design.
  history.undo(); assertProjection(graph, before)
  assert.equal(history.document.nodes.b.name, 'b')
  const again = clone(before); again.nodes.a.name = 'again'
  const plugin = history.apply(history.revision, again, { source: 'plugin' })
  assert.deepEqual(graph.appliedScopes.at(-1), { source: 'plugin' })
  assert.equal(plugin.undoDepth, 1)
  assertProjection(graph, again)
})

test('document replacements preserve provenance and the same ignored-history semantics as ops', () => {
  const before = document(), graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const after = clone(before); after.name = 'renamed-doc' // metadata edits compile to replacements
  history.apply(0, after, { source: 'ai', ignoreUndoRedo: true })
  assert.deepEqual(graph.appliedScopes.at(-1), { source: 'ai', ignoreUndoRedo: true })
  assert.equal(graph.commits, 1); assertProjection(graph, after)
  assert.equal(history.undo().undoDepth, 0)
  const next = clone(after); next.name = 'plugin replacement'
  history.apply(1, next, { source: 'plugin' })
  assert.deepEqual(graph.appliedScopes.at(-1), { source: 'plugin' })
  history.undo(); assertProjection(graph, after)
  history.redo(); assertProjection(graph, next)
})

test('multiple unmoved fills compile to content updates and one undo, without rewriting parents', () => {
  const before = document(), after = clone(before)
  after.nodes.a.fills = [{ kind: 'solid', color: '#111111', opacity: 0.25 }]
  after.nodes.b.fills = [{ kind: 'solid', color: '#222222' }]
  after.nodes.a.opacity = 0.5
  const batch = compileEditOps(before, after)
  assert.equal(batch.mode, 'ops')
  assert.deepEqual(batch.ops.map(op => op.type), ['updateNodeContent', 'updateNodeContent'])
  assert.deepEqual(batch.ops.map(op => op.id), ['a', 'b'])
  assert.equal(batch.ops[0].node.opacity, 0.5)
  assert.deepEqual(batch.ops[0].node.children, before.nodes.a.children)
  assert.ok(batch.ops.every(op => op.type !== 'removeNode' && op.type !== 'insertNode'))
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  const committed = history.apply(0, after, { source: 'plugin' })
  assert.equal(committed.revision, 1)
  assert.deepEqual(committed.changedIds, ['a', 'b'])
  assert.deepEqual(graph.appliedScopes, [{ source: 'plugin' }])
  assert.equal(graph.undoDepth(), 1)
  assert.equal(graph.frameCalls, 0, 'local content commits do not encode a sync frame')
  assertProjection(graph, after)
  assert.deepEqual(graph.doc.nodes.frame.children, ['a', 'b'])
  history.undo(); assertProjection(graph, before)
  history.redo(); assertProjection(graph, after)
  assert.throws(() => history.apply(1, after), /版本冲突/)
  assert.equal(history.revision, 3)
  assertProjection(graph, after)
})

test('scalar batches stay scalar ops, and a child move is not a content-only batch', () => {
  const before = document(), renamed = clone(before)
  renamed.nodes.a.name = 'first'
  renamed.nodes.b.opacity = 0.25
  const scalars = compileEditOps(before, renamed)
  assert.equal(scalars.mode, 'ops')
  assert.ok(scalars.ops.every(op => op.type === 'setName' || op.type === 'setOpacity'))
  assert.equal(scalars.ops.length, 2)
  const moved = clone(renamed)
  moved.nodes.frame.children = ['a']
  moved.nodes.a.children = ['b']
  moved.nodes.b.fills = [{ kind: 'solid', color: '#abcdef' }]
  const structural = compileEditOps(renamed, moved)
  assert.equal(structural.mode, 'ops')
  assert.ok(structural.ops.some(op => op.type === 'removeNode' || op.type === 'insertNode' || op.type === 'reorderChild'))
  const graph = new MemoryGraph(renamed), history = createGraphHistoryState(renamed, graph)
  history.apply(0, moved)
  assertProjection(graph, moved)
  history.undo(); assertProjection(graph, renamed)
})

test('single childless leaf append compiles to one insertNode op without augmenting siblings', () => {
  const freeze = value => {
    if (value && typeof value === 'object') {
      Object.freeze(value)
      for (const entry of Object.values(value)) freeze(entry)
    }
    return value
  }
  const base = document()
  const before = freeze(clone(base))
  const plain = clone(base)
  plain.nodes.ink = {
    ...node('ink'), kind: 'vector', width: 24, height: 18,
    transform: [1, 0, 0, 1, 14, 16],
    network: {
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 24, y: 18 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    },
    strokes: [{ id: 'stroke', paint: { kind: 'solid', color: '#000000' }, width: 2, align: 'center', cap: 'round', join: 'round', visible: true }],
  }
  plain.nodes.frame.children.push('ink')
  const after = freeze(plain)
  const batch = compileEditOps(before, after)
  assert.equal(batch.mode, 'ops')
  assert.equal(batch.ops.length, 1)
  assert.equal(batch.ops[0].type, 'insertNode')
  assert.equal(batch.ops[0].parent, 'frame')
  assert.equal(batch.ops[0].index, 2)
  assert.equal(batch.ops[0].node.id, 'ink')
  assert.deepEqual(batch.ops[0].node.children, [])
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  history.apply(0, after)
  assertProjection(graph, after)
  history.undo(); assertProjection(graph, before)
  history.redo(); assertProjection(graph, after)
})

/** The splice-based decomposition every list used before indexed reorders.
 * It stays the reference for the index, op for op. */
function scanReorderReference(parent, current, final) {
  if (current.length !== final.length || new Set(current).size !== current.length) return null
  const list = [...current]
  const ops = []
  for (let k = 0; k < final.length; k++) {
    if (list[k] === final[k]) continue
    const from = list.indexOf(final[k], k)
    if (from < 0) return null
    const [moved] = list.splice(from, 1)
    list.splice(k, 0, moved)
    ops.push({ type: 'reorderChild', parent, from, to: k })
  }
  return ops
}
function wideDocument(count) {
  const ids = Array.from({ length: count }, (_, i) => 'layer-' + i)
  const nodes = { frame: node('frame', ids) }
  for (const id of ids) nodes[id] = node(id)
  return { id: 'imported', name: 'Imported document', schemaVersion: 1,
    pages: [{ id: 'page', name: 'Imported page', children: ['frame'], background: '#fff' }], nodes, fonts: {},
    colorManagement: { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 203 }, prototype: {}, animations: [] }
}
function reordered(before, children, changed = {}) {
  return { ...before, nodes: { ...before.nodes, ...changed, frame: { ...before.nodes.frame, children } } }
}
function seeded(seed) {
  return () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296 }
}
function shuffled(random, ids) {
  const out = ids.slice()
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]] }
  return out
}
const reorderShapes = {
  reverse: ids => ids.slice().reverse(),
  'reverse-first-half': ids => ids.map((id, i) => { const half = ids.length >> 1; return i < half ? ids[half - 1 - i] : id }),
  'rotate-half': ids => [...ids.slice(ids.length >> 1), ...ids.slice(0, ids.length >> 1)],
  'adjacent-swaps': ids => ids.map((id, i) => i % 2 ? ids[i - 1] : ids[i + 1] ?? id),
  'swap-two': ids => { const out = ids.slice(), a = ids.length / 3 | 0, b = ids.length * 2 / 3 | 0; [out[a], out[b]] = [out[b], out[a]]; return out },
  'block-move': ids => { const out = ids.slice(), at = ids.length / 3 | 0, block = out.splice(at, Math.max(1, ids.length >> 3)); out.splice(Math.max(0, at - (ids.length >> 2)), 0, ...block); return out },
  'last-to-first': ids => [...ids.slice(1), ids[0]].reverse(),
  'first-to-last': ids => [...ids.slice(1), ids[0]],
  'one-step-at-the-end': ids => { const out = ids.slice(), at = ids.length - 2; [out[at], out[at + 1]] = [out[at + 1], out[at]]; return out },
}
function assertReordersLikeTheScan(before, children, label) {
  const expected = scanReorderReference('frame', before.nodes.frame.children, children)
  const batch = compileEditOps(before, reordered(before, children))
  const reorders = batch.mode === 'ops' ? batch.ops.filter(op => op.type === 'reorderChild') : []
  // A null reference means the fast path declined; the structural path then
  // compiles whatever it did before, but never a reorder.
  if (expected === null) return assert.deepEqual(reorders, [], label)
  assert.equal(batch.mode, 'ops', label)
  assert.deepEqual(batch.ops, expected, label)
}

test('every permutation of a short list compiles to the splice scan, op for op', () => {
  function* permutations(a, n = a.length) {
    if (n <= 1) { yield a.slice(); return }
    for (let i = 0; i < n; i++) { yield* permutations(a, n - 1); const j = n % 2 ? 0 : i; [a[j], a[n - 1]] = [a[n - 1], a[j]] }
  }
  for (let count = 0; count <= 6; count++) {
    const ids = Array.from({ length: count }, (_, i) => 'layer-' + i)
    for (const order of [ids, ids.slice().reverse()]) {
      const before = wideDocument(count)
      before.nodes.frame.children = order
      for (const children of permutations(ids.slice())) assertReordersLikeTheScan(before, children.slice(), `n=${count}`)
    }
  }
})

test('indexed reorders of long lists compile to the splice scan, op for op', () => {
  for (const count of [512, 513, 560]) {
    const before = wideDocument(count), ids = before.nodes.frame.children, random = seeded(0x2545f491)
    for (const [shape, permute] of Object.entries(reorderShapes)) {
      assertReordersLikeTheScan(before, permute(ids), `${shape} n=${count}`)
      const scattered = shuffled(random, ids)
      before.nodes.frame.children = scattered
      assertReordersLikeTheScan(before, permute(scattered), `${shape} of a scattered list n=${count}`)
    }
    before.nodes.frame.children = ids
    for (let round = 0; round < 25; round++) assertReordersLikeTheScan(before, shuffled(random, ids), `random n=${count}`)
    for (let round = 0; round < 25; round++) {
      // Nearly the same list: one to six transpositions keep most ranks at 0 or 1.
      const children = ids.slice()
      for (let t = 0, swaps = 1 + Math.floor(random() * 6); t < swaps; t++) { const a = Math.floor(random() * count), b = Math.floor(random() * count); [children[a], children[b]] = [children[b], children[a]] }
      assertReordersLikeTheScan(before, children, `transpositions n=${count}`)
    }
  }
})

test('a long list that is already in order needs no index, and mismatches still decline', () => {
  const count = 512, before = wideDocument(count), ids = before.nodes.frame.children
  assert.deepEqual(compileEditOps(before, reordered(before, ids.slice())), { mode: 'ops', ops: [] })
  const settled = compileEditOps(before, reordered(before, [...ids.slice(0, 400), ...ids.slice(400).reverse()]))
  assert.deepEqual(settled.ops, scanReorderReference('frame', ids, [...ids.slice(0, 400), ...ids.slice(400).reverse()]))
  assertReordersLikeTheScan(before, [...ids.slice(0, count - 1), 'ghost'], 'unknown id')
  assertReordersLikeTheScan(before, ['ghost', ...ids.slice(1)], 'unknown id first')
  assertReordersLikeTheScan(before, [ids[1], ids[1], ...ids.slice(2)], 'repeated id')
  assertReordersLikeTheScan(before, [...ids.slice(1), ids[count - 2]], 'repeated id last')
  assertReordersLikeTheScan(before, ids.slice(1), 'removed child')
  const duplicated = clone(before)
  duplicated.nodes.frame.children[5] = ids[4]
  assertReordersLikeTheScan(duplicated, [...ids.slice(1), ids[0]], 'duplicated source')
  // The structural path that takes over declines exactly as it did before the index.
  for (const children of [[...ids.slice(0, count - 1), 'ghost'], [ids[1], ids[1], ...ids.slice(2)], ids.slice(1)]) {
    const batch = compileEditOps(before, reordered(before, children))
    assert.equal(batch.mode, 'replace')
    assert.match(batch.reason, /^compile failed: TypeError/)
  }
  assert.deepEqual(compileEditOps(duplicated, reordered(duplicated, [...ids.slice(1), ids[0]])), { mode: 'replace', reason: 'structure mismatch at frame' })
  // A scattered final indexes the ids, and the index must prove them unique itself.
  for (const children of [ids.slice().reverse(), [...ids.slice(count / 2), ...ids.slice(0, count / 2)]]) {
    assert.deepEqual(compileEditOps(duplicated, reordered(duplicated, children)), { mode: 'replace', reason: 'structure mismatch at frame' })
  }
  // Either proof of uniqueness has a case only it covers: two entries of the
  // duplicated list that swap never index the ids, and a reversed tail indexes
  // them with both duplicates already settled.
  const source = duplicated.nodes.frame.children
  for (const children of [[source[1], source[0], ...source.slice(2)], [...source.slice(0, count - (count >> 2)), ...source.slice(count - (count >> 2)).reverse()]]) {
    assert.deepEqual(compileEditOps(duplicated, reordered(duplicated, children)), { mode: 'replace', reason: 'structure mismatch at frame' })
  }
  assert.deepEqual(compileEditOps(duplicated, reordered(duplicated, duplicated.nodes.frame.children.slice())), { mode: 'ops', ops: [] })
  assert.deepEqual(compileEditOps(before, reordered(before, [...ids, 'extra'])), { mode: 'replace', reason: 'structure mismatch at frame' })
})

test('the structural path reorders a long list like the splice scan, op for op', () => {
  const count = 560, before = wideDocument(count), ids = before.nodes.frame.children
  const renamed = { ...before.nodes['layer-3'], name: 'renamed' }
  for (const children of [[...ids.slice(150), ...ids.slice(0, 150)], ids.slice().reverse(), reordered(before, reorderShapes['block-move'](ids)).nodes.frame.children]) {
    const batch = compileEditOps(before, reordered(before, children, { 'layer-3': renamed }))
    assert.equal(batch.mode, 'ops')
    assert.deepEqual(batch.ops.filter(op => op.type === 'reorderChild'), scanReorderReference('frame', ids, children))
    assert.deepEqual(batch.ops.filter(op => op.type !== 'reorderChild'), [{ type: 'setName', id: 'layer-3', name: 'renamed' }])
    const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
    const after = reordered(before, children, { 'layer-3': renamed })
    history.apply(0, after); assertProjection(graph, after)
    history.undo(); assertProjection(graph, before); history.redo(); assertProjection(graph, after)
  }
})

/** The augmented space exactly as the structural walk built it before the
 * diff-scoped walk: every node, page and the root, and the first lister of
 * each child. */
function augmentedReference(document) {
  const entries = new Map(), parentOf = new Map()
  const pseudo = (id, name, children) => ({ id, name, kind: 'page', transform: [1, 0, 0, 1, 0, 0], width: 0, height: 0, children,
    visible: true, locked: false, opacity: 1, blend: 'normal', fills: [], strokes: [], effects: [], radii: [0, 0, 0, 0],
    smoothing: 0, clip: false, mask: false, points: 0, innerRadius: 0, text: '', fontSize: 28 })
  entries.set(PAGES_ROOT_ID, pseudo(PAGES_ROOT_ID, PAGES_ROOT_ID, document.pages.map(p => p.id)))
  for (const page of document.pages) {
    entries.set(page.id, pseudo(page.id, page.name, [...page.children]))
    parentOf.set(page.id, PAGES_ROOT_ID)
    for (const child of page.children) if (!parentOf.has(child)) parentOf.set(child, page.id)
  }
  const nodes = document.nodes
  for (const id of Object.keys(nodes)) {
    const node = nodes[id]
    entries.set(id, node)
    const children = node.children
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      if (!parentOf.has(child)) parentOf.set(child, id)
    }
  }
  return { entries, parentOf }
}

/** The structural compile exactly as it ran before the diff-scoped walk: both
 * states augmented in full, every list copied, every entry visited. It stays
 * the reference the scoped walk is held to, op for op and replacement for
 * replacement. The scalar classification is a copy; the reorder sweep is the
 * splice scan, which is what the structural path runs for lists under 512. */
function fullWalkReference(before, after) {
  const ROOT = PAGES_ROOT_ID
  const CLIP = new Set(['frame', 'section', 'group', 'text', 'rectangle', 'rect', 'ellipse', 'polygon', 'star', 'line', 'path', 'vector', 'instance', 'boolean'])
  const MASK = new Set(['rectangle', 'rect', 'ellipse', 'polygon', 'star', 'line', 'path', 'vector'])
  const scalarOps = (id, a, b) => {
    const ops = []
    let resize = false
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (key === 'id') continue
      if (key === 'children') { if (!equalValue(a.children, b.children)) return null; continue }
      if (equalValue(a[key], b[key])) continue
      if (key === 'name') ops.push({ type: 'setName', id, name: b.name })
      else if (key === 'visible') ops.push({ type: 'setVisible', id, visible: b.visible })
      else if (key === 'opacity') {
        if (typeof b.opacity !== 'number' || !Number.isFinite(b.opacity)) return null
        ops.push({ type: 'setOpacity', id, opacity: b.opacity })
      } else if (key === 'transform') {
        if (b.transform.length !== 6 || Array.from(b.transform).some(v => typeof v !== 'number' || !Number.isFinite(v))) return null
        ops.push({ type: 'setTransform', id, matrix: [...b.transform] })
      } else if (key === 'width' || key === 'height') {
        if (b.network || typeof b.width !== 'number' || !Number.isFinite(b.width) || typeof b.height !== 'number' || !Number.isFinite(b.height)) return null
        resize = true
      } else if (key === 'blend') {
        if (typeof b.opacity !== 'number' || !Number.isFinite(b.opacity)) return null
        ops.push({ type: 'applyFacet', id, kind: 'blend', facet: { kind: 'blend', mode: b.blend, opacity: b.opacity } })
      }
      else if (key === 'clip') { if (!CLIP.has(b.kind)) return null; ops.push({ type: 'applyFacet', id, kind: 'clip', facet: { kind: 'clip', on: b.clip } }) }
      else if (key === 'mask' || key === 'maskType') {
        if (ops.some(op => op.type === 'applyFacet' && op.kind === 'mask')) continue
        if (!MASK.has(b.kind)) return null
        ops.push({ type: 'applyFacet', id, kind: 'mask', facet: { kind: 'mask', on: b.mask, maskType: b.maskType } })
      } else return null
    }
    if (resize) ops.push({ type: 'resize', id, width: b.width, height: b.height })
    return ops
  }
  const replace = reason => ({ mode: 'replace', reason })
  try {
    const from = augmentedReference(before), to = augmentedReference(after)
    const lists = new Map(), parents = new Map()
    for (const [id, node] of from.entries) { const copy = [...node.children]; lists.set(id, copy); for (const child of copy) parents.set(child, id) }
    const sim = {
      has: id => lists.has(id),
      list: id => lists.get(id) ?? [],
      insert(parent, index, node) {
        if (lists.has(node.id)) throw new Error(`op-sync: node ${node.id} already present`)
        const target = lists.get(parent)
        if (!target) throw new Error(`op-sync: insert parent ${parent} missing`)
        const copy = [...node.children]
        lists.set(node.id, copy)
        for (const child of copy) parents.set(child, node.id)
        const at = Math.min(index, target.length)
        target.splice(at, 0, node.id)
        parents.set(node.id, parent)
        return at
      },
      remove(id) {
        const own = lists.get(id)
        if (!own) throw new Error(`op-sync: removed node ${id} missing`)
        lists.delete(id)
        for (const child of own) if (parents.get(child) === id) parents.delete(child)
        const parent = parents.get(id)
        if (parent !== undefined) { parents.delete(id); const list = lists.get(parent); if (list) { const at = list.indexOf(id); if (at >= 0) list.splice(at, 1) } }
      },
      reorder(parent, from, to) {
        const list = lists.get(parent)
        if (!list || from >= list.length) return
        const [moved] = list.splice(from, 1)
        list.splice(Math.min(to, list.length), 0, moved)
      },
    }
    const sameChildren = (x, y) => x === y || (x.length === y.length && x.every((id, index) => id === y[index]))
    const insertIndexRanked = (current, ranks, id) => {
      const target = ranks.get(id) ?? -1
      let index = 0
      for (let i = 0; i < current.length; i++) { const rank = ranks.get(current[i]); if (rank !== undefined && rank < target) index++ }
      return index
    }
    const removed = [], paired = new Set(), scalar = []
    for (const id of from.entries.keys()) if (!to.entries.has(id)) removed.push(id)
    for (const id of to.entries.keys()) {
      if (id === ROOT || !from.entries.has(id)) continue
      const a = from.entries.get(id), b = to.entries.get(id)
      const parentMoved = from.parentOf.get(id) !== to.parentOf.get(id)
      if (!parentMoved && a === b) continue
      if (!parentMoved) {
        const childrenEqual = equalValue(a.children, b.children)
        if (equalValue({ ...a, children: [] }, { ...b, children: [] })) continue
        if (childrenEqual) {
          if (from.parentOf.get(id) === ROOT) {
            if (equalValue({ ...a, name: '' }, { ...b, name: '' })) { scalar.push({ type: 'setName', id, name: b.name }); continue }
          } else {
            const ops = scalarOps(id, a, b)
            if (ops) { scalar.push(...ops); continue }
            scalar.push({ type: 'updateNodeContent', id, node: b }); continue
          }
        }
      }
      paired.add(id)
    }
    const removalOps = []
    const depth = id => {
      let at = from.parentOf.get(id), count = 0
      const seen = new Set([id])
      while (at) {
        if (seen.has(at)) throw new Error(`op-sync: cyclic parent for ${id}`)
        seen.add(at)
        at = from.parentOf.get(at)
        count++
      }
      return count
    }
    for (const id of [...removed, ...paired].sort((x, y) => depth(y) - depth(x))) { sim.remove(id); removalOps.push({ type: 'removeNode', id }) }
    const insertOps = []
    let pending = [...to.entries.keys()].filter(id => !from.entries.has(id) || paired.has(id))
    const pendingSet = new Set(pending), ranksByParent = new Map()
    const finalRanks = parent => {
      let ranks = ranksByParent.get(parent)
      if (!ranks) {
        ranks = new Map()
        const children = to.entries.get(parent).children
        for (let i = 0; i < children.length; i++) if (!ranks.has(children[i])) ranks.set(children[i], i)
        ranksByParent.set(parent, ranks)
      }
      return ranks
    }
    let progress = true
    while (pending.length && progress) {
      progress = false
      const deferred = []
      for (let i = 0; i < pending.length; i++) {
        const id = pending[i], parent = to.parentOf.get(id)
        if (parent !== ROOT && pendingSet.has(parent)) { deferred.push(id); continue }
        const record = to.entries.get(id), children = record.children.filter(child => sim.has(child)), payload = { ...record, children }
        const index = sim.insert(parent, insertIndexRanked(sim.list(parent), finalRanks(parent), id), payload)
        insertOps.push({ type: 'insertNode', parent, index, node: payload })
        pendingSet.delete(id); progress = true
      }
      pending = deferred
    }
    if (pending.length) return replace('unresolved insert parents')
    const reorderSweep = []
    for (const [id, record] of to.entries) {
      if (sameChildren(sim.list(id), record.children)) continue
      const ops = scanReorderReference(id, sim.list(id), record.children)
      if (!ops) return replace(`structure mismatch at ${id}`)
      for (const op of ops) { reorderSweep.push(op); sim.reorder(op.parent, op.from, op.to) }
    }
    for (const id of to.entries.keys()) if (!sim.has(id)) return replace(`missing ${id}`)
    for (const [id, list] of lists) if (!to.entries.has(id) || !sameChildren(list, to.entries.get(id).children)) return replace(`structure mismatch at ${id}`)
    for (const op of scalar) if (op.type !== 'reorderChild' && op.type !== 'insertNode' && !sim.has(op.id)) return replace(`scalar target ${JSON.stringify(op.type)} missing`)
    return { mode: 'ops', ops: [...removalOps, ...insertOps, ...reorderSweep, ...scalar] }
  } catch (error) { return replace(`compile failed: ${String(error)}`) }
}

/** Whether the op compiler hands a pair to the structural walk: the same
 * base, and a removed record or a changed children list in the diff. */
function reachesTheWalk(before, after) {
  if (!equalValue({ ...before, nodes: undefined }, { ...after, nodes: undefined })) return false
  const patch = documentPatch(before, after)
  return Object.values(patch.nodes).some(record => !record) ||
    Object.entries(patch.nodes).some(([id, record]) => record && !equalValue(before.nodes[id]?.children, record.children))
}
const scopedWalk = (before, after) => scopeStructure(before, after, documentPatch(before, after), augmentedReference(before))
const describe = d => `page ${JSON.stringify(d.pages[0].children)} nodes ${Object.keys(d.nodes).map(id => `${id}:${JSON.stringify(d.nodes[id].children)}`).join(' ')}`

/** The scoped walk's after-state must read exactly as the full augmentation:
 * every entry, every parent, and the visited keys in key order. */
function assertReadsTheAfterState(before, after, label) {
  const scoped = scopedWalk(before, after)
  assert.ok(scoped, `${label} takes the scoped walk`)
  const full = augmentedReference(after), keys = Object.keys(after.nodes)
  const visited = [...scoped.to.entries.keys()]
  assert.deepEqual(visited, keys.filter(id => visited.includes(id)), `${label} visits keys in key order`)
  const named = Object.keys(documentPatch(before, after).nodes).filter(id => Object.hasOwn(after.nodes, id))
  assert.ok(named.length > 0 && named.every(id => visited.includes(id)), `${label} visits every named key`)
  for (const [id, record] of full.entries) {
    assert.equal(scoped.to.entries.has(id), true, `${label} has ${id}`)
    const read = scoped.to.entries.get(id)
    // Page entries are built afresh by each side, so they are compared by value.
    if (id === PAGES_ROOT_ID || after.pages.some(page => page.id === id)) assert.ok(equalValue(read, record), `${label} reads page ${id}`)
    else assert.equal(read, record, `${label} reads ${id}`)
    assert.equal(scoped.to.parentOf.get(id), full.parentOf.get(id), `${label} lists ${id} under`)
  }
  for (const id of augmentedReference(before).entries.keys()) if (!full.entries.has(id)) assert.equal(scoped.to.entries.has(id), false, `${label} lacks ${id}`)
}

test('the diff-scoped structural walk compiles exactly like the full walk on every pair of a small space', async () => {
  // Up to two nodes, x and y, and an id w that is never a node; every list,
  // the page's included, picks from x, y, w: 164 documents and 26,896 pairs.
  const lists = [[], ['x'], ['y'], ['w']], space = []
  for (const order of [[], ['x'], ['y'], ['x', 'y'], ['y', 'x']]) {
    const build = (i, nodes) => {
      if (i < order.length) { for (const list of lists) build(i + 1, { ...nodes, [order[i]]: node(order[i], list) }); return }
      for (const list of lists) space.push({ ...document(), pages: [{ id: 'page', name: 'P', children: list, background: '#fff' }], nodes })
    }
    build(0, {})
  }
  assert.equal(space.length, 164)
  let compared = 0, scoped = 0
  for (const before of space) for (const after of space) {
    if (!reachesTheWalk(before, after)) continue
    assert.deepEqual(compileEditOps(before, after), fullWalkReference(before, after), `${describe(before)} -> ${describe(after)}`)
    if (scopedWalk(before, after)) scoped++
    // A dereferenced WeakRef target stays alive until the job ends; end it now and then.
    if (++compared % 2000 === 0) await new Promise(resolve => setImmediate(resolve))
  }
  assert.ok(compared > 5000 && scoped > 2000 && scoped < compared, `${compared} pairs reach the walk, ${scoped} of them scoped`)
})

/** One random tree and one to three structural edits on it, handed back as
 * plain objects, frozen, or published the way the editor publishes an edit. */
function structuralEdit(random) {
  const count = 5 + Math.floor(random() * 20), nodes = {}, roots = []
  for (let i = 0; i < count; i++) {
    const id = 'n' + i
    nodes[id] = { ...node(id), kind: random() < 0.25 ? 'group' : 'rectangle' }
    const parent = i > 0 && random() < 0.8 ? 'n' + Math.floor(random() * i) : undefined
    if (parent) nodes[parent].children.push(id)
    else if (random() < 0.9) roots.push(id)
  }
  const before = { ...document(), pages: [{ id: 'page', name: 'P', children: roots, background: '#fff' }], nodes }
  const after = clone(before)
  const own = id => Object.hasOwn(after.nodes, id)
  const pick = xs => xs[Math.floor(random() * xs.length)]
  const listers = () => [after.pages[0], ...Object.values(after.nodes)]
  const listerOf = id => listers().find(holder => holder.children.includes(id))
  const subtree = (id, seen = new Set()) => own(id) && !seen.has(id) ? (seen.add(id), [id, ...after.nodes[id].children.flatMap(child => subtree(child, seen))]) : []
  const fresh = prefix => { let i = 0; while (own(prefix + i)) i++; return prefix + i }
  const edits = {
    delete() {
      const ids = Object.keys(after.nodes)
      if (!ids.length) return
      const id = pick(ids), lister = listerOf(id)
      if (lister) lister.children.splice(lister.children.indexOf(id), 1)
      for (const child of subtree(id)) delete after.nodes[child]
    },
    paste() {
      const holder = pick(listers()), added = []
      for (let i = 0, n = 2 + Math.floor(random() * 6); i < n; i++) {
        const id = fresh(`p${i}_`)
        added.push(id)
        after.nodes[id] = { ...node(id), kind: i % 3 ? 'rectangle' : 'group' }
        if (i) (random() < 0.6 ? after.nodes[pick(added.slice(0, i))] : holder).children.push(id)
      }
      holder.children.splice(Math.floor(random() * (holder.children.length + 1)), 0, added[0])
    },
    duplicate() {
      const ids = Object.keys(after.nodes)
      if (!ids.length) return
      const id = pick(ids), copy = subtree(id), names = new Map(copy.map(child => [child, fresh(child + '_copy_')]))
      for (const child of copy) after.nodes[names.get(child)] = { ...after.nodes[child], id: names.get(child), children: after.nodes[child].children.map(grand => names.get(grand) ?? grand) }
      const lister = listerOf(id)
      if (lister) lister.children.splice(lister.children.indexOf(id) + 1, 0, names.get(id))
      else after.pages[0].children.push(names.get(id))
    },
    group() {
      const options = listers().filter(holder => holder.children.length >= 2)
      if (!options.length) return
      const holder = pick(options), at = Math.floor(random() * (holder.children.length - 1)), id = fresh('group_')
      after.nodes[id] = { ...node(id, holder.children.slice(at, at + 2)), kind: 'group' }
      holder.children.splice(at, 2, id)
    },
    ungroup() {
      const ids = [...new Set(listers().flatMap(holder => holder.children))].filter(own)
      if (!ids.length) return
      const id = pick(ids), lister = listerOf(id)
      if (!lister) return
      lister.children.splice(lister.children.indexOf(id), 1, ...after.nodes[id].children)
      delete after.nodes[id]
    },
    reparent() {
      const ids = [...new Set(listers().flatMap(holder => holder.children))].filter(own)
      const from = ids.length ? listerOf(pick(ids)) : undefined
      const id = from && from.children.find(child => own(child)), to = pick(listers())
      if (!id || !from || to === after.nodes[id] || subtree(id).some(child => child !== id && after.nodes[child] === to)) return
      from.children.splice(from.children.indexOf(id), 1)
      to.children.splice(Math.floor(random() * (to.children.length + 1)), 0, id)
    },
    reorder() {
      const options = listers().filter(holder => holder.children.length >= 2)
      if (!options.length) return
      const children = pick(options).children
      for (let i = children.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [children[i], children[j]] = [children[j], children[i]] }
    },
  }
  const names = []
  for (let i = 0, n = random() < 0.3 ? 2 + Math.floor(random() * 2) : 1; i < n; i++) { const name = pick(Object.keys(edits)); names.push(name); edits[name]() }
  const roll = random()
  if (roll < 0.3) {
    assert.ok(freezeOwnedDocument(before) && freezeOwnedDocument(after), 'both states freeze')
    return [before, after, `frozen ${names.join('+')}`]
  }
  if (roll < 0.75) {
    // The producer names the changed records; the publication freezes them
    // over the immutable base and inherits the producer's witness.
    const changes = Object.fromEntries([
      ...Object.keys(after.nodes).filter(id => after.nodes[id] !== before.nodes[id]).map(id => [id, after.nodes[id]]),
      ...Object.keys(before.nodes).filter(id => !own(id)).map(id => [id, null]),
    ])
    assert.ok(freezeOwnedDocument(before), 'the base freezes')
    const draft = applyDocumentPatch(before, { nodes: changes, fields: { pages: after.pages } })
    const published = captureImmutableTransition(before, draft, Object.keys(changes))
    assert.ok(published, 'the edit publishes')
    inheritDocumentTransition(draft, published)
    return [before, published, `published ${names.join('+')}`]
  }
  return [before, after, `plain ${names.join('+')}`]
}

test('random structural edits compile exactly like the full walk, plain, frozen or published', async () => {
  const random = seeded(0x5c0de5d0)
  const modes = { plain: 0, frozen: 0, published: 0 }
  let compared = 0, scoped = 0
  for (let round = 0; round < 3000; round++) {
    const [before, after, label] = structuralEdit(random)
    modes[label.split(' ')[0]]++
    if (!reachesTheWalk(before, after)) continue
    assert.deepEqual(compileEditOps(before, after), fullWalkReference(before, after), `${label} #${round}: ${describe(before)} -> ${describe(after)}`)
    if (scopedWalk(before, after)) scoped++
    if (++compared % 500 === 0) await new Promise(resolve => setImmediate(resolve))
  }
  assert.ok(modes.plain > 500 && modes.frozen > 600 && modes.published > 1000, JSON.stringify(modes))
  // The trees list every child once, so every pair that reaches the walk is scoped.
  assert.ok(compared > 1500 && scoped > compared * 0.95, `${compared} pairs reach the walk, ${scoped} of them scoped`)
})

test('the walk is declined where the two states cannot be read exactly, and the full walk answers instead', () => {
  const base = () => ({ ...document(), pages: [{ id: 'page', name: 'P', children: ['frame', 'b'], background: '#fff' }],
    nodes: { frame: node('frame', ['a']), a: node('a'), b: node('b'), c: node('c') } })
  const declined = [
    ['a child listed twice before the edit', before => { before.nodes.frame.children = ['a', 'a'] }, after => { after.nodes.frame.children = ['a'] }],
    ['two named records claim one child', before => {}, after => { after.nodes.frame.children = ['a', 'c']; after.nodes.b.children = ['a'] }],
    ['a record the diff does not name still lists the child', before => {}, after => { after.nodes.b.children = ['a'] }],
    ['a page id is also a node', before => {}, after => { after.nodes.page = node('page', ['a']); after.nodes.frame.children = [] }],
    ['the root id is also a node', before => {}, after => { after.nodes[PAGES_ROOT_ID] = node(PAGES_ROOT_ID, ['a']); after.nodes.frame.children = [] }],
    ['a named record holds no array of children', before => {}, after => { after.nodes.b = { ...node('b'), children: 'a' }; after.nodes.frame.children = [] }],
  ]
  for (const [label, editBefore, editAfter] of declined) {
    const before = base()
    editBefore(before)
    const after = clone(before)
    editAfter(after)
    assert.equal(scopedWalk(before, after), undefined, label)
    assert.deepEqual(compileEditOps(before, after), fullWalkReference(before, after), label)
  }
  // A record without an array of children breaks the diff itself; the walk
  // is declined over such a space whichever diff is handed to it.
  const listless = base()
  listless.nodes.c.children = 'ab'
  const relisted = clone(listless)
  relisted.nodes.b.children = ['a']
  assert.equal(scopeStructure(listless, relisted, { nodes: Object.create(null), fields: {} }, augmentedReference(listless)), undefined)
  assert.equal(compileEditOps(listless, relisted).mode, 'replace')
  // A witness that leaves ids out is a producer bug the walk must survive:
  // the pasted record is in the after-state and in no diff.
  for (const named of [['b'], [], ['d']]) {
    const before = base(), after = clone(before)
    after.nodes.d = node('d')
    after.nodes.b.children = ['d']
    after.nodes.c = { ...node('c'), name: 'renamed' }
    assert.ok(freezeOwnedDocument(before), 'the base freezes')
    const published = captureImmutable(after)
    assert.ok(published, 'the edit captures')
    rememberDocumentTransition(before, published, named)
    assert.ok(Object.keys(documentPatch(before, published).nodes).length <= named.length, 'the diff names only what the witness does')
    assert.equal(scopedWalk(before, published), undefined, `a witness naming only ${JSON.stringify(named)}`)
    assert.deepEqual(compileEditOps(before, published), fullWalkReference(before, published), `a witness naming only ${JSON.stringify(named)}`)
  }
})

test('records that keep their identity leave the diff naming only the edit, and the walk still reads like the full one', () => {
  const start = () => ({ ...document(), pages: [{ id: 'page', name: 'P', children: ['frame', 'b'], background: '#fff' }],
    nodes: { frame: node('frame', ['a']), a: node('a'), b: node('b'), c: node('c', ['q']) } })
  // Each edit moves a from frame to b, so no child ends up listed twice.
  const move = { frame: node('frame', []), b: node('b', ['a']) }
  // Each pair comes with the same edit made ordinary, which the walk scopes:
  // the oddity alone declines it.
  const plain = { frame: node('frame', []), b: node('b', ['a']), c: node('c') }
  const declined = [
    ['a list-less record the edit leaves alone', { c: node('c', ['q']) }, before => { before.nodes.c.children = { length: 1, 0: 'q' } }, plain],
    ['a list-less record the edit names', {}, () => {}, { ...plain, c: { ...node('c'), children: { length: 2, 0: 'a', 1: 'b' } } }],
    ['a record whose children are a string', {}, () => {}, { ...plain, c: { ...node('c'), children: 'ab' } }],
    ['a key that holds no record', {}, () => {}, { ...plain, hole: undefined }],
  ]
  for (const [label, madeOrdinary, edit, changes] of declined) {
    // Records the edit did not replace are shared, so the diff names nothing else.
    const shared = (before, replaced) => ({ ...before, nodes: { ...before.nodes, ...replaced } })
    const before = start()
    edit(before)
    const after = shared(before, changes)
    assert.equal(scopedWalk(before, after), undefined, label)
    assert.deepEqual(compileEditOps(before, after), fullWalkReference(before, after), label)
    const alike = shared(start(), { ...plain, ...madeOrdinary })
    assert.ok(scopedWalk(start(), alike), `${label}, made ordinary`)
    assert.deepEqual(compileEditOps(start(), alike), fullWalkReference(start(), alike), `${label}, made ordinary`)
  }
  for (const odd of ['undefined', 'null']) {
    const before = start()
    const after = { ...before, nodes: { ...before.nodes, [odd]: node(odd), orphan: node('orphan') } }
    const batch = compileEditOps(before, after)
    assert.match(batch.reason, /^compile failed: TypeError/)
    assert.deepEqual(batch, fullWalkReference(before, after), `an orphan insert beside a node named ${odd}`)
  }
  // An orphan that gains a record is inserted under the record that always
  // listed it, which duplicates it there: the full walk reports that parent,
  // or whichever mismatching record comes first in key order. The parent is
  // touched without being named, so the scoped walk must sweep it in place.
  // `first` is the record the after-state's key order visits first.
  for (const [parent, first, expected] of [['P', 'P', 'structure mismatch at P'], ['z', 'x', 'structure mismatch at x']]) {
    const lister = { [parent]: node(parent, ['a', 'c']), a: node('a') }, other = { x: node('x', ['q']), q: node('q') }
    const gained = { ...document(), pages: [{ id: 'page', name: 'P', children: [parent, 'x'], background: '#fff' }],
      nodes: first === parent ? { ...lister, ...other } : { ...other, ...lister } }
    const adopted = { ...gained, nodes: { ...gained.nodes, c: node('c') } }
    assert.deepEqual(compileEditOps(gained, adopted), { mode: 'replace', reason: `structure mismatch at ${parent}` })
    assert.deepEqual(compileEditOps(gained, adopted), fullWalkReference(gained, adopted))
    assertReadsTheAfterState(gained, adopted, 'an orphan gains a record')
    const mislisted = { ...gained, nodes: { ...gained.nodes, c: node('c'), x: node('x', ['q', 'zzz']) } }
    assert.deepEqual(compileEditOps(gained, mislisted), { mode: 'replace', reason: expected })
    assert.deepEqual(compileEditOps(gained, mislisted), fullWalkReference(gained, mislisted))
  }
})

test('a removal the diff misses cannot mislead the walk: a node named like an inherited property', () => {
  // The diff's own scan reads after.nodes[id] to find a removed id, and an
  // inherited property of a plain object is not absent. The walk derives
  // removals from the after-state's keys instead, so it must not depend on
  // whether the diff reported this one.
  const base = () => ({ ...document(), pages: [{ id: 'page', name: 'P', children: ['constructor'], background: '#fff' }],
    nodes: { constructor: node('constructor', ['x']), x: node('x'), y: node('y') } })
  const edits = [
    ['the container goes and its child is orphaned', after => { delete after.nodes.constructor }],
    ['the container goes and its child lists it', after => { delete after.nodes.constructor; after.nodes.x.children = ['constructor'] }],
    ['the container goes and another record changes', after => { delete after.nodes.constructor; after.nodes.y.children = ['x'] }],
  ]
  for (const [label, edit] of edits) {
    const before = base(), after = clone(before)
    edit(after)
    assert.equal(Object.hasOwn(after.nodes, 'constructor'), false, label)
    assert.deepEqual(compileEditOps(before, after), fullWalkReference(before, after), label)
  }
})

/** Three boards of two groups of three groups of four leaves, and a board of loose leaves. */
function boardsDocument() {
  const nodes = {}, add = (id, kind, children) => { nodes[id] = { ...node(id, children), kind }; return id }
  const page = []
  for (let b = 0; b < 3; b++) {
    const groups = []
    for (let g = 0; g < 2; g++) {
      const inners = []
      for (let h = 0; h < 3; h++) { const id = `b${b}/g${g}/h${h}`; inners.push(add(id, 'group', Array.from({ length: 4 }, (_, l) => add(`${id}/l${l}`, 'rectangle', [])))) }
      groups.push(add(`b${b}/g${g}`, 'group', inners))
    }
    page.push(add(`b${b}`, 'frame', groups))
  }
  page.push(add('flat', 'frame', Array.from({ length: 60 }, (_, l) => add(`flat/l${l}`, 'rectangle', []))))
  return { ...document(), pages: [{ id: 'page', name: 'P', children: page, background: '#fff' }], nodes }
}
/** Drop a record and its listed descendants from the holder that lists them first. */
function cut(after, id) {
  const own = child => Object.hasOwn(after.nodes, child)
  const gone = [id, ...after.nodes[id].children.flatMap(function descend(child) { return own(child) ? [child, ...after.nodes[child].children.flatMap(descend)] : [] })]
  for (const holder of [after.pages[0], ...Object.values(after.nodes)]) {
    const at = holder.children.indexOf(id)
    if (at >= 0) { holder.children.splice(at, 1); break }
  }
  for (const child of gone) delete after.nodes[child]
}

test('delete, paste, duplicate, group, ungroup and reparent take the scoped walk and read the after-state exactly', () => {
  const edits = {
    'delete a leaf': after => cut(after, 'b0/g0/h0/l1'),
    'delete a group': after => cut(after, 'b1/g1'),
    'paste 200 nodes': after => {
      const root = 'pasted', added = { [root]: { ...node(root, []), kind: 'group' } }
      for (let h = 0; h < 20; h++) {
        const id = `${root}/h${h}`
        added[root].children.push(id)
        added[id] = { ...node(id, []), kind: 'group' }
        for (let l = 0; l < (h < 19 ? 9 : 8); l++) { const leaf = `${id}/l${l}`; added[id].children.push(leaf); added[leaf] = { ...node(leaf), kind: 'rectangle' } }
      }
      assert.equal(Object.keys(added).length, 200)
      Object.assign(after.nodes, added)
      const holder = after.nodes['b0/g1/h2']
      holder.children.splice(2, 0, root)
    },
    'duplicate a group': after => {
      const source = after.nodes['b2/g0/h1'], copy = source.id + '_copy'
      after.nodes[copy] = { ...source, id: copy, children: source.children.map(leaf => `${copy}/l${leaf.slice(-1)}`) }
      for (const leaf of source.children) after.nodes[`${copy}/l${leaf.slice(-1)}`] = { ...after.nodes[leaf], id: `${copy}/l${leaf.slice(-1)}` }
      const holder = after.nodes['b2/g0']
      holder.children.splice(holder.children.indexOf(source.id) + 1, 0, copy)
    },
    'group 50 siblings': after => {
      const holder = after.nodes.flat, taken = holder.children.slice(5, 55), id = 'grouped'
      after.nodes[id] = { ...node(id, taken), kind: 'group' }
      holder.children.splice(5, 50, id)
    },
    'ungroup a group': after => {
      const holder = after.nodes['b1/g0'], id = 'b1/g0/h2', own = after.nodes[id].children
      holder.children.splice(holder.children.indexOf(id), 1, ...own)
      delete after.nodes[id]
    },
    'reparent a group to another frame': after => {
      const id = 'b2/g1/h0', from = after.nodes['b2/g1'], to = after.nodes.b0
      from.children.splice(from.children.indexOf(id), 1)
      to.children.splice(1, 0, id)
    },
  }
  const template = boardsDocument()
  for (const [label, edit] of Object.entries(edits)) {
    const before = clone(template), after = clone(before)
    edit(after)
    const batch = compileEditOps(before, after)
    assert.equal(batch.mode, 'ops', label)
    assert.ok(batch.ops.length > 0, label)
    assert.deepEqual(batch, fullWalkReference(before, after), label)
    assertReadsTheAfterState(before, after, label)
  }
  // The same edits as the editor publishes them: frozen, with a witness.
  for (const label of ['delete a group', 'paste 200 nodes', 'group 50 siblings']) {
    const before = clone(template), after = clone(before)
    edits[label](after)
    assert.ok(freezeOwnedDocument(before), 'the base freezes')
    const changes = Object.fromEntries([
      ...Object.keys(after.nodes).filter(id => after.nodes[id] !== before.nodes[id]).map(id => [id, after.nodes[id]]),
      ...Object.keys(before.nodes).filter(id => !Object.hasOwn(after.nodes, id)).map(id => [id, null]),
    ])
    const draft = applyDocumentPatch(before, { nodes: changes, fields: {} })
    const published = captureImmutableTransition(before, draft, Object.keys(changes))
    assert.ok(published, 'the edit publishes')
    inheritDocumentTransition(draft, published)
    assert.deepEqual(compileEditOps(before, published), fullWalkReference(before, published), `published ${label}`)
    assertReadsTheAfterState(before, published, `published ${label}`)
  }
})

test('scoped structural edits apply, undo and redo to the exact trees', () => {
  const before = boardsDocument()
  const deleted = clone(before)
  cut(deleted, 'b1/g1')
  const pasted = clone(deleted)
  pasted.nodes.new = { ...node('new', ['new/a', 'new/b']), kind: 'group' }
  pasted.nodes['new/a'] = { ...node('new/a'), kind: 'rectangle' }
  pasted.nodes['new/b'] = { ...node('new/b'), kind: 'rectangle' }
  pasted.nodes['b2/g0'].children.splice(1, 0, 'new')
  const grouped = clone(pasted)
  grouped.nodes.grouped = { ...node('grouped', grouped.nodes.flat.children.slice(0, 50)), kind: 'group' }
  grouped.nodes.flat.children.splice(0, 50, 'grouped')
  const graph = new MemoryGraph(before), history = createGraphHistoryState(before, graph)
  for (const [step, state] of [[0, deleted], [1, pasted], [2, grouped]]) {
    history.apply(step, state); assertProjection(graph, state)
  }
  history.undo(); assertProjection(graph, pasted)
  history.undo(); assertProjection(graph, deleted)
  history.undo(); assertProjection(graph, before)
  history.redo(); assertProjection(graph, deleted)
  history.redo(); assertProjection(graph, pasted)
  history.redo(); assertProjection(graph, grouped)
})
