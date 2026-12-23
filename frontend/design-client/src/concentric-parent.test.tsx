// @vitest-environment jsdom
// concentricParentRadius against the first-match scan it replaced. The scan
// stays here verbatim as the reference: allParents indexes generated documents,
// editor.parentMap indexes a real Editor's published snapshots. Numbers only;
// no Electron, GPU or frame-time result is claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { canvasText } from './canvas-interface-messages'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
import { concentricParentRadius } from './concentric-parent'
import { Editor } from './engine'
import { allParents } from './geometry'
import { blank, container, node, validateDocument, validateStructure, type DesignDocument, type DesignNode, type Kind } from './model'
import { applySketchCornerCommand } from './sketch-corner-commands'
import { installTestGlobals } from './test-dom'

/** The scan concentricParentRadius replaced, verbatim from the handle layer at
 * origin/main 50df0c585: the first page that lists the id, else the first node
 * in the node table that does. */
function firstMatchRadius(doc: DesignDocument, id: string): number | undefined {
  const node = doc.nodes[id]
  if (!node) return undefined
  let parent = doc.pages.find(page => page.children.includes(id))
  if (!parent) {
    for (const candidate of Object.values(doc.nodes)) {
      if (candidate.children.includes(id)) {
        parent = candidate as unknown as typeof parent
        break
      }
    }
  }
  if (!parent || typeof (parent as unknown as DesignNode).kind !== 'string') return 0
  const p = parent as unknown as DesignNode
  if (p.kind === 'section' || p.instance) return 0
  return Math.max(0, p.radii?.[0] ?? p.cornerRadius ?? 0)
}

/** Deterministic xorshift32, so every run compares the same documents. */
function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4294967296
  }
}
const UNKNOWN = ['missing-id', '', '0']
// Keys every plain object table answers without owning them; both lookups must
// keep treating such a "node" the same way.
const INHERITED = ['constructor', '__proto__']
const PROBES = [...UNKNOWN, ...INHERITED]
const containers: readonly Kind[] = ['frame', 'group', 'section']
const leaves: readonly Kind[] = ['rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector']

/** A random tree over one to four pages. Root layers sit on any page; frame,
 * group and section nodes take children, and some frames are instances. Radii
 * are absent, default, per-corner, negative or legacy, and the node table is
 * written in a shuffled key order so the scan meets candidates in any order. */
function randomDocument(next: () => number): DesignDocument {
  function pick<T>(xs: readonly T[]): T { return xs[Math.floor(next() * xs.length)] }
  const doc = blank('generated')
  for (let p = 1, n = 1 + Math.floor(next() * 4); p < n; p++)
    doc.pages.push({ id: crypto.randomUUID(), name: `Page ${p + 1}`, children: [], background: '#ffffff' })
  const component = node('frame')
  component.component = { variants: {}, properties: {} }
  doc.nodes[component.id] = component
  doc.pages[0].children.push(component.id)
  // Children lists that can take a node. The component stays out, so it never
  // contains one of its own instances.
  const places: string[][] = doc.pages.map(page => page.children)
  const nodes: DesignNode[] = [component]
  for (let i = 0, n = 6 + Math.floor(next() * 30); i < n; i++) {
    const kind = next() < 0.4 ? pick(containers) : pick(leaves)
    const created = node(kind)
    const roll = next()
    // `radii` is required by the type and validated non-negative; an absent or
    // negative one is still what the old lookup's clamp and legacy fallback were for.
    const corners: { radii?: number[] } = created
    if (roll < 0.15) corners.radii = undefined
    else if (roll > 0.8) {
      const corner = () => Math.round(next() * 40) - (next() < 0.2 ? 6 : 0)
      created.radii = [corner(), corner(), corner(), corner()]
    }
    if (roll < 0.25) created.cornerRadius = next() < 0.3 ? -8 : Math.round(next() * 40)
    if (kind === 'frame' && next() < 0.3) created.instance = { componentId: component.id, overrides: {}, propertyValues: {} }
    pick(places).push(created.id)
    doc.nodes[created.id] = created
    nodes.push(created)
    if (container(created)) places.push(created.children)
  }
  const order = nodes.slice()
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const swap = order[i]
    order[i] = order[j]
    order[j] = swap
  }
  doc.nodes = Object.fromEntries(order.map(n => [n.id, n]))
  return doc
}

/** Compare one snapshot lookup by lookup; every mismatch is reported. */
function differences(doc: DesignDocument, parents: ReadonlyMap<string, string>): unknown[] {
  const found: unknown[] = []
  for (const id of [...Object.keys(doc.nodes), ...PROBES]) {
    const expected = firstMatchRadius(doc, id)
    const actual = concentricParentRadius(doc, id, parents)
    if (!Object.is(expected, actual)) found.push({ id, expected, actual })
  }
  return found
}

test('generated documents: the indexed lookup equals the first-match scan', () => {
  const next = random(0x1223)
  const mismatches: unknown[] = []
  let comparisons = 0, lends = 0, zero = 0, unknown = 0, pages = 0
  for (let i = 0; i < 700; i++) {
    const doc = randomDocument(next)
    expect(() => validateStructure(doc), `document ${i}`).not.toThrow()
    pages += doc.pages.length
    const parents = allParents(doc)
    for (const difference of differences(doc, parents)) mismatches.push({ document: i, difference })
    for (const id of [...Object.keys(doc.nodes), ...PROBES]) {
      const radius = concentricParentRadius(doc, id, parents)
      comparisons++
      if (radius === undefined) unknown++
      else if (radius > 0) lends++
      else zero++
    }
  }
  expect(mismatches).toEqual([])
  // The corpus is not vacuous: each outcome appears many times, over several pages.
  expect(comparisons).toBeGreaterThan(5_000)
  expect(lends).toBeGreaterThan(1_000)
  expect(zero).toBeGreaterThan(1_000)
  expect(unknown).toBe(700 * UNKNOWN.length)
  expect(pages).toBeGreaterThan(700)
})

test('a page that shares its id with a node is still a page parent', () => {
  // Both validators accept this document, so the lookup must keep answering
  // like the scan: 0 for a root of that page, the node's radius for its child.
  const component = node('frame')
  component.component = { variants: {}, properties: {} }
  for (const [kind, instance, childRadius] of [
    ['frame', false, 24], ['section', false, 0], ['frame', true, 0],
  ] as const) {
    const doc = blank('shared id')
    const page = doc.pages[0]
    const shared = node(kind)
    shared.id = page.id
    shared.radii = [24, 24, 24, 24]
    if (instance) shared.instance = { componentId: component.id, overrides: {}, propertyValues: {} }
    const root = node('rectangle')
    const child = node('ellipse')
    shared.children = [child.id]
    page.children = [root.id, shared.id, component.id]
    doc.nodes = { [shared.id]: shared, [root.id]: root, [child.id]: child, [component.id]: component }
    expect(() => validateStructure(doc)).not.toThrow()
    expect(() => validateDocument(doc)).not.toThrow()
    const parents = allParents(doc)
    expect(concentricParentRadius(doc, root.id, parents)).toBe(0)
    expect(concentricParentRadius(doc, shared.id, parents)).toBe(0)
    expect(concentricParentRadius(doc, child.id, parents)).toBe(childRadius)
    expect(differences(doc, parents)).toEqual([])
  }
  // The same on generated documents: one root layer of a page takes the page's id.
  const next = random(0x4826)
  const mismatches: unknown[] = []
  let collisions = 0, collisionComparisons = 0
  for (let i = 0; i < 300; i++) {
    const doc = randomDocument(next)
    const page = doc.pages[Math.floor(next() * doc.pages.length)]
    const rootId = page.children[Math.floor(next() * page.children.length)]
    const root = doc.nodes[rootId]
    // A root layer is listed by its page only, so its id is free to take over.
    if (Object.values(doc.nodes).some(n => n.instance?.componentId === rootId)) continue
    delete doc.nodes[rootId]
    root.id = page.id
    doc.nodes[page.id] = root
    page.children[page.children.indexOf(rootId)] = page.id
    expect(() => validateStructure(doc), `document ${i}`).not.toThrow()
    collisions++
    collisionComparisons += Object.keys(doc.nodes).length + PROBES.length
    for (const difference of differences(doc, allParents(doc))) mismatches.push({ document: i, difference })
  }
  expect(collisions).toBeGreaterThan(200)
  expect(collisionComparisons).toBeGreaterThan(2_000)
  expect(mismatches).toEqual([])
})

test('a layer listed by two containers is outside the index contract, and the validators reject it', () => {
  const doc = blank('two parents')
  const frame = node('frame')
  frame.radii = [16, 16, 16, 16]
  const child = node('rectangle')
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id, child.id]
  expect(() => validateStructure(doc)).toThrow()
  expect(() => validateDocument(doc)).toThrow()
  // Where they disagree: the scan answers "the page" (0), the index keeps the
  // last writer (the frame). Only such documents can tell the two apart.
  expect(firstMatchRadius(doc, child.id)).toBe(0)
  expect(allParents(doc).get(child.id)).toBe(frame.id)
  const next = random(0x2243)
  for (let i = 0; i < 300; i++) {
    const doc = randomDocument(next)
    const table = Object.values(doc.nodes)
    const listed = table.filter(n => n.children.length)
    // Give one layer a second container, whether or not the tree grew a branch.
    const second = listed[listed.length - 1] ?? table[0]
    second.children.push(listed[0]?.children[0] ?? table[1].id)
    expect(() => validateStructure(doc), `document ${i}`).toThrow()
  }
})

const editors: Editor[] = []
const roots: { root: Root; host: HTMLDivElement }[] = []
beforeEach(() => installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true }))
afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  vi.unstubAllGlobals()
})
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

test("a real Editor's published snapshots: parentMap equals allParents and the lookup equals the scan before and after edits", async () => {
  const doc = blank('Snapshots')
  const frame = node('frame', 8, 8, 400, 300)
  frame.radii = [16, 16, 16, 16]
  const first = node('rectangle', 4, 4, 80, 60), second = node('rectangle', 100, 4, 80, 60)
  frame.children = [first.id, second.id]
  const group = node('group', 8, 200, 120, 80)
  group.radii = [9, 9, 9, 9]
  const nested = node('rectangle', 0, 0, 50, 50)
  group.children = [nested.id]
  const section = node('section', 300, 8, 120, 120)
  section.radii = [30, 30, 30, 30]
  const inside = node('rectangle', 4, 4, 50, 50)
  section.children = [inside.id]
  const root = node('rectangle', 8, 120, 60, 60)
  doc.nodes = Object.fromEntries([frame, first, second, group, nested, section, inside, root].map(n => [n.id, n]))
  doc.pages[0].children = [frame.id, group.id, section.id, root.id]
  const later = node('rectangle', 8, 8, 60, 60)
  doc.nodes[later.id] = later
  doc.pages.push({ id: crypto.randomUUID(), name: 'Page 2', children: [later.id], background: '#ffffff' })

  const editor = makeEditor(doc)
  const seen: string[] = []
  const radius = (id: string) => concentricParentRadius(editor.state.doc, id, editor.parentMap(editor.state.doc))
  const check = (tag: string) => {
    const snapshot = editor.state.doc
    const parents = editor.parentMap(snapshot)
    // The index the product hands over is the one allParents builds for it.
    expect([...parents].sort(), tag).toEqual([...allParents(snapshot)].sort())
    expect(differences(snapshot, parents), tag).toEqual([])
    seen.push(tag)
    return snapshot
  }
  // Before the first edit, on both ways an Editor gets a document.
  check('constructor')
  expect(editor.load(JSON.parse(JSON.stringify(doc)))).toBe(true)
  const loaded = check('load')
  expect(Object.isFrozen(loaded) && Object.isFrozen(loaded.nodes)).toBe(true)
  expect(radius(first.id)).toBe(16)
  expect(radius(nested.id)).toBe(9)
  expect(radius(inside.id)).toBe(0)
  expect(radius(root.id)).toBe(0)
  expect(radius(later.id)).toBe(0)
  expect(radius('missing-id')).toBeUndefined()

  await act(async () => editor.update([first.id, second.id], n => { applySketchCornerCommand(n, 'sketch-corners-auto') }, 'Auto'))
  const authored = check('auto corners')
  expect(authored).not.toBe(loaded)
  expect(authored.nodes[first.id].autoCorners).toBe(true)
  await act(async () => editor.update([frame.id], { radii: [20, 20, 20, 20] }, 'Corner'))
  expect(Object.isFrozen(check('parent radii'))).toBe(true)
  expect(radius(first.id)).toBe(20)
  await act(async () => editor.update([first.id], { transform: [1, 0, 0, 1, 6, 6] }, 'Move'))
  check('move')
  await act(async () => editor.reparent(first.id, group.id))
  check('reparent')
  expect(radius(first.id)).toBe(9)
  await act(async () => editor.undo())
  check('undo')
  expect(radius(first.id)).toBe(20)
  await act(async () => editor.redo())
  check('redo')
  expect(radius(first.id)).toBe(9)
  editor.begin('Drag')
  editor.preview({ [second.id]: { transform: [1, 0, 0, 1, 30, 30] } })
  check('preview')
  await act(async () => editor.commit())
  expect(Object.isFrozen(check('commit'))).toBe(true)
  expect(editor.parentMap(loaded).get(first.id)).toBe(frame.id)
  expect(seen).toEqual(['constructor', 'load', 'auto corners', 'parent radii', 'move', 'reparent', 'undo', 'redo', 'preview', 'commit'])
})

test('the handle layer draws each guide from the snapshot parent index, before and after an edit', async () => {
  const doc = blank('Guide')
  const frame = node('frame', 8, 8, 400, 300)
  frame.radii = [16, 16, 16, 16]
  const a = node('rectangle', 4, 4, 200, 200), b = node('rectangle', 220, 4, 200, 200)
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  await act(async () => editor.update([a.id, b.id], n => { applySketchCornerCommand(n, 'sketch-corners-auto') }, 'Auto'))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  const render = (ids: string[]) => {
    const selected = ids.map(id => ({ id, matrix: editor.state.doc.nodes[id].transform }))
    return act(async () => root.render(
      <svg>
        <CanvasMaterialAndShapeHandlesSvg
          showTransformHandles={false}
          showLineEndpoints={false}
          canTransform={true}
          state={editor.state}
          chromeSelected={selected}
          selected={selected}
          chromeDocument={editor.state.doc}
          dragRef={{ current: null }}
          hover={null}
          armedShapeId={undefined}
          zoom={1}
          selectionColor="#0d99ff"
          chromeCopy={canvasText.en}
          editor={editor}
          editingFade={false}
          blurEffectIndex={undefined}
          blurStopIndex={undefined}
          onSelectBlurStop={undefined}
          locale="en"
          uiMode="sketch"
          gradientEdit={null}
          gradientKeyboardTarget={null}
          world={() => ({ x: 0, y: 0 })}
          onStartParameter={() => {}}
        />
      </svg>,
    ))
  }
  const guides = () => [...host.querySelectorAll('[data-testid="concentric-parent-reference"]')]
    .map(guide => `${guide.getAttribute('data-node-id')}:${guide.getAttribute('data-parent-radius')}`)
  editor.select([a.id])
  await render([a.id])
  expect(guides()).toEqual([`${a.id}:16`])
  await act(async () => editor.update([frame.id], { radii: [30, 30, 30, 30] }, 'Corner'))
  await render([a.id])
  expect(guides()).toEqual([`${a.id}:30`])
  await render([a.id, b.id])
  expect(guides()).toEqual([`${a.id}:30`, `${b.id}:30`])
  await render([b.id])
  expect(guides()).toEqual([`${b.id}:30`])
})
