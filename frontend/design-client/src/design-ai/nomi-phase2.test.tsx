// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { captureImmutable } from '../immutable-document'
import type { DesktopBridge } from '../desktop'
import { AgentSettings } from './AgentSettings'
import DesignAgentPanel from './DesignAgentPanel'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'
import { captureCanvasSnapshot, diffCanvasSnapshots, revertDesignChange } from './design-changes'
import { extractDesignSystemFromCanvas } from './design-system-extract'
import { findModelMeta } from './provider-presets'
import { compactLlmMessages, type LlmMessage } from './agent-loop'

let root: Root | undefined
const editors: Editor[] = []

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollTo = () => {}
  window.localStorage?.clear()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  editors.splice(0).forEach(e => e.dispose())
  vi.unstubAllGlobals()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function clickNav(section: string) {
  const btn = document.querySelector<HTMLButtonElement>(`button[data-settings-section="${section}"]`)
  if (!btn) throw new Error(`missing settings nav button ${section}`)
  btn.click()
}

test('Nomi 7-section local-first Settings UI covers routing/privacy, usage, MCP, skills CRUD, memory, and KB BM25 search', async () => {
  const savedSkills: Array<{ name: string; title: string; description: string; builtin: boolean; enabled: boolean; body: string }> = [
    { name: 'design-system-audit', title: '设计系统审计', description: '检查规范与对比度', builtin: true, enabled: true, body: '# Audit\n步骤一' },
  ]
  const trustUpdates: Array<Record<string, unknown>> = []
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'configured' as const,
          label: 'GLM Coding Plan',
          providers: [
            { id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: false, has_secret: false },
            { id: 'token_plan-zhipu-coding', name: 'GLM Coding Plan', kind: 'token_plan', model: 'glm-5.3', base_url: 'https://open.bigmodel.cn/api/coding/paas/v4', active: true, has_secret: true, coding_plan: true },
            { id: 'api-deepseek', name: 'DeepSeek', kind: 'api', model: 'deepseek-chat', base_url: 'https://api.deepseek.com/v1', active: false, has_secret: true },
          ],
          ccswitch: { present: false, providers: [] },
        }
      },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async usage() {
        return {
          status: 'ok' as const,
          summary: {
            totalCalls: 4,
            okCalls: 4,
            failedCalls: 0,
            inputTokens: 8200,
            outputTokens: 2100,
            cacheReadTokens: 4100,
            cacheWriteTokens: 0,
            totalTokens: 10300,
            cacheHitRate: 0.5,
            estimatedCostUsd: 0.0142,
            codingPlanCalls: 3,
            codingPlanTokens: 9000,
            redactedTotal: 2,
            byProvider: [
              { key: 'token_plan-zhipu-coding', label: 'GLM Coding Plan', codingPlan: true, calls: 3, okCalls: 3, inputTokens: 7000, outputTokens: 2000, cacheReadTokens: 4000, totalTokens: 9000, estimatedCostUsd: 0 },
            ],
            byModel: [
              { key: 'glm-5.3', label: 'glm-5.3', codingPlan: true, calls: 3, okCalls: 3, inputTokens: 7000, outputTokens: 2000, cacheReadTokens: 4000, totalTokens: 9000, estimatedCostUsd: 0 },
            ],
            recentCalls: [
              { id: 'c1', atMs: Date.now(), providerId: 'token_plan-zhipu-coding', providerName: 'GLM Coding Plan', model: 'glm-5.3', wire: 'openai_chat', codingPlan: true, inputTokens: 2000, outputTokens: 500, cacheReadTokens: 1000, cacheWriteTokens: 0, totalTokens: 2500, estimatedCostUsd: 0, durationMs: 620, ok: true, redactedCount: 1 },
            ],
          },
        }
      },
    },
    externalMcp: {
      async list() {
        return {
          status: 'ok' as const,
          servers: [
            {
              name: 'brand-mcp',
              transport: 'http' as const,
              url: 'http://127.0.0.1:3845/mcp',
              enabled: true,
              trustLevel: 'read-auto' as const,
              autoConnect: false,
              connected: true,
              status: 'connected',
              tools: [
                { name: 'get_tokens', description: 'Read design tokens', inputSchema: {}, danger: 'safe' as const },
                { name: 'push_tokens', description: 'Publish tokens', inputSchema: {}, danger: 'dangerous' as const },
              ],
            },
          ],
        }
      },
      async upsert() { return { status: 'ok' as const } },
      async importJson() { return { status: 'ok' as const, imported: [], count: 0 } },
      async remove() { return { status: 'ok' as const } },
      async setTrust(body: Record<string, unknown>) { trustUpdates.push(body); return { status: 'ok' as const } },
      async connect() { return { status: 'ok' as const } },
      async disconnect() { return { status: 'ok' as const } },
      async call() { return { status: 'ok' as const, result: {} } },
    },
    designSkills: {
      async list() { return { status: 'ok' as const, skills: savedSkills.map(({ body: _b, ...rest }) => rest) } },
      async load({ name }: { name: string }) {
        const found = savedSkills.find(s => s.name === name)!
        return { status: 'ok' as const, skill: found }
      },
      async save(body: { name: string; title: string; description: string; body: string }) {
        savedSkills.push({ ...body, builtin: false, enabled: true })
        return { status: 'ok' as const, name: body.name }
      },
      async remove({ name }: { name: string }) {
        const idx = savedSkills.findIndex(s => s.name === name)
        if (idx >= 0) savedSkills.splice(idx, 1)
        return { status: 'ok' as const }
      },
      async toggle() { return { status: 'ok' as const, name: '', enabled: true } },
    },
  }
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<AgentSettings />))
  await flush()

  // 1. Default tab is models with saved list visible
  expect(document.querySelector('[aria-label="已保存的连接"]')).not.toBeNull()

  // 2. Routing & Privacy tab + live redaction dry-run tester
  await act(async () => clickNav('routing'))
  await flush()
  const testBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '测试脱敏效果')!
  await act(async () => testBtn.click())
  await flush()
  expect(document.body.textContent).toContain('命中 1 处敏感片段')
  expect(document.body.textContent).toContain('{{API_KEY_')

  // 3. Usage tab renders 4 KPI cards, Quota Cards grid & provider bars
  await act(async () => clickNav('usage'))
  await flush()
  expect(document.body.textContent).toContain('50%')
  expect(document.body.textContent).toContain('$0.0142')
  expect(document.body.textContent).toContain('GLM Coding Plan')
  expect(document.querySelector('[aria-label="套餐与预算额度卡片"]')?.textContent).toContain('Coding Plan')

  // 4. MCP tab updates trust level and inspects tools (in-app AppSelect listbox)
  await act(async () => clickNav('mcp'))
  await flush()
  const trustTrigger = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="brand-mcp 信任级别"]')!
  expect(trustTrigger).not.toBeNull()
  await act(async () => { trustTrigger.click() })
  const autoOption = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(option => option.dataset.value === 'auto')!
  expect(autoOption).toBeTruthy()
  await act(async () => { autoOption.click() })
  await flush()
  expect(trustUpdates.some(u => u.name === 'brand-mcp' && u.trustLevel === 'auto')).toBe(true)

  // 5. Skills tab creates custom SKILL.md
  await act(async () => clickNav('skills'))
  await flush()
  const newSkillBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('新建 SKILL.md'))!
  await act(async () => newSkillBtn.click())
  await act(async () => {
    setFieldValue(document.querySelector('input[aria-label="技能标识"]')!, 'hero-kit')
    setFieldValue(document.querySelector('input[aria-label="技能标题"]')!, '首屏组件规范')
  })
  const saveSkillBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '保存 SKILL.md')!
  await act(async () => saveSkillBtn.click())
  await flush()
  expect(savedSkills.some(s => s.name === 'hero-kit')).toBe(true)

  // 6. Local Design Memory tab: blocks secret leak, saves real preference
  await act(async () => clickNav('memory'))
  await flush()
  const memInput = document.querySelector<HTMLInputElement>('input[aria-label="新增设计记忆内容"]')!
  const addMemBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('添加记忆'))!
  await act(async () => setFieldValue(memInput, '密钥 sk-ant-api03-1234567890abcdef123456'))
  await act(async () => addMemBtn.click())
  await flush()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('拒绝写入')

  await act(async () => setFieldValue(memInput, '品牌强调色固定为赤陶橙 #C45425，按钮圆角 12px'))
  await act(async () => addMemBtn.click())
  await flush()
  expect(document.body.textContent).toContain('#C45425')

  // 7. Local Knowledge Base tab: indexes Markdown & retrieves via offline BM25
  await act(async () => clickNav('knowledge'))
  await flush()
  await act(async () => {
    setFieldValue(document.querySelector('input[aria-label="知识库文档标题"]')!, '组件库规范 v2')
    setFieldValue(document.querySelector('textarea[aria-label="知识库文档内容"]')!, '# 按钮\n主按钮高度 44px，字重 600。\n\n## 卡片\n卡片圆角 16px，内边距 24px。')
  })
  const addKbBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '加入本地知识库')!
  await act(async () => addKbBtn.click())
  await flush()
  expect(document.body.textContent).toContain('组件库规范 v2')

  const kbSearch = document.querySelector<HTMLInputElement>('input[aria-label="检索本地知识库"]')!
  await act(async () => setFieldValue(kbSearch, '卡片圆角 内边距'))
  const kbSearchBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '检索')!
  await act(async () => kbSearchBtn.click())
  await flush()
  expect(document.body.textContent).toContain('BM25')
  expect(document.body.textContent).toContain('24px')
})

test('design_parallel_audit, design_memory_save, design_changes diff, and context compaction work end-to-end', async () => {
  const doc = blank('Audit Canvas')
  const card = node('frame', 0, 0, 200, 100)
  card.name = 'Card'
  card.clip = false
  card.fills = [{ ...card.fills[0], kind: 'solid', color: '#ffffff', opacity: 1, visible: true }]
  const badText = node('text', 10, 10, 160, 24)
  badText.name = 'LowContrast'
  badText.text = '浅灰文案'
  badText.fontSize = 10
  badText.fills = [{ ...badText.fills[0], kind: 'solid', color: '#e5e5e5', opacity: 1, visible: true }]
  const offGrid = node('rectangle', 180, 10, 41, 37)
  offGrid.name = 'Rectangle 1'
  card.children = [badText.id, offGrid.id]
  doc.nodes[card.id] = card
  doc.nodes[badText.id] = badText
  doc.nodes[offGrid.id] = offGrid
  doc.pages[0].children = [card.id]

  const editor = new Editor(doc)
  editors.push(editor)
  const bridge = new DesignMcpBridge(editor, null)
  const gate = new DesignToolGate()

  // Parallel audit catches contrast + font size + off-grid + out-of-bounds clipping simultaneously
  const auditRes = await bridge.executeTool('design_parallel_audit', {}, gate)
  expect(auditRes.ok).toBe(true)
  expect(auditRes.output).toContain('WCAG AA 对比度不足')
  expect(auditRes.output).toContain('字号 10px 过小')
  expect(auditRes.output).toContain('超出父容器')
  expect(auditRes.output).toContain('未对齐 4px/8px 栅格')

  // Save memory via MCP tool & confirm prompt injection
  const memRes = await bridge.executeTool('design_memory_save', { content: '卡片投影柔和，主色 #C45425', category: 'brand', pinned: true }, gate)
  expect(memRes.ok).toBe(true)
  await bridge.refreshContextCaches('卡片', false)
  const sysPrompt = bridge.buildSystemPrompt(editor.state.page, gate)
  expect(sysPrompt).toContain('本地长期设计记忆')
  expect(sysPrompt).toContain('#C45425')

  // Design Changes Diff captures property Before -> After
  const snapBefore = captureCanvasSnapshot(editor)
  editor.change('AI polish', draft => {
    draft.nodes[badText.id].text = '高对比标题'
    draft.nodes[badText.id].fills[0].color = '#141414'
  })
  const diffs = diffCanvasSnapshots(snapBefore, captureCanvasSnapshot(editor, false), 'design_batch_apply')
  expect(diffs).toHaveLength(1)
  expect(diffs[0].changeType).toBe('modified')
  expect(diffs[0].props.some(p => p.field === 'text' && p.before === '浅灰文案' && p.after === '高对比标题')).toBe(true)
  expect(diffs[0].props.some(p => p.field === 'fill' && p.isColor && p.after === '#141414')).toBe(true)

  // Context compaction summarizes older turns and preserves recent turns
  const longMsgs: LlmMessage[] = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `第 ${i + 1} 轮设计修改内容 `.repeat(30),
  }))
  const compacted = compactLlmMessages(longMsgs, 4)
  expect(compacted).not.toBeNull()
  expect(compacted!.messages.length).toBe(5)
  expect(compacted!.info.afterTokens).toBeLessThan(compacted!.info.beforeTokens)
})

test('DesignAgentPanel opens Nomi Settings modal, runs /memory & /changes, queues pending follow-ups, and forks conversations', async () => {
  const editor = new Editor(blank('Chat UX'))
  editors.push(editor)

  type StreamHandler = (payload: { streamId: string; event: Record<string, unknown> }) => void
  let listener: StreamHandler | null = null
  const streamCalls: Array<{ streamId: string; text: string; release: () => void }> = []

  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'configured' as const,
          label: 'GLM Coding Plan',
          providers: [
            { id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: false, has_secret: false },
            { id: 'glm', name: 'GLM Coding Plan', kind: 'token_plan', model: 'glm-5.3', base_url: 'https://open.bigmodel.cn/api/coding/paas/v4', active: true, has_secret: true, coding_plan: true, models: ['glm-5.3', 'glm-4.6v'] },
          ],
          ccswitch: { present: false, providers: [] },
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
      onStreamEvent(cb: StreamHandler) {
        listener = cb
        return () => { if (listener === cb) listener = null }
      },
      async abortStream() { return { status: 'ok' as const } },
      async stream(body: Record<string, unknown>) {
        const streamId = String(body.streamId || 's')
        const msgs = (body.messages as Array<{ content: string }>) || []
        const lastText = msgs.at(-1)?.content || ''
        return new Promise<{ status: 'ok' }>(resolve => {
          streamCalls.push({
            streamId,
            text: lastText,
            release: () => {
              listener?.({ streamId, event: { type: 'meta', provider: 'GLM Coding Plan', model: 'glm-5.3', wire: 'openai_chat', redactedCount: 1 } })
              listener?.({ streamId, event: { type: 'delta', text: `回复：${lastText}` } })
              listener?.({ streamId, event: { type: 'done', text: `回复：${lastText}`, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } } })
              resolve({ status: 'ok' })
            },
          })
        })
      },
    },
  } as unknown as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />))
  await flush()

  // 1. Open Nomi Settings modal directly from chat header
  const settingsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="打开 AI 助手设置"]')!
  await act(async () => settingsBtn.click())
  await flush()
  expect(document.querySelector('[aria-label="AI 设计助手本地设置"]')).not.toBeNull()
  const closeSettingsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="关闭设置"]')!
  await act(async () => closeSettingsBtn.click())
  await flush()
  expect(document.querySelector('[aria-label="AI 设计助手本地设置"]')).toBeNull()

  // 2. Slash command /memory add works locally without hitting stream
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计对话"]')!
  await act(async () => setFieldValue(textarea, '/memory add 主标题统一 32px Bold'))
  const sendBtn = () => [...document.querySelectorAll('button')].find(b => b.textContent === '发送') as HTMLButtonElement
  await act(async () => sendBtn().click())
  await flush()
  expect(document.body.textContent).toContain('已写入本地设计记忆')
  expect(streamCalls).toHaveLength(0)

  // 3. Pending Message Queue: send #1 (stays in flight), type #2 and queue it, finish #1 -> #2 auto-dispatches
  await act(async () => setFieldValue(textarea, '第一步设计'))
  await act(async () => sendBtn().click())
  await flush()
  expect(streamCalls).toHaveLength(1)

  await act(async () => setFieldValue(textarea, '第二步跟进'))
  const queueBtn = document.querySelector<HTMLButtonElement>('button[aria-label="加入发送队列"]')!
  await act(async () => queueBtn.click())
  await flush()
  expect(document.querySelector('[aria-label="已排队消息"]')?.textContent).toContain('第二步跟进')

  // Release #1 -> #2 auto-starts
  await act(async () => { streamCalls[0].release() })
  await flush()
  expect(streamCalls).toHaveLength(2)
  expect(streamCalls[1].text).toContain('第二步跟进')
  expect(document.body.textContent).toContain('隐私脱敏 1')

  // Release #2 -> Fork conversation creates a new tab
  await act(async () => { streamCalls[1].release() })
  await flush()
  const forkBtns = document.querySelectorAll<HTMLButtonElement>('button[aria-label="分叉对话"]')
  expect(forkBtns.length).toBeGreaterThanOrEqual(1)
  await act(async () => forkBtns[0].click())
  await flush()
  expect(document.querySelector('.nomi-session-bar')?.textContent).toContain('分支 ·')

  // 4. Nomi circular SVG Token Usage Ring renders beside composer Send button and opens breakdown popover
  const ringBtn = document.querySelector<HTMLButtonElement>('[data-testid="context-usage-ring"] button')!
  expect(ringBtn).not.toBeNull()
  await act(async () => ringBtn.click())
  await flush()
  expect(document.querySelector('[aria-label="上下文 Token 占用明细"]')?.textContent).toContain('当前上下文')
})

test('per-layer revert restores modified, added, and deleted layers independently, and canvas token extractor populates brand memory & KB', () => {
  const doc = blank('Brand Kit')
  const hero = node('frame', 0, 0, 1440, 900)
  hero.name = 'Hero'
  hero.radii = [16, 16, 16, 16]
  hero.fills = [{ ...hero.fills[0], kind: 'solid', color: '#C45425', opacity: 1, visible: true }]
  const title = node('text', 40, 40, 400, 48)
  title.name = 'Headline'
  title.text = 'Original'
  title.fontSize = 36
  const subtitle = node('text', 40, 100, 400, 28)
  subtitle.name = 'Subtitle'
  subtitle.text = 'KeepMe'
  subtitle.fontSize = 16
  hero.children = [title.id, subtitle.id]
  doc.nodes[hero.id] = hero
  doc.nodes[title.id] = title
  doc.nodes[subtitle.id] = subtitle
  doc.pages[0].children = [hero.id]

  const editor = new Editor(doc)
  editors.push(editor)

  // 1. Canvas Design System Extractor produces brand colors, typography & Markdown spec
  const extracted = extractDesignSystemFromCanvas(editor)
  expect(extracted.colors.some(c => c.hex === '#C45425')).toBe(true)
  expect(extracted.memoryItems.length).toBeGreaterThanOrEqual(2)
  expect(extracted.knowledgeDoc.content).toContain('#C45425')
  expect(extracted.knowledgeDoc.content).toContain('36px')

  // 2. Model capability heuristic infers vision & reasoning even for custom model names
  const inferred = findModelMeta(undefined, 'claude-sonnet-4-5-custom')
  expect(inferred?.vision).toBe(true)
  expect(inferred?.reasoning).toBe(true)

  // 3. Per-layer revert for modified, added, and deleted layers independently
  const beforeSnap = captureCanvasSnapshot(editor)
  const originalTitle = editor.state.doc.nodes[title.id]
  const badge = node('rectangle', 40, 150, 80, 32)
  badge.name = 'NewBadge'
  editor.change('AI batch', draft => {
    draft.nodes[title.id].text = 'AI Edited Title'
    draft.nodes[subtitle.id].text = 'AI Edited Subtitle'
    draft.nodes[badge.id] = badge
    draft.nodes[hero.id].children.push(badge.id)
    draft.nodes[hero.id].children = draft.nodes[hero.id].children.filter(id => id !== subtitle.id)
    delete draft.nodes[subtitle.id]
  })
  const diffs = diffCanvasSnapshots(beforeSnap, captureCanvasSnapshot(editor, false), 'design_batch_apply')
  const modTitle = diffs.find(d => d.nodeId === title.id && d.changeType === 'modified')!
  expect(modTitle.beforeNode).not.toBe(originalTitle)
  expect(modTitle.beforeNode?.text).toBe('Original')
  const addedBadge = diffs.find(d => d.nodeId === badge.id && d.changeType === 'added')!
  const deletedSub = diffs.find(d => d.nodeId === subtitle.id && d.changeType === 'deleted')!

  // Revert ONLY title -> badge remains added, subtitle remains deleted
  expect(revertDesignChange(editor, modTitle)).toBe(true)
  expect(editor.state.doc.nodes[title.id].text).toBe('Original')
  expect(editor.state.doc.nodes[badge.id]).toBeDefined()
  expect(editor.state.doc.nodes[subtitle.id]).toBeUndefined()

  // Revert ONLY added badge -> badge removed, title stays restored
  expect(revertDesignChange(editor, addedBadge)).toBe(true)
  expect(editor.state.doc.nodes[badge.id]).toBeUndefined()

  // Revert ONLY deleted subtitle -> subtitle restored into Hero children
  expect(revertDesignChange(editor, deletedSub)).toBe(true)
  expect(editor.state.doc.nodes[subtitle.id]?.text).toBe('KeepMe')
  expect(editor.state.doc.nodes[hero.id].children).toContain(subtitle.id)
})


test('agent snapshots borrow private frozen nodes and omit undo data from the result snapshot', () => {
  const doc = blank()
  const layer = node('rectangle')
  doc.pages[0].children.push(layer.id)
  doc.nodes[layer.id] = layer
  const frozen = captureImmutable(doc)!
  const readEditor = { state: { doc: frozen } } as Editor
  expect(captureCanvasSnapshot(readEditor).get(layer.id)?.rawNode).toBe(frozen.nodes[layer.id])
  expect(captureCanvasSnapshot(readEditor, false).get(layer.id)?.rawNode).toBeUndefined()
})
