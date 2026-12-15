// Real WASM text layout. The geometry here is node-local text ink, not a
// guessed padding or a pixel probe.
import { expect, test } from 'vitest'
import { apply, bounds, boxPoints, scene } from './geometry'
import { blank, defaultTextStyle, node } from './model'
import { selectionChromeLocalBounds, selectionLocalBounds } from './canvas-view'
import { kernelTextInkBounds } from './kernel/picking'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { selectionSizeLabel } from './selection-size-label'

function overflowingText() {
  const text = node('text', 0, 0, 223.86, 37.8)
  text.text = '测试文字 Linux UI'
  text.fontSize = 32
  // The Linux report: a centered run whose substituted face measures wider
  // than the authored box, so ink escapes both the left and right edges.
  text.textStyle = { ...defaultTextStyle(), wrap: false, align: 'center' }
  const doc = blank('Text ink bounds')
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return { doc, text }
}

function enclosed(outer: { x: number; y: number; width: number; height: number },
  inner: { x: number; y: number; width: number; height: number }) {
  return outer.x <= inner.x + 1e-9 && outer.y <= inner.y + 1e-9 &&
    outer.x + outer.width >= inner.x + inner.width - 1e-9 &&
    outer.y + outer.height >= inner.y + inner.height - 1e-9
}

test('text selection chrome encloses measured glyph ink while the badge keeps the authored box', () => {
  const { doc, text } = overflowingText()
  const authored = selectionLocalBounds(doc, text.id)
  expect(authored).toEqual({ x: 0, y: 0, width: 223.86, height: 37.8 })
  const ink = kernelTextInkBounds(text)
  expect(ink && 'bounds' in ink).toBe(true)
  if (!ink || !('bounds' in ink)) return
  // Precondition: the authored box clips the run on both sides.
  expect(ink.bounds.x).toBeLessThan(authored.x)
  expect(ink.bounds.x + ink.bounds.width).toBeGreaterThan(authored.x + authored.width)

  const chrome = selectionChromeLocalBounds(doc, text.id)
  expect(enclosed(chrome, ink.bounds)).toBe(true)
  expect(enclosed(chrome, authored)).toBe(true)
  // The authored box and every reported metric stay untouched.
  expect(doc.nodes[text.id].width).toBe(223.86)
  expect(doc.nodes[text.id].height).toBe(37.8)
  expect(selectionSizeLabel(authored, chrome)).toBe('223.86 × 37.8')

  const entry = scene(doc, doc.pages[0].id).find(item => item.id === text.id)!
  const corners = boxPoints(chrome).map(point => apply(entry.matrix, point))
  const overlay = canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [entry], owners: [text.id], frameTitles: [],
    localSelection: authored, selectionCorners: corners, selectionBox: bounds(corners), measurementTarget: null,
    uiMode: 'sketch',
  })
  const box = bounds(corners)
  const inkCorners = boxPoints(ink.bounds).map(point => apply(entry.matrix, point))
  expect(inkCorners.every(point => point.x >= box.x - 1e-9 && point.x <= box.x + box.width + 1e-9 &&
    point.y >= box.y - 1e-9 && point.y <= box.y + box.height + 1e-9)).toBe(true)
  expect(overlay.commands.selection?.corners).toEqual(corners)
  expect((overlay.commands.labels ?? []).find(label => label.kind === 'selection-size')?.text).toBe('223.86 × 37.8')
})

test('negative control: contained ink and non-text shapes keep the exact authored box', () => {
  const contained = node('text', 10, 20, 400, 80)
  contained.text = 'Hello'
  contained.fontSize = 20
  contained.textStyle = { ...defaultTextStyle(), wrap: false, align: 'start' }
  const shape = node('rectangle', 0, 0, 80, 60)
  const empty = node('text', 0, 0, 120, 40)
  empty.text = '   '
  const doc = blank('Contained')
  doc.nodes = { [contained.id]: contained, [shape.id]: shape, [empty.id]: empty }
  doc.pages[0].children = [contained.id, shape.id, empty.id]
  for (const id of [contained.id, shape.id, empty.id])
    expect(selectionChromeLocalBounds(doc, id)).toEqual(selectionLocalBounds(doc, id))
  expect(selectionChromeLocalBounds(doc, contained.id)).toEqual({ x: 0, y: 0, width: 400, height: 80 })
})

test('rotated text still contains ink in the node-local measurement', () => {
  const { doc, text } = overflowingText()
  text.transform = [-0.5, 0.75, -0.75, -0.5, 300.25, -40.5]
  const chrome = selectionChromeLocalBounds(doc, text.id)
  const ink = kernelTextInkBounds(text)
  if (!ink || !('bounds' in ink)) throw new Error('text ink unavailable')
  expect(enclosed(chrome, ink.bounds)).toBe(true)
  expect(selectionLocalBounds(doc, text.id)).toEqual({ x: 0, y: 0, width: 223.86, height: 37.8 })
})
