// Regression contract for #3599: the Sketch prototype preview's display-mode
// pickers (wide toolbar and narrow More menu) are in-app AppSelect listboxes,
// never native <select> popups that Linux Electron draws as OS lists. jsdom
// DOM contracts only: no real Linux Electron window or pixel/visual acceptance
// was run.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { PrototypePlayer } from './PrototypePlayer'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) => React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

function mountDom(width = 1440, height = 900) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
  const globals = [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent',
    'localStorage', 'sessionStorage',
  ] as const
  for (const key of globals) {
    const val = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, val)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  const host = dom.window.document.getElementById('root')!
  const root = createRoot(host)
  return { dom, host, root }
}

function sketchDocument() {
  const doc = blank('Display mode select')
  doc.schemaVersion = 39
  const frame = node('frame', 0, 0, 1440, 900)
  frame.name = 'Contact card'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.prototype = { flows: [{ id: 'flow-1', name: 'Main Flow', startNode: frame.id }], interactions: {} }
  return { doc, frame }
}

async function mountSketchPreview(locale: 'zh-CN' | 'en') {
  const mounted = mountDom()
  interfacePreference.set({ locale, uiMode: 'sketch' })
  const { doc, frame } = sketchDocument()
  let closed = 0
  await act(async () => {
    mounted.root.render(React.createElement(PrototypePlayer, {
      document: doc,
      sketch: true,
      pageId: doc.pages[0].id,
      startNode: frame.id,
      onClose: () => { closed += 1 },
    }))
  })
  return { ...mounted, closed: () => closed }
}

function options(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .map(option => [option.dataset.value, option.textContent, option.getAttribute('aria-selected')])
}

afterEach(() => {
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

describe('Sketch prototype preview display mode selects (#3599)', () => {
  test('uses an in-app listbox, preserves options, dismisses without value change, and updates the mode', async () => {
    const { dom, host, root, closed } = await mountSketchPreview('zh-CN')
    try {
      const player = host.querySelector<HTMLElement>('.prototype-player')!
      expect(player.dataset.sketchPreview).toBe('true')
      expect(host.querySelectorAll('select[aria-label="显示模式"]')).toHaveLength(0)

      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-display-select"]')!
      expect(trigger).not.toBeNull()
      expect(trigger.tagName).toBe('BUTTON')
      expect(trigger.getAttribute('role')).toBe('combobox')
      expect(trigger.getAttribute('aria-label')).toBe('显示模式')
      expect(trigger.closest('.prototype-display-select')?.classList.contains('prototype-narrow-toolbar')).toBe(true)
      expect(trigger.textContent).toContain('适应窗口')
      expect(player.dataset.scaleMode).toBe('fit')
      const menu = () => dom.window.document.querySelector<HTMLElement>('[data-testid="prototype-display-select-menu"]')

      await act(async () => trigger.click())
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(menu()?.getAttribute('role')).toBe('listbox')
      expect(menu()?.getAttribute('aria-label')).toBe('显示模式')
      expect(menu()?.classList.contains('app-select-menu')).toBe(true)
      const items = options(menu()!)
      expect(items.map(item => item[0])).toEqual(['fit', 'width', 'actual'])
      expect(items.map(item => item[1])).toEqual([
        expect.stringContaining('适应窗口'),
        expect.stringContaining('填满宽度'),
        expect.stringContaining('实际大小'),
      ])
      expect(items[0][2]).toBe('true')

      // Clicking the same trigger closes the list without changing the mode.
      await act(async () => trigger.click())
      expect(menu()).toBeNull()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(trigger.textContent).toContain('适应窗口')
      expect(player.dataset.scaleMode).toBe('fit')

      // Escape closes the list, keeps the mode, and does not close the preview.
      await act(async () => trigger.click())
      expect(menu()).not.toBeNull()
      await act(async () => {
        trigger.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
        }))
      })
      expect(menu()).toBeNull()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(trigger.textContent).toContain('适应窗口')
      expect(player.dataset.scaleMode).toBe('fit')
      expect(closed()).toBe(0)

      await act(async () => trigger.click())
      await act(async () => {
        menu()!.querySelector<HTMLButtonElement>('[data-value="width"]')!.click()
      })
      expect(menu()).toBeNull()
      expect(trigger.textContent).toContain('填满宽度')
      expect(player.dataset.scaleMode).toBe('width')
      expect(closed()).toBe(0)
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('More-menu display mode is also an in-app listbox that shares state and closes its disclosure', async () => {
    const { dom, host, root, closed } = await mountSketchPreview('zh-CN')
    try {
      const player = host.querySelector<HTMLElement>('.prototype-player')!
      const more = host.querySelector<HTMLDetailsElement>('.prototype-window-more')!
      more.open = true
      const moreTrigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-display-select-more"]')!
      expect(moreTrigger).not.toBeNull()
      expect(moreTrigger.getAttribute('role')).toBe('combobox')
      expect(moreTrigger.getAttribute('aria-label')).toBe('显示模式')
      expect(host.querySelector('select[aria-label="显示模式"]')).toBeNull()

      await act(async () => moreTrigger.click())
      const menu = dom.window.document.querySelector<HTMLElement>('[data-testid="prototype-display-select-more-menu"]')!
      expect(menu).not.toBeNull()
      expect(menu.getAttribute('role')).toBe('listbox')
      expect(options(menu).map(item => [item[0], item[1]])).toEqual([
        ['fit', '适应窗口'],
        ['width', '填满宽度'],
        ['actual', '实际大小'],
      ])

      await act(async () => {
        menu.querySelector<HTMLButtonElement>('[data-value="actual"]')!.click()
      })
      expect(dom.window.document.querySelector('[data-testid="prototype-display-select-more-menu"]')).toBeNull()
      expect(more.open).toBe(false)
      expect(player.dataset.scaleMode).toBe('actual')
      const mainTrigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-display-select"]')!
      expect(mainTrigger.textContent).toContain('实际大小')
      expect(closed()).toBe(0)
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('keeps English labels and option order in the Sketch preview toolbar', async () => {
    const { dom, host, root } = await mountSketchPreview('en')
    try {
      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-display-select"]')!
      expect(trigger.getAttribute('aria-label')).toBe('Display mode')
      expect(trigger.textContent).toContain('Fit')
      await act(async () => trigger.click())
      const menu = dom.window.document.querySelector<HTMLElement>('[data-testid="prototype-display-select-menu"]')!
      expect(options(menu).map(item => item[0])).toEqual(['fit', 'width', 'actual'])
      expect(options(menu).map(item => item[1])).toEqual([
        expect.stringContaining('Fit'),
        expect.stringContaining('Fill Width'),
        expect.stringContaining('Actual Size'),
      ])
      await act(async () => trigger.click())
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })
})
