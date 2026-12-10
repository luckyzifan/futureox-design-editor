import { expect, test, vi } from 'vitest'
import { blank, node, effect } from '../model'
import { InteractionLayerPlanner, interactionOffsets, interactionTransformsOnly, interactionPatchedDocument, interactionPatchedOffsets, planInteractionLayers, pageBackdropPadding, siblingIntervalClip, siblingIntervalOrder, siblingIntervalShift } from './interaction-layers'
import { CanvasSceneSnapshots } from '../canvas-scene-snapshots'
import { produceDocumentDraft } from '../document-patch'
import {scene} from '../geometry'

test('an opted-in sole empty normal group splits into ordered independent subtree pixels',()=>{
 const doc=blank(),group=node('group',100,80,400,300),a=node('rectangle',10,10,80,80),b=node('rectangle',40,30,80,80),c=node('rectangle',70,60,80,80)
 group.blend='normal';group.children=[a.id,b.id,c.id];group.fills=[];group.strokes=[];group.effects=[];group.clip=false
 doc.nodes=Object.fromEntries([group,a,b,c].map(n=>[n.id,n]));doc.pages[0].children=[group.id]
 const stacked=planInteractionLayers(doc,doc.pages[0].id,[b.id])!
 expect(stacked.layers.map(layer=>layer.moving??layer.roots[0])).toEqual([a.id,b.id,c.id])
 expect(stacked.layers[1].interval).toMatchObject({parent:group.id,start:1,end:2,paintParent:false,clipChildren:false})
 const plan=planInteractionLayers(doc,doc.pages[0].id,[b.id],undefined,{neutralPageGroup:true})!
 expect(plan.layers.map(l=>l.roots)).toEqual([[a.id],[b.id],[c.id]])
 expect(plan.layers.map(l=>l.moving)).toEqual([undefined,b.id,undefined])
 expect(plan.layers.every(l=>l.document===doc)).toBe(true)
 for(const mutate of [()=>{group.opacity=.5},()=>{group.effects=[effect('blur')]},()=>{a.mask=true},()=>{a.effects=[effect('background-blur')]}]){
  const before=structuredClone(doc);mutate()
  expect(planInteractionLayers(doc,doc.pages[0].id,[b.id],undefined,{neutralPageGroup:true})).toBeNull()
  Object.assign(group,before.nodes[group.id]);Object.assign(a,before.nodes[a.id]);doc.pages=before.pages
 }
 for(const mutate of [()=>{group.clip=true},()=>{group.fills=a.fills},()=>{doc.pages[0].children.push(c.id)}]){
  const before=structuredClone(doc);mutate()
  expect(planInteractionLayers(doc,doc.pages[0].id,[b.id])?.layers.some(layer=>layer.interval&&layer.moving===b.id)).toBe(true)
  Object.assign(group,before.nodes[group.id]);Object.assign(a,before.nodes[a.id]);doc.pages=before.pages
 }
})

test('producer-witnessed poses avoid re-enumerating the node table and still reject unrelated edits', () => {
  const doc = blank(), a = node('rectangle', 0, 0, 40, 40), b = node('rectangle', 80, 0, 40, 40)
  doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
  const plan = { document: doc, pageId: doc.pages[0].id, ids: [a.id], layers: [] }
  const moved = produceDocumentDraft(doc, d => { d.nodes[a.id].transform[4] = 12 })
  const entries = Object.entries, keys = Object.keys
  const e = vi.spyOn(Object, 'entries').mockImplementation(((value: object) => {
    if (value === moved.nodes || value === doc.nodes) throw Error('Unexpected whole-node enumeration')
    return entries(value)
  }) as typeof Object.entries)
  const k = vi.spyOn(Object, 'keys').mockImplementation(value => {
    if (value === moved.nodes || value === doc.nodes) throw Error('Unexpected whole-node enumeration')
    return keys(value)
  })
  try {
    expect(interactionOffsets(plan, moved)?.get(a.id)).toEqual({ x: 12, y: 0 })
    expect(interactionTransformsOnly(plan, moved)).toBe(true)
  } finally { e.mockRestore(); k.mockRestore() }
  for (const changed of [
    produceDocumentDraft(moved, d => { d.nodes[b.id].opacity = .5 }),
    produceDocumentDraft(moved, d => { delete d.nodes[b.id] }),
    produceDocumentDraft(moved, d => { d.nodes[a.id].fills = [...d.nodes[a.id].fills] }),
  ]) {
    expect(interactionOffsets(plan, changed)).toBeNull()
    expect(interactionTransformsOnly(plan, changed)).toBe(false)
  }
  // A clone has no private witness. Its unrelated mutation must be found by
  // the original full comparison rather than by selected-ID hints.
  const unknown = { ...moved, nodes: { ...moved.nodes, [b.id]: { ...moved.nodes[b.id], opacity: .4 } } }
  expect(interactionOffsets(plan, unknown)).toBeNull()
  expect(interactionTransformsOnly(plan, unknown)).toBe(false)
})

test('overlapping, interleaved selected boards retain their paint order and internal backdrop/masks', () => {
  const doc = blank(), roots = Array.from({ length: 5 }, (_, i) => node('frame', i * 10, 0, 300, 300))
  roots.forEach(root => { root.blend = 'normal'; doc.nodes[root.id] = root })
  const glass = node('rectangle', 20, 20, 80, 80); glass.effects = [effect('background-blur')]
  roots[1].children = [glass.id]; doc.nodes[glass.id] = glass
  doc.pages[0].children = roots.map(n => n.id)
  const plan = planInteractionLayers(doc, doc.pages[0].id, [roots[1].id, roots[3].id])!
  expect(plan.layers.map(layer => layer.roots)).toEqual(roots.map(root => [root.id]))
  for (const layer of plan.layers) expect(layer.document).toBe(doc)
  expect(plan.layers[1].document.nodes[glass.id]).toBe(glass)
  const moved = interactionPatchedDocument(doc, { [roots[1].id]: { transform: [1, 0, 0, 1, 40, 20] } })
  expect(interactionOffsets(plan, moved)?.get(roots[1].id)).toEqual({ x: 30, y: 20 })
  expect(interactionOffsets(plan, { ...moved, nodes: { ...moved.nodes, [glass.id]: { ...glass, opacity: .5 } } })).toBeNull()
})

test('external backdrop, page masks and derived placement changes never become independent bitmaps', () => {
  const doc = blank(), root = node('frame', 0, 0, 100, 100)
  root.blend = 'normal'; doc.nodes[root.id] = root; doc.pages[0].children = [root.id]
  const plan = planInteractionLayers(doc, doc.pages[0].id, [root.id])!
  expect(interactionOffsets(plan, interactionPatchedDocument(doc, { [root.id]: { transform: [2, 0, 0, 2, 0, 0] } }))).toBeNull()
  root.effects = [effect('glass')]
  expect(planInteractionLayers(doc, doc.pages[0].id, [root.id])).toBeNull()
  root.effects = []; root.mask = true
  expect(planInteractionLayers(doc, doc.pages[0].id, [root.id])).toBeNull()
})

test('internal blur does not inflate cross-board dependency damage',()=>{
  const doc=blank(),root=node('frame',0,0,1000,1000),child=node('rectangle',10,10,100,100)
  root.blend='normal';root.effects=[{...effect('background-blur'),radius:18}]
  child.effects=[{...effect('background-blur'),radius:500}]
  root.children=[child.id];doc.nodes[root.id]=root;doc.nodes[child.id]=child;doc.pages[0].children=[root.id]
  expect(pageBackdropPadding(doc,scene(doc,doc.pages[0].id))).toBe(54)
  root.blend='pass-through'
  expect(pageBackdropPadding(doc,scene(doc,doc.pages[0].id))).toBe(1554)
})

test('stationary captures exclude distant boards while the selected board stays complete', () => {
  const doc = blank(), roots = [node('frame', 0, 0, 200, 200), node('frame', 400, 0, 200, 200), node('frame', 15000, 0, 200, 200)]
  for (const root of roots) { root.blend = 'normal'; doc.nodes[root.id] = root }
  doc.pages[0].children = roots.map(root => root.id)
  const viewport = { x: -50, y: -50, width: 800, height: 400 }
  const plan = planInteractionLayers(doc, doc.pages[0].id, [roots[1].id], viewport)!
  expect(plan.layers).toHaveLength(2)
  expect(plan.layers.find(layer => layer.moving)?.bounds.width).toBeGreaterThan(200)
  expect(plan.layers.every(layer => layer.bounds.width <= 800)).toBe(true)
  expect(plan.viewport).toEqual(viewport)
})

test('pointer translations do not enumerate an unchanged document and reject non-translation edits', () => {
  const doc = blank(), root = node('frame', 10, 20, 100, 100)
  root.blend = 'normal'; doc.nodes[root.id] = root; doc.pages[0].children = [root.id]
  const plan = planInteractionLayers(doc, doc.pages[0].id, [root.id])!
  let scans = 0
  doc.nodes = new Proxy(doc.nodes, { ownKeys(target) { scans++; return Reflect.ownKeys(target) } })
  for (let x = 1; x <= 100; x++) expect(interactionPatchedOffsets(plan, doc, {
    [root.id]: { transform: [1, 0, 0, 1, 10 + x, 20] },
  })?.get(root.id)).toEqual({ x, y: 0 })
  expect(scans).toBe(0)
  expect(interactionPatchedOffsets(plan, doc, { [root.id]: { opacity: .5 } })).toBeNull()
  expect(interactionPatchedOffsets(plan, doc, { [root.id]: { transform: [2, 0, 0, 2, 10, 20] } })).toBeNull()
  const edited = { ...doc, nodes: { ...doc.nodes, [root.id]: { ...root, opacity: .5 } } }
  expect(interactionPatchedOffsets(plan, edited, { [root.id]: { transform: [1, 0, 0, 1, 20, 20] } })).toBeNull()
})

test('camera preparation reads only selected ids for its exact source snapshot, but validates every replacement snapshot', () => {
  const doc = blank(), selected = node('frame', 10, 20, 100, 100), child = node('rectangle', 5, 5, 10, 10)
  selected.blend = 'normal'; selected.children = [child.id]
  doc.nodes[selected.id] = selected; doc.nodes[child.id] = child
  doc.pages[0].children = [selected.id]
  const plan = planInteractionLayers(doc, doc.pages[0].id, [selected.id])!
  let scans = 0
  doc.nodes = new Proxy(doc.nodes, { ownKeys(target) { scans++; return Reflect.ownKeys(target) } })
  for (let camera = 0; camera < 100; camera++)
    expect(interactionOffsets(plan, doc)).toEqual(new Map([[selected.id, { x: 0, y: 0 }]]))
  expect(scans).toBe(0)

  const moved = interactionPatchedDocument(doc, { [selected.id]: { transform: [1, 0, 0, 1, 23, -9] } })
  expect(interactionOffsets(plan, moved)?.get(selected.id)).toEqual({ x: 13, y: -29 })
  expect(scans).toBeGreaterThan(0)
  expect(interactionOffsets(plan, { ...moved, nodes: { ...moved.nodes,
    [child.id]: { ...child, opacity: .75 } } })).toBeNull()
  expect(interactionOffsets(plan, { ...moved, pages: [...moved.pages] })).toBeNull()

  // The general validator reports only own, reachable node keys and de-duplicates
  // selections. The snapshot shortcut retains that behavior for invalid plans.
  expect(interactionOffsets({ ...plan, ids: [selected.id, selected.id, 'missing', 'toString'] }, doc))
    .toEqual(new Map([[selected.id, { x: 0, y: 0 }]]))
})

test('nested selections split only empty independent wrappers and keep interleaved order',()=>{
 const doc=blank(),group=node('group',20,30,100,100),a=node('rectangle',0,0,40,40),b=node('rectangle',10,10,40,40),c=node('rectangle',20,20,40,40)
 group.blend='pass-through';group.fills=[];group.strokes=[];group.children=[a.id,b.id,c.id];group.transform=[0,2,-2,0,20,30]
 for(const n of [group,a,b,c])doc.nodes[n.id]=n
 doc.pages[0].children=[group.id]
 const plan=planInteractionLayers(doc,doc.pages[0].id,[a.id,c.id])!
 expect(plan.layers.map(layer=>layer.roots)).toEqual([[a.id],[b.id],[c.id]])
 expect(plan.parentLinear?.get(a.id)).toEqual([0,2,-2,0])
 group.opacity=.5;expect(planInteractionLayers(doc,doc.pages[0].id,[a.id])).toBeNull()
 group.opacity=1;group.clip=true;expect(planInteractionLayers(doc,doc.pages[0].id,[a.id])).toBeNull()
 group.clip=false;group.blend='normal';expect(planInteractionLayers(doc,doc.pages[0].id,[a.id])).toBeNull()
 group.blend='pass-through';expect(planInteractionLayers(doc,doc.pages[0].id,[group.id,a.id])).toBeNull()
})

test('root plans avoid the document parent table and camera changes only clip a borrowed structure', () => {
  const doc = blank(), roots = Array.from({ length: 3000 }, (_, i) => node('rectangle', i * 40, 0, 20, 20))
  for (const root of roots) doc.nodes[root.id] = root
  doc.pages[0].children = roots.map(root => root.id)
  let enumerations = 0
  doc.nodes = new Proxy(doc.nodes, { ownKeys(target) { enumerations++; return Reflect.ownKeys(target) } })
  const pageId = doc.pages[0].id, ids = [roots[100].id, roots[200].id], store = new CanvasSceneSnapshots(), owner = {}
  store.begin(owner, 1, pageId, true)
  const snapshot = store.currentScene(doc, pageId), borrowed = store.borrowCurrentScene(doc, pageId, 1)!
  let boundsReads = 0
  for (const entry of snapshot.entries) {
    const bounds = entry.bounds
    Object.defineProperty(entry, 'bounds', { get() { boundsReads++; return bounds } })
  }
  enumerations = 0
  const planner = new InteractionLayerPlanner(), options = { scene: borrowed, epoch: 1 }
  const before = planner.plan(doc, pageId, ids, { x: 0, y: 0, width: 100, height: 100 }, options)!
  const reads = boundsReads
  expect(reads).toBeGreaterThan(0)
  for (let x = 0; x < 60; x++) {
    const plan = planner.plan(doc, pageId, ids, { x: x * 100, y: 0, width: 200, height: 100 }, options)!
    expect(plan.layers.filter(layer => layer.moving).map(layer => layer.bounds))
      .toEqual(before.layers.filter(layer => layer.moving).map(layer => layer.bounds))
    expect(plan.parentLinear).toEqual(new Map(ids.map(id => [id, [1, 0, 0, 1]])))
  }
  expect(enumerations).toBe(0)
  expect(boundsReads).toBe(reads)
  // Eviction/session revocation must invalidate even a same-object cached plan.
  store.begin(owner, 2, pageId, true)
  roots[100].effects = [effect('glass')]
  expect(planner.plan(doc, pageId, ids, undefined, options)).toBeNull()
})

test('structural cache separates selections, neutral policy, publications and mutable callers', () => {
  const doc = blank(), group = node('group', 0, 0, 200, 100), a = node('rectangle', 0, 0, 40, 40), b = node('rectangle', 80, 0, 40, 40)
  group.blend = 'normal'; group.children = [a.id, b.id]; group.fills = []; group.strokes = []
  doc.nodes = { [group.id]: group, [a.id]: a, [b.id]: b }; doc.pages[0].children = [group.id]
  const pageId = doc.pages[0].id, store = new CanvasSceneSnapshots(), owner = {}, planner = new InteractionLayerPlanner()
  store.begin(owner, 1, pageId, true); store.currentScene(doc, pageId)
  const options = { scene: store.borrowCurrentScene(doc, pageId, 1)!, epoch: 1 }
  expect(planner.plan(doc, pageId, [a.id], undefined, options)?.layers.find(layer => layer.moving === a.id)?.interval?.parent).toBe(group.id)
  expect(planner.plan(doc, pageId, [a.id], undefined, { ...options, neutralPageGroup: true })?.layers[0].moving).toBe(a.id)
  expect(planner.plan(doc, pageId, [b.id], undefined, { ...options, neutralPageGroup: true })?.layers[1].moving).toBe(b.id)
  expect(planner.plan(doc, pageId, [a.id], undefined, options)?.layers.find(layer => layer.moving === a.id)?.interval?.parent).toBe(group.id)
  expect(planner.plan(doc, pageId, [group.id], undefined, options)).not.toBeNull()
  const changed = { ...doc, nodes: { ...doc.nodes, [group.id]: { ...group, mask: true } } }
  expect(planner.plan(changed, pageId, [group.id], undefined, options)).toBeNull()
  // Without a publication capability, identical objects remain mutable drafts.
  expect(planner.plan(doc, pageId, [group.id])).not.toBeNull()
  group.mask = true
  expect(planner.plan(doc, pageId, [group.id])).toBeNull()
  planner.clear()
})

test('a dragged child of a page frame is composited between its siblings and clipped to the frame', () => {
  const doc = blank(), frame = node('frame', 10, 20, 200, 150)
  const back = node('rectangle', 10, 10, 80, 80)
  const mid = node('group', 40, 30, 80, 80)
  const midLeaf = node('rectangle', -8, -4, 96, 88)
  midLeaf.effects = [{ ...effect('shadow'), radius: 6, x: 4, y: 4 }]
  mid.children = [midLeaf.id]
  const front = node('rectangle', 70, 20, 80, 80)
  const other = node('rectangle', 300, 40, 40, 40)
  frame.children = [back.id, mid.id, front.id]
  for (const item of [frame, back, mid, midLeaf, front, other]) doc.nodes[item.id] = item
  doc.pages[0].children = [frame.id, other.id]
  const plan = planInteractionLayers(doc, doc.pages[0].id, [mid.id])!
  expect(plan.layers.map(layer => layer.moving ?? layer.roots[0])).toEqual([back.id, mid.id, front.id, other.id])
  expect(plan.layers[1].interval).toEqual({ parent: frame.id, start: 1, end: 2, paintParent: false, clipChildren: false })
  expect(plan.layers[1].bounds.x).toBeLessThanOrEqual(10 + 40 - 8 - 20)
  expect(plan.layers[1].bounds.width).toBeGreaterThanOrEqual(96 + 40)
  expect(plan.layers[0].interval).toMatchObject({ start: 0, end: 1, paintParent: true, clipChildren: true })
  expect(plan.layers[2].interval).toMatchObject({ start: 2, end: 3, paintParent: false, clipChildren: true })
  expect(plan.layers[1].clip).toEqual({ x: 10, y: 20, width: 200, height: 150 })
  expect(plan.layers[3].interval).toBeUndefined()
  expect(plan.parentLinear?.get(mid.id)).toEqual([1, 0, 0, 1])
  const moved = produceDocumentDraft(doc, draft => { draft.nodes[mid.id].transform[4] = 90 })
  expect(siblingIntervalShift(plan, moved)?.get(mid.id)).toEqual({ x: 50, y: 0 })
  expect(siblingIntervalOrder(plan, moved)).toBeUndefined()
  expect(siblingIntervalClip(doc, doc.pages[0].id, mid.id)).toEqual(plan.layers[1].clip)
  const reparented = produceDocumentDraft(doc, draft => {
    draft.nodes[frame.id].children = [back.id, front.id]
    draft.pages[0].children = [frame.id, other.id, mid.id]
    draft.nodes[mid.id].transform = [1, 0, 0, 1, 320, 40]
  })
  expect(siblingIntervalOrder(plan, reparented)).toEqual([0, 4, 2, 3])
  expect(siblingIntervalClip(reparented, doc.pages[0].id, mid.id)).toBeNull()
  frame.effects = [effect('blur')]
  expect(planInteractionLayers(doc, doc.pages[0].id, [mid.id])).toBeNull()
})

test('clipped parents with rounded corners decline rectangular sibling-interval clipping', () => {
  const doc = blank(), frame = node('frame', 10, 20, 200, 150)
  const back = node('rectangle', 10, 10, 80, 80)
  const mid = node('rectangle', 40, 30, 80, 80)
  frame.clip = true
  frame.radii = [16, 16, 16, 16]
  frame.children = [back.id, mid.id]
  for (const item of [frame, back, mid]) doc.nodes[item.id] = item
  doc.pages[0].children = [frame.id]

  expect(planInteractionLayers(doc, doc.pages[0].id, [mid.id])).toBeNull()
  expect(siblingIntervalClip(doc, doc.pages[0].id, mid.id)).toBeUndefined()

  // Unclipped rounded frames or clipped sharp frames remain eligible.
  frame.clip = false
  expect(planInteractionLayers(doc, doc.pages[0].id, [mid.id])?.layers.some(layer => layer.interval && layer.moving === mid.id)).toBe(true)
  expect(siblingIntervalClip(doc, doc.pages[0].id, mid.id)).toBeNull()

  frame.clip = true
  frame.radii = [0, 0, 0, 0]
  expect(planInteractionLayers(doc, doc.pages[0].id, [mid.id])?.layers.some(layer => layer.interval && layer.moving === mid.id)).toBe(true)
  expect(siblingIntervalClip(doc, doc.pages[0].id, mid.id)).toEqual({ x: 10, y: 20, width: 200, height: 150 })
})

test('clipped artboards with a children[0] full-frame opaque rect shape mask support sibling-interval dragging', () => {
  const doc = blank(), frame = node('frame', 0, 0, 1920, 1080)
  frame.clip = true
  frame.radii = [0, 0, 0, 0]
  frame.fills = []
  const mask = node('rectangle', 0, 0, 1920, 1080)
  mask.mask = true
  mask.maskType = 'shape'
  mask.fills = [{ ...mask.fills[0], color: 'color(srgb 0.035 0.078 0.137 / 1)', opacity: 1, visible: true }]
  const bg = node('rectangle', 0, 0, 1920, 1080)
  const card = node('group', 200, 300, 400, 200)
  const cardRect = node('rectangle', 0, 0, 400, 200)
  card.children = [cardRect.id]
  const badge = node('rectangle', 500, 320, 80, 40)
  frame.children = [mask.id, bg.id, card.id, badge.id]
  for (const item of [frame, mask, bg, card, cardRect, badge]) doc.nodes[item.id] = item
  doc.pages[0].children = [frame.id]

  const plan = planInteractionLayers(doc, doc.pages[0].id, [card.id])
  expect(plan).not.toBeNull()
  expect(plan!.layers.map(layer => layer.moving ?? layer.roots[0])).toEqual([mask.id, card.id, badge.id])
  expect(plan!.layers[0].interval).toMatchObject({ parent: frame.id, start: 0, end: 2, clipChildren: true })
  expect(plan!.layers[1].interval).toMatchObject({ parent: frame.id, start: 2, end: 3, clipChildren: false })
  expect(plan!.layers[1].clip).toEqual({ x: 0, y: 0, width: 1920, height: 1080 })
  expect(plan!.layers[2].interval).toMatchObject({ parent: frame.id, start: 3, end: 4, clipChildren: true })

  // Selecting the mask itself, shrinking it, making it translucent, or unclipping the frame must fail closed.
  expect(planInteractionLayers(doc, doc.pages[0].id, [mask.id])).toBeNull()
  mask.width = 960
  expect(planInteractionLayers(doc, doc.pages[0].id, [card.id])).toBeNull()
  mask.width = 1920
  mask.opacity = 0.5
  expect(planInteractionLayers(doc, doc.pages[0].id, [card.id])).toBeNull()
  mask.opacity = 1
  frame.clip = false
  expect(planInteractionLayers(doc, doc.pages[0].id, [card.id])).toBeNull()
})

test('sparse above sibling intervals split across large empty gaps while preserving paint order', () => {
  const doc = blank(), frame = node('frame', 0, 0, 1920, 1080)
  frame.clip = true
  frame.radii = [0, 0, 0, 0]
  frame.fills = [{ ...frame.fills[0], color: '#091423', opacity: 1, visible: true }]
  const bg = node('rectangle', 0, 0, 1920, 1080)
  const map = node('rectangle', 450, 140, 1000, 800)
  const bottomA = node('rectangle', 100, 860, 400, 180)
  const bottomB = node('rectangle', 520, 860, 400, 180)
  const topHeader = node('rectangle', 500, 10, 900, 120)
  frame.children = [bg.id, map.id, bottomA.id, bottomB.id, topHeader.id]
  for (const item of [frame, bg, map, bottomA, bottomB, topHeader]) doc.nodes[item.id] = item
  doc.pages[0].children = [frame.id]

  const plan = planInteractionLayers(doc, doc.pages[0].id, [map.id])
  expect(plan).not.toBeNull()
  const intervals = plan!.layers.map(l => l.interval)
  expect(intervals).toEqual([
    { parent: frame.id, start: 0, end: 1, paintParent: true, clipChildren: true },
    { parent: frame.id, start: 1, end: 2, paintParent: false, clipChildren: false },
    { parent: frame.id, start: 2, end: 4, paintParent: false, clipChildren: true },
    { parent: frame.id, start: 4, end: 5, paintParent: false, clipChildren: true },
  ])
  const aboveArea = plan!.layers.slice(2).reduce((sum, l) => sum + l.bounds.width * l.bounds.height, 0)
  expect(aboveArea).toBeLessThan(1_000_000)
})

test('clipped sibling artboards clamp stationary bounds to their clip frame and stay culled when off-viewport', () => {
  const doc = blank()
  const leftBoard = node('frame', 0, 0, 1920, 1080)
  leftBoard.clip = true
  leftBoard.radii = [0, 0, 0, 0]
  const bg = node('rectangle', -600, -400, 3000, 1900)
  const card = node('rectangle', 500, 200, 400, 300)
  const badge = node('rectangle', 100, 100, 200, 80)
  leftBoard.children = [bg.id, card.id, badge.id]

  const rightBoard = node('frame', 2020, 0, 1920, 1080)
  rightBoard.clip = true
  rightBoard.radii = [0, 0, 0, 0]
  const overflowGlow = node('rectangle', -1500, -300, 3600, 1800)
  rightBoard.children = [overflowGlow.id]

  for (const item of [leftBoard, bg, card, badge, rightBoard, overflowGlow]) doc.nodes[item.id] = item
  doc.pages[0].children = [leftBoard.id, rightBoard.id]

  // Viewport centered on leftBoard; rightBoard's clipped overflow must not enter this viewport.
  const plan = planInteractionLayers(doc, doc.pages[0].id, [card.id], { x: 400, y: 100, width: 920, height: 800 })
  expect(plan).not.toBeNull()
  expect(plan!.layers.some(layer => layer.roots.includes(rightBoard.id))).toBe(false)
  // Stationary below interval is clamped to leftBoard's frame (plus 2px AA pad) before viewport clipping.
  const unclipped = planInteractionLayers(doc, doc.pages[0].id, [card.id])
  expect(unclipped).not.toBeNull()
  const below = unclipped!.layers[0]
  expect(below.bounds.width).toBeLessThanOrEqual(1924)
  expect(below.bounds.height).toBeLessThanOrEqual(1084)
  const rightLayer = unclipped!.layers.find(layer => layer.roots.includes(rightBoard.id))
  expect(rightLayer).toBeDefined()
  expect(rightLayer!.bounds.x).toBeGreaterThanOrEqual(2018)
  expect(rightLayer!.bounds.width).toBeLessThanOrEqual(1924)
})
