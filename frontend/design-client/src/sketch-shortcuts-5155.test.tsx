// @vitest-environment jsdom
// Issue #5155: Sketch Command Bar chrome commands, custom command-bar chord
// validation/override sync, Figma Draw Q isolation, Sketch shortcut reference
// and context-menu chords, and Windows/Linux collision fixes. DOM/logic only.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { registerChromeCommands, type ChromeCommand } from './chrome-commands'
import { closeCommandSearch } from './command-search-session'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { Editor } from './engine'
import { interfacePreference, isSketchCommandBarCombo } from './interface-preference'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { blank, node } from './model'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, recordShortcutUse, requestShortcutReference } from './shortcut-reference-session'
import { applyShortcutOverride, shortcutConflictCommand } from './shortcut-customization'
import { shortcutPreference } from './shortcut-preference'
import { recordSketchCommandBar, resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')

function key(value: string, code: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return { key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false, ...overrides }
}
function setPlatform(platform: string) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
}
function mount(element: ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return act(async () => { root!.render(element) })
}
function scenarioEditor(selected = true) {
  const doc = blank('Sketch 5155')
  const shape = node('rectangle', 10, 20, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editors.push(editor)
  if (selected) editor.select([shape.id])
  return { editor, shape }
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  registerChromeCommands(undefined)
  closeCommandSearch()
  closeShortcutReference(false)
  setPlatform('MacIntel')
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  registerChromeCommands(undefined)
  closeCommandSearch()
  closeShortcutReference(false)
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
})

test('#5155.1 Sketch command bar routes sidebar/tab chrome commands and dedupes border rows', async () => {
  const calls: string[] = []
  registerChromeCommands(new Proxy({}, {
    get: (_target, name) => () => { calls.push(String(name)); return true },
  }) as Record<ChromeCommand, () => boolean>)
  const { editor } = scenarioEditor(false)
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  const ids = ['toggle-left-sidebar', 'toggle-right-inspector', 'toggle-both-sidebars', 'sketch-design-tab', 'sketch-prototype-tab'] as const
  const entries = commandSearchEntries(editor, context, 'zh-CN')
  for (const id of ids) {
    const entry = entries.find(item => item.id === id)
    expect(entry, id).toBeDefined()
    await act(async () => { await runCommandSearch(editor, entry!, context) })
  }
  expect(calls).toEqual([...ids])
  expect(resolveShortcut(key('3', 'Digit3', { metaKey: true, altKey: true }), context)?.command).toBe('toggle-both-sidebars')

  const paintIds = entries.filter(item => item.id === 'style-add-border' || item.id === 'style-add-stroke').map(item => item.id)
  expect(paintIds).toEqual(['style-add-border'])
  expect(entries.find(item => item.id === 'style-add-border')?.label).toBe('添加边框')
})

test('#5155.2 command bar recorder accepts punctuation/digits/space, rejects Mod+. and syncs open-command-search overrides', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchCommandBar: 'Mod+K', shortcutOverrides: { figma: {}, sketch: {} } })
  shortcutPreference.set('sketch-like')
  expect(isSketchCommandBarCombo('Mod+/')).toBe(true)
  expect(isSketchCommandBarCombo('Mod+Space')).toBe(true)
  expect(isSketchCommandBarCombo('Mod+1')).toBe(true)
  expect(isSketchCommandBarCombo('Mod+.')).toBe(false)
  expect(isSketchCommandBarCombo('Mod+ArrowUp')).toBe(false)
  expect(recordSketchCommandBar(key('/', 'Slash', { metaKey: true }))).toBe('Mod+/')
  expect(recordSketchCommandBar(key('9', 'Digit9', { metaKey: true }))).toBe('Mod+9')
  expect(recordSketchCommandBar(key(' ', 'Space', { metaKey: true }))).toBe('Mod+Space')
  expect(recordSketchCommandBar(key('.', 'Period', { metaKey: true }))).toBeUndefined()
  expect(recordSketchCommandBar(key(';', 'Semicolon', { metaKey: true }))).toBeUndefined()

  const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  expect(shortcutConflictCommand('Mod+.', 'open-command-search', context)).toBe('toggle-ui')
  expect(applyShortcutOverride('open-command-search', 'Mod+.', context)).toEqual({ ok: false, reason: 'conflict', command: 'toggle-ui' })
  expect(applyShortcutOverride('open-command-search', 'Mod+/', context)).toEqual({ ok: true })

  interfacePreference.set({ sketchCommandBar: 'Mod+K', shortcutOverrides: { figma: {}, sketch: {} } })
  await mount(<KeyboardProfileSettings />)
  const input = () => document.querySelector<HTMLInputElement>('[data-testid="sketch-command-key"]')!
  expect(input().value).toBe('⌘K')
  const edit = document.querySelector<HTMLButtonElement>('[data-testid="shortcut-edit-open-command-search"]')!
  await act(async () => { edit.click() })
  await act(async () => {
    edit.dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(interfacePreference.getSnapshot().shortcutOverrides.sketch['open-command-search']).toBe('Mod+/')
  expect(input().value).toBe('⌘/')
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-reset-command-key"]')!.click() })
  expect(interfacePreference.getSnapshot().sketchCommandBar).toBe('Mod+K')
  expect(interfacePreference.getSnapshot().shortcutOverrides.sketch['open-command-search']).toBeUndefined()
  expect(input().value).toBe('⌘K')
})

test('#5155.4 Sketch drops the Figma Draw Q lasso, references Sketch chords, and fixes context-menu collapse labels', async () => {
  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  const figmaDraw: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', figmaDraw: true }
  expect(resolveShortcut(key('q', 'KeyQ'), sketch)).toBeNull()
  expect(resolveShortcut(key('q', 'KeyQ'), figmaDraw)?.command).toBe('set-tool-vector-lasso')

  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  shortcutPreference.set('sketch-like')
  await mount(<ShortcutReference />)
  await act(async () => { requestShortcutReference(document.body) })
  const panel = () => document.querySelector<HTMLElement>('.shortcut-reference')!
  const tab = (label: string) => [...panel().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === label)!
  const row = (command: string) => panel().querySelector<HTMLElement>(`[data-shortcut-command="${command}"]`)!
  await act(async () => { tab('File and window').click() })
  expect(row('preview-prototype').querySelector('kbd')?.textContent).toBe('⌘P')
  expect(row('print-document').querySelector('kbd')).toBeNull()
  expect(row('open').querySelector('kbd')?.textContent).toBe('⇧⌘O')
  await act(async () => { tab('Edit and selection').click() })
  expect(row('collapse-layers').querySelector('kbd')?.textContent).toBe('⌃⌘C')
  expect(row('collapse-layers').textContent).not.toContain('⌥ L')
  await act(async () => { tab('View').click() })
  expect(row('toggle-both-sidebars').querySelector('kbd')?.textContent).toBe('⌥⌘3')
  expect(row('toggle-ui').querySelector('kbd')?.textContent).toBe('⌘.')
  expect(row('sketch-show-canvas').querySelector('kbd')?.textContent).toBe('⌃1')
  expect(row('sketch-show-assets').querySelector('kbd')?.textContent).toBe('⌃2')

  await act(async () => { root!.unmount() })
  const { editor } = scenarioEditor()
  root = createRoot(host!)
  await act(async () => {
    root!.render(<CanvasContextMenu editor={editor} x={10} y={10} worldPoint={{ x: 0, y: 0 }} origin="layers"
      onClose={() => {}} onCollapseLayers={() => {}} />)
  })
  const collapse = document.querySelector<HTMLButtonElement>('[data-menu-command="collapse-layers"]')
  expect(collapse?.querySelector('kbd')?.textContent).toBe('⌃⌘C')
})

test('#5155.5 Windows/Linux Sketch resolves collision-free native chords', () => {
  for (const platform of ['windows', 'linux'] as const) {
    const context: ShortcutContext = { profile: 'sketch-like', platform, desktop: true, uiMode: 'sketch' }
    const chord = (value: string, code: string, extra: Partial<ShortcutKey> = {}) =>
      resolveShortcut(key(value, code, { ctrlKey: true, ...extra }), context)?.command
    expect(resolveShortcut(key('I', 'KeyI', { shiftKey: true }), context)?.command, platform).toBe('set-tool-eyedropper')
    expect(chord('c', 'KeyC'), platform).toBe('copy')
    expect(chord('s', 'KeyS', { altKey: true }), platform).toBe('boolean-subtract')
    expect(chord('r', 'KeyR', { altKey: true, shiftKey: true }), platform).toBe('sketch-style-reset')
    expect(chord('t', 'KeyT', { altKey: true }), platform).toBe('sketch-transform')
    expect(chord('t', 'KeyT', { altKey: true, shiftKey: true }), platform).toBe('decrease-letter-spacing')
    expect(chord('l', 'KeyL', { altKey: true }), platform).toBe('remove-auto-layout')
    expect(chord('l', 'KeyL', { altKey: true, shiftKey: true }), platform).toBe('increase-letter-spacing')
    expect(chord(']', 'BracketRight'), platform).toBe('bring-forward')
    expect(chord(']', 'BracketRight', { altKey: true }), platform).toBe('bring-to-front')
    expect(chord('ArrowUp', 'ArrowUp', { altKey: true, shiftKey: true }), platform).toBe('sketch-move-up')
    expect(resolveShortcut(key('u', 'KeyU'), context)?.command).toBe('set-tool-rounded-rectangle')
  }
})

test('#7737 keyboard reference follows an explicit profile, preserves usage and focuses search once', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.setMode('sketch-like')
  await mount(<ShortcutReference />)
  await act(async () => { requestShortcutReference(document.body) })
  const panel = document.querySelector<HTMLElement>('.shortcut-reference')!
  const tab = (title: string) => [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent === title)
  const row = (id: string) => panel.querySelector<HTMLElement>(`[data-shortcut-command="${id}"]`)!
  expect(document.activeElement).toBe(panel.querySelector('input[type="search"]'))
  expect(tab('Layout')).toBeUndefined()
  await act(async () => tab('File and window')!.click())
  expect(row('open').querySelector('kbd')?.textContent).toBe('⇧⌘O')
  expect(row('print-document').querySelector('dd')?.textContent).toBe('not supported')
  expect(row('preview-prototype').querySelector('kbd')?.textContent).toBe('⌘P')
  const view = tab('View')!
  await act(async () => { view.focus(); view.click() })
  await act(async () => recordShortcutUse({ command: 'toggle-ui', combo: 'Mod+.' }))
  expect(row('toggle-ui').querySelector('kbd')?.dataset.used).toBe('true')
  expect(document.activeElement).toBe(view)
  await act(async () => shortcutPreference.reset())
  expect(tab('Layout')).toBeTruthy()
})

test('#7737 Figma shortcuts in Sketch chrome use the selected keyboard layout in dispatch and the reference', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', figmaKeyboardLayout: 'de-qwertz' })
  shortcutPreference.setMode('figma-like')
  await mount(<ShortcutReference />)
  await act(async () => { requestShortcutReference(document.body) })
  const panel = document.querySelector<HTMLElement>('.shortcut-reference')!
  const tab = (title: string) => [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent === title)!
  const chord = (id: string) => panel.querySelector(`[data-shortcut-command="${id}"] kbd`)?.textContent
  expect(tab('Layout')).toBeTruthy()
  await act(async () => tab('Layout').click())
  expect(panel.querySelector('[data-testid="shortcut-reference-keyboard-layout"]')).toBeTruthy()
  await act(async () => tab('File and window').click())
  expect(chord('open')).toBe('⌘O')
  expect(chord('print-document')).toBe('⌘P')
  await act(async () => tab('View').click())
  expect(chord('toggle-ui')).toBe('⌘.')
  expect(resolveShortcut(key('.', 'Period', { metaKey: true }), {
    profile: 'figma-like', profileExplicit: true, uiMode: 'sketch', platform: 'mac',
  })?.command).toBe('toggle-ui')
})
