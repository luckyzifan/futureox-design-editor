// @vitest-environment jsdom
// Regression contracts for #3524 (Sketch inspector layer type) and #3587
// (Figma Draw brush style): both controls are app-owned AppSelect listboxes,
// never native <select> popups, keep their labels/groups/disabled states, and
// still drive the same editor commands. jsdom DOM contracts only: no Linux
// Electron visual acceptance was run.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The layer-type control dispatches an editor command. Record the dispatch
// instead of the resulting mutation: while the control keeps focus, command
// admission treats it as a text owner, exactly as it did for the native
// <select> this listbox replaces.
const dispatched = vi.hoisted(() => [] as string[])
vi.mock('./editor-commands', async importOriginal => {
  const actual = await importOriginal<typeof import('./editor-commands')>()
  return {
    ...actual,
    dispatchEditorCommand: (
      editor: Parameters<typeof actual.dispatchEditorCommand>[0],
      command: Parameters<typeof actual.dispatchEditorCommand>[1],
      options?: Parameters<typeof actual.dispatchEditorCommand>[2],
    ) => {
      dispatched.push(String(command))
      return actual.dispatchEditorCommand(editor, command, options)
    },
  }
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  dispatched.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function trigger(label: string) {
  return host!.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
}

function menu(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

function optionRows(label: string, listbox: HTMLElement) {
  return [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .map(option => [option.dataset.value, option.textContent, option.disabled ? 'disabled' : 'enabled'])
}

async function openMenu(label: string) {
  const button = trigger(label)
  expect(button, `${label} trigger`).not.toBeNull()
  await act(async () => { button!.click() })
  const listbox = menu(label)
  expect(listbox, `${label} listbox`).not.toBeNull()
  return { button: button!, listbox: listbox! }
}

async function settle() {
  // The command is dispatched asynchronously from the option handler and may
  // await module-level promises, so flush macrotasks as well as microtasks.
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function choose(label: string, value: string) {
  const { listbox } = await openMenu(label)
  const option = listbox.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${label} option ${value}`).not.toBeNull()
  expect(option!.disabled, `${label} option ${value} enabled`).toBe(false)
  await act(async () => { option!.click() })
  await settle()
  expect(menu(label)).toBeNull()
}

async function renderContainer(doc: DesignDocument, target: DesignNode, locale: 'zh-CN' | 'en' = 'zh-CN') {
  interfacePreference.set({ uiMode: 'sketch', locale })
  editor = new Editor(doc)
  editor.select([target.id])
  const current = editor
  await act(async () => root!.render(
    <PendingEditContext.Provider value={current}>
      <Inspector editor={current} />
    </PendingEditContext.Provider>,
  ))
  return current
}

function groupDoc(withSectionChild: boolean) {
  const doc = blank('Layer type selects')
  const group = node('group', 0, 0, 200, 120)
  doc.nodes[group.id] = group
  doc.pages[0].children.push(group.id)
  if (withSectionChild) {
    const section = node('section', 10, 10, 120, 80)
    doc.nodes[section.id] = section
    group.children.push(section.id)
  }
  return { doc, group }
}

test('#3524 Sketch inspector layer type is an app listbox and dispatches the container command', async () => {
  const { doc, group } = groupDoc(false)
  await renderContainer(doc, group)
  const label = '图层类型'
  expect(host!.querySelector(`select[aria-label="${label}"]`), 'native select').toBeNull()
  const button = trigger(label)
  expect(button).not.toBeNull()
  expect(button!.getAttribute('aria-haspopup')).toBe('listbox')
  expect(button!.getAttribute('aria-expanded')).toBe('false')
  expect(button!.closest('.app-select')!.classList.contains('sketch-container-type')).toBe(true)
  expect(button!.querySelector('.app-select-label')!.textContent).toBe('编组')

  const { listbox } = await openMenu(label)
  // The listbox is not portalled into a dialog root here; it stays in the body.
  expect(listbox.closest('[role="dialog"]')).toBeNull()
  expect(optionRows(label, listbox)).toEqual([
    ['frame', '画框', 'enabled'],
    ['graphic', '图形', 'enabled'],
    ['group', '编组', 'enabled'],
    ['section', '分区', 'enabled'],
  ])
  expect(listbox.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-value')).toBe('group')
  await act(async () => { button!.click() })
  expect(menu(label)).toBeNull()

  await choose(label, 'frame')
  // Focus returns to the trigger, so the command admission keeps treating this
  // control as the keyboard owner; the dispatched command is the contract.
  expect(document.activeElement).toBe(trigger(label))
  expect(dispatched).toEqual(['sketch-container-frame'])

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  expect(host!.querySelector('select[aria-label="Layer type"]')).toBeNull()
  expect(trigger('Layer type')).not.toBeNull()
  expect(optionRows('Layer type', (await openMenu('Layer type')).listbox)).toEqual([
    ['frame', 'Frame', 'enabled'],
    ['graphic', 'Graphic', 'enabled'],
    ['group', 'Group', 'enabled'],
    ['section', 'Section', 'enabled'],
  ])
})

test('#3524 Sketch inspector layer type keeps the container rules that disable options', async () => {
  const { doc, group } = groupDoc(true)
  const current = await renderContainer(doc, group)
  const label = '图层类型'
  // A container that holds a section may only become a section itself.
  const { listbox } = await openMenu(label)
  expect(optionRows(label, listbox)).toEqual([
    ['frame', '画框', 'disabled'],
    ['graphic', '图形', 'disabled'],
    ['group', '编组', 'disabled'],
    ['section', '分区', 'enabled'],
  ])
  await act(async () => { trigger(label)!.click() })

  // A disabled option never dispatches a command.
  await act(async () => { trigger(label)!.click() })
  const disabled = menu(label)!.querySelector<HTMLButtonElement>('[role="option"][data-value="frame"]')!
  await act(async () => { disabled.click() })
  await settle()
  expect(dispatched).toEqual([])
  expect(current.state.doc.nodes[group.id].kind).toBe('group')
})

test('#3524 and #3587 keep no native select in either converted control', () => {
  const source = (name: string) => readFileSync(new FileURL(`./${name}`, import.meta.url), 'utf8')
  const inspector = source('Inspector.tsx')
  const toolbar = source('CanvasFreehandToolbar.tsx')
  expect(inspector).not.toContain('<select className="sketch-container-type"')
  expect(toolbar).not.toContain('<select')
  expect(toolbar).not.toContain('<optgroup')
  expect(toolbar).toContain("from './AppSelect'")
})
