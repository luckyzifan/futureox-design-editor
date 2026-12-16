// @vitest-environment jsdom
// Focused regression contract for Linux Sketch settings → Layers dropdowns (#3469).
// The production fix landed with the in-app listbox conversion in #3457; this
// pins the two controls named in #3469 specifically (jsdom DOM contract only).
import React, { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { interfacePreference } from './interface-preference'
import { SettingsDialog } from './SettingsDialog'
import { sketchLayerPreference } from './sketch-layer-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  sketchLayerPreference.reset()
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  sketchLayerPreference.reset()
  localStorage.clear()
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function render(element: ReactNode) {
  await act(async () => { root!.render(element) })
  await flush()
}

test('#3469 Sketch layer settings distribution and flatten selects are app listboxes, not native lists', async () => {
  const editor = new Editor(blank('Sketch layer selects'))
  editors.push(editor)
  await render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="layers" />)
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  const layers = dialog.querySelector<HTMLElement>('[role="tabpanel"][id$="-panel-layers"]')!
  expect(layers).not.toBeNull()

  const distributionTrigger = layers.querySelector<HTMLButtonElement>('[data-testid="sketch-distribution-policy"]')!
  const flattenTrigger = layers.querySelector<HTMLButtonElement>('[data-testid="sketch-flatten-scale"]')!
  expect(distributionTrigger).not.toBeNull()
  expect(flattenTrigger).not.toBeNull()
  expect(distributionTrigger.tagName).toBe('BUTTON')
  expect(flattenTrigger.tagName).toBe('BUTTON')
  expect(distributionTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(flattenTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(distributionTrigger.getAttribute('aria-label')).toBe('分布时')
  expect(flattenTrigger.getAttribute('aria-label')).toBe('拼合倍率')
  // Neither card is rendered with a native OS-drawn <select>.
  const distributionCard = distributionTrigger.closest('.settings-card')
  const flattenCard = flattenTrigger.closest('.settings-card')
  expect(distributionCard).not.toBeNull()
  expect(flattenCard).not.toBeNull()
  expect(distributionCard!.querySelector('select')).toBeNull()
  expect(flattenCard!.querySelector('select')).toBeNull()
  expect(layers.querySelectorAll('select')).toHaveLength(0)

  await act(async () => { distributionTrigger.click() })
  const distributionMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-distribution-policy-menu"]')!
  expect(distributionMenu).not.toBeNull()
  expect(distributionMenu.className).toContain('app-select-menu')
  expect([...distributionMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
    .toEqual(['每次询问', '置于亚像素上', '不均匀整像素分布'])
  await act(async () => { distributionMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="subpixels"]')!.click() })
  expect(sketchLayerPreference.getSnapshot().distributionPolicy).toBe('subpixels')
  expect(distributionTrigger.textContent).toContain('置于亚像素上')

  await act(async () => { flattenTrigger.click() })
  const flattenMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-flatten-scale-menu"]')!
  expect(flattenMenu).not.toBeNull()
  expect(flattenMenu.className).toContain('app-select-menu')
  expect([...flattenMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
    .toEqual(['@1x', '@2x', '@3x'])
  await act(async () => { flattenMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="3"]')!.click() })
  expect(sketchLayerPreference.getSnapshot().flattenBitmapScale).toBe(3)
  expect(flattenTrigger.textContent).toContain('@3x')
})
