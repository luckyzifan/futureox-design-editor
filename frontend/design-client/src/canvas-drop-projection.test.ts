import { selectionLocalBounds } from './canvas-view'
import { afterEach, expect, test, vi } from 'vitest'
import { blank, defaultLayout, defaultSizing, node } from './model'
import { allParents, apply, boxPoints, inverse, multiply, rotate, translate, worldMatrix, type ParentMap } from './geometry'
import { kernelFillWorld } from './kernel/picking'
import { canNestSketchRoots } from './sketch-sections'
import { interactivePath } from './selection-hierarchy'
import { interfacePreference, type UiMode } from './interface-preference'
import { produceDraft } from './draft'
import { captureImmutable } from './immutable-document'
import { canvasDropFrame, createCanvasDropIndex, type CanvasDropIndex } from './canvas-drop'
import { canReparentRoots } from './layer-drop'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'

// Deterministic call counters wrap the exact-decision work so tests can assert
// workload collapses with counts instead of noisy wall-clock timings.
const counters = vi.hoisted(() => ({ worldMatrix: 0, inverse: 0, interactivePath: 0, kernelFillWorld: 0 }))
vi.mock('./geometry', async importOriginal => {
  const mod = await importOriginal<typeof import('./geometry')>()
  return {
    ...mod,
    worldMatrix: (...args: Parameters<typeof mod.worldMatrix>) => { counters.worldMatrix++; return mod.worldMatrix(...args) },
    tryInverse: (...args: Parameters<typeof mod.tryInverse>) => { counters.inverse++; return mod.tryInverse(...args) },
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
// Independent reference oracle for the culled canvas-drop implementation.
// Identical inputs must produce identical returns; changed Sketch membership
// and rotated page-root admission are mirrored deliberately (#5407).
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
  const uiMode = interfacePreference.getSnapshot().uiMode
  const sketchRoots = uiMode === 'sketch' ? roots.map(id => doc.nodes[id]) : undefined
  const figmaSections = uiMode === 'figma' && roots.some(id => doc.nodes[id]?.kind === 'section')
  const eligibleFrame = (entry: CanvasDropIndex['frames'][number]) => {
    const n=doc.nodes[entry.id]
    if(!n || moving.has(n.id) || entry.ancestors.some(id=>moving.has(id)))return
    if (sketchRoots && !canNestSketchRoots(n, sketchRoots)) return
    if (figmaSections && n.kind !== 'section') return
    const path=interactivePath(doc,page,n.id,false,parents)
    if(!path.length || path.some(id=>doc.nodes[id].instance || doc.nodes[id].instanceOrigin))return
    const world=worldMatrix(doc,n.id,parents),inv=inverse(world)
    return { n, world, inv }
  }
  const memberFitsFrame = (n: DesignNode, inv: Matrix, id: string) => {
    const child=doc.nodes[id], parent=parents.get(id)
    if (!child) return false
    if (uiMode === 'sketch' && parent === n.id) return false
    const matrix=multiply(inv,worldMatrix(doc,id,parents))
    const local = child.kind === 'group' ? selectionLocalBounds(doc, id) :
      { x: 0, y: 0, width: child.width, height: child.height }
    // Keep this independently walked oracle aligned with the authored-axis
    // admission contract for page-level and cross-frame drops (#6138).
    return Math.hypot(matrix[0], matrix[1]) * Math.abs(local.width) > n.width + 1e-9 ||
      Math.hypot(matrix[2], matrix[3]) * Math.abs(local.height) > n.height + 1e-9
  }
  let lastRoot: string | undefined, outsideRoot = false
  for(const entry of indexed.frames) {
    if (pruneClippedRoots) {
      const rootId = entry.ancestors[0] ?? entry.id
      if (rootId !== lastRoot) {
        lastRoot = rootId
        const root = doc.nodes[rootId]
        outsideRoot = moving.has(rootId) || !!root?.clip && !kernelFillWorld(root, point, worldMatrix(doc, rootId, parents), 1)
      }
      if (outsideRoot) continue
    }
    const target=eligibleFrame(entry)
    if(!target)continue
    const { n, world, inv } = target
    const local=apply(inv,point)
    if(local.x<0||local.y<0||local.x>n.width||local.y>n.height)continue
    if(!kernelFillWorld(n,point,world,1))continue
    if(entry.ancestors.some(id=>doc.nodes[id].clip&&!kernelFillWorld(doc.nodes[id],point,worldMatrix(doc,id,parents),1)))continue
    if(!force&&roots.some(id=>(!allowOversize || doc.nodes[id].children.length > 0) && memberFitsFrame(n,inv,id)))continue
    if(roots.length&&roots.every(id=>!!doc.nodes[id])&&!canReparentRoots(doc,n.id,roots,parents))continue
    return n.id
  }
  if (uiMode === 'sketch' && !force && roots.length) {
    let fallbackLastRoot: string | undefined, fallbackOutsideRoot = false
    for (const entry of indexed.frames) {
      const n = doc.nodes[entry.id]
      if (!n || !roots.every(id => parents.get(id) === n.id)) continue
      if (pruneClippedRoots) {
        const rootId = entry.ancestors[0] ?? entry.id
        if (rootId !== fallbackLastRoot) {
          fallbackLastRoot = rootId
          const root = doc.nodes[rootId]
          fallbackOutsideRoot = moving.has(rootId) || !!root?.clip && !kernelFillWorld(root, point, worldMatrix(doc, rootId, parents), 1)
        }
        if (fallbackOutsideRoot) continue
      }
      const target = eligibleFrame(entry)
      if (!target) continue
      if (roots.every(id => !!doc.nodes[id]) && !canReparentRoots(doc,n.id,roots,parents)) continue
      const { inv } = target
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
      let valid = true
      for (const id of roots) {
        const child = doc.nodes[id]
        if (!child) { valid = false; break }
        const matrix = multiply(inv, worldMatrix(doc, id, parents))
        for (const corner of boxPoints(child.kind === 'group' ? selectionLocalBounds(doc, id) : { x: 0, y: 0, width: child.width, height: child.height })) {
          const p = apply(matrix, corner)
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { valid = false; break }
          left = Math.min(left, p.x); right = Math.max(right, p.x)
          top = Math.min(top, p.y); bottom = Math.max(bottom, p.y)
        }
        if (!valid) break
      }
      if (!valid) continue
      if (!(right >= -1e-9 && left <= n.width + 1e-9 && bottom >= -1e-9 && top <= n.height + 1e-9)) continue
      const local = apply(inv, point)
      const slop = 8
      if (local.x >= left - slop && local.x <= right + slop &&
          local.y >= top - slop && local.y <= bottom + slop) return n.id
    }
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
      // Probe both sides of the exact local-box edges.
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
    const { doc: input, page, ids } = randomDocument(rnd)
    const doc = docIndex % 2 === 0 ? captureImmutable(input)! : input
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
        // Either caller can supply the same structural index.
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
  doc = captureImmutable(doc)!
  const page = doc.pages[0].id
  const index = createCanvasDropIndex(doc, page)
  const verify = (p: Point, opts: { pruneClippedRoots?: boolean } = {}) => {
    const reused = canvasDropFrame(doc, page, [n.id], p, false, index, opts)
    expect(reused, 'reused index must match a freshly built index').toBe(canvasDropFrame(doc, page, [n.id], p, false, undefined, opts))
    expect(reused, 'new implementation must match the baseline implementation').toBe(canvasDropFrameLegacy(doc, page, [n.id], p, false, undefined, opts))
    return reused
  }
  expect(verify({ x: 60, y: 60 })).toBe(b.id)
  // An auto-layout gesture grows the stationary parent in the same index.
  doc = produceDraft(doc, draft => { draft.nodes[a.id].width = 800; draft.nodes[a.id].height = 400 })
  expect(verify({ x: 500, y: 60 })).toBe(a.id)
  // A child transform replaces its cached geometry.
  doc = produceDraft(doc, draft => { draft.nodes[b.id].transform = [1, 0, 0, 1, 620, 40] })
  expect(verify({ x: 660, y: 80 })).toBe(b.id)
  // Rotating the ancestor invalidates each descendant's affine proof.
  doc = produceDraft(doc, draft => { draft.nodes[a.id].transform = multiply(rotate(45), [1, 0, 0, 1, 0, 0]) })
  const rotated = apply(multiply(worldMatrix(doc, a.id), doc.nodes[b.id].transform), { x: 40, y: 40 })
  expect(verify(rotated)).toBe(b.id)
  doc = produceDraft(doc, draft => { draft.nodes[b.id].visible = false })
  expect(verify(rotated)).toBe(a.id)
  // Shrinking and unrotating again must use the updated bounds.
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

test('warm queries reuse eligible inverse transforms and retain root clip checks', () => {
  const { doc: input, page, movingId } = gridDocument()
  const doc = captureImmutable(input)!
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
  expect(freshPlain).toEqual(legacyPlain)
  expect(freshPrune).toEqual(legacyPrune)
  expect(first).toEqual(legacyPlain)
  expect(legacyPrune.kernelFillWorld).toBe(100)
  expect(warm).toEqual({ worldMatrix: 0, inverse: 0, interactivePath: 0, kernelFillWorld: 0 })
  resetCounters()
  canvasDropFrame(doc, page, [movingId], far, false, index, { pruneClippedRoots: true })
  expect(snapshot()).toEqual(legacyPrune)
})

test('warm geometry reuse preserves exact fill and size verdicts', () => {
  const { doc: input, page, movingId, midFrameId } = gridDocument()
  const doc = captureImmutable(input)!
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
  expect(legacy.interactivePath).toBe(50)
  expect(legacy.inverse).toBe(50)
  expect(fresh).toEqual(legacy)
  const index = createCanvasDropIndex(doc, page)
  canvasDropFrame(doc, page, [movingId], inside, false, index)
  resetCounters(); const gotWarm = canvasDropFrame(doc, page, [movingId], inside, false, index)
  const warm = snapshot()
  expect(gotWarm).toBe(want)
  // Only the moving rectangle requires a matrix for the oversize check.
  expect(warm).toEqual({ worldMatrix: 1, inverse: 0, interactivePath: 0, kernelFillWorld: 1 })
})

test('an index over a mutable frame observes width changes on the same object', () => {
  const doc = blank('mutable')
  const frame = node('frame', 0, 0, 10, 50)
  doc.nodes[frame.id] = frame
  const page = doc.pages[0]
  page.children.push(frame.id)
  const index = createCanvasDropIndex(doc, page.id)
  const point = { x: 75, y: 20 }
  expect(canvasDropFrame(doc, page.id, [], point, false, index)).toBeUndefined()
  frame.width = 120
  expect(canvasDropFrame(doc, page.id, [], point, false, index)).toBe(frame.id)
})

test('outside points skip a non-invertible nested transform with and without clip pruning', () => {
  const draft = blank('small scales'), parent = node('frame', 0, 0), child = node('frame', 0, 0)
  parent.children = [child.id]
  parent.transform = child.transform = [0.0001, 0, 0, 0.0001, 0, 0]
  draft.nodes = { [parent.id]: parent, [child.id]: child }
  draft.pages[0].children.push(parent.id)
  const doc = captureImmutable(draft)!, page = doc.pages[0].id
  const index = createCanvasDropIndex(doc, page)
  const far = { x: 300, y: 300 }
  expect(() => canvasDropFrameLegacy(doc, page, [], far)).toThrow('不可逆变换')
  expect(canvasDropFrame(doc, page, [], far, false, index)).toBeUndefined()
  expect(canvasDropFrame(doc, page, [], far, false, index, { pruneClippedRoots: true })).toBeUndefined()
})

test('non-finite probes reach the exact path identically in both implementations', () => {
  const doc = blank('finite'), f = node('frame', 0, 0, 100, 100)
  doc.nodes[f.id] = f
  doc.pages[0].children.push(f.id)
  const page = doc.pages[0].id
  const source = captureImmutable(doc)!
  const index = createCanvasDropIndex(source, page)
  canvasDropFrame(source, page, [], { x: 20, y: 20 }, false, index)
  for (const y of [10, 1e9]) {
    expect(() => canvasDropFrameLegacy(source, page, [], { x: NaN, y })).toThrow()
    expect(() => canvasDropFrame(source, page, [], { x: NaN, y }, false, index)).toThrow()
  }
  // Large finite probes fail the local-box test.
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
  // The original geometry depth error still occurs on the first entry.
  expect(() => canvasDropFrameLegacy(doc, page, [], { x: 50, y: 50 })).toThrow(/maximum depth/)
  expect(() => canvasDropFrame(doc, page, [], { x: 50, y: 50 })).toThrow(/maximum depth/)
  const index = createCanvasDropIndex(doc, page)
  expect(() => canvasDropFrame(doc, page, [], { x: 50, y: 50 }, false, index)).toThrow(/maximum depth/)
})
