// @vitest-environment jsdom
// Regression suite for #5834: Sketch mask operations and marquee/lasso mask
// chains. (1) A second ⌃⌘M on the mask group created by the first one must
// unmask instead of promoting the whole group into an outer mask; (2) Flatten
// keeps the flattened layer's own mask/maskType/maskChain; (3) marquee/lasso
// resolve the same effective render mask chain as click picking: nearest
// active sibling mask, hidden shape masks, empty alpha leaf masks and
// page-level masks. Scope: jsdom / Vitest with the real Editor command path;
// no real Electron window acceptance is claimed here.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { canvasMarqueeSelection } from './canvas-selection-workflows'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { allParents, scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument, type DesignNode } from './model'

const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
})

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function place(doc: DesignDocument, nodes: DesignNode[]) {
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  return doc
}

function transparentPaint() {
  return { ...paint('#ff0000'), opacity: 0 }
}

test('#5834.1 a second ⌃⌘M on the Sketch mask group unmasks instead of masking the whole group', async () => {
  const doc = blank('MaskGroup5834')
  doc.schemaVersion = 4
  const base = node('rectangle', 0, 0, 60, 40)
  base.name = 'Base'
  const top = node('rectangle', 20, 10, 60, 40)
  top.name = 'Top'
  const banner = node('rectangle', 300, 300, 80, 60)
  banner.name = 'Banner'
  doc.pages[0].children = [base.id, top.id, banner.id]
  place(doc, [base, top, banner])
  const editor = makeEditor(doc)

  // First ⌃⌘M wraps the two shapes in a mask group and selects the group.
  editor.select([base.id, top.id])
  await dispatchEditorCommand(editor, 'mask-selection')
  const afterMask = editor.state.doc
  const groupId = allParents(afterMask).get(base.id)!
  expect(groupId).toBe(allParents(afterMask).get(top.id))
  expect(afterMask.nodes[groupId].name).toMatch(/蒙版组|Mask group/)
  expect(afterMask.nodes[groupId].mask).toBe(false)
  expect(afterMask.nodes[base.id]).toMatchObject({ mask: true, maskType: 'shape' })

  // The second ⌃⌘M must undo the mask: dissolve the group, release the mask
  // child — never `group.mask = true` clipping the unrelated Banner above.
  editor.select([groupId])
  await dispatchEditorCommand(editor, 'mask-selection')
  const after = editor.state.doc
  expect(after.nodes[groupId]).toBeUndefined()
  expect(after.nodes[base.id].mask).toBe(false)
  expect(after.nodes[base.id].maskType).toBeUndefined()
  expect(after.nodes[banner.id].mask).toBe(false)
  expect(after.pages[0].children).toEqual([base.id, top.id, banner.id])
})

test('#5834.2 a plain group still toggles into a mask layer with ⌃⌘M', async () => {
  const doc = blank('PlainGroup5834')
  doc.schemaVersion = 4
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 40, 0, 40, 40)
  doc.pages[0].children = [a.id, b.id]
  place(doc, [a, b])
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])
  editor.group(false)
  const groupId = editor.state.selection[0]
  expect(editor.state.doc.nodes[groupId].name).toBe('编组')

  await dispatchEditorCommand(editor, 'mask-selection')

  expect(editor.state.doc.nodes[groupId].mask).toBe(true)
  expect(editor.state.doc.nodes[groupId].maskType).toBe('shape')
})

test('#5834.3 Flatten keeps the flattened mask shape as a mask', async () => {
  const doc = blank('FlattenMask5834')
  doc.schemaVersion = 4
  const maskShape = node('rectangle', 0, 0, 40, 30)
  maskShape.name = 'MaskShape'
  maskShape.mask = true
  maskShape.maskType = 'shape'
  const other = node('rectangle', 200, 200, 40, 30)
  other.name = 'Other'
  doc.pages[0].children = [maskShape.id, other.id]
  place(doc, [maskShape, other])
  const editor = makeEditor(doc)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  editor.select([maskShape.id])

  await editor.flattenSelection()

  const vector = editor.state.doc.nodes[editor.state.selection[0]]
  expect(vector.kind).toBe('vector')
  expect(vector.name).toBe('MaskShape')
  expect(vector.mask).toBe(true)
  expect(vector.maskType).toBe('shape')
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(4)
})

test('#5834.4 Flatten ignores a lower layer mask when the top flattened layer is not a mask', async () => {
  const doc = blank('FlattenLowerMask5834')
  doc.schemaVersion = 4
  const lowerMask = node('rectangle', 0, 0, 40, 30)
  lowerMask.mask = true
  const topPlain = node('rectangle', 10, 5, 40, 30)
  topPlain.name = 'TopPlain'
  doc.pages[0].children = [lowerMask.id, topPlain.id]
  place(doc, [lowerMask, topPlain])
  const editor = makeEditor(doc)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  editor.select([lowerMask.id, topPlain.id])

  await editor.flattenSelection()

  const vector = editor.state.doc.nodes[editor.state.selection[0]]
  expect(vector.kind).toBe('vector')
  // The lower layer's mask scope does not survive onto the merged vector.
  expect(vector.mask).toBeFalsy()
})

test('#5834.5 marquee honours the nearest of two sibling masks, hidden shape masks, empty alpha masks and page-level masks', () => {
  const doc = blank('MarqueeMasks5834')
  doc.schemaVersion = 4
  const group = node('group', 0, 0, 400, 200)
  group.name = 'TwoMasks'
  const mask1 = node('rectangle', 0, 0, 100, 200)
  mask1.mask = true
  mask1.maskType = 'outline'
  const layerA = node('rectangle', 0, 0, 200, 200)
  layerA.name = 'LayerA'
  const mask2 = node('rectangle', 200, 0, 100, 200)
  mask2.mask = true
  mask2.maskType = 'shape'
  mask2.visible = false
  const layerB = node('rectangle', 0, 0, 400, 200)
  layerB.name = 'LayerB'
  group.children = [mask1.id, layerA.id, mask2.id, layerB.id]
  const pageMask = node('rectangle', 0, 0, 100, 100)
  pageMask.mask = true
  pageMask.maskType = 'outline'
  const pageContent = node('rectangle', 0, 0, 300, 100)
  pageContent.name = 'PageContent'
  const emptyMask = node('rectangle', 0, 500, 100, 100)
  emptyMask.mask = true
  emptyMask.fills = [transparentPaint()]
  const emptyContent = node('rectangle', 0, 500, 100, 100)
  emptyContent.name = 'EmptyContent'
  doc.pages[0].children = [group.id, pageMask.id, pageContent.id, emptyMask.id, emptyContent.id]
  place(doc, [group, mask1, layerA, mask2, layerB, pageMask, pageContent, emptyMask, emptyContent])

  const entries = scene(doc, doc.pages[0].id)
  const marquee = (area: { x: number; y: number; width: number; height: number }) =>
    canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, area, {
      deep: true, contained: false, additive: false, toggle: false, sketch: false,
    })

  // Two sibling masks: LayerB is owned by the nearest mask below it (Mask2,
  // x 200..300), not by Mask1. Marquee inside Mask2's visible region selects it.
  expect(marquee({ x: 240, y: 20, width: 20, height: 20 })).toContain(layerB.id)
  // LayerA is owned by Mask1 (x 0..100) only.
  expect(marquee({ x: 40, y: 20, width: 20, height: 20 })).toContain(layerA.id)
  expect(marquee({ x: 140, y: 20, width: 20, height: 20 })).not.toContain(layerA.id)

  // The hidden shape Mask2 still clips: LayerB's overflow (x 0..200) stays
  // unselectable even though its bounds cover the area.
  expect(marquee({ x: 40, y: 120, width: 20, height: 20 })).not.toContain(layerB.id)

  // Page-level mask clips its upper page siblings outside its region.
  expect(marquee({ x: 240, y: 5, width: 20, height: 20 })).not.toContain(pageContent.id)
  expect(marquee({ x: 40, y: 5, width: 20, height: 20 })).toContain(pageContent.id)

  // An empty alpha leaf mask (all fills transparent, node opacity 1) renders
  // empty: its content is not selectable anywhere.
  expect(marquee({ x: 40, y: 540, width: 20, height: 20 })).not.toContain(emptyContent.id)
})
