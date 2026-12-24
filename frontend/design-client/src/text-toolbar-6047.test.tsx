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



for(const mode of ['figma','sketch'] as const)test(`new plain text toolbar in ${mode}`,async()=>{
 interfacePreference.set({uiMode:mode,locale:'en'});await render([]);await act(async()=>editor.set({tool:'text'}));await act(async()=>pointer('pointerdown',100,100));await act(async()=>pointer('pointerup',100,100));await flushFrames();
 const field=mount.querySelector<HTMLTextAreaElement>('[data-canvas-text-editor]');expect(field).toBeTruthy();const bar=mount.querySelector<HTMLElement>('.rich-text-toolbar');const hidden=bar?.hidden||bar?.style.display==='none'||!bar;console.log('TOOLBAR6047',JSON.stringify({mode,hidden,selection:[field?.selectionStart,field?.selectionEnd],link:!!bar?.querySelector('input[type=url]'),controls:bar?.querySelectorAll('button,input,select').length}));expect(!!hidden).toBe(mode==='figma');
},20000)
for(const shortcut of ['official-mac','official-win','legacy'] as const)test(`Figma ${shortcut} link shortcut opens and commits only on demand`,async()=>{
 interfacePreference.set({uiMode:'figma',locale:'en'});Object.defineProperty(navigator,'platform',{configurable:true,value:shortcut==='official-win'?'Win32':'MacIntel'});await render([]);await act(async()=>editor.change('schema 4 link fixture',d=>{d.schemaVersion=4}));await act(async()=>editor.set({tool:'text'}));await act(async()=>pointer('pointerdown',100,100));await act(async()=>pointer('pointerup',100,100));await flushFrames();
 const field=mount.querySelector<HTMLTextAreaElement>('[data-canvas-text-editor]')!;const set=Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value')!.set!;await act(async()=>{set.call(field,'Link text');field.dispatchEvent(new Event('input',{bubbles:true}));field.setSelectionRange(0,4);field.dispatchEvent(new Event('select',{bubbles:true}))});
 await act(async()=>field.dispatchEvent(new KeyboardEvent('keydown',{key:shortcut.startsWith('official')?'U':'k',metaKey:shortcut!=='official-win',ctrlKey:shortcut==='official-win',shiftKey:shortcut.startsWith('official'),bubbles:true,cancelable:true})));await flushFrames();
 const link=mount.querySelector('.rich-text-toolbar input[type=url]')??mount.querySelector('.rich-text-toolbar input[placeholder="https://…"]')??mount.querySelector('input[aria-label="Text link"]');console.log('TOOLBAR6047_LINK',JSON.stringify({selected:[field.selectionStart,field.selectionEnd],focus:document.activeElement?.getAttribute('aria-label'),link:!!link,focused:link===document.activeElement}));expect(link).toBeTruthy();expect(document.activeElement).toBe(link);const linkValue=Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')?.set;expect(linkValue).toBeTruthy();await act(async()=>{linkValue?.call(link,'https://example.com');link?.dispatchEvent(new Event('input',{bubbles:true}))});await act(async()=>link?.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));expect(document.activeElement).toBe(field);
 await act(async()=>{field.setSelectionRange(9,9);field.dispatchEvent(new Event('select',{bubbles:true}));document.dispatchEvent(new Event('selectionchange',{bubbles:true}))});const bar=mount.querySelector<HTMLElement>('.rich-text-toolbar');expect(bar?.style.display).toBe('none');await act(async()=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));expect(mount.querySelector('[data-canvas-text-editor]')).toBeNull();const t=Object.values(editor.authoredDocument.nodes).find(n=>n.kind==='text');expect(t?.text).toBe('Link text');expect(t?.textRuns).toEqual(expect.arrayContaining([expect.objectContaining({start:0,end:4,link:'https://example.com'})]));
},20000)
