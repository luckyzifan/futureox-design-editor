// Mounted production <Canvas> human-operation workflows (pointer drag, resize,
// rotate, marquee, wheel-zoom crossing 16x, high-zoom 64x/128x selection chrome,
// multi-page switching, locked unlock, and undo/redo). Only KernelSurface's GPU
// pixel output is stubbed; all Canvas event handling, Editor state, and WASM
// picking/geometry run live.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, paint, uid, type DesignNode } from './model'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { MAX_CANVAS_ZOOM, MIN_CANVAS_ZOOM } from './canvas-camera'
import { PAN_RERENDER_MARGIN_PX } from './canvas-camera-free'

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

let dom: any
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
let frameId: number

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); origError(...args) })
  localStorage.clear()
  applyInterfaceLayout('figma')
  editor = new Editor(blank('human-ops'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function flushFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id)
      fn(performance.now())
    }
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

// Lets the delayed hover refresh land after a presentation: frames keep flushing
// while the <=128 ms timer (hoverRefreshDelayMs) runs behind the presented commit.
async function settleHoverRefresh() {
  for (let i = 0; i < 16; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    await flushFrames()
  }
}

async function mountCanvas(nodes: DesignNode[], roots = nodes.map(n => n.id), view = { x: 0, y: 0, zoom: 1 }, secondPageNodes: DesignNode[] = []) {
  const doc = blank('Human Ops')
  doc.nodes = Object.fromEntries([...nodes, ...secondPageNodes].map(n => [n.id, n]))
  doc.pages[0].children = roots
  if (secondPageNodes.length) {
    doc.pages.push({ id: uid(), name: 'Page 2', children: secondPageNodes.map(n => n.id), background: '#f5f5f5' })
  }
  editor.load(doc)
  editor.set({ view, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  return editor.state.doc
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 11) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, {
    key: value,
    code: value.length === 1 ? `Key${value.toUpperCase()}` : value,
    bubbles: true,
    cancelable: true,
    ...options,
  })
  target.dispatchEvent(event)
  return event
}

describe('mounted <Canvas> human-operation workflows', () => {
  test('high-zoom (64x) selection renders clipped screen-space blue box, drags with exact world delta, supports Escape rollback and undo/redo', async () => {
    const hero = node('rectangle', 10, 20, 200, 150)
    const neighbor = node('rectangle', 2, 20, 5, 5)
    // At zoom=64, x=-440, y=-1160:
    // hero top-left (10,20) maps to screen (200, 120); bottom-right (210,170) is far off-screen at (13000, 9720).
    // neighbor (2,20..7,25) maps to screen (-312..8, 120..440) -> visible sliver on left edge.
    await mountCanvas([hero, neighbor], [hero.id, neighbor.id], { x: -440, y: -1160, zoom: 64 })
    await act(async () => editor.select([hero.id]))
    await flushFrames()

    const screenChrome = mount.querySelector('.selection-screen-chrome')
    expect(screenChrome).not.toBeNull()
    expect(screenChrome?.getAttribute('data-screen-zoom')).toBe('64')

    const outlines = mount.querySelectorAll('[data-testid="canvas-selection-outline"]')
    expect(outlines).toHaveLength(1)
    const d = outlines[0].getAttribute('d') || ''
    expect(d.length).toBeGreaterThan(0)
    const coords = d.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
    // Camera-free pan pads viewport-clipped screen chrome by PAN_RERENDER_MARGIN_PX
    // (128 px) on top of the stroke clip margin so panning between shell renders
    // never exposes clipped edges, while still clipping far off-screen corners
    // (hero bottom-right is at (13000, 9720)).
    const clipMargin = 32 + PAN_RERENDER_MARGIN_PX
    for (let i = 0; i < coords.length; i += 2) {
      expect(coords[i]).toBeGreaterThanOrEqual(-clipMargin)
      expect(coords[i]).toBeLessThanOrEqual(1000 + clipMargin)
      expect(coords[i + 1]).toBeGreaterThanOrEqual(-clipMargin)
      expect(coords[i + 1]).toBeLessThanOrEqual(800 + clipMargin)
    }

    // Drag inside hero at screen (300, 220) by (+128, +64) screen px = (+2, +1) world px
    await act(async () => {
      pointer('pointerdown', 300, 220)
      pointer('pointermove', 428, 284)
    })
    await flushFrames()
    await act(async () => {
      pointer('pointerup', 428, 284)
    })
    await flushFrames()

    expect(editor.state.doc.nodes[hero.id].transform[4]).toBeCloseTo(12, 4)
    expect(editor.state.doc.nodes[hero.id].transform[5]).toBeCloseTo(21, 4)

    // Undo restores exact pre-drag position; redo reapplies it
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[hero.id].transform[4]).toBeCloseTo(10, 4)
    expect(editor.state.doc.nodes[hero.id].transform[5]).toBeCloseTo(20, 4)
    await act(async () => editor.redo())
    expect(editor.state.doc.nodes[hero.id].transform[4]).toBeCloseTo(12, 4)

    // Escape mid-drag cancels cleanly without mutating the document
    const beforeEsc = editor.state.doc
    await act(async () => {
      pointer('pointerdown', 350, 260)
      pointer('pointermove', 478, 324)
    })
    await flushFrames()
    await act(async () => {
      key('Escape', { code: 'Escape' })
      pointer('pointerup', 478, 324)
    })
    await flushFrames()
    expect(editor.state.doc.nodes[hero.id].transform[4]).toBeCloseTo(beforeEsc.nodes[hero.id].transform[4], 4)
    expect(editor.state.doc.nodes[hero.id].transform[5]).toBeCloseTo(beforeEsc.nodes[hero.id].transform[5], 4)

    // Hover unselected neighbor at high zoom renders clipped screen-space hover path
    await act(async () => editor.hoverLayer(neighbor.id, 'layers'))
    await flushFrames()
    const hoverPath = mount.querySelector('[data-testid="canvas-hover-outline"]')
    expect(hoverPath?.getAttribute('data-node-id')).toBe(neighbor.id)
    expect((hoverPath?.getAttribute('d') || '').length).toBeGreaterThan(0)
  })

  test('a layer-tree hover survives the delayed canvas hover refresh while the pointer stays off the canvas (#4761)', async () => {
    const hero = node('rectangle', 100, 100, 160, 120)
    const target = node('rectangle', 400, 240, 120, 80)
    await mountCanvas([hero, target])
    await act(async () => editor.select([hero.id]))
    await flushFrames()
    // No pointer ever entered the canvas, so hoverPoint stays null and the layer tree owns the hover.
    await act(async () => editor.hoverLayer(target.id, 'layers'))
    await flushFrames()
    expect(editor.state.hover).toBe(target.id)
    expect(editor.state.hoverSource).toBe('layers')
    expect(mount.querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('data-node-id')).toBe(target.id)
    // An edit presents a new frame and schedules the delayed hover refresh (hoverRefreshDelayMs <= 128 ms).
    await act(async () => editor.updateProperties([hero.id], draft => { draft.name = 'Edited hero' }, 'rename'))
    await flushFrames()
    await settleHoverRefresh()
    expect(editor.state.hover).toBe(target.id)
    expect(editor.state.hoverSource).toBe('layers')
    expect(mount.querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('data-node-id')).toBe(target.id)
    // The same refresh still releases a canvas-owned hover when no pointer is on the canvas.
    await act(async () => { editor.hoverLayer(null, 'layers'); editor.hoverLayer(target.id, 'canvas') })
    await act(async () => editor.updateProperties([hero.id], draft => { draft.name = 'Edited again' }, 'rename'))
    await flushFrames()
    await settleHoverRefresh()
    expect(editor.state.hover).toBeNull()
  })

  test('wheel-zoom crosses zoom <= 16 <-> zoom > 16 seamlessly without duplicate selection outlines and respects the canvas clamps', async () => {
    const box = node('rectangle', 100, 100, 80, 60)
    await mountCanvas([box], [box.id], { x: -1100, y: -1100, zoom: 12 })
    await act(async () => editor.select([box.id]))
    await flushFrames()

    expect(mount.querySelector('.selection-screen-chrome')).toBeNull()
    expect(mount.querySelectorAll('[data-testid="canvas-selection-outline"]')).toHaveLength(1)

    // Wheel-zoom in across 16x boundary (ctrlKey pinch-zoom)
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        host().dispatchEvent(new dom.window.WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: 400, clientY: 300, deltaY: -120, ctrlKey: true,
        }))
      })
      await flushFrames()
    }
    expect(editor.state.view.zoom).toBeGreaterThan(16)
    expect(mount.querySelector('.selection-screen-chrome')).not.toBeNull()
    expect(mount.querySelectorAll('[data-testid="canvas-selection-outline"]')).toHaveLength(1)

    // Extreme zoom-in clamps cleanly at <= 256 with finite camera
    for (let i = 0; i < 40; i++) {
      await act(async () => {
        host().dispatchEvent(new dom.window.WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: 400, clientY: 300, deltaY: -400, ctrlKey: true,
        }))
      })
    }
    await flushFrames()
    expect(editor.state.view.zoom).toBeLessThanOrEqual(MAX_CANVAS_ZOOM)
    expect(Number.isFinite(editor.state.view.x)).toBe(true)
    expect(Number.isFinite(editor.state.view.y)).toBe(true)

    // Zoom back out below 16 -> switches back cleanly to world-space outline
    for (let i = 0; i < 60; i++) {
      await act(async () => {
        host().dispatchEvent(new dom.window.WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: 400, clientY: 300, deltaY: 400, ctrlKey: true,
        }))
      })
    }
    await flushFrames()
    expect(editor.state.view.zoom).toBeGreaterThanOrEqual(MIN_CANVAS_ZOOM)
    expect(editor.state.view.zoom).toBeLessThanOrEqual(16)
    expect(mount.querySelector('.selection-screen-chrome')).toBeNull()
    expect(mount.querySelectorAll('[data-testid="canvas-selection-outline"]')).toHaveLength(1)
  })

  test('multi-selection real pointer corner resize and rotation update all members atomically and undo in one step', async () => {
    const a = node('rectangle', 100, 100, 80, 60)
    const b = node('rectangle', 220, 120, 80, 60)
    await mountCanvas([a, b], [a.id, b.id], { x: 0, y: 0, zoom: 1 })
    await act(async () => editor.select([a.id, b.id]))
    await flushFrames()

    expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('data-selection-role')).toBe('union')
    expect(mount.querySelectorAll('[data-testid="canvas-selection-member"]')).toHaveLength(2)

    const initialDoc = editor.state.doc
    // Drag SE resize handle (index 2, at union bottom-right = (300, 180)) to (400, 260)
    const seHandle = mount.querySelector('[data-testid="resize-2"]')!
    expect(seHandle).not.toBeNull()
    await act(async () => {
      pointer('pointerdown', 300, 180, {}, seHandle)
      pointer('pointermove', 400, 260)
    })
    await flushFrames()
    await act(async () => {
      pointer('pointerup', 400, 260)
    })
    await flushFrames()

    expect(editor.state.doc.nodes[a.id].width).toBeGreaterThan(80)
    expect(editor.state.doc.nodes[b.id].width).toBeGreaterThan(80)

    // Single undo restores both nodes to exact initial dimensions
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[a.id].width).toBeCloseTo(initialDoc.nodes[a.id].width, 5)
    expect(editor.state.doc.nodes[b.id].width).toBeCloseTo(initialDoc.nodes[b.id].width, 5)

    // Drag rotate corner handle on multi-selection
    const rotateHandle = mount.querySelector('[data-testid="rotate-corner-1"]')!
    expect(rotateHandle).not.toBeNull()
    await act(async () => {
      pointer('pointerdown', 308, 92, {}, rotateHandle)
      pointer('pointermove', 340, 180)
    })
    await flushFrames()
    await act(async () => {
      pointer('pointerup', 340, 180)
    })
    await flushFrames()

    // Both nodes gained non-zero rotation component (b/c in affine matrix)
    expect(Math.abs(editor.state.doc.nodes[a.id].transform[1])).toBeGreaterThan(0.01)
    expect(Math.abs(editor.state.doc.nodes[b.id].transform[1])).toBeGreaterThan(0.01)

    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[a.id].transform[1]).toBeCloseTo(0, 5)
    expect(editor.state.doc.nodes[b.id].transform[1]).toBeCloseTo(0, 5)
  })

  test('multi-page human interaction cancels active drag on page switch and isolates page edits', async () => {
    const p1Rect = node('rectangle', 50, 50, 100, 80)
    const p2Rect = node('rectangle', 80, 80, 90, 70)
    await mountCanvas([p1Rect], [p1Rect.id], { x: 0, y: 0, zoom: 1 }, [p2Rect])
    const page1Id = editor.state.doc.pages[0].id
    const page2Id = editor.state.doc.pages[1].id

    // Start dragging p1Rect on Page 1, then switch to Page 2 mid-drag
    await act(async () => editor.select([p1Rect.id]))
    await flushFrames()
    await act(async () => {
      pointer('pointerdown', 100, 90)
      pointer('pointermove', 160, 140)
    })
    await flushFrames()
    await act(async () => {
      editor.switchPage(page2Id)
    })
    await flushFrames()
    await act(async () => {
      pointer('pointerup', 160, 140)
    })
    await flushFrames()

    // Page 1 node must remain at its original position (cancelled cleanly)
    expect(editor.state.doc.nodes[p1Rect.id].transform[4]).toBeCloseTo(50, 5)
    expect(editor.state.doc.nodes[p1Rect.id].transform[5]).toBeCloseTo(50, 5)

    // Drag p2Rect on Page 2 cleanly (Page 2 default view is x=40, y=40, so p2Rect 80..170,80..150 sits at screen 120..210,120..190)
    await act(async () => editor.select([p2Rect.id]))
    await flushFrames()
    await act(async () => {
      pointer('pointerdown', 160, 150)
      pointer('pointermove', 210, 190)
    })
    await flushFrames()
    await act(async () => {
      pointer('pointerup', 210, 190)
    })
    await flushFrames()
    expect(editor.state.doc.nodes[p2Rect.id].transform[4]).toBeCloseTo(130, 4)
    expect(editor.state.doc.nodes[p2Rect.id].transform[5]).toBeCloseTo(120, 4)

    // Switch back to Page 1 — p1Rect unaffected
    await act(async () => editor.switchPage(page1Id))
    expect(editor.state.doc.nodes[p1Rect.id].transform[4]).toBeCloseTo(50, 5)
  })

  test('Sketch drag of a small selected icon at high zoom never exposes the rounded backing-layer hover outline', async () => {
    interfacePreference.set({ uiMode: 'sketch', sketchHighlights: true })
    const artboard = node('frame', 9317, 860, 1440, 1030)
    artboard.clip = true
    artboard.fills = [paint('#dbe7ee')]
    const print = node('group', 807, 37, 40, 40)
    const background = node('rectangle', 0, 0, 40, 40)
    background.name = 'Button background'
    background.radii = [6, 6, 6, 6]
    background.fills = [paint('#ffffff')]
    const icon = node('group', 12, 12, 16, 16)
    icon.name = 'Print icon'
    const top = node('rectangle', 0, 0, 16, 4)
    top.fills = [paint('#333333')]
    const bottom = node('rectangle', 0, 12, 16, 4)
    bottom.fills = [paint('#333333')]
    icon.children = [top.id, bottom.id]
    print.children = [background.id, icon.id]
    const other = node('rectangle', 850, 40, 8, 8)
    other.fills = [paint('#ff0000')]
    artboard.children = [print.id, other.id]
    const nodes = [artboard, print, background, icon, top, bottom, other]
    // Keep the pointer on the icon's transparent center at 1408% zoom, where the
    // backing rounded card is on screen and its hover contour is large.
    const zoom = 14.08
    const view = { x: 500 - (9317 + 807 + 12 + 8) * zoom, y: 400 - (860 + 37 + 12 + 8) * zoom, zoom }
    await mountCanvas(nodes, [artboard.id], view)
    await act(async () => editor.select([icon.id]))
    await flushFrames()
    const hover = () => mount.querySelector('[data-testid="canvas-hover-outline"]')

    await act(async () => { pointer('pointermove', 500, 400) })
    await flushFrames()
    expect(editor.state.hover).toBe(icon.id)
    expect(hover()).toBeNull()

    await act(async () => { pointer('pointerdown', 500, 400) })
    await act(async () => { pointer('pointermove', 520, 410) })
    await flushFrames()
    await act(async () => { pointer('pointerup', 520, 410) })
    await flushFrames()
    // Delayed presentation hover refresh must not promote the backing layer to
    // a giant rounded hover outline around the still-selected 16x16 icon.
    await settleHoverRefresh()
    expect(editor.state.selection).toEqual([icon.id])
    expect(editor.state.doc.nodes[icon.id].transform[4]).toBeCloseTo(12 + 20 / zoom, 4)
    expect(editor.state.hover).toBe(icon.id)
    expect(hover()).toBeNull()
    expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()

    // Undo restores the icon and drops any canvas-owned hover until the next hit.
    await act(async () => editor.undo())
    await flushFrames()
    await settleHoverRefresh()
    expect(editor.state.doc.nodes[icon.id].transform[4]).toBeCloseTo(12, 6)
    expect(editor.state.selection).toEqual([icon.id])
    expect(hover()).toBeNull()

    // Moving off the selection clears the guard and highlights the real target.
    const iconCenter = { x: 807 + 12 + 8, y: 37 + 12 + 8 }
    const otherCenter = { x: 850 + 4, y: 40 + 4 }
    await act(async () => {
      pointer('pointermove', 500 + (otherCenter.x - iconCenter.x) * zoom, 400 + (otherCenter.y - iconCenter.y) * zoom)
    })
    await flushFrames()
    expect(editor.state.hover).toBe(other.id)
    expect(hover()?.getAttribute('data-node-id')).toBe(other.id)
  })

  test('locked layer renders read-only selection chrome without transform handles at zoom=64 in Figma mode', async () => {
    const lockedBox = node('rectangle', 10, 10, 80, 60)
    lockedBox.locked = true
    await mountCanvas([lockedBox], [lockedBox.id], { x: -400, y: -400, zoom: 64 })
    await act(async () => editor.select([lockedBox.id]))
    await flushFrames()

    const screenChrome = mount.querySelector('.selection-screen-chrome')
    expect(screenChrome?.getAttribute('data-selection-locked')).toBe('true')
    // Figma locked layers show a read-only outline with no active resize handles (#7162).
    expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()
  })
})
