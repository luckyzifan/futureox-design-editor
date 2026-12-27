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

test('#4754/#8172 local plugin listing follows Sketch/Figma mode switches without fetching any online catalog', async () => {
  const catalog = vi.fn(async ({ source }: { source: PluginCatalogSource }) => ({
    status: 'ok' as const,
    source,
    items: [],
    truncated: false,
    fetchedAt: 1700000000000,
  }))
  const figmaGrant = '00000000-0000-4000-8000-000000004754'
  const sketchGrant = '00000000-0000-4000-8000-000000004755'
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [
          {
            grant: figmaGrant,
            manifestText: JSON.stringify({ name: 'Figma Local Tool', id: 'local.figma.4754', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
          },
          {
            grant: sketchGrant,
            manifestText: JSON.stringify({ name: 'Sketch Local Tool', identifier: 'local.sketch.4754', commands: [{ name: 'Run', identifier: 'run', script: 's.js' }] }),
            manifestPath: 'Contents/Sketch/manifest.json',
          },
        ],
      }),
      catalog,
    },
  } as unknown as DesktopBridge
  await act(async () => { root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />) })
  await act(async () => { await vi.waitFor(() => expect(document.body.textContent).toContain('Sketch Local Tool')) })
  expect(document.body.textContent).not.toContain('Figma Local Tool')
  expect(document.querySelector('[data-testid="plugin-tab-discover"]')).toBeNull()
  expect(document.querySelector('.plugin-panel-backdrop')?.classList.contains('is-bottom-popover')).toBe(false)

  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await act(async () => { await vi.waitFor(() => expect(document.body.textContent).toContain('Figma Local Tool')) })
  expect(document.body.textContent).not.toContain('Sketch Local Tool')
  expect(document.querySelector('.plugin-panel-backdrop')?.classList.contains('is-bottom-popover')).toBe(true)
  expect(catalog).not.toHaveBeenCalled()
})
