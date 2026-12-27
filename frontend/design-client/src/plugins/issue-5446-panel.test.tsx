import { installDom, installTestGlobals } from '../test-dom'
import { zipSync, strToU8 } from 'fflate'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node } from '../model'
import { Inspector } from '../Inspector'
import { PluginPanel } from './PluginPanel'
import { openPlugin, parsePluginManifest } from './rich-host'

let root: Root
let mount: HTMLDivElement
let dom: ReturnType<typeof installDom>
const editors: Editor[] = []

beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'Event', 'KeyboardEvent', 'MouseEvent'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  mount = document.createElement('div')
  document.body.append(mount)
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  dom.window.localStorage.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  dom.window.close()
})

test('#5446/#8172 pure-local PluginPanel hides online Discover tab even when host exposes catalog and filters installed local plugins', async () => {
  const catalog = vi.fn(async ({ source }: { source: 'figma' | 'sketch' }) => ({
    status: 'ok' as const, source, truncated: false, fetchedAt: 1,
    items: [{ id: 'figma-1', source, title: 'Catalog Tool', description: 'x', version: '2.0.0', downloadable: true }],
  }))
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant: '00000000-0000-4000-8000-000000000001', manifestText: JSON.stringify({ name: 'Catalog Tool', id: 'com.example.catalog', api: '1.0.0', main: 'code.js', editorType: ['figma'] }), name: 'Catalog Tool', displayName: 'Catalog Tool', editorType: ['figma'], capabilities: [] }] }),
      catalog,
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => { root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => expect(document.body.textContent).toContain('Catalog Tool'))
  expect(document.querySelector('[data-testid="plugin-tab-discover"]')).toBeNull()
  expect(catalog).not.toHaveBeenCalled()
  expect(document.querySelector('[data-testid="plugin-installed-search"]')).toBeTruthy()
})

test('closing the panel or switching layout cancels an unanswered plugin prompt and clears running state', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = new (await import('../engine')).Editor(blank('Prompt cancel layout'))
  editors.push(editor)
  const manifest = {
    name: 'Sketch Prompt Layout', identifier: 'sketch.prompt.layout',
    commands: [{ identifier: 'ask', name: 'Ask', script: 'ask.js', handler: 'onRun' }],
  }
  const script = `
    const sketch = require('sketch')
    const UI = require('sketch/ui')
    function onRun() {
      UI.getInputFromUser('Cancel on layout switch?', { initialValue: 'New' }, function () {})
    }
  `
  const entries: Record<string, Uint8Array> = {
    'PromptLayout.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(manifest)),
    'PromptLayout.sketchplugin/Contents/Sketch/ask.js': strToU8(script),
  }
  await act(async () => { root.render(<PluginPanel editor={editor} onClose={() => {}} />) })
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')!
  const bytes = zipSync(entries)
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'prompt.zip', arrayBuffer: async () => bytes.buffer }] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
  await act(async () => { root.render(<PluginPanel editor={editor} open={false} onClose={() => {}} />) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
    expect(document.querySelector('[data-testid="plugin-archive"]')).toBeNull()
  })
  // Reopening must not retain a stuck running state.
  await act(async () => { root.render(<PluginPanel editor={editor} open onClose={() => {}} />) })
  await vi.waitFor(() => {
    const stop = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop plugin')
    expect(stop).toBeUndefined()
    expect(document.querySelector('.plugin-panel')?.getAttribute('data-running')).toBe('false')
  })
})

test('Sketch layout hides the Figma sample button and Figma relaunch inspector section', async () => {
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await act(async () => { root.render(<PluginPanel editor={{} as Editor} desktop={{ plugins: { list: async () => ({ status: 'ok' as const, plugins: [] }) } } as unknown as DesktopBridge} onClose={() => {}} />) })
  await act(async () => { await Promise.resolve() })
  expect([...document.querySelectorAll('button')].some(button => button.textContent === 'Run sample plugin')).toBe(false)
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-dev-tools-toggle"]')?.click() })
  expect([...document.querySelectorAll('button')].some(button => button.textContent === 'Run sample plugin')).toBe(false)

  const editor = new (await import('../engine')).Editor(blank('Relaunch layout'))
  editors.push(editor)
  const rect = node('rectangle', 0, 0, 100, 100)
  editor.change('Add rect', doc => { doc.nodes[rect.id] = rect; doc.pages[0].children.push(rect.id) })
  editor.set({ selection: [rect.id] })
  const run = await openPlugin(editor, {
    manifest: parsePluginManifest({ name: 'Relaunch', id: 'local.relaunch.gate', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
    main: `figma.currentPage.selection[0].setRelaunchData({ edit: 'Edit this layer' }); figma.closePlugin()`,
    ui: null,
  })
  run.close()
  await act(async () => { root.render(<Inspector editor={editor} onRelaunchPlugin={() => {}} />) })
  expect(document.querySelector('[data-testid="inspector-relaunch-section"]')).toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="inspector-relaunch-section"]')).toBeTruthy())
})
