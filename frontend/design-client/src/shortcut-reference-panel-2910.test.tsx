// @vitest-environment jsdom
// Issue #2910: the keyboard shortcut panel was reported on Linux with its first
// row cut in half and its last row under the floating toolbar. The list is one
// scroll container for every tab, so a tab opened after scrolling another tab
// starts half a row down; and the panel sat only 8px above a tall toolbar.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { installTestGlobals } from './test-dom'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' }) })
afterEach(() => {
  act(() => root?.unmount())
  closeShortcutReference(false)
  root = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function open() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<ShortcutReference />) })
  expect(document.querySelector('.shortcut-reference')).toBeNull()
  await act(async () => { requestShortcutReference(document.body) })
  const panel = document.querySelector<HTMLElement>('.shortcut-reference')!
  expect(panel).toBeTruthy()
  return panel
}

const content = () => document.querySelector<HTMLElement>('.shortcut-reference-content')!
const tab = (title: string) => [...document.querySelectorAll<HTMLButtonElement>('.shortcut-reference [role="tab"]')].find(button => button.textContent === title)!

test('Windows Design groups commands, supports keyboard navigation and keeps search across categories', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  installTestGlobals({ coreDesktop: { version: 1, platform: 'win32' } })
  interfacePreference.set({ locale: 'en' })
  const panel = await open()
  expect(panel.querySelectorAll('[role="tab"]')).toHaveLength(14)
  expect(tab('Essential').getAttribute('aria-selected')).toBe('true')
  expect(content().querySelector('[data-shortcut-command="open-command-search"]')).toBeTruthy()
  for (const name of ['Tools', 'View', 'Zoom', 'Text', 'Shape', 'Selection', 'Cursor', 'Edit', 'Transform', 'Arrange', 'Components', 'File']) {
    await act(async () => tab(name).click())
    expect(content().querySelectorAll('[data-shortcut-command]').length, name).toBeGreaterThan(0)
  }
  await act(async () => { tab('File').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(document.activeElement).toBe(tab('Layout'))
  await act(async () => tab('Text').click())
  const center = content().querySelector('[data-shortcut-command="text-align-center"] kbd')
  expect(center?.textContent).toBe('Ctrl+Alt+T')
  const input = panel.querySelector<HTMLInputElement>('input[type="search"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Ctrl+Shift+O')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(content().querySelector('[data-shortcut-command="toggle-outlines"]')).toBeTruthy()
})

test('#2910 the panel opens with its first row at the top of the list', async () => {
  await open()
  const list = content()
  expect(list.scrollTop).toBe(0)
  // The title and tab rows precede the list; nothing sits above the title.
  const panel = document.querySelector('.shortcut-reference')!
  expect(panel.firstElementChild!.tagName).toBe('HEADER')
  expect(panel.children[1].getAttribute('role')).toBe('tablist')
  expect(list.querySelector('[data-shortcut-command]')).not.toBeNull()
})

test('#4860 shortcut reference is a dialog with search, file/window, nudge and collapse shortcuts', async () => {
  const panel = await open()
  expect(panel.getAttribute('role')).toBe('dialog')
  const search = panel.querySelector<HTMLInputElement>('.shortcut-reference-search')!
  expect(search.getAttribute('aria-label')).toBe('搜索快捷键')
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await type('保存')
  const saveRow = panel.querySelector<HTMLElement>('[data-shortcut-command="save"]')
  expect(saveRow?.textContent).toContain('保存')
  expect(saveRow?.querySelector('kbd')?.textContent).toMatch(/[⌘⇧]?.*S$/)
  await type('微调')
  expect(panel.querySelector('[data-shortcut-command="nudge-small"]')?.textContent).toContain('微调')
  expect(panel.querySelector('[data-shortcut-command="nudge-large"]')?.textContent).toContain('微调')
  await type('折叠')
  expect(panel.querySelector('[data-shortcut-command="collapse-layers"]')?.textContent).toContain('折叠')
  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(search.value).toBe('')
  expect(document.querySelector('.shortcut-reference')).not.toBeNull()
})

test('#2910 switching tabs starts the new list at the top instead of half a row down', async () => {
  await open()
  const before = content()
  expect(tab('编辑与选区').getAttribute('aria-selected')).toBe('false')
  before.scrollTop = 120
  expect(before.scrollTop).toBe(120)
  await act(async () => { tab('编辑与选区').click() })
  const after = content()
  expect(after).not.toBe(before)
  expect(after.scrollTop).toBe(0)
  expect(tab('编辑与选区').getAttribute('aria-selected')).toBe('true')
  // The new tab's own content is showing.
  expect(after.querySelector('[data-shortcut-command="remove-fill"]')).not.toBeNull()
  expect(after.id).toBe(before.id)
  expect(after.getAttribute('role')).toBe('tabpanel')
})

test('#2910 keyboard tab navigation also resets the list scroll', async () => {
  await open()
  content().scrollTop = 60
  const tabs = document.querySelector<HTMLElement>('.shortcut-reference [role="tablist"]')!
  await act(async () => { tabs.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  expect(content().scrollTop).toBe(0)
  expect(tab('编辑与选区').getAttribute('aria-selected')).toBe('true')
})

test('#3253 the Figma panel uses the rendered toolbar top and follows viewport layout', async () => {
  const shell = document.createElement('div')
  shell.className = 'editor-shell'
  shell.dataset.uiMode = 'figma'
  const toolbar = document.createElement('div')
  toolbar.className = 'figma-workspace-tools'
  shell.append(toolbar)
  document.body.append(shell)
  const originalHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')!
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 940 })
  const rect = (top: number) => ({ x: 0, y: top, top, left: 0, right: 100, bottom: top + 40, width: 100, height: 40, toJSON: () => ({}) }) as DOMRect
  try {
    toolbar.getBoundingClientRect = () => rect(850)
    const panel = await open()
    expect(panel.style.bottom).toBe('102px')
    toolbar.getBoundingClientRect = () => rect(800)
    window.dispatchEvent(new Event('resize'))
    expect(panel.style.bottom).toBe('152px')
  } finally {
    Object.defineProperty(window, 'innerHeight', originalHeight)
    shell.remove()
  }
})

test('#2910 the panel clears the toolbar and only its list scrolls', () => {
  const parse = (file: string) => postcss.parse(readFileSync(new FileURL(file, import.meta.url), 'utf8'))
  const shared = parse('./styles.css'), modal = parse('./modal-system.css'), figma = parse('./figma-editor-workspace.css')
  const declarations = (sheet: postcss.Root, pattern: RegExp) => {
    const found: Record<string, string>[] = []
    sheet.walkRules(rule => {
      if (!pattern.test(rule.selector.replace(/\s+/g, ' '))) return
      found.push(Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(decl => [decl.prop, decl.value])))
    })
    return found
  }
  const panel = declarations(shared, /^\.shortcut-reference$/)
  expect(panel).toHaveLength(1)
  // Fixed to the viewport bottom with a bounded height, so the list scrolls
  // inside the canvas area instead of the panel growing past it.
  expect(panel[0]).toMatchObject({ position: 'fixed', overflow: 'hidden', 'max-height': 'min(52vh, 340px)' })
  expect(panel[0].display).toBe('flex')
  expect(panel[0]['flex-direction']).toBe('column')
  // The list is the only scrolling part and may shrink to fit.
  expect(declarations(shared, /^\.shortcut-reference-content$/)[0]).toMatchObject({ 'min-height': '0', 'overflow-y': 'auto', 'overflow-anchor': 'none' })
  // The keyed list also opts out of Chromium scroll anchoring and pins its
  // scroll position after each tab switch (#3221).
  const reference = readFileSync(new FileURL('./ShortcutReference.tsx', import.meta.url), 'utf8')
  expect(reference).toMatch(/useLayoutEffect\(\(\) => \{[\s\S]*contentRef\.current\.scrollTop = 0[\s\S]*\}, \[activeTab\]\)/)
  expect(reference).toContain('ref={contentRef} key={activeTab} className="shortcut-reference-content"')
  // Title and tab rows never shrink, so the first row is never clipped by them.
  const headerRule = modal.nodes.find(node => node.type === 'rule' && /\.shortcut-reference > header/.test((node as postcss.Rule).selector)) as postcss.Rule
  expect(headerRule.selector.replace(/\s+/g, ' ')).toBe('.shortcut-reference > header, .shortcut-reference > [role="tablist"]')
  expect(headerRule.nodes.filter(node => node.type === 'decl').map(decl => `${(decl as postcss.Declaration).prop}: ${(decl as postcss.Declaration).value}`)).toEqual(['flex: none'])
  // Above the toolbar: a taller stacking order and a 12px margin on top of the
  // JS toolbar clearance, with a fallback reserve for the standard toolbar.
  const layered = declarations(modal, /^\.shortcut-reference$/)
  expect(layered).toHaveLength(1)
  expect(layered[0]['z-index']).toBe('70')
  expect(layered[0].bottom).toBe('calc(max(96px, var(--floating-toolbar-status-clearance, 82px) + 12px) + var(--editor-bottom-chrome, 0px))')
  const toolbarZ = Math.max(...declarations(figma, /floating-toolbar\.figma-workspace-tools$/).map(rule => Number(rule['z-index'])).filter(Number.isFinite))
  expect(toolbarZ).toBeLessThan(70)
  // The toolbar clearance is the toolbar's top edge plus 8px, measured by the host.
  const layout = readFileSync(new FileURL('./figma-toolbar-layout.ts', import.meta.url), 'utf8')
  expect(layout).toMatch(/export function figmaStatusClearance\(bottomPx: number, heightPx: number, gap = 8\)/)
})
