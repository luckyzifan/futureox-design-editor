// @vitest-environment jsdom
// Issues #3423–#3426 (Linux CPU Electron, zh-CN, Figma + Sketch layouts).
//
// #3423: the docked assistant header carried a text "新对话" button next to
//        four icon buttons (settings, dock/floating, desktop pop-out, close),
//        so at the 240/241px inspector width the four-character「设计助手」title
//        was the only shrinkable item and rendered as「设计…」/「设..」.
// #3424: the Sketch empty-state description split「定向」across two lines
//        because CJK text may break between any two characters.
// #3425: the zh empty state and page-summary copy left English layer types
//        (Frame / Graphic / Section / Stack / Component) and "Token" visible.
// #3426: slash command descriptions were clipped with `text-overflow: ellipsis`
//        inside the composer-width palette instead of wrapping.
//
// jsdom has no layout engine: the geometry checks below use the authored CSS
// declarations plus a conservative per-glyph width budget (same model as the
// #3029/#3030 tests). They are DOM/CSS contracts, not Linux pixel measurements.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { Editor } from './engine'
import { blank, node } from './model'
import type { DesktopBridge } from './desktop'
import { interfacePreference, RIGHT_PANEL_MIN } from './interface-preference'
import { translateProfessional } from './professional-dialog-messages'
import DesignAgentPanel from './design-ai/DesignAgentPanel'
import { AGENT_TASK_GROUPS } from './design-ai/agent-tasks'
import { SLASH_COMMANDS } from './design-ai/slash-commands'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SKETCH_EMPTY_ZH = '用 @ 或「引用选区」插入 画框 / 图形 / 分区 / 层叠 / 组件 图层胶囊，或悬停页面列表里的 AI 做定向修改。'
const SKETCH_EMPTY_EN = 'Reference a Frame, Graphic, Section, Stack, or Component with @ or the selection chip, or hover a page row AI button.'
const FIGMA_EMPTY_ZH = '用一键出图生成一整页，或悬停页面列表里的 AI 做定向修改。'
const PAGE_SUMMARY_ZH = '本地统计当前页的画板、图层、文字与组件（不消耗模型用量）'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

const sheet = postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

/** Top-level rules only; later duplicates win like the browser cascade. */
function declarations(selector: string) {
  const merged: Record<string, string> = {}
  let matched = 0
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (normalize(rule.selector) !== selector) continue
    matched += 1
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  }
  expect(matched, selector).toBeGreaterThan(0)
  return merged
}

function stubDesktop(): DesktopBridge {
  return {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'local' as const,
          label: '本机模式',
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

beforeEach(() => {
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  // Linux desktop build: the separate-window action is present, so the docked
  // header renders all five actions from the issue screenshots.
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      assistantWindow: {
        open: async () => ({ status: 'ok' as const }),
        update: async () => ({ status: 'ok' as const }),
        close: async () => ({ status: 'ok' as const }),
        subscribe: () => () => {},
      },
    },
  })
})

afterEach(async () => {
  await unmountPanel()
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  interfacePreference.reset()
  vi.restoreAllMocks()
})

async function unmountPanel() {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
}

async function mountPanel() {
  const doc = blank('Agent Panel QA')
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = '画板'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <DesignAgentPanel
        editor={editor!}
        desktop={stubDesktop()}
        onClose={() => {}}
        floating={false}
        onToggleFloating={() => {}}
      />,
    )
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function typeInto(value: string) {
  const field = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return field
}

/** Conservative per-glyph width model shared with the #3029/#3030 contracts. */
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

/** Greedy line wrap for `word-break: keep-all; overflow-wrap: anywhere`:
 * lines break at spaces; only an unbreakable run wider than a whole line may
 * break inside itself. */
function wrapLines(text: string, fontSize: number, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  const place = (chunk: string) => {
    const candidate = line ? `${line} ${chunk}` : chunk
    if (textWidth(candidate, fontSize) <= maxWidth) {
      line = candidate
      return
    }
    if (line) lines.push(line)
    line = ''
    if (textWidth(chunk, fontSize) <= maxWidth) {
      line = chunk
      return
    }
    let piece = ''
    for (const character of chunk) {
      if (piece && textWidth(piece + character, fontSize) > maxWidth) {
        lines.push(piece)
        piece = ''
      }
      piece += character
    }
    line = piece
  }
  for (const chunk of text.split(' ')) place(chunk)
  if (line) lines.push(line)
  return lines
}

test('#3423 the header compacts its actions so「设计助手」fits in both layouts', async () => {
  const header = declarations('.design-agent-header')
  expect(header['flex-wrap']).toBe('nowrap')
  expect(header.gap).toBe('3px')
  expect(declarations('.design-agent-header h2')['flex']).toBe('1 1 auto')
  expect(declarations('.design-agent-header h2')['font-size']).toBe('12.5px')
  expect(declarations('.nomi-header-icon-btn').padding).toBe('3px 5px')

  for (const uiMode of ['sketch', 'figma'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    await mountPanel()

    const headerElement = document.querySelector<HTMLElement>('.design-agent-header')!
    expect(headerElement.querySelector('.design-agent-title-text')?.textContent).toBe('设计助手')

    // Settings, dock/floating, desktop pop-out, new chat, close.
    const actions = [...headerElement.querySelectorAll<HTMLButtonElement>('button')]
    expect(actions, uiMode).toHaveLength(5)
    const newChat = headerElement.querySelector<HTMLButtonElement>('button[aria-label="新对话"]')!
    expect(newChat).toBeTruthy()
    expect(newChat.classList.contains('nomi-header-icon-btn')).toBe(true)
    expect(newChat.querySelector('svg')).toBeTruthy()
    expect(newChat.getAttribute('title')).toBe('新对话')
    expect(newChat.textContent).toBe('新对话')

    // Budget at the narrowest allowed inspector (240px), conservative glyphs:
    // sparkle 14 + h2 gap 5 + 4 CJK glyphs at 12.5px = 69px title;
    // 5 icon buttons x (13 icon + 2x5 padding + 2x1 border) = 125px;
    // 5 flex gaps x 3px = 15px; header padding 8px x 2 = 16px.
    const titleWidth = 14 + 5 + textWidth('设计助手', 12.5)
    const buttonWidth = 13 + 2 * 5 + 2 * 1
    const content = titleWidth + 5 * buttonWidth + 5 * 3
    const total = content + 2 * 8
    expect(total, `${uiMode} header budget`).toBeLessThanOrEqual(RIGHT_PANEL_MIN)
    expect(RIGHT_PANEL_MIN - total, `${uiMode} slack`).toBeGreaterThanOrEqual(10)

    await unmountPanel()
  }
})

test('#3424 the empty-state copy keeps CJK words together and English wraps at spaces', async () => {
  const empty = declarations('.design-agent-empty')
  expect(empty['word-break']).toBe('keep-all')
  expect(empty['overflow-wrap']).toBe('anywhere')

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  await mountPanel()
  const copy = document.querySelector('.design-agent-empty > p')!.textContent!
  expect(copy).toBe(SKETCH_EMPTY_ZH)

  // Narrowest inspector 240px minus the 12px log padding and 12px empty-state
  // padding on both sides leaves 192px for the description at 12px text.
  const lines = wrapLines(copy, 12, 192)
  expect(lines.length).toBeGreaterThan(1)
  expect(lines.some(line => line.includes('定向修改。'))).toBe(true)
  for (let index = 1; index < lines.length; index += 1) {
    expect(lines[index - 1].endsWith('定') && lines[index].startsWith('向'), `${lines[index - 1]} | ${lines[index]}`).toBe(false)
  }
  // Every wrapped line is a sequence of whole space-delimited words.
  expect(lines.join(' ')).toBe(copy)
  for (const line of lines) expect(textWidth(line, 12)).toBeLessThanOrEqual(192)

  // English copy still wraps at its spaces (keep-all only changes CJK breaks).
  const english = wrapLines(SKETCH_EMPTY_EN, 12, 192)
  expect(english.length).toBeGreaterThan(1)
  expect(english.join(' ')).toBe(SKETCH_EMPTY_EN)
  for (const line of english) expect(textWidth(line, 12)).toBeLessThanOrEqual(192)
})

test('#3425 zh empty state and page summary use Chinese layer kinds and no "Token"', async () => {
  // #3425 Sketch layout: Chinese layer kinds replace the English type names.
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  await mountPanel()
  const sketchEmpty = document.querySelector('.design-agent-empty')!
  const sketchCopy = sketchEmpty.querySelector('p')!.textContent!
  expect(sketchCopy).toBe(SKETCH_EMPTY_ZH)
  expect(sketchCopy).toContain('画框 / 图形 / 分区 / 层叠 / 组件')
  expect(sketchCopy).not.toMatch(/\b(Frame|Graphic|Section|Stack|Component|Token)\b/)
  expect(document.querySelector('.design-agent-panel')!.textContent).not.toMatch(/\b(Frame|Graphic|Section|Stack|Component|Token)\b/)

  // Page summary task copy (the「页面摘要」row shown in both layouts).
  const summarize = AGENT_TASK_GROUPS.find(group => group.id === 'tidy')!.tasks.find(task => task.id === 'summarize-page')!
  expect(summarize.detail).toBe(PAGE_SUMMARY_ZH)
  expect(summarize.detailEn).toBe('Local page inventory: frames, layers, text and components (zero tokens)')
  const row = document.querySelector<HTMLElement>('[data-task="summarize-page"]')!
  expect(row.querySelector('small')?.textContent).toBe(PAGE_SUMMARY_ZH)
  expect(document.querySelector('.design-agent-empty')!.textContent).not.toMatch(/\bToken\b/)

  // #3425 slash palette copy is visible in the same panel and stays Chinese.
  await typeInto('/')
  const descriptions = [...document.body.querySelectorAll('.nomi-slash-desc')].map(node => node.textContent || '')
  expect(descriptions).toHaveLength(SLASH_COMMANDS.length)
  expect(descriptions.join('\n')).not.toMatch(/\bToken\b/)
  expect(descriptions.find(text => text.includes('当前画布、选区'))).toBe('查看当前画布、选区、MCP 工具数与本会话用量')
  expect(descriptions.find(text => text.includes('本地汇总当前页'))).toBe('本地汇总当前页的画板、图层、文字、组件与变量（不消耗模型用量）')
  expect(descriptions.find(text => text.includes('查看本地用量'))).toBe('查看本地用量、缓存命中率、估算费用、Coding Plan 与脱敏统计')
  expect(descriptions.find(text => text.includes('WCAG'))).toContain('（零用量）')
  expect(descriptions.find(text => text.includes('立即压缩'))).toBe('立即压缩当前对话历史上下文，释放上下文窗口')

  // Running /help shows the localized system card instead of leaving "Token".
  await typeInto('/help')
  const submit = [...document.querySelectorAll('button')].find(button => button.textContent === '发送') as HTMLButtonElement
  await act(async () => { submit.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
  const log = document.querySelector('.design-agent-log')!.textContent || ''
  expect(log).toContain('斜杠命令（本地执行，不消耗模型用量）')
  expect(log).not.toMatch(/\bToken\b/)

  // English presentation stays intact through the English catalog and field
  // pairs rather than showing the new Chinese copy.
  expect(translateProfessional(SKETCH_EMPTY_ZH, 'en')).toBe(SKETCH_EMPTY_EN)
  expect(translateProfessional('新对话', 'en')).toBe('New chat')
  expect(SLASH_COMMANDS.find(command => command.name === 'page')!.descriptionEn).toBe('Summarize the active page locally: frames, layers, text, components and variables')
  expect(SLASH_COMMANDS.find(command => command.name === 'context')!.descriptionEn).toBe('Show canvas target, selection, active MCP tools, and token usage')

  await unmountPanel()

  // #3425 Figma layout: the one-click empty state stays Chinese and clean.
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await mountPanel()
  expect(document.querySelector('.design-agent-empty > p')!.textContent).toBe(FIGMA_EMPTY_ZH)
  expect(document.querySelector('.design-agent-panel')!.textContent).not.toMatch(/\b(Frame|Graphic|Section|Stack|Component|Token)\b/)
  expect(document.querySelector('[data-task="summarize-page"] small')?.textContent).toBe(PAGE_SUMMARY_ZH)

  await unmountPanel()

  // English Sketch layout keeps the English sentence (no CJK leak in the copy).
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  await mountPanel()
  expect(document.querySelector('.design-agent-empty > p')!.textContent).toBe(SKETCH_EMPTY_EN)
  expect(document.querySelector('.design-agent-empty > p')!.textContent).not.toMatch(/[\u4e00-\u9fff]/)
})

test('#3426 slash command descriptions wrap fully instead of ending in an ellipsis', async () => {
  const desc = declarations('.nomi-slash-desc')
  expect(desc['white-space']).toBe('normal')
  expect(desc['overflow-wrap']).toBe('anywhere')
  expect(desc.flex).toBe('1 1 auto')
  expect(desc['min-width']).toBe('0')
  expect(desc.overflow).toBeUndefined()
  expect(desc['text-overflow']).toBeUndefined()
  expect(declarations('.nomi-slash-item')['align-items']).toBe('flex-start')
  expect(declarations('.nomi-slash-cmd')['line-height']).toBe('1.45')

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await mountPanel()
  await typeInto('/')
  const palette = document.body.querySelector<HTMLDivElement>('.nomi-slash-palette')
  expect(palette).not.toBeNull()
  const rows = [...palette!.querySelectorAll<HTMLButtonElement>('.nomi-slash-item')]
  expect(rows).toHaveLength(SLASH_COMMANDS.length)
  for (const [index, command] of SLASH_COMMANDS.entries()) {
    expect(rows[index].querySelector('.nomi-slash-cmd')?.textContent).toBe(`/${command.name}`)
    // The whole description is rendered; no CSS-only truncation affordance
    // depends on hiding text with an ellipsis.
    expect(rows[index].querySelector('.nomi-slash-desc')?.textContent).toBe(command.description)
  }
  expect(palette!.textContent).not.toContain('…')
  expect(rows[0].querySelector('.nomi-slash-desc')?.textContent).toBe('查看内置 Design MCP（147 工具）、已解锁工具组与外部 MCP 服务器')
})
