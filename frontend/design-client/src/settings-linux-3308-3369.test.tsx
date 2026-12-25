// @vitest-environment jsdom
// Regression coverage for Linux zh-CN Settings dialog issues #3308-#3369:
// CJK word-boundary wrapping, platform-aware modifier labels, localized copy
// and the clipped/over-wide Settings assistant controls.
//
// The wrapping assertions are CSS/DOM contracts: jsdom has no layout engine.
// Width budgets use the same conservative per-glyph model as #3029/#3030 and
// are not a Linux Electron pixel run.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank } from './model'
import { SettingsDialog } from './SettingsDialog'
import { ViewControls } from './ViewControls'
import { RenderProfilePanel } from './RenderProfilePanel'
import { AgentSettings } from './design-ai/AgentSettings'
import { diagnosticDisplay } from './LocalDiagnosticsPanel'
import { interfacePreference } from './interface-preference'
import { platformModifierText } from './interface-messages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')

function setPlatform(value: string) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value })
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  setPlatform('Linux x86_64')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

function ensureEditor() {
  if (!editor) editor = new Editor(blank('Settings 3308-3369'))
  return editor
}

async function mount(element: ReactNode) {
  await act(async () => root!.render(element))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function setPrefs(patch: Parameters<typeof interfacePreference.set>[0]) {
  await act(async () => { interfacePreference.set(patch) })
}

async function mountSettings(props: Partial<Parameters<typeof SettingsDialog>[0]> = {}) {
  if (root) await act(async () => root!.unmount())
  host?.remove()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await mount(<SettingsDialog editor={ensureEditor()} onClose={() => {}} {...props} />)
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

const sheets = {
  dialog: postcss.parse(readFileSync(new FileURL('./settings-dialog.css', import.meta.url), 'utf8')),
  agent: postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8')),
}
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

/** Top-level declarations for selectors that include `selector`; later rules cascade like the browser. */
function declarations(sheet: postcss.Root, selector: string) {
  const merged: Record<string, string> = {}
  let matches = 0
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (!rule.selectors?.some(item => normalize(item) === selector)) continue
    matches += 1
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  }
  expect(matches, selector).toBeGreaterThan(0)
  return merged
}

function lastRuleIndex(sheet: postcss.Root, selector: string) {
  let found = -1
  sheet.nodes.forEach((node, index) => {
    if (node.type !== 'rule') return
    const rule = node as postcss.Rule
    if (rule.selectors?.some(item => normalize(item) === selector)) found = index
  })
  expect(found, selector).toBeGreaterThanOrEqual(0)
  return found
}

/** Conservative per-glyph model from #3029: CJK 1em, Latin 0.62em, space 0.32em. */function textWidth(text: string, fontSize: number) {
  let width = 0
  for (const character of text) {
    if (/[\u2e80-\u9fff\uff00-\uffef]/u.test(character)) width += fontSize
    else if (character === ' ') width += fontSize * 0.32
    else if (character === '/') width += fontSize * 0.33
    else width += fontSize * 0.62
  }
  return width
}

test('#3309 #3313 #3311 #3314 #3315 modifier hints follow the platform instead of macOS glyphs', async () => {
  // #3309 accessibility section Actions menu shortcut.
  let dialog = await mountSettings({ initialSection: 'accessibility' })
  expect(dialog.textContent).toContain('在操作菜单（Ctrl+K）中')
  expect(dialog.textContent).not.toContain('⌘K')
  setPlatform('MacIntel')
  dialog = await mountSettings({ initialSection: 'accessibility' })
  expect(dialog.textContent).toContain('在操作菜单（⌘K）中')

  // #3313 Sketch zoom-to-selection help.
  setPlatform('Linux x86_64')
  await setPrefs({ uiMode: 'sketch' })
  dialog = await mountSettings({ initialSection: 'canvas' })
  const zoomHelp = () => dialog.querySelector('[data-testid="sketch-zoom-selection"]')!.closest('.settings-control')!.querySelector('.settings-help')!.textContent!
  expect(zoomHelp()).toContain('Ctrl＋ 放大')
  expect(zoomHelp()).not.toContain('⌘')
  setPlatform('MacIntel')
  dialog = await mountSettings({ initialSection: 'canvas' })
  expect(dialog.querySelector('[data-testid="sketch-zoom-selection"]')!.closest('.settings-control')!.querySelector('.settings-help')!.textContent).toContain('⌘＋ 放大')

  // #3311 zoom menu navigation help.
  setPlatform('Linux x86_64')
  await setPrefs({ uiMode: 'figma' })
  await mount(<ViewControls editor={ensureEditor()} size={{ width: 1000, height: 700 }} fit={() => {}} />)
  const viewHelp = () => [...host!.querySelectorAll('small')].find(el => el.textContent?.includes('平移') && el.textContent?.includes('缩放'))!.textContent!
  expect(viewHelp()).toContain('Ctrl＋滚轮')
  expect(viewHelp()).not.toContain('⌘')
  expect(viewHelp()).not.toContain('Ctrl / ⌘')
  setPlatform('MacIntel')
  await mount(<ViewControls editor={ensureEditor()} size={{ width: 1000, height: 700 }} fit={() => {}} />)
  expect(viewHelp()).toContain('⌘＋滚轮')

  // #3314 design assistant undo hint.
  setPlatform('Linux x86_64')
  await setPrefs({ locale: 'zh-CN', uiMode: 'figma' })
  await mount(<AgentSettings editor={ensureEditor()} initialSection="images" />)
  const undoHelp = () => [...host!.querySelectorAll('.settings-help')].find(el => el.textContent?.includes('撤销'))!.textContent!
  expect(undoHelp()).toContain('可用 Ctrl+Z 撤销')
  expect(undoHelp()).not.toContain('⌘Z')
  const imagePanel = host!.querySelector('.design-ai-image-panel')!
  const modelTrigger = imagePanel.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="模型"]')!
  expect(modelTrigger).not.toBeNull()
  await act(async () => { modelTrigger.click() })
  const modelMenu = document.querySelector<HTMLElement>('[role="listbox"]')!
  expect(modelMenu).not.toBeNull()
  expect([...modelMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['Seedream 5.0 Pro', 'Seedream 5.0 Flash'])
  await act(async () => { modelTrigger.click() })
  expect(imagePanel.querySelector('.design-ai-check')!.textContent).toBe('生成后自动分层（两次模型请求）')
  setPlatform('MacIntel')
  await mount(<AgentSettings editor={ensureEditor()} initialSection="images" />)
  expect(undoHelp()).toContain('可用 ⌘Z 撤销')

  // #3315 render profile panel shortcut line.
  setPlatform('Linux x86_64')
  await mount(<RenderProfilePanel />)
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })))
  const panel = () => document.querySelector<HTMLElement>('.render-profile-panel')!
  expect(panel().querySelector('p')!.textContent).toContain('Ctrl+Shift+P')
  expect(panel().querySelector('p')!.textContent).not.toContain('⌘')
  expect(panel().querySelector('p')!.textContent).not.toContain('⇧')
  setPlatform('MacIntel')
  if (root) await act(async () => root!.unmount())
  host?.remove(); host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await mount(<RenderProfilePanel />)
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })))
  expect(panel().querySelector('p')!.textContent).toContain('⇧⌘P')
})

test('#3308 #3361 operation habits copy wraps at CJK boundaries and has no English Sketch-like', async () => {
  const dialog = await mountSettings({ initialSection: 'input' })
  const text = dialog.textContent || ''
  const help = dialog.querySelector('.nudge-settings .settings-help')?.textContent || ''
  expect(help).toContain('位置、矢量节点与尺寸快捷键共用设置')
  expect(help).not.toContain('Sketch')
  expect(text).not.toContain('Sketch-like')
  expect(text).not.toContain('Figma-like')
  const profileTrigger = dialog.querySelector<HTMLButtonElement>('.keyboard-profile-settings [role="combobox"]')!
  await act(async () => { profileTrigger.click() })
  expect([...dialog.querySelectorAll<HTMLElement>('[data-testid="shortcut-profile-menu"] [role="option"]')].map(option => option.textContent))
    .toEqual(['跟随界面布局（Figma）', 'Figma 风格', 'Sketch 风格'])
  await act(async () => { profileTrigger.click() })

  // English keeps the native preset names.
  await setPrefs({ locale: 'en' })
  const english = await mountSettings({ initialSection: 'input' })
  const englishTrigger = english.querySelector<HTMLButtonElement>('.keyboard-profile-settings [role="combobox"]')!
  await act(async () => { englishTrigger.click() })
  expect([...english.querySelectorAll<HTMLElement>('[data-testid="shortcut-profile-menu"] [role="option"]')].map(option => option.textContent))
    .toEqual(['Follow Layout (Figma)', 'Figma-like', 'Sketch-like'])
  const englishHelp = english.querySelector('.nudge-settings .settings-help')?.textContent || ''
  expect(englishHelp).toContain('Position, vector points and size shortcuts share these settings')
  expect(englishHelp).not.toContain('Sketch-like')
})

test('#3357 #3358 #3356 #3352 #3353 #3359 #3349 settings assistant zh copy is localized and uses non-breaking counts', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })

  // #3357 memory title.
  await mount(<AgentSettings initialSection="memory" />)
  expect(host!.querySelector('.nomi-sec-header h3')!.textContent).toBe('本地设计记忆')
  expect(host!.textContent).not.toContain('Design Memory')
  expect(host!.querySelector('.nomi-empty-note')!.textContent).toContain('记住我们的主色是 #C45425')

  // #3358 knowledge base title and description.
  await mount(<AgentSettings initialSection="knowledge" />)
  expect(host!.querySelector('.nomi-sec-header h3')!.textContent).toBe('本地设计规范知识库')
  expect(host!.querySelector('.nomi-sec-desc')!.textContent).toContain('导入团队设计系统、品牌手册、组件规范')
  expect(host!.textContent).not.toContain('Knowledge Base')
  expect(host!.textContent).not.toContain('Design System')

  // #3352 usage description.
  await mount(<AgentSettings initialSection="usage" />)
  expect(host!.querySelector('.nomi-sec-desc')!.textContent).toBe('完全在本地统计每个套餐与模型的词元用量、缓存命中率、估算费用、预算水位与外发脱敏次数。')

  // #3353 MCP description.
  await mount(<AgentSettings initialSection="mcp" />)
  expect(host!.querySelector('.nomi-sec-desc')!.textContent).toBe('除内置 147 项设计接口与 Figma 适配工具外，可挂载本地 stdio 或 HTTP MCP 服务器，并按信任等级分级授权。')

  // #3359 custom-secret and allowlist labels keep the count and unit together with a non-breaking space.
  await mount(<AgentSettings initialSection="routing" />)
  const labels = [...host!.querySelectorAll<HTMLLabelElement>('.agent-settings-grid label')].map(label => label.textContent || '')
  expect(labels.some(label => label.includes('新增自定义敏感词（每行一个 · 已登记 0\u00a0条，不回显原文）'))).toBe(true)
  expect(labels.some(label => label.includes('放行白名单（每行一个 · 已登记 0\u00a0条）'))).toBe(true)

  // #3349 protocol note and #3310 Anthropic hint are rendered on the models page.
  await mount(<AgentSettings editor={ensureEditor()} initialSection="models" />)
  expect(host!.textContent).toContain('支持 OpenAI Chat / Responses、Anthropic Messages、Google Gemini 四种协议与全部主流 Coding Plan 套餐；密钥仅存于本机桌面端，支持多密钥自动故障转移。')
  const anthropic = [...host!.querySelectorAll<HTMLElement>('.nomi-preset-card')].find(card => card.querySelector('.nomi-preset-head')?.textContent?.trim() === 'Anthropic')!
  expect(anthropic.querySelector('.nomi-preset-hint')!.textContent).toBe('api.anthropic.com · 原生 Messages 协议')
})

test('#3350 diagnostic rows localize time, severity, component and code in zh-CN', () => {
  const row = { time: Date.UTC(2026, 11, 15, 10, 30, 45), severity: 'error', component: 'desktop', code: 'OPERATION_FAILED' }
  const zh = diagnosticDisplay(row, 'zh-CN')
  expect(zh.severity).toBe('错误')
  expect(zh.component).toBe('桌面端')
  expect(zh.code).toBe('操作失败')
  expect(zh.time).toContain('2026')
  expect(zh.time).not.toMatch(/\b(?:AM|PM)\b/)
  expect(diagnosticDisplay({ ...row, code: 'QUOTA_EXCEEDED' }, 'zh-CN').code).toBe('存储空间不足')
  expect(diagnosticDisplay({ ...row, severity: 'warning', component: 'runtime' }, 'zh-CN')).toMatchObject({ severity: '警告', component: '运行时' })
  const en = diagnosticDisplay(row, 'en')
  expect(en).toMatchObject({ severity: 'error', component: 'desktop', code: 'OPERATION_FAILED' })
})

test('#3308 #3314 #3352 #3353 #3354 #3356 #3359 #3360 #3368 #3369 settings help/description text keeps CJK words whole', async () => {
  const keepAll = { 'word-break': 'keep-all', 'overflow-wrap': 'anywhere' }
  expect(declarations(sheets.dialog, '.settings-content p')).toMatchObject(keepAll)
  expect(declarations(sheets.dialog, '.settings-help')).toMatchObject(keepAll)
  expect(declarations(sheets.dialog, '.settings-dialog .keyboard-profile-settings small')).toMatchObject(keepAll)
  expect(declarations(sheets.agent, '.nomi-sec-desc')).toMatchObject(keepAll)
  expect(declarations(sheets.agent, '.nomi-empty-note')).toMatchObject(keepAll)
  expect(declarations(sheets.agent, '.nomi-muted-small')).toMatchObject(keepAll)
  expect(declarations(sheets.agent, '.agent-settings .agent-saved-summary')).toMatchObject(keepAll)
  expect(declarations(sheets.agent, '.agent-settings label')).toMatchObject(keepAll)
  expect(declarations(sheets.agent, '.nomi-privacy-row > div')).toMatchObject(keepAll)
  expect(declarations(sheets.agent, '.nomi-preset-hint')).toMatchObject(keepAll)

  // #3360 marquee help, #3368 saving scope and #3369 diagnostics privacy copy live in <p>/small nodes
  // covered by the selectors above; the zh strings are present in the settings DOM.
  await setPrefs({ locale: 'zh-CN', uiMode: 'figma' })
  let dialog = await mountSettings({ initialSection: 'canvas' })
  expect(dialog.textContent).toContain('开启后，拖动框选仅选中完全落在选框内的图层（按住 Option/Alt 可临时相交选中）。')
  dialog = await mountSettings({ initialSection: 'saving', desktop: true })
  expect(dialog.textContent).toContain('独立打开的本地窗口使用各自配置，偏好不保证跨窗口共享或在新窗口中恢复。')
  expect(dialog.textContent).toContain('文档色彩设置、页面背景与参考线内容属于各自文档，仍在对应文档工具中编辑。')
  expect(dialog.textContent).toContain('恢复默认值只重置本页的快捷键、微移步长、滚轮行为、画布辅助、页面缓存、桌面伙伴及界面偏好')
  dialog = await mountSettings({ initialSection: 'diagnostics' })
  const privacy = dialog.querySelector('[id$="-panel-diagnostics"] .dialog-details-body')!.textContent || ''
  expect(privacy).toContain('不记录文档内容、原始错误文本、调用栈、令牌或文件路径')
  expect(privacy).toContain('清除本机应用数据会删除对应记录')
})

test('#3310 #3316 #3351 #3355 assistant cards, selects and checkbox rows stop clipping or collapsing', () => {
  // #3310 preset hint fills the card width and wraps over its two-line clamp.
  expect(declarations(sheets.agent, '.nomi-preset-card')).toMatchObject({ 'align-items': 'stretch', 'min-width': '0' })
  expect(declarations(sheets.agent, '.nomi-preset-hint')).toMatchObject({ width: '100%', 'min-width': '0' })
  const hintWidth = textWidth('api.anthropic.com · 原生 Messages 协议', 10)
  // 680px dialog - 2px border - 164px rail - 40px content padding - 15px Linux scrollbar - 26px card chrome
  const cardInner = 680 - 2 - 164 - 40 - 15 - 26
  const presetColumn = (cardInner - 2 - 6) / 2
  const presetText = presetColumn - 2 * 9 - 2
  // The longest unbreakable token fits; the whole subtitle fits in two lines at this width.
  expect(textWidth('api.anthropic.com', 10)).toBeLessThanOrEqual(presetText)
  expect(hintWidth).toBeGreaterThan(presetText)
  expect(presetText * 2).toBeGreaterThan(hintWidth)

  // #3316 model select has a wide enough grid track for both Seedream names.
  expect(declarations(sheets.agent, '.design-ai-options')['grid-template-columns']).toBe('repeat(auto-fit, minmax(170px, 1fr))')
  const gap = 8
  expect(Math.floor((cardInner + gap) / (170 + gap))).toBe(2)
  const controlColumn = (cardInner - gap) / 2
  const selectText = controlColumn - 2 * 8 - 2 * 1 - 16
  expect(textWidth('Seedream 5.0 Pro', 12)).toBeLessThanOrEqual(selectText)
  expect(textWidth('Seedream 5.0 Flash', 12)).toBeLessThanOrEqual(selectText)

  // #3351 privacy rows give the label column the row width instead of a full-width select.
  expect(declarations(sheets.agent, '.nomi-privacy-row select')).toMatchObject({ width: 'auto', flex: 'none' })
  expect(declarations(sheets.agent, '.nomi-privacy-row > div')).toMatchObject({ flex: '1 1 auto' })
  expect(lastRuleIndex(sheets.agent, '.nomi-privacy-row select')).toBeGreaterThan(lastRuleIndex(sheets.agent, '.agent-settings select'))
  const maskSelect = textWidth('脱敏替换 (Mask)', 11) + 2 * 8 + 2 + 16
  const privacyColumn = cardInner - maskSelect - 8 - 2 * 8 - 2
  expect(privacyColumn).toBeGreaterThan(220)
  expect(textWidth('-----BEGIN PRIVATE KEY-----', 11)).toBeLessThanOrEqual(privacyColumn)

  // #3355 checkbox input no longer inherits `.agent-settings input { width: 100% }`.
  expect(declarations(sheets.agent, '.design-ai-check input')).toMatchObject({ width: '14px', height: '14px', 'min-height': '0', flex: 'none' })
  expect(lastRuleIndex(sheets.agent, '.design-ai-check input')).toBeGreaterThan(lastRuleIndex(sheets.agent, '.agent-settings input'))
})

test('#3308 platformModifierText covers every settings shortcut syntax and leaves mac unchanged', () => {
  expect(platformModifierText('在操作菜单（⌘K）中', 'linux')).toBe('在操作菜单（Ctrl+K）中')
  expect(platformModifierText('可用 ⌘Z 撤销。', 'windows')).toBe('可用 Ctrl+Z 撤销。')
  expect(platformModifierText('开启后，⌘＋ 放大', 'linux')).toBe('开启后，Ctrl＋ 放大')
  expect(platformModifierText('When enabled, ⌘ + zooms', 'linux')).toBe('When enabled, Ctrl + zooms')
  expect(platformModifierText('Ctrl / ⌘＋滚轮', 'linux')).toBe('Ctrl＋滚轮')
  expect(platformModifierText('Ctrl / ⌘＋滚轮', 'mac')).toBe('⌘＋滚轮')
  expect(platformModifierText('在操作菜单（⌘K）中', 'mac')).toBe('在操作菜单（⌘K）中')
  expect(platformModifierText('Ctrl / ⌘ F', 'mac')).toBe('⌘ F')
})
