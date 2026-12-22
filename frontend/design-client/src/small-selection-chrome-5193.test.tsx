// Issue #5193: selecting a 32px component instance at overview zoom must keep
// the instance content visible; adaptive handles cannot cover the whole box.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const ZOOM = 0.25
async function mountSmallFlag() {
  const flag = node('rectangle', 0, 0, 32, 32)
  flag.name = 'Icons / General / Flag'
  flag.fills = [paint('#009246')]
  editor.change('flag', doc => {
    doc.nodes[flag.id] = flag
    doc.pages[0].children = [flag.id]
  })
  editor.select([flag.id])
  const masterId = editor.createComponent()
  editor.update([masterId], { name: 'Icons / General / Flag' })
  const instanceId = editor.insertComponent(masterId, { x: 200, y: 200 })
  editor.set({ view: { x: 0, y: 0, zoom: ZOOM }, snap: false, snapPixels: false, tool: 'select' })
  editor.select([instanceId])
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  return { masterId, instanceId }
}

function pointsOf(node: Element | null) {
  return (node?.getAttribute('points') || '').trim().split(/\s+/).filter(Boolean).map(pair => {
    const [x, y] = pair.split(',').map(Number)
    return { x, y }
  })
}

function centerScreen(points: { x: number; y: number }[]) {
  const xs = points.map(point => point.x * ZOOM), ys = points.map(point => point.y * ZOOM)
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
}

test('Figma and Sketch small-instance selection keeps the selection outline while shrinking handles clear of the flag', async () => {
  const { instanceId } = await mountSmallFlag()
  const before = editor.authoredDocument
  expect(editor.state.selection).toEqual([instanceId])
  const outline = mount.querySelector('[data-testid="canvas-selection-outline"]')
  expect(outline).not.toBeNull()
  expect(outline?.getAttribute('fill')).toBe('none')
  const outlinePoints = pointsOf(outline)
  const center = centerScreen(outlinePoints)
  // 32px at 25% zoom renders as an 8x8 screen-pixel selection box.
  expect(center.x).toBeCloseTo(54, 5)
  expect(center.y).toBeCloseTo(54, 5)

  // Figma: four corner handles must shrink to 3.2px instead of covering the 8px box.
  const figmaHandles = [0, 1, 2, 3].map(index => mount.querySelector(`[data-testid="resize-${index}"]`))
  expect(figmaHandles.every(Boolean)).toBe(true)
  for (const handle of figmaHandles) {
    const screen = pointsOf(handle).map(point => ({ x: point.x * ZOOM, y: point.y * ZOOM }))
    const xs = screen.map(point => point.x), ys = screen.map(point => point.y)
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(4)
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(4)
    expect(center.x < Math.min(...xs) || center.x > Math.max(...xs) ||
      center.y < Math.min(...ys) || center.y > Math.max(...ys)).toBe(true)
  }
  expect(outline?.getAttribute('stroke')).toBe('#9747ff')

  // Sketch: eight circular handles also shrink; center pixel stays uncovered.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const sketchHandles = [...mount.querySelectorAll<SVGCircleElement>('[data-testid^="resize-"]')]
    .filter(el => /^resize-\d+$/.test(el.getAttribute('data-testid') || ''))
  expect(sketchHandles).toHaveLength(8)
  for (const circle of sketchHandles) {
    const cx = Number(circle.getAttribute('cx')) * ZOOM
    const cy = Number(circle.getAttribute('cy')) * ZOOM
    const radius = Number(circle.getAttribute('r')) * ZOOM
    expect(radius).toBeGreaterThan(0)
    expect(radius).toBeLessThan(4)
    expect(Math.hypot(cx - center.x, cy - center.y)).toBeGreaterThan(radius)
  }
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()

  // Deselect restores the untouched document and leaves no chrome behind.
  await act(async () => editor.clearSelection())
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).toBeNull()
  expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()
  expect(editor.authoredDocument).toEqual(before)
})
