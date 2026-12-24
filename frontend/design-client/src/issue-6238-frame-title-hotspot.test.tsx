// Regression contracts for #6238: frame titles sit above the frame's top
// edge inside the old rotate-corner-0 polygon. Geometry and mounted Canvas
// gesture checks only; no real Electron or real-browser hit-test claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { apply, boxPoints, multiply, pointInContours, rotate, translate } from './geometry'
import { selectionHandles } from './selection-handles'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

test('#6238 rotate-corner-0/1 geometry leaves frame title regions clear while keeping the outside rotation grab', () => {
  const titleCenter = { x: 11, y: -18.5 }
  for (const transform of [
    [1, 0, 0, 1, 120, 100],
    multiply(translate(120, 100), rotate(-37)),
    multiply(translate(40, 260), rotate(90)),
  ] as const) {
    const corners = boxPoints({ x: 0, y: 0, width: 160, height: 120 }).map(point => apply([...transform], point))
    const handle = selectionHandles(corners, 1)[0]
    const titlePoint = apply([...transform], titleCenter)
    expect(pointInContours(titlePoint, [handle.rotatePoints], 'nonzero')).toBe(false)
    // The outward corner grab stays available.
    expect(pointInContours(handle.rotateAnchor, [handle.rotatePoints], 'nonzero')).toBe(true)
  }
  // Narrow frames also clear the top-right corner from a title ending at that side.
  const narrow = selectionHandles(boxPoints({ x: 0, y: 0, width: 24, height: 40 }), 1)
  expect(pointInContours({ x: 12, y: -18 }, [narrow[1].rotatePoints], 'nonzero')).toBe(false)
})

let dom: any, frames: Map<number, FrameRequestCallback>, root: Root, host: HTMLDivElement
let editor: Editor, errors: unknown[][]

beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} })
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  editor = new Editor(blank('6238 mounted'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, rulers: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const canvasHost = () => host.querySelector<HTMLElement>('[data-testid="canvas"]')!

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = canvasHost(), pointerId = 9) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const batch = [...frames.entries()]
      frames.clear()
      for (const [, callback] of batch) callback(performance.now())
      for (let index = 0; index < 4; index++) await Promise.resolve()
    }
  })
}

async function renderFrame(name = '画板', selected = false) {
  const frame = node('frame', 120, 120, 160, 120)
  frame.name = name
  const doc = blank('6238 frame')
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, rulers: false })
  if (selected) editor.select([frame.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let index = 0; index < 6; index++) await Promise.resolve()
  })
  return frame
}

const titleElement = (id: string) => host.querySelector<SVGTextElement>(`[data-frame-title="${id}"]`)!

function points(element: Element) {
  return element.getAttribute('points')!.trim().split(/\s+/).map(pair => {
    const [x, y] = pair.split(',').map(Number)
    return { x, y }
  })
}

const TITLE_POINT = { x: 120 + 11, y: 120 - 18.5 }

test('#6238 frame title point is outside the rendered rotate hotspot and hover targets the frame without the rotate cursor', async () => {
  const frame = await renderFrame('画板', true)
  const title = titleElement(frame.id)
  expect(title.textContent).toBe('画板')
  const hotspot = host.querySelector<SVGElement>('[data-testid="rotate-corner-0"]')!
  expect(hotspot).not.toBeNull()
  expect(pointInContours(TITLE_POINT, [points(hotspot)], 'nonzero')).toBe(false)
  const anchor = {
    x: Number(hotspot.getAttribute('data-anchor-x')),
    y: Number(hotspot.getAttribute('data-anchor-y')),
  }
  expect(pointInContours(anchor, [points(hotspot)], 'nonzero')).toBe(true)
  expect(title.style.cursor).not.toContain('url(')

  await act(async () => { pointer('pointermove', TITLE_POINT.x, TITLE_POINT.y, {}, title) })
  await flushFrames()
  expect(editor.state.hover).toBe(frame.id)
  expect(editor.state.hoverSource).toBe('canvas')
  expect(titleElement(frame.id).style.cursor).toBe('default')
})

test('#6238 dragging the selected default title moves the frame instead of rotating it', async () => {
  const frame = await renderFrame('画板', true)
  await act(async () => { pointer('pointerdown', TITLE_POINT.x, TITLE_POINT.y, {}, titleElement(frame.id)) })
  await act(async () => { pointer('pointermove', TITLE_POINT.x + 100, TITLE_POINT.y + 60, {}, canvasHost()) })
  await flushFrames()
  await act(async () => { pointer('pointerup', TITLE_POINT.x + 100, TITLE_POINT.y + 60, {}, canvasHost()) })
  await flushFrames()
  const transformed = editor.state.doc.nodes[frame.id].transform
  expect(transformed.slice(0, 4)).toEqual([1, 0, 0, 1])
  expect(transformed[4]).toBeCloseTo(220, 6)
  expect(transformed[5]).toBeCloseTo(180, 6)
  expect(editor.state.selection).toEqual([frame.id])
})

async function doubleClickTitle(id: string) {
  for (let click = 0; click < 2; click++) {
    await act(async () => {
      pointer('pointerdown', TITLE_POINT.x, TITLE_POINT.y, {}, titleElement(id))
      pointer('pointerup', TITLE_POINT.x, TITLE_POINT.y, {}, canvasHost())
    })
  }
  await act(async () => {
    canvasHost().dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true, cancelable: true, button: 0, clientX: TITLE_POINT.x, clientY: TITLE_POINT.y,
    }))
  })
}

test('#6238 double-clicking the short default title opens inline rename from both unselected and selected states', async () => {
  const frame = await renderFrame()
  await doubleClickTitle(frame.id)
  let input = host.querySelector<HTMLInputElement>('[data-testid="canvas-frame-title-input"]')
  expect(input).not.toBeNull()
  expect(input!.value).toBe('画板')
  await act(async () => {
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(host.querySelector('[data-testid="canvas-frame-title-input"]')).toBeNull()
  expect(editor.state.selection).toEqual([frame.id])

  await act(async () => { editor.select([frame.id]) })
  await doubleClickTitle(frame.id)
  input = host.querySelector<HTMLInputElement>('[data-testid="canvas-frame-title-input"]')
  expect(input).not.toBeNull()
  expect(input!.value).toBe('画板')
})
