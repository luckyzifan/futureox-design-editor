import { deepStrictEqual } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { Editor } from './engine'
import { scene, SpatialIndex, unionBounds } from './geometry'
import { interactionPatchedDocument } from './kernel/interaction-document-source'
import { blank, node, type DesignDocument, type DesignNode, type Matrix } from './model'

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${n.toString(16).padStart(12, '0')}`

// Independent paint roots with rotated and reflected groups. Keep all IDs
// deterministic so both worktrees can replay and hash identical publications.
function boards(count: number, schema: 2 | 38) {
  const doc = blank('Nested poses'), moving: string[] = []
  let serial = 0
  doc.schemaVersion = schema
  doc.id = id(++serial)
  doc.pages[0].id = id(++serial)
  const add = (item: DesignNode, parent?: DesignNode) => {
    item.id = id(++serial)
    for (const fill of item.fills) fill.id = id(++serial)
    doc.nodes[item.id] = item
    const owner = parent ?? doc.pages[0]
    owner.children.push(item.id)
    return item
  }
  for (let board = 0; board < 10; board++) {
    const frame = add(node('frame', 960.25 * board, 0, 960, 1440))
    const group = add(node('group', 0, 0, 120, 120), frame)
    group.transform = [-.8, .6, .6, .8, 73.375, 2.125]
    for (let j = 0; j < count / 10; j++) {
      const item = add(node(j % 3 ? 'rectangle' : 'ellipse', j % 40 * 23.25,
        Math.floor(j / 40) * 27.75, 19.5, 21.25), j < 8 ? group : frame)
      if (j === 0) moving.push(item.id)
    }
  }
  return { doc, moving }
}

function check(snapshot: ReturnType<CanvasSceneSnapshots['currentScene']>, doc: DesignDocument) {
  const cold = scene(structuredClone(doc), doc.pages[0].id), index = new SpatialIndex(cold)
  deepStrictEqual(snapshot.entries, cold)
  deepStrictEqual(snapshot.overview, unionBounds(cold.filter(e => e.depth === 0).map(e => e.bounds)))
  for (const x of [-32, 224, 2400, 8600]) {
    const rect = { x, y: -256, width: 512, height: 768 }
    deepStrictEqual(snapshot.index.query(rect), index.query(rect))
  }
}

test('nested presentation replaces only moving subtrees and ancestor group bounds', () => {
  const { doc, moving } = boards(100, 38), page = doc.pages[0]
  const frame = doc.nodes[page.children[0]], group = doc.nodes[frame.children[0]]
  const [first, sibling, mask, hidden] = group.children
  doc.nodes[mask].mask = true
  doc.nodes[hidden].visible = false
  group.locked = true
  const editor = new Editor(blank())
  try {
    editor.load(doc)
    const base = editor.state.doc, store = new CanvasSceneSnapshots()
    store.begin(editor, editor.sessionGeneration, page.id, true)
    const initial = store.currentScene(base, page.id)
    void initial.index
    const pose = (ids: string[]) => {
      const transform: Matrix = [.625, .875, -1.25, .5, 360.375, -63.625]
      const next = interactionPatchedDocument(base, Object.fromEntries(ids.map(id => [id, { transform }])))
      const displayed = store.displayedScene(next, page.id)!
      check(displayed, next)
      return displayed
    }
    const a = pose([first])
    expect(a.entry(sibling)).toBe(initial.entry(sibling))
    expect(a.entry(mask)).toBe(initial.entry(mask))
    expect(a.entry(group.id)!.bounds).not.toEqual(initial.entry(group.id)!.bounds)
    expect(a.entry(group.id)!.hitBounds).toEqual(initial.entry(group.id)!.hitBounds)
    expect(a.entry(first)!.locked).toBe(true)
    // Switching targets must undo the previous pose. A posed ancestor owns
    // all descendants, even when a child is also present in the patch.
    pose([sibling, moving[5]])
    pose([first, group.id, page.children[7]])
    pose([mask, sibling])
    pose([hidden])
    check(initial, base)
  } finally { editor.dispose() }
})

// Optional same-input CPU comparison on either revision. Wall intervals cover
// Editor.preview and the Canvas geometry/index consumers separately, without
// GUI, GPU, profiling or verification work inside the sample.
const metrics = process.env.CANVAS_NESTED_POSE_METRICS === '1'
for (const schema of [2, 38] as const) {
  test.each(metrics ? [300, 3000, 20000] : [100])(`replay schema ${schema} nested poses for %i leaves`, count => {
    const { doc, moving } = boards(count, schema), editor = new Editor(blank())
    try {
      editor.load(doc)
      const base = editor.state.doc, page = editor.state.page, store = new CanvasSceneSnapshots()
      store.begin(editor, editor.sessionGeneration, page, true)
      const initial = store.currentScene(base, page)
      void initial.index
      void initial.overview
      editor.begin('Nested affine gesture')
      const previewMs: number[] = [], sceneMs: number[] = []
      let current = initial
      for (let i = 0; i < 11; i++) {
        const t = i % 2 ? -i : i
        const transform: Matrix = [1, .0625 * t, -.0625 * t, 1, 7.125 + t, -9.75 + t]
        const patches = Object.fromEntries(moving.map(id => [id, { transform }]))
        const start = performance.now()
        const accepted = editor.preview(patches)
        const published = performance.now()
        current = store.currentScene(editor.state.doc, page, base)
        void current.index
        void current.overview
        const end = performance.now()
        expect(accepted).toBe(true)
        if (i >= 2) { previewMs.push(published - start); sceneMs.push(end - published) }
      }
      check(current, editor.state.doc)
      if (metrics) {
        const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
        const replaced = current.entries.filter(entry => initial.entry(entry.id) !== entry).length
        console.info('NESTED_POSE_CPU', JSON.stringify({ count, schema, previewMs, sceneMs, replaced,
          input: hash(base), entries: hash(current.entries), output: hash(editor.state.doc) }))
      }
      editor.cancel()
      expect(editor.state.doc).toBe(base)
      expect(store.currentScene(base, page)).toBe(initial)
    } finally { editor.dispose() }
  }, 120_000)
}
