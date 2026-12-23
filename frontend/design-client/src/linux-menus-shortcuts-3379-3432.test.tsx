// @vitest-environment jsdom
// Issues #3383, #3384, #3386 and #3432 (Linux Electron zh-CN).
// These are jsdom DOM and CSS-contract checks; they are not a Linux Electron
// GUI pixel acceptance test.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'
import { interfacePreference } from './interface-preference'
import { interfaceText, platformModifierText } from './interface-messages'
import { shortcutPlatform } from './shortcut-profiles'
import { shortcutPreference } from './shortcut-preference'
import { ViewControls } from './ViewControls'
import { LayoutPanel } from './LayoutPanel'
import { Editor } from './engine'
import { blank, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sheet = postcss.parse(readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

function declarations(selector: string) {
  const found: Record<string, string>[] = []
  sheet.walkRules(rule => {
    if (normalize(rule.selector) !== selector) return
    found.push(Object.fromEntries([...rule.nodes]
      .filter(node => node.type === 'decl')
      .map(node => [(node as postcss.Declaration).prop, (node as postcss.Declaration).value])))
  })
  expect(found, selector).not.toHaveLength(0)
  return found.at(-1)!
}

let root: Root | undefined
let host: HTMLDivElement | undefined

async function unmount() {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  closeShortcutReference(false)
}

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  shortcutPreference.reset()
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1 }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
})

afterEach(async () => {
  await unmount()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  Reflect.deleteProperty(navigator, 'platform')
  interfacePreference.reset()
  shortcutPreference.reset()
})

async function openPanel(uiMode: 'figma' | 'sketch', locale: 'zh-CN' | 'en' = 'zh-CN') {
  interfacePreference.set({ locale, uiMode })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<ShortcutReference />) })
  await act(async () => { requestShortcutReference(document.body) })
  const panel = document.querySelector<HTMLElement>('.shortcut-reference')!
  expect(panel).toBeTruthy()
  return panel
}

function editTab(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === '编辑与选区')!
}

test('#3383 shortcut keycaps inherit the UI font so multi-chord rows stay right-aligned with separation', async () => {
  // The UA <kbd> monospace fallback made Ctrl+Shift+G / Ctrl+Backspace /
  // Ctrl+Delete fill the 339.5px row and sit against 解除编组. Inheriting the UI
  // font like every other shortcut list shrinks the key group while the row
  // keeps its right-aligned, no-wrap contract (#3260).
  expect(declarations('.shortcut-reference kbd')).toMatchObject({
    'font-family': 'inherit',
    'white-space': 'nowrap',
    'font-size': '11px',
    padding: '2px 4px',
  })
  expect(declarations('.shortcut-reference dl > div')).toMatchObject({
    display: 'flex', 'flex-wrap': 'nowrap', 'justify-content': 'space-between',
  })
  expect(declarations('.shortcut-reference dd')).toMatchObject({
    display: 'flex', 'flex-wrap': 'wrap', 'justify-content': 'end', 'margin-inline-start': 'auto', 'min-width': '0',
  })
  // Each layout keeps its own menu term: the Figma canvas menu says 解除编组,
  // Sketch and its menus say 取消编组 (#5388). The keycap contract is unchanged.
  const ungroupTitle = { figma: '解除编组', sketch: '取消编组' } as const
  for (const uiMode of ['figma', 'sketch'] as const) {
    const panel = await openPanel(uiMode)
    await act(async () => { editTab(panel).click() })
    const row = panel.querySelector<HTMLElement>('[data-shortcut-command="ungroup"]')!
    expect(row).not.toBeNull()
    expect(row.querySelector('dt')!.textContent).toBe(ungroupTitle[uiMode])
    expect([...row.querySelectorAll('dd kbd')].map(kbd => kbd.textContent))
      .toEqual(['Ctrl+Shift+G', 'Ctrl+Backspace', 'Ctrl+Delete'])
    await unmount()
  }
})

test('#3384 shortcut reference scheme options are localized in zh-CN and keep English names in en', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    const panel = await openPanel(uiMode, 'zh-CN')
    expect(panel.querySelector('select')).toBeNull()
    const trigger = panel.querySelector<HTMLButtonElement>('.shortcut-reference-profile button[role="combobox"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.querySelector('.app-select-label')!.textContent).toBe(`跟随布局 (${uiMode === 'sketch' ? 'Sketch' : 'Figma'})`)
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="快捷键方案"]')!
    expect(menu).not.toBeNull()
    expect([...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [option.dataset.value, option.textContent])).toEqual([
      ['follow-layout', `跟随布局 (${uiMode === 'sketch' ? 'Sketch' : 'Figma'})`],
      ['figma-like', 'Figma 风格'],
      ['sketch-like', 'Sketch 风格'],
    ])
    await unmount()
  }
  const panel = await openPanel('sketch', 'en')
  const trigger = panel.querySelector<HTMLButtonElement>('.shortcut-reference-profile button[role="combobox"]')!
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('Follow Layout (Sketch)')
  await act(async () => { trigger.click() })
  const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Shortcut profile"]')!
  expect(menu).not.toBeNull()
  expect([...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [option.dataset.value, option.textContent])).toEqual([
    ['follow-layout', 'Follow Layout (Sketch)'],
    ['figma-like', 'Figma-like'],
    ['sketch-like', 'Sketch-like'],
  ])
})

test('#3386 layout suggestion explanations wrap at word boundaries in the narrow inspector', async () => {
  expect(declarations('.layout-suggestions :is(p, strong)')).toMatchObject({
    'word-break': 'keep-all', 'overflow-wrap': 'anywhere',
  })
  const doc = blank('建议层叠')
  const frame = node('frame', 0, 0, 300, 100)
  frame.name = 'Header'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  // Overlapping children produce the ambiguous-geometry warning shown in the
  // issue (间距不规则、重叠或几何关系不明确).
  for (const x of [10, 20]) {
    const child = node('rectangle', x, 10, 40, 30)
    doc.nodes[child.id] = child
    frame.children.push(child.id)
  }
  const editor = new Editor(doc)
  editor.select([frame.id])
  try {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<LayoutPanel editor={editor} node={editor.state.doc.nodes[frame.id]} ids={[frame.id]} uiMode="sketch" embedded />)
    })
    const trigger = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '建议层叠…')!
    expect(trigger).toBeTruthy()
    await act(async () => { trigger.click() })
    const paragraphs = [...host.querySelectorAll<HTMLParagraphElement>('.layout-suggestions p')]
    expect(paragraphs.some(paragraph => paragraph.textContent?.includes('几何关系不明确'))).toBe(true)
  } finally {
    await unmount()
    editor.dispose()
  }
})

test('#3432 the zoom menu help note targets whole CJK words in both layouts', async () => {
  expect(declarations('.view-menu-body > small')).toMatchObject({
    'word-break': 'keep-all', 'overflow-wrap': 'anywhere',
  })
  const expected = platformModifierText(interfaceText['zh-CN'].viewNavigationHelp, shortcutPlatform())
  for (const uiMode of ['figma', 'sketch'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const editor = new Editor(blank('缩放菜单'))
    try {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<ViewControls editor={editor} size={{ width: 1200, height: 800 }} fit={() => {}} />)
      })
      const note = host.querySelector<HTMLElement>('.view-menu-body > small')!
      expect(note).not.toBeNull()
      expect(note.textContent).toBe(expected)
      expect(note.textContent).toContain('缩放')
    } finally {
      await unmount()
      editor.dispose()
    }
  }
})
