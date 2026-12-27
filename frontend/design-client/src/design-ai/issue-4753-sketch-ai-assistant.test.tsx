// @vitest-environment jsdom
// Issue #4753 (Sketch AI assistant):
// 1. local-rules mode must refuse semantic selection AI actions (rename/rewrite/
//    translate/prototype) truthfully and guide model configuration instead of
//    sending a prompt that echoes the design-only refusal or touching the network;
// 2. the 262px docked panel must compact top/bottom chrome so the conversation
//    viewport keeps at least half the panel, and chip/slash rows stay whole;
// 3. Chinese chrome localizes @ mention and /page layer kinds (rectangle/text/frame).
//
// jsdom has no layout engine: the layout checks below are DOM/CSS contracts
// parsed from design-agent.css, not Electron pixel measurements.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import CanvasContextMenu from '../CanvasContextMenu'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import DesignAgentPanel from './DesignAgentPanel'
import { DesignAgentDock } from './DesignAgentDock'
import { getAgentDock, resetAgentDockForTests } from './design-agent-dock'
import { pageSummaryCard, summarizePage } from './agent-tasks'
import { layerKindBadge, listMentionableLayers, localizedLayerKind } from './layer-references'
import { selectionAiLocalBlockedMessage } from './selection-ai-actions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

const sheet = postcss.parse(readFileSync(new FileURL('./design-agent.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

function declarations(selector: string) {
  const merged: Record<string, string> = {}
  let matches = 0
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (normalize(rule.selector) !== selector) continue
    matches += 1
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  }
  expect(matches, selector).toBeGreaterThan(0)
  return merged
}

function containerDeclarations(maxWidth: string) {
  const atRule = sheet.nodes.find((node): node is postcss.AtRule =>
    node.type === 'atrule' && node.name === 'container' && node.params.includes(maxWidth))
  expect(atRule, `@container ${maxWidth}`).toBeDefined()
  const rules = new Map<string, Record<string, string>>()
  atRule!.walkRules(rule => {
    const key = normalize(rule.selector)
    const merged = rules.get(key) ?? {}
    rule.walkDecls(decl => { merged[decl.prop] = decl.value })
    rules.set(key, merged)
  })
  return rules
}

function localDesktop(turns: Array<Record<string, unknown>>, mode: 'local' | 'configured' = 'local'): DesktopBridge {
  return {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        if (mode === 'local') {
          return {
            status: 'ok' as const,
            mode: 'local' as const,
            label: '本机模式',
            providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
          }
        }
        return {
          status: 'ok' as const,
          mode: 'configured' as const,
          label: '测试模型',
          providers: [{ id: 'api-test', name: '测试模型', kind: 'api', model: 'model-a', base_url: 'http://127.0.0.1:9/v1', active: true, has_secret: true }],
        }
      },
      async turn(body: unknown) {
        turns.push(body as Record<string, unknown>)
        return {
          status: 'ok' as const,
          turn: {
            sessionId: 's', skills: ['detail-adjust'], assistant: 'api', summary: '已重命名',
            mutationId: 'mut', targetPageId: editor!.state.page, operations: [],
            items: [
              { type: 'UserMessage', id: 'u1', text: String((body as { message?: string }).message || '') },
              { type: 'AgentMessage', id: 'a1', text: '已重命名', phase: 'Final' },
            ],
          },
        }
      },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

function sketchRectangle(): Editor {
  const doc = blank('Sketch AI')
  doc.pages[0].name = '页面 1'
  const rect = node('rectangle', 40, 60, 120, 80)
  rect.name = '矩形'
  const text = node('text', 40, 160, 160, 24)
  text.name = '说明文字'
  text.text = 'Hello'
  doc.nodes[rect.id] = rect
  doc.nodes[text.id] = text
  doc.pages[0].children = [rect.id, text.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  return editor
}

async function flush() {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
  })
}

async function mount(element: ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(element) })
  await flush()
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  window.localStorage.clear()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  resetAgentDockForTests()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  editor?.dispose()
  editor = undefined
  resetAgentDockForTests()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

test('#4753 local-mode right-click AI rename refuses truthfully, opens no gateway/network, and guides model setup', async () => {
  const editor = sketchRectangle()
  const turns: Array<Record<string, unknown>> = []
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = (async () => {
    fetchCalls += 1
    throw new Error('local mode must not use the network')
  }) as typeof fetch
  try {
    await mount(
      <>
        <CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />
        <DesignAgentDock editor={editor} desktop={localDesktop(turns)} />
      </>,
    )
    const more = document.querySelector<HTMLButtonElement>('[data-menu-group="more"]')
    expect(more).not.toBeNull()
    await act(async () => { more!.click() })
    const rename = document.querySelector<HTMLButtonElement>('.canvas-context-submenu [data-menu-command="ai-rename-layers"]')
    expect(rename).not.toBeNull()
    expect(rename!.disabled).toBe(false)
    await act(async () => {
      rename!.click()
      await Promise.resolve()
    })
    await flush()
    expect(getAgentDock().open).toBe(true)
    const alert = document.querySelector('.design-agent-failure[role="alert"]')
    expect(alert?.textContent).toContain('需先在设计助手设置中配置模型连接')
    expect(alert?.textContent).not.toContain('这只讨论设计，不写代码')
    expect(document.body.textContent).not.toContain('这只讨论设计，不写代码')
    expect(document.querySelector('.design-agent-row.is-user')).toBeNull()
    expect(turns).toHaveLength(0)
    expect(fetchCalls).toBe(0)
    const setup = [...document.querySelectorAll('button')].find(item => item.textContent === '配置模型连接')
    expect(setup).toBeTruthy()
    await act(async () => { setup!.click() })
    expect(document.querySelector('.nomi-settings-modal')).not.toBeNull()
    expect(selectionAiLocalBlockedMessage('rename-layers', 'zh-CN')).toContain('需先在设计助手设置中配置模型连接')
    expect(selectionAiLocalBlockedMessage('rename-layers', 'en')).toContain('configured model connection')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('#4753 a configured connection still dispatches the selection action prompt, while local mode blocks it', async () => {
  const editor = sketchRectangle()
  const turns: Array<Record<string, unknown>> = []
  await mount(<DesignAgentPanel editor={editor} desktop={localDesktop(turns, 'configured')} onClose={() => {}} initial={{
    pageId: editor.state.page,
    prompt: '用 AI 重命名 「矩形」：只修改图层名称',
    send: true,
    selectionAction: 'rename-layers',
  }} />)
  await flush()
  expect(turns).toHaveLength(1)
  expect(String(turns[0].message)).toContain('重命名')
  expect(String(turns[0].message)).toContain('矩形')
  expect(document.querySelector('.design-agent-row.is-user')).not.toBeNull()

  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  editor.select([editor.state.selection[0]])
  await mount(<DesignAgentPanel editor={editor} desktop={localDesktop(turns, 'local')} onClose={() => {}} initial={{
    pageId: editor.state.page,
    prompt: '用 AI 重命名 「矩形」：只修改图层名称',
    send: true,
    selectionAction: 'rename-layers',
  }} />)
  await flush()
  expect(turns).toHaveLength(1)
  expect(document.querySelector('.design-agent-failure[role="alert"]')?.textContent).toContain('需先在设计助手设置中配置模型连接')
})

test('#4753 262px dock layout CSS compacts chrome, guarantees 50% conversation area, and aligns chip/slash rows', () => {
  const panel = declarations('.design-agent-panel')
  expect(panel['container-type']).toBe('inline-size')
  expect(panel['container-name']).toBe('design-agent')

  const chipBar = declarations('.nomi-context-pill-bar')
  expect(chipBar['box-sizing']).toBe('border-box')
  expect(chipBar['padding']).toBe('4px 8px 0')
  expect(chipBar['max-height']).toBe('44px')
  expect(chipBar['overflow-y']).toBe('auto')
  expect(chipBar['scroll-snap-type']).toBe('y proximity')
  const chip = declarations('.nomi-layer-pill')
  const chipHeight = Number.parseFloat(chip.height)
  expect(chipHeight).toBe(18)
  // 4px padding + 2 * 18px rows + 4px gap = 44px: exactly two whole rows.
  expect(4 + 2 * chipHeight + 4).toBe(Number.parseFloat(chipBar['max-height']))

  const palette = declarations('.nomi-slash-palette')
  expect(palette['max-height']).toBe('260px')
  expect(palette['overflow-y']).toBe('auto')
  expect(palette['scroll-snap-type']).toBe('y proximity')
  expect(palette['scroll-padding-block']).toBe('6px')
  const slashItem = declarations('.nomi-slash-item')
  expect(slashItem.flex).toBe('none')
  expect(slashItem['scroll-snap-align']).toBe('start')

  const narrow = containerDeclarations('max-width: 300px')
  expect(narrow.get('.design-agent-compare')?.display).toBe('none')
  const mode = narrow.get('.design-agent-mode')
  expect(mode?.['font-size']).toBe('10px')
  expect(mode?.['-webkit-line-clamp']).toBe('2')
  const logWrap = narrow.get('.nomi-log-wrap')
  expect(logWrap?.['min-height']).toBe('50%')
  expect(logWrap?.flex).toContain('50%')
  const composer = narrow.get('.design-agent-composer')
  expect(Number.parseFloat(composer?.['max-height'] ?? '')).toBeLessThanOrEqual(32)
  const contextBar = narrow.get('.nomi-context-pill-bar')
  expect(contextBar?.['flex-wrap']).toBe('nowrap')
  expect(contextBar?.['max-height']).toBe('none')
  expect(contextBar?.['overflow-x']).toBe('auto')
  expect(contextBar?.['overflow-y']).toBe('hidden')
  const toolbar = narrow.get('.nomi-composer-left')
  expect(toolbar?.['flex-wrap']).toBe('nowrap')
  expect(toolbar?.['overflow-x']).toBe('auto')
})

test('#4753 narrow panel renders all six selected-layer chips and all slash commands as whole rows', async () => {
  const editor = sketchRectangle()
  const ids = [editor.state.selection[0]]
  for (let index = 1; index < 6; index += 1) {
    const layer = node('rectangle', index * 8, 0, 20, 20)
    layer.name = `图层 ${index + 1}`
    editor.change('add layer', draft => {
      draft.nodes[layer.id] = layer
      draft.pages[0].children.push(layer.id)
    })
    ids.push(layer.id)
  }
  editor.select(ids)
  await mount(<DesignAgentPanel editor={editor} desktop={localDesktop([])} onClose={() => {}} />)
  const chips = document.querySelectorAll('.nomi-context-pill-bar .nomi-layer-pill')
  expect(chips).toHaveLength(6)
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计对话"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '/')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
  const palette = document.body.querySelector('.nomi-slash-palette')
  expect(palette).not.toBeNull()
  expect(palette!.querySelectorAll('.nomi-slash-item').length).toBeGreaterThan(10)
  expect(palette!.textContent).toContain('/screenshot')
})

test('#4753 Chinese Sketch UI localizes @ mention and /page layer kinds', async () => {
  const editor = sketchRectangle()
  const rectId = editor.state.selection[0]
  const textId = Object.values(editor.state.doc.nodes).find(item => item.kind === 'text')!.id
  editor.select([rectId, textId])
  const summary = summarizePage(editor.state.doc, editor.state.page)
  const zhCard = pageSummaryCard(summary, 'zh')
  const zhText = JSON.stringify(zhCard)
  expect(zhText).toContain('矩形 ×1')
  expect(zhText).toContain('文字 ×1')
  expect(zhText).not.toMatch(/\b(rectangle|text)\b/i)
  const zhBadges = zhCard.items.map(item => 'badge' in item ? item.badge : undefined)
  expect(zhBadges).toContain('矩形')
  expect(zhBadges).toContain('文字')
  const enCard = pageSummaryCard(summary, 'en')
  const enBadges = enCard.items.map(item => 'badge' in item ? item.badge : undefined)
  expect(enBadges).toContain('rectangle')

  const rectNode = editor.state.doc.nodes[rectId]
  const textNode = editor.state.doc.nodes[textId]
  expect(layerKindBadge(rectNode, 'sketch', 'zh-CN')).toBe('矩形')
  expect(layerKindBadge(textNode, 'sketch', 'zh-CN')).toBe('文字')
  expect(localizedLayerKind('frame', 'zh-CN')).toBe('画框')
  const mentionedZh = listMentionableLayers(editor.state.doc, editor.state.page, editor.state.selection, '', 'sketch', 14, 'zh-CN')
  expect(mentionedZh.some(item => item.kindLabel === '矩形')).toBe(true)
  expect(mentionedZh.some(item => item.kindLabel === '文字')).toBe(true)
  expect(mentionedZh.every(item => !['Rectangle', 'Text'].includes(item.kindLabel))).toBe(true)

  await mount(<DesignAgentPanel editor={editor} desktop={localDesktop([])} onClose={() => {}} />)
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计对话"]')!
  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value)
      textarea.setSelectionRange(value.length, value.length)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
  }
  await type('@')
  const mentionDescs = [...document.querySelectorAll('.nomi-layer-mention-palette .nomi-slash-desc')].map(item => item.textContent || '')
  expect(mentionDescs.some(text => text.includes('矩形') && text.includes('已选'))).toBe(true)
  expect(mentionDescs.some(text => text.includes('文字') && text.includes('已选'))).toBe(true)
  expect(mentionDescs.join(' ')).not.toMatch(/\b(Rectangle|Text)\b/)

  await type('/page')
  const send = [...document.querySelectorAll<HTMLButtonElement>('.nomi-composer-right button')].find(item => item.textContent === '发送')!
  await act(async () => { send.click() })
  await flush()
  const card = document.querySelector('.nomi-sys-card')
  expect(card).not.toBeNull()
  expect(card!.textContent).toContain('矩形 ×1')
  expect(card!.textContent).toContain('文字 ×1')
  expect(card!.textContent).not.toMatch(/\b(rectangle|text)\b/i)
})
