// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { LayoutPanel } from './LayoutPanel'
import { blank, defaultLayout, node, type AutoLayout, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { decodeFig, importFig } from './import-fig'

let root: Root
let editor: Editor

afterEach(() => {
  act(() => root.unmount())
  editor.dispose()
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

function mountInspector(doc: DesignDocument, frameId: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  editor = new Editor(doc)
  editor.select([frameId])
  function Inspector() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <LayoutPanel editor={editor} node={state.doc.nodes[frameId]} ids={[frameId]} />
  }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(<Inspector />))
}

function mount(mode: 'horizontal' | 'vertical', properties: Partial<AutoLayout>) {
  const horizontal = mode === 'horizontal'
  const doc = blank()
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, horizontal ? 100 : 200, horizontal ? 200 : 100)
  frame.layout = { ...defaultLayout(), mode, wrap: true, padding: [0, 0, 0, 0], gap: 10, lineGap: 8, ...properties }
  const first = node('rectangle', 0, 0, horizontal ? 60 : 30, horizontal ? 30 : 60)
  const last = node('rectangle', 0, 0, first.width, first.height)
  frame.children = [first.id, last.id]
  doc.pages[0].children = [frame.id]
  for (const item of [frame, first, last]) doc.nodes[item.id] = item
  mountInspector(doc, frame.id)
  const cross = horizontal ? 5 : 4
  return {
    layout: () => editor.state.doc.nodes[frame.id].layout!,
    positions: () => [first, last].map(child => editor.state.doc.nodes[child.id].transform[cross]),
  }
}

test('disable Wrap on a horizontal frame with auto track spacing', () => {
  const frame = mount('horizontal', { alignContent: 'space-between' })
  const before = editor.state.doc
  expect(frame.positions()).toEqual([0, 170])
  const wrap = [...document.querySelectorAll('label')].find(label => label.textContent === 'Wrap')!
    .querySelector<HTMLInputElement>('input')!
  act(() => wrap.click())
  expect(frame.layout().wrap).toBe(false)
  expect(frame.layout().alignContent).toBeUndefined()
  expect(frame.positions()).toEqual([0, 0])
  act(() => editor.undo())
  expect(editor.state.doc).toEqual(before)
  act(() => editor.redo())
  expect(wrap.checked).toBe(false)
})

test('Figma vertical Wrap is unchecked and disabled, and switching wrapped horizontal to vertical clears wrap fields', () => {
  const vertical = mount('vertical', {})
  expect(vertical.layout().wrap).toBe(true)
  const verticalWrap = [...document.querySelectorAll('label')].find(label => label.textContent === 'Wrap')!
    .querySelector<HTMLInputElement>('input')!
  expect(verticalWrap.checked).toBe(false)
  expect(verticalWrap.disabled).toBe(true)
  const version = editor.state.version, beforeVertical = editor.state.doc
  act(() => verticalWrap.click())
  expect(editor.state.doc).toBe(beforeVertical)
  expect(editor.state.version).toBe(version)
  act(() => root.unmount()); editor.dispose(); document.body.replaceChildren(); interfacePreference.reset()

  const frame = mount('horizontal', { alignContent: 'space-between', sketchWrapAlignment: 'center' })
  const before = editor.state.doc
  const wrap = [...document.querySelectorAll('label')].find(label => label.textContent === 'Wrap')!
    .querySelector<HTMLInputElement>('input')!
  expect(wrap.checked).toBe(true)
  const direction = document.querySelector<HTMLButtonElement>('button[role="radio"][aria-label="Vertical layout"]')!
  act(() => direction.click())
  expect(frame.layout()).toMatchObject({ mode: 'vertical', wrap: false })
  expect(frame.layout().alignContent).toBeUndefined()
  expect(frame.layout().sketchWrapAlignment).toBeUndefined()
  expect(wrap.checked).toBe(false)
  expect(wrap.disabled).toBe(true)
  act(() => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(frame.layout()).toMatchObject({ mode: 'horizontal', wrap: true, alignContent: 'space-between', sketchWrapAlignment: 'center' })
  act(() => editor.redo())
  expect(frame.layout()).toMatchObject({ mode: 'vertical', wrap: false })
  expect(wrap.checked).toBe(false)
  expect(wrap.disabled).toBe(true)
})

test('Sketch keeps vertical Wrap enabled and persisted', () => {
  const doc = blank()
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 200, 100)
  frame.layout = { ...defaultLayout(), mode: 'vertical', wrap: true, padding: [0, 0, 0, 0], gap: 10, lineGap: 8 }
  const first = node('rectangle', 0, 0, 30, 60)
  const last = node('rectangle', 0, 0, 30, 60)
  frame.children = [first.id, last.id]
  doc.pages[0].children = [frame.id]
  for (const item of [frame, first, last]) doc.nodes[item.id] = item
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  editor = new Editor(doc)
  editor.select([frame.id])
  function Inspector() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <LayoutPanel editor={editor} node={state.doc.nodes[frame.id]} ids={[frame.id]} uiMode="sketch" />
  }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(<Inspector />))
  const wrap = [...document.querySelectorAll('label')].find(label => label.textContent === 'Wrap')!
    .querySelector<HTMLInputElement>('input')!
  expect(wrap.checked).toBe(true)
  expect(wrap.disabled).toBe(false)
})

test('switch between auto and fixed wrapped-track spacing without losing the fixed gap', async () => {
  const frame = mount('horizontal', {})
  const select = document.querySelector<HTMLButtonElement>('button[aria-label="Cross-axis gap mode"]')
  expect(select).not.toBeNull()
  expect(select!.getAttribute('aria-haspopup')).toBe('listbox')
  async function choose(value: string) {
    await act(async () => { select!.click() })
    const option = document.querySelector<HTMLButtonElement>(
      `[role="listbox"][aria-label="Cross-axis gap mode"] [role="option"][data-value="${value}"]`)!
    expect(option).not.toBeNull()
    await act(async () => { option.click() })
  }
  expect(frame.positions()).toEqual([0, 38])
  await choose('space-between')
  expect(frame.positions()).toEqual([0, 170])
  expect(document.querySelector('input[aria-label="Cross-axis gap"]')).toBeNull()
  await choose('fixed')
  expect(frame.positions()).toEqual([0, 38])
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Cross-axis gap"]')?.value).toBe('8')
  act(() => editor.undo())
  expect(select!.dataset.value).toBe('space-between')
  act(() => editor.redo())
  expect(select!.dataset.value).toBe('fixed')
})

test.each(['horizontal', 'vertical'] as const)('keep Figma alignment when editing a %s wrapped frame', mode => {
  const frame = mount(mode, { align: 'unsafe-center', justify: 'unsafe-center' })
  const before = editor.state.doc
  const pad = document.querySelector('[role="group"][aria-label="Alignment"]')!
  const center = pad.querySelector<HTMLButtonElement>('button[aria-label="Center Center"]')!
  expect(center.getAttribute('aria-pressed')).toBe('true')
  expect(frame.positions()).toEqual([66, 104])
  const end = pad.querySelector<HTMLButtonElement>('button[aria-label="Right Bottom"]')!
  act(() => end.click())
  expect(frame.positions()).toEqual([132, 170])
  expect(end.getAttribute('aria-pressed')).toBe('true')
  act(() => editor.undo())
  expect(editor.state.doc).toEqual(before)
  act(() => editor.redo())
  expect(frame.positions()).toEqual([132, 170])
})

test.each(['horizontal', 'vertical'] as const)('align across a %s auto gap without cancelling its distribution', mode => {
  const frame = mount(mode, { justify: 'space-around' })
  const pad = document.querySelector<HTMLElement>('[role="group"][aria-label="Alignment"]')!
  expect(pad.querySelectorAll('button')).toHaveLength(3)
  const edge = mode === 'horizontal' ? 'Bottom' : 'Right'
  act(() => pad.querySelector<HTMLButtonElement>(`button[aria-label="${edge}"]`)!.click())
  expect(frame.layout()).toMatchObject({ align: 'unsafe-end', justify: 'space-around' })
  expect(frame.positions()).toEqual([132, 170])
})

test('edit Figma alignment and toggle automatic main-axis spacing from the focused alignment box', () => {
  const frame = mount('horizontal', {})
  const pad = document.querySelector<HTMLElement>('[role="group"][aria-label="Alignment"]')!
  const key = (key: string) => act(() => pad.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  pad.focus()
  expect(document.activeElement).toBe(pad)
  key('ArrowDown')
  expect(frame.positions()).toEqual([66, 104])
  key('s')
  expect(frame.positions()).toEqual([132, 170])
  key('x')
  expect(frame.layout().justify).toBe('space-between')
  expect(pad.querySelectorAll('button')).toHaveLength(3)
  key('w')
  expect(frame.layout()).toMatchObject({ align: 'start', justify: 'space-between' })
  key('x')
  expect(pad.querySelectorAll('button')).toHaveLength(9)
  expect(frame.layout().gap).toBe(10)
})

test.each(['Horizontal wrap', 'Vertical'])('match %s reference rectangles before and after an inspector alignment edit', prefix => {
  const archive = readFileSync(new FileURL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/stacks_wrap.fig', import.meta.url))
  const source = decodeFig(archive).data.nodeChanges
  const imported = importFig(archive).document
  const frameNamed = (name: string) => Object.values(imported.nodes).find(n => n.name === name)!
  const sourceGeometry = (name: string) => {
    const parent = source.find((record: { name: string }) => record.name === name)
    return source.filter((record: {parentIndex?: {guid: { sessionID: number, localID: number }}}) =>
      record.parentIndex?.guid.sessionID === parent.guid.sessionID && record.parentIndex?.guid.localID === parent.guid.localID
    ).map((child: {transform: {m02: number, m12: number}, size: {x: number, y: number}}) =>
      [child.transform.m02, child.transform.m12, child.size.x, child.size.y])
  }
  // These two reference frames have equal padding, child sizes and line gaps.
  const target = frameNamed(`${prefix} middle center`)
  mountInspector(imported, target.id)
  const geometry = (id: string) => editor.state.doc.nodes[id].children.map(childId => {
    const child = editor.state.doc.nodes[childId]
    return [child.transform[4], child.transform[5], child.width, child.height]
  })
  for (const suffix of ['top left', 'middle center', 'bottom right']) {
    const name = `${prefix} ${suffix}`, expected = sourceGeometry(name)
    expect(expected).toHaveLength(8)
    expect(geometry(frameNamed(name).id)).toEqual(expected)
  }
  for (const [button, suffix] of [['Right Bottom', 'bottom right'], ['Center Center', 'middle center']]) {
    act(() => document.querySelector<HTMLButtonElement>(`[aria-label="Alignment"] button[aria-label="${button}"]`)!.click())
    expect(geometry(target.id)).toEqual(sourceGeometry(`${prefix} ${suffix}`))
  }
})
