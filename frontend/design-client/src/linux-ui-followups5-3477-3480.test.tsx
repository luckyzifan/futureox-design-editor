// @vitest-environment jsdom
// Regression coverage for Linux zh-CN follow-ups #3477-#3480 (Figma + Sketch):
// routing/privacy sensitive-type rows keep a readable label/example column and a
// content-sized action select, and AppSelect menus are never narrower than their
// trigger (long options wrap instead of clipping or scrolling horizontally).
//
// jsdom/DOM and CSS contracts only: no real Linux Electron window or pixel run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { AppSelect } from './AppSelect'
import { RoutingPrivacySection } from './design-ai/SettingsSections'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function render(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
  await flush()
}

function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return {} } } as DOMRect
}

const sheets = {
  select: postcss.parse(readFileSync(new FileURL('./app-select.css', import.meta.url), 'utf8')),
  agent: postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8')),
  dialog: postcss.parse(readFileSync(new FileURL('./settings-dialog.css', import.meta.url), 'utf8')),
}

function declarations(sheet: postcss.Root, selector: string): Record<string, string> {
  const found: Record<string, string> = {}
  const wanted = selector.replace(/\s+/g, ' ').trim()
  sheet.walkRules(rule => {
    if (!rule.selectors.some(item => item.replace(/\s+/g, ' ').trim() === wanted)) return
    rule.walkDecls(decl => { found[decl.prop] = decl.value })
  })
  return found
}

const classCount = (selector: string) => (selector.match(/\.[\w-]+/g) ?? []).length

function privacySection() {
  return (
    <div role="dialog" className="settings-dialog">
      <div className="settings-content" style={{ overflowY: 'auto' }}>
        <div className="agent-settings">
          <RoutingPrivacySection providers={[]} onNotify={() => {}} />
        </div>
      </div>
      <footer className="settings-footer"><button type="button">完成</button></footer>
    </div>
  )
}

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3477 #3479 ${uiMode} privacy rows keep a readable label column and content-sized action select`, async () => {
    await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode }) })
    await render(privacySection())
    expect(mount!.querySelectorAll('select')).toHaveLength(0)
    const rows = [...mount!.querySelectorAll<HTMLElement>('.nomi-privacy-row')]
    expect(rows).toHaveLength(6)
    expect(rows[0].querySelector('strong')!.textContent).toBe('API 密钥')
    expect(rows[1].querySelector('strong')!.textContent).toBe('PEM 私钥块')
    expect(rows[1].querySelector('.nomi-muted-small')!.textContent).toBe('-----BEGIN PRIVATE KEY-----')
    for (const row of rows) {
      expect(row.querySelector(':scope > .app-select [role="combobox"]')).toBeTruthy()
      expect(row.querySelector(':scope > div strong')).toBeTruthy()
    }

    // The privacy action select is content-sized with higher specificity than
    // `.agent-settings .app-select { width: 100% }` (which loads later), so it
    // cannot squeeze the label column to one character.
    expect(declarations(sheets.agent, '.agent-settings .app-select')).toMatchObject({ width: '100%' })
    const privacySelect = '.agent-settings .nomi-privacy-row > .app-select'
    const privacyTrigger = '.agent-settings .nomi-privacy-row > .app-select > .app-select-trigger'
    expect(declarations(sheets.select, privacySelect)).toMatchObject({ flex: 'none', width: 'auto' })
    expect(declarations(sheets.select, privacyTrigger)).toMatchObject({ width: 'auto' })
    expect(classCount(privacySelect)).toBeGreaterThan(classCount('.agent-settings .app-select'))
    expect(classCount(privacyTrigger)).toBeGreaterThan(classCount('.agent-settings .app-select > .app-select-trigger'))

    // Plain selector still sizes the select for standalone panels and rows wrap
    // instead of collapsing the label column.
    expect(declarations(sheets.select, '.nomi-privacy-row > .app-select')).toMatchObject({ flex: 'none', width: 'auto' })
    expect(declarations(sheets.agent, '.nomi-privacy-row')).toMatchObject({ 'flex-wrap': 'wrap' })
    expect(declarations(sheets.agent, '.nomi-privacy-row > div')).toMatchObject({
      flex: '1 1 auto',
      'min-width': '160px',
      'word-break': 'keep-all',
      'overflow-wrap': 'anywhere',
    })
  })
}

test('#3478 #3480 permission mode menu is at least as wide as its trigger and options wrap without horizontal scroll', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains('app-select-menu') ? 160 : 0 },
  })
  try {
    const original = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('settings-content')) return domRect(164, 100, 516, 440)
      if (this.tagName === 'BUTTON' && this.getAttribute('aria-label') === '默认写入权限模式') return domRect(200, 480, 463, 30)
      return original.call(this)
    })
    await render(privacySection())
    const trigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="默认写入权限模式"]')!
    await act(async () => { trigger.click() })
    const menu = mount!.querySelector<HTMLElement>('[role="listbox"][aria-label="默认写入权限模式"]')!
    expect(menu).toBeTruthy()
    expect(Number.parseFloat(menu.style.width)).toBe(463)
    // Wrapped content height (160 + 2 border) raises the cap above the one-line
    // estimate while staying inside the settings-content bounds (100..540).
    expect(menu.style.maxHeight).toBe('162px')
    const top = Number.parseFloat(menu.style.top)
    expect(top).toBe(314)
    expect(top + Number.parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(540)
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.textContent?.trim())).toEqual([
      '自动执行 — 自动读写画布，保留单步撤销',
      '写入前确认 — 读取自动执行，画布修改前弹窗确认',
      '只读规划 — 仅分析与审计，拦截一切画布写入',
    ])
  } finally {
    delete (HTMLElement.prototype as unknown as { scrollHeight?: unknown }).scrollHeight
    if (descriptor) Object.defineProperty(Element.prototype, 'scrollHeight', descriptor)
  }

  // No horizontal scrollbar: the menu clips overflow-x and options wrap at the
  // menu width in both the shared sheet and the settings-dialog override.
  expect(declarations(sheets.select, '.app-select-menu')).toMatchObject({ 'overflow-x': 'hidden' })
  expect(declarations(sheets.select, '.app-select-menu > button.app-select-option')).toMatchObject({
    'white-space': 'normal',
    'overflow-wrap': 'anywhere',
  })
  expect(declarations(sheets.dialog, '.settings-dialog .app-select-menu > button.app-select-option')).toMatchObject({
    'white-space': 'normal',
    'overflow-wrap': 'anywhere',
  })
})

test('#4490 body-portaled AppSelect accounts for interface scale when fitting the viewport', async () => {
  const original = HTMLElement.prototype.getBoundingClientRect
  const widthDescriptor = Object.getOwnPropertyDescriptor(window, 'innerWidth')
  const heightDescriptor = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  const scrollDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')
  document.documentElement.setAttribute('data-interface-scale', '1.5')
  document.documentElement.style.setProperty('--workspace-ui-scale', '1.5')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains('app-select-menu') ? 560 : 0 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('role') === 'combobox' && this.getAttribute('aria-label') === '混合模式') return domRect(1256, 120, 148, 30)
    return original.call(this)
  })
  try {
    await render(<AppSelect ariaLabel="混合模式" value="v0" onChange={() => {}}
      options={Array.from({ length: 20 }, (_, index) => ({ value: `v${index}`, label: `Option ${index}` }))} />)
    const trigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="混合模式"]')!
    expect(menu.parentElement).toBe(document.body)
    const left = Number.parseFloat(menu.style.left), top = Number.parseFloat(menu.style.top)
    const width = Number.parseFloat(menu.style.width), maxHeight = Number.parseFloat(menu.style.maxHeight)
    expect(width * 1.5).toBeGreaterThanOrEqual(240)
    expect(left + width * 1.5).toBeLessThanOrEqual(1440 - 8)
    expect(top + maxHeight * 1.5).toBeLessThanOrEqual(900 - 8)
    expect(left).toBeGreaterThanOrEqual(8)
    expect(top).toBeGreaterThanOrEqual(8)
  } finally {
    document.documentElement.removeAttribute('data-interface-scale')
    document.documentElement.style.removeProperty('--workspace-ui-scale')
    if (widthDescriptor) Object.defineProperty(window, 'innerWidth', widthDescriptor)
    if (heightDescriptor) Object.defineProperty(window, 'innerHeight', heightDescriptor)
    if (scrollDescriptor) Object.defineProperty(Element.prototype, 'scrollHeight', scrollDescriptor)
    else delete (HTMLElement.prototype as unknown as { scrollHeight?: unknown }).scrollHeight
  }
})

test('#3478 #3480 menu width still follows a narrow trigger instead of defaulting to 160px', async () => {
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.tagName === 'BUTTON' && this.getAttribute('aria-label') === '默认写入权限模式') return domRect(200, 200, 220, 30)
    return original.call(this)
  })
  await render(privacySection())
  const trigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="默认写入权限模式"]')!
  await act(async () => { trigger.click() })
  const menu = mount!.querySelector<HTMLElement>('[role="listbox"][aria-label="默认写入权限模式"]')!
  expect(Number.parseFloat(menu.style.width)).toBe(220)
  expect(Number.parseFloat(menu.style.top)).toBe(234)
})
