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


function widthFixture(which:'ancestor'|'self'|'instance'|'ordinary',profile=false){
 const doc=blank('Width'),outer=node('frame',80,80,240,180),child=node('rectangle',20,20,100,60)
 outer.fills=[];outer.children=[child.id];child.fills=[];child.strokes=[stroke('#ee3322',10)]
 if(profile)child.strokes[0].widthProfile=[{position:0,left:1,right:1},{position:0.5,left:1,right:1},{position:1,left:1,right:1}]
 doc.nodes[outer.id]=outer;doc.nodes[child.id]=child;doc.pages[0].children=[outer.id]
 if(which==='ancestor')outer.locked=true
 if(which==='self')child.locked=true
 if(which==='instance'){
  outer.component={variants:{},properties:{}};stampKeys(doc,outer.id)
  const instance=insertInstance(doc,outer.id,doc.pages[0].id,{x:350,y:80})
  const key=doc.nodes[child.id].componentKey!
  return {doc, id:child.id, source:child.id, instance, key}
 }
 return {doc,id:child.id,source:child.id, instance:undefined, key:undefined}
}
test.each(['ancestor','self','instance','ordinary'] as const)('#6537 Width stroke seed uses lock/instance policy: %s',which=>{
 const {doc,id:sourceId,instance,key}=widthFixture(which)
 editor.load(doc);const id=instance&&key?originNode(editor.state.doc,instance,key).id:sourceId;editor.select([id])
 const before=editor.authoredDocument,bytes=encodeDocumentBinary(before)
 const target=editor.state.doc.nodes[id];const p=apply(worldMatrix(editor.state.doc,id),{x:50,y:0})
 const drag=startCanvasWidthToolDrag({editor,p,screen:p,pointerId:7,capturedView:{x:0,y:0,zoom:1},selectionBox:{x:p.x,y:p.y,width:100,height:60},hitId:id})
 console.log('WIDTH_LOCK_6537',which,!!drag)
 if(which==='ordinary'){
  expect(drag).not.toBeNull()
  expect(editor.state.doc.nodes[id].strokes[0].widthProfile?.length).toBeGreaterThan(2)
  editor.commit();expect(editor.canUndo).toBe(true);editor.undo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
 }else{
  expect(drag).toBeNull()
  expect(editor.state.doc).toBe(before);expect(editor.canUndo).toBe(false)
  if(which==='instance'||which==='self')expect(prepareCanvasWidthStrokePick(target,{x:50,y:0},0,14)).toBeNull()
 }
})
test.each(['ancestor','self','instance','ordinary'] as const)('#6537 mounted width tool existing handles and press: %s',async which=>{
 const {doc,id:sourceId,instance,key}=widthFixture(which,true)
 editor.load(doc);const id=instance&&key?originNode(editor.state.doc,instance,key).id:sourceId;editor.set({view:{x:0,y:0,zoom:1},tool:'width',snap:false,snapPixels:false});editor.select([id])
 await act(async()=>{root.render(<Canvas editor={editor}/>);for(let i=0;i<8;i++)await Promise.resolve()});await flushFrames()
 const before=editor.authoredDocument,bytes=encodeDocumentBinary(before);const p=apply(worldMatrix(before,id),{x:50,y:0})
 const handles=mount.querySelectorAll('[data-testid^="width-"]')
 console.log('WIDTH_HANDLES_6537',which,handles.length)
 if(which==='ordinary'){
  expect(handles.length).toBeGreaterThan(0)
  const h=handles[0],x=Number(h.getAttribute('cx')),y=Number(h.getAttribute('cy'))
  await act(async()=>pointer('pointerdown',x,y,{buttons:1},h))
  await act(async()=>pointer('pointermove',x,y-15,{buttons:1}));await flushFrames()
  await act(async()=>pointer('pointerup',x,y-15,{buttons:0}));await flushFrames()
  expect(editor.authoredDocument.nodes[id].strokes[0].widthProfile).not.toEqual(before.nodes[id].strokes[0].widthProfile)
  await act(async()=>editor.undo());expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
 }else{
  expect(handles.length).toBe(0)
  await act(async()=>pointer('pointerdown',p.x,p.y,{buttons:1}));await act(async()=>pointer('pointermove',p.x,p.y-15,{buttons:1}));await flushFrames()
  await act(async()=>pointer('pointerup',p.x,p.y-15,{buttons:0}));await flushFrames()
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes);expect(editor.canUndo).toBe(false)
 }
})

test.each(['ancestor','instance','ordinary'] as const)('#6537 mounted uniform stroke press and drag: %s',async which=>{
 const {doc,id:sourceId,instance,key}=widthFixture(which)
 editor.load(doc);const id=instance&&key?originNode(editor.state.doc,instance,key).id:sourceId
 editor.set({view:{x:0,y:0,zoom:1},tool:'width',snap:false,snapPixels:false});editor.select([id])
 await act(async()=>{root.render(<Canvas editor={editor}/>);for(let i=0;i<8;i++)await Promise.resolve()});await flushFrames()
 const before=editor.authoredDocument,bytes=encodeDocumentBinary(before),p=apply(worldMatrix(before,id),{x:50,y:0})
 await act(async()=>pointer('pointerdown',p.x,p.y,{buttons:1}));await act(async()=>pointer('pointermove',p.x,p.y-15,{buttons:1}));await flushFrames()
 await act(async()=>pointer('pointerup',p.x,p.y-15,{buttons:0}));await flushFrames()
 console.log('WIDTH_DRAG_6537',which,editor.canUndo,editor.authoredDocument.nodes[id].strokes[0].widthProfile?.length||0)
 if(which==='ordinary'){
  expect(editor.authoredDocument.nodes[id].strokes[0].widthProfile?.length).toBeGreaterThan(2);expect(editor.canUndo).toBe(true)
  await act(async()=>editor.undo());expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
 }else{expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes);expect(editor.canUndo).toBe(false)}
})
