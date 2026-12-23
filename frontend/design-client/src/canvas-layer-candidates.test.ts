import { expect, test } from 'vitest'
import { canvasLayerCandidates, type CanvasLayerCandidate, type CanvasLayerCandidateInput } from './canvas-layer-candidates'
import { allParents, scene, SpatialIndex, worldMatrix, type ParentMap, type SceneEntry } from './geometry'
import { kernelFillWorld, kernelHitWorld, kernelSpatialDocument } from './kernel/picking'
import { blank, node, type DesignDocument, type Point } from './model'
import { interactivePath } from './selection-hierarchy'

/** Exact copy of the previous Canvas onContextMenu candidate pipeline. */
function referenceCandidates(input: CanvasLayerCandidateInput): CanvasLayerCandidate[] {
  const { document, page, orderDocument, orderPage, shown, shownParents, parents, displayedIndex, point, zoom } = input
  const outlinesAtPoint = input.outlinesAtPoint ?? []
  const siblingIndex = new Map<string, number>()
  const pageNode = orderDocument.pages.find(item => item.id === orderPage)
  pageNode?.children.forEach((id, index) => siblingIndex.set(id, index))
  for (const nodeEntry of Object.values(orderDocument.nodes)) nodeEntry.children?.forEach((id, index) => siblingIndex.set(id, index))
  const rawCandidates = outlinesAtPoint.length ? outlinesAtPoint.map(entry => ({
    id: entry.id, name: orderDocument.nodes[entry.id].name, locked: entry.locked, hidden: entry.hidden,
  })) : displayedIndex.query({ x: point.x - 3 / zoom, y: point.y - 3 / zoom, width: 6 / zoom, height: 6 / zoom }).reverse().filter(entry => {
    if (!interactivePath(document, page, entry.id, true, parents).length) return false
    const n = shown.nodes[entry.id]
    return kernelHitWorld(n, point, entry.matrix, zoom) && !entry.ancestors.some(id => {
      const parent = shown.nodes[id]
      return parent.clip && !kernelFillWorld(parent, point, worldMatrix(shown, id, shownParents), zoom)
    })
  }).map(entry => ({
    id: entry.id, name: document.nodes[entry.id].name,
    locked: entry.locked || !interactivePath(document, page, entry.id, false, parents).length,
  }))
  const sceneRows = new Map(displayedIndex.entries.map((entry, rank) => [entry.id, { entry, rank }]))
  const layerRows = new Map<string, CanvasLayerCandidate>()
  for (const candidate of rawCandidates) {
    const row = sceneRows.get(candidate.id)
    if (!row) { layerRows.set(candidate.id, candidate); continue }
    for (const id of [...row.entry.ancestors, row.entry.id]) {
      if (layerRows.has(id)) continue
      const ancestor = sceneRows.get(id), layer = document.nodes[id]
      if (!ancestor || !layer) continue
      layerRows.set(id, { id, name: layer.name,
        locked: ancestor.entry.locked || !interactivePath(document, page, id, false, parents).length,
        hidden: ancestor.entry.hidden })
    }
  }
  return [...layerRows.values()].sort((left, right) => {
    const path = (id: string) => {
      const chain: string[] = []
      for (let at: string | undefined = id; at; at = parents.get(at)) chain.push(at)
      return chain.reverse()
    }
    const a = path(left.id), b = path(right.id)
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      if (a[index] === b[index]) continue
      const ai = siblingIndex.get(a[index]) ?? 0, bi = siblingIndex.get(b[index]) ?? 0
      if (ai !== bi) return bi - ai
      const ar = sceneRows.get(a[index])?.rank ?? 0, br = sceneRows.get(b[index])?.rank ?? 0
      return br - ar
    }
    if (a.length === b.length) return 0
    return a.length - b.length
  })
}

function inputFor(document: DesignDocument, page: string, point: Point,
  overrides: Partial<CanvasLayerCandidateInput> = {}): CanvasLayerCandidateInput {
  const shown = overrides.shown ?? kernelSpatialDocument(document)
  const parents = overrides.parents ?? allParents(document)
  const shownParents = overrides.shownParents ?? allParents(shown)
  const displayedIndex = overrides.displayedIndex ?? new SpatialIndex(scene(shown, page))
  return {
    document, page, orderDocument: document, orderPage: page, shown, shownParents, parents,
    displayedIndex, point, zoom: 1, ...overrides,
  }
}

function expectDifferential(input: CanvasLayerCandidateInput): CanvasLayerCandidate[] {
  const actual = canvasLayerCandidates(input)
  expect(actual).toStrictEqual(referenceCandidates(input))
  return actual
}

test('ordinary right-click matches the former pipeline in nested front-to-back order', () => {
  const doc = blank('Layer candidates')
  const backFrame = node('frame', 0, 0, 240, 240), backLeaf = node('rectangle', 20, 20, 160, 160)
  const frontFrame = node('frame', 50, 50, 180, 180), frontGroup = node('group', 20, 20, 130, 130)
  const frontSubgroup = node('group', 10, 10, 100, 100), frontLeaf = node('rectangle', 10, 10, 70, 70)
  backFrame.name = 'Back Frame'; backLeaf.name = 'Back Leaf'
  frontFrame.name = 'Front Frame'; frontGroup.name = 'Front Group'; frontSubgroup.name = 'Front Subgroup'; frontLeaf.name = 'Front Leaf'
  backFrame.children = [backLeaf.id]; frontSubgroup.children = [frontLeaf.id]
  frontGroup.children = [frontSubgroup.id]; frontFrame.children = [frontGroup.id]
  doc.nodes = Object.fromEntries([backFrame, backLeaf, frontFrame, frontGroup, frontSubgroup, frontLeaf].map(item => [item.id, item]))
  doc.pages[0].children = [backFrame.id, frontFrame.id]
  const candidates = expectDifferential(inputFor(doc, doc.pages[0].id, { x: 110, y: 110 }))
  expect(candidates.map(item => item.id)).toEqual([
    frontFrame.id, frontGroup.id, frontSubgroup.id, frontLeaf.id, backFrame.id, backLeaf.id,
  ])
  expect(candidates.map(item => item.name)).toEqual([
    'Front Frame', 'Front Group', 'Front Subgroup', 'Front Leaf', 'Back Frame', 'Back Leaf',
  ])
})

test('locked and hidden layers preserve inherited lock flags and outline hidden flags', () => {
  const doc = blank('Locked layers')
  const lockedFrame = node('frame', 0, 0, 200, 200), lockedChild = node('rectangle', 20, 20, 100, 100)
  const openFrame = node('frame', 40, 40, 160, 160), openChild = node('rectangle', 10, 10, 100, 100)
  lockedFrame.name = 'Locked Frame'; lockedChild.name = 'Locked Child'
  openFrame.name = 'Open Frame'; openChild.name = 'Open Child'
  lockedFrame.locked = true; lockedFrame.children = [lockedChild.id]; openFrame.children = [openChild.id]
  doc.nodes = Object.fromEntries([lockedFrame, lockedChild, openFrame, openChild].map(item => [item.id, item]))
  doc.pages[0].children = [lockedFrame.id, openFrame.id]
  const page = doc.pages[0].id
  const lockedCandidates = expectDifferential(inputFor(doc, page, { x: 90, y: 90 }))
  expect(lockedCandidates.map(item => item.id)).toEqual([openFrame.id, openChild.id, lockedFrame.id, lockedChild.id])
  expect(lockedCandidates.map(item => item.locked)).toEqual([false, false, true, true])

  const hiddenLeaf = node('rectangle', 10, 10, 30, 30); hiddenLeaf.name = 'Hidden Leaf'; hiddenLeaf.visible = false
  doc.nodes[hiddenLeaf.id] = hiddenLeaf; lockedFrame.children.push(hiddenLeaf.id)
  const hiddenEntry = scene(doc, page, undefined, true).find(entry => entry.id === hiddenLeaf.id)
  const orphan = node('rectangle', 0, 0, 10, 10); orphan.name = 'Outline Only'; doc.nodes[orphan.id] = orphan
  const orphanEntry: SceneEntry = {
    id: orphan.id, parent: page, matrix: [1, 0, 0, 1, 0, 0], bounds: { x: 0, y: 0, width: 10, height: 10 },
    depth: 0, ancestors: [], locked: true, hidden: true,
  }
  expect(hiddenEntry).toBeDefined()
  if (!hiddenEntry) return
  const outlineDoc = { ...doc, nodes: { ...doc.nodes } }
  const outlineCandidates = expectDifferential(inputFor(outlineDoc, page, { x: 20, y: 20 }, {
    outlinesAtPoint: [hiddenEntry, orphanEntry], displayedIndex: new SpatialIndex(scene(outlineDoc, page, undefined, true)),
  }))
  expect(outlineCandidates.find(item => item.id === hiddenLeaf.id)).toMatchObject({ hidden: true, locked: true })
  expect(outlineCandidates.find(item => item.id === orphan.id)).toStrictEqual({
    id: orphan.id, name: 'Outline Only', locked: true, hidden: true,
  })
})

test('outline hits expand through scene rows and keep row flags first-wins', () => {
  const doc = blank('Outline candidates')
  const board = node('frame', 0, 0, 200, 200), group = node('group', 20, 20, 160, 160)
  const leaf = node('rectangle', 40, 40, 80, 80)
  board.name = 'Board'; group.name = 'Group'; leaf.name = 'Leaf'
  group.children = [leaf.id]; board.children = [group.id]
  doc.nodes = { [board.id]: board, [group.id]: group, [leaf.id]: leaf }
  doc.pages[0].children = [board.id]
  const page = doc.pages[0].id
  const entries = scene(doc, page)
  const leafEntry = entries.find(entry => entry.id === leaf.id)
  expect(leafEntry).toBeDefined()
  if (!leafEntry) return
  const outlineHit = { ...leafEntry, locked: true, hidden: true }
  const candidates = expectDifferential(inputFor(doc, page, { x: 60, y: 60 }, { outlinesAtPoint: [outlineHit] }))
  expect(candidates.map(item => [item.id, item.locked, item.hidden])).toEqual([
    [board.id, false, undefined], [group.id, false, undefined], [leaf.id, false, undefined],
  ])
})

test('duplicate child ids keep their last sibling index and first picker row', () => {
  const doc = blank('Duplicate layers')
  const group = node('group', 0, 0, 200, 200), leaf = node('rectangle', 10, 10, 100, 100), other = node('rectangle', 50, 50, 100, 100)
  group.name = 'Dup Group'; leaf.name = 'Dup Leaf'; other.name = 'Dup Other'
  group.children = [leaf.id, other.id, leaf.id]
  doc.nodes = { [group.id]: group, [leaf.id]: leaf, [other.id]: other }
  doc.pages[0].children = [group.id]
  const candidates = expectDifferential(inputFor(doc, doc.pages[0].id, { x: 80, y: 80 }))
  expect(candidates.map(item => item.id)).toEqual([group.id, leaf.id, other.id])
})

test('duplicate scene index aliases use the last entry and rank like the removed map', () => {
  const doc = blank('Alias candidates')
  const dup = node('rectangle', 20, 20, 120, 120); dup.name = 'Alias Layer'
  doc.nodes = { [dup.id]: dup }; doc.pages[0].children = [dup.id]
  const page = doc.pages[0].id
  const base = scene(doc, page)[0]
  const first: SceneEntry = { ...base, id: dup.id, locked: false, hidden: true }
  const second: SceneEntry = { ...base, id: dup.id, locked: true, hidden: false }
  const index = new SpatialIndex([first, second])
  expect(index.entryFor(dup.id)).toBe(second)
  expect(index.rankFor(dup.id)).toBe(1)
  const candidates = expectDifferential(inputFor(doc, page, { x: 60, y: 60 }, { displayedIndex: index }))
  expect(candidates).toHaveLength(1)
  expect(candidates[0]).toMatchObject({ id: dup.id, name: 'Alias Layer', locked: true })
})

test('missing parent links fall back to the legacy sibling scan without changing order', () => {
  const doc = blank('Missing parents')
  const first = node('rectangle', 0, 0, 100, 100), second = node('rectangle', 10, 10, 80, 80)
  const group = node('group', 0, 0, 120, 120); first.name = 'First'; second.name = 'Second'; group.name = 'Group'
  group.children = [first.id, second.id]
  doc.nodes = { [group.id]: group, [first.id]: first, [second.id]: second }
  doc.pages[0].children = [group.id]
  const page = doc.pages[0].id
  const entries = scene(doc, page, undefined, true)
  const parents: ParentMap = new Map([[first.id, 'missing-parent'], ['missing-parent', page], [second.id, group.id], [group.id, page]])
  const outlinesAtPoint = entries.filter(entry => entry.id === first.id || entry.id === group.id || entry.id === second.id)
  const candidates = expectDifferential(inputFor(doc, page, { x: 30, y: 30 }, { parents, outlinesAtPoint }))
  expect(candidates.map(item => item.id)).toEqual([group.id, first.id, second.id])
})

test('helper does not enumerate or scan the whole document node table for ordinary hits', () => {
  const doc = blank('Large document')
  const board = node('frame', 0, 0, 120, 120), group = node('group', 10, 10, 100, 100), leaf = node('rectangle', 20, 20, 60, 60)
  board.name = 'Board'; group.name = 'Group'; leaf.name = 'Leaf'
  group.children = [leaf.id]; board.children = [group.id]
  const background = node('group', 1000, 1000, 200, 200)
  const nodes: Record<string, ReturnType<typeof node>> = { [board.id]: board, [group.id]: group, [leaf.id]: leaf, [background.id]: background }
  for (let index = 0; index < 2000; index++) {
    const item = node('rectangle', 1000 + index * 3, 1000, 2, 2)
    background.children.push(item.id)
    nodes[item.id] = item
  }
  doc.nodes = nodes
  doc.pages[0].children = [board.id, background.id]
  const page = doc.pages[0].id
  const shown = kernelSpatialDocument(doc), parents = allParents(doc)
  const displayedIndex = new SpatialIndex(scene(shown, page))
  const backing = doc.nodes
  let getterReads = 0, nodeReads = 0, ownKeyReads = 0
  const watched = new Proxy(backing, {
    get(target, property, receiver) {
      if (typeof property === 'string') nodeReads++
      return Reflect.get(target, property, receiver)
    },
    ownKeys(target) {
      ownKeyReads++
      return Reflect.ownKeys(target)
    },
  })
  Object.defineProperty(doc, 'nodes', { configurable: true, get() { getterReads++; return watched } })
  const input: CanvasLayerCandidateInput = {
    document: doc, page, orderDocument: doc, orderPage: page, shown, shownParents: parents, parents,
    displayedIndex, point: { x: 50, y: 50 }, zoom: 1,
  }
  const actual = canvasLayerCandidates(input)
  expect(actual.map(item => item.id)).toEqual([board.id, group.id, leaf.id])
  expect(ownKeyReads).toBe(0)
  expect(nodeReads).toBeLessThan(100)
  expect(getterReads).toBeLessThan(100)

  ownKeyReads = 0; nodeReads = 0; getterReads = 0
  expect(referenceCandidates(input)).toStrictEqual(actual)
  expect(nodeReads).toBeGreaterThan(2000)
})
