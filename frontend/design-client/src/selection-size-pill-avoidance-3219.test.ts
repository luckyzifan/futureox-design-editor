import { expect, test } from 'vitest'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { apply, bounds, boxPoints, scene } from './geometry'
import { blank, node } from './model'
import {
  avoidSelectionSizePillText,
  selectionSizeLabel,
  selectionSizePillLayout,
  selectionSizePillTextBounds, pillTextQuery,
} from './selection-size-label'

const box = { x: 0, y: 0, width: 180, height: 130 }
const corners = boxPoints(box)
const text = '180 × 130'
const bottom = selectionSizePillLayout(corners, box)

// Bottom chip at zoom 1: x 55.3..124.7, y 138..156.
const bottomText = { x: 55, y: 138, width: 80, height: 16 }
const topText = { x: -20, y: -30, width: 100, height: 16 }
const rightText = { x: 190, y: 56, width: 90, height: 30 }
const leftText = { x: -90, y: 56, width: 80, height: 30 }

test('#3219 a text collision below moves the size pill above the selection without rotating it', () => {
  expect(bottom.anchor.y).toBe(130)
  const layout = avoidSelectionSizePillText(bottom, box, { textBounds: [bottomText], zoom: 1, text })
  expect(layout.placement).toBe('top')
  expect(layout.anchor).toEqual({ x: 90, y: 0 })
  expect(layout.basis).toEqual([1, 0, 0, 1])
  expect(layout.angle).toBe(0)
  expect(layout.offsetY).toBe(-21)
})

test('#3219 candidate order is bottom, top, right, left, and fully crowded keeps the default', () => {
  const onlyBottom = avoidSelectionSizePillText(bottom, box, { textBounds: [bottomText], zoom: 1, text })
  expect(onlyBottom.placement).toBe('top')
  const bottomAndTop = avoidSelectionSizePillText(bottom, box, { textBounds: [bottomText, topText], zoom: 1, text })
  expect(bottomAndTop.placement).toBe('right')
  expect(bottomAndTop.basis).toEqual([1, 0, 0, 1])
  expect(bottomAndTop.angle).toBe(0)
  const bottomTopRight = avoidSelectionSizePillText(bottom, box, { textBounds: [bottomText, topText, rightText], zoom: 1, text })
  expect(bottomTopRight.placement).toBe('left')
  const crowded = avoidSelectionSizePillText(bottom, box, { textBounds: [bottomText, topText, rightText, leftText], zoom: 1, text })
  expect(crowded).toEqual(bottom)
  expect(crowded.placement).toBeUndefined()
})

test('#3219 the fixed CSS-pixel chip is measured at the current zoom', () => {
  const touchesEdge = { x: 112, y: 138, width: 24, height: 18 }
  expect(avoidSelectionSizePillText(bottom, box, { textBounds: [touchesEdge], zoom: 1, text }).placement).toBe('top')
  // At 2× the same chip is half as wide in world units, so its right edge is at 104.9 and clears x=112.
  expect(avoidSelectionSizePillText(bottom, box, { textBounds: [touchesEdge], zoom: 2, text })).toBe(bottom)
})

test('#3219 the chip height and baseline offset are CSS pixels at zoom 0.5 and 2', () => {
  // At 2× the bottom-anchored chip is y=134..143 (not the unscaled 138..156).
  // Text tucked just under 138 must still push the pill to the top edge.
  const high = { x: 80, y: 133.5, width: 20, height: 4 }
  expect(avoidSelectionSizePillText(bottom, box, { textBounds: [high], zoom: 2, text }).placement).toBe('top')
  // At 0.5× the chip is y=146..182; text at 160..170 lies inside the real chip
  // but outside an unscaled 138..156 quad.
  const low = { x: 40, y: 160, width: 80, height: 10 }
  expect(avoidSelectionSizePillText(bottom, box, { textBounds: [low], zoom: 0.5, text }).placement).toBe('top')
})

test('#3219 rotated defaults stay untouched when the default chip is clear', () => {
  const rotated = boxPoints({ x: 0, y: 0, width: 136, height: 84 }).map(point => apply([0.6, -0.8, 0.8, 0.6, 40, 200], point))
  const layout = selectionSizePillLayout(rotated, bounds(rotated))
  expect(avoidSelectionSizePillText(layout, bounds(rotated), { textBounds: [], zoom: 1, text: '136 × 84' })).toBe(layout)
})

test('#3219 text bounds exclude the selected subtree, hidden layers, and non-text layers', () => {
  const doc = blank()
  const frame = node('frame', 0, 0, 300, 300)
  const group = node('group', 0, 0, 180, 130)
  const shape = node('vector', 0, 0, 180, 130)
  const selectedText = node('text', 4, 4, 60, 20)
  const below = node('text', 8, 137, 120, 20)
  const hidden = node('text', 0, 150, 120, 20)
  hidden.visible = false
  const rect = node('rectangle', 0, 150, 120, 20)
  group.children = [shape.id, selectedText.id]
  frame.children = [group.id, below.id, hidden.id, rect.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [shape.id]: shape, [selectedText.id]: selectedText, [below.id]: below, [hidden.id]: hidden, [rect.id]: rect }
  doc.pages[0].children = [frame.id]
  const entries = scene(doc, doc.pages[0].id)
  expect(selectionSizePillTextBounds(doc, entries, [group.id])).toEqual([{ x: 8, y: 137, width: 120, height: 20 }])
  expect(selectionSizePillTextBounds(doc, entries, [frame.id])).toEqual([])
})

test('#3219 the overlay puts the chip over text and keeps gesture identity frozen', () => {
  const doc = blank()
  const shape = node('rectangle', 0, 0, 180, 130)
  const below = node('text', 8, 137, 120, 20)
  doc.nodes = { [shape.id]: shape, [below.id]: below }
  doc.pages[0].children = [shape.id, below.id]
  const entries = scene(doc, doc.pages[0].id)
  const selected = entries.find(entry => entry.id === shape.id)!
  const input = {
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [selected], owners: [shape.id], frameTitles: [],
    localSelection: { x: 0, y: 0, width: 180, height: 130 },
    selectionCorners: corners, selectionBox: bounds(corners), measurementTarget: null, zoom: 1,
    uiMode: 'figma' as const, sceneEntries: entries,
  }
  const label = (result: ReturnType<typeof canvasOverlayCommands>) =>
    result.commands.labels?.find(item => item.kind === 'selection-size')!
  const avoided = canvasOverlayCommands(input)
  expect(label(avoided).anchor).toEqual({ x: 90, y: 0 })
  expect(label(avoided).offset).toEqual({ x: 0, y: -21 })
  expect(avoided.uiIdentity).not.toBe(canvasOverlayCommands({ ...input, sceneEntries: undefined }).uiIdentity)

  const gesture = canvasOverlayCommands({ ...input, activeGesture: true, gestureKind: 'move' })
  expect(label(gesture).anchor).toEqual({ x: 90, y: 130 })
  expect(gesture.uiIdentity).toBe(canvasOverlayCommands({ ...input, sceneEntries: undefined, activeGesture: true, gestureKind: 'move' }).uiIdentity)
  // Figma's tilted default is still chosen first when the chip is clear.
  const clear = canvasOverlayCommands({ ...input, sceneEntries: [] })
  expect(label(clear).anchor).toEqual({ x: 90, y: 130 })
  expect(selectionSizeLabel({ width: 180, height: 130 }, box)).toBe('180 × 130')
})

test('shared SAT candidates are queried locally and exclude selected descendants', () => {
  const target = node('text', 0, 0, 20, 20)
  const doc = {nodes: {[target.id]: target}}
  let calls = 0
  const query = pillTextQuery(doc, {query(area) {
    calls++
    expect(area.width).toBeLessThan(180)
    return [{id: target.id, ancestors: [], bounds: bottomText}]
  }}, ['other'])
  const probe = () => avoidSelectionSizePillText(bottom, box, {textBounds: query, zoom: 1, text})
  expect(probe().placement).toBe('top')
  expect(probe().placement).toBe('top')
  expect(calls).toBe(2)
})
