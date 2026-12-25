import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { planNodePaste, serializeNodePacket } from './clipboard-core'
import { planPasteOverSelection } from './paste-over-selection'
import { insertInstance, stampKeys } from './components'
import { copyReferencedRasterAssets } from './raster-assets'

const RASTER_MASTER = 'fd-raster:00000000-0000-4000-8000-000000000101'
const RASTER_STYLE = 'fd-raster:00000000-0000-4000-8000-000000000102'
const RASTER_OVERRIDE_STYLE = 'fd-raster:00000000-0000-4000-8000-000000000103'
const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0sQAAAAASUVORK5CYII='

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function componentWithRasterSource() {
  const doc = blank('Source')
  doc.schemaVersion = 42
  doc.designSystem = {
    ...emptySystem(),
    rasterAssets: {
      [RASTER_MASTER]: ONE_PIXEL_PNG,
      [RASTER_STYLE]: ONE_PIXEL_PNG,
      [RASTER_OVERRIDE_STYLE]: ONE_PIXEL_PNG,
    },
    styles: {
      masterPaint: {
        name: 'Master Image',
        kind: 'paint',
        value: [{ ...paint('#ffffff', 'image'), image: RASTER_STYLE }],
      },
      overridePaint: {
        name: 'Override Image',
        kind: 'paint',
        value: [{ ...paint('#ffffff', 'image'), image: RASTER_OVERRIDE_STYLE }],
      },
    },
  }
  const comp = node('frame', 0, 0, 100, 50)
  comp.name = 'Card'
  comp.component = { variants: {}, properties: {} }
  const pic = node('rectangle', 0, 0, 40, 40)
  pic.name = 'Master Pic'
  pic.fills = [{ ...paint('#ffffff', 'image'), image: RASTER_MASTER }]
  const styled = node('rectangle', 48, 0, 40, 40)
  styled.name = 'Master Styled'
  styled.fills = [{ ...paint('#ffffff', 'image'), image: RASTER_STYLE }]
  styled.styleRefs = { fills: 'masterPaint' }
  comp.children = [pic.id, styled.id]
  doc.nodes[comp.id] = comp
  doc.nodes[pic.id] = pic
  doc.nodes[styled.id] = styled
  doc.pages[0].children = [comp.id]
  stampKeys(doc, comp.id)
  return { doc, compId: comp.id, picId: pic.id, styledId: styled.id }
}

function targetWithRect() {
  const doc = blank('Target')
  doc.schemaVersion = 42
  const rect = node('rectangle', 10, 20, 80, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rectId: rect.id }
}

test('#5842 paste-over-selection single component branch preserves fd-raster assets', () => {
  const { doc: source, compId } = componentWithRasterSource()
  const packet = serializeNodePacket(source, [compId])
  const { doc: target, rectId } = targetWithRect()

  const plan = planPasteOverSelection(target, target.pages[0].id, [rectId], packet, 'figma-like')
  expect(plan.document.designSystem?.rasterAssets?.[RASTER_MASTER]).toBe(ONE_PIXEL_PNG)
  expect(plan.document.designSystem?.rasterAssets?.[RASTER_STYLE]).toBe(ONE_PIXEL_PNG)
  expect(() => validateDocument(plan.document)).not.toThrow()
})

test('#5842 cross-document paste of an instance whose override hides master fills still copies master fd-raster assets', () => {
  const { doc: source, compId, picId, styledId } = componentWithRasterSource()
  const instId = insertInstance(source, compId, source.pages[0].id, { x: 200, y: 0 })
  // Override both children on the instance so the instance subtree itself no
  // longer references RASTER_MASTER or RASTER_STYLE directly, while referencing
  // RASTER_OVERRIDE_STYLE only through override styleRefs.
  const inst = source.nodes[instId]
  inst.instance = {
    componentId: compId,
    propertyValues: {},
    overrides: {
      [picId]: { fills: [paint('#22c55e')] },
      [styledId]: { fills: [paint('#3b82f6')], styleRefs: { fills: 'overridePaint' } },
    },
  }
  // Mirror resolved instance children whose fills are overridden away from the master image.
  for (const childId of inst.children) {
    const child = source.nodes[childId]
    child.fills = [paint('#22c55e')]
    delete child.styleRefs
  }

  // 1. copyReferencedRasterAssets scans instance.overrides[*].styleRefs.
  const directTarget = blank('Direct')
  copyReferencedRasterAssets(directTarget, source, [inst], [], [])
  expect(directTarget.designSystem?.rasterAssets?.[RASTER_OVERRIDE_STYLE]).toBe(ONE_PIXEL_PNG)

  // 2. Editor exportClipboard + cross-document paste preserves both master and override rasters.
  const srcEditor = new Editor(source)
  const dstEditor = new Editor(blank('Destination'))
  editors.push(srcEditor, dstEditor)
  srcEditor.select([instId])
  srcEditor.copy()
  const packet = srcEditor.exportClipboard()
  expect(packet).toBeTruthy()
  const parsed = JSON.parse(packet!) as { document: DesignDocument }
  expect(parsed.document.designSystem?.rasterAssets?.[RASTER_MASTER]).toBe(ONE_PIXEL_PNG)
  expect(parsed.document.designSystem?.rasterAssets?.[RASTER_STYLE]).toBe(ONE_PIXEL_PNG)
  expect(parsed.document.designSystem?.rasterAssets?.[RASTER_OVERRIDE_STYLE]).toBe(ONE_PIXEL_PNG)

  // 3. planNodePaste preserves master + override rasters on portable import.
  const pastedPlan = planNodePaste(dstEditor.state.doc, packet!, {
    pageId: dstEditor.state.page,
    mode: 'inPlace',
  })
  expect(pastedPlan.candidate.designSystem?.rasterAssets?.[RASTER_MASTER]).toBe(ONE_PIXEL_PNG)
  expect(pastedPlan.candidate.designSystem?.rasterAssets?.[RASTER_STYLE]).toBe(ONE_PIXEL_PNG)
  expect(pastedPlan.candidate.designSystem?.rasterAssets?.[RASTER_OVERRIDE_STYLE]).toBe(ONE_PIXEL_PNG)
  expect(() => validateDocument(pastedPlan.candidate)).not.toThrow()

  // 4. paste-over-selection multi/instance branch preserves master + override rasters.
  const { doc: overTarget, rectId } = targetWithRect()
  const overPlan = planPasteOverSelection(overTarget, overTarget.pages[0].id, [rectId], packet!, 'figma-like')
  expect(overPlan.document.designSystem?.rasterAssets?.[RASTER_MASTER]).toBe(ONE_PIXEL_PNG)
  expect(overPlan.document.designSystem?.rasterAssets?.[RASTER_STYLE]).toBe(ONE_PIXEL_PNG)
  expect(overPlan.document.designSystem?.rasterAssets?.[RASTER_OVERRIDE_STYLE]).toBe(ONE_PIXEL_PNG)
  expect(() => validateDocument(overPlan.document)).not.toThrow()
})
