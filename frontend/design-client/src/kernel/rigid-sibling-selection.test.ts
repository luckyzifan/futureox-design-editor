import { afterEach, expect, test, vi } from 'vitest'
import { blank, effect, node, type Matrix } from '../model'
import { interactionOffsets, interactionPatchedOffsets, planInteractionLayers } from './interaction-layers'
import { InteractionRenderer } from './interaction-renderer'
import type { KernelClient } from './client'
import { VectorEngine } from '../generated/design-kernel/design_kernel'

afterEach(() => { vi.unstubAllEnvs() })

function fixture(count = 100, nested = true) {
  const doc = blank(), page = doc.pages[0], frame = node('frame', 32, 16, 800, 500)
  const group = node('group', 40, 20, 720, 440)
  const leaves = Array.from({ length: count + 2 }, (_, i) => node('rectangle', i % 20 * 32, Math.floor(i / 20) * 20, 20, 10))
  page.children = [frame.id]
  if (nested) frame.children = [group.id]
  const owner = nested ? group : frame
  owner.children = leaves.map(n => n.id)
  doc.nodes = Object.fromEntries([frame, ...(nested ? [group] : []), ...leaves].map(n => [n.id, n]))
  const ids = owner.children.slice(1, -1)
  const patches = Object.fromEntries(ids.map(id => {
    const m = doc.nodes[id].transform
    return [id, { transform: [1, 0, 0, 1, m[4] + 7, m[5] + 4] as Matrix }]
  }))
  const plan = () => planInteractionLayers(doc, page.id, ids, undefined, { rigidSelection: true })
  return { doc, page, frame, group, owner, leaves, ids, patches, plan }
}

test.each([false, true])('one contiguous sibling interval preserves order and the authored graph (nested %s)', nested => {
  const { doc, page, frame, group, leaves, ids, patches, plan } = fixture(100, nested)
  const before = structuredClone(doc)
  expect(planInteractionLayers(doc, page.id, ids)).toBeNull()
  ids.reverse()
  const result = plan()!
  expect(result.rigidSelection).toEqual(nested ? [72,36] : [32,16])
  expect(result.layers.map(x => [x.interval?.start, x.interval?.end])).toEqual([[0,1],[1,101],[101,102]])
  const moving = result.layers[1]
  expect(moving.roots).toEqual([...ids].reverse())
  expect(moving.clip).toEqual({ x: 32, y: 16, width: 800, height: 500 })
  expect(moving.document.nodes[frame.id].children).toEqual(leaves.map(n => n.id))
  expect(moving.document.nodes[leaves[1].id].transform[4]).toBe(nested ? 72 : 32)
  expect(moving.document.nodes[group.id]).toBeUndefined()
  expect(doc).toEqual(before)
  expect(interactionPatchedOffsets(result, doc, patches)?.get(ids[0])).toEqual({ x: 7, y: 4 })
  const changed = structuredClone(patches)
  changed[ids[50]].transform[4]++
  expect(interactionPatchedOffsets(result, doc, changed)).toBeNull()
  expect(interactionPatchedOffsets(result, doc, { [ids[1]]: patches[ids[1]] })).toBeNull()
  const unrelated = { ...doc, nodes: { ...doc.nodes, [ids[0]]: { ...doc.nodes[ids[0]], ...patches[ids[0]] } } }
  expect(interactionOffsets(result, unrelated)).toBeNull()
})

test('invalid selections and dependent scopes use the regular editor', () => {
  expect(fixture(17).plan()).not.toBeNull()
  expect(fixture(128).plan()).not.toBeNull()
  expect(fixture(129).plan()).toBeNull()
  const a = fixture()
  a.ids[0] = a.leaves.at(-1)!.id
  a.ids[1] = a.leaves[0].id
  expect(a.plan()).toBeNull()
  const b = fixture()
  b.group.effects = [effect('blur')]
  expect(b.plan()).toBeNull()
  const c = fixture()
  c.leaves[8].mask = true
  expect(c.plan()).toBeNull()
  const d = fixture()
  d.group.transform[1] = 0.25
  expect(d.plan()).toBeNull()
  const e = fixture()
  e.frame.clip = true
  e.frame.radii = [4, 4, 4, 4]
  expect(e.plan()).toBeNull()
})

test.each([undefined, '0', 'true', '1'])('only an opted-in complete GPU cohort can accept translation (%s)', async flag => {
  vi.stubEnv('VITE_DESIGN_RIGID_SIBLING_SELECTION', flag)
  const { doc, page, ids, patches } = fixture()
  let serial = 0
  const render = vi.fn(async () => ({ gpuTile: ++serial, bytes: new Uint8Array() }))
  const client = { render, cancelPreview:vi.fn(), releasePresented:vi.fn(), stopResidentInteraction:vi.fn() }
  const owner = new InteractionRenderer(vi.fn(), client as unknown as KernelClient, true)
  const view = { x: 0, y: 0, zoom: 1 }
  try {
    owner.prepare({ document: doc, selection: ids, active: true, gestureKind: 'move', epoch: 1,
      control: { current: null }, onReady: vi.fn() }, page.id, view, 1, 'analytic', 'webgpu', doc, { width: 900, height: 600 })
    expect(owner.control.apply(doc, patches)).toBeNull()
    if (flag !== '1') { expect(render).not.toHaveBeenCalled(); return }
    await vi.waitFor(() => expect(owner.ready).toBe(true))
    expect(render).toHaveBeenCalledTimes(3)
    for (let i = 0; i < 24; i++) expect(owner.control.apply(doc, patches)).toMatchObject({ x: 7, y: 4 })
    expect(owner.items(view)).toHaveLength(3)
    expect(render).toHaveBeenCalledTimes(3)
    patches[ids[1]].transform[0] = 2
    expect(owner.control.apply(doc, patches)).toBeNull()
    owner.control.end(doc)
    expect(owner.items(view)).toBeNull()
  } finally { owner.dispose() }
})

test('fractional world shifts must reproduce every local patch exactly', () => {
  const { doc, ids, plan, patches } = fixture()
  const group = plan()!, delta: Matrix = [1, 0, 0, 1, .1, .2]
  for (const id of ids) {
    const before = doc.nodes[id].transform
    patches[id].transform = [1, 0, 0, 1, (before[4] + 72 + .1) - 72, (before[5] + 36 + .2) - 36]
  }
  expect(interactionPatchedOffsets(group, doc, patches, undefined, delta)?.get(ids[0])).toEqual({x:.1, y:.2})
  patches[ids[10]].transform[4] += 1e-8
  expect(interactionPatchedOffsets(group, doc, patches, undefined, delta)).toBeNull()
})

test('folding one neutral group preserves original kernel pixels at native and fractional camera phases', () => {
  const { doc, page, plan } = fixture()
  // Look at both original and folded geometry, including the frame clip.
  const moving = plan()!.layers.find(layer => layer.moving)!
  const original = new VectorEngine(), projection = new VectorEngine()
  try {
    original.load_document(JSON.stringify(doc))
    projection.load_document(JSON.stringify(moving.document))
    for (const zoom of [0.75, 1, 1.375]) {
      const options = JSON.stringify({ pageId: page.id, width: 240, height: 152,
        view: { x: -15.25, y: -28.5, zoom }, transparent: false, rasterProfile: 'analytic' })
      const expectBytes = original.render_rgba(options)
      expect(new Set(expectBytes).size).toBeGreaterThan(2)
      expect(projection.render_rgba(options)).toEqual(expectBytes)
    }
  } finally {
    original.free()
    projection.free()
  }
})
