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
import { SpatialEffectRow } from './SpatialEffectsPanel'
import { Editor } from './engine'
import { blank, node, paint, uid, stroke, type DesignNode } from './model'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { startCanvasWidthToolDrag, prepareCanvasWidthStrokePick } from './width-tool-hit'
import { worldMatrix, apply } from './geometry'
import { stampKeys, insertInstance } from './components'
import { originNode } from './component-fixtures'
import { setFigmaDrawMode } from './figma-toolbelt'
import { encodeDocumentBinary } from './kernel/binfmt'
import { MAX_CANVAS_ZOOM, MIN_CANVAS_ZOOM } from './canvas-camera'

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
  dom.window.HTMLElement.prototype.attachEvent=()=>{};dom.window.HTMLElement.prototype.detachEvent=()=>{}
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); origError(...args) })
  localStorage.clear()
  applyInterfaceLayout('figma');setFigmaDrawMode(true)
  editor = new Editor(blank('human-ops'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose();setFigmaDrawMode(false)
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



async function setupSpatial(){
 const d=blank('3D angle'),n=node('rectangle',120,100,160,120);d.schemaVersion=24
 n.spatial={pose:{rotateX:0,rotateY:0,rotateZ:0,depth:0,origin:[.5,.5],visible:true,backfaceVisible:true}}
 d.nodes[n.id]=n;d.pages[0].children=[n.id];editor.load(d);editor.set({view:{x:0,y:0,zoom:1},snap:false,snapPixels:false});editor.select([n.id])
 const original=editor.authoredDocument.nodes[n.id]
 await act(async()=>root.render(<><Canvas editor={editor}/><SpatialEffectRow editor={editor} layer={original} kind="pose" open onOpen={()=>{}}/></>))
 await flushFrames();await flushFrames();return n.id
}
test.each([1,-1])('#6525 actual mounted canvas Z rotation follows %i direction beyond 180 and one undo',async(direction)=>{
 const id=await setupSpatial(),before=editor.authoredDocument
 const handle=mount.querySelector<SVGGElement>('[data-testid="spatial-rotate-z"]')!,origin=mount.querySelector<SVGGElement>('[data-testid="spatial-origin"]')!
 expect(handle).toBeTruthy();expect(origin).toBeTruthy()
 const x=Number(origin.dataset.anchorX),y=Number(origin.dataset.anchorY),hx=Number(handle.dataset.anchorX),hy=Number(handle.dataset.anchorY)
 const radius=Math.hypot(hx-x,hy-y),start=Math.atan2(hy-y,hx-x)
 await act(async()=>pointer('pointerdown',hx,hy,{},handle))
 for(const degrees of [30,60,90,120,150,170,190,210,270,330,360,390]){
  const angle=start+direction*degrees*Math.PI/180
  await act(async()=>pointer('pointermove',x+radius*Math.cos(angle),y+radius*Math.sin(angle),{buttons:1}))
  await flushFrames()
  expect(editor.state.doc.nodes[id].spatial?.pose?.rotateZ).toBeCloseTo(direction*degrees,3)
 }
 const angle=start+direction*390*Math.PI/180
 await act(async()=>pointer('pointerup',x+radius*Math.cos(angle),y+radius*Math.sin(angle)))
 expect(editor.authoredDocument.nodes[id].spatial?.pose?.rotateZ).toBeCloseTo(direction*390,3)
 await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})
test('#6525 committed inspector layer reads live pose preview and restores on cancellation',async()=>{
 const id=await setupSpatial(),before=editor.authoredDocument,field=mount.querySelector<HTMLInputElement>('input[aria-label="Z 旋转"]')!
 expect(field).toBeTruthy();expect(Number(field.value)).toBe(0);const panelBefore=editor.panelSnapshot().doc
 await act(async()=>{editor.begin('3D preview');editor.preview({[id]:{spatial:{pose:{...before.nodes[id].spatial!.pose!,rotateZ:210}}}})})
 expect(editor.panelSnapshot().doc).toBe(panelBefore);expect(editor.state.doc.nodes[id].spatial?.pose?.rotateZ).toBe(210);expect(Number(field.value)).toBe(210)
 await act(async()=>editor.cancel());expect(Number(field.value)).toBe(0);expect(editor.authoredDocument).toEqual(before)
})
