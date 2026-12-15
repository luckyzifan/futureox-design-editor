// @vitest-environment jsdom
// Regression coverage for Linux zh-CN Settings assistant issues #3417-#3427:
// routing/privacy and usage KPI wording, skill copy, MCP copy/labels, the full
// stdio args placeholder and the two app-styled select menus.
//
// These are jsdom/DOM and CSS contracts only: no Linux Electron pixel run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { Editor } from './engine'
import { blank } from './model'
import { SettingsDialog } from './SettingsDialog'
import { translateAgent } from './design-ai/agent-english'
import {
  McpExtensionsSection,
  MemorySection,
  RoutingPrivacySection,
  SkillsSection,
  UsageSection,
} from './design-ai/SettingsSections'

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
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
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

async function setLocale(locale: 'zh-CN' | 'en') {
  await act(async () => { interfacePreference.set({ locale }) })
}

function stubDesktop(bridge: Record<string, unknown>) {
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, renderPolicy: { cpuOnly: true }, ...bridge }
}

/** Same conservative per-glyph model as the #3029 settings clipping tests. */
function textWidth(text: string, fontSize: number) {
  let width = 0
  for (const character of text) {
    if (/[\u2e80-\u9fff\uff00-\uffef]/u.test(character)) width += fontSize
    else if (character === ' ') width += fontSize * 0.32
    else if (character === '/') width += fontSize * 0.33
    else width += fontSize * 0.62
  }
  return width
}

function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return {} } } as DOMRect
}

test('#3417 zh routing and privacy names have no English Auto Fallback or Mask suffixes', async () => {
  await render(<RoutingPrivacySection providers={[]} onNotify={() => {}} />)
  const text = mount!.textContent || ''
  expect(text).toContain('自动故障转移')
  expect(text).toContain('脱敏替换')
  expect(text).not.toContain('Auto Fallback')
  expect(text).not.toContain('(Mask)')
  expect(text).not.toContain('(Warn)')
  expect(text).not.toContain('(Block)')
  const actionTrigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="API 密钥处理方式"]')!
  expect(actionTrigger.textContent).toContain('脱敏替换')
  await act(async () => { actionTrigger.click() })
  const actionListbox = document.querySelector<HTMLElement>('[role="listbox"][aria-label="API 密钥处理方式"]')!
  expect([...actionListbox.querySelectorAll('[role="option"]')].map(option => option.textContent?.trim())).toEqual(['脱敏替换', '仅记录告警', '阻止外发'])
  await act(async () => { actionTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  expect(translateAgent('自动故障转移', 'en')).toBe('Automatic failover')
  expect(translateAgent('脱敏替换', 'en')).toBe('Mask')
  expect(translateAgent('仅记录告警', 'en')).toBe('Warn only')
  expect(translateAgent('阻止外发', 'en')).toBe('Block')
  await setLocale('en')
  expect(mount!.textContent).toContain('Automatic failover')
  expect(mount!.textContent).toContain('Mask')
})

test('#3418 zh usage stats use Chinese wording and units while English keeps token terms', async () => {
  const summary = {
    totalCalls: 4, okCalls: 4, failedCalls: 0,
    inputTokens: 8200, outputTokens: 2100, cacheReadTokens: 4100, cacheWriteTokens: 0, totalTokens: 10300,
    cacheHitRate: 0.5, estimatedCostUsd: 0.0142, codingPlanCalls: 3, codingPlanTokens: 9000, redactedTotal: 2,
    byProvider: [{ key: 'api-demo', label: 'Demo', codingPlan: false, calls: 4, okCalls: 4, inputTokens: 8200, outputTokens: 2100, cacheReadTokens: 4100, totalTokens: 10300, estimatedCostUsd: 0.0142 }],
    byModel: [{ key: 'demo-model', label: 'demo-model', codingPlan: false, calls: 4, okCalls: 4, inputTokens: 8200, outputTokens: 2100, cacheReadTokens: 4100, totalTokens: 10300, estimatedCostUsd: 0.0142 }],
    recentCalls: [],
  }
  stubDesktop({ designAgent: { usage: async () => ({ status: 'ok', summary }) } })
  await render(<UsageSection providers={[{ id: 'api-demo', name: 'Demo', kind: 'api', model: 'demo-model', active: true }]} onNotify={() => {}} />)
  const text = mount!.textContent || ''
  expect(text).toContain('词元用量')
  expect(text).toContain('总用量消耗')
  expect(text).toContain('提示词缓存命中率')
  expect(text).toContain('命中读取 4K 词元')
  expect(text).toContain('10K 词元 · $0.0142')
  expect(text).toContain('词元与费用明细')
  expect(text).not.toContain('Token')
  expect(text).not.toContain('Prompt')
  expect(text).not.toContain('tok')
  expect(translateAgent('总用量消耗', 'en')).toBe('Total token usage')
  expect(translateAgent('提示词缓存命中率', 'en')).toBe('Prompt cache hit rate')
  await setLocale('en')
  const english = mount!.textContent || ''
  expect(english).toContain('Total token usage')
  expect(english).toContain('Prompt cache hit rate')
  expect(english).toContain('tok')
})

test('#3420 zh MCP description uses Chinese tool names and keeps English terms in English mode', async () => {
  stubDesktop({ externalMcp: {} })
  await render(<McpExtensionsSection servers={[]} onRefresh={async () => {}} onNotify={() => {}} />)
  const description = mount!.querySelector('.nomi-sec-desc')!.textContent || ''
  expect(description).toContain('设计接口')
  expect(description).toContain('Figma 适配工具')
  expect(description).not.toContain('Design API')
  expect(description).not.toContain('Figma Facade')
  expect(mount!.textContent).not.toContain('Design API')
  expect(mount!.textContent).not.toContain('Figma Facade')
  await setLocale('en')
  expect(mount!.querySelector('.nomi-sec-desc')!.textContent).toContain('Design API + Figma Facade')
})

test('#3422 zh stdio labels drop command and args and the full args placeholder fits its row', async () => {
  stubDesktop({ externalMcp: {} })
  await render(<McpExtensionsSection servers={[]} onRefresh={async () => {}} onNotify={() => {}} />)
  const stdioTab = [...mount!.querySelectorAll('button')].find(button => button.textContent === '本地 Stdio 进程')!
  await act(async () => { stdioTab.click() })
  const commandInput = mount!.querySelector<HTMLInputElement>('input[placeholder="如 npx 或 node"]')!
  const argsInput = mount!.querySelector<HTMLInputElement>('input[placeholder="-y @modelcontextprotocol/server-filesystem ."]')!
  const commandLabel = commandInput.closest('label')!
  const argsLabel = argsInput.closest('label')!
  expect(commandLabel.textContent).toBe('启动命令')
  expect(argsLabel.textContent).toBe('参数')
  expect(mount!.textContent).not.toContain('(command)')
  expect(mount!.textContent).not.toContain('args，空格分隔')
  expect(commandLabel.classList.contains('is-wide')).toBe(true)
  expect(argsLabel.classList.contains('is-wide')).toBe(true)
  expect(argsInput.placeholder).toBe('-y @modelcontextprotocol/server-filesystem .')
  expect(argsInput.title).toBe(argsInput.placeholder)
  // At the reported 1440px window the settings card is 433px wide; a full-row
  // control leaves 415px of text room, which fits the 45-character example.
  expect(textWidth(argsInput.placeholder, 12)).toBeLessThanOrEqual(433 - 2 * 8 - 2 * 1)
  const css = readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.agent-settings-grid \.is-wide \{ grid-column: 1 \/ -1; \}/)
  await setLocale('en')
  const englishArgs = mount!.querySelector<HTMLInputElement>('input[placeholder="-y @modelcontextprotocol/server-filesystem ."]')!
  expect(englishArgs.closest('label')!.textContent).toBe('Args (space-separated)')
})

test('#3421 default trust level opens a rounded in-app listbox that works from the keyboard', async () => {
  stubDesktop({ externalMcp: {} })
  await render(<McpExtensionsSection servers={[]} onRefresh={async () => {}} onNotify={() => {}} />)
  expect(mount!.querySelectorAll('select')).toHaveLength(0)
  const trigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="默认信任级别"]')!
  expect(trigger.textContent).toContain('只读自动，写入确认 (推荐)')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  await act(async () => { trigger.click() })
  const listbox = mount!.querySelector<HTMLElement>('[role="listbox"]')!
  expect(listbox).toBeTruthy()
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(listbox.getAttribute('aria-label')).toBe('默认信任级别')
  const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => option.textContent?.trim())).toEqual(['只读自动，写入确认 (推荐)', '每次调用都确认', '完全信任自动执行'])
  expect(options[0].getAttribute('aria-selected')).toBe('true')
  await act(async () => { options[2].click() })
  expect(mount!.querySelector('[role="listbox"]')).toBeNull()
  expect(trigger.textContent).toContain('完全信任自动执行')

  await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  const reopened = mount!.querySelector<HTMLElement>('[role="listbox"]')!
  const active = () => reopened.querySelector<HTMLButtonElement>('[role="option"][tabindex="0"]')!
  expect(active().textContent?.trim()).toBe('完全信任自动执行')
  await act(async () => { active().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
  expect(active().textContent?.trim()).toBe('每次调用都确认')
  await act(async () => { active().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(mount!.querySelector('[role="listbox"]')).toBeNull()
  expect(trigger.textContent).toContain('每次调用都确认')

  await act(async () => { trigger.click() })
  const menu = mount!.querySelector<HTMLElement>('[role="listbox"]')!
  await act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(mount!.querySelector('[role="listbox"]')).toBeNull()
  expect(trigger.textContent).toContain('每次调用都确认')

  const css = readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.nomi-select-menu \{[^}]*border-radius: 8px/)
  expect(css).toMatch(/\.nomi-select-menu \{[^}]*background: var\(--workspace-panel/)
  expect(css).toMatch(/\.nomi-select-menu \{[^}]*overflow-y: auto/)
})

test('#3421 the trust listbox flips above its trigger inside the settings content instead of covering the footer', async () => {
  stubDesktop({ externalMcp: {} })
  mount!.className = 'settings-content'
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('settings-content')) return domRect(164, 100, 516, 540)
    if (this.classList.contains('nomi-select-trigger')) return domRect(200, 590, 211, 30)
    return original.call(this)
  })
  await render(<McpExtensionsSection servers={[]} onRefresh={async () => {}} onNotify={() => {}} />)
  const trigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="默认信任级别"]')!
  await act(async () => { trigger.click() })
  const menu = mount!.querySelector<HTMLElement>('.nomi-select-menu')!
  expect(mount!.contains(menu)).toBe(true)
  expect(menu.classList.contains('is-above')).toBe(true)
  expect(Number.parseInt(menu.style.maxHeight)).toBeLessThanOrEqual(92)
})

test('#3427 design memory category opens a rounded in-app listbox and submits the chosen category', async () => {
  const added: Array<Record<string, unknown>> = []
  stubDesktop({
    designMemory: {
      list: async () => ({ status: 'ok', enabled: true, items: [], stats: { total: 0, enabledCount: 0, pinnedCount: 0, categories: 0 } }),
      setEnabled: async () => ({ status: 'ok', enabled: true }),
      add: async (body: Record<string, unknown>) => {
        added.push(body)
        return {
          status: 'ok',
          item: { id: 'mem-1', content: body.content, category: body.category, pinned: Boolean(body.pinned), enabled: true, source: 'user', createdAt: 0, updatedAt: 0, useCount: 0 },
          deduplicated: false,
        }
      },
      update: async () => ({ status: 'ok', item: {} }),
      remove: async () => ({ status: 'ok', stats: { total: 0, enabledCount: 0, pinnedCount: 0, categories: 0 } }),
      clear: async () => ({ status: 'ok', stats: { total: 0, enabledCount: 0, pinnedCount: 0, categories: 0 } }),
      search: async () => ({ status: 'ok', hits: [] }),
    },
  })
  await render(<MemorySection onNotify={() => {}} />)
  expect(mount!.querySelectorAll('select')).toHaveLength(0)
  const trigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="设计记忆分类"]')!
  expect(trigger.textContent).toContain('品牌')
  await act(async () => { trigger.click() })
  const listbox = mount!.querySelector<HTMLElement>('[role="listbox"]')!
  expect(listbox.getAttribute('aria-label')).toBe('设计记忆分类')
  const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => option.textContent?.trim())).toEqual(['品牌', '色彩', '字体', '布局', '组件', '偏好'])
  expect(options[0].getAttribute('aria-selected')).toBe('true')
  await act(async () => { options[1].click() })
  expect(mount!.querySelector('[role="listbox"]')).toBeNull()
  expect(trigger.textContent).toContain('色彩')

  const content = mount!.querySelector<HTMLInputElement>('input[aria-label="新增设计记忆内容"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(content, '品牌强调色固定为赤陶橙 #C45425')
    content.dispatchEvent(new Event('input', { bubbles: true }))
    content.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const addButton = [...mount!.querySelectorAll('button')].find(button => button.textContent?.includes('添加记忆'))!
  await act(async () => { addButton.click() })
  await flush()
  expect(added).toHaveLength(1)
  expect(added[0].category).toBe('color')

  await setLocale('en')
  const englishTrigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="Memory category"]')!
  expect(englishTrigger.textContent).toContain('Color')
  await act(async () => { englishTrigger.click() })
  const englishOptions = [...mount!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(englishOptions.map(option => option.textContent?.trim())).toEqual(['Brand', 'Color', 'Typography', 'Layout', 'Component', 'Preference'])
})

test('#3427 an open settings select consumes Escape without closing the settings dialog', async () => {
  let closed = 0
  const editor = new Editor(blank('Settings menus'))
  try {
    await render(<SettingsDialog editor={editor} onClose={() => { closed += 1 }} initialSection="agent" />)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const memoryNav = dialog.querySelector<HTMLButtonElement>('button[data-settings-section="memory"]')!
    await act(async () => { memoryNav.click() })
    await flush()
    const trigger = dialog.querySelector<HTMLButtonElement>('button[aria-label="设计记忆分类"]')!
    await act(async () => { trigger.click() })
    const menu = dialog.querySelector<HTMLElement>('[role="listbox"]')!
    expect(menu).toBeTruthy()
    await act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(dialog.querySelector('[role="listbox"]')).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBe(dialog)
    expect(closed).toBe(0)
  } finally {
    editor.dispose()
  }
})

test('#3419 zh skills copy has no command names or English state terms while English keeps them', async () => {
  const skills = [
    {
      name: 'landing-page-craft',
      title: '高保真落地页设计搭建',
      description: '从零创建结构完整、自动布局规范的现代产品落地页（导航栏、首屏主视觉、核心卖点、数据证明、行动按钮与页脚），并在完成后截图自检。',
      builtin: true,
      enabled: true,
    },
    {
      name: 'component-spec',
      title: '组件规范与状态矩阵',
      description: '为选中组件或交互模块生成默认 / 悬停 / 激活 / 禁用状态变体与尺寸规格标注。',
      builtin: true,
      enabled: true,
    },
  ]
  await render(<SkillsSection skills={skills} onRefresh={async () => {}} onNotify={() => {}} />)
  const description = mount!.querySelector('.nomi-sec-desc')!.textContent || ''
  expect(description).not.toContain('design_skill_load')
  expect(description).not.toContain('/skills')
  expect(description).toContain('自动加载')
  const text = mount!.textContent || ''
  expect(text).not.toMatch(/\bHero\b|\bCTA\b/)
  expect(text).not.toMatch(/Default \/ Hover|Active \/ Disabled/)
  expect(text).toContain('首屏主视觉')
  expect(text).toContain('行动按钮')
  expect(text).toContain('默认 / 悬停 / 激活 / 禁用')
  await setLocale('en')
  const englishDescription = mount!.querySelector('.nomi-sec-desc')!.textContent || ''
  expect(englishDescription).toContain('design_skill_load')
  expect(englishDescription).toContain('/skills')
})
