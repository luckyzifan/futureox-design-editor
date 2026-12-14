// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import React, { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { fontStyleMenuPlacement, wholeRowMenuHeight } from './FontStyleMenu'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node } from './model'
import { TextStylePanel } from './TextStylePanel'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  return dom
})
bootstrap.window.close()

let dom: any
let root: Root
let mount: HTMLDivElement
let scrollIntoView: ReturnType<typeof vi.fn>
const editors: Editor[] = []

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'Node',
    'Event',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'CompositionEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.MouseEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const css = document.createElement('style')
  css.textContent =
    readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8') +
    '\n' +
    readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  document.head.append(css)

  // jsdom has no layout engine: give the style rows their real 30px height and
  // 1px pitch so the whole-row clamp can be exercised.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('role') === 'option' ? 30 : 0
    },
  })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.getAttribute('role') !== 'option' || !this.parentElement) return 0
      return 4 + [...this.parentElement.children].indexOf(this) * 31
    },
  })
  scrollIntoView = vi.fn()
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView,
  })

  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 320 })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('data-testid') === 'figma-font-style-select') {
      return {
        x: 1180, y: 260, left: 1180, top: 260, right: 1350, bottom: 288,
        width: 170, height: 28, toJSON() { return {} },
      }
    }
    return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { return {} } }
  })

  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach((editor) => editor.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function settle(check: () => boolean) {
  for (let i = 0; i < 80 && !check(); i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  }
  expect(check()).toBe(true)
}

test('style menu placement stays inside 1440x860 and opens above on a short window', () => {
  const tall = fontStyleMenuPlacement(
    { left: 1200, top: 200, right: 1350, bottom: 228, width: 150, height: 28 },
    9,
    { width: 1440, height: 860 },
  )
  expect(tall.top).toBe(232)
  expect(tall.top + tall.maxHeight).toBeLessThanOrEqual(852)
  expect(tall.left).toBeGreaterThanOrEqual(8)
  expect(tall.left + tall.width).toBeLessThanOrEqual(1432)

  const short = fontStyleMenuPlacement(
    { left: 1180, top: 260, right: 1350, bottom: 288, width: 170, height: 28 },
    9,
    { width: 1440, height: 320 },
  )
  expect(short.top).toBe(8)
  expect(short.top + short.maxHeight).toBeLessThanOrEqual(312)
})

test('whole-row style menu height ends on a row and never exceeds its room', () => {
  const rows = Array.from({ length: 9 }, (_, index) => ({ top: 4 + index * 31, height: 30 }))
  expect(wholeRowMenuHeight(rows, 300, 10)).toBe(292)
  expect(wholeRowMenuHeight(rows, 248, 10)).toBe(230)
  expect(wholeRowMenuHeight([], 248, 10)).toBe(248)
})

for (const layout of ['figma', 'sketch'] as const) {
  test(`#3027/#3028 ${layout}: style list stays inside a 1440x320 window, scrolls to Black and applies it`, async () => {
    interfacePreference.set({ uiMode: layout, locale: 'zh-CN' })
    const doc = blank(`Style menu ${layout}`)
    const t = node('text', 20, 20, 200, 40)
    t.text = 'Hello'
    t.fontSize = 40
    t.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
    doc.nodes[t.id] = t
    doc.pages[0].children = [t.id]
    const editor = new Editor(doc)
    editor.select([t.id])
    editors.push(editor)

    function Live() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return <TextStylePanel
        editor={editor}
        ids={[t.id]}
        node={snap.doc.nodes[t.id]}
        fontSizeField={<input aria-label="字号" defaultValue="40" />}
      />
    }

    await act(async () => root.render(<Live />))
    const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
    expect(trigger.textContent).toContain('Regular')

    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[data-testid="figma-font-style-menu"]')!
    expect(menu).not.toBeNull()
    expect(menu.getAttribute('role')).toBe('listbox')
    const rows = [...menu.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(rows.map((row) => row.querySelector('.figma-font-style-menu-label')?.textContent?.trim())).toEqual([
      'Thin', 'ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Black',
    ])

    // The menu is fixed in the 1440x320 window: it may not paint outside it.
    const left = Number.parseFloat(menu.style.left)
    const top = Number.parseFloat(menu.style.top)
    const width = Number.parseFloat(menu.style.width)
    const maxHeight = Number.parseFloat(menu.style.maxHeight)
    expect(menu.style.overflowY).toBe('auto')
    expect(left).toBeGreaterThanOrEqual(8)
    expect(left + width).toBeLessThanOrEqual(1432)
    expect(top).toBeGreaterThanOrEqual(8)
    expect(top + maxHeight).toBeLessThanOrEqual(312)

    // The bounded edge is a row's bottom edge, never a half-cut label.
    const computed = dom.window.getComputedStyle(menu)
    const frame = (Number.parseFloat(computed.paddingTop) || 0)
      + (Number.parseFloat(computed.paddingBottom) || 0)
      + (Number.parseFloat(computed.borderTopWidth) || 0)
      + (Number.parseFloat(computed.borderBottomWidth) || 0)
    const rowEnds = rows.map((row) => row.offsetTop + row.offsetHeight)
    expect(rowEnds).toContain(maxHeight - frame)

    // Keyboard reaches the last (off-screen) row and scrolls it into view.
    await act(async () => {
      menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(document.activeElement).toBe(rows[rows.length - 1])
    expect(scrollIntoView).toHaveBeenCalled()

    await act(async () => {
      rows[rows.length - 1].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await settle(() => editor.state.doc.nodes[t.id].textStyle?.weight === 900)

    expect(editor.state.doc.nodes[t.id].textStyle?.weight).toBe(900)
    expect(editor.state.doc.nodes[t.id].fontSize).toBe(40)
    expect(trigger.textContent).toContain('Black')
    expect(document.querySelector('[data-testid="figma-font-style-menu"]')).toBeNull()
  })
}
