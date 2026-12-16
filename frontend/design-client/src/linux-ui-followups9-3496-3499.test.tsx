// @vitest-environment jsdom
// Focused regression contracts for Linux in-app listbox follow-ups:
// #3496/#3498 top-bar locale switch (Sketch + Figma layouts) and #3499
// Figma prototype overflow/device-frame selects. jsdom DOM contracts only;
// no Linux Electron window was run.
// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { applyInterfaceLayout } from './interface-layout'
import { blank, node } from './model'
import { DEVICE_FRAME_PRESETS, readPrototypeDevicePreset } from './prototype-presentation'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import type { DesktopBridge } from './desktop'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: JSDOM, root: Root, editor: Editor | undefined

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return set.call(this, patch)
  })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  shortcutPreference.set('figma-like')
  const mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function host(extra: Partial<DesktopBridge> = {}): DesktopBridge {
  return {
    version: 1, renderPolicy: { cpuOnly: true },
    onCommand: () => () => {}, onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    ...extra,
  } as DesktopBridge
}

async function renderApp() {
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host() })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes('继续编辑'))!
  expect(resume).toBeTruthy()
  await act(async () => resume.click())
}

test('#3496/#3498 the top-bar language switch is an app listbox in both layouts, never a native select', async () => {
  await renderApp()
  for (const layout of ['figma', 'sketch'] as const) {
    await act(async () => { applyInterfaceLayout(layout) })
    const wrapper = document.querySelector<HTMLElement>('[data-locale-switch]')!
    expect(wrapper).not.toBeNull()
    expect(wrapper.querySelector('select')).toBeNull()
    const trigger = wrapper.querySelector<HTMLButtonElement>('.menu-select-trigger')!
    expect(trigger).not.toBeNull()
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-label')).toBe('界面语言')
    expect(trigger.textContent).toContain('中文')
    await act(async () => { trigger.click() })
    const menu = wrapper.querySelector<HTMLElement>('.menu-select-menu')!
    expect(menu).not.toBeNull()
    expect(menu.getAttribute('role')).toBe('listbox')
    expect([...menu.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual(['中文', 'English'])
    expect(menu.querySelector('[data-value="zh-CN"]')?.getAttribute('aria-selected')).toBe('true')
    await act(async () => { menu.querySelector<HTMLButtonElement>('[data-value="en"]')!.click() })
    expect(interfacePreference.getSnapshot().locale).toBe('en')
    expect(interfacePreference.getSnapshot().uiMode).toBe(layout)
    expect(trigger.textContent).toContain('English')
    // Switch back to Chinese for the next layout pass.
    await act(async () => { trigger.click() })
    const reopened = wrapper.querySelector<HTMLElement>('.menu-select-menu')!
    await act(async () => { reopened.querySelector<HTMLButtonElement>('[data-value="zh-CN"]')!.click() })
    expect(interfacePreference.getSnapshot().locale).toBe('zh-CN')
  }
})

test('#3499 Figma prototype overflow and device-frame selects use app listboxes inside DesignTools', async () => {
  editor?.dispose()
  editor = new Editor(blank('Prototype selects'))
  const frame = node('frame', 0, 0, 390, 844)
  frame.name = 'Phone frame'
  editor.state.doc.nodes[frame.id] = frame
  editor.state.doc.pages[0].children = [frame.id]
  editor.select([frame.id])
  await act(async () => {
    root.render(<DesignTools editor={editor!} onClose={() => {}} initialTab="prototype" />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  const overflowTrigger = document.querySelector<HTMLButtonElement>('[data-testid="prototype-overflow-scroll"]')!
  const deviceTrigger = document.querySelector<HTMLButtonElement>('[data-testid="prototype-device-frame"]')!
  expect(overflowTrigger).not.toBeNull()
  expect(deviceTrigger).not.toBeNull()
  expect(overflowTrigger.tagName).toBe('BUTTON')
  expect(deviceTrigger.tagName).toBe('BUTTON')
  expect(overflowTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(deviceTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(overflowTrigger.getAttribute('aria-label')).toBe('溢出滚动')
  expect(deviceTrigger.getAttribute('aria-label')).toBe('演示设备外框')
  expect(overflowTrigger.closest('.labeled-select')?.querySelector('select')).toBeNull()
  expect(deviceTrigger.closest('.labeled-select')?.querySelector('select')).toBeNull()
  expect(document.body.querySelectorAll('select')).toHaveLength(0)

  await act(async () => { overflowTrigger.click() })
  const overflowMenu = document.querySelector<HTMLElement>('.menu-select-menu')!
  expect(overflowMenu).not.toBeNull()
  expect(overflowMenu.getAttribute('role')).toBe('listbox')
  expect([...overflowMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
    .toEqual(['不滚动', '水平滚动', '垂直滚动', '双向滚动'])
  await act(async () => { overflowMenu.querySelector<HTMLButtonElement>('[data-value="both"]')!.click() })
  expect(editor.state.doc.nodes[frame.id].prototypeOverflow).toBe('both')
  expect(overflowTrigger.textContent).toContain('双向滚动')

  await act(async () => { deviceTrigger.click() })
  const deviceMenu = document.querySelector<HTMLElement>('.menu-select-menu')!
  expect(deviceMenu).not.toBeNull()
  const labels = [...deviceMenu.querySelectorAll('[role="option"]')].map(option => option.textContent)
  expect(labels[0]).toBe('无设备外框')
  expect(labels[1]).toBe('自动匹配画板尺寸')
  expect(labels.length).toBe(2 + DEVICE_FRAME_PRESETS.filter(preset => preset.id !== 'none').length)
  const chosen = DEVICE_FRAME_PRESETS.find(preset => preset.id !== 'none')!
  await act(async () => { deviceMenu.querySelector<HTMLButtonElement>(`[data-value="${chosen.id}"]`)!.click() })
  expect(readPrototypeDevicePreset(editor.state.doc, editor.state.doc.nodes[frame.id])).toBe(chosen.id)
})
