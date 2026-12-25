// @vitest-environment jsdom
// Issue #3030 (Linux Electron, Sketch layout, Help → Keyboard shortcuts →
// Edit and selection): the 4-glyph zh-CN Ungroup label wrapped 3+1, leaving one CJK
// character on its own line while Ctrl+Shift+G / Ctrl+Backspace / Ctrl+Delete
// stayed on the right. Issue #3260: the whole three-chord key group then
// wrapped under the label, so both must share one aligned row.
//
// Root cause reproduced from the production CSS and bindings: the desktop
// binding set gives `ungroup` three chords, and their key column is wider than
// the remaining space in a 339.5px list column. The label must stay whole and
// the shortcut column must fit beside it in that row; only a genuinely narrow
// row may wrap the keys inside their own column. The Linux platform string below
// only selects the Ctrl key labels, it is not a Linux pixel run.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VIEWPORT_WIDTH = 1440
// Classic Chromium scrollbar inside `.shortcut-reference-content` on Linux.
const SCROLLBAR_GUTTER = 15
const KBD_PADDING_X = 4
const KBD_GAP = 2
const ROW_GAP = 4
const KBD_FONT_SIZE = 11

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1 }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  closeShortcutReference(false)
  root = undefined
  host?.remove()
  host = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  Reflect.deleteProperty(navigator, 'platform')
  interfacePreference.reset()
})

async function open() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<ShortcutReference />) })
  await act(async () => { requestShortcutReference(document.body) })
  const panel = document.querySelector<HTMLElement>('.shortcut-reference')!
  expect(panel).toBeTruthy()
  const editTab = [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === '编辑与选区')!
  await act(async () => { editTab.click() })
  return panel
}

const sheet = postcss.parse(readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

/** Top-level rules only: media-query copies describe other viewports. */
function declarations(selector: string) {
  const found: Record<string, string>[] = []
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (normalize(rule.selector) !== selector) continue
    found.push(Object.fromEntries(rule.nodes
      .filter(item => item.type === 'decl')
      .map(item => [(item as postcss.Declaration).prop, (item as postcss.Declaration).value])))
  }
  expect(found, selector).not.toHaveLength(0)
  return found.at(-1)!
}

const pixels = (value: string | undefined) => {
  const match = /([\d.]+)px/.exec(value ?? '')
  if (!match) throw new Error(`not a pixel value: ${String(value)}`)
  return Number(match[1])
}

/** Same conservative per-glyph model as the #3029 contract. */
function textWidth(text: string, fontSize: number) {
  let width = 0
  for (const character of text) {
    if (/[\u2e80-\u9fff\uff00-\uffef]/u.test(character)) width += fontSize
    else if (character === ' ') width += fontSize * 0.32
    else if (character === '/') width += fontSize * 0.33
    else if (character === '…') width += fontSize
    else width += fontSize * 0.62
  }
  return width
}

test('#3030/#3260 the ungroup row keeps the CJK label and all three chords on one aligned row', async () => {
  const panel = await open()
  const row = panel.querySelector<HTMLElement>('[data-shortcut-command="ungroup"]')!
  expect(row).not.toBeNull()
  // Sketch now uses its localized Ungroup label in menus; the four-CJK-character
  // label and three-chord row contract below are unchanged (#5388).
  expect(row.querySelector('dt')!.textContent).toBe('取消编组')
  const keys = [...row.querySelectorAll('dd kbd')].map(kbd => kbd.textContent!)
  // Three desktop chords are what over-filled the row.
  expect(keys).toEqual(['Ctrl+Shift+G', 'Ctrl+Backspace', 'Ctrl+Delete'])

  // The row itself does not wrap. The label is not a shrink target, and a CJK
  // label may not break between characters. The key column can still wrap
  // inside its own box if a later panel width cannot fit every chord.
  expect(declarations('.shortcut-reference dl > div'))
    .toMatchObject({ display: 'flex', 'flex-wrap': 'nowrap', 'justify-content': 'space-between', gap: '6px 4px' })
  const label = declarations('.shortcut-reference dt')
  expect(label).toMatchObject({
    flex: '0 0 auto',
    'max-width': '100%',
    'word-break': 'keep-all',
    'overflow-wrap': 'anywhere',
  })
  expect(declarations('.shortcut-reference dd'))
    .toMatchObject({ 'flex-wrap': 'wrap', 'margin-inline-start': 'auto', 'min-width': '0', gap: '2px' })
  expect(declarations('.shortcut-reference kbd')).toMatchObject({ 'white-space': 'nowrap', 'font-size': '11px', padding: '2px 4px' })

  // No global break-all rule snuck into the panel; CJK stays word-broken.
  const panelRules: Record<string, string>[] = []
  sheet.walkRules(rule => {
    if (!/^\.shortcut-reference\b/.test(normalize(rule.selector))) return
    panelRules.push(Object.fromEntries(rule.nodes
      .filter(item => item.type === 'decl')
      .map(item => [(item as postcss.Declaration).prop, (item as postcss.Declaration).value])))
  })
  expect(panelRules.filter(rule => rule['word-break'] === 'break-all' || rule['word-break'] === 'break-word')).toEqual([])
})

test('#3260 at the reported panel width the label and three chords fit one row without shrinking the label', () => {
  const panel = declarations('.shortcut-reference')
  expect(panel.width).toBe('min(740px, calc(100vw - 28px))')
  expect(panel.border?.startsWith('1px')).toBe(true)
  const panelWidth = Math.min(pixels(panel.width), VIEWPORT_WIDTH - 28)
  const contentPaddingX = pixels(declarations('.shortcut-reference-content').padding!.split(' ')[1])
  const listWidth = panelWidth - 2 * 1 - 2 * contentPaddingX - SCROLLBAR_GUTTER

  const dl = declarations('.shortcut-reference dl')
  const gap = pixels(dl.gap!.split(' ')[1])
  const minColumn = Number(/minmax\(min\(100%, ([\d.]+)px\)/.exec(dl['grid-template-columns']!)![1])
  // Two 300px-minimum columns fit the 699px list; three do not.
  expect(minColumn * 2 + gap).toBeLessThanOrEqual(listWidth)
  expect(minColumn * 3 + gap * 2).toBeGreaterThan(listWidth)
  const columnWidth = (listWidth - gap) / 2
  expect(columnWidth).toBeCloseTo(339.5, 5)

  const labelWidth = textWidth('取消编组', 12)
  const keysWidth = ['Ctrl+Shift+G', 'Ctrl+Backspace', 'Ctrl+Delete']
    .reduce((sum, key) => sum + textWidth(key, KBD_FONT_SIZE) + 2 * KBD_PADDING_X, 0) + 2 * KBD_GAP
  // The conservative metrics now fit the label and all three chords on the
  // same 339.5px row; the earlier bug was 302px of 12px keycaps beside a 48px
  // label in a row with only 291.5px for both.
  expect(labelWidth + ROW_GAP + keysWidth, 'row budget').toBeLessThanOrEqual(columnWidth)
  // Invariant: the label is not a shrink target and stays on one line, while
  // the row itself cannot push the whole key group below it.
  expect(declarations('.shortcut-reference dt').flex).toBe('0 0 auto')
  expect(labelWidth).toBeLessThanOrEqual(columnWidth)
})
