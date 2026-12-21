// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { LayoutPanel } from './LayoutPanel'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument } from './model'

let root: Root | undefined
let editor: Editor | undefined

afterEach(() => {
  if (root) act(() => root!.unmount())
  editor?.dispose()
  root = undefined
  editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
})

function mount(doc: DesignDocument, id: string) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const instance = new Editor(doc)
  instance.select([id])
  editor = instance
  function Inspector() {
    const state = useSyncExternalStore(instance.subscribe, instance.snapshot)
    return <LayoutPanel editor={instance} node={state.doc.nodes[id]} ids={[id]} />
  }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root!.render(<Inspector />))
  return instance
}

async function choose(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  expect(trigger).not.toBeNull()
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(
    `[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!
  expect(option).not.toBeNull()
  await act(async () => { option.click() })
}

test('horizontal baseline alignment keeps the nine-pad and exposes an active baseline toggle', () => {
  const doc = blank('Baseline panel')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 200, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', align: 'baseline', gap: 10, padding: [10, 10, 10, 10] }
  const child = node('rectangle', 0, 0, 40, 20)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const instance = mount(doc, frame.id)

  const pad = document.querySelector<HTMLElement>('[role="group"][aria-label="Alignment"]')!
  expect(pad.querySelectorAll('button')).toHaveLength(9)
  expect(pad.querySelectorAll('button[aria-pressed="true"]')).toHaveLength(0)
  const baseline = document.querySelector<HTMLButtonElement>('button.align-baseline')!
  expect(baseline).not.toBeNull()
  expect(baseline.getAttribute('aria-label')).toBe('Text baseline')
  expect(baseline.getAttribute('aria-pressed')).toBe('true')

  act(() => baseline.click())
  expect(instance.state.doc.nodes[frame.id].layout?.align).toBe('start')
  expect(document.querySelector('button.align-baseline')?.getAttribute('aria-pressed')).toBe('false')
  expect(document.querySelectorAll('[role="group"][aria-label="Alignment"] button[aria-pressed="true"]')).toHaveLength(1)

  act(() => document.querySelector<HTMLButtonElement>('button.align-baseline')!.click())
  expect(instance.state.doc.nodes[frame.id].layout?.align).toBe('baseline')
  expect(document.querySelector('button.align-baseline')?.getAttribute('aria-pressed')).toBe('true')
})

function gridDocument() {
  const doc = blank('Grid panel')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 220, 120)
  frame.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 8, lineGap: 6, padding: [8, 8, 8, 8] }
  const child = node('rectangle', 0, 0, 40, 20)
  child.sizing = { ...defaultSizing(), columnSpan: 1, rowSpan: 1 }
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  return { doc, frame, child }
}

test('grid parent exposes horizontal alignment pad and justify controls', () => {
  const { doc, frame } = gridDocument()
  const instance = mount(doc, frame.id)
  const pad = document.querySelector<HTMLElement>('[role="group"][aria-label="Alignment"]')!
  expect(pad.querySelectorAll('button')).toHaveLength(9)
  expect(document.querySelector('button[aria-label="Main axis distribution"]')).not.toBeNull()

  const rightBottom = pad.querySelector<HTMLButtonElement>('button[aria-label="Right Bottom"]')!
  act(() => rightBottom.click())
  expect(instance.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'unsafe-end', align: 'unsafe-end' })
  expect(rightBottom.getAttribute('aria-pressed')).toBe('true')
})

test('grid child exposes independent horizontal and vertical cell alignment', async () => {
  const { doc, frame, child } = gridDocument()
  const instance = mount(doc, child.id)
  expect(document.querySelector('[data-testid="grid-cell-alignment"]')).not.toBeNull()
  expect(document.querySelector('button[aria-label="Horizontal cell align"]')).not.toBeNull()
  expect(document.querySelector('button[aria-label="Vertical cell align"]')).not.toBeNull()

  await choose('Horizontal cell align', 'end')
  await choose('Vertical cell align', 'center')
  expect(instance.state.doc.nodes[child.id].sizing).toMatchObject({ justifySelf: 'end', alignSelf: 'center' })
  // Independent axes do not overwrite each other or the grid container.
  expect(instance.state.doc.nodes[frame.id].layout).toMatchObject({ justify: 'start', align: 'start' })

  await choose('Horizontal cell align', 'auto')
  expect(instance.state.doc.nodes[child.id].sizing?.justifySelf ?? null).toBeNull()
  expect(instance.state.doc.nodes[child.id].sizing?.alignSelf).toBe('center')
  await choose('Vertical cell align', 'auto')
  expect(instance.state.doc.nodes[child.id].sizing?.justifySelf ?? null).toBeNull()
  expect(instance.state.doc.nodes[child.id].sizing?.alignSelf ?? null).toBeNull()
})
