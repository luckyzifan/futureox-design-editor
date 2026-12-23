// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge, PluginCatalogItem, PluginCatalogSource } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { lastPluginLaunch } from './last-plugin'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const INSTALLED_CATALOG_KEY = 'futureox.plugin-catalog.installed.v1'
const grant = '00000000-0000-4000-8000-000000000542'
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

function catalogItem(overrides: Partial<PluginCatalogItem> & Pick<PluginCatalogItem, 'id' | 'title'>): PluginCatalogItem {
  return { source: 'figma', description: 'A helpful plugin', downloadable: true, ...overrides }
}

function okCatalog(source: PluginCatalogSource, items: PluginCatalogItem[]) {
  return { status: 'ok' as const, source, items, truncated: false, fetchedAt: 1_700_000_000_000 }
}

function fakeDesktop(plugins: Record<string, unknown>): DesktopBridge {
  return { plugins } as unknown as DesktopBridge
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === text)
  expect(button, `button "${text}"`).toBeTruthy()
  return button as HTMLButtonElement
}

async function renderPanel(desktop: DesktopBridge, editor: Editor = {} as Editor) {
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
}

async function waitForUi(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, { timeout: 20_000 })
  })
}

test('#5424 desktop archive import runs the installed grant and remembers it for Run Last Plugin', async () => {
  const manifest = {
    name: 'Archive Local', id: 'local.archive.5424', api: '1.0.0', main: 'code.js', editorType: ['figma'] as const,
  }
  const manifestText = JSON.stringify(manifest)
  let installed = false
  let listCalls = 0
  const desktop = fakeDesktop({
    list: async () => {
      listCalls += 1
      return { status: 'ok' as const, plugins: installed ? [{ grant, manifestText }] : [] }
    },
    pickArchive: async () => {
      installed = true
      return { status: 'ok' as const, grant, manifestText, displayName: 'Archive Local' }
    },
    read: async () => ({
      status: 'ok' as const,
      files: { 'code.js': "figma.createRectangle().name = 'archive-ran-5424'; figma.closePlugin('archive done')" },
    }),
    openUi: async () => ({ status: 'ok' as const }),
    closeUi: async () => ({ status: 'ok' as const }),
    postUi: async () => ({ status: 'ok' as const }),
    onUiMessage: () => () => {},
    onUiClosed: () => () => {},
    onUiNotice: () => () => {},
    onLaunch: () => () => {},
    onChanged: () => () => {},
  })
  const editor = new Editor(blank('Archive panel 5424'))
  editors.push(editor)
  await renderPanel(desktop, editor)
  await waitForUi(() => expect(document.body.textContent).toContain('No local plugins found'))
  await act(async () => { buttonByText('Load plugin archive…').click() })
  await waitForUi(() => {
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'archive-ran-5424')).toBe(true)
    expect(lastPluginLaunch()).toEqual({ grant, pluginId: 'local.archive.5424' })
  })
  expect(listCalls).toBeGreaterThanOrEqual(2)
  expect(document.querySelector('[role="status"]')?.textContent).toBe('archive done')
})

test('#5424 Discover installed state follows disk scans, matches folder-installed names, and never resurrects removed plugins', async () => {
  localStorage.setItem(INSTALLED_CATALOG_KEY, JSON.stringify({
    'figma:gone': 'local.gone',
    'figma:keep': 'local.keep',
  }))
  const keepGrant = '00000000-0000-4000-8000-000000000543'
  const folderGrant = '00000000-0000-4000-8000-000000000544'
  const keepManifest = JSON.stringify({
    name: 'Keep Disk Name', id: 'local.keep', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  const folderManifest = JSON.stringify({
    name: 'Folder Installed', id: 'local.folder', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  let installed = [
    { grant: keepGrant, manifestText: keepManifest },
    { grant: folderGrant, manifestText: folderManifest },
  ]
  const removeCalls: Array<{ grant: string }> = []
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok' as const, plugins: installed.map(plugin => ({ ...plugin })) }),
    remove: async (request: { grant: string }) => {
      removeCalls.push(request)
      const index = installed.findIndex(plugin => plugin.grant === request.grant)
      if (index >= 0) installed = installed.filter((_, cursor) => cursor !== index)
      return { status: 'ok' as const, id: 'local.keep', name: 'Keep Disk Name' }
    },
    catalog: async ({ source }: { source: PluginCatalogSource }) => okCatalog(source, [
      catalogItem({ id: 'gone', source: 'figma', title: 'Gone Tool' }),
      catalogItem({ id: 'keep', source: 'figma', title: 'Keep Tool' }),
      catalogItem({ id: 'folder', source: 'figma', title: 'Folder Installed' }),
    ]),
    read: async () => ({ status: 'ok' as const, files: {} }),
    openUi: async () => ({ status: 'ok' as const }),
    closeUi: async () => ({ status: 'ok' as const }),
    postUi: async () => ({ status: 'ok' as const }),
    onUiMessage: () => () => {},
    onUiClosed: () => () => {},
    onUiNotice: () => () => {},
    onLaunch: () => () => {},
    onChanged: () => () => {},
  })
  await renderPanel(desktop)
  await waitForUi(() => {
    expect(JSON.parse(localStorage.getItem(INSTALLED_CATALOG_KEY) ?? '{}')).toEqual({ 'figma:keep': 'local.keep' })
  })
  const removeButton = document.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-local.keep"]')
  expect(removeButton).toBeTruthy()
  await act(async () => { removeButton!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-confirm"]')!.click() })
  await waitForUi(() => {
    expect(removeCalls).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(INSTALLED_CATALOG_KEY) ?? '{}')).toEqual({})
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-tab-discover"]')!.click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Gone Tool'))
  const goneButton = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-gone"]')!
  const keepButton = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-keep"]')!
  const folderButton = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-folder"]')!
  expect(goneButton.textContent).toBe('Install')
  expect(goneButton.disabled).toBe(false)
  expect(keepButton.textContent).toBe('Install')
  expect(keepButton.disabled).toBe(false)
  expect(folderButton.textContent).toBe('Installed')
  expect(folderButton.disabled).toBe(true)
})

test('#5424 Stop cancels an active native plugin run through the desktop host', async () => {
  const nativeManifest = JSON.stringify({
    schema: 'futureox.native-plugin@1',
    id: 'com.example.native.stop5424',
    name: 'Native Stop',
    version: '1.0.0',
    executables: { [`${process.platform}-${process.arch}`]: 'bin/native' },
    permissions: ['notify'],
  })
  const cancelCalls: unknown[] = []
  let resolveRun: ((value: unknown) => void) | null = null
  const desktop = fakeDesktop({
    list: async () => ({
      status: 'ok' as const,
      plugins: [{
        grant,
        manifestText: nativeManifest,
        manifestPath: 'manifest.json',
        native: true,
        nativePlatforms: [`${process.platform}-${process.arch}`],
      }],
    }),
    runNative: async () => new Promise(resolve => { resolveRun = resolve }),
    cancelNative: async (request: unknown) => {
      cancelCalls.push(request)
      resolveRun?.({ status: 'cancelled' })
      return { status: 'ok' as const }
    },
    openUi: async () => ({ status: 'ok' as const }),
    closeUi: async () => ({ status: 'ok' as const }),
    postUi: async () => ({ status: 'ok' as const }),
    onNativeHostRequest: () => () => {},
    onUiMessage: () => () => {},
    onUiClosed: () => () => {},
    onUiNotice: () => () => {},
    onLaunch: () => () => {},
    onChanged: () => () => {},
  })
  await renderPanel(desktop)
  await waitForUi(() => expect(document.body.textContent).toContain('Native Stop'))
  const runButton = [...document.querySelectorAll<HTMLButtonElement>('.plugin-local-list button')]
    .find(button => button.textContent === 'Run')!
  await act(async () => { runButton.click() })
  await waitForUi(() => expect(buttonByText('Stop plugin').disabled).toBe(false))
  await act(async () => { buttonByText('Stop plugin').click() })
  expect(cancelCalls).toEqual([{ grant }])
  await waitForUi(() => expect(buttonByText('Stop plugin').disabled).toBe(true))
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
})
