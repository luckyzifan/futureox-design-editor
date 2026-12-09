import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument } from '../model'
import { PreviewLayout } from './preview-layout'
import { documentPatch } from '../document-patch'

/** The bounded resize draft must stay a strict opt-in: only the exact string
 * '1' may change how PreviewLayout.prepare materializes its publication, and
 * even that route must publish the same complete document. These tests pin the
 * baseline publication identity and keep guarding the negative controls. */
const FLAG = 'VITE_DESIGN_BOUNDED_RESIZE_PREVIEW'

afterEach(() => {
  vi.unstubAllEnvs()
})

/** Paint records carry random ids; pin them so byte comparisons across
 * independent runs only ever see real content differences. */
function stabilizePaintIds(doc: DesignDocument) {
  for (const [id, n] of Object.entries(doc.nodes)) {
    n.fills?.forEach((paint, index) => { paint.id = `${id}-fill-${index}` })
    n.strokes?.forEach((stroke, index) => { stroke.paint.id = `${id}-stroke-${index}` })
  }
}

/** Explicit ids so two independent runs can be compared byte for byte. */
function fixture() {
  const doc = blank()
  doc.id = 'doc-resize-equivalence'
  doc.pages[0].id = 'page-0'
  const root = node('frame', 12, 10, 200, 150)
  root.id = 'root'
  const child = node('rectangle', 10, 20, 40, 30)
  child.id = 'child'
  const staticRoot = node('frame', 300, 0, 100, 100)
  staticRoot.id = 'static'
  root.children = [child.id]
  child.constraints = { horizontal: 'scale', vertical: 'stretch', referenceWidth: 200, referenceHeight: 150 }
  doc.nodes = Object.fromEntries([root, child, staticRoot].map(n => [n.id, n]))
  doc.pages[0].children = [root.id, staticRoot.id]
  stabilizePaintIds(doc)
  return { doc, root: root.id, child: child.id, staticRoot: staticRoot.id }
}

/** A resize island with derived fields: auto layout parent, a text leaf, a
 * rotated node and a group child. Covers width/height/transform patches that
 * carry derived layout fields (sizing, wrap, paths). */
function richFixture() {
  const doc = blank()
  doc.id = 'doc-resize-equivalence-rich'
  doc.pages[0].id = 'page-0'
  const flow = node('frame', 0, 0, 400, 300)
  flow.id = 'flow'
  flow.layout = { ...defaultLayout(), mode: 'vertical' }
  const text = node('text', 10, 10, 200, 40)
  text.id = 'text'
  text.sizing = { ...defaultSizing(), width: 'fill' }
  const rotated = node('rectangle', 10, 60, 80, 40)
  rotated.id = 'rotated'
  rotated.transform = [0.8, 0.6, -0.6, 0.8, 10, 60]
  const group = node('group', 10, 120, 120, 80)
  group.id = 'group'
  const leaf = node('rectangle', 0, 0, 50, 50)
  leaf.id = 'leaf'
  group.children = [leaf.id]
  flow.children = [text.id, rotated.id, group.id]
  const staticRoot = node('frame', 500, 0, 100, 100)
  staticRoot.id = 'static'
  doc.nodes = Object.fromEntries([flow, text, rotated, group, leaf, staticRoot].map(n => [n.id, n]))
  doc.pages[0].children = [flow.id, staticRoot.id]
  stabilizePaintIds(doc)
  const island = ['flow', 'text', 'rotated', 'group', 'leaf']
  return { doc, island, staticRoot: staticRoot.id }
}

type FlagSetting = { set: false } | { set: true; value: string | number }

function stubFlag(setting: FlagSetting) {
  if (!setting.set) vi.stubEnv(FLAG, undefined)
  else vi.stubEnv(FLAG, typeof setting.value === 'number' ? String(setting.value) : setting.value)
}

function runGesture(setting: FlagSetting) {
  stubFlag(setting)
  const f = fixture()
  const editor = new Editor(f.doc)
  try {
    editor.select([f.root])
    editor.begin('缩放图层')
    const published: DesignDocument[] = []
    for (const width of [240, 280, 180]) {
      expect(editor.preview({ [f.root]: { width, height: 170 } })).toBe(true)
      published.push(editor.state.doc)
    }
    editor.commit()
    const afterCommit = JSON.stringify(editor.state.doc)
    editor.undo()
    const afterUndo = JSON.stringify(editor.state.doc)
    editor.redo()
    const afterRedo = JSON.stringify(editor.state.doc)
    return { published, base: f.doc, afterCommit, afterUndo, afterRedo }
  } finally {
    editor.dispose()
  }
}

test('baseline resize preview publishes a complete document that shares every unchanged record by identity', () => {
  const f = fixture()
  const plan = new PreviewLayout(f.doc)
  const published = plan.prepare({ [f.root]: { width: 240, height: 170 } })
  if (!published) throw new Error('plain resize preview must publish')
  expect(Object.keys(published.nodes).length).toBe(3)
  expect(published.nodes[f.staticRoot]).toBe(f.doc.nodes[f.staticRoot])
  expect(published.nodes[f.root]).not.toBe(f.doc.nodes[f.root])
  expect(published.nodes[f.child]).not.toBe(f.doc.nodes[f.child])
  // The producer witness covers exactly the resolved island records.
  expect(Object.keys(documentPatch(f.doc, published).nodes).sort()).toEqual([f.child, f.root])
  // The published pages keep the unrelated root.
  expect(published.pages[0].children).toEqual([f.root, f.staticRoot])
})

test('baseline rich resize keeps resolved changes inside the island and unrelated roots by identity', () => {
  const f = richFixture()
  const plan = new PreviewLayout(f.doc)
  const published = plan.prepare({ flow: { width: 520 } })
  if (!published) throw new Error('rich resize preview must publish')
  expect(published.nodes[f.staticRoot]).toBe(f.doc.nodes[f.staticRoot])
  const changed = Object.keys(documentPatch(f.doc, published).nodes).sort()
  expect(changed.length).toBeGreaterThan(0)
  for (const id of changed) expect(f.island, `changed record ${id} must stay inside the island`).toContain(id)
})

test('resize preview, commit, undo and redo are byte-identical between independent runs', () => {
  const first = runGesture({ set: false })
  const second = runGesture({ set: false })
  expect(JSON.stringify(first.published)).toBe(JSON.stringify(second.published))
  expect(first.afterCommit).toBe(second.afterCommit)
  expect(first.afterUndo).toBe(second.afterUndo)
  expect(first.afterRedo).toBe(second.afterRedo)
  // Unrelated records stay shared with the pre-gesture snapshot throughout.
  for (const doc of first.published) expect(doc.nodes.static).toBe(first.base.nodes.static)
})

test.each([undefined, '', '0', 'true', 1])('negative control: flag value %j keeps the exact baseline publication and commit bytes', value => {
  const baseline = runGesture({ set: false })
  const flagged = runGesture({ set: true, value })
  expect(JSON.stringify(flagged.published)).toBe(JSON.stringify(baseline.published))
  expect(flagged.afterCommit).toBe(baseline.afterCommit)
  expect(flagged.afterUndo).toBe(baseline.afterUndo)
  expect(flagged.afterRedo).toBe(baseline.afterRedo)
})
