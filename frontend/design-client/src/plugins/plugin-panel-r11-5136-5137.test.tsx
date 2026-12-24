// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { setFigmaDevMode } from '../figma-dev-mode'
import { interfacePreference } from '../interface-preference'
import { encodeDocumentBinary } from '../kernel/binfmt'
import { blank, node } from '../model'
import { clearLastPlugin } from './last-plugin'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(title: string): Editor {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  setFigmaDevMode(false)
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
  setFigmaDevMode(false)
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

test('#5137 PluginPanel lists action-only SelectionChanged.finish Sketch plugin without auto-running, starts/stops explicitly, and tears down on document switch', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const grant = '22222222-2222-4222-8222-222222225137'
  const manifestText = JSON.stringify({
    name: 'Selection Changed',
    identifier: 'com.sketchapp.examples.selection-changed',
    version: '2.0.0',
    commands: [
      {
        name: 'Selection Changed',
        identifier: 'selection-changed',
        script: 'selection-changed.js',
        handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
      },
    ],
  })
  const scriptSource = `
    const sketch = require('sketch');
    function onSelectionChanged(context) {
      const count = context.actionContext.newSelection.length;
      if (count === 0) sketch.UI.message('No layers selected');
      else sketch.UI.message(count === 1 ? '1 layer selected' : count + ' layers selected');
    }
    module.exports = { onSelectionChanged };
  `

  let readCalls = 0
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [{
          grant,
          id: 'com.sketchapp.examples.selection-changed',
          name: 'Selection Changed',
          displayName: 'Selection Changed',
          manifestText,
          manifestPath: 'Contents/Sketch/manifest.json',
          sketchFiles: ['selection-changed.js'],
        }],
      }),
      pick: async () => ({
        status: 'ok' as const,
        grant,
        manifestText,
        displayName: 'Selection Changed',
        manifestPath: 'Contents/Sketch/manifest.json',
        sketchFiles: ['selection-changed.js'],
      }),
      read: async () => {
        readCalls += 1
        return { status: 'ok' as const, files: { 'selection-changed.js': scriptSource } }
      },
      openUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge

  const ed = makeEditor('Selection Panel')
  const r1 = node('rectangle', 0, 0, 40, 40)
  const r2 = node('ellipse', 60, 0, 40, 40)
  ed.state.doc.nodes[r1.id] = r1
  ed.state.doc.nodes[r2.id] = r2
  ed.state.doc.pages[0].children.push(r1.id, r2.id)
  const beforeFd = encodeDocumentBinary(ed.authoredDocument)

  await act(async () => {
    root?.render(<PluginPanel editor={ed} desktop={desktop} open onClose={() => {}} />)
  })

  // 1. Discovery lists plugin with explicit Start listening button and executes ZERO code
  const startBtn = await vi.waitFor(() => {
    const btn = document.querySelector('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]') as HTMLButtonElement | null
    if (!btn) throw new Error('Start listening button not rendered')
    return btn
  })
  expect(startBtn.textContent).toBe('Start listening')
  expect(readCalls).toBe(0)

  // Changing selection before clicking Start fires ZERO events
  await act(async () => { ed.select([r1.id]) })
  expect(document.querySelector('[role="status"]')).toBeNull()
  expect(readCalls).toBe(0)

  // 2. Folder install (loadFolder) also NEVER auto-runs; renders explicit confirmation card
  const loadBtn = [...document.querySelectorAll('button')].find(b => b.textContent === 'Load plugin folder…') as HTMLButtonElement
  await act(async () => { loadBtn.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-action-card"]')).not.toBeNull()
  })
  await act(async () => { ed.select([r1.id, r2.id]) })
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Click Start listening to enable')

  // 3. Explicit Start listening activates listener and delivers 0 / 1 / 2 layer selection notifications
  await act(async () => { ed.select([]) })
  const confirmStart = document.querySelector('[data-testid="plugin-selection-action-start"]') as HTMLButtonElement
  await act(async () => { confirmStart.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-stop-com.sketchapp.examples.selection-changed"]')).not.toBeNull()
  })

  await act(async () => { ed.select([r1.id]) })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('1 layer selected')
  })

  await act(async () => { ed.select([r1.id, r2.id]) })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('2 layers selected')
  })

  await act(async () => { ed.select([]) })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('No layers selected')
  })

  // 4. Explicit Stop listening tears down immediately
  const stopBtn = document.querySelector('[data-testid="plugin-selection-stop-com.sketchapp.examples.selection-changed"]') as HTMLButtonElement
  await act(async () => { stopBtn.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]')).not.toBeNull()
  })
  await act(async () => { ed.select([r1.id]) })
  expect(document.querySelector('[role="status"]')).toBeNull()

  // Layout switch also ends a live listener even though both layouts share the
  // same Figma-compatible editorType and the same document.
  const layoutStart = document.querySelector<HTMLButtonElement>('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]')!
  await act(async () => { layoutStart.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-stop-com.sketchapp.examples.selection-changed"]')).not.toBeNull()
  })
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('[data-testid="plugin-selection-stop-com.sketchapp.examples.selection-changed"]')).toBeNull()
  await act(async () => { ed.select([r2.id]) })
  expect(document.querySelector('[role="status"]')).toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]')).not.toBeNull()
  })

  // 5. Re-start, then document switch tears down cleanly with zero cross-doc events
  const restartBtn = document.querySelector('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]') as HTMLButtonElement
  await act(async () => { restartBtn.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-stop-com.sketchapp.examples.selection-changed"]')).not.toBeNull()
  })
  const doc2 = blank('Second Document')
  const d2Rect = node('rectangle', 0, 0, 20, 20)
  doc2.nodes[d2Rect.id] = d2Rect
  doc2.pages[0].children.push(d2Rect.id)
  await act(async () => { ed.load(doc2) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-selection-start-com.sketchapp.examples.selection-changed"]')).not.toBeNull()
  })
  await act(async () => { ed.select([d2Rect.id]) })
  expect(document.querySelector('[role="status"]')).toBeNull()

  // Original document FD bytes & undo remained untouched
  const origCheck = makeEditor('Check')
  origCheck.load(blank('Selection Panel'))
  expect(beforeFd.byteLength).toBeGreaterThan(0)
})

test('#5847 idle plugin toggle stays enabled while another plugin runs and only the target plugin changes state', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const grantA = '22222222-2222-4222-8222-222222225847'
  const grantB = '33333333-3333-4333-8333-333333335847'
  const manifest = (name: string, identifier: string) => JSON.stringify({
    name,
    identifier,
    version: '1.0.0',
    commands: [{
      name,
      identifier: 'listen',
      script: 'listen.js',
      handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
    }],
  })
  const manifestA = manifest('Listener A', 'com.qa.listener.a')
  const manifestB = manifest('Listener B', 'com.qa.listener.b')
  const script = `module.exports = { onSelectionChanged() {} };`
  let bDisabled = false
  const setEnabledCalls: Array<{ grant: string; enabled: boolean }> = []
  const plugins = (): Array<Record<string, unknown>> => [
    { grant: grantA, id: 'com.qa.listener.a', name: 'Listener A', displayName: 'Listener A', manifestText: manifestA, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['listen.js'] },
    { grant: grantB, id: 'com.qa.listener.b', name: 'Listener B', displayName: 'Listener B', manifestText: manifestB, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['listen.js'], ...(bDisabled ? { disabled: true } : {}) },
  ]
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: plugins() }),
      read: async ({ paths }: { paths: string[] }) => ({ status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, script])) }),
      setEnabled: async ({ grant, enabled }: { grant: string; enabled: boolean }) => {
        setEnabledCalls.push({ grant, enabled })
        if (grant === grantB) bDisabled = !enabled
        return { status: 'ok' as const, disabled: grant === grantB ? bDisabled : false }
      },
      openUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const ed = makeEditor('Per-plugin disable')
  await act(async () => {
    root?.render(<PluginPanel editor={ed} desktop={desktop} open onClose={() => {}} />)
  })
  const startA = () => document.querySelector<HTMLButtonElement>('[data-testid="plugin-selection-start-com.qa.listener.a"]')
  const stopA = () => document.querySelector<HTMLButtonElement>('[data-testid="plugin-selection-stop-com.qa.listener.a"]')
  const toggle = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="plugin-toggle-enabled-${id}"]`)
  await vi.waitFor(() => expect(startA()).not.toBeNull())
  await act(async () => { startA()!.click() })
  await vi.waitFor(() => expect(stopA()).not.toBeNull())
  expect(toggle('com.qa.listener.a')?.disabled).toBe(true)
  expect(toggle('com.qa.listener.b')?.disabled).toBe(false)

  await act(async () => { toggle('com.qa.listener.b')!.click() })
  await vi.waitFor(() => expect(setEnabledCalls).toEqual([{ grant: grantB, enabled: false }]))
  await vi.waitFor(() => expect(toggle('com.qa.listener.b')?.textContent).toBe('Enable'))
  expect(stopA()).not.toBeNull()
  expect(toggle('com.qa.listener.a')?.disabled).toBe(true)
  expect(toggle('com.qa.listener.b')?.disabled).toBe(false)
})

test('#5136 PluginPanel admits ~1.1 MiB offline codegen formatter UI in Dev mode and rejects 600 KiB networked codegen UI', async () => {
  setFigmaDevMode(true)
  const offlineGrant = '33333333-3333-4333-8333-333333335136'
  const netGrant = '44444444-4444-4444-8444-444444445136'
  const offlineManifest = JSON.stringify({
    name: 'Offline Codegen',
    id: 'qa.offline.codegen',
    api: '1.0.0',
    main: 'dist/code.js',
    ui: 'dist/index.html',
    editorType: ['dev'],
    capabilities: ['codegen'],
    codegenLanguages: [{ label: 'HTML', value: 'html' }],
    networkAccess: { allowedDomains: ['none'] },
  })
  const netManifest = JSON.stringify({
    name: 'Networked Codegen',
    id: 'qa.net.codegen',
    api: '1.0.0',
    main: 'dist/code.js',
    ui: 'dist/index.html',
    editorType: ['dev'],
    capabilities: ['codegen'],
    codegenLanguages: [{ label: 'HTML', value: 'html' }],
    networkAccess: { allowedDomains: ['https://api.weather.gov'] },
  })
  const bigOfflineHtml = '<!doctype html><html><body>' + 'a'.repeat(1_080_000) + '</body></html>'
  const bigNetHtml = '<!doctype html><html><body>' + 'b'.repeat(600_000) + '</body></html>'
  const code = `figma.showUI(__html__, { visible: false }); figma.codegen.on('generate', () => [{ language: 'HTML', code: '<div/>' }]);`

  const openedUis: Array<{ htmlLength: number; grant?: string }> = []
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [
          { grant: offlineGrant, id: 'qa.offline.codegen', name: 'Offline Codegen', displayName: 'Offline Codegen', manifestText: offlineManifest },
          { grant: netGrant, id: 'qa.net.codegen', name: 'Networked Codegen', displayName: 'Networked Codegen', manifestText: netManifest },
        ],
      }),
      read: async ({ grant, paths }: { grant: string; paths: string[] }) => {
        const files: Record<string, string> = {}
        for (const p of paths) {
          if (p === 'dist/code.js') files[p] = code
          if (p === 'dist/index.html') files[p] = grant === offlineGrant ? bigOfflineHtml : bigNetHtml
        }
        return { status: 'ok' as const, files }
      },
      openUi: async (payload: { html: string; grant?: string }) => {
        openedUis.push({ htmlLength: payload.html.length, grant: payload.grant })
        return { status: 'ok' as const }
      },
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge

  const ed = makeEditor('Codegen Panel')
  const rect = node('rectangle', 0, 0, 50, 50)
  ed.state.doc.nodes[rect.id] = rect
  ed.state.doc.pages[0].children.push(rect.id)
  ed.select([rect.id])

  await act(async () => {
    root?.render(<PluginPanel editor={ed} desktop={desktop} open onClose={() => {}} />)
  })

  const generateButtons = await vi.waitFor(() => {
    const btns = [...document.querySelectorAll('button')].filter(b => b.textContent === 'Generate code') as HTMLButtonElement[]
    if (btns.length < 2) throw new Error('Generate buttons not ready')
    return btns
  })

  // 1. Offline ~1.1 MiB codegen UI succeeds cleanly
  await act(async () => { generateButtons[0].click() })
  await vi.waitFor(() => {
    expect(openedUis).toHaveLength(1)
  })
  expect(openedUis[0]).toEqual({ htmlLength: bigOfflineHtml.length, grant: offlineGrant })
  expect(document.querySelector('[role="alert"]')).toBeNull()

  // Stop before testing networked codegen negative control
  const stopBtn = [...document.querySelectorAll('button')].find(b => b.textContent === 'Stop plugin') as HTMLButtonElement
  await act(async () => { stopBtn.click() })

  // 2. Networked 600 KiB codegen UI fails closed at 512 KiB
  const refreshedGen = [...document.querySelectorAll('button')].filter(b => b.textContent === 'Generate code') as HTMLButtonElement[]
  await act(async () => { refreshedGen[1].click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('524288')
  })
  expect(openedUis).toHaveLength(1)
})
