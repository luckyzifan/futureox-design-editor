// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge, PluginCatalogItem, PluginCatalogSource } from '../desktop'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  interfacePreference.set({ locale: 'en' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

function catalogItem(overrides: Partial<PluginCatalogItem> & Pick<PluginCatalogItem, 'id' | 'title'>): PluginCatalogItem {
  return {
    source: 'figma',
    description: 'A helpful plugin',
    downloadable: true,
    ...overrides,
  }
}

function okCatalog(source: PluginCatalogSource, items: PluginCatalogItem[], truncated = false) {
  return { status: 'ok' as const, source, items, truncated, fetchedAt: 1_700_000_000_000 }
}

function fakeDesktop(plugins: Record<string, unknown>, extra: Record<string, unknown> = {}): DesktopBridge {
  return { plugins, ...extra } as unknown as DesktopBridge
}

async function renderPanel(desktop?: DesktopBridge) {
  await act(async () => {
    root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />)
  })
}

async function waitForUi(check: () => void) {
  await act(async () => {
    await vi.waitFor(check)
  })
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === text)
  expect(button, `button "${text}"`).toBeTruthy()
  return button as HTMLButtonElement
}

function setSearch(value: string) {
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-catalog-search"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('renders localized Installed/Discover tabs, Discover only when catalog is available, and no native select', async () => {
  const catalog = vi.fn(async ({ source }: { source: PluginCatalogSource }) => okCatalog(source, [
    catalogItem({ id: 'figma-1', title: 'Contrast Checker' }),
  ]))
  await renderPanel(fakeDesktop({ list: async () => ({ status: 'ok', plugins: [] }), catalog }))
  expect(document.querySelector('select')).toBeNull()
  expect(document.querySelector('[data-testid="plugin-tab-installed"]')?.textContent).toBe('Installed')
  expect(document.querySelector('[data-testid="plugin-tab-discover"]')?.textContent).toBe('Discover')

  await act(async () => { buttonByText('Discover').click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Search plugins'))
  expect(document.querySelector('select')).toBeNull()
  await waitForUi(() => expect(document.body.textContent).toContain('Contrast Checker'))
  expect(catalog).toHaveBeenCalledWith({ source: 'figma' })

  await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
  expect(document.querySelector('[data-testid="plugin-tab-installed"]')?.textContent).toBe('已安装')
  expect(document.querySelector('[data-testid="plugin-tab-discover"]')?.textContent).toBe('下载')
  expect(document.body.textContent).toContain('搜索插件')
  expect(document.body.textContent).toContain('刷新')
  expect(document.querySelector('select')).toBeNull()

  await act(async () => root.unmount())
  root = createRoot(mount)
  interfacePreference.set({ locale: 'en' })
  await renderPanel(fakeDesktop({ list: async () => ({ status: 'ok', plugins: [] }) }))
  expect(document.querySelector('[data-testid="plugin-tab-installed"]')).toBeTruthy()
  expect(document.querySelector('[data-testid="plugin-tab-discover"]')).toBeNull()
  expect(document.body.textContent).toContain('No local plugins found. Add a plugin folder and reopen this panel.')
})

test('source switch fetches Sketch once, caches each source, and search filters without refetching', async () => {
  const calls: PluginCatalogSource[] = []
  const openExternalLink = vi.fn(async () => ({ status: 'ok' as const }))
  let releaseFigma: () => void = () => {}
  const figmaGate = new Promise<void>(resolve => { releaseFigma = resolve })
  const figmaItems = [
    catalogItem({
      id: 'figma-1', source: 'figma', title: 'Contrast Checker', description: 'Checks colors',
      author: 'Ada Lovelace', version: '1.2.3', updated: '2026-04-01T12:00:00Z', license: 'MIT',
      homepage: 'https://example.test/contrast',
    }),
    catalogItem({
      id: 'figma-2', source: 'figma', title: 'Shadow Inspector', description: 'Inspects shadows', author: 'Grace Hopper',
      communityUrl: 'https://example.test/shadow',
    }),
  ]
  const sketchItems = [
    catalogItem({
      id: 'sketch-1', source: 'sketch', title: 'Sketch Renamer', description: 'Renames layers', author: 'Hedy Lamarr',
      homepage: 'javascript:alert(1)',
    }),
  ]
  const catalog = vi.fn(async ({ source }: { source: PluginCatalogSource }) => {
    calls.push(source)
    if (source === 'figma') {
      await figmaGate
      return okCatalog('figma', figmaItems)
    }
    return okCatalog('sketch', sketchItems)
  })
  await renderPanel(fakeDesktop({ list: async () => ({ status: 'ok', plugins: [] }), catalog }, { openExternalLink }))

  await act(async () => { buttonByText('Discover').click() })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-catalog-loading"]')).toBeTruthy())
  expect(calls).toEqual(['figma'])
  await act(async () => { releaseFigma() })
  await waitForUi(() => expect(document.body.textContent).toContain('Contrast Checker'))
  expect(document.body.textContent).toContain('Figma')
  expect(document.body.textContent).toContain('By Ada Lovelace')
  expect(document.body.textContent).toContain('Version 1.2.3')
  expect(document.body.textContent).toContain('Updated 2026-04-01')
  expect(document.body.textContent).toContain('License: MIT')
  expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-figma"]')?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-page-figma-1"]')!.click() })
  expect(openExternalLink).toHaveBeenCalledWith({ url: 'https://example.test/contrast' })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-page-figma-2"]')!.click() })
  expect(openExternalLink).toHaveBeenCalledWith({ url: 'https://example.test/shadow' })

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-sketch"]')!.click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Sketch Renamer'))
  expect(document.body.textContent).not.toContain('Shadow Inspector')
  expect(calls).toEqual(['figma', 'sketch'])
  expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-sketch"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[data-testid="plugin-catalog-page-sketch-1"]')).toBeNull()

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-figma"]')!.click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Shadow Inspector'))
  expect(calls).toEqual(['figma', 'sketch'])

  await act(async () => { setSearch('ADA') })
  expect(document.querySelectorAll('[data-testid="plugin-catalog-item"]')).toHaveLength(1)
  expect(document.querySelector('[data-testid="plugin-catalog-item"]')?.textContent).toContain('Contrast Checker')
  expect(document.querySelector('[data-testid="plugin-catalog-count"]')?.textContent).toBe('1 result')
  expect(calls).toEqual(['figma', 'sketch'])

  await act(async () => { setSearch('renamer') })
  expect(document.querySelectorAll('[data-testid="plugin-catalog-item"]')).toHaveLength(0)
  expect(document.querySelector('[data-testid="plugin-catalog-empty"]')?.textContent).toContain('No plugins match "renamer".')
  expect(calls).toEqual(['figma', 'sketch'])

  await act(async () => { setSearch('') })
  expect(document.querySelectorAll('[data-testid="plugin-catalog-item"]')).toHaveLength(2)
  expect(document.querySelector('[data-testid="plugin-catalog-count"]')?.textContent).toBe('2 results')
  expect(calls).toEqual(['figma', 'sketch'])
})

test('shows the first 60 matches, Load more reveals the rest, and truncated catalogs show a note', async () => {
  const items = Array.from({ length: 70 }, (_, index) => catalogItem({
    id: `item-${index + 1}`,
    title: `Tool ${String(index + 1).padStart(2, '0')}`,
    description: `Description ${index + 1}`,
  }))
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok', plugins: [] }),
    catalog: async ({ source }: { source: PluginCatalogSource }) => okCatalog(source, items, true),
  })
  await renderPanel(desktop)
  await act(async () => { buttonByText('Discover').click() })
  await waitForUi(() => expect(document.querySelectorAll('[data-testid="plugin-catalog-item"]')).toHaveLength(60))
  expect(document.querySelector('[data-testid="plugin-catalog-count"]')?.textContent).toBe('70 results')
  expect(document.querySelector('[data-testid="plugin-catalog-truncated"]')?.textContent).toContain('truncated')
  expect(document.querySelector('[data-testid="plugin-catalog-item"]')?.textContent).toContain('Tool 01')
  expect(document.body.textContent).not.toContain('Tool 61')

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-load-more"]')!.click() })
  expect(document.querySelectorAll('[data-testid="plugin-catalog-item"]')).toHaveLength(70)
  expect(document.body.textContent).toContain('Tool 70')
  expect(document.querySelector('[data-testid="plugin-catalog-load-more"]')).toBeNull()
})

test('install success shows progress and name, refreshes plugins.list, and keeps onChanged reloads', async () => {
  const manifestText = JSON.stringify({
    name: 'Catalog Plugin', id: 'com.example.catalog', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  const grant = '00000000-0000-4000-8000-000000000099'
  let installed = false
  let listCalls = 0
  let changedListener: (() => void) | undefined
  const installCalls: unknown[] = []
  let releaseInstall: () => void = () => {}
  const installGate = new Promise<void>(resolve => { releaseInstall = resolve })
  const item = catalogItem({ id: 'figma-1', source: 'figma', title: 'Catalog Tool', description: 'Adds catalog powers' })
  const desktop = fakeDesktop({
    list: async () => {
      listCalls += 1
      return { status: 'ok', plugins: installed ? [{ grant, manifestText }] : [] }
    },
    catalog: async ({ source }: { source: PluginCatalogSource }) => okCatalog(source, [item]),
    installCatalog: async (request: { source: PluginCatalogSource; id: string }) => {
      installCalls.push(request)
      await installGate
      installed = true
      return { status: 'ok', source: 'figma', id: 'figma-1', pluginId: 'com.example.catalog', name: 'Catalog Plugin' }
    },
    onChanged: (callback: () => void) => {
      changedListener = callback
      return () => {}
    },
  })
  await renderPanel(desktop)
  await waitForUi(() => expect(listCalls).toBeGreaterThanOrEqual(1))
  expect(typeof changedListener).toBe('function')

  await act(async () => { buttonByText('Discover').click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Catalog Tool'))
  await act(async () => { buttonByText('Install').click() })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-catalog-installing"]')).toBeTruthy())
  expect(document.querySelector('[data-testid="plugin-catalog-installing"]')?.getAttribute('data-installing-id')).toBe('figma:figma-1')
  expect(document.querySelector('[data-testid="plugin-catalog-installing"]')?.textContent).toContain('Catalog Tool')
  const installingButton = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-1"]')!
  expect(installingButton.disabled).toBe(true)
  expect(installingButton.textContent).toBe('Installing…')
  expect(installCalls).toEqual([{ source: 'figma', id: 'figma-1' }])

  await act(async () => { releaseInstall() })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-catalog-install-status"]')?.textContent).toBe('Installed plugin: Catalog Plugin'))
  await waitForUi(() => expect(listCalls).toBeGreaterThanOrEqual(2))
  expect(document.querySelector('[data-testid="plugin-catalog-installing"]')).toBeNull()
  const installedButton = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-1"]')!
  expect(installedButton.disabled).toBe(true)
  expect(installedButton.textContent).toBe('Installed')
  expect(installCalls).toEqual([{ source: 'figma', id: 'figma-1' }])

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-tab-installed"]')!.click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Catalog Plugin'))
  expect(document.body.textContent).toContain('Local plugins')
  expect(buttonByText('Run')).toBeTruthy()

  const beforeChanged = listCalls
  await act(async () => {
    changedListener?.()
    await vi.waitFor(() => expect(listCalls).toBeGreaterThan(beforeChanged))
  })
})

test('#4860 installed catalog state survives closing and reopening the panel', async () => {
  const manifestText = JSON.stringify({
    name: 'Reopen Tool', id: 'com.example.reopen', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  const grant = '00000000-0000-4000-8000-000000000098'
  let installed = false
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok' as const, plugins: installed ? [{ grant, manifestText }] : [] }),
    catalog: async ({ source }: { source: PluginCatalogSource }) => okCatalog(source, [
      catalogItem({ id: 'figma-reopen', source: 'figma', title: 'Reopen Tool', description: 'x' }),
    ]),
    installCatalog: async () => {
      installed = true
      return { status: 'ok' as const, source: 'figma' as const, id: 'figma-reopen', pluginId: 'com.example.reopen', name: 'Reopen Tool' }
    },
  })
  await renderPanel(desktop)
  await act(async () => { buttonByText('Discover').click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Reopen Tool'))
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-reopen"]')!.click() })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-catalog-install-status"]')?.textContent).toContain('Reopen Tool'))
  await act(async () => root.unmount())
  mount.remove()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  await renderPanel(desktop)
  await act(async () => { buttonByText('Discover').click() })
  await waitForUi(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-reopen"]')
    expect(button?.textContent).toBe('Installed')
    expect(button?.disabled).toBe(true)
  })
})

test('catalog install errors are localized and non-downloadable items stay disabled', async () => {
  const available = catalogItem({ id: 'figma-1', title: 'Available Tool' })
  const unavailable = catalogItem({ id: 'figma-2', title: 'Local Only Tool', downloadable: false })
  const desktop = fakeDesktop({
    list: async () => ({ status: 'ok', plugins: [] }),
    catalog: async ({ source }: { source: PluginCatalogSource }) => okCatalog(source, [available, unavailable]),
    installCatalog: async () => ({
      status: 'error' as const,
      code: 'PLUGIN_CATALOG_INSTALL_FAILED',
      message: 'raw EACCES backend detail',
    }),
  })
  await renderPanel(desktop)
  await act(async () => { buttonByText('Discover').click() })
  await waitForUi(() => expect(document.body.textContent).toContain('Available Tool'))

  const unavailableButton = document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-2"]')!
  expect(unavailableButton.disabled).toBe(true)
  expect(unavailableButton.textContent).toBe('Unavailable')

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-install-figma-1"]')!.click() })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-catalog-install-error"]')?.textContent).toBe('Could not install the plugin. Try again.'))
  expect(document.body.textContent).not.toContain('raw EACCES backend detail')

  await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
  expect(document.querySelector('[data-testid="plugin-catalog-install-error"]')?.textContent).toBe('安装插件失败，请重试')
  expect(unavailableButton.textContent).toBe('不可下载')
})
