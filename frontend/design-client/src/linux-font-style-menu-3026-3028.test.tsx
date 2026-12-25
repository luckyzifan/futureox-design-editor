// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FigmaFontStyleSelect, LinuxFontStyleMenu } from './FigmaFontPicker'
import { Editor } from './engine'
import { blank } from './model'

const styles = ['Thin', 'ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Black']
  .map(label => ({ key: label.toLowerCase(), label }))
let dom: any
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 800 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 300 })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 600, right: 720, top: 200, bottom: 240, width: 120, height: 40, x: 600, y: 200, toJSON() {},
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function render(onChoose = vi.fn()) {
  act(() => root.render(<LinuxFontStyleMenu label="字体样式" styles={styles} selectedKey="regular" onChoose={onChoose} />))
  return onChoose
}

test('Linux font styles stay inside the viewport and scroll (#3027, #3028)', async () => {
  const onChoose = render()
  const trigger = document.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
  await act(async () => trigger.click())
  const menu = document.querySelector<HTMLElement>('.figma-font-style-menu[role="listbox"]')!
  expect(menu).toBeTruthy()
  expect(Number.parseInt(menu.style.top)).toBeGreaterThanOrEqual(8)
  expect(Number.parseInt(menu.style.top) + Number.parseInt(menu.style.maxHeight)).toBeLessThanOrEqual(300 - 4)
  expect(Number.parseInt(menu.style.maxHeight)).toBeLessThan(styles.length * 25)
  expect(Number.parseInt(menu.style.width)).toBeGreaterThanOrEqual(208)
  const labels = [...menu.querySelectorAll('[role="option"]')].map(item => item.textContent)
  expect(labels).toEqual(styles.map(style => style.label))
  const css = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.figma-font-style-menu \{[^}]*overflow-y: auto/)
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-style-key="black"]')!.click())
  expect(onChoose).toHaveBeenCalledWith('black')
  expect(document.querySelector('.figma-font-style-menu')).toBeNull()
})

test('the font-style select routes Linux to the in-app listbox', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  const editor = new Editor(blank('Linux font style route'))
  try {
    await act(async () => root.render(<FigmaFontStyleSelect editor={editor} activeFontId="default"
      activeWeight={400} onSelectResolved={vi.fn()} />))
    const trigger = host.querySelector<HTMLButtonElement>('button[data-testid="figma-font-style-select"]')
    expect(trigger).toBeTruthy()
    expect(host.querySelector('select')).toBeNull()
    expect(trigger?.disabled).toBe(false)
    await act(async () => trigger!.click())
    const menu = document.querySelector('.figma-font-style-menu[role="listbox"]')
    expect(menu).toBeTruthy()
    expect(menu?.querySelector('[role="option"]')).toBeTruthy()
    await act(async () => root.render(<div />))
  } finally { editor.dispose() }
})

test('arrow keys only move the highlight, so abandoning the list commits nothing (#3026)', async () => {
  const onChoose = render()
  const trigger = document.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
  await act(async () => trigger.click())
  const menu = document.querySelector<HTMLElement>('.figma-font-style-menu')!
  const active = () => menu.querySelector<HTMLButtonElement>('[data-style-index][tabindex="0"]')!
  expect(active().textContent).toBe('Regular')
  await act(async () => { active().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  expect(active().textContent).toBe('Medium')
  expect(onChoose).not.toHaveBeenCalled()
  await act(async () => { active().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.figma-font-style-menu')).toBeNull()
  expect(onChoose).not.toHaveBeenCalled()

  await act(async () => trigger.click())
  const reopened = document.querySelector<HTMLElement>('.figma-font-style-menu')!
  const current = () => reopened.querySelector<HTMLButtonElement>('[data-style-index][tabindex="0"]')!
  await act(async () => { current().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await act(async () => { current().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('medium')
})
