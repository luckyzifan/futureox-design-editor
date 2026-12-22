// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import type { Editor } from '../engine'
import { resetFigmaDevMode, setFigmaDevMode } from '../figma-dev-mode'
import { interfacePreference } from '../interface-preference'
import {
  acceptedDeclaredPlugins,
  acceptedDeclaredPluginsForHost,
  LOCAL_PLUGIN_ACCEPT_LIMIT,
} from './catalog'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  resetFigmaDevMode()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  interfacePreference.reset()
  resetFigmaDevMode()
  localStorage.clear()
  document.body.replaceChildren()
})

function declaredEntry(index: number, name: string, editorType: string[] = ['figma']) {
  return {
    grant: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    manifestText: JSON.stringify({
      name,
      id: `local.plugin.${index + 1}`,
      api: '1.0.0',
      main: 'code.js',
      editorType,
    }),
  }
}

test('#5043 accepts 33..64 local plugins and filters editorType before enforcing the 64-plugin limit', () => {
  expect(LOCAL_PLUGIN_ACCEPT_LIMIT).toBe(64)

  // Exact #5043 reproduction: 33 enabled plugins total (1 FigJam + 1 Dev + 31 Figma,
  // with Sort Layers as #33 at the end of the directory scan).
  const thirtyThree = [
    declaredEntry(0, 'Vote Tally', ['figjam']),
    declaredEntry(1, 'Annotations Sample Plugin', ['dev']),
    ...Array.from({ length: 30 }, (_, i) => declaredEntry(i + 2, `Figma Tool ${String(i + 1).padStart(2, '0')}`, ['figma'])),
    declaredEntry(32, 'Sort Layers', ['figma']),
  ]
  const figmaOnly = acceptedDeclaredPlugins(thirtyThree, 'figma')
  expect(figmaOnly).toHaveLength(31)
  expect(figmaOnly.at(-1)?.name).toBe('Sort Layers')

  // 64 Figma plugins preceded by FigJam, Dev, Slides and Buzz plugins:
  // non-Figma plugins must not consume any of the 64 Figma slots.
  const mixedOver64 = [
    declaredEntry(0, 'Vote Tally', ['figjam']),
    declaredEntry(1, 'Annotations Sample Plugin', ['dev']),
    declaredEntry(2, 'Slides Helper', ['slides']),
    declaredEntry(3, 'Buzz Helper', ['buzz']),
    ...Array.from({ length: 64 }, (_, i) => declaredEntry(i + 4, `Installed Figma ${String(i + 1).padStart(2, '0')}`, ['figma'])),
    declaredEntry(68, 'Overflow Figma 65', ['figma']),
  ]
  const acceptedFigma = acceptedDeclaredPlugins(mixedOver64, 'figma')
  expect(acceptedFigma).toHaveLength(64)
  expect(acceptedFigma[0]?.name).toBe('Installed Figma 01')
  expect(acceptedFigma[63]?.name).toBe('Installed Figma 64')
  expect(acceptedFigma.some(p => p.name === 'Overflow Figma 65')).toBe(false)

  // Host acceptance preserves all 64 active-layout plugins plus non-active declarations in order.
  const hostAccepted = acceptedDeclaredPluginsForHost(mixedOver64, 'figma')
  const visibleFigma = hostAccepted.filter(p => p.editorType.includes('figma'))
  expect(visibleFigma).toHaveLength(64)
  expect(visibleFigma[63]?.name).toBe('Installed Figma 64')
  expect(hostAccepted.filter(p => p.editorType.includes('dev'))).toHaveLength(1)
  expect(hostAccepted.filter(p => p.editorType.includes('figjam'))).toHaveLength(1)
})

test('#5043 PluginPanel Installed list renders all 33..64 enabled Figma plugins alongside FigJam/Dev plugins', async () => {
  const mixed = [
    declaredEntry(0, 'Vote Tally', ['figjam']),
    declaredEntry(1, 'Annotations Sample Plugin', ['dev']),
    ...Array.from({ length: 63 }, (_, i) => declaredEntry(i + 2, `Installed Tool ${String(i + 1).padStart(2, '0')}`, ['figma'])),
    declaredEntry(65, 'Sort Layers', ['figma']),
  ]
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: mixed }),
    },
  } as unknown as DesktopBridge

  await act(async () => {
    root.render(<PluginPanel editor={{} as Editor} desktop={desktop} onClose={() => {}} />)
  })

  await act(async () => {
    await vi.waitFor(() => {
      const items = [...document.querySelectorAll('.plugin-local-list li span')].map(el => el.textContent)
      expect(items).toHaveLength(64)
      expect(items[0]).toBe('Installed Tool 01')
      expect(items.at(-1)).toBe('Sort Layers')
    })
  })
  expect(document.body.textContent).not.toContain('Vote Tally')
  expect(document.body.textContent).not.toContain('Annotations Sample Plugin')

  // Switching to Dev Mode reveals the Dev plugin without losing it.
  await act(async () => { setFigmaDevMode(true) })
  await act(async () => {
    await vi.waitFor(() => {
      const items = [...document.querySelectorAll('.plugin-local-list li span')].map(el => el.textContent)
      expect(items).toEqual(['Annotations Sample Plugin'])
    })
  })
})
