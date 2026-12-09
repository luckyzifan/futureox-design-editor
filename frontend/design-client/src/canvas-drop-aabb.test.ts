import { afterEach, expect, test, vi } from 'vitest'
import { blank, defaultLayout, defaultSizing, node } from './model'
import { allParents, apply, bounds, boxPoints, inverse, multiply, rotate, translate, worldMatrix, type ParentMap } from './geometry'
import { kernelFillWorld } from './kernel/picking'
import { canNestSketchRoots } from './sketch-sections'
import { interactivePath } from './selection-hierarchy'
import { interfacePreference, type UiMode } from './interface-preference'
import { produceDraft } from './draft'
import { canvasDropFrame, createCanvasDropIndex, type CanvasDropIndex } from './canvas-drop'
import type { DesignDocument, DesignNode, Point } from './model'

// Deterministic call counters wrap the exact-decision work so tests can assert
// workload collapses with counts instead of noisy wall-clock timings.
const counters = vi.hoisted(() => ({ worldMatrix: 0, inverse: 0, interactivePath: 0, kernelFillWorld: 0 }))
vi.mock('./geometry', async importOriginal => {
  const mod = await importOriginal<typeof import('./geometry')>()
  return {
    ...mod,
    worldMatrix: (...args: Parameters<typeof mod.worldMatrix>) => { counters.worldMatrix++; return mod.worldMatrix(...args) },
    inverse: (...args: Parameters<typeof mod.inverse>) => { counters.inverse++; return mod.inverse(...args) },
  }
})
vi.mock('./selection-hierarchy', async importOriginal => {
  const mod = await importOriginal<typeof import('./selection-hierarchy')>()
  return { ...mod, interactivePath: (...args: Parameters<typeof mod.interactivePath>) => { counters.interactivePath++; return mod.interactivePath(...args) } }
})
vi.mock('./kernel/picking', async importOriginal => {
  const mod = await importOriginal<typeof import('./kernel/picking')>()
  return { ...mod, kernelFillWorld: (...args: Parameters<typeof mod.kernelFillWorld>) => { counters.kernelFillWorld++; return mod.kernelFillWorld(...args) } }
})

// ---------------------------------------------------------------------------
// Verbatim copy of the pre-cull baseline implementation from 4f9caaff5
// (frontend/design-client/src/canvas-drop.ts). It is the reference oracle for
// bit-exact equivalence: identical inputs must produce identical returns.
// Only the two exported names are suffixed with `Legacy`.
// ---------------------------------------------------------------------------
function createCanvasDropIndexLegacy(doc: DesignDocument, page: string, parents: ParentMap = allParents(doc)): CanvasDropIndex {
  const frames: CanvasDropIndex['frames'] = []
  const seen = new Set<string>(), ancestors: string[] = []
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node || seen.has(id)) return
    seen.add(id)
    // Store paths for drop targets. Ordinary descendants can use the same
    // traversal stack, even in documents with many nested instance layers.
    if (node.kind === 'frame' || node.kind === 'section') frames.push({ id, ancestors: [...ancestors] })
    if (!node.children.length) return
    ancestors.push(id)
    for (const child of node.children) visit(child)
    ancestors.pop()
  }
  for (const id of doc.pages.find(p => p.id === page)?.children ?? []) visit(id)
  return {document:doc.id,page,parents,frames:frames.reverse()}
}
/** Frame-local geometry handles rotation. The optional gesture index avoids a
 * full scene walk on every pointermove; it never caches camera-space pixels. */
function canvasDropFrameLegacy(doc: DesignDocument, page: string, roots: readonly string[], point: Point, force = false, index?: CanvasDropIndex,
  { pruneClippedRoots = false, allowOversize = false }: { pruneClippedRoots?: boolean; allowOversize?: boolean } = {}): string | undefined {
  const indexed=index?.document===doc.id&&index.page===page?index:createCanvasDropIndexLegacy(doc,page)
  const moving=new Set(roots),parents=indexed.parents
  const sketchRoots = interfacePreference.getSnapshot().uiMode === 'sketch' ? roots.map(id => doc.nodes[id]) : undefined
  let lastRoot: string | undefined, outsideRoot = false
  for(const entry of indexed.frames) {
    if (pruneClippedRoots) {
      // The painter-ordered index keeps each page root's entries consecutive.
      // Its own clip rejects every nested drop target outside it.
      const rootId = entry.ancestors[0] ?? entry.id
      if (rootId !== lastRoot) {
        lastRoot = rootId
        const root = doc.nodes[rootId]
        outsideRoot = moving.has(rootId) || !!root?.clip && !kernelFillWorld(root, point, worldMatrix(doc, rootId, parents), 1)
      }
      if (outsideRoot) continue
    }
    const n=doc.nodes[entry.id]
    if(!n || moving.has(n.id) || entry.ancestors.some(id=>moving.has(id)))continue
    if (sketchRoots && !canNestSketchRoots(n, sketchRoots)) continue
    const path=interactivePath(doc,page,n.id,false,parents)
    if(!path.length || path.some(id=>doc.nodes[id].instance || doc.nodes[id].instanceOrigin))continue
    const world=worldMatrix(doc,n.id,parents),inv=inverse(world),local=apply(inv,point)
    if(local.x<0||local.y<0||local.x>n.width||local.y>n.height)continue
    if(!kernelFillWorld(n,point,world,1))continue
    if(entry.ancestors.some(id=>doc.nodes[id].clip&&!kernelFillWorld(doc.nodes[id],point,worldMatrix(doc,id,parents),1)))continue
    if(!force&&!allowOversize&&roots.some(id=>{
      const child=doc.nodes[id],matrix=multiply(inv,worldMatrix(doc,id,parents))
      const size=bounds(boxPoints({x:0,y:0,width:child.width,height:child.height}).map(p=>apply(matrix,p)))
      return size.width>n.width+1e-9||size.height>n.height+1e-9
    }))continue
    return n.id
  }
}

// ---------------------------------------------------------------------------
// Randomized equivalence harness.
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function randomDocument(rnd: () => number): { doc: DesignDocument; page: string; ids: string[] } {
  const doc = blank('equiv')
  const ids: string[] = []
  const childKinds: DesignNode['kind'][] = ['frame', 'section', 'group', 'rectangle']
  const place = (kind: DesignNode['kind'], parent: string | undefined, depth: number) => {
    const n = node(kind, 0, 0, 24 + rnd() * 300, 24 + rnd() * 240)
    const angle = [-77, -30, -12.5, 0, 0, 15, 30, 45, 90][Math.floor(rnd() * 9)] ?? 0
    n.transform = multiply(translate(-600 + rnd() * 1400, -600 + rnd() * 1400),
      multiply(rotate(angle), [0.4 + rnd() * 1.6, 0, 0, 0.4 + rnd() * 1.6, 0, 0]))
    if (rnd() < 0.3) n.clip = rnd() < 0.5
    if (rnd() < 0.15) n.visible = false
    if (rnd() < 0.15) n.locked = true
    if (rnd() < 0.12) n.instance = { componentId: 'equiv-component', overrides: {}, propertyValues: {} }
    if (rnd() < 0.08) n.instanceOrigin = { owner: 'equiv-owner', key: 'equiv-key', source: 'equiv-source' }
    if (kind === 'frame' && rnd() < 0.3) n.layout = { ...defaultLayout(), mode: rnd() < 0.5 ? 'horizontal' : 'vertical' }
    if (rnd() < 0.25) n.sizing = { ...defaultSizing(), width: rnd() < 0.5 ? 'hug' : 'fixed' }
    doc.nodes[n.id] = n
    if (parent === undefined) doc.pages[0].children.push(n.id)
    else doc.nodes[parent].children.push(n.id)
    ids.push(n.id)
    if (depth < 2 && rnd() < 0.8) {
      const count = 1 + Math.floor(rnd() * 3)
      for (let i = 0; i < count; i++) place(childKinds[Math.floor(rnd() * childKinds.length)]!, n.id, depth + 1)
    }
  }
  const roots = 3 + Math.floor(rnd() * 3)
  for (let i = 0; i < roots; i++) {
    // Group page roots exercise the prune root check on non-frame fills.
    const kind = rnd() < 0.6 ? 'frame' : rnd() < 0.6 ? 'section' : 'group'
    place(kind, undefined, 0)
  }
  return { doc, page: doc.pages[0].id, ids }
}
function samplePoints(rnd: () => number, doc: DesignDocument): Point[] {
  const points: Point[] = []
  const targets = Object.values(doc.nodes).filter(n => n.kind === 'frame' || n.kind === 'section').slice(0, 3)
  for (const n of targets) {
    const world = worldMatrix(doc, n.id)
    const corners = [{ x: 0, y: 0 }, { x: n.width, y: 0 }, { x: n.width, y: n.height }, { x: 0, y: n.height }]
    for (const c of corners) {
      const w = apply(world, c)
      // Inclusive edges and the kernel's own flatten tolerance sit exactly on
      // the widened boundary, so rounding must never flip the verdict.
      points.push(w, { x: w.x + 1e-9, y: w.y - 1e-9 }, { x: w.x - 0.015625, y: w.y + 0.016 })
    }
    points.push(apply(world, { x: n.width / 2, y: n.height / 2 }))
  }
  for (let i = 0; i < 4; i++) points.push({ x: -1500 + rnd() * 3000, y: -1500 + rnd() * 3000 })
  points.push({ x: 1e5, y: -2e4 }, { x: -1234.5, y: 9876.25 })
  return points
}
function pickRoots(rnd: () => number, ids: string[]): string[] {
  const roots: string[] = []
  for (let i = 0, count = Math.floor(rnd() * 3); i < count; i++) roots.push(ids[Math.floor(rnd() * ids.length)]!)
  return [...new Set(roots)]
}
const combinations = [false, true].flatMap(force => [false, true].flatMap(allowOversize => [false, true].map(pruneClippedRoots =>
  ({ force, allowOversize, pruneClippedRoots }))))

afterEach(() => interfacePreference.reset())

test('random drop queries stay bit-identical to the baseline implementation', () => {
  const rnd = mulberry32(0x20261209)
  const modes: UiMode[] = ['figma', 'sketch']
  for (let docIndex = 0; docIndex < 8; docIndex++) {
    const { doc, page, ids } = randomDocument(rnd)
    const index = createCanvasDropIndex(doc, page)
    const legacyIndex = createCanvasDropIndexLegacy(doc, page)
    for (const mode of modes) {
      interfacePreference.set({ uiMode: mode })
      const points = samplePoints(rnd, doc)
      for (const point of points) {
        const roots = pickRoots(rnd, ids)
        for (const combo of combinations) {
          const reuse = docIndex % 2 === 0
          const got = canvasDropFrame(doc, page, roots, point, combo.force, reuse ? index : undefined, combo)
          const want = canvasDropFrameLegacy(doc, page, roots, point, combo.force, reuse ? legacyIndex : undefined, combo)
          expect(got, JSON.stringify({ docIndex, mode, point, roots, ...combo })).toBe(want)
        }
        // Cross-index reuse: the legacy loop ignores pre-cull state, the new
        // loop fills it in, and both must still agree with fresh indexes.
        const crossRoots = pickRoots(rnd, ids)
        const combo = combinations[Math.floor(rnd() * combinations.length)]!
        expect(canvasDropFrame(doc, page, crossRoots, point, combo.force, legacyIndex, combo),
          JSON.stringify({ docIndex, mode, point, roots: crossRoots, ...combo, cross: 'new-on-legacy' }))
          .toBe(canvasDropFrameLegacy(doc, page, crossRoots, point, combo.force, index, combo))
      }
    }
  }
})

test('a reused index tracks live gesture geometry, clipping and visibility', () => {
  let doc = blank('live')
  const a = node('frame', 0, 0, 200, 200), b = node('frame', 30, 30, 80, 80)
  const c = node('frame', 1200, 0, 120, 120), n = node('rectangle', 10, 10, 20, 20)
  a.children = [b.id]
  doc.nodes = Object.fromEntries([a, b, c, n].map(x => [x.id, x]))
  doc.pages[0].children = [a.id, c.id, n.id]
  const page = doc.pages[0].id
  const index = createCanvasDropIndex(doc, page)
  const verify = (p: Point, opts: { pruneClippedRoots?: boolean } = {}) => {
    const reused = canvasDropFrame(doc, page, [n.id], p, false, index, opts)
    expect(reused, 'reused index must match a freshly built index').toBe(canvasDropFrame(doc, page, [n.id], p, false, undefined, opts))
    expect(reused, 'new implementation must match the baseline implementation').toBe(canvasDropFrameLegacy(doc, page, [n.id], p, false, undefined, opts))
    return reused
  }
  expect(verify({ x: 60, y: 60 })).toBe(b.id)
  // An auto-layout gesture grows the stationary parent; same index, new box.
  doc = produceDraft(doc, draft => { draft.nodes[a.id].width = 800; draft.nodes[a.id].height = 400 })
  expect(verify({ x: 500, y: 60 })).toBe(a.id)
  // A moved child invalidates its own cached box only.
  doc = produceDraft(doc, draft => { draft.nodes[b.id].transform = [1, 0, 0, 1, 620, 40] })
  expect(verify({ x: 660, y: 80 })).toBe(b.id)
  // Rotating the ancestor invalidates every descendant box through the chain.
  doc = produceDraft(doc, draft => { draft.nodes[a.id].transform = multiply(rotate(45), [1, 0, 0, 1, 0, 0]) })
  const rotated = apply(multiply(worldMatrix(doc, a.id), doc.nodes[b.id].transform), { x: 40, y: 40 })
  expect(verify(rotated)).toBe(b.id)
  doc = produceDraft(doc, draft => { draft.nodes[b.id].visible = false })
  expect(verify(rotated)).toBe(a.id)
  // Shrinking and unrotating again must drop the grown rotated box.
  doc = produceDraft(doc, draft => {
    draft.nodes[a.id].transform = [1, 0, 0, 1, 0, 0]
    draft.nodes[a.id].width = 200
    draft.nodes[a.id].height = 200
    draft.nodes[b.id].transform = [1, 0, 0, 1, 30, 30]
    draft.nodes[b.id].visible = true
  })
  expect(verify({ x: 500, y: 60 })).toBeUndefined()
  expect(verify({ x: 60, y: 60 })).toBe(b.id)
  // A sibling root moving its geometry flips the painter-order verdict.
  doc = produceDraft(doc, draft => { draft.nodes[c.id].transform = [1, 0, 0, 1, -50, -50]; draft.nodes[c.id].width = 300; draft.nodes[c.id].height = 300 })
  expect(verify({ x: 60, y: 60 })).toBe(c.id)
  expect(verify({ x: 60, y: 60 }, { pruneClippedRoots: true })).toBe(c.id)
})

function gridDocument() {
  const doc = blank('grid'), moving = node('rectangle', 10, 10, 20, 20)
  doc.nodes[moving.id] = moving
  doc.pages[0].children.push(moving.id)
  const frames: DesignNode[] = []
  for (let i = 0; i < 100; i++) {
    const frame = node('frame', (i % 10) * 300, Math.floor(i / 10) * 220, 280, 200)
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    frames.push(frame)
  }
  return { doc, page: doc.pages[0].id, movingId: moving.id, midFrameId: frames[50]!.id }
}
function resetCounters() {
  counters.worldMatrix = 0
  counters.inverse = 0
  counters.interactivePath = 0
  counters.kernelFillWorld = 0
}
const snapshot = () => ({ ...counters })

test('points outside every frame skip all per-frame exact work', () => {
  const { doc, page, movingId } = gridDocument()
  const far = { x: -20000, y: -20000 }
  resetCounters(); canvasDropFrameLegacy(doc, page, [movingId], far, false, undefined)
  const legacyPlain = snapshot()
  resetCounters(); canvasDropFrameLegacy(doc, page, [movingId], far, false, undefined, { pruneClippedRoots: true })
  const legacyPrune = snapshot()
  resetCounters(); canvasDropFrame(doc, page, [movingId], far, false, undefined)
  const freshPlain = snapshot()
  resetCounters(); canvasDropFrame(doc, page, [movingId], far, false, undefined, { pruneClippedRoots: true })
  const freshPrune = snapshot()
  const index = createCanvasDropIndex(doc, page)
  resetCounters(); canvasDropFrame(doc, page, [movingId], far, false, index)
  const first = snapshot()
  resetCounters(); canvasDropFrame(doc, page, [movingId], far, false, index)
  const warm = snapshot()
  // Baseline walks the interactive path and inverts a matrix per frame.
  expect(legacyPlain.interactivePath).toBe(100)
  expect(legacyPlain.inverse).toBe(100)
  expect(legacyPlain.kernelFillWorld).toBe(0)
  // The pre-cull replaces that with one widened box per entry.
  expect(freshPlain.interactivePath).toBe(0)
  expect(freshPlain.inverse).toBe(0)
  expect(freshPlain.worldMatrix).toBe(100)
  // Figma root pruning no longer runs a kernel fill per clipped root when
  // every entry of the page is pre-culled.
  expect(legacyPrune.kernelFillWorld).toBe(100)
  expect(freshPrune.kernelFillWorld).toBe(0)
  // A warm gesture index answers from cached boxes with no matrix work.
  expect(first.worldMatrix).toBe(100)
  expect(warm.worldMatrix).toBe(0)
  expect(warm.interactivePath).toBe(0)
  expect(warm.kernelFillWorld).toBe(0)
})

test('exact fill verdicts keep their count while routing work collapses', () => {
  const { doc, page, movingId, midFrameId } = gridDocument()
  // The painter-ordered index iterates deepest-page-root last visited first;
  // frame 50 sits halfway through that order for a 100-frame grid.
  const inside = apply(worldMatrix(doc, midFrameId), { x: 140, y: 100 })
  resetCounters(); const want = canvasDropFrameLegacy(doc, page, [movingId], inside, false, undefined)
  const legacy = snapshot()
  resetCounters(); const got = canvasDropFrame(doc, page, [movingId], inside, false, undefined)
  const fresh = snapshot()
  expect(want).toBe(midFrameId)
  expect(got).toBe(want)
  // The kernel stays the sole verdict: exactly one fill call in both.
  expect(legacy.kernelFillWorld).toBe(1)
  expect(fresh.kernelFillWorld).toBe(1)
  expect(fresh.interactivePath).toBe(1)
  expect(legacy.interactivePath).toBe(50)
  expect(fresh.inverse).toBe(1)
  expect(legacy.inverse).toBe(50)
  // A warm index keeps only the surviving entry's exact work.
  const index = createCanvasDropIndex(doc, page)
  canvasDropFrame(doc, page, [movingId], inside, false, index)
  resetCounters(); const gotWarm = canvasDropFrame(doc, page, [movingId], inside, false, index)
  const warm = snapshot()
  expect(gotWarm).toBe(want)
  // One exact matrix for the surviving frame plus the oversize check's matrix
  // for the moving rectangle itself.
  expect(warm.worldMatrix).toBe(2)
  expect(warm.interactivePath).toBe(1)
  expect(warm.inverse).toBe(1)
  expect(warm.kernelFillWorld).toBe(1)
})

test('non-finite probes reach the exact path identically in both implementations', () => {
  const doc = blank('finite'), f = node('frame', 0, 0, 100, 100)
  doc.nodes[f.id] = f
  doc.pages[0].children.push(f.id)
  const page = doc.pages[0].id
  // A NaN probe passes every widened-box comparison open, reaches the kernel
  // with a non-finite device matrix, and fails validation in both loops.
  expect(() => canvasDropFrameLegacy(doc, page, [], { x: NaN, y: 10 })).toThrow()
  expect(() => canvasDropFrame(doc, page, [], { x: NaN, y: 10 })).toThrow()
  // Large finite probes are rejected by the box tests, never by the kernel.
  expect(canvasDropFrameLegacy(doc, page, [], { x: 1e9, y: 10 })).toBeUndefined()
  expect(canvasDropFrame(doc, page, [], { x: 1e9, y: 10 })).toBeUndefined()
})

test('chains beyond the worldMatrix depth limit keep its exact error', () => {
  const doc = blank('deep')
  let parent: string | undefined
  for (let i = 0; i < 70; i++) {
    const f = node('frame', 0, 0, 100, 100)
    doc.nodes[f.id] = f
    if (parent === undefined) doc.pages[0].children.push(f.id)
    else doc.nodes[parent].children.push(f.id)
    parent = f.id
  }
  const page = doc.pages[0].id
  // The pre-cull neither caches nor culls on over-deep chains, so the exact
  // worldMatrix depth error still surfaces on the same first entry.
  expect(() => canvasDropFrameLegacy(doc, page, [], { x: 50, y: 50 })).toThrow(/maximum depth/)
  expect(() => canvasDropFrame(doc, page, [], { x: 50, y: 50 })).toThrow(/maximum depth/)
  const index = createCanvasDropIndex(doc, page)
  expect(() => canvasDropFrame(doc, page, [], { x: 50, y: 50 }, false, index)).toThrow(/maximum depth/)
})
