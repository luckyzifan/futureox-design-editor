import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument, type DesignNode } from '../model'
import { PreviewLayout } from './preview-layout'
import { documentPatch, documentTransitionNodeIds } from '../document-patch'
import { produceBoundedResizeDraft } from './resize-preview-draft'

/** Transparent invocation counter for the full document draft producer. The
 * bounded opt-in route must replace it entirely inside PreviewLayout.prepare. */
const draftCalls = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../document-patch', async importOriginal => {
  const actual = await importOriginal<typeof import('../document-patch')>()
  return {
    ...actual,
    produceDocumentDraft: (before: DesignDocument, recipe: (draft: DesignDocument) => void) => {
      draftCalls.calls++
      return actual.produceDocumentDraft(before, recipe)
    },
  }
})

/** The bounded resize draft must stay a strict opt-in: only the exact string
 * '1' may change how PreviewLayout.prepare materializes its publication, and
 * even that route must publish the same complete document. These tests pin the
 * baseline publication identity and keep guarding the negative controls. */
const FLAG = 'VITE_DESIGN_BOUNDED_RESIZE_PREVIEW'
const envRecord = import.meta.env as Record<string, unknown>
let savedFlag: { value: unknown; present: boolean } | null = null

function stubFlag(setting: { set: false } | { set: true; value: string | number | undefined }) {
  if (savedFlag) {
    if (savedFlag.present) envRecord[FLAG] = savedFlag.value
    else delete envRecord[FLAG]
  }
  savedFlag = { value: envRecord[FLAG], present: Object.hasOwn(envRecord, FLAG) }
  if (!setting.set) delete envRecord[FLAG]
  else envRecord[FLAG] = setting.value
}

afterEach(() => {
  if (savedFlag) {
    if (savedFlag.present) envRecord[FLAG] = savedFlag.value
    else delete envRecord[FLAG]
    savedFlag = null
  }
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

function runGesture(setting: { set: false } | { set: true; value: string | number | undefined }) {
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

/** Width/transform/height patches over the derived-field island. */
function runRichGesture(setting: { set: false } | { set: true; value: string | number | undefined }) {
  stubFlag(setting)
  const f = richFixture()
  const editor = new Editor(f.doc)
  try {
    editor.select(['flow'])
    editor.begin('缩放图层')
    const published: DesignDocument[] = []
    const samples: Record<string, Partial<DesignNode>>[] = [
      { flow: { width: 520 } },
      { flow: { width: 360, height: 240 } },
      { flow: { width: 300, height: 420, transform: [1, 0, 0, 1, 20, 10] } },
    ]
    for (const patch of samples) {
      expect(editor.preview(patch)).toBe(true)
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

test('opt-in bounded draft publishes the byte-identical document, commit, undo and redo', () => {
  const baseline = runGesture({ set: false })
  const bounded = runGesture({ set: true, value: '1' })
  // Every published preview frame: full JSON equality.
  expect(JSON.stringify(bounded.published)).toBe(JSON.stringify(baseline.published))
  expect(bounded.afterCommit).toBe(baseline.afterCommit)
  expect(bounded.afterUndo).toBe(baseline.afterUndo)
  expect(bounded.afterRedo).toBe(baseline.afterRedo)
  // Render-relevant fields, per node: transform, size, children order.
  for (let frame = 0; frame < bounded.published.length; frame++) {
    const left = bounded.published[frame], right = baseline.published[frame]
    expect(Object.keys(left.nodes)).toEqual(Object.keys(right.nodes))
    for (const [id, node] of Object.entries(left.nodes)) {
      const other = right.nodes[id]
      expect(node.transform).toEqual(other.transform)
      expect(node.width).toBe(other.width)
      expect(node.height).toBe(other.height)
      expect(node.children).toEqual(other.children)
      expect(node).toEqual(other)
    }
    // Unrelated records keep their identity with the shared base.
    expect(left.nodes.static).toBe(bounded.base.nodes.static)
    // The producer witness covers exactly the same island records.
    expect(JSON.stringify(documentPatch(bounded.base, left)))
      .toBe(JSON.stringify(documentPatch(baseline.base, right)))
  }
  // The derived-field island (auto layout parent, text leaf, rotated node,
  // group child) stays byte-identical across flag settings too.
  const richBaseline = runRichGesture({ set: false })
  const richBounded = runRichGesture({ set: true, value: '1' })
  expect(JSON.stringify(richBounded.published)).toBe(JSON.stringify(richBaseline.published))
  expect(richBounded.afterCommit).toBe(richBaseline.afterCommit)
  expect(richBounded.afterUndo).toBe(richBaseline.afterUndo)
  expect(richBounded.afterRedo).toBe(richBaseline.afterRedo)
  for (const doc of richBounded.published) expect(doc.nodes.static).toBe(richBounded.base.nodes.static)
})

test('direct prepare equivalence: the bounded publication is the same document with the same witness', () => {
  stubFlag({ set: false })
  const plain = fixture()
  const plainPublished = new PreviewLayout(plain.doc).prepare({ [plain.root]: { width: 260, height: 190 } })
  stubFlag({ set: true, value: '1' })
  const bounded = fixture()
  const boundedPublished = new PreviewLayout(bounded.doc).prepare({ [bounded.root]: { width: 260, height: 190 } })
  if (!plainPublished || !boundedPublished) throw new Error('both routes must publish')
  expect(JSON.stringify(boundedPublished)).toBe(JSON.stringify(plainPublished))
  for (const [id, record] of Object.entries(boundedPublished.nodes)) {
    // Identical content, and unchanged records stay shared with the base.
    expect(record).toEqual(plainPublished.nodes[id])
    if (plainPublished.nodes[id] === plain.doc.nodes[id]) expect(record).toBe(bounded.doc.nodes[id])
    else expect(record).not.toBe(bounded.doc.nodes[id])
  }
  expect(JSON.stringify(documentPatch(bounded.doc, boundedPublished)))
    .toBe(JSON.stringify(documentPatch(plain.doc, plainPublished)))
})

test('bounded draft counting: no full document draft per frame and fresh records stay island-bounded at any document size', () => {
  const buildScaled = (staticRoots: number) => {
    const doc = blank()
    doc.id = 'doc-resize-scaled'
    doc.pages[0].id = 'page-0'
    const root = node('frame', 0, 0, 200, 150)
    root.id = 'root'
    const child = node('rectangle', 10, 20, 40, 30)
    child.id = 'child'
    root.children = [child.id]
    child.constraints = { horizontal: 'scale', vertical: 'stretch', referenceWidth: 200, referenceHeight: 150 }
    const entries: [string, typeof root][] = [['root', root], ['child', child]]
    doc.pages[0].children = ['root']
    for (let i = 0; i < staticRoots; i++) {
      const filler = node('frame', 600 + i, 0, 20, 20)
      filler.id = `filler-${i}`
      entries.push([filler.id, filler])
      doc.pages[0].children.push(filler.id)
    }
    doc.nodes = Object.fromEntries(entries)
    stabilizePaintIds(doc)
    return doc
  }
  const frames = [240, 280, 180]
  for (const staticRoots of [50, 500, 2000]) {
    stubFlag({ set: true, value: '1' })
    draftCalls.calls = 0
    const doc = buildScaled(staticRoots)
    const plan = new PreviewLayout(doc)
    for (const width of frames) {
      const published = plan.prepare({ root: { width, height: 170 } })
      if (!published) throw new Error('bounded resize preview must publish')
      // The publication stays a complete own-property table.
      expect(Object.keys(published.nodes).length).toBe(staticRoots + 2)
      expect(Object.getPrototypeOf(published.nodes)).toBe(Object.prototype)
      // Fresh records per frame are exactly the resolved island records,
      // independent of the total document size.
      let fresh = 0
      for (const [id, record] of Object.entries(published.nodes)) if (record !== doc.nodes[id]) fresh++
      expect(fresh, `fresh records must stay island-bounded (${staticRoots} static roots)`).toBe(2)
    }
    expect(draftCalls.calls, `bounded route must not run the full document draft (${staticRoots} static roots)`).toBe(0)
    stubFlag({ set: false })
    draftCalls.calls = 0
    const baselineDoc = buildScaled(staticRoots)
    const baselinePlan = new PreviewLayout(baselineDoc)
    for (const width of frames) baselinePlan.prepare({ root: { width, height: 170 } })
    expect(draftCalls.calls, `baseline route runs one full document draft per frame (${staticRoots} static roots)`).toBe(frames.length)
  }
})

test('produceBoundedResizeDraft declines non-plain tables and returns the base when nothing resolved', () => {
  const doc = fixture().doc
  expect(produceBoundedResizeDraft(doc, {})).toBe(doc)
  // A document whose node table has an exotic prototype is not directly
  // spreadable; the caller keeps the established full draft route.
  const exoticNodes = Object.create({ inherited: true }) as DesignDocument['nodes']
  Object.assign(exoticNodes, doc.nodes)
  expect(produceBoundedResizeDraft({ ...doc, nodes: exoticNodes }, { root: doc.nodes.root })).toBeUndefined()
  // A symbol-keyed document wrapper is equally declined.
  const symbolDoc = { ...doc, [Symbol('marker')]: true } as DesignDocument
  expect(produceBoundedResizeDraft(symbolDoc, { root: doc.nodes.root })).toBeUndefined()
  // A publishable base materializes a complete table with the changed
  // records placed and the producer witness recorded.
  const changed = { root: { ...doc.nodes.root, width: 999 } }
  const draft = produceBoundedResizeDraft(doc, changed)
  if (!draft) throw new Error('plain base must materialize')
  expect(draft.nodes.root).toBe(changed.root)
  expect(draft.nodes.child).toBe(doc.nodes.child)
  expect(Object.keys(documentPatch(doc, draft).nodes)).toEqual(['root'])
  expect(documentTransitionNodeIds(doc, draft)).toBeDefined()
})
