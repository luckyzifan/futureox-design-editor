import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { PrototypePlayer } from './PrototypePlayer'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

function mountDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1920 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 1200 })
  const globals = [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent',
    'localStorage', 'sessionStorage',
  ] as const
  for (const key of globals) {
    const value = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, value)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  const host = dom.window.document.getElementById('root')!
  const root = createRoot(host)
  return { dom, host, root }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test('Figma prototype device options use the in-app select and preserve Escape and selection behavior', async () => {
  const { dom, host, root } = mountDom()
  const doc = blank('Device select')
  const frame = node('frame', 0, 0, 1440, 900)
  frame.name = 'Add button'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  let closed = 0

  try {
    await act(async () => {
      root.render(<PrototypePlayer
        document={doc}
        pageId={doc.pages[0].id}
        startNode={frame.id}
        onClose={() => { closed += 1 }}
      />)
    })
    host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!.open = true

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-label')).toBe('设备外框')
    expect(trigger.textContent).toContain('无外框')
    expect(host.querySelector('select[data-testid="prototype-device-select"]')).toBeNull()
    expect(host.querySelector('[data-testid="prototype-device-shell"]')).toBeNull()

    await act(async () => { trigger.click() })
    const menu = () => host.querySelector<HTMLElement>('[data-testid="prototype-device-select-menu"]')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(menu()?.getAttribute('role')).toBe('listbox')
    const options = [...menu()!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual([
      'none', 'auto',
      'iphone-16', 'iphone-16-pro', 'iphone-16-pro-max',
      'iphone-17', 'iphone-17-air', 'iphone-17-pro', 'iphone-17-pro-max',
      'iphone-18-pro', 'iphone-18-pro-max', 'iphone-se',
      'pixel-9', 'galaxy-s25',
      'ipad-pro-11', 'ipad-pro-13',
      'apple-watch-38mm', 'apple-watch-40mm', 'apple-watch-41mm', 'apple-watch-42mm',
      'apple-watch-44mm', 'apple-watch-45mm', 'apple-watch-46mm', 'apple-watch-ultra',
      'macbook-pro-14', 'macbook-pro-16',
      'desktop-1440', 'desktop-1920',
    ])
    expect(options.map(option => option.textContent)).toEqual([
      '无外框', '自动外框',
      'iPhone 16', 'iPhone 16 Pro', 'iPhone 16 Pro Max',
      'iPhone 17', 'iPhone 17 Air', 'iPhone 17 Pro', 'iPhone 17 Pro Max',
      'iPhone 18 Pro', 'iPhone 18 Pro Max', 'iPhone SE',
      'Pixel 9', 'Galaxy S25',
      'iPad Pro 11"', 'iPad Pro 13"',
      'Apple Watch 38mm', 'Apple Watch 40mm', 'Apple Watch 41mm', 'Apple Watch 42mm',
      'Apple Watch 44mm', 'Apple Watch 45mm', 'Apple Watch 46mm', 'Apple Watch Ultra',
      'MacBook Pro 14"', 'MacBook Pro 16"',
      '桌面浏览器 1440', '桌面浏览器 1920',
    ])
    expect(options[0].getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      trigger.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
      }))
    })
    expect(menu()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('无外框')
    expect(host.querySelector('[data-testid="prototype-device-shell"]')).toBeNull()
    expect(closed).toBe(0)

    await act(async () => { trigger.click() })
    const iphone = menu()!.querySelector<HTMLButtonElement>('[data-value="iphone-16-pro"]')!
    await act(async () => { iphone.click() })
    expect(menu()).toBeNull()
    expect(trigger.textContent).toContain('iPhone 16 Pro')
    expect(host.querySelector('[data-testid="prototype-device-shell"]')?.getAttribute('data-device-frame')).toBe('iphone-16-pro')
    expect(closed).toBe(0)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
})
