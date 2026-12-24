import { expect, test } from 'vitest'
import { blank, node } from './model'
import { endPrototypeMaintainedTrigger, initialPrototype, prototypeEvent } from './prototype'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { layoutSketchOverlay, overlayAlignment, setSketchOverlay, sketchBackdrop, sketchBackdropSwatchWire, sketchOverlay, writeSketchBackdrop } from './sketch-overlay'
import { createSketchSwatch } from './sketch-swatch'
import type { DesignDocument } from './model'

function fixture() {
  const doc = blank(), home = node('frame', 0, 0, 400, 400), overlay = node('frame', 440, 0, 140, 70)
  for (const n of [home, overlay]) { doc.nodes[n.id] = n; doc.pages[0].children.push(n.id) }
  setSketchOverlay(doc, overlay.id, 0)
  const action = { kind: 'navigate', target: overlay.id } as const
  return { doc, home, overlay, action }
}

test.each([['hover', 'while-hovering'], ['mouse-down', 'while-pressing']] as const)(
  'a Sketch %s overlay lasts for the gesture', (start, end) => {
    const { doc, home, overlay, action } = fixture()
    doc.prototype = { interactions: { [home.id]: [{ trigger: start, actions: [action] }] } }
    const shown = prototypeEvent(doc, initialPrototype(doc, home.id, undefined, true), home.id, start)
    expect(shown.overlays).toEqual([overlay.id])
    expect(endPrototypeMaintainedTrigger(doc, shown, home.id, end).overlays).toEqual([])
    expect(shown.overlays).toEqual([overlay.id])
    const other = prototypeEvent(doc, initialPrototype(doc, home.id), home.id, start)
    expect(endPrototypeMaintainedTrigger(doc, other, home.id, end)).toBe(other)
  })

test('tap toggles the current Sketch overlay even with Close Existing Overlays enabled', () => {
  const { doc, home, action } = fixture()
  doc.prototype = { interactions: { [home.id]: [{ trigger: 'click', actions: [action] }] } }
  setSketchNodeBinding(doc, home, 'sketchFlowOverlay', JSON.stringify({ toggle: true, closeExisting: true }))
  const shown = prototypeEvent(doc, initialPrototype(doc, home.id, undefined, true), home.id, 'click')
  expect(prototypeEvent(doc, shown, home.id, 'click').overlays).toEqual([])
})

test('view alignment ignores the saved layer origin and rejects non-finite offsets', () => {
  const align = overlayAlignment({ overlayType: 0, overlayAnchor: '{0, 0}', sourceAnchor: '{1, 0.5}', offset: '{-8, 1e300}' })
  expect(layoutSketchOverlay(align, { width: 320, height: 460 }, { width: 80, height: 90 })).toEqual({ x: 0, y: 0 })
})


test('overlay backdrop color variable resolves and survives Sketch round-trip', async () => {
  const doc = blank('overlay swatch')
  doc.schemaVersion = 39
  const frame = node('frame', 0, 0, 160, 100)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  setSketchOverlay(doc, frame.id, 0)
  const swatchId = createSketchSwatch(doc, 'Brand', '#ff0000')
  writeSketchBackdrop(doc, frame, { swatchID: sketchBackdropSwatchWire(doc, swatchId), enabled: true })
  expect(sketchBackdrop(sketchOverlay(doc, frame)?.backdrop, doc).color).toBe('#ff0000')
  const { export_sketch_json, import_sketch_json } = await import('./generated/design-kernel/design_kernel')
  const { parseDocumentJson } = await import('./document-compact-json')
  const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document as DesignDocument
  const reopenedFrame = Object.values(reopened.nodes).find(item => item.kind === 'frame')
  const overlay = sketchOverlay(reopened, reopenedFrame)
  expect(overlay?.backdrop?.fill?.color?.swatchID).toBeTruthy()
  expect(sketchBackdrop(overlay?.backdrop, reopened).color).toBe('#ff0000')
})
