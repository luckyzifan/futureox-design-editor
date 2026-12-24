// Actual mounted Canvas/event propagation + Editor/WASM. Only the render-device
// boundary is replaced; no native browser, GPU, or pixel-quality claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, uid, stroke, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'
import { setPrototypeTab } from './prototype-chrome'
import { worldMatrix, apply } from './geometry'
import { dispatchEditorCommand } from './editor-commands'
import { sketchDefaultStyle } from './sketch-default-style'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

// React must detect DOM input event support before its module is evaluated.
// Match the existing real-text integration harness without suppressing errors.
const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map(); frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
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
  localStorage.clear(); shortcutPreference.set('sketch-like')
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); setPrototypeTab('design'); interfacePreference.reset(); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), otherRoots: string[] = []) {
  const doc = blank('Selection workflows'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  if (otherRoots.length) doc.pages.push({ ...doc.pages[0], id: uid(), name: 'Other page', children: otherRoots })
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}
function unchanged(doc: typeof editor.state.doc) {
  expect(editor.state.doc).toBe(doc); expect(editor.canUndo).toBe(false); expect(editor.canRedo).toBe(false)
}
const ordered = (values: string[]) => [...values].sort()



async function activate(command: Parameters<typeof dispatchEditorCommand>[1]) {
  host().focus(); await act(async () => { await dispatchEditorCommand(editor, command) })
}
async function clickPoint(x: number, y: number) {
  await act(async () => pointer('pointerdown', x, y))
  await act(async () => pointer('pointerup', x, y))
}
async function history(before: typeof editor.state.doc) {
  const after = editor.state.doc; expect(after).not.toEqual(before)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo()); expect(editor.state.doc).toEqual(after)
}

test('set-tool-pen: open path commits exact endpoints through Enter, one undo and redo', async () => {
  await render([]); const before = editor.state.doc
  await activate('set-tool-pen'); expect(editor.state.tool).toBe('pen')
  await clickPoint(100, 100); await clickPoint(200, 160)
  expect(editor.state.doc).toBe(before); expect(editor.canUndo).toBe(false)
  await act(async () => key('Enter'))
  expect(editor.state.doc.pages[0].children).toHaveLength(1)
  const n = editor.state.doc.nodes[editor.state.selection[0]]
  expect(n.kind).toBe('vector'); expect(n.network!.edges).toHaveLength(1)
  expect(n.network!.vertices.map(v => apply(worldMatrix(editor.state.doc, n.id), v))).toEqual([{ x: 100, y: 100 }, { x: 200, y: 160 }])
  expect(n.width).toBe(100); expect(n.height).toBe(60); expect(editor.state.tool).toBe('select')
  await history(before)
})
test('#6084 new Sketch open pen path uses the thin neutral border', async () => {
  interfacePreference.set({ uiMode: 'sketch' }); sketchDefaultStyle.clear()
  try {
    await render([]); await act(async () => key('v')); await clickPoint(100, 100); await clickPoint(200, 160); await act(async () => key('Enter'))
    const n = editor.state.doc.nodes[editor.state.selection[0]]
    expect(n.strokes[0]).toMatchObject({ width: 1, paint: { color: '#979797' } }); expect(n.fills).toEqual([])
    expect(n.network!.vertices.map(v => apply(worldMatrix(editor.state.doc, n.id), v))).toEqual([{x:100,y:100},{x:200,y:160}])
  } finally { await act(async()=>{ sketchDefaultStyle.clear(); interfacePreference.reset() }) }
})
test('#6084 explicit Sketch default style is respected and Figma fallback remains unchanged', async () => {
  interfacePreference.set({ uiMode: 'sketch' }); sketchDefaultStyle.clear()
  try {
    const style = node('line', 0, 0, 10, 1); style.strokes = [stroke('#aabbcc', 3)]; expect(sketchDefaultStyle.capture(style)).toBe(true)
    await render([]); await activate('set-tool-pen'); await clickPoint(100,100); await clickPoint(200,160); await act(async () => key('Enter'))
    const custom = editor.state.doc.nodes[editor.state.selection[0]]; expect(custom.strokes[0]).toMatchObject({ width: 3, paint: { color: '#aabbcc' } }); expect(custom.fills).toEqual([])
    await act(async()=>interfacePreference.set({uiMode:'figma'})); expect(editor.state.doc.nodes[custom.id].strokes[0]).toMatchObject({width:3,paint:{color:'#aabbcc'}})
    await act(async()=>{ editor.load(blank('Figma pen test')); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false }) }); await activate('set-tool-pen'); expect(editor.state.tool).toBe('pen'); await clickPoint(300,100); await clickPoint(400,160); await act(async()=>key('Enter'))
    const figma=editor.state.doc.nodes[editor.state.doc.pages[0].children[0]]; expect(figma.strokes[0]).toMatchObject({width:2,paint:{color:'#303344'}})
  } finally { await act(async()=>{ sketchDefaultStyle.clear(); interfacePreference.reset() }) }
})
test('#6082 Sketch Backspace removes only the latest uncommitted pen anchor', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  await render([]); const before = editor.state.doc
  await act(async () => key('v')); expect(editor.state.tool).toBe('pen')
  await clickPoint(100, 180); await clickPoint(150, 100); await clickPoint(200, 180)
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(3)
  await act(async () => key('Backspace'))
  expect(editor.state.tool).toBe('pen'); expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(2)
  unchanged(before)
  await clickPoint(230, 150); await act(async () => key('Enter'))
  expect(editor.state.doc.pages[0].children).toHaveLength(1)
  const n = editor.state.doc.nodes[editor.state.doc.pages[0].children[0]]
  expect(n.network!.vertices.map(v => apply(worldMatrix(editor.state.doc, n.id), v))).toEqual([{x:100,y:180},{x:150,y:100},{x:230,y:150}])
  await history(before)
  await act(async () => key('Backspace')); expect(editor.state.doc.pages[0].children).toHaveLength(0)
})
test('#6082 Sketch Backspace down to an empty draft still permits a new open path', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  await render([]); const before = editor.state.doc
  await activate('set-tool-pen'); await clickPoint(100, 100)
  await act(async () => key('Backspace')); expect(editor.state.tool).toBe('pen')
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(0); unchanged(before)
  await clickPoint(200, 100); await clickPoint(260, 160); await act(async () => key('Enter'))
  const n = editor.state.doc.nodes[editor.state.doc.pages[0].children[0]]
  expect(n.network!.vertices.map(v => apply(worldMatrix(editor.state.doc, n.id), v))).toEqual([{x:200,y:100},{x:260,y:160}]); await history(before)
})
test('set-tool-pen: Escape keeps the open path selected in vector edit and stays on the pen', async () => {
  interfacePreference.reset()
  await render([]); const before = editor.state.doc
  await activate('set-tool-pen'); await clickPoint(100, 100); await clickPoint(200, 160)
  await act(async () => key('Escape'))
  expect(editor.state.tool).toBe('pen'); expect(editor.state.vectorEditLatched).toBe(true)
  expect(editor.state.doc.pages[0].children).toHaveLength(1)
  const id = editor.state.doc.pages[0].children[0]
  expect(editor.state.selection).toEqual([id])
  const n = editor.state.doc.nodes[id]
  expect(n.network!.edges).toHaveLength(1); expect(n.fills).toEqual([])
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(0)
  expect(mount.querySelectorAll('[data-testid="vector-anchor"]')).toHaveLength(2)
  expect(mount.querySelector('[data-testid="vector-edit-toolbar"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="vector-network-stats"]')?.textContent).toContain('2 点 · 1 边')
  await history(before)
})
test('#6074 Figma pen: first Escape finishes an open 3-point path with selection and vector toolbar; second Escape returns to select', async () => {
  interfacePreference.reset(); shortcutPreference.set('figma-like')
  await render([]); const before = editor.state.doc
  await activate('set-tool-pen')
  await clickPoint(100, 100); await clickPoint(180, 100); await clickPoint(140, 170)
  expect(editor.state.doc).toBe(before); expect(editor.state.selection).toEqual([])
  await act(async () => key('Escape'))
  expect(editor.state.tool).toBe('pen')
  expect(editor.state.vectorEditLatched).toBe(true)
  expect(editor.state.doc.pages[0].children).toHaveLength(1)
  const id = editor.state.selection[0]
  expect(editor.state.selection).toEqual([id])
  const n = editor.state.doc.nodes[id]
  expect(n.kind).toBe('vector')
  expect(n.network!.vertices).toHaveLength(3)
  expect(n.network!.edges).toHaveLength(2)
  expect(mount.querySelector('[data-testid="pen-hint"]')).toBeNull()
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(0)
  expect(mount.querySelectorAll('[data-testid="vector-anchor"]')).toHaveLength(3)
  const bar = mount.querySelector('[data-testid="vector-edit-toolbar"]')
  expect(bar).not.toBeNull()
  expect(bar!.getAttribute('data-ui-mode')).toBe('figma')
  expect(mount.querySelector('[data-testid="vector-network-stats"]')?.textContent).toContain('3 点 · 2 边')
  expect(mount.querySelector('[data-testid="vector-edit-pen"]')?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => key('Escape'))
  expect(editor.state.tool).toBe('select')
  expect(editor.state.vectorEditLatched).toBe(false)
  expect(mount.querySelector('[data-testid="vector-edit-toolbar"]')).toBeNull()
  expect(mount.querySelectorAll('[data-testid="vector-anchor"]')).toHaveLength(0)
  await history(before)
})
test('set-tool-pen: one point and Escape discards the draft and returns to select', async () => {
  await render([]); const before = editor.state.doc
  await activate('set-tool-pen'); await clickPoint(40, 40)
  await act(async () => key('Escape')); unchanged(before); expect(editor.state.tool).toBe('select')
})
test('set-tool-pen: Shift snaps to 45 degrees, Option breaks the mirror, and Figma closing keeps only the stroke', async () => {
  await render([])
  await activate('set-tool-pen')
  await clickPoint(100, 100)
  await act(async () => pointer('pointerdown', 160, 130, { shiftKey: true }))
  await act(async () => pointer('pointerup', 160, 130, { shiftKey: true }))
  await act(async () => key('Enter'))
  const angled = editor.state.doc.nodes[editor.state.selection[0]]
  const end = apply(worldMatrix(editor.state.doc, angled.id), angled.network!.vertices[1])
  const length = Math.hypot(60, 30)
  expect(end.x).toBeCloseTo(100 + length * Math.SQRT1_2, 4)
  expect(end.y).toBeCloseTo(100 + length * Math.SQRT1_2, 4)
  await act(async () => editor.undo())
  await activate('set-tool-pen')
  await act(async () => pointer('pointerdown', 100, 100))
  await act(async () => pointer('pointermove', 100, 140))
  await act(async () => pointer('pointerup', 100, 140))
  await act(async () => pointer('pointerdown', 220, 100, { altKey: true }))
  await act(async () => pointer('pointermove', 260, 70, { altKey: true }))
  await act(async () => pointer('pointerup', 260, 70, { altKey: true }))
  await act(async () => key('Enter'))
  const curved = editor.state.doc.nodes[editor.state.selection[0]]
  expect(curved.network!.edges[0].c1).toBeDefined()
  expect(curved.network!.edges[0].c2).toBeUndefined()
  await act(async () => editor.undo())
  await activate('set-tool-pen')
  await clickPoint(100, 100); await clickPoint(180, 100); await clickPoint(140, 170); await clickPoint(100, 100)
  expect(editor.state.tool).toBe('vector')
  const closed = editor.state.doc.nodes[editor.state.selection[0]]
  expect(closed.network!.edges).toHaveLength(3)
  expect(closed.fills.filter(fill => fill.visible)).toHaveLength(0)
  expect(closed.strokes.filter(item => item.visible && item.width > 0)).toHaveLength(1)
})
test('#3041 a closed Sketch pen path keeps its stroke and adds no fill', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  try {
    await render([])
    await activate('set-tool-pen')
    await clickPoint(100, 100); await clickPoint(180, 100); await clickPoint(140, 170); await clickPoint(100, 100)
    await act(async () => key('Enter'))
    const closed = editor.state.doc.nodes[editor.state.selection[0]]
    expect(closed.network!.edges).toHaveLength(3)
    expect(closed.fills.filter(fill => fill.visible)).toHaveLength(0)
    expect(closed.strokes.filter(item => item.visible && item.width > 0)).toHaveLength(1)
  } finally {
    await act(async () => { interfacePreference.reset() })
  }
})

test('set-tool-pen: clicking the starting anchor closes, commits, keeps Figma vector edit, and subsequent clicks never append (#2291)', async () => {
  interfacePreference.reset()
  await render([])
  await activate('set-tool-pen')
  await clickPoint(100, 100); await clickPoint(180, 100); await clickPoint(140, 170); await clickPoint(100, 100)
  expect(editor.state.tool).toBe('vector')
  expect(editor.state.vectorEditLatched).toBe(true)
  expect(editor.state.selection).toHaveLength(1)
  expect(mount.querySelector('[data-testid="pen-hint"]')).toBeNull()
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(0)
  expect(mount.querySelector('[data-testid="vector-edit-toolbar"]')).not.toBeNull()
  const closed = editor.state.doc.nodes[editor.state.selection[0]]
  expect(closed.network!.vertices).toHaveLength(3)
  expect(closed.network!.edges).toHaveLength(3)
  expect(closed.fills.filter(fill => fill.visible)).toHaveLength(0)
  expect(closed.strokes.filter(item => item.visible && item.width > 0)).toHaveLength(1)
  // Clicking elsewhere after closing must never append points to the closed vector.
  await clickPoint(300, 300); await clickPoint(360, 340)
  expect(editor.state.doc.nodes[closed.id].network!.vertices).toHaveLength(3)
  expect(editor.state.doc.nodes[closed.id].network!.edges).toHaveLength(3)
  // Re-activating pen starts a separate new path instead of modifying the closed vector.
  await activate('set-tool-pen')
  await clickPoint(300, 300); await clickPoint(380, 340)
  await act(async () => key('Enter'))
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  expect(editor.state.doc.nodes[closed.id].network!.vertices).toHaveLength(3)
  expect(editor.state.doc.nodes[closed.id].network!.edges).toHaveLength(3)
})
test('set-tool-pen: dragging the closing anchor shapes the closing curve and commits cleanly on release (#2291)', async () => {
  interfacePreference.reset()
  await render([])
  await activate('set-tool-pen')
  await clickPoint(100, 100); await clickPoint(180, 100); await clickPoint(140, 170)
  await act(async () => pointer('pointerdown', 100, 100))
  expect(mount.querySelector('[data-testid="pen-hint"]')?.getAttribute('data-pen-closed')).toBe('true')
  await act(async () => pointer('pointermove', 70, 70))
  await act(async () => pointer('pointerup', 70, 70))
  expect(editor.state.tool).toBe('vector')
  expect(editor.state.selection).toHaveLength(1)
  expect(mount.querySelector('[data-testid="pen-hint"]')).toBeNull()
  expect(mount.querySelector('[data-testid="vector-edit-toolbar"]')).not.toBeNull()
  const closed = editor.state.doc.nodes[editor.state.selection[0]]
  expect(closed.network!.edges).toHaveLength(3)
  expect(closed.network!.edges[2].c2).toBeDefined()
  expect(closed.fills.filter(fill => fill.visible)).toHaveLength(0)
  expect(closed.strokes.filter(item => item.visible && item.width > 0)).toHaveLength(1)
})
test('set-tool-pen: switching layout commits a held closed draft and leaves the pen tool', async () => {
  interfacePreference.reset()
  await render([])
  await activate('set-tool-pen')
  await clickPoint(100, 100); await clickPoint(180, 100); await clickPoint(140, 170)
  await act(async () => pointer('pointerdown', 100, 100))
  expect(editor.state.tool).toBe('pen')
  expect(mount.querySelector('[data-testid="pen-hint"]')).not.toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)) })
  expect(editor.state.tool).toBe('select')
  expect(editor.state.doc.pages[0].children).toHaveLength(1)
  expect(mount.querySelector('[data-testid="pen-hint"]')).toBeNull()
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => pointer('pointerup', 40, 40))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)) })
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(0)
  expect(editor.state.tool).toBe('select')
  await act(async () => { interfacePreference.reset() })
})
test('set-tool-pen: command-z drops the last point without a document edit', async () => {
  await render([]); const before = editor.state.doc
  await activate('set-tool-pen')
  await clickPoint(20, 20); await clickPoint(80, 20); await clickPoint(140, 40)
  await act(async () => key('z', { metaKey: true }))
  unchanged(before)
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(2)
  await act(async () => key('Enter'))
  expect(editor.state.doc.nodes[editor.state.selection[0]].network!.edges).toHaveLength(1)
})
test('set-tool-pen: an endpoint continues the selected vector and empty space starts a new one', async () => {
  const line = node('vector', 10, 10, 100, 1)
  line.fills = []
  line.network = { fillRule: 'evenodd', vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }], edges: [{ id: 'ab', from: 'a', to: 'b' }] }
  await render([line]); await act(async () => editor.select([line.id]))
  await activate('set-tool-pen')
  await clickPoint(400, 300); await clickPoint(460, 320)
  await act(async () => key('Enter'))
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  expect(editor.state.doc.nodes[line.id].network!.edges).toHaveLength(1)
  await act(async () => editor.select([line.id]))
  await activate('set-tool-pen')
  await clickPoint(110, 10); await clickPoint(110, 80)
  await act(async () => key('Enter'))
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  expect(editor.state.doc.nodes[line.id].network!.edges).toHaveLength(2)
})

test.each(['first','last'])('#6083 reenter and continue from %s endpoint',async(which)=>{
  interfacePreference.set({uiMode:'sketch'})
  try{
    await render([]); await act(async()=>key('v')); await clickPoint(100,200)
    await act(async()=>pointer('pointerdown',190,155));await act(async()=>pointer('pointermove',220,155));await act(async()=>pointer('pointerup',220,155))
    await clickPoint(280,200); await act(async()=>key('Enter'))
    const id=editor.state.selection[0], before=structuredClone(editor.state.doc.nodes[id]);expect(before.network!.vertices).toHaveLength(3);expect(before.network!.edges).toHaveLength(2);expect(before.network!.edges.some(e=>e.c1||e.c2)).toBe(true)
    await act(async()=> key('Enter')); expect(editor.state.tool).toBe('vector')
    const anchor=before.network!.vertices[which==='first'?0:2];const point=apply(worldMatrix(editor.state.doc,id),anchor)
    const target=mount.querySelector('[data-testid="vector-anchor"][data-vertex-id="'+anchor.id+'"]')!;expect(target).not.toBeNull()
    await act(async()=>pointer('pointerdown',point.x,point.y,{},target));await act(async()=>pointer('pointerup',point.x,point.y,{},target))
    expect(editor.state.editingVertex).toBe(anchor.id)
    const next={x:point.x+(which==='first'?-70:70),y:point.y+40}
    await act(async()=>pointer('pointermove',next.x,next.y));const hint=!!mount.querySelector('[data-testid="pen-overlay"]');expect(hint).toBe(true)
    await clickPoint(next.x,next.y);await act(async()=>key('Enter'))
    const after=editor.state.doc.nodes[id]
    expect(editor.state.doc.pages[0].children).toEqual([id]);expect(after.network!.vertices).toHaveLength(4);expect(after.network!.edges).toHaveLength(3)
    expect(after.strokes).toEqual(before.strokes);expect(after.width).toBe(250);expect(after.height).toBe(85)
    for(const old of before.network!.vertices){const now=after.network!.vertices.find(v=>v.id===old.id)!;expect(apply(worldMatrix(editor.state.doc,id),now)).toEqual(apply(before.transform,old))}
    const added=after.network!.edges.find(e=>!before.network!.edges.some(old=>old.id===e.id))!;expect(which==='first'?added.to:added.from).toBe(anchor.id)
    for(const old of before.network!.edges){const actual=after.network!.edges.find(e=>e.id===old.id)!;expect([actual.from,actual.to]).toEqual([old.from,old.to]);for(const prop of ['c1','c2'] as const)if(old[prop])expect(apply(worldMatrix(editor.state.doc,id),actual[prop]!)).toEqual(apply(before.transform,old[prop]!))}

    await act(async()=>editor.undo());expect(editor.state.doc.nodes[id]).toEqual(before)
  }finally{await act(async()=>interfacePreference.reset())}
})

test.each(['sketch','figma'] as const)('#6083 endpoint hover preserves %s point selection and does not author an edit', async mode => {
  interfacePreference.set({uiMode:mode})
  try {
    const n=node('vector',100,100,160,60);n.network={fillRule:'evenodd',vertices:[{id:'a',x:0,y:0},{id:'b',x:80,y:60},{id:'c',x:160,y:0}],edges:[{id:'ab',from:'a',to:'b'},{id:'bc',from:'b',to:'c'}]}
    await render([n]);await act(async()=>editor.select([n.id]));await act(async()=>key('Enter'));expect(editor.state.tool).toBe('vector')
    const before=editor.authoredDocument
    const target=mount.querySelector('[data-testid="vector-anchor"][data-vertex-id="a"]')!;expect(target).not.toBeNull()
    await act(async()=>pointer('pointerdown',100,100,{},target));await act(async()=>pointer('pointerup',100,100,{},target))
    expect(editor.state.editingVertex).toBe('a');expect(editor.state.tool).toBe('vector')
    await act(async()=>pointer('pointermove',40,60));expect(!!mount.querySelector('[data-testid="pen-overlay"]')).toBe(mode==='sketch')
    await act(async()=>key('Enter'));expect(editor.state.tool).toBe('select');expect(editor.authoredDocument).toBe(before);expect(editor.canUndo).toBe(false)
  }finally{await act(async()=>interfacePreference.reset())}
})
test('#6083 Sketch interior, closed and dragged points never arm endpoint continuation',async()=>{
  interfacePreference.set({uiMode:'sketch'})
  try{
    const n=node('vector',100,100,160,60);n.network={fillRule:'evenodd',vertices:[{id:'a',x:0,y:0},{id:'b',x:80,y:60},{id:'c',x:160,y:0}],edges:[{id:'ab',from:'a',to:'b'},{id:'bc',from:'b',to:'c'}]}
    await render([n]);await act(async()=>editor.select([n.id]));await act(async()=>key('Enter'))
    const press=(id:string,x:number,y:number)=>pointer('pointerdown',x,y,{},mount.querySelector('[data-testid="vector-anchor"][data-vertex-id="'+id+'"]')!)
    await act(async()=>press('b',180,160));await act(async()=>pointer('pointerup',180,160));await act(async()=>pointer('pointermove',180,210));expect(mount.querySelector('[data-testid="pen-overlay"]')).toBeNull()
    await act(async()=>press('a',100,100));await act(async()=>pointer('pointermove',90,90));await act(async()=>pointer('pointerup',90,90));expect(editor.state.tool).toBe('vector');expect(mount.querySelector('[data-testid="pen-overlay"]')).toBeNull()
    await act(async()=>editor.undo());await act(async()=>editor.update([n.id],layer=>{layer.network!.edges.push({id:'ca',from:'c',to:'a'})},'close'))
    await act(async()=>editor.set({tool:'vector',editingVertex:null,editingVertices:[]}));await act(async()=>press('a',100,100));await act(async()=>pointer('pointerup',100,100));await act(async()=>pointer('pointermove',40,60));expect(mount.querySelector('[data-testid="pen-overlay"]')).toBeNull()
  }finally{await act(async()=>interfacePreference.reset())}
})


test('#6083 prepend preserves directional stroke markers, native point radii, and one undo',async()=>{
  interfacePreference.set({uiMode:'sketch'})
  try{
    const n=node('vector',100,100,160,60);n.network={fillRule:'evenodd',vertices:[{id:'a',x:0,y:0},{id:'b',x:80,y:60},{id:'c',x:160,y:0}],edges:[{id:'ab',from:'a',to:'b'},{id:'bc',from:'b',to:'c'}]}
    await render([n]);await act(async()=>editor.change('native style',d=>{d.schemaVersion=14;d.nodes[n.id].strokes=[{...stroke('#334455',3),startMarker:'circle',endMarker:'triangle'}];setSketchNodeBinding(d,d.nodes[n.id],'sketchPointCornerRadii',JSON.stringify([0,8,0]))}))
    await act(async()=>editor.select([n.id]));await act(async()=>key('Enter'));const before=editor.authoredDocument;expect(readSketchNodeBinding(before,before.nodes[n.id],'sketchPointCornerRadii')).toBe('[0,8,0]')
    const target=mount.querySelector('[data-testid="vector-anchor"][data-vertex-id="a"]')!; await act(async()=>pointer('pointerdown',100,100,{},target));await act(async()=>pointer('pointerup',100,100,{},target))
    await act(async()=>pointer('pointermove',30,140));await clickPoint(30,140);await act(async()=>key('Enter'))
    const after=editor.authoredDocument;expect(after.nodes[n.id].strokes).toEqual(before.nodes[n.id].strokes);expect(after.nodes[n.id].network!.vertices.slice(1).map(v=>v.id)).toEqual(['a','b','c'])
    expect(readSketchNodeBinding(after,after.nodes[n.id],'sketchPointCornerRadii')).toBe('[0,0,8,0]')
    await act(async()=>editor.undo());expect(editor.authoredDocument).toBe(before)
  }finally{await act(async()=>interfacePreference.reset())}
})
test('#6083 undoing the only resumed draft point and committing is a document no-op',async()=>{
  interfacePreference.set({uiMode:'sketch'})
  try{
    const n=node('vector',100,100,160,60);n.network={fillRule:'evenodd',vertices:[{id:'a',x:0,y:0},{id:'b',x:80,y:60},{id:'c',x:160,y:0}],edges:[{id:'ab',from:'a',to:'b'},{id:'bc',from:'b',to:'c'}]}
    await render([n]);await act(async()=>editor.select([n.id]));await act(async()=>key('Enter'));const before=editor.authoredDocument
    const target=mount.querySelector('[data-testid="vector-anchor"][data-vertex-id="c"]')!;await act(async()=>pointer('pointerdown',260,100,{},target));await act(async()=>pointer('pointerup',260,100,{},target))
    await clickPoint(330,140);expect(editor.state.tool).toBe('pen')
    await act(async()=>key('z',{metaKey:true}));await act(async()=>key('Enter'))
    expect(editor.authoredDocument).toBe(before);expect(editor.canUndo).toBe(false)
  }finally{await act(async()=>interfacePreference.reset())}
})
test('set-tool-eraser: a brush cuts a stroked line in one undo and cancel restores it', async () => {
  const line = node('line', 100, 100, 100, 100); line.fills = []; line.strokes = [stroke()]
  const locked = node('line', 300, 100, 100, 100); locked.fills = []; locked.strokes = [stroke()]; locked.locked = true
  const filled = node('rectangle', 500, 100, 100, 100)
  await render([line, locked, filled]); const before = editor.state.doc
  await activate('set-tool-eraser'); expect(editor.state.tool).toBe('eraser')
  await act(async () => pointer('pointerdown', 140, 140)); await act(async () => pointer('pointermove', 150, 150))
  await act(async () => pointer('pointercancel', 150, 150)); unchanged(before)
  await act(async () => pointer('pointerdown', 140, 140)); await act(async () => pointer('pointerup', 150, 150))
  const cut = editor.state.doc.nodes[line.id]
  expect(cut.kind).toBe('vector'); expect(cut.network!.edges.length).toBeGreaterThan(1)
  const world = cut.network!.vertices.map(vertex => apply(worldMatrix(editor.state.doc, line.id), vertex))
  expect(world).toContainEqual({ x: 100, y: 100 }); expect(world).toContainEqual({ x: 200, y: 200 })
  expect(editor.state.doc.nodes[locked.id]).toEqual(before.nodes[locked.id])
  expect(editor.state.doc.nodes[filled.id]).toEqual(before.nodes[filled.id])
  await history(before)
})
test('set-tool-eraser: locked strokes are skipped and a filled shape subtracts the brush once', async () => {
  const locked = node('line', 100, 100, 100, 100); locked.fills = []; locked.strokes = [stroke()]; locked.locked = true
  const filled = node('rectangle', 300, 100, 100, 100)
  await render([locked, filled]); const before = editor.state.doc
  await activate('set-tool-eraser'); await clickPoint(150, 150)
  expect(editor.state.doc.nodes[locked.id]).toEqual(before.nodes[locked.id]); expect(editor.canUndo).toBe(false)
  await clickPoint(350, 150)
  expect(editor.state.doc.nodes[locked.id]).toEqual(before.nodes[locked.id])
  const shape = editor.state.doc.nodes[filled.id]
  expect(shape.kind).toBe('vector')
  expect(shape.fills[0].color).toBe(before.nodes[filled.id].fills[0].color)
  expect(shape.network!.vertices.length).toBeGreaterThan(4)
  await history(before)
})

test('prototype link head zooms to the destination and PageDown switches pages', async () => {
  const a = node('frame', 40, 40, 200, 160), b = node('frame', 520, 40, 180, 140)
  await render([a, b]); const first = editor.state.page
  await act(async () => { editor.change('原型连线', d => { d.prototype = { interactions: { [a.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id }] }] } } }) })
  shortcutPreference.set('figma-like')
  await act(async () => { setPrototypeTab('prototype'); for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(mount.querySelector('[data-testid="prototype-link"]')).not.toBeNull()
  await clickPoint(520, 110)
  expect(editor.state.selection).toEqual([b.id]); expect(editor.state.view.zoom).toBeGreaterThan(1)
  await act(async () => { editor.addPage() }); expect(editor.state.page).not.toBe(first)
  await act(async () => key('PageUp', { code: 'PageUp' }))
  expect(editor.state.page).toBe(first)
})

test('set-tool-paint-bucket: selected closed outline receives an explicit filled face with one undo and redo', async () => {
  const outline = node('rectangle', 100, 100, 120, 80); outline.fills = []; outline.strokes = [stroke()]
  await render([outline]); await act(async () => editor.select([outline.id])); const before = editor.state.doc
  await activate('set-tool-paint-bucket'); expect(editor.state.tool).toBe('paint-bucket')
  // Bucket deliberately uses the selected target, then native local-region hit testing.
  await clickPoint(160, 140)
  const n = editor.state.doc.nodes[outline.id]
  expect(n.network).toBeDefined(); expect(n.network!.filledFaces!.length).toBeGreaterThan(0)
  expect(n.fills.some(p => p.visible && p.color === editor.state.pencil.color)).toBe(true)
  expect(n.transform).toEqual(before.nodes[outline.id].transform)
  expect(n.strokes).toEqual(before.nodes[outline.id].strokes)
  await history(before)
})

test('set-tool-scale: actual corner handle preserves opposite anchor, native local content, cancel and one history step', async () => {
  const n = node('rectangle', 100, 100, 100, 80); n.strokes = [stroke()]
  await render([n]); await act(async () => editor.select([n.id])); const before = editor.state.doc
  await activate('set-tool-scale'); expect(editor.state.tool).toBe('scale')
  const corner = () => { const el = mount.querySelector('[data-testid="resize-2"]'); expect(el).not.toBeNull(); return el! }
  await act(async () => pointer('pointerdown', 200, 180, {}, corner()))
  await act(async () => pointer('pointermove', 250, 220)); await act(async () => key('Escape')); unchanged(before)
  await activate('set-tool-scale'); expect(editor.state.tool).toBe('scale')
  await act(async () => pointer('pointerdown', 200, 180, {}, corner()))
  await act(async () => pointer('pointerup', 300, 260))
  const result = editor.state.doc.nodes[n.id]
  expect(result.transform).toEqual([1, 0, 0, 1, 100, 100])
  expect(result.width).toBe(200); expect(result.height).toBe(160)
  expect(result.strokes).toEqual([{ ...before.nodes[n.id].strokes[0], width: before.nodes[n.id].strokes[0].width * 2 }])
  expect(apply(worldMatrix(editor.state.doc, n.id), { x: 0, y: 0 })).toEqual({ x: 100, y: 100 })
  await history(before)
})
