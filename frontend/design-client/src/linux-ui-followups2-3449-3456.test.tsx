// @vitest-environment jsdom
// Linux zh-CN UI follow-ups (#3449 #3450 #3454 #3455 #3456):
// - #3449 Settings 操作习惯 shortcut profile uses the in-app listbox.
// - #3450 zh-CN assistant protocol note says 多密钥 instead of 多 Key.
// - #3454 Settings 画布辅助 界面语言 / 外观 / 界面缩放 use the in-app listbox.
// - #3455 assistant 类型 / 上游协议 use the in-app listbox inside the dialog.
// - #3456 zh-CN preset card hints say 密钥 instead of Key.
//
// jsdom DOM/CSS contracts only: no Linux Electron window, pixel layout or
// OS popup rendering is claimed here.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { AgentSettings } from './design-ai/AgentSettings'
import { Editor } from './engine'
import { blank } from './model'
import { interfacePreference } from './interface-preference'
import { translateProfessional } from './professional-dialog-messages'
import { SettingsDialog } from './SettingsDialog'
import { shortcutPreference } from './shortcut-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function mount(element: ReactNode) {
  await act(async () => root!.render(element))
  await flush()
}

function makeEditor() {
  const editor = new Editor(blank('UI followups2'))
  editors.push(editor)
  return editor
}

test('#3449 Sketch 操作习惯 shortcut scheme is an in-app listbox instead of a native select', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const editor = makeEditor()
  await mount(<SettingsDialog editor={editor} initialSection="input" onClose={() => {}} />)
  const dialog = document.querySelector<HTMLElement>('.settings-dialog')!
  const section = dialog.querySelector<HTMLElement>('.keyboard-profile-settings')!
  expect(section.querySelectorAll('select')).toHaveLength(0)
  const trigger = section.querySelector<HTMLButtonElement>('[data-testid="shortcut-profile"]')!
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-label')).toBe('快捷键方案')
  expect(trigger.getAttribute('aria-describedby')).toBeTruthy()
  expect(trigger.textContent).toContain('跟随界面布局（Sketch）')

  await act(async () => { trigger.click() })
  const menu = dialog.querySelector<HTMLElement>('[data-testid="shortcut-profile-menu"]')!
  expect(menu.getAttribute('role')).toBe('listbox')
  expect(menu.className).toContain('app-select-menu')
  expect(menu.closest('[role="dialog"]')).toBe(dialog)
  expect([...menu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['跟随界面布局（Sketch）', 'Figma 风格', 'Sketch 风格'])
  expect(menu.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe('跟随界面布局（Sketch）')
  await act(async () => { menu.querySelector<HTMLButtonElement>('[role="option"][data-value="figma-like"]')!.click() })
  expect(dialog.querySelector('[data-testid="shortcut-profile-menu"]')).toBeNull()
  expect(shortcutPreference.getMode()).toBe('figma-like')
  expect(trigger.textContent).toContain('Figma 风格')
})

test('#3450 zh-CN assistant note keeps 密钥 wording and the English catalog sentence', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await mount(<AgentSettings initialSection="models" />)
  const notes = [...host!.querySelectorAll<HTMLElement>('.settings-help')]
  const note = notes.find(item => item.textContent?.includes('Coding Plan 套餐'))!
  expect(note).toBeDefined()
  const expected = '支持 OpenAI Chat / Responses、Anthropic Messages、Google Gemini 四种协议与全部主流 Coding Plan 套餐；密钥仅存于本机桌面端，支持多密钥自动故障转移。'
  expect(note.textContent).toBe(expected)
  expect(note.textContent).not.toMatch(/多 Key|\bKey\b/)
  expect(translateProfessional(expected, 'en'))
    .toBe('Supports OpenAI Chat / Responses, Anthropic Messages, and Google Gemini, plus major coding plans. Secrets stay in the local desktop app, with automatic failover across keys.')

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  await flush()
  expect([...host!.querySelectorAll<HTMLElement>('.settings-help')]
    .some(item => item.textContent === translateProfessional(expected, 'en'))).toBe(true)
})

test('#3454 画布辅助 界面语言 / 外观 / 界面缩放 use in-app listboxes', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const editor = makeEditor()
  await mount(<SettingsDialog editor={editor} initialSection="canvas" onClose={() => {}} />)
  const dialog = document.querySelector<HTMLElement>('.settings-dialog')!
  const panel = dialog.querySelector<HTMLElement>('.interface-settings')!
  expect(panel.querySelectorAll('select')).toHaveLength(0)

  const language = panel.querySelector<HTMLButtonElement>('[data-testid="interface-language"]')!
  expect(language.getAttribute('role')).toBe('combobox')
  expect(language.getAttribute('aria-label')).toBe('界面语言')
  expect(language.textContent).toContain('简体中文')
  const appearance = panel.querySelector<HTMLButtonElement>('[data-testid="sketchAppearance"]')!
  expect(appearance.getAttribute('role')).toBe('combobox')
  expect(appearance.getAttribute('aria-label')).toBe('外观')
  expect(appearance.textContent).toContain('系统默认')
  const scale = panel.querySelector<HTMLButtonElement>('[data-testid="interface-scale-select"]')!
  expect(scale.getAttribute('role')).toBe('combobox')
  expect(scale.getAttribute('aria-label')).toBe('界面缩放')
  expect(scale.textContent).toContain('100%')

  await act(async () => { appearance.click() })
  const appearanceMenu = dialog.querySelector<HTMLElement>('[data-testid="sketchAppearance-menu"]')!
  expect(appearanceMenu.getAttribute('role')).toBe('listbox')
  expect(appearanceMenu.className).toContain('app-select-menu')
  expect(appearanceMenu.closest('[role="dialog"]')).toBe(dialog)
  expect([...appearanceMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['系统默认', '浅色', '深色'])
  await act(async () => { appearanceMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="dark"]')!.click() })
  expect(interfacePreference.getSnapshot().sketchAppearance).toBe('dark')
  expect(appearance.textContent).toContain('深色')

  await act(async () => { scale.click() })
  const scaleMenu = dialog.querySelector<HTMLElement>('[data-testid="interface-scale-menu"]')!
  expect([...scaleMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['75%', '80%', '90%', '100%', '110%', '120%', '125%', '130%', '140%', '150%'])
  await act(async () => { scaleMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="1.25"]')!.click() })
  expect(interfacePreference.getSnapshot().interfaceScale).toBe(1.25)
  expect(scale.textContent).toContain('125%')

  // A saved non-preset scale still shows its value instead of a blank trigger.
  await act(async () => { interfacePreference.set({ interfaceScale: 0.85 }) })
  expect(scale.textContent).toContain('85%')
  await act(async () => { scale.click() })
  const customScaleMenu = dialog.querySelector<HTMLElement>('[data-testid="interface-scale-menu"]')!
  expect([...customScaleMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toContain('85%')
  await act(async () => { customScaleMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="0.85"]')!.click() })
  expect(interfacePreference.getSnapshot().interfaceScale).toBe(0.85)
  await act(async () => { interfacePreference.set({ interfaceScale: 1 }) })

  await act(async () => { language.click() })
  const languageMenu = dialog.querySelector<HTMLElement>('[data-testid="interface-language-menu"]')!
  expect(languageMenu.closest('[role="dialog"]')).toBe(dialog)
  expect([...languageMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['简体中文', 'English'])
  await act(async () => { languageMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="en"]')!.click() })
  expect(interfacePreference.getSnapshot().locale).toBe('en')
  expect(language.textContent).toContain('English')

  // Sketch layout adds the 画布 (canvas) appearance listbox on the same row style.
  await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' }) })
  const canvas = panel.querySelector<HTMLButtonElement>('[data-testid="sketchCanvas"]')!
  expect(canvas.getAttribute('role')).toBe('combobox')
  expect(canvas.getAttribute('aria-label')).toBe('画布')
  await act(async () => { canvas.click() })
  const canvasMenu = dialog.querySelector<HTMLElement>('[data-testid="sketchCanvas-menu"]')!
  expect([...canvasMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['Sketch 默认', '浅色', '深色'])
  await act(async () => { canvasMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="light"]')!.click() })
  expect(interfacePreference.getSnapshot().sketchCanvas).toBe('light')
})

test('#3455 assistant 类型 / 上游协议 use the dialog-owned in-app listbox without covering 完成', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const editor = makeEditor()
  await mount(<SettingsDialog editor={editor} initialSection="agent" onClose={() => {}} />)
  const dialog = document.querySelector<HTMLElement>('.settings-dialog')!
  const grid = dialog.querySelector<HTMLElement>('.agent-settings-grid')!
  expect(grid.querySelectorAll('select')).toHaveLength(0)

  const kind = grid.querySelector<HTMLButtonElement>('[data-testid="agent-kind"]')!
  expect(kind.getAttribute('role')).toBe('combobox')
  expect(kind.getAttribute('aria-label')).toBe('连接类型')
  expect(kind.textContent).toContain('API')
  const wire = grid.querySelector<HTMLButtonElement>('[data-testid="agent-wire"]')!
  expect(wire.getAttribute('role')).toBe('combobox')
  expect(wire.getAttribute('aria-label')).toBe('上游协议')
  expect(wire.querySelector('.app-select-label')!.textContent).toBe('OpenAI Chat Completions (/chat/completions)')

  await act(async () => { kind.click() })
  const kindMenu = dialog.querySelector<HTMLElement>('[data-testid="agent-kind-menu"]')!
  expect(kindMenu.getAttribute('role')).toBe('listbox')
  expect(kindMenu.className).toContain('app-select-menu')
  expect(kindMenu.closest('[role="dialog"]')).toBe(dialog)
  expect(kindMenu.parentElement).toBe(dialog)
  expect([...kindMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['API', 'Token plan / Coding Plan', 'CC Switch'])
  await act(async () => { kindMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="token_plan"]')!.click() })
  expect(kind.textContent).toContain('Token plan / Coding Plan')

  const finish = [...dialog.querySelectorAll<HTMLButtonElement>('.settings-footer button')]
    .find(button => button.textContent === '完成')!
  expect(finish).toBeDefined()

  // Trigger near the dialog bottom: the listbox flips above the trigger and is
  // clamped inside the viewport instead of spilling over the footer button.
  const rect = { left: 220, top: 680, right: 640, bottom: 710, width: 420, height: 30, x: 220, y: 680, toJSON: () => ({}) } as DOMRect
  wire.getBoundingClientRect = () => rect
  await act(async () => { wire.click() })
  const wireMenu = dialog.querySelector<HTMLElement>('[data-testid="agent-wire-menu"]')!
  expect(wireMenu.getAttribute('role')).toBe('listbox')
  expect(wireMenu.className).toContain('app-select-menu')
  expect(wireMenu.closest('[role="dialog"]')).toBe(dialog)
  expect(wireMenu.contains(finish)).toBe(false)
  const top = Number.parseFloat(wireMenu.style.top)
  const maxHeight = Number.parseFloat(wireMenu.style.maxHeight)
  expect(top).toBeLessThan(rect.top)
  expect(top + maxHeight).toBeLessThanOrEqual(rect.top)
  expect(top + maxHeight).toBeLessThanOrEqual(window.innerHeight - 8)
  const options = [...wireMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => option.textContent)).toEqual([
    'OpenAI Chat Completions (/chat/completions)',
    'OpenAI Responses (/responses)',
    'Anthropic Messages (/v1/messages)',
    'Google Gemini (:streamGenerateContent)',
  ])
  await act(async () => { options.find(option => option.dataset.value === 'anthropic')!.click() })
  expect(dialog.querySelector('[data-testid="agent-wire-menu"]')).toBeNull()
  expect(wire.querySelector('.app-select-label')!.textContent).toBe('Anthropic Messages (/v1/messages)')

  const css = readFileSync(new FileURL('./app-select.css', import.meta.url), 'utf8')
  const menuRule = css.match(/\.app-select-menu\s*\{[^}]*\}/)?.[0] ?? ''
  expect(menuRule).toContain('position: fixed')
  expect(menuRule).toContain('border-radius: 8px')
})

test('#3456 zh-CN preset card hints say 密钥 while English hints keep key wording', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const editor = makeEditor()
  await mount(<AgentSettings editor={editor} initialSection="models" />)
  const hint = (id: string) => host!.querySelector<HTMLElement>(`button[data-preset-id="${id}"] .nomi-preset-hint`)!.textContent
  expect(hint('custom')).toBe('手动填写请求地址和 API 密钥')
  expect(hint('zhipu-coding')).toBe('编程套餐专用密钥 · Anthropic / Coding Chat')
  expect(hint('qwen-coding')).toBe('编程套餐专用密钥 · Anthropic / OpenAI Chat')
  expect(hint('kimi-coding')).toBe('编程套餐专用密钥 · Anthropic 端点')
  expect(hint('minimax-coding')).toBe('编程套餐专用密钥 · Anthropic / Chat')
  expect(hint('volcengine-coding')).toBe('火山方舟编程套餐专用密钥')
  for (const item of host!.querySelectorAll<HTMLElement>('.nomi-preset-hint')) {
    expect(item.textContent).not.toMatch(/\bKey\b/)
  }

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  await flush()
  expect(hint('custom')).toBe('Enter endpoint URL and API key manually')
  expect(hint('zhipu-coding')).toBe('Dedicated key for GLM Coding Plan')
  expect(hint('volcengine-coding')).toBe('Dedicated key for Volcengine Ark Coding Plan')
})
