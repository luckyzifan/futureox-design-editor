// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge, PluginCatalogSource } from '../desktop'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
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

function setInstalledSearch(value: string) {
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-installed-search"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('#8172 pure-local desktop PluginPanel never renders online Discover/下载 tab, uses zero native selects, and provides installed search', async () => {
  const catalog = vi.fn(async ({ source }: { source: PluginCatalogSource }) => ({
    status: 'ok' as const,
    source,
    items: [],
    truncated: false,
    fetchedAt: 1_700_000_000_000,
  }))
  await renderPanel(fakeDesktop({ list: async () => ({ status: 'ok', plugins: [] }), catalog }))
  expect(document.querySelector('select')).toBeNull()
  expect(document.querySelector('[data-testid="plugin-tab-discover"]')).toBeNull()
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Discover' || b.textContent === '下载')).toBe(false)
  expect(catalog).not.toHaveBeenCalled()

  const search = document.querySelector<HTMLInputElement>('[data-testid="plugin-installed-search"]')
  expect(search).not.toBeNull()
  expect(search?.getAttribute('aria-label')).toBe('Search installed plugins')
  expect(document.body.textContent).toContain('No local plugins found. Add a plugin folder and reopen this panel.')

  await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
  expect(document.querySelector('[data-testid="plugin-tab-discover"]')).toBeNull()
  expect(search?.getAttribute('aria-label')).toBe('搜索已安装插件')
  expect(document.querySelector('select')).toBeNull()
  expect(catalog).not.toHaveBeenCalled()
})

test('#8172 installed plugin search filters local plugins by name and command and keeps onChanged disk reloads', async () => {
  const grantA = '00000000-0000-4000-8000-000000000091'
  const grantB = '00000000-0000-4000-8000-000000000092'
  const manifestA = JSON.stringify({
    name: 'Contrast Checker', id: 'local.contrast', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    menu: [{ name: 'Audit WCAG Ratio', command: 'audit-wcag' }],
  })
  const manifestB = JSON.stringify({
    name: 'Shadow Inspector', id: 'local.shadow', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  let plugins = [{ grant: grantA, manifestText: manifestA }]
  let listCalls = 0
  let changedListener: (() => void) | undefined
  const desktop = fakeDesktop({
    list: async () => {
      listCalls += 1
      return { status: 'ok', plugins }
    },
    onChanged: (callback: () => void) => {
      changedListener = callback
      return () => {}
    },
  })
  await renderPanel(desktop)
  await waitForUi(() => expect(document.body.textContent).toContain('Contrast Checker'))
  expect(typeof changedListener).toBe('function')

  plugins = [
    { grant: grantA, manifestText: manifestA },
    { grant: grantB, manifestText: manifestB },
  ]
  const beforeChanged = listCalls
  await act(async () => {
    changedListener?.()
    await vi.waitFor(() => expect(listCalls).toBeGreaterThan(beforeChanged))
  })
  await waitForUi(() => expect(document.querySelectorAll('.plugin-local-list li')).toHaveLength(2))

  // Search by command name
  await act(async () => { setInstalledSearch('wcag') })
  expect([...document.querySelectorAll('.plugin-local-list li span')].map(el => el.textContent)).toEqual(['Contrast Checker'])

  // Search by plugin name
  await act(async () => { setInstalledSearch('shadow') })
  expect([...document.querySelectorAll('.plugin-local-list li span')].map(el => el.textContent)).toEqual(['Shadow Inspector'])

  // Zero-match empty state + clear search button
  await act(async () => { setInstalledSearch('nonexistent') })
  expect(document.querySelectorAll('.plugin-local-list li')).toHaveLength(0)
  expect(document.querySelector('[data-testid="plugin-installed-search-empty"]')?.textContent).toContain('nonexistent')
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-installed-search-clear"]')!.click() })
  expect(document.querySelectorAll('.plugin-local-list li')).toHaveLength(2)
})
