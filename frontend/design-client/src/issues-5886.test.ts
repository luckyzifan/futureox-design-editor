import { expect, test } from 'vitest'
import { defaultColorSettings } from './color'
import { assembleFigPrototype } from './fig-prototype'
import { blank, node } from './model'
import { readPrototypeDevicePreset } from './prototype-presentation'
import { createSketchSwatch } from './sketch-swatch'
import { formatSketchBackdropCss, setSketchOverlay, sketchBackdrop, sketchBackdropSwatchWire, sketchOverlay, writeSketchBackdrop } from './sketch-overlay'
import { sketchNavigationIndex, sketchPrimaryInteraction } from './sketch-prototype-actions'

test('#5886 canvas device preset recurses through sections and groups into child frames', () => {
  const doc = blank('Device section')
  const section = node('section', 0, 0, 500, 900)
  const group = node('group', 20, 20, 393, 852)
  const frame = node('frame', 0, 0, 393, 852)
  const other = node('frame', 450, 0, 393, 852)
  frame.name = 'Nested device'
  group.children = [frame.id]
  section.children = [group.id, other.id]
  doc.nodes = { [section.id]: section, [group.id]: group, [frame.id]: frame, [other.id]: other }
  doc.pages[0].children = [section.id]
  const records = new Map<string, unknown>([
    ['0:1', {
      type: 'CANVAS',
      prototypeDevice: { type: 'PRESET', size: { x: 393, y: 852 }, presetIdentifier: 'APPLE_IPHONE_16_PRO', rotation: 'NONE' },
    }],
  ])
  assembleFigPrototype(doc, records, new Map([['0:1', doc.pages[0].id]]))
  expect(readPrototypeDevicePreset(doc, frame)).toBe('iphone-16-pro')
  expect(readPrototypeDevicePreset(doc, other)).toBe('iphone-16-pro')
  expect(readPrototypeDevicePreset(doc, section)).toBe('none')
  expect(readPrototypeDevicePreset(doc, group)).toBe('none')
})

test.each(['SWAP_WITH', 'SWAP_SCREEN', 'REPLACE'] as const)('#5886 %s navigation maps to swap-with', navigation => {
  const doc = blank(`Swap ${navigation}`)
  const start = node('frame', 0, 0, 120, 80)
  const target = node('frame', 200, 0, 120, 80)
  doc.nodes = { [start.id]: start, [target.id]: target }
  doc.pages[0].children = [start.id, target.id]
  const action = {
    connectionType: 'INTERNAL_NODE',
    navigationType: navigation,
    transitionNodeID: { sessionID: 1, localID: 3 },
    transitionType: 'DISSOLVE',
    transitionDuration: 0.25,
  }
  const records = new Map<string, unknown>([['1:2', {
    prototypeInteractions: [{ event: { interactionType: 'ON_CLICK' }, actions: [action] }],
  }]])
  const imported = assembleFigPrototype(doc, records, new Map([['1:2', start.id], ['1:3', target.id]]))
  expect(imported.status).toBe('playable')
  expect(doc.prototype?.interactions[start.id]).toEqual([{
    trigger: 'click',
    actions: [{ kind: 'swap-with', target: target.id, transitionStyle: 'dissolve', durationMs: 250 }],
  }])
  expect(imported.schemaFloor).toBeGreaterThanOrEqual(38)
})

test('#5886 Sketch overlay backdrop preserves Display P3 channels and CSS opacity instead of quantizing to sRGB hex', () => {
  const doc = blank('P3 backdrop')
  doc.schemaVersion = 39
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  const frame = node('frame', 0, 0, 160, 100)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  setSketchOverlay(doc, frame.id, 0)
  writeSketchBackdrop(doc, frame, { color: 'color(display-p3 1 0.123456789 0.5)', opacity: 0.6, enabled: true })
  const raw = sketchOverlay(doc, frame)?.backdrop?.fill?.color
  expect(raw).toMatchObject({ red: 1, green: 0.123456789, blue: 0.5, alpha: 0.6 })
  const tint = sketchBackdrop(sketchOverlay(doc, frame)?.backdrop, doc)
  expect(tint.color).toBe('color(display-p3 1 0.123456789 0.5)')
  expect(formatSketchBackdropCss(tint.color, tint.opacity)).toBe('color(display-p3 1 0.123456789 0.5 / 0.6)')
  writeSketchBackdrop(doc, frame, { opacity: 0.25 })
  const kept = sketchOverlay(doc, frame)?.backdrop?.fill?.color
  expect(kept).toMatchObject({ red: 1, green: 0.123456789, blue: 0.5, alpha: 0.25 })
  const swatchId = createSketchSwatch(doc, 'P3 Brand', 'color(display-p3 0.25 0.5 1)')
  writeSketchBackdrop(doc, frame, { swatchID: sketchBackdropSwatchWire(doc, swatchId), enabled: true })
  expect(sketchBackdrop(sketchOverlay(doc, frame)?.backdrop, doc).color).toBe('color(display-p3 0.25 0.5 1)')
  expect(sketchOverlay(doc, frame)?.backdrop?.fill?.color).toMatchObject({ red: 0.25, green: 0.5, blue: 1 })
})

test('#5886 Sketch navigation recognizes imported swap-with, swap-overlay and close-overlay actions', () => {
  expect(sketchNavigationIndex({ trigger: 'click', actions: [{ kind: 'swap-with', target: 'b' }] })).toBe(0)
  expect(sketchNavigationIndex({ trigger: 'click', actions: [{ kind: 'swap-overlay', target: 'b' }] })).toBe(0)
  expect(sketchNavigationIndex({ trigger: 'click', actions: [{ kind: 'close-overlay' }] })).toBe(0)
  const events = [
    { trigger: 'click' as const, actions: [{ kind: 'scroll-to' as const, target: 'b' }] },
    { trigger: 'click' as const, actions: [{ kind: 'swap-overlay' as const, target: 'b' }] },
  ]
  expect(sketchPrimaryInteraction(events, 'a')?.actions[0]).toEqual({ kind: 'swap-overlay', target: 'b' })
  expect(sketchPrimaryInteraction([{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }], 'a')?.actions[0])
    .toEqual({ kind: 'close-overlay' })
})
