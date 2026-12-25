// @vitest-environment jsdom
// Focused #5857 coverage: Widgets selection/command search and local plugin
// development menu actions (manifest import, hot reload, plugin console).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node } from '../model'
import { commandSearchEntries, runCommandSearch } from '../command-search'
import { handleSketchPluginCommand } from '../sketch-plugin-command-router'
import { OPEN_PLUGINS_EVENT, requestOpenWidgetCatalog } from './open-plugins'
import { PluginPanel } from './PluginPanel'
import { selectAllWidgets, widgetNodeIds } from './widgets'
import { clearLastPlugin } from './last-plugin'
import { emptySystem } from '../design-system'
import { figExportReviewMessage } from '../FigExportReview'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(title = 'Issue 5857') {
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
  vi.restoreAllMocks()
})

test('#5857 widgets menu commands select page widgets and command search exposes widget/plugin development entries', async () => {
  const editor = makeEditor('Widget selection')
  const doc = editor.state.doc
  const normal = node('frame', 0, 0, 80, 80)
  const widget = node('frame', 100, 0, 80, 80)
  const metadataWidget = node('frame', 200, 0, 80, 80)
  normal.name = 'Plain frame'
  widget.name = 'Weather widget'
  widget.bindings = { figSourceType: 'WIDGET' }
  metadataWidget.name = 'Metadata widget'
  doc.nodes = { [normal.id]: normal, [widget.id]: widget, [metadataWidget.id]: metadataWidget }
  doc.pages[0].children = [normal.id, widget.id, metadataWidget.id]
  doc.designSystem = { ...emptySystem(), sketchContainers: { nodeMetadata: { [metadataWidget.id]: { bindings: { figSourceType: 'WIDGET' } } } } }
  expect(widgetNodeIds(doc, doc.pages[0].id)).toEqual([widget.id, metadataWidget.id])
  expect(selectAllWidgets(editor)).toBe(true)
  expect(editor.state.selection).toEqual([widget.id, metadataWidget.id])
  editor.select([])
  const options = { editor, desktop: undefined, uiMode: 'figma' as const, setMenu: vi.fn(), setPluginPanelView: vi.fn(), setPluginLaunch: vi.fn(), pluginLaunchToken: { current: 0 }, setPluginDevAction: vi.fn(), pluginDevToken: { current: 0 } }
  expect(handleSketchPluginCommand('figma-select-all-widgets', options)).toBe(true)
  expect(editor.state.selection).toEqual([widget.id, metadataWidget.id])
  const opened: unknown[] = []
  const listener = (event: Event) => opened.push((event as CustomEvent).detail)
  window.addEventListener(OPEN_PLUGINS_EVENT, listener)
  try {
    requestOpenWidgetCatalog()
    expect(opened).toEqual([{ view: 'widgets' }])
    expect(options.setMenu).toHaveBeenLastCalledWith(false)
    expect(handleSketchPluginCommand('figma-manage-widgets', { ...options, uiMode: 'figma' })).toBe(true)
    expect(opened).toHaveLength(2)
    expect(opened[1]).toEqual({ view: 'widgets' })
    expect(handleSketchPluginCommand('figma-import-plugin', options)).toBe(true)
    expect(options.setPluginDevAction).toHaveBeenLastCalledWith({ action: 'import-plugin', token: 1 })
    expect(handleSketchPluginCommand('figma-import-widget', options)).toBe(true)
    expect(options.setPluginDevAction).toHaveBeenLastCalledWith({ action: 'import-plugin', token: 2 })
    expect(handleSketchPluginCommand('figma-hot-reload-plugin', options)).toBe(true)
    expect(options.setPluginDevAction).toHaveBeenLastCalledWith({ action: 'hot-reload', token: 3 })
    expect(handleSketchPluginCommand('figma-toggle-plugin-console', options)).toBe(true)
    expect(options.setPluginDevAction).toHaveBeenLastCalledWith({ action: 'toggle-console', token: 4 })
    // Figma-only commands remain inert in Sketch layout.
    expect(handleSketchPluginCommand('figma-select-all-widgets', { ...options, uiMode: 'sketch' })).toBe(true)
    expect(handleSketchPluginCommand('figma-hot-reload-plugin', { ...options, uiMode: 'sketch' })).toBe(true)
    expect(options.setPluginDevAction).toHaveBeenCalledTimes(4)
  } finally { window.removeEventListener(OPEN_PLUGINS_EVENT, listener) }

  const entries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'en')
  for (const label of ['Import widget from manifest…', 'Manage widgets…', 'Select all widgets', 'Import plugin from manifest…', 'Hot reload plugin', 'Show/Hide console']) {
    expect(entries.some(entry => entry.label === label), label).toBe(true)
  }
  const sketchEntries = commandSearchEntries(editor, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }, 'en')
  expect(sketchEntries.some(entry => entry.id === 'widgets-select-all' || entry.id === 'plugins-hot-reload')).toBe(false)
  const selectEntry = entries.find(entry => entry.id === 'widgets-select-all')!
  editor.select([])
  await runCommandSearch(editor, selectEntry, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' })
  expect(editor.state.selection).toEqual([widget.id, metadataWidget.id])
})

test('#5857 plugin console, hot reload and manifest import work through PluginPanel development actions', async () => {
  const grant = '11111111-1111-4111-8111-111111111585'
  const manifestText = JSON.stringify({ name: 'Hot Reload Probe', id: 'local.hot.5857', api: '1.0.0', main: 'code.js', editorType: ['figma'] })
  let code = "console.log('v1'); figma.closePlugin()"
  const pick = vi.fn(async () => ({ status: 'cancelled' as const }))
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async ({ paths }: { paths: string[] }) => ({ status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, path === 'code.js' ? code : ''])) }),
      pick,
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = makeEditor('Hot reload console')
  const render = async (devAction: { action: 'import-plugin' | 'hot-reload' | 'toggle-console'; token: number } | null) => {
    await act(async () => { root!.render(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} devAction={devAction} />) })
  }
  await render(null)
  await vi.waitFor(() => expect(button('Run')).toBeTruthy())
  await act(async () => { button('Run')!.click() })
  await vi.waitFor(() => expect(localStorage.getItem('futureox.last-plugin.v2')).toContain('local.hot.5857'))

  await render({ action: 'toggle-console', token: 1 })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-console"]')?.textContent).toContain('v1'))

  code = "console.log('v2'); figma.closePlugin()"
  await render({ action: 'hot-reload', token: 2 })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-console"]')?.textContent).toContain('v2'))

  await render({ action: 'import-plugin', token: 3 })
  await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(1))
})


test('#5857 FIG review explains custom end action degradation in both locales', () => {
  const genericEn = figExportReviewMessage('__unknown_note__', true)
  const genericZh = figExportReviewMessage('__unknown_note__', false)
  expect(figExportReviewMessage('discarded-prototype-end-action', true)).not.toBe(genericEn)
  expect(figExportReviewMessage('discarded-prototype-end-action', false)).not.toBe(genericZh)
  expect(figExportReviewMessage('discarded-prototype-end-action', true)).toMatch(/end action/i)
  expect(figExportReviewMessage('discarded-prototype-end-action', false)).toContain('结束动作')
})
