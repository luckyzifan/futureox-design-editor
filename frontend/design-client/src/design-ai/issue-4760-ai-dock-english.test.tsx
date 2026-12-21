// @vitest-environment jsdom
// Issue #4760: the 240px right-docked AI panel must keep the composer, Send
// button and model picker inside the panel, and English mode must not leak
// Chinese runtime copy for /mcp, /mode, plan previews, local-rule replies,
// selection context separators, or message action labels.
//
// jsdom has no layout engine: layout checks below assert the authored CSS/DOM
// contracts, not Chromium pixel geometry.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import DesignAgentPanel from './DesignAgentPanel'
import { summarizeAgentOperations } from './apply-operations'
import {
  mcpStatusCard,
  permissionModeCurrentCard,
  permissionModeSwitchedCard,
  planModePreviewText,
  queuedSelectionLabel,
  selectionContextText,
  translateAgentRuntimeText,
} from './agent-runtime-i18n'
import { translateAgent } from './agent-english'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CJK = /[\u3400-\u9fff]/
const sheet = postcss.parse(readFileSync(new FileURL('./design-agent.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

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

function containerDeclarations(maxWidth: string) {
  const atRule = sheet.nodes.find((node): node is postcss.AtRule =>
    node.type === 'atrule' && node.name === 'container' && node.params.includes(maxWidth))
  expect(atRule, `@container ${maxWidth}`).toBeDefined()
  const rules = new Map<string, Record<string, string>>()
  atRule!.walkRules(rule => {
    for (const selector of rule.selector.split(',')) {
      const key = normalize(selector)
      const merged = rules.get(key) ?? {}
      rule.walkDecls(decl => { merged[decl.prop] = decl.value })
      rules.set(key, merged)
    }
  })
  return rules
}

let root: Root | undefined
let hostElement: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  hostElement?.remove()
  hostElement = undefined
  document.body.innerHTML = ''
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function seedEditor() {
  const doc = blank('QA')
  doc.pages[0].name = 'Overview'
  const names = ['RedHero', 'GreenTarget', 'OpenText', 'ExtraLayer']
  const ids: string[] = []
  for (const [index, name] of names.entries()) {
    const shape = node('frame', index * 20, 0, 120, 80)
    shape.name = name
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
    ids.push(shape.id)
  }
  editor = new Editor(doc)
  editor.select(ids)
  return { editor, ids }
}

function host(turn: (body: Record<string, unknown>) => unknown): DesktopBridge {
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
      async turn(body: unknown) { return { status: 'ok' as const, turn: turn(body as Record<string, unknown>) } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

async function mount(element: ReactNode) {
  hostElement = document.createElement('div')
  document.body.append(hostElement)
  root = createRoot(hostElement)
  await act(async () => { root!.render(element) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function typeInto(value: string) {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Design chat"], textarea[aria-label="设计对话"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return field
}

async function click(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).toBeTruthy()
  await act(async () => { button!.click() })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

test('#4760 runtime copy tables localize /mcp, /mode, plan summaries, replies and separators in both locales', () => {
  const mcpInput = {
    activeToolCount: 3,
    totalToolCount: 147,
    designApiCount: 147,
    unlockedGroups: ['layout', 'tokens'],
    externalServers: [
      { name: 'local-mcp', connected: true, tools: [{ name: 'one' }, { name: 'two' }], trustLevel: 'ask' },
      { name: 'offline-mcp', connected: false, tools: [], trustLevel: 'auto' },
    ],
    sketchMode: false,
  }
  const enMcp = mcpStatusCard(mcpInput, 'en')
  const zhMcp = mcpStatusCard(mcpInput, 'zh-CN')
  expect(JSON.stringify(enMcp)).not.toMatch(CJK)
  expect(enMcp.title).toBe('MCP tools and servers')
  expect(enMcp.items?.find(item => item.label === 'futureox-local-knowledge')?.badge).toBe('Memory & knowledge base')
  expect(enMcp.items?.find(item => item.label === 'futureox-figma-mcp')?.badge).toBe('Built-in read-only / screenshot / audit')
  expect(enMcp.items?.find(item => item.label === 'local-mcp')).toMatchObject({ badge: 'Connected · 2 tools', detail: 'Trust level: ask' })
  expect(enMcp.items?.find(item => item.label === 'offline-mcp')).toMatchObject({ badge: 'Not connected', detail: 'Trust level: auto' })
  expect(zhMcp.title).toBe('MCP 工具与服务器状态')
  expect(zhMcp.items?.find(item => item.label === 'futureox-local-knowledge')?.badge).toBe('记忆与知识库')
  expect(zhMcp.items?.find(item => item.label === 'local-mcp')).toMatchObject({ badge: '已连接 · 2 工具', detail: '信任级别：ask' })

  const enSwitched = permissionModeSwitchedCard('plan', 'en')
  const zhSwitched = permissionModeSwitchedCard('plan', 'zh-CN')
  expect(enSwitched).toEqual({ title: 'Permission mode switched to: Plan', subtitle: 'Read and analyze only; no canvas edits' })
  expect(zhSwitched).toEqual({ title: '权限模式已切换为：规划', subtitle: '仅读取分析，不修改画布' })
  const enCurrent = permissionModeCurrentCard('auto', 'en')
  const zhCurrent = permissionModeCurrentCard('auto', 'zh-CN')
  expect(JSON.stringify(enCurrent)).not.toMatch(CJK)
  expect(enCurrent.items?.find(item => item.label === '/mode auto')).toMatchObject({ badge: 'Current', detail: 'Auto read/write canvas with single-step undo' })
  expect(zhCurrent.title).toBe('当前权限模式：自动')
  expect(zhCurrent.items?.find(item => item.label === '/mode auto')?.badge).toBe('当前')

  expect(planModePreviewText(['“RedHero” corner radius set to 20'], 'en')).toBe(
    'Plan mode (read-only, no canvas changes):\n· “RedHero” corner radius set to 20',
  )
  expect(planModePreviewText(['「RedHero」 圆角改为 20'], 'zh-CN')).toBe(
    '规划模式（只读，画布没有写入）：\n· 「RedHero」 圆角改为 20',
  )

  const { editor: localEditor, ids } = seedEditor()
  const operations = [{ method: 'node.patch', params: { ids: [ids[0]], patch: { radii: { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20 } } } }]
  const enSummary = summarizeAgentOperations(localEditor, operations, 20, 'en')
  const zhSummary = summarizeAgentOperations(localEditor, operations)
  expect(enSummary).toEqual(['“RedHero” corner radius set to 20'])
  expect(enSummary.join(' ')).not.toMatch(CJK)
  expect(zhSummary).toEqual(['「RedHero」 圆角改为 20'])

  const enSelection = selectionContextText(['RedHero', 'GreenTarget', 'OpenText', 'ExtraLayer'], 4, undefined, 'en')
  expect(enSelection).toContain('Selection: RedHero, GreenTarget, OpenText +1')
  expect(enSelection).not.toContain('、')
  const zhSelection = selectionContextText(['RedHero', 'GreenTarget', 'OpenText', 'ExtraLayer'], 4, undefined, 'zh-CN')
  expect(zhSelection).toContain('当前选区：RedHero、GreenTarget、OpenText 等 4 个图层')
  expect(queuedSelectionLabel(['RedHero', 'GreenTarget', 'OpenText'], 'en')).toBe('RedHero, GreenTarget +1')
  expect(queuedSelectionLabel(['RedHero', 'GreenTarget', 'OpenText'], 'zh-CN')).toBe('RedHero、GreenTarget +1')
  expect(selectionContextText([], 0, 'Overview', 'en')).toBe('No layer selected — questions use the current page “Overview”.')

  const reply = '「RedHero」：没有更具体的句子，先把画板圆角调到 20'
  const translatedReply = translateAgentRuntimeText(reply, 'en')
  expect(translatedReply).toBe('“RedHero”: No more specific instruction; set the frame corner radius to 20 first')
  expect(translatedReply).not.toMatch(CJK)
  expect(translateAgentRuntimeText(reply, 'zh-CN')).toBe(reply)
  expect(translateAgent('正在修改「RedHero」：没有更具体的句子，先把画板圆角调到 20', 'en')).not.toMatch(CJK)
  expect(translateAgentRuntimeText('正在修改「RedHero」：没有更具体的句子，先把画板圆角调到 20', 'en')).toBe(
    'Editing “RedHero”: No more specific instruction; set the frame corner radius to 20 first',
  )
})

test('#4760 narrow dock CSS keeps the panel clipped, compacts the header, and splits the composer toolbar', () => {
  const panel = declarations('.design-agent-panel')
  expect(panel.height).toBe('100%')
  expect(panel.overflow).toBe('hidden')
  expect(panel['container-type']).toBe('inline-size')
  expect(panel['container-name']).toBe('design-agent')

  const badge = declarations('.nomi-sys-badge')
  expect(badge['white-space']).toBe('nowrap')
  expect(badge.flex).toBe('0 0 auto')
  const sysRow = declarations('.nomi-sys-list li')
  expect(sysRow['align-items']).toBe('flex-start')
  expect(declarations('.nomi-sys-list li > div')['min-width']).toBe('0')

  const narrow = containerDeclarations('max-width: 300px')
  const header = narrow.get('.design-agent-header')
  expect(header?.gap).toBe('1px')
  expect(header?.padding).toBe('3px 4px')
  expect(header?.overflow).toBe('hidden')
  expect(narrow.get('.design-agent-header h2')?.['font-size']).toBe('11px')
  expect(narrow.get('.design-agent-header button')?.padding).toBe('1px 3px')

  const bar = narrow.get('.nomi-composer-bar')
  expect(bar?.['flex-wrap']).toBe('wrap')
  const left = narrow.get('.nomi-composer-left')
  expect(left?.['flex-wrap']).toBe('nowrap')
  expect(left?.['flex']).toBe('1 0 100%')
  expect(left?.['order']).toBe('1')
  expect(left?.['overflow-y']).toBe('hidden')
  expect(left?.['overflow-x']).toBe('auto')
  const right = narrow.get('.nomi-composer-right')
  expect(right?.['flex']).toBe('1 0 100%')
  expect(right?.['order']).toBe('2')
  expect(right?.['min-width']).toBe('0')
  expect(narrow.get('.nomi-composer-right .nomi-model-picker')?.flex).toBe('1 1 0')
  expect(narrow.get('.nomi-composer-right .nomi-model-trigger')?.width).toBe('100%')
  expect(Number.parseFloat(narrow.get('.design-agent-composer')?.['max-height'] ?? '')).toBeLessThanOrEqual(32)
  expect(narrow.get('.nomi-sys-badge')?.['white-space']).toBe('nowrap')
  expect(narrow.get('.nomi-log-wrap')?.['min-height']).toBe('50%')
})

test('#4760 English panel sends /mode plan and shows localized cards, plan preview, reply, selection and row actions', async () => {
  const { editor: localEditor, ids } = seedEditor()
  const operations = [{ method: 'node.patch', params: { ids: [ids[0]], patch: { radii: { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20 } } } }]
  await mount(<DesignAgentPanel
    editor={localEditor}
    desktop={host(body => ({
      sessionId: 's',
      skills: ['detail-adjust'],
      assistant: 'local-rules',
      summary: '“RedHero”: No more specific instruction; set the frame corner radius to 20 first',
      mutationId: 'm',
      targetPageId: localEditor.state.page,
      operations,
      items: [
        { type: 'UserMessage', id: 'u', text: String(body.message || '') },
        { type: 'AgentMessage', id: 'a', text: '「RedHero」：没有更具体的句子，先把画板圆角调到 20', phase: 'Final' },
      ],
    }))}
    onClose={() => {}}
  />)

  // Model picker and Send live in the dedicated right composer row, not the
  // horizontally scrollable tool strip.
  expect(document.querySelector('.nomi-composer-right .nomi-model-trigger')).not.toBeNull()
  expect(document.querySelector('.nomi-composer-left .nomi-model-trigger')).toBeNull()
  expect(document.querySelector('.nomi-composer-right .nomi-send-btn')).not.toBeNull()

  const context = document.querySelector('.design-agent-context')
  expect(context?.textContent).toContain('Selection: RedHero, GreenTarget, OpenText +1')
  expect(context?.textContent).not.toContain('、')

  await typeInto('/mcp')
  await click('.nomi-composer-right .nomi-send-btn')
  const mcpCard = document.querySelector('.nomi-sys-card')!
  expect(mcpCard.textContent).toContain('MCP tools and servers')
  expect(mcpCard.textContent).toContain('Memory & knowledge base')
  expect(mcpCard.textContent).not.toMatch(CJK)

  await typeInto('/mode plan')
  await click('.nomi-composer-right .nomi-send-btn')
  const cards = [...document.querySelectorAll('.nomi-sys-card')]
  const modeCard = cards.at(-1)!
  expect(modeCard.textContent).toContain('Permission mode switched to: Plan')
  expect(modeCard.textContent).toContain('Read and analyze only; no canvas edits')
  expect(modeCard.textContent).not.toMatch(CJK)
  expect([...document.querySelectorAll('.nomi-composer-left button')].some(button => button.textContent === 'Plan')).toBe(true)

  await typeInto('Make RedHero blue')
  await click('.nomi-composer-right .nomi-send-btn')

  const planBox = document.querySelector('.nomi-plan-box')
  expect(planBox?.textContent).toContain('Plan mode (read-only, no canvas changes):')
  expect(planBox?.textContent).toContain('“RedHero” corner radius set to 20')
  expect(planBox?.textContent).not.toMatch(CJK)
  const agentRow = document.querySelector('.design-agent-row.is-agent')
  expect(agentRow?.textContent).toContain('No more specific instruction')
  expect(agentRow?.textContent).not.toMatch(CJK)
  expect(localEditor.state.doc.nodes[ids[0]].radii).toEqual([0, 0, 0, 0])

  const edit = document.querySelector<HTMLButtonElement>('.nomi-user-bubble')!.closest('.design-agent-row')!.querySelector<HTMLButtonElement>('.nomi-row-act-btn')!
  expect(edit.title).toBe('Edit and resend')
  expect(edit.getAttribute('aria-label')).toBe('Edit and resend')
  for (const button of document.querySelectorAll<HTMLButtonElement>('.nomi-row-act-btn')) {
    expect(button.title).not.toMatch(CJK)
    expect(button.getAttribute('aria-label') || '').not.toMatch(CJK)
  }
})

test('#4760 Chinese locale keeps /mode plan, plan preview and message action copy unchanged', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { editor: localEditor, ids } = seedEditor()
  const operations = [{ method: 'node.patch', params: { ids: [ids[0]], patch: { radii: { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20 } } } }]
  await mount(<DesignAgentPanel
    editor={localEditor}
    desktop={host(body => ({
      sessionId: 's',
      skills: ['detail-adjust'],
      assistant: 'local-rules',
      summary: '正在修改「RedHero」：没有更具体的句子，先把画板圆角调到 20',
      mutationId: 'm',
      targetPageId: localEditor.state.page,
      operations,
      items: [
        { type: 'UserMessage', id: 'u', text: String(body.message || '') },
        { type: 'AgentMessage', id: 'a', text: '「RedHero」：没有更具体的句子，先把画板圆角调到 20', phase: 'Final' },
      ],
    }))}
    onClose={() => {}}
  />)

  await typeInto('/mode plan')
  await click('.nomi-composer-right .nomi-send-btn')
  const card = document.querySelector('.nomi-sys-card')
  expect(card?.textContent).toContain('权限模式已切换为：规划')
  expect(card?.textContent).toContain('仅读取分析，不修改画布')
  expect([...document.querySelectorAll('.nomi-composer-left button')].some(button => button.textContent === '规划')).toBe(true)

  await typeInto('把 RedHero 的圆角改成 20')
  await click('.nomi-composer-right .nomi-send-btn')
  expect(document.querySelector('.nomi-plan-box')?.textContent).toBe('规划模式（只读，画布没有写入）：\n· 「RedHero」 圆角改为 20')
  expect(document.querySelector('.design-agent-row.is-agent')?.textContent).toContain('「RedHero」：没有更具体的句子，先把画板圆角调到 20')
  const edit = document.querySelector<HTMLButtonElement>('.nomi-row-act-btn')!
  expect(edit.title).toBe('编辑并重发')
  expect(edit.getAttribute('aria-label')).toBe('编辑重发')
})
