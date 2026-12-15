// #3053: the Sketch-layout Canvas settings page exposes zoom, scroll and guide
// color preferences. jsdom + real Editor/WASM persistence contracts only.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { SettingsDialog } from './SettingsDialog'
import {
  DEFAULT_INTERFACE_PREFERENCES, INTERFACE_PREFERENCE_KEY, interfacePreference, interfaceText,
} from './interface-preference'

// React DOM inspects `document` once at module load to choose its text-input
// change strategy. Provide a temporary DOM before imports resolve, then close
// it so each test can install its own isolated window.
const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const d = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? d.window : d.window[key])
  return d
})
bootstrap.window.close()

let root: Root, mount: HTMLDivElement, dom: any, editor: Editor

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'StorageEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = {}
  vi.spyOn(console, 'log').mockImplementation(() => {})
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  document.body.append(canvas)
  editor = new Editor(blank('Settings 3053'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  dom.window.close()
  vi.unstubAllGlobals()
})

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const control = (testId: string) => dialog().querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!
const guideColor = (label: string) => dialog().querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
async function tab(label: string) {
  const button = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!
  await act(async () => button.click())
}
function Harness() {
  const [open, setOpen] = useState(true)
  return <><button onClick={() => setOpen(true)}>Reopen</button>
    {open && <SettingsDialog editor={editor} onClose={() => setOpen(false)} />}</>
}

const toggles = [
  ['sketch-animate-zoom', 'sketchAnimateZoom', 'sketchAnimateZoom'],
  ['sketch-zoom-selection', 'sketchZoomSelection', 'sketchZoomSelection'],
  ['sketch-zoom-back', 'sketchZoomBack', 'sketchZoomBack'],
  ['sketch-invert-scroll', 'sketchInvertScroll', 'sketchInvertScroll'],
] as const

test('#3053-1 Sketch Canvas page renders Animate Zoom, Zoom In On Selection, Zoom Back, Invert scroll direction and Guide colors', async () => {
  await act(async () => root.render(<Harness />))
  await tab('画布辅助')
  expect(dialog().textContent).toContain(interfaceText['zh-CN'].sketchZoomScrolling)
  for (const [testId, , label] of toggles) {
    const input = control(testId)
    expect(input.type).toBe('checkbox')
    expect(input.checked).toBe(false)
    expect(input.closest('label')?.textContent).toContain(interfaceText['zh-CN'][label])
  }
  expect(dialog().textContent).toContain(interfaceText['zh-CN'].sketchGuideColors)
  expect(dialog().querySelector('[data-testid="sketch-guide-color"]')).not.toBeNull()
  expect(guideColor('参考线颜色').value).toBe('#F24822')
  // Figma keeps its existing Canvas page and English text untouched.
  await act(async () => interfacePreference.set({ uiMode: 'figma' }))
  expect(dialog().querySelector('[data-testid="sketch-animate-zoom"]')).toBeNull()
  expect(dialog().querySelector('[data-testid="sketch-guide-color"]')).toBeNull()
})

test('#3053-2 every control persists to the interface preference and survives a remount', async () => {
  await act(async () => root.render(<Harness />))
  await tab('画布辅助')
  for (const [testId] of toggles) await act(async () => control(testId).click())
  for (const [, key] of toggles) expect(interfacePreference.getSnapshot()[key]).toBe(true)
  const color = guideColor('参考线颜色')
  await act(async () => color.focus())
  Object.getOwnPropertyDescriptor(htmlInput(), 'value')!.set!.call(color, '#3366cc')
  await act(async () => color.dispatchEvent(new Event('input', { bubbles: true })))
  await act(async () => color.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(interfacePreference.getSnapshot().sketchGuideColor).toBe('#3366cc')
  const saved = JSON.parse(localStorage.getItem(INTERFACE_PREFERENCE_KEY)!)
  expect(saved).toMatchObject({ sketchAnimateZoom: true, sketchZoomSelection: true, sketchZoomBack: true, sketchInvertScroll: true, sketchGuideColor: '#3366cc' })

  await act(async () => root.render(null))
  await act(async () => root.render(<Harness />))
  await tab('画布辅助')
  for (const [testId] of toggles) expect(control(testId).checked).toBe(true)
  expect(guideColor('参考线颜色').value.toUpperCase()).toBe('#3366CC')

  const reset = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === interfaceText['zh-CN'].restoreDefaults)!
  await act(async () => reset.click())
  expect(interfacePreference.getSnapshot()).toMatchObject({
    sketchAnimateZoom: DEFAULT_INTERFACE_PREFERENCES.sketchAnimateZoom,
    sketchZoomSelection: DEFAULT_INTERFACE_PREFERENCES.sketchZoomSelection,
    sketchZoomBack: DEFAULT_INTERFACE_PREFERENCES.sketchZoomBack,
    sketchInvertScroll: DEFAULT_INTERFACE_PREFERENCES.sketchInvertScroll,
    sketchGuideColor: DEFAULT_INTERFACE_PREFERENCES.sketchGuideColor,
  })
  // Restoring defaults also restores the Figma layout, so the Sketch-only card
  // leaves the page; reopen Sketch to see the default control states.
  expect(dialog().querySelector('[data-testid="sketch-animate-zoom"]')).toBeNull()
  await act(async () => interfacePreference.set({ uiMode: 'sketch' }))
  for (const [testId] of toggles) expect(control(testId).checked).toBe(false)
  expect(guideColor('参考线颜色').value.toUpperCase()).toBe(DEFAULT_INTERFACE_PREFERENCES.sketchGuideColor.toUpperCase())
})

test('#3053-3 English catalog keeps the native option names', async () => {
  await act(async () => interfacePreference.set({ locale: 'en' }))
  await act(async () => root.render(<Harness />))
  await tab('Canvas aids')
  expect(dialog().querySelector('[data-testid="sketch-animate-zoom"]')!.closest('label')!.textContent).toContain('Animate Zoom')
  expect(dialog().querySelector('[data-testid="sketch-zoom-selection"]')!.closest('label')!.textContent).toContain('Zoom In On Selection')
  expect(dialog().querySelector('[data-testid="sketch-zoom-back"]')!.closest('label')!.textContent).toContain('Zoom Back to Previous Canvas Position')
  expect(dialog().querySelector('[data-testid="sketch-invert-scroll"]')!.closest('label')!.textContent).toContain('Invert scroll direction')
  expect(dialog().textContent).toContain('Colors')
  expect(dialog().textContent).toContain('Guide color')
})

function htmlInput() {
  return dom.window.HTMLInputElement.prototype
}
