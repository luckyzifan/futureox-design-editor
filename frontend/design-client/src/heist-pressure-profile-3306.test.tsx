// @vitest-environment jsdom
// Issue #3306: a pressure-varied Heist brush stores its fitted pressure
// profile on the hidden helper stroke of its open guide network, while the
// painted ink is the generated closed brush outline. Editing that stroke's
// color or opacity while it is still pending (before the canvas frame that
// contains it is presented) hands the committed node to SvgShapeSurface.
// Expanding every stroke with a widthProfile — including the hidden guide
// stroke — validated the open guide's mismatched seam (0.4 vs 1.84) against
// the generated closed brush outline and threw "Closed stroke profile must
// have matching widths at 0 and 1". These tests pin the DOM/WASM contract in
// jsdom: no real Electron window, GPU or pixel claim.
import { createRef } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { FreehandPreview, type FreehandPreviewHandle } from './FreehandPreview'
import { defaultBrush, freehandNode, type PencilSettings } from './freehand'
import { kernelStrokeContours, kernelStrokePaths, kernelSvgPaths } from './kernel/picking'
import { blank, uid } from './model'
import { SvgShapeSurface } from './Renderer'

const samples = [
  { x: 12, y: 22, pressure: 0.2 },
  { x: 50, y: 42, pressure: 0.42 },
  { x: 82, y: 30, pressure: 0.77 },
  { x: 120, y: 68, pressure: 0.92 },
]
const heist: PencilSettings = {
  ...defaultBrush(), width: 12, color: '#2668b0', smoothing: 0.5, pressure: true, style: 'heist',
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  editor = new Editor(blank('Heist pressure'))
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  editor?.dispose()
  editor = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function render(element: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(element) })
}

async function rerender(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
}

test('#3306 a pressure-varied Heist brush expands its hidden guide stroke without a closed-profile seam error', () => {
  const node = freehandNode(uid(), samples, heist, 1, 'brush', 'figma')
  expect(node.vectorBrush?.mode).toBe('stretch')
  expect(node.name).toBe('Heist')
  expect(node.strokes[0].visible).toBe(false)
  // Open pressure guide with different widths at the two ends.
  expect(node.network!.edges.length).toBeGreaterThan(0)
  const profile = node.strokes[0].widthProfile!
  expect(profile.length).toBeGreaterThan(1)
  expect(profile.at(-1)!.left - profile[0].left).toBeGreaterThan(0.5)

  // The generated closed brush fill is unaffected.
  expect(kernelSvgPaths(node)?.fill.length).toBeGreaterThan(0)

  // Same-source stroke query must not validate the hidden helper stroke's
  // open-guide pressure profile against the generated closed outline.
  expect(() => kernelStrokePaths(node)).not.toThrow()
  const paths = kernelStrokePaths(node)
  expect(paths).toHaveLength(1)
  expect(paths[0].length).toBeGreaterThan(0)
  const contours = kernelStrokeContours(node)
  expect(contours).toHaveLength(1)
  const points = contours[0].flat()
  expect(points.length).toBeGreaterThan(2)
  expect(points.some(point => point.x < 40)).toBe(true)
  expect(points.some(point => point.x > 80)).toBe(true)
})

test('#3306 controls: fixed-pressure Heist and an ordinary pressure brush keep their stroke queries', () => {
  const fixed = freehandNode(uid(), samples.map(sample => ({ ...sample, pressure: 0.5 })), heist, 1, 'brush', 'figma')
  expect(fixed.strokes[0].visible).toBe(false)
  expect(() => kernelStrokePaths(fixed)).not.toThrow()

  const plain = freehandNode(uid(), samples, { ...heist, style: undefined }, 1, 'brush', 'figma')
  expect(plain.vectorBrush).toBeUndefined()
  expect(plain.strokes[0].visible).toBe(true)
  const paths = kernelStrokePaths(plain)
  expect(paths[0].length).toBeGreaterThan(0)
})

test('#3306 SvgShapeSurface paints only the edited brush fill for a pending Heist stroke', async () => {
  const draft = freehandNode(uid(), samples, heist, 1, 'brush', 'figma')
  editor!.addFreehand(draft)
  editor!.change('Edit pending stroke', document => {
    document.nodes[draft.id].opacity = 0.6
    document.nodes[draft.id].fills[0].color = '#b02668'
  })
  const edited = editor!.state.doc.nodes[draft.id]
  expect(edited).not.toBe(draft)
  expect(edited.strokes[0].visible).toBe(false)

  await render(<svg><SvgShapeSurface n={edited} /></svg>)
  const paths = host!.querySelectorAll('path')
  expect(paths).toHaveLength(1)
  expect(paths[0].getAttribute('d')).toBeTruthy()
  expect(paths[0].getAttribute('fill')).toBe('#b02668')
  expect(paths[0].hasAttribute('stroke')).toBe(false)
})

test('#3306 pending FreehandPreview strokes survive editing one stroke color and opacity', async () => {
  const first = freehandNode(uid(), samples, heist, 1, 'brush', 'figma')
  const second = freehandNode(uid(), samples.map(point => ({ ...point, x: point.x + 10, y: point.y + 40 })), heist, 1, 'brush', 'figma')
  editor!.addFreehand(first)
  editor!.addFreehand(second)
  const preview = createRef<FreehandPreviewHandle>()
  const previewTree = () => <svg><FreehandPreview ref={preview} document={editor!.state.doc} zoom={1} /></svg>
  await render(previewTree())
  await act(async () => {
    preview.current!.commit(editor!.state.doc.nodes[first.id])
    preview.current!.commit(editor!.state.doc.nodes[second.id])
  })
  await act(async () => {
    editor!.change('Edit pending stroke', document => {
      document.nodes[first.id].opacity = 0.5
      document.nodes[first.id].fills[0].color = '#b02668'
    })
  })
  // The style edit replaces the node object, and no frame with either stroke
  // has been presented yet, so the edited stroke hands off to SvgShapeSurface.
  await rerender(previewTree())

  const groups = [...host!.querySelectorAll<SVGGElement>('[data-testid="freehand-wet-ink"] > g')]
  expect(groups).toHaveLength(2)
  const editedGroup = groups.find(group => group.getAttribute('opacity') === '0.5')
  expect(editedGroup).toBeDefined()
  expect(editedGroup!.querySelector('[data-freehand-stretch]')).toBeNull()
  const editedPath = editedGroup!.querySelector('path')
  expect(editedPath?.getAttribute('d')).toBeTruthy()
  expect(editedPath?.getAttribute('fill')).toBe('#b02668')
  expect(editedPath?.hasAttribute('stroke')).toBe(false)

  // The untouched pending stroke keeps its lightweight live stretch outline.
  const untouched = groups.find(group => group !== editedGroup)!
  expect(untouched.querySelector('[data-freehand-stretch="true"]')?.getAttribute('d')).toBeTruthy()
})

test('#3306 editing an unrelated layer does not rebuild pending Heist strokes', async () => {
  const background = { ...freehandNode(uid(), samples.map(point => ({ ...point, y: point.y + 200 })), { ...heist, style: undefined }, 1, 'brush', 'figma') }
  const stroke = freehandNode(uid(), samples, heist, 1, 'brush', 'figma')
  editor!.addFreehand(background)
  editor!.addFreehand(stroke)
  const preview = createRef<FreehandPreviewHandle>()
  const previewTree = () => <svg><FreehandPreview ref={preview} document={editor!.state.doc} zoom={1} /></svg>
  await render(previewTree())
  await act(async () => { preview.current!.commit(editor!.state.doc.nodes[stroke.id]) })
  await act(async () => {
    editor!.change('Edit unrelated layer', document => { document.nodes[background.id].opacity = 0.25 })
  })
  await rerender(previewTree())
  const groups = [...host!.querySelectorAll<SVGGElement>('[data-testid="freehand-wet-ink"] > g')]
  expect(groups).toHaveLength(1)
  expect(groups[0].querySelector('[data-freehand-stretch="true"]')?.getAttribute('d')).toBeTruthy()
})
