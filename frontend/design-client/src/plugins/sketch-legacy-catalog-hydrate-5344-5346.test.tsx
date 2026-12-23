// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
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
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const PANEL_SCRIPT_PRELUDE = `
function openSketchPanel(resourceUrl, title) {
  const fiber = coscript.createFiber()
  const panel = NSPanel.alloc().initWithContentRect_styleMask_backing_defer(
    NSMakeRect(0, 0, 320, 420),
    NSTitledWindowMask | NSClosableWindowMask,
    NSBackingStoreBuffered,
    true,
  )
  panel.setTitle(title)
  const config = WKWebViewConfiguration.alloc().init()
  const webview = WKWebView.alloc().initWithFrame_configuration(CGRectMake(0, 0, 320, 420), config)
  panel.contentView().addSubview(webview)
  const unique = 'HydrateDelegate_' + String(NSUUID.UUID().UUIDString())
  const desc = MOClassDescription.allocateDescriptionForClassWithName_superclass_(unique, NSObject)
  desc.addInstanceMethodWithSelector_function(NSSelectorFromString('webView:didFinishNavigation:'), function () {
    panel.makeKeyAndOrderFront(null)
  })
  desc.registerClass()
  webview.setNavigationDelegate(NSClassFromString(unique).new())
  webview.loadFileURL_allowingReadAccessToURL(resourceUrl, NSURL.URLWithString('file:///'))
  return fiber
}
`

type HydratingSketchPlugin = {
  grant: string
  manifest: Record<string, unknown>
  scriptPath: string
  script: string
  hydratedResources: Record<string, string>
}

const glyphPalette: HydratingSketchPlugin = {
  grant: '00000000-0000-4000-8000-000000005344',
  manifest: {
    name: 'Glyph Palette',
    identifier: 'studio.workingon.glyph-palette',
    version: '1.5.9',
    commands: [
      { name: 'Open Plugin', identifier: 'openPlugin', script: 'main.js', handler: 'onOpen' },
      { name: 'About', identifier: 'about', script: 'main.js', handler: 'onAbout' },
    ],
  },
  scriptPath: 'main.js',
  script: `${PANEL_SCRIPT_PRELUDE}
function onOpen(context) {
  const pluginPath = context.scriptPath.split('/Contents/Sketch/')[0]
  openSketchPanel(NSURL.URLWithString('file://' + pluginPath + '/Contents/Resources/ui/dist/index.html'), 'Glyph Palette')
}
function onAbout() { require('sketch/ui').message('About Glyph Palette') }
`,
  hydratedResources: {
    'ui/dist/index.html': '<!doctype html><html><body><div>Glyph Palette UI</div></body></html>',
  },
}

const colorBlindless: HydratingSketchPlugin = {
  grant: '00000000-0000-4000-8000-000000005345',
  manifest: {
    name: 'color-blindless',
    identifier: 'color-blindless',
    version: '1.0.1',
    commands: [{ name: 'Preview', identifier: 'preview', script: '__my-command.js', handlers: { run: 'onRun' } }],
  },
  scriptPath: '__my-command.js',
  script: `${PANEL_SCRIPT_PRELUDE}
function onRun(context) {
  const base = String(context.scriptPath).split('.sketchplugin/Contents/Sketch')[0]
  openSketchPanel(NSURL.URLWithString('file://' + base + '.sketchplugin/Contents/Resources/_webpack_resources/panel.html'), 'color-blindless')
}
`,
  hydratedResources: {
    '_webpack_resources/panel.html': '<!doctype html><html><body><div id="root">Color Blindless</div><script src="../resources_index.js"></script></body></html>',
    'resources_index.js': 'window.__colorBlindlessReady = true;',
  },
}

const imviaBridge: HydratingSketchPlugin = {
  grant: '00000000-0000-4000-8000-000000005346',
  manifest: {
    name: 'IMVIA Creative Bridge',
    identifier: 'com.imvia.creative-bridge.sketch',
    version: '0.4.2',
    commands: [{ name: 'Open IMVIA Creative Bridge', identifier: 'open', script: 'main.js', handlers: { run: 'onRun' } }],
  },
  scriptPath: 'main.js',
  script: `${PANEL_SCRIPT_PRELUDE}
function onRun() {
  const resource = __command.pluginBundle().urlForResourceNamed('ui.html')
  openSketchPanel(resource, 'IMVIA Creative Bridge')
}
`,
  hydratedResources: {
    'ui.html': '<!doctype html><html><body><div>IMVIA Creative Bridge UI</div></body></html>',
  },
}

function makeHydratingDesktop(plugins: HydratingSketchPlugin[]) {
  const byGrant = new Map(plugins.map(plugin => [plugin.grant, plugin]))
  const state: {
    openUi: Array<{ html: string; visible?: boolean; title?: string }>
    visibleCalls: boolean[]
    onMessage: ((message: { pluginMessage: unknown }) => void) | null
    onClosed: (() => void) | null
    readResourcesCalls: Array<{ grant: string; paths: string[] }>
  } = { openUi: [], visibleCalls: [], onMessage: null, onClosed: null, readResourcesCalls: [] }

  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: plugins.map(plugin => ({
          grant: plugin.grant,
          manifestText: JSON.stringify(plugin.manifest),
          manifestPath: 'Contents/Sketch/manifest.json',
          sketchFiles: [plugin.scriptPath],
          // Legacy pre-#5323 install initially has zero resources on disk.
          sketchResources: [],
          id: String(plugin.manifest.identifier),
          name: String(plugin.manifest.name),
          displayName: String(plugin.manifest.name),
        })),
      }),
      read: async ({ grant }: { grant: string; paths: string[] }) => {
        const plugin = byGrant.get(grant)
        if (!plugin) return { status: 'error' as const, code: 'PLUGIN_GRANT', message: 'Plugin unavailable' }
        return {
          status: 'ok' as const,
          files: { [plugin.scriptPath]: plugin.script },
          manifestText: JSON.stringify(plugin.manifest),
          sketchFiles: [plugin.scriptPath],
          sketchResources: Object.keys(plugin.hydratedResources),
        }
      },
      readResources: async ({ grant, paths }: { grant: string; paths: string[] }) => {
        const plugin = byGrant.get(grant)
        if (!plugin) return { status: 'error' as const, code: 'PLUGIN_GRANT', message: 'Plugin unavailable' }
        state.readResourcesCalls.push({ grant, paths })
        return {
          status: 'ok' as const,
          files: Object.fromEntries(paths.map(key => [key, btoa(plugin.hydratedResources[key] ?? '')])),
        }
      },
      openUi: async (request: { html: string; visible?: boolean; title?: string }) => {
        state.openUi.push(request)
        return { status: 'ok' as const }
      },
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      resizeUi: async () => ({ status: 'ok' as const }),
      setUiVisible: async ({ visible }: { visible: boolean }) => {
        state.visibleCalls.push(visible)
        return { status: 'ok' as const }
      },
      onUiMessage: (callback: (message: { pluginMessage: unknown }) => void) => {
        state.onMessage = callback
        return () => { if (state.onMessage === callback) state.onMessage = null }
      },
      onUiClosed: (callback: () => void) => {
        state.onClosed = callback
        return () => { if (state.onClosed === callback) state.onClosed = null }
      },
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  return { desktop, state }
}

function rowRunButton(name: string) {
  const row = [...document.querySelectorAll('.plugin-local-list li')]
    .find(item => item.querySelector('.plugin-local-meta span')?.textContent === name)
  return [...(row?.querySelectorAll('button') ?? [])]
    .find(button => button.textContent === 'Run') as HTMLButtonElement | undefined
}

async function click(button: HTMLButtonElement | undefined) {
  expect(button).toBeTruthy()
  await act(async () => { button!.click() })
}

function panelIdFrom(html: string) {
  const match = /var panelId=("sketch-panel-\d+")/.exec(html)
  expect(match).toBeTruthy()
  return JSON.parse(match![1]) as string
}

test('#5344 #5345 #5346 PluginPanel consumes hydrated sketchResources on first Run and opens Glyph Palette, color-blindless, and IMVIA panels', async () => {
  const editor = new Editor(blank('Sketch Hydrate'))
  editors.push(editor)
  const { desktop, state } = makeHydratingDesktop([glyphPalette, colorBlindless, imviaBridge])

  await act(async () => {
    root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
  await vi.waitFor(() => expect(rowRunButton('Glyph Palette')).toBeTruthy())

  // #5344: Glyph Palette (multi-command -> Open Plugin) opens its hydrated panel UI.
  await click(rowRunButton('Glyph Palette'))
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')?.textContent).toContain('Open Plugin'))
  const openPluginBtn = [...document.querySelectorAll<HTMLButtonElement>('.plugin-command-list button')]
    .find(button => button.textContent === 'Open Plugin')
  await click(openPluginBtn)
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  expect(state.openUi[0].html).toContain('Glyph Palette UI')
  await act(async () => {
    state.onMessage?.({ pluginMessage: { __futureoxSketchPanel: { panelId: panelIdFrom(state.openUi[0].html), kind: 'ready' } } })
  })
  await vi.waitFor(() => expect(state.visibleCalls).toEqual([true]))
  expect(document.querySelector('[role="alert"]')).toBeNull()
  await act(async () => { state.onClosed?.() })
  await vi.waitFor(() => expect(rowRunButton('color-blindless')?.disabled).toBe(false))

  // #5345: color-blindless opens its hydrated panel UI with inlined ../resources_index.js.
  await click(rowRunButton('color-blindless'))
  await vi.waitFor(() => expect(state.openUi).toHaveLength(2))
  expect(state.openUi[1].html).toContain('Color Blindless')
  expect(state.openUi[1].html).toContain('window.__colorBlindlessReady = true')
  await act(async () => {
    state.onMessage?.({ pluginMessage: { __futureoxSketchPanel: { panelId: panelIdFrom(state.openUi[1].html), kind: 'ready' } } })
  })
  await vi.waitFor(() => expect(state.visibleCalls).toEqual([true, true]))
  expect(document.querySelector('[role="alert"]')).toBeNull()
  await act(async () => { state.onClosed?.() })
  await vi.waitFor(() => expect(rowRunButton('IMVIA Creative Bridge')?.disabled).toBe(false))

  // #5346: IMVIA Creative Bridge opens its hydrated ui.html panel UI without loadURL errors.
  await click(rowRunButton('IMVIA Creative Bridge'))
  await vi.waitFor(() => expect(state.openUi).toHaveLength(3))
  expect(state.openUi[2].html).toContain('IMVIA Creative Bridge UI')
  await act(async () => {
    state.onMessage?.({ pluginMessage: { __futureoxSketchPanel: { panelId: panelIdFrom(state.openUi[2].html), kind: 'ready' } } })
  })
  await vi.waitFor(() => expect(state.visibleCalls).toEqual([true, true, true]))
  expect(document.querySelector('[role="alert"]')).toBeNull()
})
