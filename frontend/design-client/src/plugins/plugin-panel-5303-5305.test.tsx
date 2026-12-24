// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const grant = '00000000-0000-4000-8000-000000000531'
let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function Harness({ desktop, current }: { desktop: DesktopBridge; current: Editor }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>reopen</button>
      <PluginPanel editor={current} desktop={desktop} open={open} onClose={() => setOpen(false)} />
    </>
  )
}

test('#5305 stale error/status clears on close/reopen and when a new run starts', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const manifestText = JSON.stringify({
    name: 'NSPanel Failure History',
    id: 'local.nspanel.history',
    api: '1.0.0',
    main: 'code.js',
  })
  const panelError = 'Native macOS AppKit/WebKit panel class "NSPanel" is not supported in this isolated Sketch plugin host'
  let reads = 0
  let releaseSecondRead: ((value: { status: 'ok'; files: { 'code.js': string } }) => void) | null = null
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async () => {
        reads += 1
        if (reads === 1 || reads === 3) return { status: 'ok' as const, files: { 'code.js': `throw new Error(${JSON.stringify(panelError)})` } }
        if (reads === 2) return new Promise<{ status: 'ok'; files: { 'code.js': string } }>(resolve => { releaseSecondRead = resolve })
        return { status: 'ok' as const, files: { 'code.js': "figma.closePlugin('fresh status')" } }
      },
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiSketchUrl: () => () => {},
    },
  } as unknown as DesktopBridge
  const current = new Editor(blank('Stale panel diagnostics'))
  editor = current
  await act(async () => { root?.render(<Harness desktop={desktop} current={current} />) })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain(panelError))

  // Starting a new run clears the previous failed attempt before async package reads finish.
  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(typeof releaseSecondRead).toBe('function'))
  expect(reads).toBe(2)
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
  await act(async () => {
    releaseSecondRead?.({ status: 'ok', files: { 'code.js': "figma.closePlugin('fresh status')" } })
  })
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('fresh status'))

  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click() })
  expect(document.querySelector('.plugin-panel')).toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="reopen"]')?.click() })
  expect(document.querySelector('.plugin-panel')).toBeTruthy()
  expect(document.querySelector('[role="status"]')?.textContent ?? '').toBe('')
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')

  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain(panelError))
  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="reopen"]')?.click() })
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
  expect(document.querySelector('[role="status"]')?.textContent ?? '').toBe('')
})

test('#5303/#5304/#5305 PluginPanel opens a Sketch NSPanel UI and routes UI bridge and sketch URL commands', async () => {
  const manifestText = JSON.stringify({
    name: 'Sketch NSPanel Plugin',
    identifier: 'com.example.ui-panel',
    commands: [{
      name: 'Open Panel',
      identifier: 'open-panel',
      script: 'main.js',
      handlers: { run: 'onRun', actions: { HandleURL: 'handleURL' } },
    }],
  })
  const mainSource = `
    function onRun() {
      const panel = NSPanel.alloc().initWithContentRect_styleMask_backing_defer(
        NSMakeRect(0, 0, 320, 240),
        NSTitledWindowMask | NSClosableWindowMask,
        NSBackingStoreBuffered,
        true,
      )
      const config = WKWebViewConfiguration.alloc().init()
      const webview = WKWebView.alloc().initWithFrame_configuration(CGRectMake(0, 0, 320, 240), config)
      panel.contentView().addSubview(webview)
      config.userContentController().addScriptMessageHandler_name({
        'userContentController:didReceiveScriptMessage:': function (_, message) {
          const args = JSON.parse(String(message.body()))
          if (args[1] === 'insert-icon') figma.createRectangle().name = 'ui-inserted:' + String(args[2])
        },
      }, '__skpm_sketchBridge')
      webview.setNavigationDelegate({
        state: { wasReady: 0 },
        'webView:didFinishNavigation:': function () {
          if (this.state.wasReady === 0) {
            this.state.wasReady = 1
            panel.makeKeyAndOrderFront(null)
          }
        },
      })
      const fiber = coscript.createFiber()
      panel.setDelegate({
        'windowShouldClose:': function () { return 1 },
        'windowWillClose:': function () { fiber.cleanup() },
      })
      webview.loadFileURL_allowingReadAccessToURL(
        NSURL.URLWithString('file:///Contents/Resources/panel.html'),
        NSURL.URLWithString('file:///'),
      )
    }
    function handleURL(context) {
      const message = JSON.parse(decodeURIComponent(String(context.actionContext.query.payload || '')))
      figma.createRectangle().name = 'url-command:' + String(message.type)
    }
  `
  const panelHtml = '<!doctype html><html><head><title>Panel</title></head><body><div>Panel UI</div></body></html>'
  let messageCb: ((message: { pluginMessage: unknown }) => void) | null = null
  let sketchUrlCb: ((message: { url: string }) => void) | null = null
  const openRequests: Array<{ html: string; width?: number; height?: number; title?: string; visible?: boolean }> = []
  const visibleChanges: Array<{ visible: boolean }> = []
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [{
          grant,
          manifestText,
          manifestPath: 'Contents/Sketch/manifest.json',
          sketchFiles: ['main.js'],
          sketchResources: ['panel.html'],
        }],
      }),
      read: async () => ({ status: 'ok' as const, files: { 'main.js': mainSource } }),
      readResources: async () => ({ status: 'ok' as const, files: { 'panel.html': Buffer.from(panelHtml).toString('base64') } }),
      openUi: async (request: { html: string; width?: number; height?: number; title?: string; visible?: boolean }) => {
        openRequests.push(request)
        return { status: 'ok' as const }
      },
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      setUiVisible: async (value: { visible: boolean }) => { visibleChanges.push(value); return { status: 'ok' as const } },
      onUiMessage: (callback: (message: { pluginMessage: unknown }) => void) => { messageCb = callback; return () => { messageCb = null } },
      onUiClosed: () => () => {},
      onUiSketchUrl: (callback: (message: { url: string }) => void) => { sketchUrlCb = callback; return () => { sketchUrlCb = null } },
    },
  } as unknown as DesktopBridge
  const current = new Editor(blank('Panel host bridge'))
  editor = current
  await act(async () => { root?.render(<PluginPanel editor={current} desktop={desktop} open onClose={() => {}} />) })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(openRequests.length).toBe(1))
  const request = openRequests[0]
  expect(request.title).toBe('Sketch NSPanel Plugin')
  expect(request.visible).toBe(false)
  expect(request.html).toContain('Panel UI')
  expect(request.html).toContain('window.webkit.messageHandlers.__skpm_sketchBridge')
  const match = /var panelId=("sketch-panel-\d+")/.exec(request.html)
  expect(match).toBeTruthy()
  const panelId = JSON.parse(match![1]) as string
  await act(async () => {
    messageCb?.({ pluginMessage: { __futureoxSketchPanel: { panelId, kind: 'ready' } } })
  })
  await vi.waitFor(() => expect(visibleChanges).toEqual([{ visible: true, pluginId: 'com.example.ui-panel' }]))
  await act(async () => {
    messageCb?.({ pluginMessage: { __futureoxSketchPanel: { panelId, kind: 'bridge', body: JSON.stringify(['ui-1', 'insert-icon', 'star']) } } })
  })
  await vi.waitFor(() => expect(Object.values(current.authoredDocument.nodes).some(node => node.name === 'ui-inserted:star')).toBe(true))
  const payload = encodeURIComponent(JSON.stringify({ type: 'ui-ready' }))
  await act(async () => {
    sketchUrlCb?.({ url: `sketch://plugin/com.example.ui-panel/open-panel?payload=${payload}` })
  })
  await vi.waitFor(() => expect(Object.values(current.authoredDocument.nodes).some(node => node.name === 'url-command:ui-ready')).toBe(true))
})
