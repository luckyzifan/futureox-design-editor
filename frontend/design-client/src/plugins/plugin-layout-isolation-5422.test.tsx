// @vitest-environment jsdom
// Focused regressions for #5422: layout switching stops plugin sessions/UI,
// SelectionChanged listeners and prompts, and menu/command/run-last entries
// only expose the active layout ecosystem. jsdom only; no Electron GUI claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node } from '../model'
import { CanvasContextMenu } from '../CanvasContextMenu'
import { commandSearchEntries, filterCommandSearch } from '../command-search'
import { handleSketchPluginCommand } from '../sketch-plugin-command-router'
import { acceptedDeclaredPlugins, type DeclaredPlugin } from './catalog'
import { clearLastPlugin, lastPluginLaunch, rememberLastPlugin } from './last-plugin'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(title = 'Plugin layout isolation'): Editor {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  clearLastPlugin()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  delete (window as { coreDesktop?: unknown }).coreDesktop
  vi.restoreAllMocks()
})

test('#5422 switching Figma to Sketch closes the plugin UI and stops the QuickJS session', async () => {
  const grant = '11111111-1111-4111-8111-111111111542'
  const manifestText = JSON.stringify({
    name: 'Figma UI Plugin', id: 'local.figma.ui.5422', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
  })
  const html = '<!doctype html><p>Figma UI</p>'
  const code = `
    figma.showUI(__html__, { width: 220, height: 140, title: 'Figma UI' });
    figma.ui.onmessage = function (message) {
      if (!message || message.type !== 'create') return;
      figma.createRectangle().name = 'from-figma-ui';
    };
  `
  let message: ((event: { pluginMessage: unknown }) => void) | null = null
  let openUi = 0
  let closeUi = 0
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText, displayName: 'Figma UI Plugin' }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': code, 'ui.html': html } }),
      openUi: async () => { openUi += 1; return { status: 'ok' as const } },
      closeUi: async () => { closeUi += 1; return { status: 'ok' as const } },
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: (callback: (event: { pluginMessage: unknown }) => void) => {
        message = callback
        return () => { if (message === callback) message = null }
      },
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onChanged: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = makeEditor('Figma UI layout switch')
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />) })
  await vi.waitFor(() => expect(button('Run')).toBeTruthy())
  await act(async () => { button('Run')!.click() })
  await vi.waitFor(() => expect(openUi).toBe(1))
  await vi.waitFor(() => expect(message).not.toBeNull())
  const stale = message!
  await act(async () => {
    stale({ pluginMessage: { type: 'create' } })
    await vi.waitFor(() => expect(Object.values(editor.state.doc.nodes).some(n => n.name === 'from-figma-ui')).toBe(true))
  })
  const nodesBeforeSwitch = Object.keys(editor.state.doc.nodes).length
  expect(button('Stop plugin')?.disabled).toBe(false)

  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await vi.waitFor(() => expect(closeUi).toBeGreaterThanOrEqual(1))
  expect(message).toBeNull()
  expect(button('Stop plugin')?.disabled).toBe(true)

  // Even a late/stale UI message cannot mutate the new layout's canvas.
  await act(async () => {
    stale({ pluginMessage: { type: 'create' } })
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(Object.keys(editor.state.doc.nodes).length).toBe(nodesBeforeSwitch)
})

test('#5422 switching Sketch to Figma stops a SelectionChanged listener and clears its status', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const grant = '22222222-2222-4222-8222-222222222542'
  const manifestText = JSON.stringify({
    name: 'Selection Changed',
    identifier: 'com.sketchapp.examples.selection-changed',
    version: '2.0.0',
    commands: [{
      name: 'Selection Changed', identifier: 'selection-changed', script: 'selection-changed.js',
      handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
    }],
  })
  const script = `
    const sketch = require('sketch');
    function onSelectionChanged(context) {
      const count = context.actionContext.newSelection.length;
      sketch.UI.message(count === 1 ? '1 layer selected' : count + ' layers selected');
    }
    module.exports = { onSelectionChanged };
  `
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{
        grant, id: 'com.sketchapp.examples.selection-changed', name: 'Selection Changed', displayName: 'Selection Changed',
        manifestText, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['selection-changed.js'],
      }] }),
      read: async () => ({ status: 'ok' as const, files: { 'selection-changed.js': script } }),
      openUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = makeEditor('Selection listener layout switch')
  const first = node('rectangle', 0, 0, 40, 40)
  const second = node('rectangle', 60, 0, 40, 40)
  editor.state.doc.nodes[first.id] = first
  editor.state.doc.nodes[second.id] = second
  editor.state.doc.pages[0].children.push(first.id, second.id)

  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />) })
  const start = await vi.waitFor(() => {
    const control = document.querySelector<HTMLButtonElement>('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]')
    if (!control) throw new Error('selection listener start button not rendered')
    return control
  })
  await act(async () => { start.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-selection-stop-com.sketchapp.examples.selection-changed"]')).not.toBeNull())
  await act(async () => { editor.select([first.id]) })
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('1 layer selected'))

  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]')).toBeNull()
    expect(document.querySelector('[data-testid="plugin-selection-stop-com.sketchapp.examples.selection-changed"]')).toBeNull()
    expect(document.querySelector('[role="status"]')?.textContent ?? '').toBe('')
  })
  await act(async () => { editor.select([second.id]) })
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
  expect(document.querySelector('[role="status"]')?.textContent ?? '').toBe('')
})

test('#5422 switching layout cancels an unanswered PluginPromptDialog without hidden mutation', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const grant = '33333333-3333-4333-8333-333333333542'
  const manifestText = JSON.stringify({
    name: 'Sketch Prompt', identifier: 'sketch.ui.prompt.5422',
    commands: [{ name: 'Ask', identifier: 'ask', script: 'ask.js', handler: 'onRun' }],
  })
  const script = `
    const sketch = require('sketch')
    const UI = require('sketch/ui')
    function onRun() {
      UI.getInputFromUser('Badge label?', { initialValue: 'New' }, function (err, value) {
        const page = sketch.getSelectedDocument().selectedPage
        new sketch.ShapePath({ parent: page, name: err ? 'cancelled-prompt' : 'confirmed', frame: { x: 0, y: 0, width: 40, height: 24 } })
        figma.closePlugin('prompt done')
      })
    }
    module.exports = { onRun }
  `
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{
        grant, id: 'sketch.ui.prompt.5422', name: 'Sketch Prompt', displayName: 'Sketch Prompt',
        manifestText, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['ask.js'],
      }] }),
      read: async () => ({ status: 'ok' as const, files: { 'ask.js': script } }),
      openUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = makeEditor('Prompt layout switch')
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />) })
  await vi.waitFor(() => expect(button('Run')).toBeTruthy())
  await act(async () => { button('Run')!.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })

  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull())
  expect(button('Stop plugin')?.disabled).toBe(true)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(Object.values(editor.state.doc.nodes).map(n => n.name)).not.toContain('cancelled-prompt')
  expect(Object.values(editor.state.doc.nodes).map(n => n.name)).not.toContain('confirmed')
})

test('#5422 command search, context menu and run-last only expose the active layout plugin ecosystem', async () => {
  const figmaGrant = '44444444-4444-4444-8444-444444444542'
  const sketchGrant = '55555555-5555-4555-8555-555555555542'
  const figmaManifest = JSON.stringify({
    name: 'Pie Chart Sample', id: 'figma.pie.5422', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  const sketchManifest = JSON.stringify({
    name: 'Hello World', identifier: 'com.sketchapp.examples.hello', version: '1.0.0',
    commands: [{ name: 'Hello', identifier: 'hello', script: 'script.js', handler: 'onRun' }],
  })
  const disabledGrant = '66666666-6666-4666-8666-666666666542'
  const disabledManifest = JSON.stringify({
    name: 'Disabled Pie', id: 'figma.disabled.5422', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  const plugins: DeclaredPlugin[] = [
    {
      grant: figmaGrant, id: 'figma.pie.5422', name: 'Pie Chart Sample', displayName: 'Pie Chart Sample',
      manifestText: figmaManifest, editorType: ['figma'], capabilities: [],
    },
    {
      grant: disabledGrant, id: 'figma.disabled.5422', name: 'Disabled Pie', displayName: 'Disabled Pie',
      manifestText: disabledManifest, editorType: ['figma'], capabilities: [], disabled: true,
    },
    {
      grant: sketchGrant, id: 'com.sketchapp.examples.hello', name: 'Hello World', displayName: 'Hello World',
      manifestText: sketchManifest, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['script.js'],
      editorType: ['figma'], capabilities: [],
    },
  ]
  expect(acceptedDeclaredPlugins(plugins, ['figma', 'figjam', 'dev', 'slides', 'buzz'])).toHaveLength(2)
  const editor = makeEditor('Plugin entry filtering')
  const figmaContext = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }
  const sketchContext = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
  const figmaEntries = commandSearchEntries(editor, figmaContext, 'en', { plugins })
  const sketchEntries = commandSearchEntries(editor, sketchContext, 'en', { plugins })
  expect(filterCommandSearch(figmaEntries, 'Pie Chart').some(entry => entry.action.kind === 'run-plugin')).toBe(true)
  expect(filterCommandSearch(figmaEntries, 'Hello World').some(entry => entry.action.kind === 'run-plugin')).toBe(false)
  expect(filterCommandSearch(sketchEntries, 'Pie Chart').some(entry => entry.action.kind === 'run-plugin')).toBe(false)
  expect(filterCommandSearch(sketchEntries, 'Hello World').some(entry => entry.action.kind === 'run-plugin')).toBe(true)

  const runOptions = (uiMode: 'figma' | 'sketch') => ({
    setMenu: vi.fn(), setPluginPanelView: vi.fn(), setPluginLaunch: vi.fn(),
    pluginLaunchToken: { current: 0 }, uiMode, editor, desktop: undefined,
  })
  interfacePreference.set({ uiMode: 'figma' })
  rememberLastPlugin({ grant: figmaGrant, pluginId: 'figma.pie.5422' })
  interfacePreference.set({ uiMode: 'sketch' })
  rememberLastPlugin({ grant: sketchGrant, pluginId: 'com.sketchapp.examples.hello' })
  expect(lastPluginLaunch('figma')).toEqual({ grant: figmaGrant, pluginId: 'figma.pie.5422' })
  expect(lastPluginLaunch('sketch')).toEqual({ grant: sketchGrant, pluginId: 'com.sketchapp.examples.hello' })
  const sketchLast = runOptions('sketch')
  expect(handleSketchPluginCommand('sketch-run-last-plugin', sketchLast)).toBe(true)
  expect(sketchLast.setPluginLaunch).toHaveBeenCalledWith({ grant: sketchGrant, pluginId: 'com.sketchapp.examples.hello', token: 1 })
  const figmaLast = runOptions('figma')
  expect(handleSketchPluginCommand('figma-run-last-plugin', figmaLast)).toBe(true)
  expect(figmaLast.setPluginLaunch).toHaveBeenCalledWith({ grant: figmaGrant, pluginId: 'figma.pie.5422', token: 1 })

  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1,
    renderPolicy: { cpuOnly: true },
    plugins: { list: async () => ({ status: 'ok' as const, plugins }) },
  } })
  const shape = node('rectangle', 10, 10, 20, 20)
  editor.state.doc.nodes[shape.id] = shape
  editor.state.doc.pages[0].children.push(shape.id)
  editor.select([shape.id])
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  await act(async () => {
    root?.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-plugin-picker]')?.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const submenu = document.querySelector<HTMLElement>('.canvas-context-submenu')
  expect(submenu?.textContent).toContain('Hello World')
  expect(submenu?.textContent).not.toContain('Pie Chart Sample')
  expect(submenu?.textContent).not.toContain('Disabled Pie')
})
