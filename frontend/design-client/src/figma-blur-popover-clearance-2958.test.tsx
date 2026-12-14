// @vitest-environment jsdom
// Issue #2958: the Figma layer blur popover only clamped against the window,
// so at the bottom of the inspector it covered the floating tool pill and the
// zoom capsule above it. Placement now stops above the rendered bottom chrome.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BlurEffectPanel } from './BlurEffectPanel'
import { floatingChromeTop, placeInspectorPopover } from './figma-toolbar-layout'
import { interfacePreference } from './interface-preference'
import { effect } from './model'

let root: Root | undefined
let host: HTMLDivElement | undefined
let chromeHost: HTMLDivElement | undefined
let rectSpy: ReturnType<typeof vi.spyOn> | undefined
const elementDescriptors: [string, PropertyDescriptor | undefined][] = []
const windowDescriptors: [string, PropertyDescriptor | undefined][] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  chromeHost = document.createElement('div')
  chromeHost.innerHTML = '<div class="canvas-workspace"><div class="figma-workspace-tools floating-toolbar">' +
    '<div class="figma-view-tools"></div></div></div>'
  document.body.append(chromeHost)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  chromeHost?.remove()
  chromeHost = undefined
  rectSpy?.mockRestore()
  restore(HTMLElement.prototype, elementDescriptors)
  restore(window, windowDescriptors)
  interfacePreference.reset()
})

function restore(target: object, descriptors: [string, PropertyDescriptor | undefined][]) {
  for (const [name, descriptor] of descriptors.splice(0)) {
    if (descriptor) Object.defineProperty(target, name, descriptor)
    else delete (target as Record<string, unknown>)[name]
  }
}

function layout(name: string, descriptor: PropertyDescriptor) {
  elementDescriptors.push([name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)])
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor })
}

function box(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON() {} }
}

test('#2958 popover placement clamps above the rendered toolbar and zoom capsule', () => {
  const toolbar = box(600, 860, 400, 40)
  const zoom = box(900, 810, 100, 40)
  expect(floatingChromeTop(940, [toolbar, zoom])).toBe(810)
  expect(floatingChromeTop(940, [])).toBe(940)
  expect(floatingChromeTop(940, [toolbar, box(Number.NaN, 0, 10, 10), box(0, 0, 0, 0)])).toBe(860)
  const placed = placeInspectorPopover({
    trigger: { left: 1300, top: 700 },
    panel: { width: 254, height: 420 },
    viewport: { width: 1440, height: 940 },
    chromeTop: floatingChromeTop(940, [toolbar, zoom]),
  })
  expect(placed).toEqual({ left: 1038, top: 382, maxHeight: 794 })
  expect(placed.top + 420).toBe(802)
  // The reserved 8px gap, then the zoom capsule's top edge at 810.
  expect(placed.top + 420).toBeLessThanOrEqual(zoom.top - 8)
  // Without floating chrome the viewport clamp is unchanged.
  expect(placeInspectorPopover({
    trigger: { left: 1300, top: 700 }, panel: { width: 254, height: 420 },
    viewport: { width: 1440, height: 940 }, chromeTop: 940,
  })).toEqual({ left: 1038, top: 512, maxHeight: 924 })
  expect(placeInspectorPopover({
    trigger: { left: 1300, top: 700 }, panel: { width: 254, height: 420 },
    viewport: { width: 1440, height: 940 }, chromeTop: Number.NaN,
  })).toEqual({ left: 1038, top: 512, maxHeight: 924 })
})

test('#2958 layer blur panel sits above the Figma toolbar and zoom controls', async () => {
  layout('offsetWidth', { get() { return (this as HTMLElement).classList.contains('blur-settings-popover') ? 254 : 0 } })
  layout('offsetHeight', { get() { return (this as HTMLElement).classList.contains('blur-settings-popover') ? 420 : 0 } })
  rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('blur-settings-trigger')) return box(1300, 700, 120, 30)
    if (this.classList.contains('figma-workspace-tools')) return box(600, 860, 400, 40)
    if (this.classList.contains('figma-view-tools')) return box(900, 810, 100, 40)
    return box(0, 0, 0, 0)
  })
  const state = { width: 1440, height: 940 }
  for (const name of ['innerWidth', 'innerHeight'] as const) {
    windowDescriptors.push([name, Object.getOwnPropertyDescriptor(window, name)])
    Object.defineProperty(window, name, { configurable: true, get: () => state[name === 'innerWidth' ? 'width' : 'height'] })
  }
  const fx = effect('blur')
  fx.radius = 8
  await act(async () => {
    root!.render(<BlurEffectPanel effect={fx} layer={{ width: 228, height: 201 }} label="图层模糊"
      styleScale={1} coordinateScale={[1, 1]} openOnCreate onOpened={() => {}} onChange={() => {}} actions={null} />)
  })
  const panel = document.querySelector<HTMLElement>('.blur-settings-popover')!
  expect(panel).toBeTruthy()
  expect(panel.style.maxHeight).toBe('794px')
  expect(panel.style.top).toBe('382px')
  expect(panel.style.left).toBe('1038px')
  expect(Number.parseFloat(panel.style.top) + 420).toBe(802)
})
