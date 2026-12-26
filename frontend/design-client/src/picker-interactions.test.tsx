// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import { emptySystem } from './design-system'
import { blank, node } from './model'
import { Editor } from './engine'
import { SketchFadeSection, defaultSketchFade } from './SketchFadeSection'
import { SketchCornerControls } from './SketchCornerControls'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { AppSuggestionInput } from './AppSuggestionInput'
import { MultiSelectionCornerControls, MultiSelectionPrimitiveFields } from './MultiSelectionShapeControls'
import { propertyUnitReader } from './property-units'

let root: Root, host: HTMLDivElement
let editor: Editor
beforeEach(() => {
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
  interfacePreference.set({uiMode:'figma',locale:'zh-CN'})
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const doc = blank()
  doc.schemaVersion = 43
  doc.designSystem = emptySystem()
  for (const id of ['a','b']) {
    doc.designSystem.collections[id] = {name:id,modes:['Light'],defaultMode:'Light'}
    doc.designSystem.variables[id] = {name:id,kind:'number',collection:id,values:{Light:12}}
  }
  const a = node('rectangle'), b = node('rectangle')
  a.sketchFade = defaultSketchFade()
  doc.nodes = {[a.id]:a,[b.id]:b}
  doc.pages[0].children = [a.id,b.id]
  editor = new Editor(doc)
})
afterEach(() => {
  act(() => root.unmount())
  editor?.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  interfacePreference.reset()
})
function key(target: EventTarget, key: string, keyCode = 0) {
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown',{key, keyCode, bubbles:true,cancelable:true})) })
}
function pointer(target: Element) {
  act(() => { target.dispatchEvent(new MouseEvent('pointerdown', {bubbles:true,cancelable:true})) })
}

test('#7817 suggestions close on focus loss and cannot reopen after a permission change', () => {
  const render = (disabled = false, readOnly = false) => act(() => root.render(
    <AppSuggestionInput suggestions={['one','two']} disabled={disabled} readOnly={readOnly}/>))
  render()
  const input = host.querySelector('input')!
  const menu = () => document.querySelector('[role=listbox]')
  act(() => input.click())
  expect(menu()?.getAttribute('aria-label')).toBe('输入建议')
  act(() => { window.dispatchEvent(new Event('blur')) })
  expect(menu()).toBeNull()
  for (const disabled of [true,false]) {
    act(() => input.click())
    expect(menu()).toBeTruthy()
    render(disabled,!disabled)
    render()
    expect(menu()).toBeNull()
  }
  act(() => interfacePreference.set({locale:'en'}))
  act(() => input.click())
  expect(menu()?.getAttribute('aria-label')).toBe('Suggestions')
})

test('#7817 #7859 navigating and clicking the collection list preserves the variable picker', () => {
  const id = editor.state.doc.pages[0].children[0]
  act(() => root.render(<PropertyVariableSlot editor={editor} nodeId={id} path="width" kinds={['number']}
    applyLabel="open" boundPrefix={{zh:'宽',en:'Width'}} unbindLabel="detach" searchLabel="search"
    filterLabel="filter" listLabel="values" emptyLabel="none"/>))
  act(() => host.querySelector<HTMLButtonElement>('button')!.click())
  const trigger = host.querySelector<HTMLButtonElement>('[role=combobox]')!
  const active = () => host.querySelector('[data-variable-id][aria-selected=true]')?.getAttribute('data-variable-id')
  expect(active()).toBe('a')
  key(trigger,'ArrowDown')
  expect(active()).toBe('a')
  const option = document.querySelector<HTMLButtonElement>('.app-select-menu [data-option-index="2"]')!
  pointer(option)
  act(() => option.click())
  expect(active()).toBe('b')
  pointer(document.body)
  expect(host.querySelector('.variable-picker')).toBeNull()
})

test('#7859 floating fade follows the current layout and still closes without a trigger', () => {
  const doc = editor.state.doc, [a,b] = doc.pages[0].children
  editor.set({sketchFadeEdit:{id:a,stop:0}})
  const render = (id:string) => act(() => root.render(<SketchFadeSection editor={editor} node={doc.nodes[id]} doc={doc} update={vi.fn()} />))
  render(a)
  expect(document.querySelector('.sketch-fade-popup')).toBeTruthy()
  act(() => interfacePreference.set({uiMode:'sketch'}))
  pointer(document.body)
  expect(editor.state.sketchFadeEdit?.id).toBe(a)
  render(b)
  key(window,'Escape',229)
  expect(editor.state.sketchFadeEdit?.id).toBe(a)
  key(window,'Escape')
  expect(editor.state.sketchFadeEdit).toBeUndefined()
})

test('#7859 Sketch corners keep settings local to the layer and leave IME Escape alone', () => {
  const a = node('rectangle'), b = node('rectangle')
  a.smoothing = 0.5
  const render = (v:typeof a) => act(() => root.render(<SketchCornerControls node={v} update={vi.fn()} unitScale={1}/>))
  render(a)
  const settings = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  act(() => settings.click())
  key(settings,'Escape',229)
  expect(settings.getAttribute('aria-expanded')).toBe('true')
  render(b)
  expect(host.querySelector('[role=combobox]')?.getAttribute('data-value')).toBe('rounded')
})

test('#7859 smoothing keeps individual corner styles, automatic corners and baked polygons restrict editing', () => {
  const [a,b] = [node('rectangle'),node('rectangle')]
  a.cornerStyles = ['angled',null,'angled',null]
  b.cornerStyles = ['inside-arc',null,'inside-arc',null]
  const styles = structuredClone([a.cornerStyles,b.cornerStyles])
  const doc = blank()
  doc.nodes = {[a.id]:a,[b.id]:b}
  doc.pages[0].children = [a.id,b.id]
  const units = propertyUnitReader(doc)
  const render = () => act(() => root.render(<MultiSelectionCornerControls nodes={[a,b]} sketch tr={s=>s}
    readUnits={units} leadingField={null} update={(_,f)=>{ f(a,units); f(b,units) }}/>))
  render()
  const input = host.querySelector<HTMLInputElement>('[data-testid=multi-corner-smoothing] input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'60')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  key(input,'Enter')
  expect(a.smoothing).toBeCloseTo(0.6)
  expect([a.cornerStyles,b.cornerStyles]).toEqual(styles)
  a.autoCorners = true
  render()
  expect(host.querySelector<HTMLButtonElement>('.corner-independence')?.disabled).toBe(true)
  const v = node('polygon')
  v.network = {vertices:[],edges:[],fillRule:'nonzero'}
  act(() => root.render(<MultiSelectionPrimitiveFields nodes={[v]} tr={s=>s} readUnits={units} update={vi.fn()}/>))
  expect(host.querySelector('input:enabled')).toBeNull()
})

test('#7859 a collapsed smoothing panel stays collapsed while values change', async () => {
  const a = node('rectangle'), doc = blank()
  doc.nodes = {[a.id]:a}
  doc.pages[0].children = [a.id]
  const render = () => act(() => root.render(<MultiSelectionCornerControls nodes={[a]} sketch={false} tr={s=>s}
    readUnits={propertyUnitReader(doc)} leadingField={null} update={vi.fn()}/>))
  a.smoothing = 0.3
  render()
  const panel = host.querySelector('details')!
  expect(panel.open).toBe(true)
  await act(async () => {
    panel.querySelector('summary')!.click()
    await new Promise(resolve => setTimeout(resolve, 5))
  })
  a.smoothing = 0
  render()
  a.smoothing = 0.5
  render()
  expect(panel.open).toBe(false)
})
