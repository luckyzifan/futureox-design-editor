// @vitest-environment jsdom
// Issue #4802: Sketch native shortcut routing, closed-tab reopening in the
// document sidebar, Edit Parent Component, Reset Overrides, and non-mac text
// shortcuts. DOM-level checks only; no Electron window or GPU run is exercised.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorShortcut, resolveEditorShortcut } from './editor-shortcuts'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint } from './model'
import { emptySystem } from './design-system'
import { resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { WorkspaceTabs } from './WorkspaceTabs'
import type { DesktopSession, WorkspaceTab } from './desktop-session'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function key(value: string, code: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey & { target: EventTarget | null; preventDefault(): void } {
  return { key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {}, ...overrides }
}

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

test('sidebar WorkspaceTabs reopens a closed document with Mod+Shift+T', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  let tabs: WorkspaceTab[] = [
    { id: 'alpha', name: 'Alpha', persisted: true },
    { id: 'beta', name: 'Beta', persisted: true },
  ]
  const listeners = new Set<() => void>()
  const reopened: string[] = []
  const session = {
    subscribeTabs(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    tabsSnapshot: () => tabs,
    async requestWorkspaceTab(id: string) {
      reopened.push(id)
      if (!tabs.some(tab => tab.id === id)) {
        tabs = [...tabs, { id, name: id === 'beta' ? 'Beta' : 'Alpha', persisted: true }]
        listeners.forEach(listener => listener())
      }
      return true
    },
    async closeWorkspaceTab(id: string) {
      tabs = tabs.filter(tab => tab.id !== id)
      listeners.forEach(listener => listener())
      return true
    },
    async replace() { return false },
  } as unknown as DesktopSession
  const editor = new Editor(blank('Alpha'))
  editors.push(editor)
  await act(async () => { root!.render(<WorkspaceTabs session={session} activeId="alpha" editor={editor} sidebar />) })
  const closeBeta = [...document.querySelectorAll<HTMLButtonElement>('.workspace-tab-close')][1]
  await act(async () => { closeBeta.click() })
  expect(tabs.map(tab => tab.id)).toEqual(['alpha'])
  const event = new KeyboardEvent('keydown', { key: 't', code: 'KeyT', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })
  await act(async () => { window.dispatchEvent(event) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(event.defaultPrevented).toBe(true)
  expect(reopened).toEqual(['beta'])
  expect(tabs.map(tab => tab.id)).toEqual(['alpha', 'beta'])
})

test('Sketch binds Edit Parent Component and Reset Overrides with the native menu chords', () => {
  for (const platform of ['mac', 'windows', 'linux'] as const) {
    const context: ShortcutContext = { profile: 'sketch-like', platform, uiMode: 'sketch', desktop: true }
    const mod = platform === 'mac' ? { metaKey: true } : { ctrlKey: true }
    expect(resolveShortcut(key('Enter', 'Enter', { ...mod, shiftKey: true }), context)?.command).toBe('edit-parent-component')
    if (platform === 'mac') {
      expect(resolveShortcut(key('s', 'KeyS', { ctrlKey: true, altKey: true }), context)?.command).toBe('sketch-style-reset')
    } else {
      // On Windows/Linux Ctrl+Alt+S belongs to boolean-subtract; Reset Overrides uses Ctrl+Alt+Shift+R (#5155).
      expect(resolveShortcut(key('s', 'KeyS', { ctrlKey: true, altKey: true }), context)?.command).toBe('boolean-subtract')
      expect(resolveShortcut(key('r', 'KeyR', { ctrlKey: true, altKey: true, shiftKey: true }), context)?.command).toBe('sketch-style-reset')
    }
  }
})

test('Edit Parent Component selects the enclosing component instead of entering vector point editing', async () => {
  const doc = blank('Parent component')
  const master = node('frame', 0, 0, 120, 80)
  master.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 30, 30)
  master.children = [child.id]
  const ordinary = node('rectangle', 200, 10, 30, 30)
  doc.nodes[master.id] = master
  doc.nodes[child.id] = child
  doc.nodes[ordinary.id] = ordinary
  doc.pages[0].children = [master.id, ordinary.id]
  const editor = new Editor(doc)
  editors.push(editor)

  editor.select([child.id])
  await dispatchEditorCommand(editor, 'edit-parent-component')
  expect(editor.state.selection).toEqual([master.id])
  expect(editor.state.tool).toBe('select')

  editor.select([ordinary.id])
  await dispatchEditorCommand(editor, 'edit-parent-component')
  expect(editor.state.selection).toEqual([ordinary.id])
  expect(editor.state.tool).toBe('select')
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])
})

test('Ctrl+Alt+S resets a Sketch shared style override through the shortcut dispatcher', async () => {
  const doc = blank('Shared style reset')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const text = node('text', 20, 20, 140, 32)
  text.name = 'Headline'
  text.text = 'Hello'
  text.fontSize = 24
  text.textStyle = { ...defaultTextStyle(), align: 'center' }
  text.fills = [paint('#cc1122')]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([text.id])
  await dispatchEditorCommand(editor, 'sketch-style-create')
  editor.update([text.id], layer => { layer.fontSize = 30 }, 'Override size')
  const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  await act(async () => {
    expect(await dispatchEditorShortcut(editor, key('ß', 'KeyS', { ctrlKey: true, altKey: true }), context)).toBe(true)
  })
  expect(editor.state.doc.nodes[text.id].fontSize).toBe(24)
})

test('Sketch Shift+Mod+O outlines a selected layer while the File > Open menu row stays display-only', () => {
  const doc = blank('Outline chord')
  const text = node('text', 0, 0, 80, 24)
  text.text = 'Hello'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  const chord = key('O', 'KeyO', { metaKey: true, shiftKey: true })
  expect(resolveEditorShortcut(editor, chord, context)).toBeNull()
  editor.select([text.id])
  expect(resolveEditorShortcut(editor, chord, context)).toMatchObject({ command: 'outline-stroke' })
})

test('Windows and Linux Sketch resolve the six text-menu shortcuts shown by the native menu', () => {
  for (const platform of ['windows', 'linux'] as const) {
    const context: ShortcutContext = { profile: 'sketch-like', platform, uiMode: 'sketch', desktop: true }
    const chord = (value: string, code: string, extra: Partial<ShortcutKey> = {}) => resolveShortcut(key(value, code, { ctrlKey: true, ...extra }), context)?.command
    expect(chord('t', 'KeyT')).toBe('text-change-typeface')
    expect(chord('7', 'Digit7', { shiftKey: true })).toBe('text-numbered-list')
    expect(chord('8', 'Digit8', { shiftKey: true })).toBe('text-bullet-list')
    expect(chord('{', 'BracketLeft', { shiftKey: true })).toBe('text-align-left')
    expect(chord('|', 'Backslash', { shiftKey: true })).toBe('text-align-center')
    expect(chord('}', 'BracketRight', { shiftKey: true })).toBe('text-align-right')
  }
})
