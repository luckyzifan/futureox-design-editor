// @vitest-environment jsdom
// Focused #6042 contracts for Settings general controls, Data import/reveal,
// frame presets, toolbar customization, shortcuts and command-bar plugin rows.
// jsdom only; no Electron or physical-GPU claim.
import { installDom } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { SketchAssetBrowser } from './SketchAssetBrowser'
import type { Asset } from './sketch-assets'
import { SettingsDialog } from './SettingsDialog'
import { FramePresetsManager } from './FramePresetsManager'
import { customFramePresets, deleteCustomFramePreset, filterFramePresets, resetCustomFramePresets, CUSTOM_FRAME_PRESETS_KEY, createCustomFramePreset } from './frame-presets'
import { SketchWindowTools } from './SketchWindowTools'
import { interfacePreference } from './interface-preference'
import { dismissWarningDialog, warningDialogDismissed, WARNING_DIALOG_STORAGE_KEY } from './warning-dialog-preference'
import { resetSketchDataRevealTokens, removeGlobalSketchDataset, sketchDataRegistrySnapshot } from './sketch-data'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { dispatchEditorCommand } from './editor-commands'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { resolveShortcut, shortcutBindings } from './shortcut-profiles'
import { runCommandSearch, commandSearchEntries, filterCommandSearch } from './command-search'
import { acceptedDeclaredPlugins } from './plugins/catalog'
import { OPEN_PLUGINS_EVENT } from './plugins/open-plugins'
import type { ShortcutContext } from './shortcut-profiles'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('6042 remaining')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

const flush = async (rounds = 6) => {
  await act(async () => { for (let index = 0; index < rounds; index++) await Promise.resolve() })
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Node', 'Element', 'Event',
    'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'StorageEvent', 'localStorage', 'FileReader', 'Document',
    'File', 'Blob', 'CustomEvent',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {}, scrollTo() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  localStorage.clear()
  interfacePreference.reset()
  resetSketchDataRevealTokens()
  resetCustomFramePresets()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  resetSketchDataRevealTokens()
  resetCustomFramePresets()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const setInputValue = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
}

test('#6042 General settings persist document windows, command-bar replacement, App Icon, MCP Server and reset warning dialogs', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const status = vi.fn(async () => ({ enabled: false }))
  const enable = vi.fn(async () => ({ enabled: true }))
  const disable = vi.fn(async () => ({ enabled: false }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, automation: { status, enable, disable, onStatus: () => () => {} } },
  })
  const editor = makeEditor()
  await act(async () => root.render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="input" />))
  expect(document.querySelector('[data-testid="sketch-general-preferences-card"]')).not.toBeNull()

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="settings-document-windows"]')!.click() })
  const separate = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(option => option.dataset.value === 'separate')!
  await act(async () => separate.click())
  expect(interfacePreference.getSnapshot().documentWindows).toBe('separate')

  const replace = document.querySelector<HTMLInputElement>('[data-testid="sketch-command-bar-replace-components"]')!
  await act(async () => replace.click())
  expect(interfacePreference.getSnapshot().commandBarReplacesComponents).toBe(true)

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="settings-app-icon"]')!.click() })
  const dark = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(option => option.dataset.value === 'dark')!
  await act(async () => dark.click())
  expect(interfacePreference.getSnapshot().sketchAppIcon).toBe('dark')

  await flush()
  const mcp = document.querySelector<HTMLInputElement>('[data-testid="sketch-mcp-server-toggle"]')!
  expect(mcp.disabled).toBe(false)
  expect(mcp.checked).toBe(false)
  await act(async () => mcp.click())
  await flush()
  expect(enable).toHaveBeenCalledWith({ scope: 'write' })
  expect(document.querySelector<HTMLInputElement>('[data-testid="sketch-mcp-server-toggle"]')!.checked).toBe(true)
  await act(async () => document.querySelector<HTMLInputElement>('[data-testid="sketch-mcp-server-toggle"]')!.click())
  await flush()
  expect(disable).toHaveBeenCalledOnce()

  dismissWarningDialog('critical-warning')
  localStorage.setItem('forma.import-warning-dismissed.v1', '1')
  expect(warningDialogDismissed('critical-warning')).toBe(true)
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="reset-warning-dialogs"]')!.click())
  expect(warningDialogDismissed('critical-warning')).toBe(false)
  expect(localStorage.getItem(WARNING_DIALOG_STORAGE_KEY)).toBeNull()
  expect(localStorage.getItem('forma.import-warning-dismissed.v1')).toBeNull()
})

test('#6042 custom frame presets persist, filter, create and delete through Settings', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const preset = createCustomFramePreset('Watch UI', 220, 240)
  expect(customFramePresets().map(item => item.name)).toEqual(['Watch UI'])
  expect(JSON.parse(localStorage.getItem(CUSTOM_FRAME_PRESETS_KEY)!)[0]).toMatchObject({ name: 'Watch UI', width: 220, height: 240 })
  expect(filterFramePresets('', 'custom', 'sketch').map(item => item.name)).toEqual(['Watch UI'])
  expect(filterFramePresets('Watch', 'all', 'sketch').some(item => item.id === preset.id)).toBe(true)

  await act(async () => root.render(<FramePresetsManager />))
  const name = document.querySelector<HTMLInputElement>('[data-testid="frame-preset-name"]')!
  const width = document.querySelector<HTMLInputElement>('[data-testid="frame-preset-width"]')!
  const height = document.querySelector<HTMLInputElement>('[data-testid="frame-preset-height"]')!
  expect(width.type).toBe('text')
  expect(height.type).toBe('text')
  expect(document.querySelector<HTMLButtonElement>('[data-testid="create-frame-preset"]')!.disabled).toBe(true)
  await act(async () => { setInputValue(name, 'Card'); setInputValue(width, '320'); setInputValue(height, '180') })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="create-frame-preset"]')!.click() })
  expect(customFramePresets().map(item => item.name)).toEqual(['Watch UI', 'Card'])
  expect(document.querySelector(`[data-testid="frame-preset-row-${preset.id}"]`)).not.toBeNull()
  await act(async () => document.querySelector<HTMLButtonElement>(`[data-testid="delete-frame-preset-${preset.id}"]`)!.click())
  expect(customFramePresets().map(item => item.name)).toEqual(['Card'])
  expect(deleteCustomFramePreset('missing')).toBe(false)
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="reset-frame-presets"]')!.click())
  expect(customFramePresets().map(p=>p.name)).toEqual(['Card'])
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="confirm-reset-frame-presets"]')!.click())
  expect(customFramePresets()).toEqual([])
})

test('#6042 Data settings import dropped TXT/JSON, reveal original files, and list local data plugins', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const grant = '00000000-0000-4000-8000-000000000042'
  const manifest = JSON.stringify({
    name: 'Data Filler',
    identifier: 'data.filler',
    version: '1.0.0',
    commands: [{ name: 'Fill', identifier: 'fill', script: 'code.js' }],
  })
  const list = vi.fn(async () => ({
    status: 'ok' as const,
    plugins: [{
      grant,
      id: 'data.filler',
      name: 'Data Filler',
      displayName: 'Data Filler',
      manifestPath: 'DataFiller.sketchplugin/Contents/Sketch/manifest.json',
      manifestText: manifest,
    }],
  }))
  const revealPickedFile = vi.fn(async () => ({ status: 'ok' as const }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, plugins: { list, onChanged: () => () => {} }, revealPickedFile },
  })
  const editor = makeEditor()
  await act(async () => root.render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="data" desktop />))
  await flush()
  const panel = document.querySelector<HTMLElement>('[data-testid="sketch-data-settings-panel"]')!
  expect(panel.querySelector('[data-testid="sketch-data-plugins"]')?.textContent).toContain('Data Filler')

  const token = '123e4567-e89b-12d3-a456-426614174000'
  const file = new File(['Ada\nGrace'], 'people.txt', { type: 'text/plain' })
  Object.defineProperty(file, 'revealToken', { value: token, configurable: true })
  Object.defineProperty(file, 'text', { value: async () => 'Ada\nGrace', configurable: true })
  const transfer = { types: ['Files'], files: [file] }
  const fire = (type: string) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    panel.dispatchEvent(event)
  }
  await act(async () => { fire('dragover'); fire('drop') })
  await vi.waitFor(() => expect(panel.querySelector('[data-testid^="sketch-data-reveal-"]')).toBeTruthy())
  const reveal = panel.querySelector<HTMLButtonElement>('[data-testid^="sketch-data-reveal-"]')!
  const row = reveal.closest<HTMLElement>('.sketch-data-settings-row')!
  const datasetId = row.dataset.datasetId!
  expect(row.textContent).toContain('people')
  expect(sketchDataRegistrySnapshot().datasets.some(dataset => dataset.id === datasetId)).toBe(true)
  await act(async () => reveal.click())
  expect(revealPickedFile).toHaveBeenCalledWith(token)
  removeGlobalSketchDataset(datasetId)
})

test('#6042 toolbar customization supports per-tool toggles and icon+text mode', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  localStorage.removeItem('futureox.sketch.toolbar.groups.v1')
  localStorage.removeItem('futureox.sketch.toolbar.preferences.v1')
  const editor = makeEditor()
  const noop = () => {}
  await act(async () => root.render(<SketchWindowTools editor={editor} disabled={false} onPresets={noop} onImages={noop}
    onSystems={noop} onShapeBuilder={noop} onSection={noop} onEditText={noop} onPreview={noop} />))
  const toolbar = document.querySelector<HTMLElement>('.sketch-window-tools')!
  await act(async () => { toolbar.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 20, button: 2 })) })
  await act(async () => { document.querySelector<HTMLButtonElement>('.sketch-toolbar-context-menu [data-menu-command="customize-toolbar"]')!.click() })
  const popover = document.querySelector<HTMLElement>('[data-testid="sketch-customize-toolbar-popover"]')!
  expect(popover).not.toBeNull()
  const labels = popover.querySelector<HTMLInputElement>('[data-testid="sketch-toolbar-labels-toggle"]')!
  await act(async () => labels.click())
  expect(toolbar.dataset.toolbarLabels).toBe('true')
  expect(toolbar.querySelector('.sketch-toolbar-label')).not.toBeNull()
  expect(toolbar.querySelector('[data-sketch-create="pen"]')).not.toBeNull()
  await act(async () => popover.querySelector<HTMLInputElement>('[data-toolbar-item-toggle="vector"]')!.click())
  expect(toolbar.querySelector('[data-sketch-create="pen"]')).toBeNull()
  await act(async () => popover.querySelector<HTMLButtonElement>('.sketch-customize-toolbar-reset')!.click())
  expect(toolbar.querySelector('[data-sketch-create="pen"]')).not.toBeNull()
  expect(toolbar.dataset.toolbarLabels).toBeUndefined()
})

test('#6042 Sketch shortcuts expose Deselect, Run Script and Run Last Plugin across platforms and clear selection from an input', async () => {
  const base = { repeat: false, isComposing: false, defaultPrevented: false }
  const mac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  const linux: ShortcutContext = { profile: 'sketch-like', platform: 'linux', desktop: true, uiMode: 'sketch' }
  expect(shortcutBindings(mac).find(binding => binding.command === 'sketch-run-script')).toMatchObject({ combo: 'Ctrl+Shift+K' })
  expect(shortcutBindings(mac).find(binding => binding.command === 'sketch-run-last-plugin')).toMatchObject({ combo: 'Ctrl+Shift+R' })
  expect(shortcutBindings(linux).find(binding => binding.command === 'sketch-run-script')).toMatchObject({ combo: 'Alt+Shift+K' })
  expect(shortcutBindings(linux).find(binding => binding.command === 'sketch-run-last-plugin')).toMatchObject({ combo: 'Alt+Shift+L' })
  expect(shortcutBindings(linux).find(binding => binding.command === 'sketch-deselect')).toMatchObject({ combo: 'Mod+Escape' })
  expect(resolveShortcut({ ...base, key: 'Escape', code: 'Escape', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, mac)?.command).toBe('sketch-deselect')
  expect(resolveShortcut({ ...base, key: 'k', code: 'KeyK', metaKey: false, ctrlKey: false, altKey: true, shiftKey: true }, linux)?.command).toBe('sketch-run-script')
  expect(shortcutBindings(mac).find(binding => binding.command === 'sketch-run-last-plugin')).toBeTruthy()

  const doc = blank('Deselect')
  const shape = node('rectangle', 0, 0, 40, 40)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  const input = document.createElement('input')
  document.body.append(input)
  input.focus()
  const prevented = vi.fn()
  const handled = await dispatchEditorShortcut(editor, {
    ...base, key: 'Escape', code: 'Escape', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false,
    target: input, preventDefault: prevented,
  }, mac)
  expect(handled).toBe(true)
  expect(prevented).toHaveBeenCalledOnce()
  expect(editor.state.selection).toEqual([])
})

test('#6042 Command Bar lists plugin subcommands and forwards the chosen command id', async () => {
  const grant = '00000000-0000-4000-8000-000000000043'
  const manifest = JSON.stringify({
    id: 'commands.plugin', name: 'Commands Plugin', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    menu: [{ command: 'alpha-command', name: 'Alpha Command' }, { command: 'beta-command', name: 'Beta Command' }],
  })
  const plugins = acceptedDeclaredPlugins([{ grant, manifestText: manifest }])
  const editor = makeEditor()
  const context: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  const rows = commandSearchEntries(editor, context, 'en', { plugins }).filter(entry => entry.action.kind === 'run-plugin')
  expect(rows.map(entry => entry.label)).toEqual(['Commands Plugin: Alpha Command', 'Commands Plugin: Beta Command'])
  expect(rows.map(entry => entry.action.kind === 'run-plugin' ? entry.action.command : undefined)).toEqual(['alpha-command', 'beta-command'])
  expect(filterCommandSearch(commandSearchEntries(editor, context, 'en', { plugins }), 'Beta Command').some(entry => entry.id === rows[1].id)).toBe(true)
  const events: Array<{ grant?: string; command?: string }> = []
  const listener = (event: Event) => { events.push((event as CustomEvent).detail) }
  window.addEventListener(OPEN_PLUGINS_EVENT, listener)
  try {
    await runCommandSearch(editor, rows[1], context)
  } finally { window.removeEventListener(OPEN_PLUGINS_EVENT, listener) }
  expect(events).toEqual([{ grant, command: 'beta-command' }])
})


test('#6042 Sketch Inspector Round to Pixel quick button and Show Slices preference are active', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', figmaShowSlices: true })
  const doc = blank('Pixel commands')
  const rect = node('rectangle', 10.4, 20.6, 30.5, 40.2)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = makeEditor(doc)
  editor.select([rect.id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  const button = document.querySelector<HTMLButtonElement>('[data-testid="inspector-round-to-pixel"]')!
  expect(button.getAttribute('aria-label')).toBe('Round to Pixel')
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  const box = editor.selectionBounds()!
  expect([box.x, box.y, box.width, box.height].every(Number.isInteger)).toBe(true)
  expect(commandSearchEntries(editor, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }, 'en').some(entry => entry.id === 'toggle-show-slices')).toBe(true)
  await act(async () => { await dispatchEditorCommand(editor, 'toggle-show-slices') })
  expect(interfacePreference.getSnapshot().figmaShowSlices).toBe(false)
})


test('#6042 Assets View list rows, Alt-click recursive groups, Collapse All, Insert and Copy CSS work', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Assets')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.designSystem.styles.item = { name: 'Group/Child/Item', kind: 'paint', value: [paint('#112233')] }
  const editor = makeEditor(doc)
  const insert = vi.fn()
  const write = vi.fn(async (_payload?: { text?: string }) => ({ status: 'ok' as const }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, clipboard: { write } } })
  const items: Asset[] = [{ id: 'item', name: 'Group/Child/Item' }]
  await act(async () => root.render(<SketchAssetBrowser editor={editor} doc={doc} items={items} category="layer" id="assets" title="Layer styles" icon={null} needle="" empty="none" en actions={() => null} insert={insert} returnToCanvas={() => {}} viewMode="list" />))
  const list = document.querySelector<HTMLUListElement>('ul[data-list-mode="true"]')!
  expect(list).not.toBeNull()
  expect(list.dataset.listMode).toBe('true')
  const chevron = document.querySelector<HTMLButtonElement>('.asset-chevron[aria-label="Group"]')!
  expect(chevron).not.toBeNull()
  expect(document.querySelector('.asset-folder[title="Group/Child"]')).toBeNull()
  await act(async () => { chevron.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, altKey: true })) })
  expect(document.querySelector('.asset-folder[title="Group/Child"]')).not.toBeNull()
  const collapseAll = document.querySelector<HTMLButtonElement>('[data-testid="collapse-all-groups"]')!
  expect(collapseAll.disabled).toBe(false)
  await act(async () => collapseAll.click())
  expect(document.querySelector('.asset-folder[title="Group/Child"]')).toBeNull()
  expect(document.querySelector<HTMLButtonElement>('.asset-chevron[aria-label="Group"]')?.getAttribute('aria-expanded')).toBe('false')

  const openMenu = async () => {
    const card = document.querySelector<HTMLButtonElement>('.asset-select[data-asset-id="item"]')!
    await act(async () => { card.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })) })
  }
  await openMenu()
  const menuItems = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  expect(menuItems.some(item => item.textContent?.includes('Insert'))).toBe(true)
  expect(menuItems.some(item => item.textContent?.includes('Copy CSS'))).toBe(true)
  await act(async () => menuItems.find(item => item.textContent?.includes('Copy CSS'))!.click())
  await vi.waitFor(() => expect(write).toHaveBeenCalled())
  expect(write.mock.calls[0]?.[0]?.text).toContain('#112233')
  await openMenu()
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Insert'))!.click())
  expect(insert).toHaveBeenCalledWith(items[0])
})
