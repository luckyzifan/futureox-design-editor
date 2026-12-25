// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { buildAppMenuBarModel } from './app-menu-bar'
import { lastPluginLaunch, rememberLastPlugin, clearLastPlugin } from './plugins/last-plugin'
import { copySketchLayerIds, showSketchPluginsFolder } from './sketch-plugin-actions'
import { commandSearchEntries } from './command-search'
import { canvasContextItems } from './canvas-menu-model'
import { dispatchEditorCommand } from './editor-commands'
import type { ShortcutContext } from './shortcut-profiles'
import { SketchRunScriptDialog } from './SketchRunScriptDialog'
import { closeSketchRunScript, requestSketchRunScript } from './sketch-run-script-session'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []
beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  closeSketchRunScript()
  mount?.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

test('#4754 Sketch app menu model carries the native plugin menu commands without an Automation top-level', () => {
  const menus = buildAppMenuBarModel('sketch')
  expect(menus.map(menu => menu.label.en)).toEqual(['File', 'Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Plugins', 'View', 'Help'])
  const plugins = menus.find(menu => menu.id === 'plugins')!
  expect(plugins.items.flatMap(item => item.type === 'command' ? [item.command] : [])).toEqual([
    'sketch-run-script', 'sketch-run-last-plugin', 'plugins', 'sketch-show-plugins-folder',
    'sketch-start-mcp-server', 'automation-settings', 'sketch-copy-layer-id',
  ])
})

test('#4754 copy layer ids and show plugins folder route through desktop bridges safely', async () => {
  const doc = blank('Copy Layer IDs')
  const a = node('rectangle', 0, 0, 10, 10)
  const b = node('ellipse', 20, 0, 10, 10)
  doc.nodes[a.id] = a; doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc); editors.push(editor)
  const writes: unknown[] = []
  let showFolderCalls = 0
  const desktop = {
    clipboard: { write: async (value: unknown) => { writes.push(value); return { status: 'ok' as const } } },
    plugins: { showFolder: async () => { showFolderCalls += 1; return { status: 'ok' as const } } },
  } as unknown as DesktopBridge
  expect(await copySketchLayerIds(editor, desktop)).toBe(false)
  editor.select([a.id, b.id])
  expect(await copySketchLayerIds(editor, desktop)).toBe(true)
  expect(writes).toEqual([{ text: `${a.id}\n${b.id}` }])
  expect(await showSketchPluginsFolder(desktop)).toBe(true)
  expect(showFolderCalls).toBe(1)
})

test('#4754 remembers the last local plugin for Run Last Plugin', () => {
  const grant = '11111111-1111-4111-8111-111111111111'
  rememberLastPlugin({ grant, pluginId: 'com.example.last', command: 'run' })
  expect(lastPluginLaunch()).toEqual({ grant, pluginId: 'com.example.last', command: 'run' })
  clearLastPlugin()
  expect(lastPluginLaunch()).toBeNull()
  rememberLastPlugin({ grant: 'bad', pluginId: 'bad id' })
  expect(lastPluginLaunch()).toEqual({ pluginId: 'bad id' })
  clearLastPlugin()
  rememberLastPlugin({ grant: 'bad', pluginId: 'bad\u0000id' })
  expect(lastPluginLaunch()).toBeNull()
})

test('#4754 Run Script dialog executes a local Sketch script in the editor and closes', async () => {
  const doc = blank('Run Script Dialog')
  const editor = new Editor(doc); editors.push(editor)
  root = createRoot(mount!)
  await act(async () => { root!.render(<SketchRunScriptDialog editor={editor} />) })
  await act(async () => { requestSketchRunScript() })
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="sketch-run-script-input"]')!
  expect(textarea).toBeTruthy()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(textarea, "const sketch = require('sketch'); new sketch.ShapePath({ name: 'From Run Script', frame: { x: 12, y: 24, width: 48, height: 36 } })")
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-run"]')!.click() })
  await act(async () => { await vi.waitFor(() => expect(Object.values(editor.authoredDocument.nodes).some(n => n.name === 'From Run Script')).toBe(true)) })
  expect(document.querySelector('[data-testid="sketch-run-script-run"]')).toBeTruthy()
  await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Close')!.click() })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})


test('#6043 Copy Layer ID is available in the Sketch command bar and context menu', async () => {
  const doc = blank('Copy Layer ID entries')
  const a = node('rectangle', 0, 0, 10, 10)
  const b = node('ellipse', 20, 0, 10, 10)
  doc.nodes[a.id] = a; doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc); editors.push(editor)
  const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  expect(commandSearchEntries(editor, context, 'en').find(row => row.id === 'sketch-copy-layer-id')).toMatchObject({
    label: 'Copy Layer ID', disabled: true,
  })
  editor.select([a.id, b.id])
  expect(commandSearchEntries(editor, context, 'en').find(row => row.id === 'sketch-copy-layer-id')).toMatchObject({
    label: 'Copy Layer ID', disabled: false,
  })
  expect(canvasContextItems(editor, context, 'sketch', 'canvas').find(item => item.command === 'sketch-copy-layer-id')).toMatchObject({
    label: 'Copy Layer ID', disabled: false,
  })
  const writes: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { writes.push(text) } } })
  await dispatchEditorCommand(editor, 'sketch-copy-layer-id')
  expect(writes).toEqual([`${a.id}\n${b.id}`])
})
