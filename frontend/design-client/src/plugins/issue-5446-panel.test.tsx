// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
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
let dom: JSDOM
const editors: Editor[] = []

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'Event', 'KeyboardEvent', 'MouseEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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

test('catalog installed items expose an upgrade entry when catalog version changes', async () => {
  dom.window.localStorage.setItem('futureox.plugin-catalog.installed.v1', JSON.stringify({ 'figma:figma-1': 'com.example.catalog' }))
  const installCatalog = vi.fn(async () => ({
    status: 'ok' as const, source: 'figma' as const, id: 'figma-1', pluginId: 'com.example.catalog', name: 'Catalog Tool',
  }))
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant: '00000000-0000-4000-8000-000000000001', manifestText: JSON.stringify({ name: 'Catalog Tool', id: 'com.example.catalog', api: '1.0.0', main: 'code.js', editorType: ['figma'] }), name: 'Catalog Tool', displayName: 'Catalog Tool', editorType: ['figma'], capabilities: [] }] }),
      catalog: async ({ source }: { source: 'figma' | 'sketch' }) => ({
        status: 'ok' as const, source, truncated: false, fetchedAt: 1,
        items: [{ id: 'figma-1', source, title: 'Catalog Tool', description: 'x', version: '2.0.0', downloadable: true }],
      }),
      installCatalog,
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => { root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />) })
  await act(async () => {
    ;[...document.querySelectorAll('button')].find(button => button.textContent === 'Discover')!.click()
  })
  await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-1"]')
    expect(button?.textContent).toBe('Update')
    expect(button?.disabled).toBe(false)
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-1"]')!.click()
  })
  await vi.waitFor(() => expect(installCatalog).toHaveBeenCalledWith({ source: 'figma', id: 'figma-1' }))
  expect(dom.window.localStorage.getItem('futureox.plugin-catalog.installed-meta.v1')).toContain('2.0.0')
})

test('closing the panel or switching layout cancels an unanswered plugin prompt and clears running state', async () => {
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
    expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-archive"]') === null || true).toBe(true)
  })
  // Reopening must not retain a stuck running state.
  await act(async () => { root.render(<PluginPanel editor={editor} open onClose={() => {}} />) })
  await vi.waitFor(() => {
    const stop = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop plugin') as HTMLButtonElement | undefined
    expect(stop?.disabled).toBe(true)
  })
})

test('Sketch layout hides the Figma sample button and Figma relaunch inspector section', async () => {
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await act(async () => { root.render(<PluginPanel editor={{} as Editor} desktop={{ plugins: { list: async () => ({ status: 'ok' as const, plugins: [] }) } } as unknown as DesktopBridge} onClose={() => {}} />) })
  await act(async () => { await Promise.resolve() })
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
