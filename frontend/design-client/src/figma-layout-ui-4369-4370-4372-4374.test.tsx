// @vitest-environment jsdom
import { act, useSyncExternalStore, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { LayoutPanel } from './LayoutPanel'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference, type UiMode } from './interface-preference'
import { operationStatusText } from './operation-status-messages'
import {
  blank, defaultLayout, defaultSizing, defaultTextStyle, node, type DesignDocument,
} from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
})

function mount(element: ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root?.render(element))
  return host
}

function LayoutHarness({ source, id, uiMode }: { source: Editor; id: string; uiMode?: UiMode }) {
  const state = useSyncExternalStore(source.subscribe, source.panelSnapshot)
  return <LayoutPanel editor={source} node={state.doc.nodes[id]} ids={[id]} uiMode={uiMode} geometry={uiMode === 'sketch' ? undefined : <span />} />
}

function MultiHarness({ source, ids }: { source: Editor; ids: string[] }) {
  const state = useSyncExternalStore(source.subscribe, source.panelSnapshot)
  return <PendingEditContext.Provider value={source}>
    <MultiSelectionInspector editor={source} nodes={ids.map(id => state.doc.nodes[id]).filter(Boolean)} />
  </PendingEditContext.Provider>
}

const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
function type(field: HTMLInputElement, value: string) {
  act(() => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function press(field: HTMLInputElement, key = 'Enter') {
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
}
async function enterValue(label: string, value: string) {
  const field = input(label)
  expect(field, `${label} field`).not.toBeNull()
  type(field!, value)
  press(field!)
}
async function choose(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(trigger, `${label} trigger`).not.toBeNull()
  await act(async () => { trigger!.click() })
  const menu = document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
  expect(menu, `${label} listbox`).not.toBeNull()
  const option = menu!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${label}=${value}`).not.toBeNull()
  await act(async () => { option!.click() })
}
function checkboxByLabel(text: string) {
  const label = [...document.querySelectorAll('label')].find(item => item.textContent === text)
  return label?.querySelector<HTMLInputElement>('input') ?? null
}

function textFixture() {
  const doc = blank('4369')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 240, 140)
  frame.name = 'Frame 1'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  const text = node('text', 0, 0, 120, 20)
  text.name = 'AutoText'
  text.text = 'Hello Figma Auto Layout long wrapping text line verification inside fill container'
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  frame.children = [text.id]
  doc.nodes[frame.id] = frame
  doc.nodes[text.id] = text
  doc.pages[0].children = [frame.id]
  return { doc, frame, text }
}

function hugParentFixture() {
  const doc = blank('4370')
  doc.schemaVersion = 38
  const parent = node('frame', 0, 0, 320, 180)
  parent.name = 'Frame 1'
  parent.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
  parent.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  const first = node('rectangle', 0, 0, 80, 30)
  first.name = 'Child1'
  first.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  const second = node('rectangle', 0, 0, 60, 30)
  second.name = 'Child2'
  second.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  parent.children = [first.id, second.id]
  for (const item of [parent, first, second]) doc.nodes[item.id] = item
  doc.pages[0].children = [parent.id]
  return { doc, parent, first, second }
}

function containersFixture() {
  const doc = blank('4370 containers')
  doc.schemaVersion = 38
  const make = (name: string, x: number, gap: number, wrap: boolean, padding: [number, number, number, number]) => {
    const frame = node('frame', x, 0, 200, 120)
    frame.name = name
    frame.layout = {
      ...defaultLayout(), mode: 'horizontal', gap, padding, wrap,
      ...(wrap ? { alignContent: 'space-between' as const, sketchWrapAlignment: 'center' as const } : {}),
    }
    frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const child = node('rectangle', 0, 0, 40, 20)
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    return frame
  }
  const first = make('Card A', 0, 12, true, [1, 2, 3, 4])
  const second = make('Card B', 280, 24, false, [0, 0, 0, 0])
  first.clip = true
  second.clip = false
  doc.pages[0].children = [first.id, second.id]
  return { doc, first, second }
}

test('#4369 changing text width Hug→Fill/Fixed enables wrap; height-only preserves wrap in one undo step', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, text } = textFixture()
  editor = new Editor(doc)
  editor.select([text.id])
  mount(<LayoutHarness source={editor} id={text.id} />)
  const before = editor.state.doc
  expect(before.nodes[text.id].textStyle?.wrap).toBe(false)
  await choose('Width mode', 'fill')
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fill', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
  expect(editor.state.doc.nodes[text.id].height).toBeGreaterThan(before.nodes[text.id].height)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await choose('Width mode', 'fixed')
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
  await choose('Height mode', 'fill')
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'hug', height: 'fill' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(false)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#4370 setting a flow child Fill switches the Hug parent axis to Fixed with notice and atomic undo', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, parent, first } = hugParentFixture()
  editor = new Editor(doc)
  editor.select([first.id])
  mount(<LayoutHarness source={editor} id={first.id} />)
  const before = editor.state.doc
  await choose('Width mode', 'fill')
  expect(editor.state.doc.nodes[first.id].sizing).toMatchObject({ width: 'fill', height: 'fixed' })
  expect(editor.state.doc.nodes[parent.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(editor.state.messagePresentation?.status?.key).toBe('sizingSetToFixed')
  expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en'))
    .toBe('Width set to Fixed for Frame 1')
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await choose('Height mode', 'fill')
  expect(editor.state.doc.nodes[parent.id].sizing).toMatchObject({ width: 'hug', height: 'fixed' })
  expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en'))
    .toBe('Height set to Fixed for Frame 1')
})

test('#4370 enabling Wrap on a Hug horizontal container pins width; Sketch keeps Hug', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, parent } = hugParentFixture()
  doc.nodes[parent.id].layout = { ...defaultLayout(), mode: 'horizontal', wrap: false }
  editor = new Editor(doc)
  editor.select([parent.id])
  mount(<LayoutHarness source={editor} id={parent.id} />)
  const before = editor.state.doc
  const wrap = checkboxByLabel('Wrap')
  expect(wrap).not.toBeNull()
  act(() => wrap!.click())
  expect(editor.state.doc.nodes[parent.id].layout?.wrap).toBe(true)
  expect(editor.state.doc.nodes[parent.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en'))
    .toBe('Width set to Fixed for Frame 1')
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => root!.unmount())
  root = undefined
  editor.dispose()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const sketch = hugParentFixture()
  editor = new Editor(sketch.doc)
  editor.select([sketch.parent.id])
  mount(<LayoutHarness source={editor} id={sketch.parent.id} uiMode="sketch" />)
  const sketchWrap = checkboxByLabel('Wrap')
  expect(sketchWrap).not.toBeNull()
  act(() => sketchWrap!.click())
  expect(editor.state.doc.nodes[sketch.parent.id].layout?.wrap).toBe(true)
  expect(editor.state.doc.nodes[sketch.parent.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })
})

test('#4374 Figma Gap accepts Auto case-insensitively and numeric entry pins space-between', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('4374 gap')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 300, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, justify: 'start', padding: [0, 0, 0, 0] }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  mount(<LayoutHarness source={editor} id={frame.id} />)
  expect(input('Gap')?.value).toBe('10')
  await enterValue('Gap', 'Auto')
  expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'space-between', gap: 10 })
  expect(input('Gap')?.value).toBe('Auto')
  expect(input('Gap')?.validity.valid).toBe(true)
  await act(async () => editor!.undo())
  expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'start', gap: 10 })
  expect(input('Gap')?.value).toBe('10')
  await enterValue('Gap', 'auto')
  expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'space-between', gap: 10 })
  await enterValue('Gap', '18')
  expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'start', gap: 18 })
  expect(input('Gap')?.value).toBe('18')
  await enterValue('Gap', 'Auto')
  await enterValue('Gap', '18')
  expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'start', gap: 18 })
})

test('#4374 Figma Hug text W/H are editable and commit Fixed axis + wrap', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('4374 text')
  doc.schemaVersion = 38
  const text = node('text', 0, 0, 120, 20)
  text.name = 'HugText'
  text.text = 'Editable hug text'
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor = new Editor(doc)
  editor.select([text.id])
  mount(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  expect(document.querySelector('.calculated-dimension')).toBeNull()
  const width = input('W')
  expect(width?.disabled).toBe(false)
  const before = editor.state.doc
  await enterValue('W', '220')
  expect(editor.state.doc.nodes[text.id].width).toBeCloseTo(220, 4)
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
  const height = input('H')
  expect(height?.disabled).toBe(false)
  await enterValue('H', '48')
  expect(editor.state.doc.nodes[text.id].height).toBeCloseTo(48, 4)
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'hug', height: 'fixed' })
})

test('#4370 multi-selected Auto Layout children expose bulk sizing, bounds, ignore layout and constraints', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, parent, first, second } = hugParentFixture()
  editor = new Editor(doc)
  editor.select([first.id, second.id])
  mount(<MultiHarness source={editor} ids={[first.id, second.id]} />)
  for (const label of ['Width mode', 'Height mode', 'Horizontal constraints', 'Vertical constraints'])
    expect(document.querySelector(`button[aria-label="${label}"]`), label).not.toBeNull()
  for (const label of ['Minimum width', 'Minimum height', 'Maximum width', 'Maximum height'])
    expect(input(label), label).not.toBeNull()
  const ignore = document.querySelector<HTMLInputElement>('input[aria-label="Ignore auto layout"]')
  expect(ignore).not.toBeNull()
  expect(ignore!.checked).toBe(false)

  const before = editor.state.doc
  await choose('Width mode', 'fill')
  for (const child of [first, second]) {
    expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fill', height: 'fixed' })
  }
  expect(editor.state.doc.nodes[parent.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en'))
    .toBe('Width set to Fixed for Frame 1')
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)

  await enterValue('Minimum width', '80')
  for (const child of [first, second]) expect(editor.state.doc.nodes[child.id].sizing?.minWidth).toBeCloseTo(80, 4)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)

  const ignoreAfterUndo = document.querySelector<HTMLInputElement>('input[aria-label="Ignore auto layout"]')!
  act(() => ignoreAfterUndo.click())
  for (const child of [first, second]) expect(editor.state.doc.nodes[child.id].sizing?.absolute).toBe(true)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)

  await choose('Horizontal constraints', 'center')
  for (const child of [first, second]) expect(editor.state.doc.nodes[child.id].constraints?.horizontal).toBe('center')
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#4370 multi-selected Auto Layout containers expose bulk direction, gap, padding, alignment, wrap, clip and mixed states', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, first, second } = containersFixture()
  editor = new Editor(doc)
  editor.select([first.id, second.id])
  mount(<MultiHarness source={editor} ids={[first.id, second.id]} />)
  expect(document.querySelector('button[aria-label="Layout direction"]')).not.toBeNull()
  const pad = document.querySelector('[role="group"][aria-label="Alignment"]')
  expect(pad?.querySelectorAll('button')).toHaveLength(9)
  expect(input('Gap')).not.toBeNull()
  expect(input('Horizontal padding')).not.toBeNull()
  expect(input('Vertical padding')).not.toBeNull()
  const wrap = input('Wrap')!
  expect(wrap).not.toBeNull()
  expect(wrap.checked).toBe(false)
  expect(wrap.indeterminate).toBe(true)
  expect(wrap.getAttribute('aria-checked')).toBe('mixed')
  expect(wrap.disabled).toBe(false)
  const clip = input('Clip content')!
  expect(clip.indeterminate).toBe(true)
  expect(clip.getAttribute('aria-checked')).toBe('mixed')

  const before = editor.state.doc
  await enterValue('Gap', '16')
  expect(editor.state.doc.nodes[first.id].layout?.gap).toBeCloseTo(16, 4)
  expect(editor.state.doc.nodes[second.id].layout?.gap).toBeCloseTo(16, 4)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)

  await enterValue('Horizontal padding', '20')
  expect(editor.state.doc.nodes[first.id].layout?.padding).toEqual([1, 20, 3, 20])
  expect(editor.state.doc.nodes[second.id].layout?.padding).toEqual([0, 20, 0, 20])
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)

  const center = document.querySelector<HTMLButtonElement>('[role="group"][aria-label="Alignment"] button[aria-label="Center Center"]')!
  act(() => center.click())
  for (const frame of [first, second]) expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'unsafe-center', align: 'unsafe-center' })
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)

  const clipAfterUndo = input('Clip content')!
  act(() => clipAfterUndo.click())
  expect(editor.state.doc.nodes[first.id].clip).toBe(true)
  expect(editor.state.doc.nodes[second.id].clip).toBe(true)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)

  await choose('Layout direction', 'vertical')
  for (const frame of [first, second]) expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ mode: 'vertical', wrap: false })
  expect(editor.state.doc.nodes[first.id].layout?.alignContent).toBeUndefined()
  expect(editor.state.doc.nodes[first.id].layout?.sketchWrapAlignment).toBeUndefined()
  const verticalWrap = input('Wrap')!
  expect(verticalWrap.checked).toBe(false)
  expect(verticalWrap.disabled).toBe(true)
  await act(async () => editor!.undo())
  expect(editor.state.doc).toEqual(before)
  const restoredWrap = input('Wrap')!
  expect(restoredWrap.disabled).toBe(false)
  expect(restoredWrap.indeterminate).toBe(true)
})
