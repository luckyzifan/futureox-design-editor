// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const grant = '59350000-0000-4000-8000-000000000001'
const nativeTokenA = '59350000-0000-4000-8000-00000000000a'
const nativeTokenB = '59350000-0000-4000-8000-00000000000b'
const platformKey = `${process.platform}-${process.arch}`
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  mount.remove()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function nativeManifest(id: string) {
  return JSON.stringify({
    schema: 'futureox.native-plugin@1',
    id,
    name: 'Native 5935',
    version: '1.0.0',
    protocol: 2,
    executables: { [platformKey]: 'bin/native' },
    permissions: ['notify', 'document.write'],
  })
}

function fakeDesktop(plugins: Record<string, unknown>): DesktopBridge {
  return { plugins } as unknown as DesktopBridge
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === text)
  expect(button, `button "${text}"`).toBeTruthy()
  return button as HTMLButtonElement
}

async function waitForUi(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, { timeout: 10_000 })
  })
}

test('#5935 native host requests are bound to the active run session token', async () => {
  const pluginId = 'com.example.native.token5935'
  let requestCallback: ((request: unknown) => void) | null = null
  let resolveRun: ((value: unknown) => void) | null = null
  const responses: Array<Record<string, unknown>> = []
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok' as const, plugins: [{
      grant,
      id: pluginId,
      name: 'Native 5935',
      displayName: 'Native 5935',
      manifestText: nativeManifest(pluginId),
      manifestPath: 'manifest.json',
      native: true,
      nativePlatforms: [platformKey],
    }] }),
    runNative: () => new Promise(resolve => { resolveRun = resolve }),
    cancelNative: async () => ({ status: 'ok' as const }),
    onNativeHostRequest: (callback: (request: unknown) => void) => {
      requestCallback = callback
      return () => { requestCallback = null }
    },
    respondNativeHostRequest: async (response: Record<string, unknown>) => {
      responses.push(response)
      return { status: 'ok' as const }
    },
    openUi: async () => ({ status: 'ok' as const }),
    closeUi: async () => ({ status: 'ok' as const }),
    postUi: async () => ({ status: 'ok' as const }),
    onUiMessage: () => () => {},
    onUiClosed: () => () => {},
    onLaunch: () => () => {},
    onChanged: () => () => {},
  })
  const editor = new Editor(blank('Native token 5935'))
  const target = node('rectangle', 0, 0, 20, 20)
  target.name = 'Original'
  editor.authoredDocument.nodes[target.id] = target
  editor.authoredDocument.pages[0].children.push(target.id)
  editors.push(editor)
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, token: 1 }} onClose={() => {}} />)
  })
  await waitForUi(() => expect(typeof requestCallback).toBe('function'))
  await act(async () => {
    requestCallback!({
      token: nativeTokenA,
      id: '1',
      method: 'document.write',
      params: { operations: [{ type: 'update', id: target.id, changes: { name: 'FromSessionA' } }] },
    })
    await Promise.resolve()
  })
  await waitForUi(() => {
    expect(responses[0]).toMatchObject({ token: nativeTokenA, id: '1', ok: true })
    expect(editor.authoredDocument.nodes[target.id].name).toBe('FromSessionA')
  })
  await act(async () => {
    requestCallback!({
      token: nativeTokenB,
      id: '2',
      method: 'document.write',
      params: { operations: [{ type: 'update', id: target.id, changes: { name: 'FromSessionB' } }] },
    })
    await Promise.resolve()
  })
  await waitForUi(() => {
    expect(responses).toHaveLength(2)
    expect(responses[1]).toMatchObject({ token: nativeTokenB, id: '2', ok: false })
  })
  expect(editor.authoredDocument.nodes[target.id].name).toBe('FromSessionA')
  await act(async () => {
    resolveRun!({ status: 'ok', messages: [], result: null })
  })
  await waitForUi(() => expect(editor.authoredDocument.nodes[target.id].name).toBe('FromSessionA'))
})

test('#5935 stop awaits cancelNative completion before a new native run starts', async () => {
  const pluginId = 'com.example.native.stop5935'
  const runResolvers: Array<(value: unknown) => void> = []
  let resolveCancel: ((value: unknown) => void) | null = null
  const cancelCalls: unknown[] = []
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok' as const, plugins: [{
      grant,
      id: pluginId,
      name: 'Native 5935',
      displayName: 'Native 5935',
      manifestText: nativeManifest(pluginId),
      manifestPath: 'manifest.json',
      native: true,
      nativePlatforms: [platformKey],
    }] }),
    runNative: () => new Promise(resolve => { runResolvers.push(resolve) }),
    cancelNative: (request: unknown) => {
      cancelCalls.push(request)
      return new Promise(resolve => { resolveCancel = resolve })
    },
    onNativeHostRequest: () => () => {},
    openUi: async () => ({ status: 'ok' as const }),
    closeUi: async () => ({ status: 'ok' as const }),
    postUi: async () => ({ status: 'ok' as const }),
    onUiMessage: () => () => {},
    onUiClosed: () => () => {},
    onLaunch: () => () => {},
    onChanged: () => () => {},
  })
  const editor = new Editor(blank('Native stop 5935'))
  editors.push(editor)
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
  await waitForUi(() => expect(document.body.textContent).toContain('Native 5935'))
  await act(async () => { buttonByText('Run').click() })
  await waitForUi(() => {
    expect(runResolvers).toHaveLength(1)
    expect(buttonByText('Stop plugin').disabled).toBe(false)
  })
  await act(async () => { buttonByText('Stop plugin').click() })
  await waitForUi(() => expect(cancelCalls).toEqual([{ grant }]))
  expect(resolveCancel).toBeTypeOf('function')
  await act(async () => { buttonByText('Run').click() })
  await act(async () => { await Promise.resolve() })
  expect(runResolvers).toHaveLength(1)
  await act(async () => {
    resolveCancel!({ status: 'ok' })
    runResolvers[0]!({ status: 'cancelled' })
  })
  await waitForUi(() => expect(runResolvers).toHaveLength(2))
  await act(async () => {
    runResolvers[1]!({ status: 'ok', messages: [], result: null })
  })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-stop-btn"]')).toBeNull())
})

test('#5935 web fallback archive input accepts .nativeplugin', async () => {
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok' as const, plugins: [] }),
    onLaunch: () => () => {},
    onChanged: () => () => {},
    onUiNotice: () => () => {},
  })
  await act(async () => {
    root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />)
  })
  await waitForUi(() => expect(document.querySelector('input[type="file"]')).toBeTruthy())
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  const accept = (input.getAttribute('accept') ?? '').split(',').map(item => item.trim())
  expect(accept).toContain('.nativeplugin')
  expect(accept).toContain('.zip')
})

test('#5935 desktop folder import shows an explicit platform mismatch error', async () => {
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok' as const, plugins: [] }),
    pick: async () => ({ status: 'error' as const, code: 'PLUGIN_INSTALL_PLATFORM_UNSUPPORTED', message: 'unsafe /private/secret detail' }),
    onLaunch: () => () => {},
    onChanged: () => () => {},
    onUiNotice: () => () => {},
  })
  await act(async () => {
    root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />)
  })
  await waitForUi(() => expect(document.body.textContent).toContain('Load plugin folder'))
  await act(async () => { buttonByText('Load plugin folder…').click() })
  await waitForUi(() => {
    const alert = document.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alert).toMatch(/platform and architecture/i)
    expect(alert).not.toContain('/private/secret')
  })
})
