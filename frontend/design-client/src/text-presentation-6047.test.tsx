// @vitest-environment jsdom
import { canvasActions } from './canvas-action-diagnostics'
// Actual mounted Canvas/event propagation + Editor/WASM. The render-device
// boundary alone is replaced. Deterministic 60 Hz delivery does not claim
// browser/GPU FPS, compositor latency, or pixel quality.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { PageList } from './PageList'
import { Editor } from './engine'
import { blank, node, uid, type DesignNode, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { readFileSync } from 'node:fs'
import { shortcutPreference } from './shortcut-preference'

const presentationControl = vi.hoisted(() => ({ hold: false, lastDocument: undefined as DesignDocument | undefined, preview: false }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    presentationControl.preview=!!props.interactionPreview
    useLayoutEffect(() => {
      if (presentationControl.hold) return
      presentationControl.lastDocument = props.document
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false, computeBackend:'cpu' })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  presentationControl.hold = false; presentationControl.lastDocument = undefined; presentationControl.preview=false
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true,devicePixelRatio:1})
  installTestGlobals({CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) }})
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  installTestGlobals({ResizeObserver:class { observe() {} disconnect() {} }})
  frames = new Map(); frameId = 0
  installTestGlobals({requestAnimationFrame:(fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId }})
  installTestGlobals({cancelAnimationFrame:(id: number) => frames.delete(id)})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear(); interfacePreference.reset();interfacePreference.set({uiMode:'figma',locale:'en'}); shortcutPreference.set('sketch-like')
  Object.assign(window, { coreDesktop: { renderDiagnostics: true, renderDiagnosticsDetail: true } })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); canvasActions(editor).close(); editor.dispose(); dom.window.close()
  interfacePreference.reset();vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors.filter(e=>!String(e[0]).includes('act('))).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), otherRoots: string[] = [], withPages = false) {
  const doc = blank('Canvas event batching'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  doc.id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; doc.pages[0].id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  doc.pages.push({ ...doc.pages[0], id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: 'Empty page', children: [] })
  if (otherRoots.length) doc.pages.push({ ...doc.pages[0], id: uid(), name: 'Other page', children: otherRoots })
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<><Canvas editor={editor} />{withPages && <PageList editor={editor} onRename={() => {}} />}</>); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}

async function flushFrames(at = 0) {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(at) } })
}


for(const mode of ['figma','sketch'] as const)test(`point text in ${mode} settles and commits after real keyboard input (CPU presentation boundary)`,async()=>{
 interfacePreference.set({uiMode:mode,locale:'en'});
 await render([]);await act(async()=>editor.set({tool:'text'}));await act(async()=>pointer('pointerdown',100,100));await act(async()=>pointer('pointerup',100,100));await flushFrames();
 const field=mount.querySelector<HTMLTextAreaElement>('[data-canvas-text-editor]');expect(field).toBeTruthy();const set=Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value')?.set;expect(set).toBeTruthy();
 for(const value of ['Hello','Hello Figma','Hello Figma UI3'])await act(async()=>{set?.call(field,value);field?.dispatchEvent(new Event('input',{bubbles:true}));field?.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>{await new Promise(r=>setTimeout(r,240))});for(let i=0;i<4;i++)await flushFrames(i*16);
 const d=presentationControl.lastDocument;expect(d).toBeTruthy();const n=Object.values(d?.nodes??{}).find(n=>n.kind==='text');const live=mount.querySelector('[data-testid="canvas-selection-size"]')?.textContent;const overlay=mount.querySelector('[data-testid="canvas-edit-preview"]')?.getAttribute('data-active');console.log('TEXT6047',JSON.stringify({value:field?.value,text:n?.text,width:n?.width,preview:presentationControl.preview,overlay,selectionSize:live,authoredText:Object.values(editor.state.doc.nodes).find(n=>n.kind==='text')?.text}));expect(n?.text).toBe('Hello Figma UI3');expect(presentationControl.preview).toBe(false);expect(overlay).not.toBe('true');if(mode==='figma')expect(live).toBe('88.24 × 17');expect(Object.values(editor.state.doc.nodes).find(n=>n.kind==='text')?.text).toBe('');
 const font=readFileSync('public/fonts/NotoSansSC.ttf');const pixels=(document:DesignDocument)=>{const w=new VectorEngine();try{w.load_font(font);w.load_document(JSON.stringify(document));return w.render_rgba(JSON.stringify({pageId:document.pages[0].id,width:240,height:160,view:{x:0,y:0,zoom:1},grid:false,transparent:true,rasterProfile:'analytic'}))}finally{w.free()}};
 const draft=pixels(d!);let visible=0;for(let i=3;i<draft.length;i+=4)if(draft[i])visible++;console.log('TEXT6047_CPU',JSON.stringify({mode,visible}));expect(visible).toBeGreaterThan(0);
 await act(async()=>field?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));await act(async()=>{await new Promise(r=>setTimeout(r,240))});for(let i=0;i<4;i++)await flushFrames(i*16);
 expect(mount.querySelector('[data-canvas-text-editor]')).toBeNull();const committed=Object.values(editor.authoredDocument.nodes).find(n=>n.kind==='text');expect(committed?.text).toBe('Hello Figma UI3');expect(pixels(editor.authoredDocument)).toEqual(draft);
 await act(async()=>editor.undo());expect(Object.values(editor.authoredDocument.nodes).find(n=>n.kind==='text')?.text).not.toBe('Hello Figma UI3');
},20000)
