import { expect, test } from 'vitest'
import { allParents, scene } from './geometry'
import { blank, node, uid, validateStructure, type DesignDocument, type DesignNode, type Kind, type Page } from './model'
import { sketchOverlayTarget } from './sketch-overlay-target'

/** The lookup SketchCanvasOverlay made before sketchOverlayTarget, verbatim
 * apart from the non-null assertion that `has` had just proved. */
function pageTargetBox(doc: DesignDocument, target: string, parents: ReadonlyMap<string, string>) {
  let pageId = target
  while (parents.has(pageId)) pageId = parents.get(pageId) ?? pageId
  return scene(doc, pageId).find(e => e.id === target && !e.hidden)?.bounds
}

const containers: Kind[] = ['frame', 'group', 'section']
const leaves: Kind[] = ['rectangle', 'ellipse', 'line', 'star', 'polygon']
type Bounds = { x: number; y: number; width: number; height: number }
const entry = (entries: ReturnType<typeof scene>, id: string) => {
  const found = entries.find(e => e.id === id)
  if (!found) throw new Error('no scene entry for ' + id)
  return found
}
const sameBounds = (a: Bounds | undefined, b: Bounds | undefined) =>
  a === b || (!!a && !!b && Object.is(a.x, b.x) && Object.is(a.y, b.y) && Object.is(a.width, b.width) && Object.is(a.height, b.height))

function random(seed: number) {
  // A small raw seed makes xorshift's first outputs near zero, so mix it first.
  let state = (Math.imul(seed, 0x9e3779b1) ^ 0x2545f491) >>> 0 || 1
  const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296 }
  next(); next()
  return next
}

/** A forest of one to three pages. Each root is a chain of containers one to
 * six deep with side branches beside it. Only containers get children and
 * every node hangs off a page, so each document satisfies validateStructure. */
function forest(seed: number): DesignDocument {
  const next = random(seed)
  const doc = blank(`overlay target ${seed}`)
  for (let page = 1; page < 1 + Math.floor(next() * 3); page++)
    doc.pages.push({ id: uid(), name: `页面 ${page + 1}`, children: [], background: '#f5f5f5' })
  const make = (kind: Kind, depth: number) => {
    const n = node(kind, next() * 400 - 200, next() * 300 - 150, 1 + next() * 200, 1 + next() * 120)
    const angle = next() < 0.25 ? next() * Math.PI * 2 : 0
    n.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), n.transform[4], n.transform[5]]
    n.visible = next() > 0.15
    if (kind === 'star' || kind === 'polygon') { n.points = 3 + Math.floor(next() * 6); n.innerRadius = 0.2 + next() * 0.6 }
    doc.nodes[n.id] = n
    return n
  }
  const leaf = (parent: DesignNode, depth: number) => { const n = make(leaves[Math.floor(next() * 5)], depth); parent.children.push(n.id) }
  const branch = (parent: DesignNode, depth: number) => {
    const n = make(containers[Math.floor(next() * 3)], depth)
    parent.children.push(n.id)
    for (let i = Math.floor(next() * 5); i > 0; i--) leaf(n, depth + 1)
  }
  const chain = (parent: DesignNode | Page, depth: number, spine: number) => {
    const n = make(containers[Math.floor(next() * 3)], depth)
    parent.children.push(n.id)
    for (let i = Math.floor(next() * 6); i > 0; i--) (next() < 0.25 ? branch : leaf)(n, depth + 1)
    if (depth < spine) chain(n, depth + 1, spine)
  }
  for (const page of doc.pages) for (let i = Math.floor(next() * 5); i >= 0; i--) chain(page, 0, Math.floor(next() * 6))
  return doc
}

test('sketchOverlayTarget matches the whole-page lookup on generated documents', () => {
  const levels = { root: 0, middle: 0, leaf: 0, page: 0, missing: 0 }
  const mismatches: string[] = []
  let compared = 0, boxed = 0, unboxed = 0, largest = 0
  for (let seed = 1; seed <= 900; seed++) {
    const doc = forest(seed)
    expect(() => validateStructure(doc), `document ${seed} is structurally valid`).not.toThrow()
    largest = Math.max(largest, Object.keys(doc.nodes).length)
    const parents = allParents(doc)
    for (const target of [...Object.keys(doc.nodes), ...doc.pages.map(page => page.id), 'missing', '']) {
      const expected = pageTargetBox(doc, target, parents)
      const actual = sketchOverlayTarget(doc, target, parents)
      compared++
      if (expected) boxed++; else unboxed++
      if (!doc.nodes[target]) levels[doc.pages.some(page => page.id === target) ? 'page' : 'missing']++
      else {
        const parent = parents.get(target)
        levels[!parent || !doc.nodes[parent] ? 'root' : doc.nodes[target].children.length ? 'middle' : 'leaf']++
      }
      if (!sameBounds(expected, actual.bounds)) mismatches.push(`seed ${seed} target ${target}: ${JSON.stringify(expected)} vs ${JSON.stringify(actual.bounds)}`)
    }
  }
  expect(compared).toBeGreaterThanOrEqual(5_000)
  for (const [level, count] of Object.entries(levels)) expect(count, `${level} targets`).toBeGreaterThan(100)
  expect(boxed).toBeGreaterThan(1_000)
  expect(unboxed).toBeGreaterThan(100)
  expect(largest).toBeGreaterThan(150)
  // Later pages must really occur, or a lookup that always reads pages[0] passes.
  expect(levels.page).toBeGreaterThan(1_500)
  expect(mismatches).toEqual([])
})

test('sketchOverlayTarget returns the page-scene box of a nested target and the page it belongs to', () => {
  const doc = blank()
  const page = doc.pages[0]
  const root = node('frame', 10, 20, 100, 100)
  const group = node('group', 5, 7, 50, 50)
  const inner = node('frame', 3, 4, 40, 40)
  const leaf = node('rectangle', 1, 2, 20, 20)
  root.transform = [0, 1, -1, 0, 10, 20]
  root.children = [group.id]; group.children = [inner.id]; inner.children = [leaf.id]
  doc.nodes = { [root.id]: root, [group.id]: group, [inner.id]: inner, [leaf.id]: leaf }
  page.children = [root.id]
  const parents = allParents(doc)
  const entries = scene(doc, page.id)
  expect(sketchOverlayTarget(doc, leaf.id, parents)).toEqual({ pageId: page.id, bounds: entry(entries, leaf.id).bounds })
  expect(sketchOverlayTarget(doc, root.id, parents)).toEqual({ pageId: page.id, bounds: entry(entries, root.id).bounds })
})

test('sketchOverlayTarget finds a target on a later page', () => {
  const doc = blank()
  const first = node('rectangle', 0, 0, 10, 10)
  const page: Page = { id: uid(), name: '页面 2', children: [], background: '#f5f5f5' }
  const nested = node('frame', 100, 50, 80, 60), leaf = node('ellipse', 10, 10, 30, 20)
  nested.children = [leaf.id]
  doc.pages.push(page)
  doc.nodes = { [first.id]: first, [nested.id]: nested, [leaf.id]: leaf }
  doc.pages[0].children = [first.id]; page.children = [nested.id]
  const parents = allParents(doc)
  const entries = scene(doc, page.id)
  expect(sketchOverlayTarget(doc, leaf.id, parents)).toEqual({ pageId: page.id, bounds: entry(entries, leaf.id).bounds })
  expect(sketchOverlayTarget(doc, nested.id, parents)).toEqual({ pageId: page.id, bounds: entry(entries, nested.id).bounds })
})

test('sketchOverlayTarget yields no box wherever the whole-page lookup has none', () => {
  const doc = blank()
  const page = doc.pages[0]
  const root = node('frame', 0, 0, 100, 100)
  const hidden = node('rectangle', 0, 0, 10, 10)
  const hiddenParent = node('group', 0, 0, 10, 10), child = node('rectangle', 0, 0, 10, 10)
  const detachedRoot = node('frame', 0, 0, 10, 10), detached = node('rectangle', 0, 0, 10, 10)
  hidden.visible = false; hiddenParent.visible = false
  root.children = [hidden.id, hiddenParent.id]; hiddenParent.children = [child.id]
  detachedRoot.children = [detached.id]
  doc.nodes = Object.fromEntries([root, hidden, hiddenParent, child, detachedRoot, detached].map(n => [n.id, n]))
  page.children = [root.id]
  const parents = allParents(doc)
  for (const target of [hidden.id, child.id, detached.id, detachedRoot.id, page.id, 'missing', ''])
    expect(pageTargetBox(doc, target, parents), 'old ' + target).toBeUndefined()
  expect(sketchOverlayTarget(doc, hidden.id, parents)).toEqual({ pageId: page.id, bounds: undefined })
  // A chain that stops short of any page is still walked to its own top.
  expect(sketchOverlayTarget(doc, detached.id, parents)).toEqual({ pageId: detachedRoot.id, bounds: undefined })
})
