// @vitest-environment jsdom
// Issue #5885: Sketch scroll-area canvas viewport bounds/handles and
// single-trigger overlay overrides (backdrop, interaction, set as default).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { CanvasSceneAnnotationsSvg } from './CanvasSceneAnnotationsSvg'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { PrototypePlayer } from './PrototypePlayer'
import { interfacePreference } from './interface-preference'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import {
  effectiveSketchOverlay, hasSketchFlowOverlayOverrides, overlayAlignment, setSketchOverlay, sketchBackdrop,
  sketchFlowOverlay, sketchOverlay, writeSketchAlignment, writeSketchBackdrop, writeSketchOverlayInteraction,
} from './sketch-overlay'
import { sketchViewport, writeSketchViewport } from './sketch-prototype-viewport'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))
vi.mock('./TransparentOverlay', () => ({ TransparentOverlay: () => null }))

const editors: Editor[] = []
let root: Root, mount: HTMLDivElement

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchAppearance: 'light' })
  window.localStorage.clear()
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value() {} })
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => false })
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value() {} })
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} }),
  })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(ui: React.ReactElement) {
  await act(async () => { root.render(ui) })
  await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
}

function pointer(target: Element, type: string, x: number, y: number) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function setSelect(testId: string, value: string) {
  const trigger = mount.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!
  await act(async () => trigger.click())
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.dataset.value === value)
  expect(option).toBeDefined()
  await act(async () => option?.click())
}

function sketchAnnotationProps(editor: Editor) {
  const currentScene = new CanvasSceneSnapshots().currentScene(editor.state.doc, editor.state.page)
  return {
    uiMode: 'sketch' as const,
    hidePanChrome: false,
    hasSourceSurface: false,
    state: editor.canvasSnapshot(),
    panMarker: undefined,
    displayView: { x: 0, y: 0, zoom: 1 },
    zoom: 1,
    editor,
    size: { width: 800, height: 600 },
    paper: undefined,
    pixelGridPath: null,
    gpuOverlay: false,
    presentedGpuPixelGrid: false,
    presentationScopeMatches: true,
    sliceEntries: [],
    selection: new Set(editor.state.selection),
    hover: null,
    chromeScene: currentScene,
    currentScene,
    exactOverlayMatches: true,
    chromeDocument: editor.state.doc,
    componentSetEntries: [],
    componentSetSelection: false,
    chromeSelected: [],
    maskEntries: [],
    maskSelection: false,
    frameTitles: [],
    frameTitleEdit: null,
    frameTitleLabels: new Map(),
    locale: 'en' as const,
    selectionColor: '#595bff',
    spaceHeld: false,
    ownedDrag: null,
    utilityOverlay: null,
    utilityPins: null,
    cursor: null,
    widthNode: null,
    widthHandles: [],
    onStartWidth: () => {},
    solvedGridRectangles: [],
    layerPickerOnly: false,
    measurementTarget: null,
    dragRef: { current: null },
  }
}

test('Sketch scroll areas show viewport bounds and canvas handles resize only the viewport', async () => {
  const doc = blank('Scroll viewport canvas')
  doc.schemaVersion = 39
  const frame = node('frame', 40, 60, 300, 500)
  frame.prototypeOverflow = 'vertical'
  const other = node('frame', 400, 60, 200, 200)
  const child = node('rectangle', 0, 0, 300, 500)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [other.id]: other, [child.id]: child }
  doc.pages[0].children = [frame.id, other.id]
  writeSketchViewport(doc, frame.id, { name: 'Custom', width: 280, height: 360 })
  const editor = editorFor(doc)
  editor.select([frame.id])

  await render(<svg><CanvasSceneAnnotationsSvg {...sketchAnnotationProps(editor)} /></svg>)
  const viewport = mount.querySelector<SVGGElement>(`[data-testid="sketch-scroll-viewport"][data-node-id="${frame.id}"]`)
  expect(viewport).not.toBeNull()
  expect(viewport?.getAttribute('data-scroll-axis')).toBe('vertical')
  expect(viewport?.getAttribute('data-custom-viewport')).toBe('true')
  const outline = viewport?.querySelector<SVGRectElement>('[data-testid="sketch-scroll-viewport-outline"]')
  expect(outline?.getAttribute('width')).toBe('280')
  expect(outline?.getAttribute('height')).toBe('360')
  expect(mount.querySelector(`[data-testid="sketch-scroll-viewport"][data-node-id="${other.id}"]`)).toBeNull()

  await render(<CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible uiMode="sketch" />)
  const heightHandle = mount.querySelector<HTMLButtonElement>('[data-testid="sketch-scroll-viewport-handle-height"]')!
  expect(heightHandle).not.toBeNull()
  expect(heightHandle.getAttribute('aria-label')).toBe('Resize scroll viewport height')
  await act(async()=>{pointer(heightHandle,'pointerdown',100,100);pointer(heightHandle,'pointermove',100,125)})
  expect(mount.querySelector('[data-testid=sketch-scroll-viewport-hud]')).not.toBeNull()
  await act(async()=>{
    const lost=new window.Event('lostpointercapture',{bubbles:false})
    Object.defineProperty(lost,'pointerId',{value:7})
    heightHandle.dispatchEvent(lost)
  })
  expect(mount.querySelector('[data-testid=sketch-scroll-viewport-hud]')).toBeNull()
  await act(async()=>{heightHandle.dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowDown',shiftKey:true,bubbles:true}))})
  expect(sketchViewport(editor.state.doc,editor.state.doc.nodes[frame.id])?.height).toBe(370)
  await act(async()=>editor.undo())
  await act(async () => {
    pointer(heightHandle, 'pointerdown', 100, 100)
    pointer(heightHandle, 'pointermove', 100, 140)
    pointer(heightHandle, 'pointerup', 100, 140)
  })
  expect(sketchViewport(editor.state.doc, editor.state.doc.nodes[frame.id])).toEqual({ name: 'Custom', width: 280, height: 400 })
  expect(editor.state.doc.nodes[frame.id].height).toBe(500)

  const widthHandle = mount.querySelector<HTMLButtonElement>('[data-testid="sketch-scroll-viewport-handle-width"]')!
  const layer = mount.querySelector<HTMLElement>('.canvas-layout-handles')!
  await act(async () => {
    pointer(widthHandle, 'pointerdown', 100, 100)
    pointer(layer, 'pointermove', 130, 100)
    pointer(layer, 'pointerup', 130, 100)
  })
  expect(sketchViewport(editor.state.doc, editor.state.doc.nodes[frame.id])).toEqual({ name: 'Custom', width: 310, height: 400 })
  expect(editor.state.doc.nodes[frame.id].width).toBe(300)

  await act(async () => editor.undo())
  expect(sketchViewport(editor.state.doc, editor.state.doc.nodes[frame.id])).toEqual({ name: 'Custom', width: 280, height: 400 })
  expect(editor.state.doc.nodes[frame.id]).toMatchObject({ width: 300, height: 500, prototypeOverflow: 'vertical' })
  editor.setMutationRestriction('Viewer')
  await render(<CanvasLayoutHandles editor={editor} view={{x:0,y:0,zoom:1}} size={{width:800,height:600}} visible uiMode="sketch" />)
  expect(mount.querySelector('[data-testid=sketch-scroll-viewport-handles]')).toBeNull()
})

function overlayFixture() {
  const doc = blank('Sketch overlay overrides')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 320, 480); home.name = 'Home'
  const trigger = node('rectangle', 20, 20, 100, 40); trigger.name = 'Open'
  const overlay = node('frame', 360, 0, 200, 120); overlay.name = 'Sheet'
  home.children = [trigger.id]
  doc.nodes = { [home.id]: home, [trigger.id]: trigger, [overlay.id]: overlay }
  doc.pages[0].children = [home.id, overlay.id]
  setSketchOverlay(doc, overlay.id, 2)
  writeSketchBackdrop(doc, overlay, { enabled: false, color: '#112233', opacity: 0.5, blur: false })
  doc.prototype = {
    startNode: home.id,
    interactions: {
      [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
    },
  }
  return { doc, home, trigger, overlay }
}

test('single-trigger overlay options override backdrop and interaction and Set as Default promotes them', async () => {
  const { doc, trigger, overlay } = overlayFixture()
  const editor = editorFor(doc)
  editor.select([trigger.id])
  await render(<PendingEditContext.Provider value={editor}>
    <SketchOverlayOptions editor={editor} frame={editor.state.doc.nodes[overlay.id]} source={editor.state.doc.nodes[trigger.id]} english />
  </PendingEditContext.Provider>)
  expect(mount.querySelector('[data-testid="sketch-overlay-background"]')).not.toBeNull()
  const backdropSwitch = mount.querySelector<HTMLInputElement>('input[aria-label="Backdrop color"]')!
  expect(backdropSwitch.checked).toBe(false)
  await act(async () => { backdropSwitch.click() })
  await act(async () => { for (let i = 0; i < 2; i++) await Promise.resolve() })
  expect(sketchBackdrop(sketchOverlay(editor.state.doc, editor.state.doc.nodes[overlay.id])?.backdrop, editor.state.doc).enabled).toBe(false)
  expect(sketchBackdrop(sketchFlowOverlay(editor.state.doc, editor.state.doc.nodes[trigger.id])?.backdrop, editor.state.doc).enabled).toBe(true)
  expect(effectiveSketchOverlay(editor.state.doc, editor.state.doc.nodes[overlay.id], editor.state.doc.nodes[trigger.id])?.interaction).toBe(2)

  await setSelect('sketch-overlay-background', '1')
  expect(sketchOverlay(editor.state.doc, editor.state.doc.nodes[overlay.id])?.interaction).toBe(2)
  expect(sketchFlowOverlay(editor.state.doc, editor.state.doc.nodes[trigger.id])?.interaction).toBe(1)
  expect(effectiveSketchOverlay(editor.state.doc, editor.state.doc.nodes[overlay.id], editor.state.doc.nodes[trigger.id])?.interaction).toBe(1)

  await act(async () => {
    editor.change('Override alignment', draft => {
      writeSketchAlignment(draft, draft.nodes[overlay.id], draft.nodes[trigger.id], {
        layer: false, source: { x: 0.5, y: 0.5 }, overlay: { x: 0.5, y: 0.5 }, offset: { x: 12, y: -4 },
      })
    })
  })
  expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(editor.state.doc, editor.state.doc.nodes[trigger.id]))).toBe(true)

  await render(<SketchPrototypePopup editor={editor} armed={false} english close={() => {}} />)
  const openOptions = mount.querySelector<HTMLButtonElement>('[data-testid="overlay-link-options"]')!
  await act(async () => openOptions.click())
  expect(mount.querySelector('[data-testid="overlay-reset-overrides"]')).not.toBeNull()
  const setDefault = mount.querySelector<HTMLButtonElement>('[data-testid="overlay-set-default"]')!
  expect(setDefault.getAttribute('aria-label')).toBe('Set as Default')
  await act(async () => setDefault.click())
  const promoted = sketchOverlay(editor.state.doc, editor.state.doc.nodes[overlay.id])!
  expect(promoted.interaction).toBe(1)
  expect(sketchBackdrop(promoted.backdrop, editor.state.doc).enabled).toBe(true)
  expect(overlayAlignment(promoted.settings).offset).toEqual({ x: 12, y: -4 })
  expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(editor.state.doc, editor.state.doc.nodes[trigger.id]))).toBe(false)

  await act(async () => editor.undo())
  expect(sketchOverlay(editor.state.doc, editor.state.doc.nodes[overlay.id])?.interaction).toBe(2)
  expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(editor.state.doc, editor.state.doc.nodes[trigger.id]))).toBe(true)

  await render(<SketchPrototypePopup key="after-undo" editor={editor} armed={false} english close={() => {}} />)
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="overlay-link-options"]')!.click())
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="overlay-reset-overrides"]')!.click())
  expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(editor.state.doc, editor.state.doc.nodes[trigger.id]))).toBe(false)
  expect(sketchOverlay(editor.state.doc, editor.state.doc.nodes[overlay.id])?.interaction).toBe(2)
})

test('prototype player uses single-trigger backdrop and interaction overrides', async () => {
  const { doc, home, trigger, overlay } = overlayFixture()
  // Default: Allow All with no backdrop. Override this trigger to close outside with a dark backdrop.
  const changed = structuredClone(doc)
  const triggerNode = changed.nodes[trigger.id], overlayNode = changed.nodes[overlay.id]
  writeSketchBackdrop(changed, overlayNode, { enabled: true, color: '#224466', opacity: 0.5, blur: false }, triggerNode)
  writeSketchOverlayInteraction(changed, overlayNode, triggerNode, 1)
  await render(<PrototypePlayer document={changed} sketch startNode={home.id} onClose={() => {}} />)
  const hotspot = mount.querySelector<HTMLButtonElement>('.prototype-hotspot[aria-label="Open"]')!
  await act(async () => hotspot.click())
  const backdrop = mount.querySelector<HTMLElement>(`[data-prototype-overlay="${overlay.id}"]`)!
  expect(backdrop).not.toBeNull()
  expect(backdrop.getAttribute('data-overlay-close-outside')).toBe('true')
  expect(backdrop.style.pointerEvents).not.toBe('none')
  expect(backdrop.style.background).not.toBe('')
  expect(backdrop.style.background).not.toBe('transparent')
  await act(async () => backdrop.click())
  expect(mount.querySelector(`[data-prototype-overlay="${overlay.id}"]`)).toBeNull()
})

test('#7654 an editable source cannot edit a locked overlay',async()=>{
  const {doc,trigger,overlay}=overlayFixture()
  overlay.locked=true
  const editor=editorFor(doc)
  editor.select([trigger.id])
  const before=editor.authoredDocument
  await render(<PendingEditContext.Provider value={editor}>
    <SketchOverlayOptions editor={editor} frame={editor.state.doc.nodes[overlay.id]} source={editor.state.doc.nodes[trigger.id]} english />
  </PendingEditContext.Provider>)
  const toggle=mount.querySelector<HTMLInputElement>('input[aria-label="Backdrop color"]')
  expect(toggle?.disabled).toBe(true)
  await act(async()=>toggle?.click())
  expect(editor.authoredDocument).toBe(before)
})

test('#7654 hidden and orphaned variables do not leak into color choices',async()=>{
  const {emptySystem}=await import('./design-system')
  const {documentColorChoices}=await import('./sketch-find-color')
  const {doc}=overlayFixture()
  const system=emptySystem()
  doc.designSystem=system
  system.collections.local={name:'Local',defaultMode:'Default',modes:['Default']}
  const variable={kind:'color' as const,collection:'local',name:'Shown',values:{Default:'#aabbcc'}}
  system.variables.visible=variable
  system.variables.hidden={...variable,scopes:[]}
  system.variables.orphan={...variable,collection:'missing'}
  expect(documentColorChoices(doc).filter(choice=>choice.variable).map(choice=>choice.variable)).toEqual(['visible'])
})
