// @vitest-environment jsdom
// Issue #3030 (Linux Electron, Sketch layout, Help → Keyboard shortcuts →
// Edit and selection): `解除编组` wrapped as `解除编` / `组`, leaving one CJK
// character on its own line while Ctrl+Shift+G / Ctrl+Backspace / Ctrl+Delete
// stayed on the right.
//
// Root cause reproduced from the production CSS and bindings: the desktop
// binding set gives `ungroup` three chords, and their key column is wider than
// the remaining space in a 339px list column. The label was a shrinkable flex
// item with no keep-all rule, so flexbox squeezed it below four glyphs and CJK
// broke anywhere. The label must never shrink below its text; the key column
// is what wraps. The Linux platform string below only selects the Ctrl key
// labels, it is not a Linux pixel run.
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
const KBD_PADDING_X = 5
const KBD_GAP = 3
const ROW_GAP = 8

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

test('#3030 the ungroup row keeps the CJK label whole and gives the keys the shortage', async () => {
  const panel = await open()
  const row = panel.querySelector<HTMLElement>('[data-shortcut-command="ungroup"]')!
  expect(row).not.toBeNull()
  expect(row.querySelector('dt')!.textContent).toBe('解除编组')
  const keys = [...row.querySelectorAll('dd kbd')].map(kbd => kbd.textContent!)
  // Three desktop chords are what over-filled the row.
  expect(keys).toEqual(['Ctrl+Shift+G', 'Ctrl+Backspace', 'Ctrl+Delete'])

  // The key column is allowed to wrap inside its own box; the label is not a
  // shrink target, and a CJK label may not break between characters.
  expect(declarations('.shortcut-reference dl > div'))
    .toMatchObject({ display: 'flex', 'flex-wrap': 'wrap', 'justify-content': 'space-between' })
  const label = declarations('.shortcut-reference dt')
  expect(label).toMatchObject({
    flex: '0 0 auto',
    'max-width': '100%',
    'word-break': 'keep-all',
    'overflow-wrap': 'anywhere',
  })
  expect(declarations('.shortcut-reference dd'))
    .toMatchObject({ 'flex-wrap': 'wrap', 'margin-inline-start': 'auto' })
  expect(declarations('.shortcut-reference kbd')).toMatchObject({ 'white-space': 'nowrap' })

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

test('#3030 at the reported panel width the label fits a whole line at 12px', () => {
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

  const labelWidth = textWidth('解除编组', 12)
  const keysWidth = ['Ctrl+Shift+G', 'Ctrl+Backspace', 'Ctrl+Delete']
    .reduce((sum, key) => sum + textWidth(key, 12) + 2 * KBD_PADDING_X, 0) + 2 * KBD_GAP
  // Premise: the row cannot hold four label glyphs plus all three chords on
  // one line. That is the over-full row that used to shrink the label.
  expect(labelWidth + ROW_GAP + keysWidth, 'row budget').toBeGreaterThan(columnWidth)
  // Invariant: the label is not a shrink target, and the whole label still
  // fits a single line of the column, so the wrap happens in the key column
  // and no trailing CJK glyph is orphaned.
  expect(declarations('.shortcut-reference dt').flex).toBe('0 0 auto')
  expect(labelWidth).toBeLessThanOrEqual(columnWidth)
})
