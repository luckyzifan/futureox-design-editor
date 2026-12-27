import { userPages } from '../fig-document'
import type { InterfaceLocale } from '../interface-preference'
import { webPath } from '../web-path'
import type { DesktopBridge } from '../desktop'
import type { Editor } from '../engine'
import type { DesignDocument, DesignNode } from '../model'
import { parseLayerRefs } from './layer-references'

export type AgentFailure = { code: string; status?: number; message: string }

export type AgentTurn = {
  sessionId: string
  skills: string[]
  items: Array<Record<string, unknown>>
  operations: Array<{ method: string; params: Record<string, unknown> }>
  mutationId: string
  assistant: string
  targetPageId: string
  summary: string
  documentId?: string
  session?: number
  revision?: number
  failure?: AgentFailure | null
}

/** Payload bound for one assistant turn. Depth may reach a targeted node inside this count. */
export const AGENT_CONTEXT_NODE_LIMIT = 64
const AGENT_CONTEXT_DEPTH = 64
const AGENT_CONTEXT_GRAPH = 100_000

type IndexedNode = { id: string; parentId: string | null; depth: number; pageId: string }

const ASSISTANT_COPY: Readonly<Record<InterfaceLocale, {
  localRules: string
  ccswitch: string
  tokenPlan: string
  api: string
  failedStatus: string
  localRulesStatus: string
  actorStatus: (label: string) => string
}>> = {
  'zh-CN': {
    localRules: '本机规则模板',
    ccswitch: 'CC Switch 上游',
    tokenPlan: '已配置的 Token plan',
    api: '已配置的模型',
    failedStatus: '任务状态：模型服务失败，画布没有修改。',
    localRulesStatus: '执行者：本机规则模板。这不是已配置模型的结果。',
    actorStatus: label => `执行者：${label}`,
  },
  en: {
    localRules: 'Local rule templates',
    ccswitch: 'CC Switch upstream',
    tokenPlan: 'Configured Token plan',
    api: 'Configured model',
    failedStatus: 'Status: model service failed; canvas was not modified.',
    localRulesStatus: 'Actor: Local rule templates. This is not output from a configured model.',
    actorStatus: label => `Actor: ${label}`,
  },
}

function isLocalRulesAssistant(assistant: string): boolean {
  return assistant === 'local-rules' || assistant === 'grok-local' || assistant === '本机模式' || assistant.includes('fallback-local')
}

export function assistantLabel(assistant: string, locale: InterfaceLocale = 'zh-CN'): string {
  const copy = ASSISTANT_COPY[locale] ?? ASSISTANT_COPY['zh-CN']
  if (isLocalRulesAssistant(assistant)) return copy.localRules
  if (assistant.startsWith('ccswitch:')) return copy.ccswitch
  if (assistant === 'token-plan') return copy.tokenPlan
  if (assistant === 'api') return copy.api
  return assistant
}

export function assistantStatus(assistant: string, failure?: AgentFailure | null, locale: InterfaceLocale = 'zh-CN'): string {
  const copy = ASSISTANT_COPY[locale] ?? ASSISTANT_COPY['zh-CN']
  if (failure) return copy.failedStatus
  if (isLocalRulesAssistant(assistant)) return copy.localRulesStatus
  return copy.actorStatus(assistantLabel(assistant, locale))
}

export function snapshotContext(editor: Editor, targetPageId: string, message = '', selection: readonly string[] = editor.state.selection) {
  const doc = editor.state.doc
  const pages = userPages(doc)
  const targetKnown = pages.some(page => page.id === targetPageId)
  const indexed = targetKnown ? indexPage(doc, targetPageId) : []
  const byId = new Map(indexed.map(item => [item.id, item]))
  const filteredSelection: string[] = []
  const seenSelection = new Set<string>()
  for (const id of selection) {
    if (!byId.has(id) || seenSelection.has(id)) continue
    seenSelection.add(id)
    filteredSelection.push(id)
  }
  const titles = indexed.filter(item => {
    const node = doc.nodes[item.id]
    return node?.kind === 'text' && node.name.includes('标题')
  })
  const chosen = new Set<string>()
  const addWithAncestors = (id: string) => {
    let item = byId.get(id)
    while (item && chosen.size < AGENT_CONTEXT_NODE_LIMIT && !chosen.has(item.id)) {
      chosen.add(item.id)
      item = item.parentId === null ? undefined : byId.get(item.parentId)
    }
  }
  const addTitles = () => {
    for (const title of titles) {
      if (chosen.size >= AGENT_CONTEXT_NODE_LIMIT) break
      addWithAncestors(title.id)
    }
  }
  for (const ref of parseLayerRefs(message)) addWithAncestors(ref.id)
  const requestsTitle = message.includes('标题')
  if (requestsTitle) addTitles()
  for (const id of filteredSelection) addWithAncestors(id)
  if (!requestsTitle) addTitles()
  for (const item of indexed) {
    if (chosen.size >= AGENT_CONTEXT_NODE_LIMIT) break
    chosen.add(item.id)
  }
  const nodes: ReturnType<typeof nodeSnapshot>[] = []
  for (const id of chosen) {
    const node = doc.nodes[id]
    const item = byId.get(id)
    if (node && item) nodes.push(nodeSnapshot(node, item))
  }
  if (targetKnown && nodes.length < AGENT_CONTEXT_NODE_LIMIT) {
    for (const page of pages) {
      if (nodes.length >= AGENT_CONTEXT_NODE_LIMIT) break
      if (page.id === targetPageId) continue
      for (const item of indexPage(doc, page.id)) {
        if (nodes.length >= AGENT_CONTEXT_NODE_LIMIT) break
        if (nodes.some(node => node.id === item.id)) continue
        const node = doc.nodes[item.id]
        if (node) nodes.push(nodeSnapshot(node, item))
      }
    }
  }
  const omissions: string[] = []
  if (indexed.length > chosen.size) omissions.push(`目标页还有 ${indexed.length - chosen.size} 个图层没有进入这次上下文（上限 ${AGENT_CONTEXT_NODE_LIMIT}）。`)
  if (titles.some(item => !chosen.has(item.id))) omissions.push('目标页的标题没有全部进入这次上下文。被省略不等于页面里没有标题。')
  return {
    current_page_id: editor.state.page,
    target_page_id: targetPageId,
    pages: pages.map(page => ({ id: page.id, name: page.name })),
    nodes,
    selection: filteredSelection,
    omissions,
    document_id: doc.id,
    session: editor.sessionGeneration,
    revision: editor.state.version,
  }
}

function indexPage(doc: DesignDocument, pageId: string): IndexedNode[] {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const out: IndexedNode[] = []
  const stack = [...page.children].reverse().map(id => ({ id, parentId: null as string | null, depth: 0 }))
  const seen = new Set<string>()
  while (stack.length && seen.size < AGENT_CONTEXT_GRAPH) {
    const item = stack.pop()
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    const node = doc.nodes[item.id]
    if (!node || node.visible === false) continue
    out.push({ ...item, pageId })
    if (item.depth >= AGENT_CONTEXT_DEPTH) continue
    for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push({ id: node.children[index], parentId: item.id, depth: item.depth + 1 })
  }
  return out
}

function nodeSnapshot(node: DesignNode, item: IndexedNode) {
  return {
    id: node.id, page_id: item.pageId, parent_id: item.parentId, name: node.name, kind: node.kind,
    x: node.transform[4], y: node.transform[5], width: node.width, height: node.height,
    text: node.kind === 'text' ? node.text : undefined,
    fill: node.fills.find(fill => fill.visible && fill.kind === 'solid')?.color,
    stroke: node.strokes.find(stroke => stroke.visible && stroke.paint.kind === 'solid')?.paint.color,
    stroke_width: node.strokes.find(stroke => stroke.visible)?.width,
    stroke_align: node.strokes.find(stroke => stroke.visible)?.align,
    stroke_cap: node.strokes.find(stroke => stroke.visible)?.cap,
    stroke_join: node.strokes.find(stroke => stroke.visible)?.join,
    stroke_dash: node.strokes.find(stroke => stroke.visible)?.dash || undefined,
    opacity: node.opacity === 1 ? undefined : node.opacity,
    corner_radius: cornerRadius(node.radii),
    font_size: node.kind === 'text' ? node.fontSize : undefined,
    font_id: node.kind === 'text' ? node.textStyle?.fontId : undefined,
  }
}

function cornerRadius(radii: [number, number, number, number]) {
  const [a, b, c, d] = radii
  if (!a && !b && !c && !d) return undefined
  return a === b && b === c && c === d ? String(a) : `${a},${b},${c},${d}`
}

export async function cancelTurn(desktop: DesktopBridge | null | undefined, endpoint: string | undefined, sessionId: string) {
  try {
    if (desktop?.designAgent) {
      await desktop.designAgent.cancel({ sessionId })
      return
    }
    const root = (endpoint || webPath('/api/agent')).replace(/\/$/, '')
    await fetch(`${root}/v1/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })
  } catch {
    // A missed cancel still cannot apply: the caller drops a response from an older conversation.
  }
}

export async function requestTurn(desktop: DesktopBridge | null | undefined, endpoint: string | undefined, body: Record<string, unknown>): Promise<AgentTurn> {
  if (desktop?.designAgent) {
    const result = await desktop.designAgent.turn(body)
    if (result.status !== 'ok') throw new Error('message' in result ? result.message : '助手没有返回结果')
    return result.turn as AgentTurn
  }
  const root = (endpoint || webPath('/api/agent')).replace(/\/$/, '')
  const response = await fetch(`${root}/v1/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const payload = await response.json() as AgentTurn & { error?: string }
  if (!response.ok) throw new Error(payload.error || '设计助手服务没有就绪')
  return payload
}
