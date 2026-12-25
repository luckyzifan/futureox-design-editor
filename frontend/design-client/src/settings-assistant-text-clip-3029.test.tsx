// @vitest-environment jsdom
// Issue #3029 (Linux Electron 1440x860, Settings → Design assistant → Models &
// plans): the preset search placeholder stopped at `Ollam`, the upstream
// protocol select showed `OpenAI Chat C` and the model placeholder showed
// `glm-5.3 / deeps` (localized prefix). Scrolling did not change them.
//
// Root cause reproduced from the production CSS: SettingsDialog is
// min(680px, 100%) wide and owns a 164px category rail, 20px content padding
// and a stable scrollbar gutter, so the assistant tab gets ~459px. The
// assistant panel nested its own 168px section rail, the card chrome removed
// 26px more, and the two-column form track was therefore ~120px while the
// three strings need 280-350px.
//
// These are DOM/CSS contracts at the reported window width. Text widths use a
// deliberately wide per-glyph model, not browser font metrics, and no pixels
// are rendered: this is not a Linux Electron visual run.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { AgentSettings } from './design-ai/AgentSettings'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Reported window and the documented chrome constants of the settings surface.
const VIEWPORT_WIDTH = 1440
const BACKDROP_PADDING = 24
// Classic Chromium scrollbar reserved by `.settings-content { scrollbar-gutter:
// stable }` on Linux. jsdom has no layout and cannot measure it.
const SCROLLBAR_GUTTER = 15

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    designAgent: { status: async () => ({ status: 'ok' as const, providers: [] }) },
  }
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
})

/** Mount the assistant exactly where SettingsDialog renders it. */
async function mountSettingsAssistant() {
  host = document.createElement('div')
  host.className = 'settings-backdrop'
  host.innerHTML = '<section class="settings-dialog"><div class="settings-layout">' +
    '<div class="settings-tabs" role="tablist"></div>' +
    '<div class="settings-content" role="tabpanel"></div></div></section>'
  document.body.append(host)
  const content = host.querySelector<HTMLElement>('.settings-content')!
  root = createRoot(content)
  await act(async () => { root!.render(<AgentSettings initialSection="models" />) })
  await act(async () => { await Promise.resolve() })
  return content
}

const sheets = {
  agent: postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8')),
  dialog: postcss.parse(readFileSync(new FileURL('./settings-dialog.css', import.meta.url), 'utf8')),
}

const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

/** Top-level rules only: media-query copies describe other viewports. */
function declarations(sheet: postcss.Root, selector: string) {
  const merged: Record<string, string> = {}
  let matches = 0
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (normalize(rule.selector) !== selector) continue
    matches += 1
    // Same-specificity duplicates cascade like the browser: later wins.
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  }
  expect(matches, selector).toBeGreaterThan(0)
  return merged
}

const rule = declarations

const pixels = (value: string | undefined) => {
  const match = /([\d.]+)px/.exec(value ?? '')
  if (!match) throw new Error(`not a pixel value: ${String(value)}`)
  return Number(match[1])
}

/**
 * Conservative per-glyph model: CJK and full-width punctuation take one em,
 * Latin/digits 0.62em, spaces 0.32em, slashes 0.33em and the ellipsis 1em.
 * Every factor is at or above DejaVu Sans / Noto Sans at the same size, so a
 * budget that passes here keeps margin in the real control.
 */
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

/** Width chain of the settings surface at the reported 1440x860 window. */
function settingsGeometry() {
  const dialog = rule(sheets.dialog, '.settings-dialog')
  expect(dialog.width).toBe('min(680px, 100%)')
  const dialogWidth = Math.min(pixels(dialog.width), VIEWPORT_WIDTH - 2 * BACKDROP_PADDING)
  const dialogBorder = pixels(dialog.border?.split(' ')[0])

  const layout = rule(sheets.dialog, '.settings-layout')
  expect(layout['grid-template-columns']).toBe('164px minmax(0, 1fr)')
  const rail = pixels(layout['grid-template-columns']?.split(' ')[0])

  const content = rule(sheets.dialog, '.settings-content')
  expect(content.padding).toBe('16px 20px')
  const paddingX = pixels(content.padding!.split(' ')[1])
  const contentWidth = dialogWidth - 2 * dialogBorder - rail - 2 * paddingX - SCROLLBAR_GUTTER

  const card = rule(sheets.dialog, '.settings-card')
  expect(card.padding).toBe('12px')
  const cardWidth = contentWidth - 2 * pixels(card.padding) - 2 * pixels(card.border?.split(' ')[0])

  const grid = rule(sheets.agent, '.agent-settings-grid')
  expect(grid['grid-template-columns']).toBe('repeat(2, minmax(0, 1fr))')
  const columnGap = pixels(grid.gap?.split(' ')[1])
  return { dialogWidth, contentWidth, cardWidth, track: (cardWidth - columnGap) / 2 }
}

/** Text room inside a control: 8px side padding, 1px border, plus the arrow. */
function controlTextWidth(label: Element, geometry: ReturnType<typeof settingsGeometry>, reserve = 0) {
  const width = label.classList.contains('is-wide') ? geometry.cardWidth : geometry.track
  return width - 2 * 8 - 2 * 1 - reserve
}

test('#3029 the settings column gives every clipped control its full text width', async () => {
  const content = await mountSettingsAssistant()
  const geometry = settingsGeometry()

  // The dialog is 680px at this window; the assistant tab is 459px wide.
  expect(geometry.dialogWidth).toBe(680)
  expect(geometry.contentWidth).toBeCloseTo(459, 5)
  expect(geometry.cardWidth).toBeCloseTo(433, 5)
  expect(geometry.track).toBeCloseTo(211.5, 5)
  // The assistant's own rail is 168px in the standalone modal; inside the
  // settings content it must not take a second fixed column.
  expect(rule(sheets.agent, '.nomi-settings-shell')['grid-template-columns']).toBe('168px minmax(0, 1fr)')
  expect(rule(sheets.agent, '.settings-content .nomi-settings-shell'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
  expect(rule(sheets.agent, '.settings-content .nomi-settings-nav'))
    .toMatchObject({ position: 'static', 'flex-direction': 'row', 'flex-wrap': 'wrap' })
  expect(rule(sheets.agent, '.settings-content .nomi-nav-group')).toMatchObject({ 'flex-direction': 'row', 'flex-wrap': 'wrap' })

  // The search placeholder needs its own row; sharing the pill row left it
  // ~230px and cut the final word.
  const search = content.querySelector<HTMLInputElement>('.nomi-preset-search')!
  expect(search.placeholder).toBe('搜索 GLM / 百炼 / DeepSeek / Kimi / Ollama…')
  expect(rule(sheets.agent, '.nomi-preset-search').flex).toBe('1 1 100%')
  expect(textWidth(search.placeholder, 11), 'search placeholder')
    .toBeLessThanOrEqual(geometry.cardWidth - 2 * 8 - 2 * 1)

  // The upstream protocol keeps the full option text, but it needs the whole
  // card row so the in-app listbox trigger (and its chevron) cannot eat the
  // last glyph (#3029, #3455).
  const protocol = content.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="上游协议"]')!
  expect(protocol).not.toBeNull()
  const protocolLabel = protocol.closest('label')!
  expect(protocolLabel.classList.contains('is-wide')).toBe(true)
  const protocolValue = protocol.querySelector('.app-select-label')!.textContent!
  expect(protocolValue).toBe('OpenAI Chat Completions (/chat/completions)')
  expect(textWidth(protocolValue, 12), 'protocol value')
    .toBeLessThanOrEqual(controlTextWidth(protocolLabel, geometry, 16))

  // The model placeholder lists three ids; at half a card it stopped at
  // `glm-5.3 / deeps` (localized prefix).
  const model = content.querySelector<HTMLInputElement>('input[aria-label="模型名"]')!
  const modelLabel = model.closest('label')!
  expect(model.placeholder).toBe('如 glm-5.3 / deepseek-v4-pro / claude-sonnet-4-5')
  expect(modelLabel.classList.contains('is-wide')).toBe(true)
  expect(textWidth(model.placeholder, 12), 'model placeholder')
    .toBeLessThanOrEqual(controlTextWidth(modelLabel, geometry))
})

test('#3029 long values end in an ellipsis instead of a half glyph, and the strip keeps the section', async () => {
  const content = await mountSettingsAssistant()

  // A user-typed model id or key can always be longer than any track; the
  // control must clip it with an ellipsis rather than mid-character, and the
  // label may not inherit the native control's min-content floor.
  expect(rule(sheets.agent, '.agent-settings label')).toMatchObject({ 'min-width': '0' })
  expect(rule(sheets.agent, '.agent-settings input, .agent-settings select'))
    .toMatchObject({ 'min-width': '0', 'text-overflow': 'ellipsis' })

  // The collapsed rail stays a real navigation: eight sections, the current
  // one marked and still painted with the selected background.
  const nav = content.querySelector<HTMLElement>('.nomi-settings-nav')!
  expect(nav.getAttribute('aria-label')).toBe('AI 助手设置导航')
  expect(nav.querySelectorAll('.nomi-nav-item')).toHaveLength(8)
  expect(nav.querySelector('.nomi-nav-item[aria-current="page"]')?.textContent).toContain('模型与套餐')
  expect(rule(sheets.agent, '.settings-content .nomi-nav-item.is-active').background)
    .toBe('var(--workspace-selected, #e7edfb)')
})
