import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { PrototypePlayer } from './PrototypePlayer'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: () => React.createElement('div', { 'data-testid': 'mock-transparent-overlay' }),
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
    const value = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, value)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  const host = dom.window.document.getElementById('root')!
  const root = createRoot(host)
  return { dom, host, root }
}

function prototypeDocument() {
  const doc = blank('Scale select')
  const frame = node('frame', 0, 0, 1920, 1080)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  return { doc, frame }
}

async function renderPlayer(root: Root, doc: DesignDocument, inline: boolean, onClose: () => void) {
  await act(async () => {
    root.render(<PrototypePlayer
      document={doc}
      inline={inline}
      pageId={doc.pages[0].id}
      startNode={doc.pages[0].children[0]}
      onClose={onClose}
    />)
  })
}

afterEach(() => {
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

test('#3594 scale uses an app listbox with all options and Escape preserves the current value', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { dom, host, root } = mountDom()
  const { doc } = prototypeDocument()
  let closed = 0
  try {
    await renderPlayer(root, doc, false, () => { closed += 1 })
    const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
    options.open = true
    const player = host.querySelector<HTMLElement>('.prototype-player')!
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-scale-select"]')!

    expect(host.querySelector('select[data-testid="prototype-scale-select"]')).toBeNull()
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-label')).toBe('缩放模式')
    expect(trigger.textContent).toContain('适应屏幕')

    await act(async () => { trigger.click() })
    const menu = document.querySelector<HTMLElement>('[data-testid="prototype-scale-select-menu"]')!
    expect(menu.getAttribute('role')).toBe('listbox')
    expect(menu.classList.contains('app-select-menu')).toBe(true)
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(items.map(item => [item.dataset.value, item.textContent])).toEqual([
      ['actual', '实际大小 (100%)'],
      ['fit', '适应屏幕'],
      ['width', '适应宽度'],
      ['fill', '填满屏幕'],
    ])
    expect(items.find(item => item.dataset.value === 'fit')?.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      trigger.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
      }))
    })
    expect(document.querySelector('[data-testid="prototype-scale-select-menu"]')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('适应屏幕')
    expect(player.dataset.scaleMode).toBe('fit')
    expect(options.open).toBe(true)
    expect(closed).toBe(0)
  } finally {
    await act(async () => root.unmount())
  }
})

test('#3594 choosing an English scale option updates the mode and disables Responsive', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const { host, root } = mountDom()
  const { doc } = prototypeDocument()
  try {
    await renderPlayer(root, doc, true, () => {})
    const player = host.querySelector<HTMLElement>('.prototype-player')!
    const responsive = host.querySelector<HTMLInputElement>('[data-testid="prototype-responsive-toggle"]')!
    await act(async () => { responsive.click() })
    expect(player.dataset.responsive).toBe('true')

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="prototype-scale-select"]')!
    expect(trigger.getAttribute('aria-label')).toBe('Scale mode')
    await act(async () => { trigger.click() })
    const menu = document.querySelector<HTMLElement>('[data-testid="prototype-scale-select-menu"]')!
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(items.map(item => [item.dataset.value, item.textContent])).toEqual([
      ['actual', 'Actual size (100%)'],
      ['fit', 'Fit to screen'],
      ['width', 'Fit width'],
      ['fill', 'Fill screen'],
    ])

    await act(async () => { items.find(item => item.dataset.value === 'width')!.click() })
    expect(document.querySelector('[data-testid="prototype-scale-select-menu"]')).toBeNull()
    expect(player.dataset.scaleMode).toBe('width')
    expect(player.dataset.responsive).toBeUndefined()
    expect(trigger.textContent).toContain('Fit width')
  } finally {
    await act(async () => root.unmount())
  }
})
