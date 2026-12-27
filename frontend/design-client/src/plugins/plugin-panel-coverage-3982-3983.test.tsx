// @vitest-environment jsdom
// Regression coverage for #3982 (localized plugin API coverage notes) and
// #3983 (coverage table status nowrap / wrapped notes / no horizontal scroll).
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { PluginPanel } from './PluginPanel'
import { PLUGIN_API_COVERAGE, pluginApiNotes } from './rich-host/coverage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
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
  document.body.replaceChildren()
})

async function renderPanel(locale: 'zh-CN' | 'en') {
  await act(async () => { interfacePreference.set({ locale }) })
  await act(async () => { root!.render(<PluginPanel editor={{} as Editor} onClose={() => {}} />) })
  // #8172: internal API coverage matrix is hidden from the default user view until Development is opened.
  expect(mount!.querySelector('.plugin-coverage-table')).toBeNull()
  const devToggle = mount!.querySelector<HTMLButtonElement>('[data-testid="plugin-dev-tools-toggle"]')
  expect(devToggle).toBeTruthy()
  await act(async () => { devToggle!.click() })
}

const css = postcss.parse(readFileSync(new FileURL('./plugin-panel.css', import.meta.url), 'utf8'))

function declarations(selector: string): Record<string, string> {
  const found: Record<string, string> = {}
  const wanted = selector.replace(/\s+/g, ' ').trim()
  css.walkRules(rule => {
    if (!rule.selectors.some(item => item.replace(/\s+/g, ' ').trim() === wanted)) return
    rule.walkDecls(decl => { found[decl.prop] = decl.value })
  })
  return found
}

test('#3982 every coverage entry has a Chinese note and English notes stay exactly unchanged', () => {
  expect(PLUGIN_API_COVERAGE.length).toBeGreaterThan(150)
  for (const entry of PLUGIN_API_COVERAGE) {
    expect(entry.notesZh, `${entry.api} missing zh-CN note`).toBeTruthy()
    expect(/[\u4e00-\u9fff]/.test(entry.notesZh), `${entry.api} zh-CN note must contain Chinese`).toBe(true)
    expect(pluginApiNotes(entry, 'zh-CN')).toBe(entry.notesZh)
    expect(pluginApiNotes(entry, 'en')).toBe(entry.notes)
  }
  const first = PLUGIN_API_COVERAGE.find(entry => entry.api === 'figma.createRectangle')!
  expect(first.notes).toBe('Appended to the current page. Default size is 100×100.')
  expect(first.notesZh).toBe('将图形追加到当前页面。默认尺寸为 100×100。')
  expect(first.notesZh).not.toContain('Appended to the current page')
})

test('#3982 PluginPanel renders zh-CN coverage notes while keeping API identifiers English', async () => {
  await renderPanel('zh-CN')
  const rows = [...mount!.querySelectorAll<HTMLTableRowElement>('.plugin-coverage-table tbody tr')]
  expect(rows.length).toBe(PLUGIN_API_COVERAGE.length)
  expect(rows[0].querySelector('td:nth-child(1)')!.textContent).toBe('figma.createRectangle')
  expect(rows[0].querySelector('td:nth-child(2)')!.textContent).toBe('已支持')
  expect(rows[0].querySelector('td:nth-child(3)')!.textContent).toBe('将图形追加到当前页面。默认尺寸为 100×100。')
  expect(rows[0].querySelector('td:nth-child(3)')!.textContent).not.toContain('Appended to the current page')
  const fontRow = rows.find(row => row.querySelector('code')!.textContent === 'figma.loadFontAsync')!
  expect(fontRow.querySelector('td:nth-child(2)')!.textContent).toBe('部分支持')
  expect(fontRow.querySelector('td:nth-child(3)')!.textContent).toContain('文档字体族')
  expect(fontRow.querySelector('td:nth-child(3)')!.textContent).not.toContain('Document families')
})

test('#3982 PluginPanel keeps the original English coverage notes in en', async () => {
  await renderPanel('en')
  const rows = [...mount!.querySelectorAll<HTMLTableRowElement>('.plugin-coverage-table tbody tr')]
  expect(rows[0].querySelector('td:nth-child(2)')!.textContent).toBe('supported')
  expect(rows[0].querySelector('td:nth-child(3)')!.textContent).toBe('Appended to the current page. Default size is 100×100.')
  const fontRow = rows.find(row => row.querySelector('code')!.textContent === 'figma.loadFontAsync')!
  expect(fontRow.querySelector('td:nth-child(2)')!.textContent).toBe('partial')
  expect(fontRow.querySelector('td:nth-child(3)')!.textContent).toContain('Document families and Noto Sans SC weights')
})

test('#3983 coverage table keeps status nowrap, wraps complete notes, and preserves vertical scrolling without horizontal overflow', async () => {
  await renderPanel('zh-CN')
  const scroll = mount!.querySelector<HTMLElement>('.plugin-coverage-scroll')!
  const table = scroll.querySelector<HTMLTableElement>('.plugin-coverage-table')!
  expect(scroll).toBeTruthy()
  expect(table).toBeTruthy()
  // Inline overflow:auto is replaced by the vertical-only scroll class.
  expect(scroll.style.overflow).toBe('')
  expect(declarations('.plugin-panel .plugin-coverage-scroll')).toMatchObject({
    'max-height': '180px',
    'overflow-y': 'auto',
    'overflow-x': 'hidden',
  })
  expect(declarations('.plugin-panel .plugin-coverage-table')).toMatchObject({
    width: '100%',
    'table-layout': 'fixed',
  })
  expect(declarations('.plugin-panel .plugin-coverage-table td')).toMatchObject({
    'box-sizing': 'border-box',
    'min-width': '0',
    'white-space': 'normal',
    'overflow-wrap': 'anywhere',
    'word-break': 'break-word',
  })
  expect(declarations('.plugin-panel .plugin-coverage-table .plugin-coverage-status')).toMatchObject({
    'white-space': 'nowrap',
    'overflow-wrap': 'normal',
    'word-break': 'normal',
  })
  expect(declarations('.plugin-panel .plugin-coverage-table .plugin-coverage-notes')).toMatchObject({
    'white-space': 'normal',
    'overflow-wrap': 'anywhere',
    'word-break': 'break-word',
  })
  expect(declarations('.plugin-panel .plugin-coverage-table .plugin-coverage-api')).toMatchObject({ width: '34%' })
  expect(declarations('.plugin-panel .plugin-coverage-table .plugin-coverage-api code')).toMatchObject({
    'overflow-wrap': 'anywhere',
    'word-break': 'break-word',
  })
  // Every rendered row carries the three explicit column roles.
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')]
  for (const row of rows.slice(0, 5)) {
    expect(row.querySelector('.plugin-coverage-api code')).toBeTruthy()
    expect(row.querySelector('.plugin-coverage-status')!.textContent).toMatch(/^(已支持|部分支持|未支持)$/)
    expect(row.querySelector('.plugin-coverage-notes')!.textContent!.length).toBeGreaterThan(0)
  }
})
