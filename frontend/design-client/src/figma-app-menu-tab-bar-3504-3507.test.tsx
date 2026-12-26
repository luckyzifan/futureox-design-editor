// @vitest-environment jsdom
// #3504–3507: dropdowns must stay above inline tabs in the shared title row.
// jsdom covers DOM anchors and keyboard routing. Desktop acceptance measures pixels.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { AppMenuBar } from './AppMenuBar'
import type { AppMenuLocale } from './app-menu-bar'
import type { UiMode } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Same order as main.tsx so later stylesheets override earlier ones.
const SHEETS = ['styles.css', 'chrome-polish.css', 'figma-editor-workspace.css', 'sketch-workspace.css', 'modal-system.css', 'windows-chrome.css', 'desktop-titlebar.css']
const sheets = SHEETS.map(file => postcss.parse(readFileSync(new FileURL(`./${file}`, import.meta.url), 'utf8')))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

function declarations(selector: string) {
  const found: Record<string, string> = {}
  for (const sheet of sheets) {
    sheet.walkRules(rule => {
      if (!rule.selectors.some(candidate => normalize(candidate) === selector)) return
      for (const node of rule.nodes) {
        if (node.type !== 'decl') continue
        const declaration = node as postcss.Declaration
        found[declaration.prop] = declaration.value
      }
    })
  }
  return found
}

test('#3504-#3507 app menu bar stacking context outranks the header/tab bar but stays below modals', () => {
  const menuBar = declarations('.desktop-titlebar')
  expect(menuBar).toMatchObject({ position: 'relative' })
  const menuZ = Number(menuBar['z-index'])
  expect(Number.isInteger(menuZ)).toBe(true)

  // modal-system.css sets `.editor-shell > .editor-header { z-index: 90 }`
  // so header-owned menus clear the floating AI dock; the app menu bar's
  // dropdown (z-index 900) is trapped inside this bar's stacking context.
  const header = declarations('.editor-shell > .editor-header')
  const headerZ = Number(header['z-index'])
  expect(headerZ).toBe(90)
  expect(menuZ).toBeGreaterThan(headerZ)
  // Feature backdrops start at 100 and dialogs at 1200: open app menus must
  // never paint over modal overlays.
  expect(menuZ).toBeLessThan(100)

  expect(declarations('.app-menu-item')).toMatchObject({ position: 'relative' })
  expect(declarations('.app-menu-dropdown')).toMatchObject({ position: 'absolute', top: '100%' })
  expect(Number(declarations('.app-menu-dropdown')['z-index'])).toBe(900)
})

test('#3504-#3507 Figma inline tabs share the caption row and keep the narrow dropdown bounds', () => {
  expect(declarations('.editor-shell.app-shell[data-app-menu][data-ui-mode="figma"] > .editor-header[data-inline-tabs]'))
    .toMatchObject({ 'grid-row': '1' })
  expect(declarations('.editor-shell.app-shell[data-app-menu][data-ui-mode="figma"]:has(> .editor-header[data-inline-tabs])'))
    .toMatchObject({ 'grid-template-rows': 'var(--editor-app-menu-row) 0 0 minmax(0, 1fr) auto' })
  expect(declarations('.app-menu-dropdown')).toMatchObject({
    'min-width': '232px',
    'max-width': 'min(480px, calc(100vw - 16px))',
    'max-height': 'calc(100dvh - 64px)',
  })
  expect(declarations('.app-menu-dropdown--end')).toMatchObject({ left: 'auto', right: '0' })
})

// All ten Figma top-level menus, grouped by the four reported issues:
// #3504 file/view, #3505 edit/object/text/arrange/vector/automation,
// #3506 plugins, #3507 help.
const FIGMA_MENUS = [
  ['file', '文件', ['新建', '重命名', '新建页面']],
  ['edit', '编辑', ['设置…', '撤销']],
  ['view', '视图', ['像素网格', '布局网格']],
  ['object', '对象', ['编组为画框', '编组']],
  ['text', '文本', ['加粗', '斜体']],
  ['arrange', '排列', ['移到最前面', '前置一层']],
  ['vector', '矢量', ['合并', '连接所选路径']],
  ['plugins', '插件', ['打开插件宿主…']],
  ['automation', '自动化', ['MCP 连接与权限…']],
  ['help', '帮助', ['键盘快捷键', '运行命令…']],
] as const

let root: Root | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.replaceChildren()
})

async function renderBar(uiMode: UiMode, locale: AppMenuLocale = 'zh-CN') {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<AppMenuBar uiMode={uiMode} locale={locale} onCommand={() => {}} />)
  })
  return host
}

for (const [id, label, firstItems] of FIGMA_MENUS) {
  test(`#3504-#3507 Figma ${id} menu opens inside the app menu bar with its first items`, async () => {
    await renderBar('figma')
    const bar = document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
    const trigger = [...bar.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')]
      .find(button => button.textContent === label)!
    expect(trigger).toBeTruthy()
    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
    expect(dropdown).not.toBeNull()
    expect(dropdown.getAttribute('role')).toBe('menu')
    expect(dropdown.id).toBe(trigger.getAttribute('aria-controls'))
    // Anchored in the menu bar, never inside the header/tab bar stacking
    // context that used to paint over the top rows.
    expect(dropdown.closest('.app-menu-bar')).toBe(bar)
    expect(dropdown.closest('.app-menu-item')?.querySelector(':scope > .app-menu-trigger')).toBe(trigger)
    const buttons = [...dropdown.querySelectorAll<HTMLButtonElement>('button')].map(button => button.textContent)
    expect(buttons.slice(0, firstItems.length)).toEqual([...firstItems])

    const index = FIGMA_MENUS.findIndex(menu => menu[0] === id)
    expect(index).toBeGreaterThanOrEqual(0)
    // #3636: no dropdown is statically right-aligned any more. AppMenuBar only
    // adds `app-menu-dropdown--end` after measuring a left-aligned dropdown that
    // would overflow the viewport; jsdom has no layout, so the class stays off
    // for every menu here, including the last two.
    expect(dropdown.classList.contains('app-menu-dropdown--end')).toBe(false)
  })
}

test('#3504-#3507 keyboard navigation still switches anchors and Escape closes the menu', async () => {
  await renderBar('figma')
  const trigger = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')]
    .find(button => button.textContent === label)!
  await act(async () => {
    trigger('文件').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  let dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown.closest('.app-menu-item')?.querySelector('.app-menu-trigger')?.textContent).toBe('文件')
  expect(document.activeElement?.textContent).toBe('新建')

  await act(async () => {
    dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown.closest('.app-menu-item')?.querySelector('.app-menu-trigger')?.textContent).toBe('编辑')
  expect(dropdown.querySelector('button')?.textContent).toBe('设置…')

  await act(async () => {
    dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  expect(document.activeElement).toBe(trigger('编辑'))
})

test('#3504-#3507 English Figma menu anchors keep their localized first items', async () => {
  await renderBar('figma', 'en')
  const trigger = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')]
    .find(button => button.textContent === label)!
  for (const [label, firstItem] of [['File', 'New'], ['View', 'Pixel Grid'], ['Plugins', 'Open plugin host…'], ['Help', 'Keyboard Shortcuts']] as const) {
    await act(async () => trigger(label).click())
    const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
    expect(dropdown.querySelector('button')?.textContent).toBe(firstItem)
    await act(async () => trigger(label).click())
    expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  }
})

for (const mode of ['figma', 'sketch'] as const) {
  test(`desktop ${mode} menu supports nested Escape, arrow keys, command focus and dismissal`, async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const actions: string[] = []
    await act(async () => root?.render(<AppMenuBar compact uiMode={mode} locale="en"
      onCommand={id => { actions.push(id); expect(document.activeElement).toBe(toggle) }} />))
    const toggle = host.querySelector<HTMLButtonElement>('.desktop-menu-launcher')!
    const groups = host.querySelector<HTMLElement>('.desktop-menu-groups')!
    const triggers = host.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')
    const key = async (target: Element, key: string) => {
      await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
    }
    expect(groups.hidden).toBe(true)
    await key(toggle, 'ArrowDown')
    expect(groups.hidden).toBe(false)
    expect(document.activeElement).toBe(triggers[0])
    await key(triggers[0], 'ArrowUp')
    expect(document.activeElement).toBe(triggers[triggers.length - 1])
    await key(document.activeElement!, 'Home')
    await key(triggers[0], 'ArrowLeft')
    const item = () => host.querySelector<HTMLButtonElement>('.app-menu-dropdown button:not(:disabled)')!
    expect(document.activeElement).toBe(item())
    await key(item(), 'Escape')
    expect(document.activeElement).toBe(triggers[0])
    expect(groups.hidden).toBe(false)
    await key(triggers[0], 'Escape')
    expect(groups.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
    await act(async () => toggle.click())
    await act(async () => triggers[0].click())
    await act(async () => { item().focus(); item().click() })
    expect(actions).toHaveLength(1)
    expect(groups.hidden).toBe(true)
    await act(async () => toggle.click())
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(groups.hidden).toBe(true)
  })
}
