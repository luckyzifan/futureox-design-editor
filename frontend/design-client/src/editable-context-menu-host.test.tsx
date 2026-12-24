// Focused DOM/React contracts for #5826: no browser/Electron GUI claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { EditableContextMenuHost } from './EditableContextMenuHost'
import { interfacePreference } from './interface-preference'
import { installDom } from './test-dom'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ])
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  const { createRoot: create } = await import('react-dom/client')
  root = create(host)
  await act(async () => root.render(<EditableContextMenuHost />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  Reflect.deleteProperty(window as unknown as Record<string, unknown>, 'coreDesktop')
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function installTextBridge(perform: (command: string) => Promise<{ status: 'ok' }>) {
  const performTextCommand = vi.fn(perform)
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, performTextCommand },
  })
  return performTextCommand
}

function installQueryEnabled(implementation: (command: string) => boolean) {
  const query = vi.fn(implementation)
  Object.defineProperty(document, 'queryCommandEnabled', { configurable: true, value: query })
  return query
}

function contextMenu(target: Element) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 12, clientY: 18 })
  target.dispatchEvent(event)
  return event
}

function item(command: string) {
  return document.querySelector<HTMLButtonElement>(`.editable-context-menu [data-menu-command="${command}"]`)!
}

function flags() {
  return {
    undo: !item('undo').disabled,
    redo: !item('redo').disabled,
    cut: !item('cut').disabled,
    copy: !item('copy').disabled,
    paste: !item('paste').disabled,
    delete: !item('delete').disabled,
    selectAll: !item('selectAll').disabled,
  }
}

test('unfocused text inputs are focused before flags are evaluated and paste uses the host bridge', async () => {
  const input = document.createElement('input')
  input.value = 'hello world'
  document.body.append(input)
  input.setSelectionRange(0, 5)
  const other = document.createElement('button')
  document.body.append(other)
  other.focus()
  expect(document.activeElement).toBe(other)
  const queriedFocus: (Element | null)[] = []
  const query = installQueryEnabled(command => {
    queriedFocus.push(document.activeElement)
    return command !== 'paste'
  })
  const performTextCommand = installTextBridge(async () => ({ status: 'ok' }))

  let event!: Event
  await act(async () => { event = contextMenu(input) })
  expect(event.defaultPrevented).toBe(true)
  expect(query).toHaveBeenCalled()
  expect(queriedFocus.length).toBeGreaterThan(0)
  expect(queriedFocus.every(element => element === input)).toBe(true)
  expect(flags()).toEqual({ undo: true, redo: true, cut: true, copy: true, paste: true, delete: true, selectAll: true })

  await act(async () => {
    item('paste').click()
    await Promise.resolve()
  })
  expect(performTextCommand).toHaveBeenCalledWith('paste')
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(5)
})

test('numeric inputs fall back to select(), enable cut/copy/delete when non-empty, and never call setSelectionRange', async () => {
  const input = document.createElement('input')
  input.type = 'number'
  input.value = '123'
  document.body.append(input)
  expect(input.selectionStart).toBeNull()
  installQueryEnabled(() => false)
  const performTextCommand = installTextBridge(async () => ({ status: 'ok' }))
  const select = vi.fn()
  input.select = select
  const setSelectionRange = vi.fn()
  input.setSelectionRange = setSelectionRange

  await act(async () => { contextMenu(input) })
  expect(flags()).toEqual({ undo: false, redo: false, cut: true, copy: true, paste: true, delete: true, selectAll: false })

  await act(async () => {
    item('copy').click()
    await Promise.resolve()
  })
  expect(performTextCommand).toHaveBeenCalledWith('copy')
  expect(select).toHaveBeenCalledOnce()
  expect(setSelectionRange).not.toHaveBeenCalled()

  // Empty numeric inputs keep selection commands disabled.
  input.value = ''
  await act(async () => { contextMenu(input) })
  expect(flags().cut).toBe(false)
  expect(flags().copy).toBe(false)
  expect(flags().delete).toBe(false)
})

test('command flags are stored once when the menu opens and are not re-queried on rerender', async () => {
  const input = document.createElement('input')
  input.value = 'abc'
  document.body.append(input)
  input.setSelectionRange(0, 2)
  const query = installQueryEnabled(command => command !== 'paste')
  installTextBridge(async () => ({ status: 'ok' }))

  await act(async () => { contextMenu(input) })
  const countAfterOpen = query.mock.calls.length
  expect(flags()).toEqual({ undo: true, redo: true, cut: true, copy: true, paste: true, delete: true, selectAll: true })

  query.mockImplementation(() => false)
  await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
  expect(query.mock.calls.length).toBe(countAfterOpen)
  expect(item('undo').disabled).toBe(false)
  expect(item('paste').disabled).toBe(false)
})

test('contenteditable selection is restored before paste runs', async () => {
  const editor = document.createElement('div')
  editor.setAttribute('contenteditable', 'true')
  editor.textContent = 'abcdef'
  document.body.append(editor)
  const text = editor.firstChild as Text
  const range = document.createRange()
  range.setStart(text, 1)
  range.setEnd(text, 4)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  const performTextCommand = installTextBridge(async () => ({ status: 'ok' }))
  expect(window.getSelection()!.toString()).toBe('bcd')

  await act(async () => { contextMenu(editor) })
  expect(flags().paste).toBe(true)
  await act(async () => {
    item('paste').click()
    await Promise.resolve()
  })
  expect(performTextCommand).toHaveBeenCalledWith('paste')
  expect(window.getSelection()!.toString()).toBe('bcd')
})
