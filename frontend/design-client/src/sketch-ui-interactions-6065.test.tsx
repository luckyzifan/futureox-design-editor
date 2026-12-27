// Mounted UI interaction and CSS contracts for #6065. No real-GPU claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AlignmentControls, FlipControls } from './AlignmentControls'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { MixedNumberField } from './MixedNumberField'
import { NumberField } from './fields'
import { SketchWindowTools } from './SketchWindowTools'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { SketchFadeSection, defaultSketchFade } from './SketchFadeSection'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { SolidFillColorInput } from './ColorPickerPopover'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { interfacePreference, panelWidth } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { requestRotateCopies } from './sketch-rotate-copies'
import { frameChromeLabel, frameTitleRenameLabel } from './page-frame-chrome'
import { COMPONENT_SET_PURPLE } from './page-frame-chrome'
import { installDom, installTestGlobals } from './test-dom'

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
    'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  installTestGlobals({ PointerEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (frame: FrameRequestCallback) => { frame(0); return 1 }, cancelAnimationFrame: () => {} })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 900 })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: 'light' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function pointer(target: Element, type: string, x: number, y: number, extra: Record<string, unknown> = {}) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  Object.assign(event, { pointerId: 1, isPrimary: true, ...extra })
  return event
}

test('#6065 Sketch minimum panel widths keep the title-bar clusters unobstructed', () => {
  expect(panelWidth(100, 'left')).toBe(230)
  expect(panelWidth(100, 'right')).toBe(262)
  interfacePreference.set({ uiMode: 'figma' })
  expect(panelWidth(100, 'left')).toBe(208)
  expect(panelWidth(100, 'right')).toBe(240)
})

test('#6065 Sketch toolbar adapts its contextual group to selection and tool state', async () => {
  const doc = blank('Adaptive toolbar')
  const text = node('text', 0, 0, 120, 30)
  text.text = 'Title'
  const shape = node('rectangle', 160, 0, 80, 60)
  doc.nodes = { [text.id]: text, [shape.id]: shape }
  doc.pages[0].children = [text.id, shape.id]
  const editor = makeEditor(doc)
  const noop = () => {}
  await act(async () => root.render(<SketchWindowTools editor={editor} disabled={false} onPresets={noop} onImages={noop}
    onSystems={noop} onShapeBuilder={noop} onSection={noop} onEditText={noop} onPreview={noop} />))
  const toolbar = () => mount.querySelector<HTMLElement>('.sketch-window-tools')!
  expect(toolbar().dataset.sketchContext).toBe('idle')
  await act(async () => editor.select([text.id]))
  expect(toolbar().dataset.sketchContext).toBe('text')
  expect(toolbar().querySelector('[data-sketch-context-action="edit-text"]')).not.toBeNull()
  await act(async () => editor.select([shape.id]))
  expect(toolbar().dataset.sketchContext).toBe('layer')
  expect(toolbar().querySelector('[data-sketch-context-action="edit-layer"]')).not.toBeNull()
  await act(async () => editor.set({ tool: 'vector' }))
  expect(toolbar().dataset.sketchContext).toBe('vector')
  expect(toolbar().querySelector('[data-sketch-context-action="finish-vector"]')).not.toBeNull()
})

test('#6065 Option-clicking a flip control rotates 90 degrees and the inspector exposes both directions', async () => {
  const doc = blank('Option flip')
  doc.schemaVersion = 4
  const shape = node('rectangle', 10, 20, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><FlipControls editor={editor} /></PendingEditContext.Provider>))
  const flip = mount.querySelector<HTMLButtonElement>('button[aria-label="水平翻转"]')!
  await act(async () => flip.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, altKey: true })))
  expect(editor.undoLabel).toBe('逆时针旋转 90°')
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  expect(mount.querySelector('button[aria-label="逆时针旋转 90°"]')).not.toBeNull()
  expect(mount.querySelector('button[aria-label="顺时针旋转 90°"]')).not.toBeNull()
  await act(async () => interfacePreference.set({ uiMode: 'figma', locale: 'en' }))
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><AlignmentControls editor={editor} /></PendingEditContext.Provider>))
  expect(mount.querySelector('button[aria-label="Flip horizontal"]')).not.toBeNull()
})

test('#6065 converted prototype select is an in-app listbox and commits its choice', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch select integration')
  doc.schemaVersion = 38
  const home = node('frame', 0, 0, 320, 480)
  const source = node('rectangle', 20, 20, 80, 40)
  const target = node('frame', 360, 0, 320, 480)
  home.children = [source.id]
  doc.nodes = { [home.id]: home, [source.id]: source, [target.id]: target }
  doc.pages[0].children = [home.id, target.id]
  doc.prototype = { interactions: { [source.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }] } }
  const editor = makeEditor(doc)
  editor.select([source.id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}>
    <SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} floating />
  </PendingEditContext.Provider>))
  expect(mount.querySelector('select')).toBeNull()
  const openAs = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Open as"]')!
  expect(openAs).not.toBeNull()
  await act(async () => openAs.click())
  const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Open as"] [role="option"][data-value="overlay"]')!
  expect(option).not.toBeNull()
  await act(async () => option.click())
  expect(editor.state.doc.prototype?.interactions[source.id][0].actions[0]).toMatchObject({ kind: 'overlay', target: target.id })
})

test('#6065 Option-clicking a paint visibility switch deletes that row in one edit', async () => {
  const doc = blank('Quick delete')
  const shape = node('rectangle', 0, 0, 80, 60)
  shape.fills = [{ ...paint('#ff0000') }, { ...paint('#00ff00') }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  const visibility = mount.querySelector<HTMLInputElement>('input[role="switch"][aria-label="启用 填充 1"]')!
  expect(visibility).not.toBeNull()
  await act(async () => visibility.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, altKey: true })))
  expect(editor.authoredDocument.nodes[shape.id].fills).toHaveLength(1)
  expect(editor.authoredDocument.nodes[shape.id].fills[0].color).toBe('#00ff00')
  await act(async () => editor.undo())
  expect(editor.authoredDocument.nodes[shape.id].fills).toHaveLength(2)
})

test('#6065 Sketch sliders reset on double-click and mixed number labels scrub with a relative expression', async () => {
  const onChange = vi.fn()
  await act(async () => root.render(<NumberField label="不透明度 %" value={42} min={0} max={100}
    sliderLabel="不透明度滑块" sliderResetValue={100} onChange={onChange} />))
  const range = mount.querySelector<HTMLInputElement>('input[type="range"]')!
  await act(async () => range.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true })))
  expect(onChange).toHaveBeenLastCalledWith(100)
  const expression = vi.fn()
  await act(async () => root.render(<MixedNumberField label="X" unit="length" value={undefined} bases={[100, 50]}
    onExpression={expression} onChange={() => {}} />))
  const scrub = mount.querySelector<HTMLElement>('.mixed-field > span')!
  expect(scrub.classList.contains('number-scrub')).toBe(true)
  await act(async () => { scrub.dispatchEvent(pointer(scrub, 'pointerdown', 100, 10)) })
  await act(async () => { scrub.dispatchEvent(pointer(scrub, 'pointermove', 105, 10)) })
  expect(expression).toHaveBeenLastCalledWith('+=5')
  await act(async () => { scrub.dispatchEvent(pointer(scrub, 'pointerup', 105, 10)) })
})

test('#6065 Sketch floating panels drag and stay available across outside interaction', async () => {
  const doc = blank('Floating panels')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#123456' } }
  const shape = node('rectangle', 0, 0, 80, 60)
  shape.fills[0].color = '#123456'
  shape.sketchFade = defaultSketchFade()
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  const target = { kind: 'solid-fill' as const, nodeId: shape.id, fillId: shape.fills[0].id, fillIndex: 0 }
  await act(async () => root.render(<PendingEditContext.Provider value={editor}>
    <SolidFillColorInput target={target} value="#123456" label="颜色" kind="solid" />
  </PendingEditContext.Provider>))
  await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="颜色"]')!.click())
  const color = document.querySelector<HTMLElement>('.property-color-popover')!
  const beforeLeft = color.style.left
  const tabs = color.querySelector<HTMLElement>('[data-testid="sketch-color-popover-header"], .property-color-tabs')!
  await act(async () => { tabs.dispatchEvent(pointer(tabs, 'pointerdown', 100, 100)) })
  await act(async () => { tabs.dispatchEvent(pointer(tabs, 'pointermove', 140, 130)) })
  expect(color.style.left).not.toBe(beforeLeft)
  expect(color.dataset.panelOffsetX).toBe('40')
  await act(async () => {
    document.body.dispatchEvent(pointer(document.body, 'pointerdown', 10, 10))
  })
  expect(document.querySelector('.property-color-popover')).not.toBeNull()
  await act(async () => { tabs.dispatchEvent(pointer(tabs, 'pointerup', 140, 130)) })
  // Fade panel drag and outside-click persistence in Sketch mode.
  editor.set({ sketchFadeEdit: { id: shape.id, stop: 0 } })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}>
    <SketchFadeSection editor={editor} node={editor.state.doc.nodes[shape.id]} doc={editor.state.doc}
      update={fn => editor.updateProperties([shape.id], fn)} />
  </PendingEditContext.Provider>))
  const fade = document.querySelector<HTMLElement>('.sketch-fade-popup')!
  const header = fade.querySelector<HTMLElement>('header')!
  const beforeTop = fade.style.top
  await act(async () => { header.dispatchEvent(pointer(header, 'pointerdown', 200, 200)) })
  await act(async () => { header.dispatchEvent(pointer(header, 'pointermove', 220, 240)) })
  expect(fade.style.top).not.toBe(beforeTop)
  await act(async () => { document.body.dispatchEvent(pointer(document.body, 'pointerdown', 4, 4)) })
  expect(editor.state.sketchFadeEdit).toEqual({ id: shape.id, stop: 0 })
})

test('#6065 Rotate Copies stays usable after selection changes and drags by its header', async () => {
  const doc = blank('Rotate copies drag')
  const first = node('rectangle', 20, 20, 40, 40)
  const second = node('rectangle', 120, 20, 40, 40)
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const editor = makeEditor(doc)
  editor.select([first.id])
  await act(async () => root.render(<SketchRotateCopiesDialog editor={editor} />))
  await act(async () => requestRotateCopies(editor))
  const dialog = document.querySelector<HTMLElement>('[data-testid="rotate-copies-dialog"]')!
  expect(dialog).not.toBeNull()
  await act(async () => editor.select([second.id]))
  expect(dialog.querySelector('[role="alert"]')).toBeNull()
  expect(dialog.querySelector<HTMLInputElement>('input[aria-label="副本数量"]')!.disabled).toBe(false)
  const header = dialog.querySelector<HTMLElement>('header')!
  await act(async () => { header.dispatchEvent(pointer(header, 'pointerdown', 100, 100)) })
  await act(async () => { header.dispatchEvent(pointer(header, 'pointermove', 130, 125)) })
  expect(dialog.style.transform).toContain('translate(30px, 25px)')
})

test('#6065 Sketch canvas titles use purple components, section chips, localized rename labels and style collapse persistence', async () => {
  const set = node('section', 0, 0, 240, 160)
  set.componentSet = true
  const component = node('frame', 0, 0, 100, 60)
  component.component = { variants: {}, properties: {} }
  const section = node('section', 0, 0, 240, 160)
  const frame = node('frame', 0, 0, 120, 80)
  expect(frameChromeLabel(set, false, 'sketch').color).toBe(COMPONENT_SET_PURPLE)
  expect(frameChromeLabel(component, false, 'sketch').color).toBe('#9747ff')
  expect(frameChromeLabel(section, false, 'sketch').chip).toBeTruthy()
  expect(frameTitleRenameLabel(section, 'zh-CN')).toBe('重命名分区')
  expect(frameTitleRenameLabel(component, 'en')).toBe('Rename component')
  const doc = blank('Collapse persistence')
  const first = node('rectangle', 0, 0, 40, 40)
  const second = node('rectangle', 60, 0, 40, 40)
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const editor = makeEditor(doc)
  editor.select([first.id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  const shadows = () => mount.querySelector<HTMLButtonElement>('[data-property-section="shadows"] .sketch-style-disclosure')!
  expect(shadows().getAttribute('aria-expanded')).toBe('true')
  await act(async () => shadows().click())
  expect(shadows().getAttribute('aria-expanded')).toBe('false')
  await act(async () => editor.select([second.id]))
  expect(shadows().getAttribute('aria-expanded')).toBe('false')
})


test('#7927 align preview, held Option activation and compact menu Escape respect key ownership', async () => {
  interfacePreference.set({uiMode:'sketch',locale:'en'})
  const doc = blank('Alignment')
  const frame = node('frame',0,0,400,300)
  const a = node('rectangle',50,20,40,20), b = node('rectangle',200,60,40,20)
  frame.children = [a.id,b.id]
  doc.nodes = {[frame.id]:frame,[a.id]:a,[b.id]:b}
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select(frame.children)
  await act(async () => root.render(<AlignmentControls editor={editor} compact />))
  const start = mount.querySelector<HTMLButtonElement>('.alignment-controls button')!
  await act(async () => { start.dispatchEvent(new dom.window.MouseEvent('pointerover',{bubbles:true})) })
  expect(editor.liveArrangement).not.toBeNull()
  await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape'})) })
  expect(editor.liveArrangement).toBeNull()
  await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Alt',altKey:true})) })
  await act(async () => start.click())
  expect([a,b].map(item=>editor.state.doc.nodes[item.id].transform[4])).toEqual([0,0])
  await act(async () => interfacePreference.set({uiMode:'figma'}))
  const menu = mount.querySelector<HTMLDetailsElement>('details.alignment-more')!
  menu.open = true
  for (const options of [{metaKey:true},{keyCode:229},{isComposing:true},{}]) {
    const esc = new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true,...options})
    await act(async () => { menu.dispatchEvent(esc) })
    expect(menu.open).toBe(!!Object.keys(options).length)
    expect(esc.defaultPrevented).toBe(!menu.open)
  }
})
