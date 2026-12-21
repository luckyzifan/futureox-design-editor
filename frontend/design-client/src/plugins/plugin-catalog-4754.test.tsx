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
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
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

function item(source: PluginCatalogSource): PluginCatalogItem {
  return { id: `${source}-1`, source, title: `${source} plugin`, description: 'Catalog plugin', downloadable: true }
}

test('#4754 Discover defaults to the current Sketch mode and follows mode switches', async () => {
  const calls: PluginCatalogSource[] = []
  const catalog = vi.fn(async ({ source }: { source: PluginCatalogSource }) => {
    calls.push(source)
    return { status: 'ok' as const, source, items: [item(source)], truncated: false, fetchedAt: 1700000000000 }
  })
  const desktop = { plugins: { list: async () => ({ status: 'ok' as const, plugins: [] }), catalog } } as unknown as DesktopBridge
  await act(async () => { root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />) })
  const discover = () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Discover') as HTMLButtonElement
  await act(async () => { discover().click() })
  await act(async () => { await vi.waitFor(() => expect(calls).toEqual(['sketch'])) })
  expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-sketch"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-figma"]')?.getAttribute('aria-pressed')).toBe('false')
  expect(document.body.textContent).toContain('sketch plugin')

  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await act(async () => { await vi.waitFor(() => expect(calls).toEqual(['sketch', 'figma'])) })
  expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-figma"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(document.body.textContent).toContain('figma plugin')
})

test('#4754 Figma mode keeps the Figma default while mounted from a Sketch default', async () => {
  const calls: PluginCatalogSource[] = []
  const catalog = vi.fn(async ({ source }: { source: PluginCatalogSource }) => {
    calls.push(source)
    return { status: 'ok' as const, source, items: [item(source)], truncated: false, fetchedAt: 1700000000000 }
  })
  const desktop = { plugins: { list: async () => ({ status: 'ok' as const, plugins: [] }), catalog } } as unknown as DesktopBridge
  await act(async () => { root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />) })
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  const discover = () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Discover') as HTMLButtonElement
  await act(async () => { discover().click() })
  await act(async () => { await vi.waitFor(() => expect(calls).toEqual(['figma'])) })
  expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-catalog-source-figma"]')?.getAttribute('aria-pressed')).toBe('true')
})
