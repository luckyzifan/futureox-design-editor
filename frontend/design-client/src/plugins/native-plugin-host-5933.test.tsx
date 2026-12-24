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

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
const grant = '59330000-0000-4000-8000-000000000001'
const nativeToken = '59330000-0000-4000-8000-000000000002'
const platformKey = `${process.platform}-${process.arch}`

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
    name: 'Native 5933',
    version: '1.0.0',
    protocol: 2,
    executables: { [platformKey]: 'bin/native' },
    permissions: ['notify', 'document.write'],
  })
}

function setupNativeRun(pluginId: string) {
  let requestCallback: ((request: unknown) => void) | null = null
  let resolveRun: ((value: unknown) => void) | null = null
  const responses: Array<Record<string, unknown>> = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{
        grant,
        id: pluginId,
        name: 'Native 5933',
        displayName: 'Native 5933',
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
    },
  } as unknown as DesktopBridge
  return {
    desktop,
    responses,
    request: (request: unknown) => requestCallback?.(request),
    resolveRun: (value: unknown) => resolveRun?.(value),
  }
}

test('#5933 failed v2 native plugin run rolls back ghost document.write mutations', async () => {
  const editor = new Editor(blank('Native rollback 5933'))
  editors.push(editor)
  const run = setupNativeRun('com.example.native.tx5933.fail')
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={run.desktop} launch={{ grant, token: 1 }} onClose={() => {}} />)
  })
  await vi.waitFor(() => expect(typeof run.request).toBe('function'))
  await act(async () => {
    run.request({
      token: nativeToken,
      id: '1',
      method: 'document.write',
      params: { operations: [{ type: 'create', kind: 'rectangle', name: 'GhostFromFailedRun', x: 10, y: 10, width: 20, height: 20 }] },
    })
    await Promise.resolve()
  })
  await vi.waitFor(() => {
    expect(run.responses[0]).toMatchObject({ token: nativeToken, id: '1', ok: true })
    expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'GhostFromFailedRun')).toBe(true)
  })
  await act(async () => {
    run.resolveRun({ status: 'error', code: 'NATIVE_PLUGIN_FAILED', message: 'Native plugin failed' })
  })
  await vi.waitFor(() => {
    expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'GhostFromFailedRun')).toBe(false)
    expect(document.querySelector('[role="alert"]')?.textContent ?? '').toContain('Native plugin failed')
  })
  expect(editor.canUndo).toBe(false)
})

test('#5933 successful v2 native plugin run commits document.write mutations', async () => {
  const editor = new Editor(blank('Native commit 5933'))
  const target = node('rectangle', 0, 0, 30, 30)
  target.name = 'Original'
  editor.authoredDocument.nodes[target.id] = target
  editor.authoredDocument.pages[0].children.push(target.id)
  editors.push(editor)
  const run = setupNativeRun('com.example.native.tx5933.ok')
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={run.desktop} launch={{ grant, token: 1 }} onClose={() => {}} />)
  })
  await vi.waitFor(() => expect(typeof run.request).toBe('function'))
  await act(async () => {
    run.request({
      token: nativeToken,
      id: '1',
      method: 'document.write',
      params: { operations: [{ type: 'update', id: target.id, changes: { name: 'CommittedFromRun' } }] },
    })
    await Promise.resolve()
  })
  await vi.waitFor(() => expect(run.responses[0]).toMatchObject({ token: nativeToken, id: '1', ok: true }))
  await act(async () => {
    run.resolveRun({ status: 'ok', messages: [{ type: 'notify', text: 'done' }], result: null })
  })
  await vi.waitFor(() => expect(document.body.textContent).toContain('done'))
  expect(editor.authoredDocument.nodes[target.id].name).toBe('CommittedFromRun')
  expect(editor.canUndo).toBe(true)
})
