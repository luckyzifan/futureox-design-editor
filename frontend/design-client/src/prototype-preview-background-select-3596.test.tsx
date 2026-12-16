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
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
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

async function mountPresentPlayer(locale: 'zh-CN' | 'en') {
  const mounted = mountDom()
  interfacePreference.set({ locale, uiMode: 'figma' })
  const doc = blank('Background select')
  doc.schemaVersion = 39
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = 'Start'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.prototype = { flows: [{ id: 'flow-1', name: 'Main Flow', startNode: frame.id }], interactions: {} }
  let closed = 0
  await act(async () => {
    mounted.root.render(React.createElement(PrototypePlayer, {
      document: doc,
      pageId: doc.pages[0].id,
      startNode: frame.id,
      onClose: () => { closed++ },
    }))
  })
  return { ...mounted, closed: () => closed }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('prototype presentation background select (#3596)', () => {
  test('uses an in-app listbox, closes without changing the value, and applies a new backdrop', async () => {
    const { dom, host, root, closed } = await mountPresentPlayer('zh-CN')
    try {
      const player = host.querySelector<HTMLElement>('.prototype-player')!
      expect(player.dataset.presentMode).toBe('true')
      const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
      options.open = true
      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-stage-background"]')!
      expect(trigger.tagName).toBe('BUTTON')
      expect(trigger.getAttribute('role')).toBe('combobox')
      expect(trigger.getAttribute('aria-label')).toBe('演示背景')
      expect(trigger.textContent).toContain('默认背景')
      expect(host.querySelector('select[data-testid="prototype-stage-background"]')).toBeNull()
      const menu = () => dom.window.document.querySelector<HTMLElement>('[data-testid="prototype-stage-background-menu"]')

      await act(async () => trigger.click())
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(menu()?.getAttribute('role')).toBe('listbox')
      const items = [...menu()!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      expect(items.map(item => item.textContent)).toEqual(['默认背景', '深色', '石墨灰', '浅灰', '白色'])
      expect(items.map(item => item.dataset.value)).toEqual(['default', 'dark', 'slate', 'light', 'white'])
      expect(items[0].getAttribute('aria-selected')).toBe('true')

      await act(async () => trigger.click())
      expect(menu()).toBeNull()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(trigger.textContent).toContain('默认背景')

      await act(async () => trigger.click())
      expect(menu()).not.toBeNull()
      await act(async () => {
        trigger.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
        }))
      })
      expect(menu()).toBeNull()
      expect(trigger.textContent).toContain('默认背景')
      expect(closed()).toBe(0)

      await act(async () => trigger.click())
      await act(async () => {
        menu()!.querySelector<HTMLButtonElement>('[data-value="white"]')!.click()
      })
      expect(menu()).toBeNull()
      expect(trigger.textContent).toContain('白色')
      expect(player.dataset.stageTone).toBe('light')
      expect(host.querySelector<HTMLElement>('.prototype-present-stage')!.style.background).toBe('rgb(255, 255, 255)')
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('preserves the English trigger label and all five options in their original order', async () => {
    const { dom, host, root } = await mountPresentPlayer('en')
    try {
      host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!.open = true
      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-stage-background"]')!
      expect(trigger.getAttribute('aria-label')).toBe('Stage background')
      expect(trigger.textContent).toContain('Default background')
      await act(async () => trigger.click())
      const menu = dom.window.document.querySelector<HTMLElement>('[data-testid="prototype-stage-background-menu"]')!
      expect([...menu.querySelectorAll('[role="option"]')].map(item => item.textContent)).toEqual([
        'Default background', 'Dark', 'Slate', 'Light', 'White',
      ])
    } finally {
      await act(async () => root.unmount())
    }
  })
})
