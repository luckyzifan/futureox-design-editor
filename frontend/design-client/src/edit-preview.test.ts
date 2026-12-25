import { expect, test } from 'vitest'
import { blank, defaultLayout, node, paint, effect, defaultImageAdjust, defaultPatternTile } from './model'
import { supportsEditPreview, retainedSvgMove, canDeferRetainedMoveReparent } from './edit-preview'
import { defaultColorSettings } from './color'
import { allParents } from './geometry'

test('SVG preview rejects image semantics it cannot render, including stroke paints', () => {
  const d = blank(), n = node('rectangle', 0, 0, 100, 100)
  d.nodes[n.id] = n; d.pages[0].children = [n.id]
  const image = { ...paint('#000000', 'image'), adjust: defaultImageAdjust() }
  n.fills = [image]
  expect(supportsEditPreview(d)).toBe(true)
  image.adjust.exposure = .4
  expect(supportsEditPreview(d)).toBe(false)
  image.adjust.exposure = 0
  n.fills = [{ ...image, tile: defaultPatternTile() }]
  expect(supportsEditPreview(d)).toBe(false)
  n.fills = [{ ...image, blend: 'linear-dodge' }]
  expect(supportsEditPreview(d)).toBe(false)
})

test('other pages and hidden ancestors do not disable the visible page preview', () => {
  const d = blank(), a = node('rectangle', 0, 0, 100, 100), b = node('rectangle', 0, 0, 100, 100)
  b.effects = [effect('glass')]
  d.nodes = { [a.id]: a, [b.id]: b }; d.pages[0].children = [a.id]
  d.pages.push({ ...d.pages[0], id: 'second', children: [b.id] })
  expect(supportsEditPreview(d, d.pages[0].id)).toBe(true)
  expect(supportsEditPreview(d, 'second')).toBe(false)
  a.children = [b.id]; a.visible = false
  expect(supportsEditPreview(d, d.pages[0].id)).toBe(true)
})
test('retained SVG translation rejects moving captures but permits stationary backdrops', () => {
  const d=blank(), moving=node('group',0,0,100,100), child=node('rectangle',0,0,100,100), backdrop=node('rectangle',150,0,100,100)
  moving.children=[child.id];backdrop.effects=[effect('background-blur')]
  d.nodes={[moving.id]:moving,[child.id]:child,[backdrop.id]:backdrop};d.pages[0].children=[moving.id,backdrop.id]
  expect(retainedSvgMove(d,d.pages[0].id,[moving.id])?.id).toBe(moving.id)
  child.effects=[effect('background-blur')]
  expect(retainedSvgMove(d,d.pages[0].id,[moving.id])).toBeNull()
  child.effects=[]; moving.mask=true
  expect(retainedSvgMove(d,d.pages[0].id,[moving.id])).toBeNull()
})

test('large visible pages keep live SVG edit preview because Scene culls to the viewport', () => {
  const d = blank('Large page')
  const nodes = Array.from({ length: 5001 }, (_, index) => node('rectangle', index * 2, 0, 1, 1))
  for (const n of nodes) d.nodes[n.id] = n
  d.pages[0].children = nodes.map(n => n.id)
  expect(supportsEditPreview(d, d.pages[0].id)).toBe(true)
  // Paint semantics unsupported by the SVG preview still fail closed.
  nodes[0].effects = [effect('glass')]
  expect(supportsEditPreview(d, d.pages[0].id)).toBe(false)
  // Hidden unsupported layers on the displayed page do not disable preview.
  nodes[0].visible = false
  expect(supportsEditPreview(d, d.pages[0].id)).toBe(true)
})

test('SVG support is reused only for its exact immutable document and page', () => {
  const d = blank(), moving = node('rectangle', 0, 0, 50, 50), other = node('rectangle', 100, 0, 50, 50)
  d.nodes = { [moving.id]: moving, [other.id]: other }; d.pages[0].children = [moving.id, other.id]
  const support = { document: d, pageId: d.pages[0].id, supported: supportsEditPreview(d, d.pages[0].id) }
  // The stationary subtree's paint is inspected by supportsEditPreview, but
  // not by the selected subtree/ancestor translation proof.
  let reads = 0
  const fills = other.fills
  Object.defineProperty(other, 'fills', { get() { reads++; return fills } })
  expect(retainedSvgMove(d, d.pages[0].id, [moving.id], support)?.id).toBe(moving.id)
  expect(reads).toBe(0)
  // SDR sRGB color-managed documents stay eligible for retained direct-DOM SVG drag (#7121, #7142, #7154, #7155).
  const srgbManaged = { ...d, colorManagement: defaultColorSettings() }
  expect(retainedSvgMove(srgbManaged, d.pages[0].id, [moving.id], support)?.id).toBe(moving.id)
  // Wide-gamut / HDR spaces still fail closed and never reuse a stale support receipt.
  const wideGamut = { ...d, colorManagement: { ...defaultColorSettings(), documentSpace: 'display-p3' as const } }
  expect(retainedSvgMove(wideGamut, d.pages[0].id, [moving.id], support)).toBeNull()
  expect(retainedSvgMove(d, d.pages[0].id, [moving.id], { ...support, pageId: 'other' })?.id).toBe(moving.id)
  expect(reads).toBeGreaterThan(0)
})

test('retainedSvgMove marks direct-DOM rotation eligibility and rejects inverse-matrix filters/fades', () => {
  const d = blank(), rect = node('rectangle', 10, 20, 120, 60)
  d.nodes = { [rect.id]: rect }
  d.pages[0].children = [rect.id]
  expect(retainedSvgMove(d, d.pages[0].id, [rect.id])?.rotatable).toBe(true)

  // Centered shadow (x=0, y=0) is rotation-invariant; directional shadow fails closed.
  rect.effects = [{ ...effect('shadow'), x: 0, y: 0, radius: 6, visible: true }]
  expect(retainedSvgMove(d, d.pages[0].id, [rect.id])?.rotatable).toBe(true)
  rect.effects = [{ ...effect('shadow'), x: 0, y: 6, radius: 6, visible: true }]
  expect(retainedSvgMove(d, d.pages[0].id, [rect.id])?.rotatable).toBe(false)

  // Sketch fade masks compute fadeBox via inverse(matrix) and stay off direct-DOM rotate.
  rect.effects = []
  rect.sketchFade = { enabled: true, radial: false, from: [0, 0], to: [0, 1], ellipse: 1, stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }] }
  expect(retainedSvgMove(d, d.pages[0].id, [rect.id])?.rotatable).toBe(false)
})

test('canDeferRetainedMoveReparent admits unclipped transparent sections and fails closed on clip/layout/force (#7154)', () => {
  const d = blank()
  const section = node('section', 200, -80, 392, 611)
  section.fills = []
  section.strokes = []
  const rect = node('rectangle', 173, 21, 238, 118)
  const clippedFrame = node('frame', 600, 0, 200, 200)
  clippedFrame.clip = true
  const stackFrame = node('frame', 900, 0, 200, 200)
  stackFrame.layout = { ...defaultLayout(), mode: 'vertical' }
  d.nodes = { [section.id]: section, [rect.id]: rect, [clippedFrame.id]: clippedFrame, [stackFrame.id]: stackFrame }
  d.pages[0].children = [section.id, rect.id, clippedFrame.id, stackFrame.id]
  const parents = allParents(d)

  expect(canDeferRetainedMoveReparent(d, d.pages[0].id, rect.id, { target: section.id, moving: [rect.id] }, parents, false)).toBe(true)
  expect(canDeferRetainedMoveReparent(d, d.pages[0].id, rect.id, { target: section.id, moving: [rect.id] }, parents, true)).toBe(false)
  expect(canDeferRetainedMoveReparent(d, d.pages[0].id, rect.id, { target: clippedFrame.id, moving: [rect.id] }, parents, false)).toBe(false)
  expect(canDeferRetainedMoveReparent(d, d.pages[0].id, rect.id, { target: stackFrame.id, moving: [rect.id] }, parents, false)).toBe(false)
})
