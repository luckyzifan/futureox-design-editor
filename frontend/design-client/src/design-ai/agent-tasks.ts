/**
 * New-session task entry points for the Figma-mode design assistant (#2476).
 *
 * Figma's empty chat groups concrete starting points (Tidy and polish,
 * Generate designs, ...) and expands a group to a runnable task such as
 * "Summarize page". We only list tasks the assistant can actually run with the
 * tools shipped in this repository: local slash commands (zero tokens) and
 * agent prompts backed by the mounted Design tools. Entry points that this
 * build cannot service — "Build with code" lives in Dev Mode / Export, and
 * "Create plugins and shaders" lives in the plugin manager, neither of which is
 * an agent tool — are deliberately absent instead of appearing as dead
 * buttons.
 */
import { userPages } from '../fig-document'
import type { InterfaceLocale } from '../interface-preference'
import type { DesignDocument, DesignNode } from '../model'
import { localizedLayerKind } from './layer-references'

export type AgentTaskRun =
  | { kind: 'slash'; input: string }
  | { kind: 'prompt'; input: string }

export type AgentTask = {
  id: string
  label: string
  labelEn: string
  detail: string
  detailEn: string
  run: AgentTaskRun
  /** Selection is useful but not required for this task. */
  needsSelection?: boolean
}

export type AgentTaskGroup = {
  id: string
  label: string
  labelEn: string
  tasks: AgentTask[]
}

export const AGENT_TASK_GROUPS: readonly AgentTaskGroup[] = Object.freeze([
  {
    id: 'tidy',
    label: '整理与打磨',
    labelEn: 'Tidy and polish',
    tasks: [
      {
        id: 'summarize-page',
        label: '页面摘要',
        labelEn: 'Summarize page',
        detail: '本地统计当前页的画板、图层、文字与组件（不消耗模型用量）',
        detailEn: 'Local page inventory: frames, layers, text and components (zero tokens)',
        run: { kind: 'slash', input: '/page' },
      },
      {
        id: 'audit',
        label: '设计审查',
        labelEn: 'Run design audit',
        detail: '离线检查对比度、字号、热区与 4px 栅格',
        detailEn: 'Offline contrast, type, hit-area and 4px grid audit',
        run: { kind: 'slash', input: '/lint' },
      },
      {
        id: 'tidy',
        label: '整理当前页',
        labelEn: 'Tidy current page',
        detail: '让助手对齐、等距并统一当前页的间距与结构',
        detailEn: 'Ask the assistant to align, space and normalise the current page',
        run: {
          kind: 'prompt',
          input: '整理并打磨当前页：对齐图层、统一间距与命名，保持现有外观；先列出计划再修改。',
        },
      },
    ],
  },
  {
    id: 'generate',
    label: '生成设计',
    labelEn: 'Generate designs',
    tasks: [
      {
        id: 'generate-page',
        label: '生成落地页',
        labelEn: 'Generate a landing page',
        detail: '用一键出图生成一整页可编辑图层',
        detailEn: 'One-click generation of an editable landing page',
        run: {
          kind: 'prompt',
          input: '一键出图：做一个可编辑的产品落地页，标题、副标题和三个卖点',
        },
      },
      {
        id: 'iterate-selection',
        label: '基于选区迭代',
        labelEn: 'Iterate on the selection',
        detail: '以当前选区为上下文提出三种改进方案',
        detailEn: 'Ask for three improvements grounded in the current selection',
        needsSelection: true,
        run: {
          kind: 'prompt',
          input: '基于当前选区提出三种可编辑的改进方案，说明取舍后执行我确认的一种。',
        },
      },
    ],
  },
])

export type PageSummary = {
  pageName: string
  pageCount: number
  topLevel: Array<{ name: string; kind: string; width: number; height: number }>
  layers: number
  kinds: Record<string, number>
  textLayers: number
  textCharacters: number
  textPreview: string[]
  components: number
  instances: number
  variables: number
  styles: number
}

const round = (value: number) => Number.isFinite(value) ? Math.round(value * 100) / 100 : 0
const kindLabel = (node: DesignNode) => node.kind || 'layer'

/** Deterministic, bounded page inventory for the "Summarize page" entry.
 * Reads only the authored document; it never samples pixels or calls a model. */
export function summarizePage(doc: DesignDocument, pageId?: string): PageSummary {
  const pages = userPages(doc)
  const page = pages.find(item => item.id === pageId) ?? pages[0]
  const kinds: Record<string, number> = {}
  let layers = 0, textLayers = 0, textCharacters = 0, components = 0, instances = 0
  const textPreview: string[] = []
  const seen = new Set<string>()
  const walk = (ids: readonly string[], depth: number) => {
    if (depth > 256) return
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      const node = doc.nodes[id]
      if (!node) continue
      layers += 1
      kinds[kindLabel(node)] = (kinds[kindLabel(node)] ?? 0) + 1
      if (node.kind === 'text') {
        textLayers += 1
        textCharacters += node.text.length
        const copy = node.text.replace(/\s+/g, ' ').trim().slice(0, 40)
        if (copy && textPreview.length < 3) textPreview.push(copy)
      }
      if (node.component) components += 1
      if (node.instance) instances += 1
      if (node.children.length) walk(node.children, depth + 1)
    }
  }
  if (page) walk(page.children, 0)
  const topLevel = (page?.children ?? []).slice(0, 12).flatMap(id => {
    const node = doc.nodes[id]
    return node ? [{
      name: node.name || id,
      kind: kindLabel(node),
      width: round(node.width),
      height: round(node.height),
    }] : []
  })
  return {
    pageName: page?.name ?? '',
    pageCount: pages.length,
    topLevel,
    layers,
    kinds,
    textLayers,
    textCharacters,
    textPreview,
    components,
    instances,
    variables: Object.keys(doc.designSystem?.variables ?? {}).length,
    styles: Object.keys(doc.designSystem?.styles ?? {}).length,
  }
}

const SUMMARY_LOCALES: Readonly<Record<'en' | 'zh', InterfaceLocale>> = { en: 'en', zh: 'zh-CN' }

export function pageSummaryCard(summary: PageSummary, locale: 'en' | 'zh') {
  const en = locale === 'en'
  const kindLocale = SUMMARY_LOCALES[locale]
  const displayKind = (kind: string) => localizedLayerKind(kind, kindLocale)
  const kindRows = Object.entries(summary.kinds)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([kind, count]) => `${displayKind(kind)} ×${count}`)
    .join(' · ')
  return {
    title: en ? `Page summary · ${summary.pageName}` : `页面摘要 · ${summary.pageName}`,
    subtitle: en
      ? 'Local inventory of the active page. No design content was sent to a model.'
      : '当前页的本地统计，未向任何模型发送设计内容。',
    metrics: [
      { label: en ? 'Top-level frames' : '顶层画板', value: String(summary.topLevel.length) },
      { label: en ? 'Layers' : '图层总数', value: String(summary.layers) },
      { label: en ? 'Text layers / characters' : '文字图层 / 字符', value: `${summary.textLayers} / ${summary.textCharacters}` },
      { label: en ? 'Components / instances' : '主组件 / 实例', value: `${summary.components} / ${summary.instances}` },
      { label: en ? 'Variables / shared styles' : '变量 / 共享样式', value: `${summary.variables} / ${summary.styles}` },
    ],
    items: [
      ...(kindRows ? [{ label: en ? 'Layer kinds' : '图层类型', detail: kindRows }] : []),
      ...(summary.textPreview.length
        ? [{ label: en ? 'Text' : '文字摘录', detail: summary.textPreview.join(' · ') }]
        : []),
      ...summary.topLevel.map(row => ({
        label: row.name,
        badge: displayKind(row.kind),
        detail: `${row.width} × ${row.height}`,
      })),
      ...(summary.topLevel.length >= 12
        ? [{ label: en ? '…' : '…', detail: en ? 'First 12 top-level layers' : '仅列出前 12 个顶层图层' }]
        : []),
    ],
  }
}
