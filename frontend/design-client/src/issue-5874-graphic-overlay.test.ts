import { expect, test } from 'vitest'
import { apply, bounds, boxPoints, scene } from './geometry'
import { blank, node } from './model'
import { selectionLocalBounds } from './canvas-view'
import { canvasOverlayCommands } from './canvas-overlay-commands'

test('#5874 Sketch Graphic selection exposes hollow handles without changing Frames or Figma', () => {
  const doc = blank('Graphic overlay')
  const frame = node('frame', 0, 0, 120, 80)
  const graphic = node('frame', 200, 0, 120, 80)
  graphic.graphic = true
  doc.nodes = { [frame.id]: frame, [graphic.id]: graphic }
  doc.pages[0].children = [frame.id, graphic.id]
  const entries = scene(doc, doc.pages[0].id)
  const overlay = (id: string, uiMode: 'sketch' | 'figma') => {
    const selected = entries.filter(entry => entry.id === id)
    const local = selectionLocalBounds(doc, id)
    const corners = boxPoints(local).map(point => apply(selected[0].matrix, point))
    return canvasOverlayCommands({
      document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
      selected, owners: [id], uiMode,
      frameTitles: entries.filter(entry => ['frame', 'section'].includes(doc.nodes[entry.id].kind)),
      localSelection: local, selectionCorners: corners, selectionBox: bounds(corners), measurementTarget: null,
    })
  }
  const sketchGraphic = overlay(graphic.id, 'sketch')
  const sketchFrame = overlay(frame.id, 'sketch')
  const figmaGraphic = overlay(graphic.id, 'figma')
  expect(sketchGraphic.commands.selection?.graphic).toBe(true)
  expect(sketchFrame.commands.selection?.graphic).toBeUndefined()
  expect(figmaGraphic.commands.selection?.graphic).toBeUndefined()
  expect(sketchGraphic.selectionIdentity).not.toBe(sketchFrame.selectionIdentity)
  expect(sketchGraphic.uiIdentity).not.toBe(sketchFrame.uiIdentity)
})
