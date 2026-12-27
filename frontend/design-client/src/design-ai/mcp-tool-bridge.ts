/**
 * Live MCP Tool Bridge & Monotonic On-Demand Tool Gating for the Figma AI Assistant.
 *
 * Bridges the built-in AI assistant directly to:
 *  1. All 147 real Design API operations via `createEditorDesignAutomation(editor)` + `OperationBackend`
 *  2. High-level Figma Facade read & vision tools (`get_selection`, `get_metadata`,
 *     `get_design_context`, `get_screenshot`, `get_variable_defs`, `search_design_system`)
 *  3. On-demand tool discovery (`design_tool_search`) & SKILL.md loader (`design_skill_load`)
 *  4. Seedream AI image generation / layer decomposition (`design_image_generate`, `design_image_decompose`)
 *  5. External MCP servers configured via `mcp.json` (`mcp__<server>__<tool>`)
 *
 * Monotonic tool gating pattern adapted from Cookieboty/nomi-ai (`toolGates.ts`,
 * MIT License, Copyright (c) 2026 Cookieboty and contributors): tools only ever
 * unlock forward within a session so the LLM prompt KV cache prefix stays intact.
 */
import { protectedPageIds, userPages } from '../fig-document'
import type { Editor } from '../engine'
import { parseCssColor, wcagContrastRatio } from './design-linter'
import type { DesktopBridge, DesignKnowledgeHit, DesignMemoryCategory, DesignMemoryItem } from '../desktop'
import type { DesignNode } from '../model'
import { createEditorDesignAutomation } from '../automation'
import {
  createUnsupportedBranchingMergeError,
  isUnsupportedBranchingMergeMethod,
} from '../automation/collaboration-scope'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
import { agentFence, explainApplyFailure, type AgentFence } from './apply-operations'
import {
  captureDesignAiOwner,
  designAiAnchor,
  importDesignAiLayers,
  importDesignAiVariants,
  normalizeDesignAiVariants,
  pngImageDimensions,
  selectedDesignAiImage,
} from './import-layers'
import type { DesignAiModel, DesignAiVariantCount } from './types'
import { createUnsupportedFeatureDiagnostic } from './unsupported-features'
import {
  addDesignMemory,
  searchDesignKnowledge,
  searchDesignMemories,
} from './local-ai-store'
import {
  captureCanvasSnapshot,
  diffCanvasSnapshots,
  findNodePageId,
  type DesignChangeItem,
  type LayerSnapshot,
} from './design-changes'
import { captureDesignPreview } from '../automation/export'
import { truncateText } from './text-bounds'

export interface TaskPlanStep {
  id: string
  title: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  note?: string
}

export interface TaskPlanState {
  title: string
  steps: TaskPlanStep[]
  /** Optional author-editable plan constraints shown in Plan Mode. */
  constraints?: string[]
  updatedAt: number
}

export type ToolDomainGroup =
  | 'core'
  | 'layout'
  | 'typography'
  | 'tokens'
  | 'vector'
  | 'prototype'
  | 'export'
  | 'image'
  | 'external_mcp'

export interface AgentToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  readOnly: boolean
  danger: 'safe' | 'dangerous'
  source: 'facade' | 'design-api' | 'image-ai' | 'skill' | 'memory' | 'knowledge' | 'plan' | 'audit' | 'external-mcp'
  server: string
  group: ToolDomainGroup
  externalToolName?: string
  trustLevel?: 'ask' | 'read-auto' | 'auto'
}

export interface ToolExecutionImage {
  mimeType: string
  data: string // data URL or raw base64
}

export interface ToolExecutionResult {
  ok: boolean
  output: string
  data?: unknown
  images?: ToolExecutionImage[]
  mutated?: boolean
  tainted?: boolean
  affectedNodeIds?: string[]
  error?: string
}

export interface ToolExecutionContext {
  signal?: AbortSignal
  /** Per-prompt visible selection override; never mutates editor selection. */
  selection?: readonly string[]
  /** Fail-closed read-only policy override (e.g. Plan Mode or host read-only enforcement). */
  readOnly?: boolean
  /** Observed concurrency fence captured before awaiting model or user approval. */
  fence?: AgentFence
  /** Require caller-supplied concurrency fence on mutating Design API tools instead of auto-filling. */
  requireFence?: boolean
}

const DOMAIN_TRIGGERS: ReadonlyArray<{ group: ToolDomainGroup; pattern: RegExp }> = [
  { group: 'layout', pattern: /布局|排版|对齐|间距|分布|网格|auto\s*layout|layout|align|distribute|grid|padding|gap|resize|move|frame/i },
  { group: 'typography', pattern: /字体|字号|文案|文字|排版|行高|字重|样式|font|text|typography|style|heading|paragraph/i },
  { group: 'tokens', pattern: /变量|组件|实例|规范|设计系统|token|variable|component|instance|variant|library|system/i },
  { group: 'vector', pattern: /矢量|路径|布尔|图形|图标|矩形|圆|线条|阴影|描边|渐变|vector|path|boolean|icon|shape|rect|ellipse|stroke|fill|gradient|shadow|create|新建|生成|画一个|做一个/i },
  { group: 'prototype', pattern: /原型|交互|动效|动画|评审|评论|标注|prototype|interaction|animation|review|comment|flow/i },
  { group: 'export', pattern: /导出|切图|页面|画板|切片|export|slice|page|artboard|svg|png|pdf/i },
  { group: 'image', pattern: /生图|配图|插画|海报|图片生成|拆图|分层|seedream|generate image|decompose/i },
]

/** Monotonic per-session tool gate: groups and explicitly discovered tools only expand. */
export class DesignToolGate {
  readonly unlockedGroups = new Set<ToolDomainGroup>(['core'])
  readonly unlockedTools = new Set<string>()

  unlockFromText(text: string): ToolDomainGroup[] {
    const newly: ToolDomainGroup[] = []
    for (const rule of DOMAIN_TRIGGERS) {
      if (!this.unlockedGroups.has(rule.group) && rule.pattern.test(text)) {
        this.unlockedGroups.add(rule.group)
        newly.push(rule.group)
      }
    }
    return newly
  }

  unlockGroup(group: ToolDomainGroup): void {
    this.unlockedGroups.add(group)
  }

  unlockTool(name: string): void {
    this.unlockedTools.add(name)
  }

  isUnlocked(toolOrName: string | Pick<AgentToolSpec, 'name' | 'group'>, group?: ToolDomainGroup): boolean {
    if (typeof toolOrName === 'string') {
      return (group !== undefined && (group === 'external_mcp' || this.unlockedGroups.has(group))) ||
        this.unlockedTools.has(toolOrName)
    }
    return toolOrName.group === 'external_mcp' ||
      this.unlockedGroups.has(toolOrName.group) ||
      this.unlockedTools.has(toolOrName.name)
  }

  reset(): void {
    this.unlockedGroups.clear()
    this.unlockedGroups.add('core')
    this.unlockedTools.clear()
  }
}

function isGateToolUnlocked(gate: DesignToolGate | null | undefined, spec: Pick<AgentToolSpec, 'name' | 'group'>): boolean {
  if (spec.group === 'external_mcp') return true
  if (!gate || typeof gate !== 'object') return false
  if (typeof gate.isUnlocked === 'function') return gate.isUnlocked(spec)
  return Boolean(gate.unlockedGroups?.has?.(spec.group)) || Boolean(gate.unlockedTools?.has?.(spec.name))
}

function isProtectedTarget(editor: Editor, id: string): boolean {
  const doc = editor.state.doc
  const hidden = protectedPageIds(doc)
  if (!hidden.size) return false
  if (hidden.has(id)) return true
  const pageId = findNodePageId(editor, id)
  return Boolean(pageId && hidden.has(pageId))
}

function classifyDesignApiGroup(toolName: string): ToolDomainGroup {
  if (toolName === 'design_node_find' || toolName === 'design_node_get' || toolName === 'design_batch_preflight' || toolName === 'design_batch_apply' || toolName === 'design_history_undo') {
    return 'core'
  }
  if (/^design_(layout|node_(move|resize|align|distribute|reparent|reorder|order))/.test(toolName)) return 'layout'
  if (/^design_(text|font|style)/.test(toolName)) return 'typography'
  if (/^design_(variable|component|instance|library|token)/.test(toolName)) return 'tokens'
  if (/^design_(vector|boolean|path|shape|node_create|node_set|node_delete|node_duplicate|node_group|node_ungroup|paint|effect|fill|stroke)/.test(toolName)) return 'vector'
  if (/^design_(prototype|animation|review|comment)/.test(toolName)) return 'prototype'
  if (/^design_(export|preview|page|document|clipboard|slice)/.test(toolName)) return 'export'
  return 'vector'
}

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function buildMetadataXml(editor: Editor, nodeId?: string, maxNodes = 260): string {
  const doc = editor.state.doc
  const hidden = protectedPageIds(doc)
  let count = 0
  let truncated = false
  const renderNode = (id: string, indent: string): string => {
    if (count >= maxNodes) {
      truncated = true
      return ''
    }
    const n = doc.nodes[id]
    if (!n) return ''
    count += 1
    const attrs = [
      `id="${escapeXml(n.id)}"`,
      `name="${escapeXml(n.name)}"`,
      `x="${Math.round(n.transform[4])}"`,
      `y="${Math.round(n.transform[5])}"`,
      `width="${Math.round(n.width)}"`,
      `height="${Math.round(n.height)}"`,
    ]
    if (n.kind === 'text' && n.text) attrs.push(`text="${escapeXml(truncateText(n.text, 80))}"`)
    if (!n.visible) attrs.push('visible="false"')
    if (!n.children.length) return `${indent}<${n.kind} ${attrs.join(' ')} />\n`
    const inner = n.children.map(cid => renderNode(cid, `${indent}  `)).join('')
    return `${indent}<${n.kind} ${attrs.join(' ')}>\n${inner}${indent}</${n.kind}>\n`
  }

  if (nodeId && (hidden.has(nodeId) || (doc.nodes[nodeId] && isProtectedTarget(editor, nodeId)))) {
    return ''
  }
  if (nodeId && doc.nodes[nodeId]) {
    const xml = renderNode(nodeId, '')
    return truncated ? `${xml}<!-- truncated at ${maxNodes} nodes -->` : xml
  }
  const pageTarget = nodeId ? doc.pages.find(p => p.id === nodeId && !hidden.has(p.id)) : undefined
  if (pageTarget) {
    const inner = pageTarget.children.map(cid => renderNode(cid, '  ')).join('')
    return `<canvas id="${escapeXml(pageTarget.id)}" name="${escapeXml(pageTarget.name)}">\n${inner}</canvas>${truncated ? `\n<!-- truncated at ${maxNodes} nodes -->` : ''}`
  }
  const lines = userPages(doc).filter(page => !hidden.has(page.id)).map(page => {
    const isCurrent = page.id === editor.state.page
    if (!isCurrent) {
      return `<canvas id="${escapeXml(page.id)}" name="${escapeXml(page.name)}" children="${page.children.length}" />`
    }
    const inner = page.children.map(cid => renderNode(cid, '  ')).join('')
    return `<canvas id="${escapeXml(page.id)}" name="${escapeXml(page.name)}" current="true">\n${inner}</canvas>`
  })
  return `${lines.join('\n')}${truncated ? `\n<!-- truncated at ${maxNodes} nodes -->` : ''}`
}

function summarizeNode(node: DesignNode) {
  return {
    id: node.id,
    name: node.name,
    kind: node.kind,
    visible: node.visible,
    locked: node.locked,
    x: Math.round(node.transform[4] * 100) / 100,
    y: Math.round(node.transform[5] * 100) / 100,
    width: Math.round(node.width * 100) / 100,
    height: Math.round(node.height * 100) / 100,
    opacity: node.opacity,
    radii: node.radii,
    fills: node.fills.filter(f => f.visible).map(f => (f.kind === 'solid' ? { kind: 'solid', color: f.color, opacity: f.opacity } : { kind: f.kind })),
    strokes: node.strokes.filter(s => s.visible).map(s => ({ width: s.width, align: s.align, color: s.paint.kind === 'solid' ? s.paint.color : s.paint.kind })),
    ...(node.effects.some(e => e.visible) ? { effects: node.effects.filter(e => e.visible).map(e => e.kind) } : {}),
    ...(node.styleRefs && Object.keys(node.styleRefs).length ? { styleRefs: node.styleRefs } : {}),
    ...(node.kind === 'frame' && (node.layoutGrids?.length || node.layoutGrid) ? { layoutGridCount: node.layoutGrids?.length ?? 1 } : {}),
    ...(node.kind === 'text' ? { text: node.text, fontSize: node.fontSize, textStyle: node.textStyle } : {}),
    childCount: node.children.length,
    children: node.children.slice(0, 40),
  }
}

export interface ExternalMcpSnapshot {
  name: string
  connected: boolean
  trustLevel: 'ask' | 'read-auto' | 'auto'
  tools: Array<{
    name: string
    description: string
    inputSchema: Record<string, unknown>
    annotations?: Record<string, unknown>
    danger: 'safe' | 'dangerous'
  }>
}

export interface SkillSummary {
  name: string
  title: string
  description: string
  builtin: boolean
  enabled: boolean
}

type ToolSearchMeta = {
  name: string
  description: string
  group: string | undefined
  server: string | undefined
  hay: string
  nameLower: string
}
const toolSearchMetaCache = new WeakMap<AgentToolSpec, ToolSearchMeta>()
function toolSearchMeta(tool: AgentToolSpec): ToolSearchMeta {
  const cached = toolSearchMetaCache.get(tool)
  if (cached && cached.name === tool.name && cached.description === tool.description &&
      cached.group === tool.group && cached.server === tool.server) return cached
  const next: ToolSearchMeta = {
    name: tool.name,
    description: tool.description,
    group: tool.group,
    server: tool.server,
    hay: `${tool.name} ${tool.description} ${tool.group} ${tool.server}`.toLowerCase(),
    nameLower: tool.name.toLowerCase(),
  }
  toolSearchMetaCache.set(tool, next)
  return next
}

export class DesignMcpBridge {
  private readonly backend: OperationBackend
  private readonly designApiTools: AgentToolSpec[]
  private externalServers: ExternalMcpSnapshot[] = []
  private skills: SkillSummary[] = []
  private activeMemories: DesignMemoryItem[] = []
  private activeKnowledgeHits: DesignKnowledgeHit[] = []
  private readonly editor: Editor
  private readonly desktop?: DesktopBridge | null
  private readonly capturePreview: typeof captureDesignPreview
  private facadeToolCache: AgentToolSpec[] | null = null
  private allToolCache: AgentToolSpec[] | null = null
  private toolByName = new Map<string, AgentToolSpec>()
  private toolCatalogDirty = true

  constructor(editor: Editor, desktop?: DesktopBridge | null, capturePreview: typeof captureDesignPreview = captureDesignPreview) {
    this.editor = editor
    this.desktop = desktop
    this.capturePreview = capturePreview
    const api = createEditorDesignAutomation(editor)
    this.backend = new OperationBackend({
      capabilities: api.capabilities(),
      execute: (request: unknown) => api.execute(request as Parameters<typeof api.execute>[0]),
    })
    this.designApiTools = this.backend.listTools().map(tool => {
      const readOnly = tool.annotations?.readOnlyHint === true
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        readOnly,
        danger: readOnly ? 'safe' : 'dangerous',
        source: 'design-api' as const,
        server: 'futureox-design',
        group: classifyDesignApiGroup(tool.name),
      }
    })
  }

  captureSnapshot(): Map<string, LayerSnapshot> {
    return captureCanvasSnapshot(this.editor)
  }

  diffSnapshot(before: Map<string, LayerSnapshot>, toolName?: string): DesignChangeItem[] {
    return diffCanvasSnapshots(before, captureCanvasSnapshot(this.editor, false), toolName)
  }

  async refreshExternalAndSkills(): Promise<{ externalServers: ExternalMcpSnapshot[]; skills: SkillSummary[] }> {
    const [mcpRes, skillsRes] = await Promise.all([
      this.desktop?.externalMcp?.list().catch(() => null),
      this.desktop?.designSkills?.list().catch(() => null),
    ])
    if (mcpRes?.status === 'ok' && Array.isArray(mcpRes.servers)) {
      this.externalServers = mcpRes.servers
      this.toolCatalogDirty = true
    }
    if (skillsRes?.status === 'ok' && Array.isArray(skillsRes.skills)) {
      this.skills = skillsRes.skills
    }
    return { externalServers: this.externalServers, skills: this.skills }
  }

  async refreshContextCaches(query = '', includeKnowledge = false): Promise<void> {
    const [, mems, kbHits] = await Promise.all([
      this.refreshExternalAndSkills(),
      searchDesignMemories(query, 10, this.desktop).catch(() => []),
      includeKnowledge && query.trim()
        ? searchDesignKnowledge(query, 4, this.desktop).catch(() => [])
        : Promise.resolve([]),
    ])
    this.activeMemories = mems
    this.activeKnowledgeHits = kbHits
  }

  getActiveMemories(): DesignMemoryItem[] {
    return this.activeMemories
  }

  getActiveKnowledgeHits(): DesignKnowledgeHit[] {
    return this.activeKnowledgeHits
  }

  getSkills(): SkillSummary[] {
    return this.skills.filter(s => s.enabled)
  }

  getExternalServers(): ExternalMcpSnapshot[] {
    return this.externalServers
  }

  getDesignApiCount(): number {
    return this.designApiTools.length
  }

  private facadeTools(): AgentToolSpec[] {
    if (this.facadeToolCache) return this.facadeToolCache
    const tools: AgentToolSpec[] = [
      {
        name: 'get_selection',
        description: 'Read the active page, current selection nodes (bounds, fills, strokes, text), and fresh documentId/session/revision fence for mutations.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        readOnly: true,
        danger: 'safe',
        source: 'facade',
        server: 'futureox-figma-mcp',
        group: 'core',
      },
      {
        name: 'get_metadata',
        description: 'Lightweight XML outline of pages or a specific node subtree (ids, names, types, positions, sizes, text previews). Omit nodeId to inspect current page.',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Optional page ID or node ID to inspect.' },
          },
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'facade',
        server: 'futureox-figma-mcp',
        group: 'core',
      },
      {
        name: 'get_design_context',
        description: 'Read detailed design attributes (geometry, fills, strokes, typography, layout, children) of a node or current selection.',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Target node ID. Defaults to first selected node.' },
          },
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'facade',
        server: 'futureox-figma-mcp',
        group: 'core',
      },
      {
        name: 'get_screenshot',
        description: 'Capture a real rendered PNG screenshot of a node or the active page so you can visually verify layout, contrast, spacing, and typography.',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Optional node ID to screenshot. Omit to capture the active page or selection.' },
            scale: { type: 'number', description: 'Render scale (0.5 to 2, default 1).' },
          },
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'facade',
        server: 'futureox-figma-mcp',
        group: 'core',
      },
      {
        name: 'get_variable_defs',
        description: 'Read design variables and styles defined in the document or referenced on a node.',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Optional node ID to filter variable bindings.' },
          },
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'facade',
        server: 'futureox-figma-mcp',
        group: 'core',
      },
      {
        name: 'search_design_system',
        description: 'Search document components, styles, and design variables by keyword.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Keyword to match component, style, or variable names.' },
          },
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'facade',
        server: 'futureox-figma-mcp',
        group: 'core',
      },
      {
        name: 'design_tool_search',
        description: `Search and unlock additional tools from the full catalog of ${this.designApiTools.length} Design API operations and connected external MCP servers by keyword (e.g. "variable", "vector", "boolean", "animation", "export", "component", "text"). Discovered tools immediately become callable on the next step.`,
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Keyword or capability to search for.' },
            limit: { type: 'integer', description: 'Max tools to unlock and return (default 12, max 24).' },
          },
          required: ['query'],
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'facade',
        server: 'futureox-figma-mcp',
        group: 'core',
      },
      {
        name: 'design_skill_load',
        description: 'Load full Markdown workflow instructions for an installed design skill (SKILL.md) by name.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Skill name from the skills catalog.' },
          },
          required: ['name'],
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'skill',
        server: 'futureox-skills',
        group: 'core',
      },
      {
        name: 'design_memory_save',
        description: 'Save a durable user design preference, brand color, typography rule, or component habit to local Design Memory (never store secrets).',
        inputSchema: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'Concise factual design rule or preference (1-800 chars).' },
            category: { type: 'string', enum: ['brand', 'color', 'typography', 'layout', 'component', 'preference'] },
            pinned: { type: 'boolean', description: 'Pin high-priority brand rules so they always stay in context.' },
          },
          required: ['content'],
          additionalProperties: false,
        },
        // Persists to disk and is injected into later system prompts, so it is a
        // write: plan mode and permission prompts must gate it like any mutation.
        readOnly: false,
        danger: 'dangerous',
        source: 'memory',
        server: 'futureox-memory',
        group: 'core',
      },
      {
        name: 'design_memory_search',
        description: 'Search local Design Memory for saved brand tokens, typography habits, or past design preferences.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Optional search keywords. Omit to list pinned & recent memories.' },
            limit: { type: 'integer', description: 'Max memories to return (default 8).' },
          },
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'memory',
        server: 'futureox-memory',
        group: 'core',
      },
      {
        name: 'design_knowledge_search',
        description: 'Search the local offline Design Knowledge Base (Markdown design systems, brand guidelines, component specs) via BM25 + CJK retrieval.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query (e.g. "button height", "主色 对比度", "spacing grid").' },
            limit: { type: 'integer', description: 'Max chunks to return (default 5).' },
          },
          required: ['query'],
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'knowledge',
        server: 'futureox-kb',
        group: 'core',
      },
      {
        name: 'design_task_plan',
        description: 'Create or update a visible multi-step design task checklist in the UI for complex page builds, refactors, or audits.',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short checklist title.' },
            steps: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  title: { type: 'string' },
                  status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'failed'] },
                  note: { type: 'string' },
                },
                required: ['title', 'status'],
              },
            },
            constraints: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional constraints that bound how the plan may be executed.',
            },
          },
          required: ['title', 'steps'],
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'plan',
        server: 'futureox-plan',
        group: 'core',
      },
      {
        name: 'design_parallel_audit',
        description: 'Run 3 parallel automated design auditors simultaneously on the target page or selection: (1) Design System & 8px Grid, (2) WCAG 2.1 Contrast & Accessibility, (3) Layout & Overlap Hierarchy. Returns actionable issues with layer IDs.',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Optional page or container node ID. Defaults to active page.' },
          },
          additionalProperties: false,
        },
        readOnly: true,
        danger: 'safe',
        source: 'audit',
        server: 'futureox-audit',
        group: 'core',
      },
    ]

    if (this.desktop?.designAi) {
      tools.push(
        {
          name: 'design_image_generate',
          description: 'Generate 1 to 4 AI visual asset variants using the configured Seedream image generator and place them on the canvas atomically (single undo step). Returns created frameIds and layer summary without inline base64.',
          inputSchema: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'Detailed visual prompt describing the image to generate.' },
              size: { type: 'string', enum: ['1K', '1.5K', '2K'], description: 'Output resolution preset. Must be exactly 1K, 1.5K, or 2K (default 2K). Never pass pixel dimensions like 1024x1024.' },
              model: { type: 'string', enum: ['pro', 'flash'], description: 'Seedream model tier (default pro).' },
              count: { type: 'integer', minimum: 1, maximum: 4, description: 'Host-bounded number of image variants to generate in one prompt (1 to 4, default 1).' },
            },
            required: ['prompt'],
            additionalProperties: false,
          },
          readOnly: false,
          danger: 'dangerous',
          source: 'image-ai',
          server: 'futureox-seedream',
          group: 'image',
        },
        {
          name: 'design_image_decompose',
          description: 'Decompose the selected raster image layer (single embedded PNG/JPEG fill) into editable foreground/background layers using AI, placing the result on the canvas as a new frame. Select one image layer first.',
          inputSchema: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'Optional layer separation guidance.' },
              model: { type: 'string', enum: ['pro', 'flash'], description: 'Seedream model tier (default pro).' },
            },
            additionalProperties: false,
          },
          readOnly: false,
          danger: 'dangerous',
          source: 'image-ai',
          server: 'futureox-seedream',
          group: 'image',
        },
      )
    }

    this.facadeToolCache = tools
    return tools
  }

  private externalTools(): AgentToolSpec[] {
    const out: AgentToolSpec[] = []
    for (const server of this.externalServers) {
      if (!server.connected) continue
      for (const tool of server.tools) {
        const readOnly = tool.danger === 'safe'
        out.push({
          name: `mcp__${server.name}__${tool.name}`,
          description: `[External MCP: ${server.name}] ${tool.description || tool.name}`,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          readOnly,
          danger: tool.danger,
          source: 'external-mcp',
          server: server.name,
          group: 'external_mcp',
          externalToolName: tool.name,
          trustLevel: server.trustLevel,
        })
      }
    }
    return out
  }

  private ensureToolCatalog(): AgentToolSpec[] {
    if (this.toolCatalogDirty || !this.allToolCache) {
      const all = [...this.facadeTools(), ...this.designApiTools, ...this.externalTools()]
      this.allToolCache = all
      const byName = new Map<string, AgentToolSpec>()
      for (const tool of all) if (!byName.has(tool.name)) byName.set(tool.name, tool)
      this.toolByName = byName
      this.toolCatalogDirty = false
    }
    return this.allToolCache
  }

  allTools(): AgentToolSpec[] {
    return this.ensureToolCatalog()
  }

  /** Returns the currently unlocked tool subset for the LLM step (monotonic gating). */
  activeTools(gate: DesignToolGate): AgentToolSpec[] {
    const all = this.allTools()
    const picked: AgentToolSpec[] = []
    const seen = new Set<string>()
    for (const tool of all) {
      if (isGateToolUnlocked(gate, tool) && !seen.has(tool.name)) {
        seen.add(tool.name)
        picked.push(tool)
      }
    }
    return picked
  }

  findTool(name: string): AgentToolSpec | undefined {
    this.ensureToolCatalog()
    return this.toolByName.get(name)
  }

  /** Builds a concise, high-signal system prompt documenting live canvas state + MCP + skills. */
  buildSystemPrompt(targetPageId: string, gate: DesignToolGate, selection?: readonly string[]): string {
    const doc = this.editor.state.doc
    const fence = agentFence(this.editor)
    const pages = userPages(doc)
    const currentPage = pages.find(p => p.id === this.editor.state.page)
    const targetPage = pages.find(p => p.id === targetPageId) || currentPage
    const selNodes = (selection ?? this.editor.state.selection)
      .map(id => doc.nodes[id])
      .filter((n): n is DesignNode => Boolean(n))
      .slice(0, 10)
      .map(n => `${n.name} (${n.kind}, id=${n.id}, ${Math.round(n.width)}×${Math.round(n.height)})`)
    const enabledSkills = this.getSkills()
    const skillsBlock = enabledSkills.length
      ? `\n可用设计技能（需要详细步骤时可调用 design_skill_load）：\n${enabledSkills.map(s => `- ${s.name}: ${s.description}`).join('\n')}`
      : ''
    const extConnected = this.externalServers.filter(s => s.connected)
    const extBlock = extConnected.length
      ? `\n已连接外部 MCP 服务器：${extConnected.map(s => `${s.name}(${s.tools.length} 工具)`).join('、')}`
      : ''
    const memoryBlock = this.activeMemories.length
      ? `\n本地长期设计记忆（请在设计中遵循，如有新偏好可调用 design_memory_save 记录）：\n${this.activeMemories.slice(0, 10).map(m => `- [${m.category}${m.pinned ? '·置顶' : ''}] ${m.content}`).join('\n')}`
      : ''
    const kbBlock = this.activeKnowledgeHits.length
      ? `\n本地设计规范知识库命中片段（可调用 design_knowledge_search 深入检索）：\n${this.activeKnowledgeHits.slice(0, 4).map(h => `- 《${h.title} / ${h.heading}》: ${truncateText(h.text, 320)}`).join('\n')}`
      : ''
    const activeCount = this.activeTools(gate).length

    return [
      '你是 Futureox Design 的内置 Figma 级 AI 设计助手，直接连接到当前画布的实时 MCP 工具系统。',
      '工作原则：',
      '1. 先读后写：修改画布前，先用 get_selection / get_metadata / get_design_context / design_node_get 读取真实图层 ID 与属性，不要臆造节点 ID。',
      '2. 原子批量写入：多项关联设计修改尽量合并到单次 design_batch_apply，确保单步撤销（Undo）与版本锁一致。',
      '3. 视觉与规范自检：完成重要设计改动后，可用 design_parallel_audit 并行检查设计规范、WCAG 对比度与布局重叠，或调用 get_screenshot 视觉复核。',
      '4. 工具发现与任务清单：多步骤复杂任务可用 design_task_plan 展示实时进度；系统内置 ' + this.designApiTools.length + ' 个 Design API 工具，可调用 design_tool_search 按关键词即时解锁。',
      '5. 引用图层时用反引号包裹节点 ID（如 `node_id`），用户可直接点击定位到画布图层。',
      '6. 深度样式：共享样式覆盖颜色/文字/效果/布局网格。先用 design_style_list / design_style_get 读取；用 design_style_create、design_style_update、design_style_delete、design_style_apply、design_style_unapply 管理并应用；用 design_style_bindVariable / design_style_unbindVariable 绑定或解除样式级变量（布局网格样式仅应用于 frame，且会替换单值 layoutGrid）。',
      '',
      `当前文档：${doc.name} (documentId=${fence.documentId}, session=${fence.session}, revision=${fence.revision})`,
      `当前页：${currentPage?.name || '未命名'} (${currentPage?.id || ''}) · 目标页：${targetPage?.name || '未命名'} (${targetPage?.id || ''})`,
      `文档页面列表：${pages.map(p => `${p.name}(${p.id})`).join('、')}`,
      `当前选中：${selNodes.length ? selNodes.join('；') : '无'}`,
      `MCP 工具就绪：当前激活 ${activeCount} / ${this.allTools().length}（内置 Design API ${this.designApiTools.length} + Figma Facade + 记忆/知识库/并行审计 + 外部 MCP）。${extBlock}${skillsBlock}${memoryBlock}${kbBlock}`,
    ].join('\n')
  }

  async executeTool(
    name: string,
    args: Record<string, unknown>,
    gate: DesignToolGate,
    context: ToolExecutionContext | AbortSignal | null | undefined = {},
    explicitSelection?: readonly string[],
  ): Promise<ToolExecutionResult> {
    const safeContext = context ?? {}
    const isSignal = typeof safeContext === 'object'
      && typeof (safeContext as AbortSignal).aborted === 'boolean'
      && typeof (safeContext as AbortSignal).addEventListener === 'function'
    const options: ToolExecutionContext = isSignal
      ? { signal: safeContext as AbortSignal, selection: explicitSelection }
      : { ...(safeContext as ToolExecutionContext), selection: (safeContext as ToolExecutionContext).selection ?? explicitSelection }
    if (options.signal?.aborted) {
      const image = name.startsWith('design_image_')
      const code = image ? 'DESIGN_AI_CANCELLED' : 'AGENT_CANCELLED'
      const message = image ? '图片任务已取消。' : '已停止生成。'
      const payload = { ok: false, cancelled: true, code, error: { code, message } }
      return { ok: false, data: payload, output: JSON.stringify(payload), error: message }
    }
    if (isUnsupportedBranchingMergeMethod(name)) {
      const failure = createUnsupportedBranchingMergeError(name)
      return {
        ok: false,
        data: failure,
        output: JSON.stringify(failure),
        error: failure.error.message,
      }
    }
    if (name === 'design_image_object_edit' || name === 'design_image_inpaint' || name === 'design_image_generative_fill') {
      const diag = createUnsupportedFeatureDiagnostic('ai_object_select_inpaint')
      const payload = { ok: false, error: diag }
      return {
        ok: false,
        data: payload,
        output: JSON.stringify(payload),
        error: diag.message,
      }
    }
    const spec = this.findTool(name)
    if (!spec) {
      return { ok: false, output: JSON.stringify({ ok: false, error: `Unknown tool: ${name}. Try design_tool_search.` }), error: `Unknown tool: ${name}` }
    }
    if (!isGateToolUnlocked(gate, spec)) {
      const msg = `工具 ${name} 尚未在当前会话门禁中解锁，请先调用 design_tool_search 按需解锁。`
      const payload = { ok: false, code: 'TOOL_LOCKED', tool: name, group: spec.group, error: msg }
      return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
    }
    if (!spec.readOnly && (options.readOnly === true || (this.editor.readOnly && (spec.source === 'design-api' || spec.source === 'image-ai')))) {
      const msg = this.editor.readOnly && this.editor.readOnlyMessage
        ? this.editor.readOnlyMessage
        : '当前文档或会话处于只读模式，已拒绝写入操作。'
      const payload = { ok: false, code: 'READ_ONLY', tool: name, error: msg }
      return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
    }

    try {
      // 1. High-level Facade & Meta Tools
      if (name === 'get_selection') {
        const fence = agentFence(this.editor)
        const doc = this.editor.state.doc
        const hidden = protectedPageIds(doc)
        const page = doc.pages.find(p => p.id === this.editor.state.page && !hidden.has(p.id))
        const selection = (options.selection ?? this.editor.state.selection).filter(id => !isProtectedTarget(this.editor, id))
        const nodes = selection
          .map(id => doc.nodes[id])
          .filter((n): n is DesignNode => Boolean(n))
          .slice(0, 20)
          .map(summarizeNode)
        const data = {
          documentId: fence.documentId,
          session: fence.session,
          revision: fence.revision,
          page: page ? { id: page.id, name: page.name, childCount: page.children.length } : null,
          selectionCount: selection.length,
          selection: nodes,
        }
        return { ok: true, data, output: JSON.stringify(data) }
      }

      if (name === 'get_metadata') {
        const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined
        if (nodeId && isProtectedTarget(this.editor, nodeId)) {
          const msg = `目标 ${nodeId} 属于受保护的内部/外部库页面，不可读取。`
          const payload = { ok: false, code: 'PROTECTED_PAGE', error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
        }
        const xml = buildMetadataXml(this.editor, nodeId)
        const fence = agentFence(this.editor)
        return {
          ok: true,
          data: { ...fence, xml },
          output: `<!-- documentId=${fence.documentId} session=${fence.session} revision=${fence.revision} -->\n${xml}`,
        }
      }

      if (name === 'get_design_context') {
        const explicitId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined
        if (explicitId && isProtectedTarget(this.editor, explicitId)) {
          const msg = `目标 ${explicitId} 属于受保护的内部/外部库页面，不可读取。`
          const payload = { ok: false, code: 'PROTECTED_PAGE', error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
        }
        const hidden = protectedPageIds(this.editor.state.doc)
        const targetId =
          explicitId ||
          (options.selection ?? this.editor.state.selection).find(id => !isProtectedTarget(this.editor, id)) ||
          this.editor.state.doc.pages.find(p => p.id === this.editor.state.page && !hidden.has(p.id))?.children[0]
        if (!targetId) {
          return { ok: true, output: JSON.stringify({ empty: true, message: '当前页面或选区没有图层' }) }
        }
        if (isProtectedTarget(this.editor, targetId)) {
          const msg = `目标 ${targetId} 属于受保护的内部/外部库页面，不可读取。`
          const payload = { ok: false, code: 'PROTECTED_PAGE', error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
        }
        const node = this.editor.state.doc.nodes[targetId]
        if (!node) {
          return { ok: false, output: JSON.stringify({ ok: false, error: `节点 ${targetId} 不存在` }), error: `节点 ${targetId} 不存在` }
        }
        const fence = agentFence(this.editor)
        const detail = summarizeNode(node)
        const childSummaries = node.children
          .slice(0, 24)
          .map(cid => this.editor.state.doc.nodes[cid])
          .filter((c): c is DesignNode => Boolean(c))
          .map(summarizeNode)
        const data = { ...fence, node: detail, children: childSummaries }
        return { ok: true, data, output: JSON.stringify(data), affectedNodeIds: [targetId] }
      }

      if (name === 'get_screenshot') {
        const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim()
          ? args.nodeId.trim()
          : (options.selection ?? this.editor.state.selection).find(id => !isProtectedTarget(this.editor, id))
        if (nodeId && isProtectedTarget(this.editor, nodeId)) {
          const msg = `目标 ${nodeId} 属于受保护的内部/外部库页面，不可截图。`
          const payload = { ok: false, code: 'PROTECTED_PAGE', error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
        }
        const scale = typeof args.scale === 'number' && args.scale > 0 && args.scale <= 2 ? args.scale : 1
        const pageId = nodeId ? findNodePageId(this.editor, nodeId) ?? this.editor.state.page : this.editor.state.page
        if (pageId && isProtectedTarget(this.editor, pageId)) {
          const msg = `页面 ${pageId} 属于受保护的内部/外部库页面，不可截图。`
          const payload = { ok: false, code: 'PROTECTED_PAGE', error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
        }
        try {
          // Capture through the shared product CPU exporter. `design_preview_capture`
          // is only registered on the desktop automation bridge, not on the
          // in-editor operation backend, so calling it here returned
          // "Unknown design tool" for every screenshot entry point.
          const preview = await this.capturePreview(this.editor.state.doc, {
            pageId,
            format: 'png',
            scale,
            ...(nodeId ? { nodeIds: [nodeId] } : {}),
          })
          const images: ToolExecutionImage[] = [{ mimeType: preview.mimeType, data: preview.dataUrl }]
          const summary = {
            ok: true,
            nodeId: nodeId || pageId,
            width: preview.width,
            height: preview.height,
            hasImage: true,
          }
          return { ok: true, data: summary, images, output: JSON.stringify(summary), affectedNodeIds: nodeId ? [nodeId] : [] }
        } catch (failure) {
          const message = failure instanceof Error && failure.message
            ? `截图渲染失败：${failure.message}`
            : '截图渲染失败'
          return { ok: false, output: JSON.stringify({ ok: false, error: message }), error: message }
        }
      }

      if (name === 'get_variable_defs') {
        const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined
        if (nodeId && isProtectedTarget(this.editor, nodeId)) {
          const msg = `目标 ${nodeId} 属于受保护的内部/外部库页面，不可读取变量与样式。`
          const payload = { ok: false, code: 'PROTECTED_PAGE', error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
        }
        if (nodeId && !this.editor.state.doc.nodes[nodeId]) {
          const msg = `节点 ${nodeId} 不存在`
          return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg }
        }
        const [varsRes, stylesRes, nodeRes] = await Promise.all([
          this.backend.callTool('design_variable_list', { params: {} }).catch(() => null),
          this.backend.callTool('design_style_list', { params: {} }).catch(() => null),
          nodeId ? this.backend.callTool('design_node_get', { params: { id: nodeId } }).catch(() => null) : Promise.resolve(null),
        ])
        const listOf = (value: unknown) => Array.isArray(value) ? value : Array.isArray((value as { items?: unknown[] })?.items) ? (value as { items: unknown[] }).items : []
        const rawNode = (nodeRes as { result?: unknown } | null)?.result
        const nodeRecord = rawNode && typeof rawNode === 'object' ? rawNode as Record<string, unknown> : undefined
        const node = nodeRecord && typeof nodeRecord.node === 'object' ? nodeRecord.node as Record<string, unknown> : nodeRecord
        const bindings = node && typeof node.bindings === 'object' && node.bindings ? node.bindings as Record<string, unknown> : undefined
        const styleRefs = node && typeof node.styleRefs === 'object' && node.styleRefs ? node.styleRefs as Record<string, unknown> : undefined
        const boundIds = new Set([...Object.values(bindings ?? {}), ...Object.values(styleRefs ?? {})].filter((value): value is string => typeof value === 'string'))
        const variables = listOf((varsRes as { result?: unknown } | null)?.result)
        const styles = listOf((stylesRes as { result?: unknown } | null)?.result)
        // Shared styles can carry their own variable bindings. Resolve those
        // direct bindings and alias targets together with node bindings so the
        // assistant sees the full token graph for deep styles.
        if (nodeId) {
          for (const style of styles) {
            if (!style || typeof style !== 'object') continue
            const record = style as { id?: unknown; bindings?: unknown }
            if (typeof record.id !== 'string' || !boundIds.has(record.id) || !record.bindings || typeof record.bindings !== 'object') continue
            for (const variableId of Object.values(record.bindings as Record<string, unknown>)) {
              if (typeof variableId === 'string' && variableId) boundIds.add(variableId)
            }
          }
          const byId = new Map(variables.filter(item => item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string').map(item => [(item as { id: string }).id, item]))
          const pending = [...boundIds]
          const seen = new Set<string>()
          while (pending.length && seen.size < 256) {
            const id = pending.pop()
            if (id === undefined || seen.has(id)) continue
            seen.add(id)
            const value = byId.get(id) as { values?: Record<string, unknown> } | undefined
            for (const modeValue of Object.values(value?.values ?? {})) {
              if (modeValue && typeof modeValue === 'object' && typeof (modeValue as { alias?: unknown }).alias === 'string') {
                const alias = (modeValue as { alias: string }).alias
                if (!boundIds.has(alias)) boundIds.add(alias)
                pending.push(alias)
              }
            }
          }
        }
        const data = {
          ...(nodeId ? { nodeId } : {}),
          variables: nodeId ? variables.filter(item => item && typeof item === 'object' && boundIds.has(String((item as { id?: unknown }).id))) : variables,
          styles: nodeId ? styles.filter(item => item && typeof item === 'object' && boundIds.has(String((item as { id?: unknown }).id))) : styles,
          ...(nodeId ? { bindings: bindings ?? {}, styleRefs: styleRefs ?? {} } : {}),
        }
        return { ok: true, data, output: boundedJson(data) }
      }

      if (name === 'search_design_system') {
        const query = String(args.query || '').trim().toLowerCase()
        const [varsRes, stylesRes, compsRes] = await Promise.all([
          this.backend.callTool('design_variable_list', { params: {} }).catch(() => null),
          this.backend.callTool('design_style_list', { params: {} }).catch(() => null),
          this.backend.callTool('design_component_list', { params: {} }).catch(() => null),
        ])
        const filterList = (val: unknown) => {
          const arr = Array.isArray(val) ? val : Array.isArray((val as { items?: unknown[] })?.items) ? (val as { items: unknown[] }).items : []
          if (!query) return arr.slice(0, 30)
          const matches: unknown[] = []
          for (const item of arr) {
            if (!JSON.stringify(item).toLowerCase().includes(query)) continue
            matches.push(item)
            if (matches.length === 30) break
          }
          return matches
        }
        const data = {
          query,
          components: filterList((compsRes as { result?: unknown } | null)?.result),
          styles: filterList((stylesRes as { result?: unknown } | null)?.result),
          variables: filterList((varsRes as { result?: unknown } | null)?.result),
        }
        return { ok: true, data, output: boundedJson(data) }
      }

      if (name === 'design_tool_search') {
        const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
        const tokens = query.split(/[\s,._-]+/).filter(Boolean)
        const all = this.allTools()
        if (!query || !tokens.length) {
          const msg = '请提供非空的工具搜索关键词（query）。'
          return {
            ok: false,
            data: { unlocked: [], totalCatalog: all.length, code: 'INVALID_QUERY' },
            output: JSON.stringify({ ok: false, code: 'INVALID_QUERY', error: msg, tools: [] }),
            error: msg,
          }
        }
        const limit = Math.min(24, Math.max(1, Number(args.limit) || 12))
        const scored = all
          .map(tool => {
            const meta = toolSearchMeta(tool)
            let score = 0
            if (meta.nameLower.includes(query)) score += 6
            for (const tok of tokens) {
              if (meta.nameLower.includes(tok)) score += 3
              else if (meta.hay.includes(tok)) score += 1
            }
            return { tool, score }
          })
          .filter(x => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
        for (const item of scored) {
          gate.unlockTool(item.tool.name)
        }
        const unlocked = scored.map(({ tool }) => ({
          name: tool.name,
          description: truncateText(tool.description, 180),
          readOnly: tool.readOnly,
          server: tool.server,
        }))
        return {
          ok: true,
          data: { unlocked, totalCatalog: all.length },
          output: JSON.stringify({
            message: `Unlocked ${unlocked.length} tool(s). They are now callable on the next turn.`,
            tools: unlocked,
          }),
        }
      }

      if (name === 'design_skill_load') {
        const skillName = String(args.name || '').trim()
        if (!this.desktop?.designSkills) {
          return { ok: false, output: JSON.stringify({ ok: false, error: '当前环境未挂载技能库' }), error: '当前环境未挂载技能库' }
        }
        const res = await this.desktop.designSkills.load({ name: skillName })
        if (res.status !== 'ok') {
          const msg = res.status === 'error' ? res.message : '加载技能失败'
          return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg }
        }
        if (res.skill.enabled === false) {
          const msg = `设计技能「${res.skill.name || skillName}」已停用，未加载。`
          return { ok: false, output: JSON.stringify({ ok: false, error: msg, code: 'SKILL_DISABLED' }), error: msg }
        }
        return {
          ok: true,
          data: { name: res.skill.name, title: res.skill.title },
          output: res.skill.body,
        }
      }

      if (name === 'design_memory_save') {
        const res = await addDesignMemory(
          {
            content: String(args.content || ''),
            category: (args.category as DesignMemoryCategory) || 'preference',
            pinned: Boolean(args.pinned),
            source: 'agent',
          },
          this.desktop,
        )
        if (!res.ok) {
          return { ok: false, output: JSON.stringify({ ok: false, error: res.error }), error: res.error }
        }
        this.activeMemories = await searchDesignMemories('', 10, this.desktop).catch(() => this.activeMemories)
        return {
          ok: true,
          data: res.item,
          output: JSON.stringify({ ok: true, saved: res.item, deduplicated: Boolean(res.deduplicated) }),
        }
      }

      if (name === 'design_memory_search') {
        const hits = await searchDesignMemories(
          typeof args.query === 'string' ? args.query : '',
          typeof args.limit === 'number' ? args.limit : 8,
          this.desktop,
        )
        return { ok: true, data: { hits }, output: JSON.stringify({ ok: true, count: hits.length, hits }) }
      }

      if (name === 'design_knowledge_search') {
        const query = String(args.query || '').trim()
        const hits = await searchDesignKnowledge(query, typeof args.limit === 'number' ? args.limit : 5, this.desktop)
        return {
          ok: true,
          data: { query, hits },
          output: boundedJson({ ok: true, query, count: hits.length, hits }),
        }
      }

      if (name === 'design_task_plan') {
        const title = String(args.title || '设计任务计划').trim()
        const rawSteps = Array.isArray(args.steps) ? args.steps : []
        const steps: TaskPlanStep[] = rawSteps.slice(0, 12).map((item, idx) => {
          const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
          const rawStatus = String(rec.status || 'pending')
          const status: TaskPlanStep['status'] =
            rawStatus === 'in_progress' || rawStatus === 'completed' || rawStatus === 'failed'
              ? rawStatus
              : 'pending'
          return {
            id: typeof rec.id === 'string' && rec.id ? rec.id : `step-${idx + 1}`,
            title: String(rec.title || `步骤 ${idx + 1}`),
            status,
            ...(typeof rec.note === 'string' && rec.note ? { note: rec.note } : {}),
          }
        })
        const constraints = Array.isArray(args.constraints)
          ? args.constraints
              .filter((item): item is string => typeof item === 'string')
              .map(item => item.trim().slice(0, 500))
              .filter(Boolean)
              .slice(0, 12)
          : []
        const taskPlan: TaskPlanState = {
          title,
          steps,
          ...(constraints.length > 0 ? { constraints } : {}),
          updatedAt: Date.now(),
        }
        return {
          ok: true,
          data: { taskPlan },
          output: JSON.stringify({ ok: true, taskPlan }),
        }
      }

      if (name === 'design_parallel_audit') {
        const targetId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined
        const effectiveTarget = targetId ?? this.editor.state.page
        if (effectiveTarget && isProtectedTarget(this.editor, effectiveTarget)) {
          const msg = targetId
            ? `目标 ${targetId} 属于受保护的内部/外部库页面，不可审计。`
            : `当前页面 ${effectiveTarget} 属于受保护的内部/外部库页面，不可审计。`
          const payload = { ok: false, code: 'PROTECTED_PAGE', error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
        }
        const report = await runParallelDesignAudit(this.editor, targetId)
        return {
          ok: true,
          data: report,
          affectedNodeIds: report.affectedNodeIds,
          output: boundedJson(report),
        }
      }

      // 2. Seedream AI Image Tools
      if (spec.source === 'image-ai' && this.desktop?.designAi) {
        return this.runImageAiTool(name === 'design_image_decompose' ? 'decompose' : 'generate', args, options.signal)
      }

      // 3. External MCP Server Tool Call (tainted!)
      if (spec.source === 'external-mcp' && this.desktop?.externalMcp) {
        const signal = options.signal
        const callId = `mcp-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
        const cancelHostCall = () => {
          try {
            const pending = this.desktop?.externalMcp?.cancel?.({ callId })
            if (pending && typeof (pending as Promise<unknown>).catch === 'function') void (pending as Promise<unknown>).catch(error => { void error })
          } catch (error) { void error }
        }
        let onAbort: (() => void) | undefined
        const callPromise = this.desktop.externalMcp.call({
          server: spec.server,
          tool: spec.externalToolName || name,
          arguments: args,
          callId,
        })
        let res: Awaited<typeof callPromise> | null
        try {
          if (signal) {
            const aborted = new Promise<null>(resolve => {
              onAbort = () => {
                cancelHostCall()
                resolve(null)
              }
              if (signal.aborted) onAbort()
              else signal.addEventListener('abort', onAbort, { once: true })
            })
            res = await Promise.race([callPromise, aborted])
          } else {
            res = await callPromise
          }
        } finally {
          if (signal && onAbort) signal.removeEventListener('abort', onAbort)
        }
        if (res === null) {
          const msg = '外部 MCP 调用已取消'
          const payload = { ok: false, cancelled: true, error: msg }
          return { ok: false, data: payload, output: JSON.stringify(payload), error: msg, mutated: false }
        }
        if (res.status !== 'ok') {
          const msg = res.status === 'error' ? res.message : '外部 MCP 调用失败'
          return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg, tainted: true, mutated: false }
        }
        const toolResult = res.result as Record<string, unknown> | null | undefined
        if (toolResult && typeof toolResult === 'object' && toolResult.isError === true) {
          const msg = extractExternalMcpError(toolResult)
          return {
            ok: false,
            error: msg,
            data: res.result,
            tainted: true,
            mutated: false,
            output: boundedJson({ ok: false, error: msg, result: res.result }),
          }
        }
        return {
          ok: true,
          data: res.result,
          tainted: true,
          mutated: !spec.readOnly,
          output: boundedJson(res.result),
        }
      }

      // 4. Native 147 Design API Operations via OperationBackend
      const fence = options.fence ?? agentFence(this.editor)
      // Accept the flat form the system prompt advertises (`kind`, `x`, … plus
      // optional documentId/session/expectedRevision) by moving every non-guard
      // field into `params`; an explicit params envelope is forwarded verbatim.
      let callArgs: Record<string, unknown>
      if (args && typeof args === 'object' && 'params' in args) callArgs = { ...args }
      else {
        const guards = new Set(['documentId', 'session', 'expectedRevision'])
        const source = args && typeof args === 'object' ? args : {}
        const params: Record<string, unknown> = {}, top: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(source)) (guards.has(key) ? top : params)[key] = value
        callArgs = Object.keys(top).length ? { ...top, params } : { params }
      }
      if (!spec.readOnly) {
        if (options.requireFence === true) {
          if (
            typeof callArgs.documentId !== 'string' ||
            !callArgs.documentId ||
            !Number.isSafeInteger(callArgs.session) ||
            !Number.isSafeInteger(callArgs.expectedRevision) ||
            (callArgs.expectedRevision as number) < 0
          ) {
            const msg = '写操作缺少显式并发围栏（documentId / session / expectedRevision）。'
            const payload = { ok: false, code: 'REVISION_REQUIRED', error: { code: 'REVISION_REQUIRED', message: msg } }
            return { ok: false, data: payload, output: JSON.stringify(payload), error: msg }
          }
        } else {
          if (callArgs.documentId === undefined) callArgs.documentId = fence.documentId
          if (callArgs.session === undefined) callArgs.session = fence.session
          if (callArgs.expectedRevision === undefined) callArgs.expectedRevision = fence.revision
        }
      }
      const raw = await this.backend.callTool(name, callArgs) as {
        ok?: boolean
        result?: unknown
        error?: { code?: string; message?: string }
      }
      if (!raw || raw.ok !== true) {
        const msg = explainApplyFailure(raw?.error)
        return {
          ok: false,
          data: raw,
          output: JSON.stringify({ ok: false, error: raw?.error || { message: msg }, hint: msg }),
          error: msg,
        }
      }
      const affected = extractNodeIds(raw.result)
      return {
        ok: true,
        data: raw.result,
        mutated: !spec.readOnly,
        affectedNodeIds: affected,
        output: boundedJson({ ok: true, revision: this.editor.state.version, result: raw.result }),
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg }
    }
  }

  private async runImageAiTool(mode: 'generate' | 'decompose', args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolExecutionResult> {
    const channel = this.desktop?.designAi
    if (!channel) {
      const payload = { ok: false, code: 'DESIGN_AI_UNAVAILABLE', error: { code: 'DESIGN_AI_UNAVAILABLE', message: '当前桌面桥接未启用图像生成服务。' } }
      return { ok: false, data: payload, output: JSON.stringify(payload), error: payload.error.message }
    }
    const imageError = (code: string, message: string, feature?: string): ToolExecutionResult => {
      const payload = { ok: false, code, ...(feature ? { feature } : {}), error: { code, ...(feature ? { feature } : {}), message } }
      return { ok: false, data: payload, output: JSON.stringify(payload), error: message }
    }
    const cancelledResult = (): ToolExecutionResult => {
      const payload = { ok: false, cancelled: true, code: 'DESIGN_AI_CANCELLED', error: { code: 'DESIGN_AI_CANCELLED', message: '图片任务已取消。' } }
      return { ok: false, data: payload, output: JSON.stringify(payload), error: '图片任务已取消。' }
    }
    if (
      'video' in args ||
      'videoUrl' in args ||
      (typeof args.mediaType === 'string' && /^video\//i.test(args.mediaType))
    ) {
      const diag = createUnsupportedFeatureDiagnostic('ai_video_reference')
      return imageError(diag.code, diag.message, diag.feature)
    }
    if (
      'mask' in args ||
      'selectionMask' in args ||
      'objectSelection' in args ||
      'inpaint' in args
    ) {
      const diag = createUnsupportedFeatureDiagnostic('ai_object_select_inpaint')
      return imageError(diag.code, diag.message, diag.feature)
    }
    const allowedKeys = mode === 'generate'
      ? new Set(['prompt', 'size', 'model', 'count'])
      : new Set(['prompt', 'model'])
    for (const key of Object.keys(args)) {
      if (!allowedKeys.has(key)) {
        return imageError('DESIGN_AI_INVALID', `不支持的参数：${key}。`)
      }
    }
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : args.prompt === undefined ? '' : ''
    if (args.prompt !== undefined && typeof args.prompt !== 'string') {
      return imageError('DESIGN_AI_INVALID', 'prompt 必须是字符串。')
    }
    if (mode === 'generate' && !prompt) {
      return imageError('DESIGN_AI_INVALID', '请提供非空的图片生成提示词 prompt。')
    }
    const rawModel = args.model ?? 'pro'
    if (rawModel !== 'pro' && rawModel !== 'flash') {
      return imageError('DESIGN_AI_INVALID', 'model 必须是 pro 或 flash。')
    }
    const rawSize = mode === 'decompose' ? '2K' : (args.size ?? '2K')
    if (rawSize !== '1K' && rawSize !== '1.5K' && rawSize !== '2K') {
      return imageError('DESIGN_AI_INVALID', 'size 必须是 1K、1.5K 或 2K。')
    }
    const rawCount = mode === 'generate' ? (args.count ?? 1) : 1
    if (typeof rawCount !== 'number' || !Number.isSafeInteger(rawCount) || rawCount < 1 || rawCount > 4) {
      return imageError('DESIGN_AI_INVALID', 'count 必须是 1 到 4 之间的整数。')
    }
    const image = mode === 'decompose' ? selectedDesignAiImage(this.editor) : undefined
    if (mode === 'decompose' && !image) {
      return imageError('DESIGN_AI_INVALID', '请先选中一个只含单张嵌入式 PNG / JPEG 图片填充的图层。')
    }
    try {
      if (signal?.aborted) return cancelledResult()
      const owner = captureDesignAiOwner(this.editor)
      const anchor = designAiAnchor(this.editor)
      const requestId = crypto.randomUUID()
      const runPromise = channel.run({
        requestId,
        mode,
        prompt,
        model: rawModel as DesignAiModel,
        size: rawSize,
        ...(mode === 'generate' && rawCount > 1 ? { count: rawCount as DesignAiVariantCount } : {}),
        ...(image ? { image } : {}),
      })
      let reply: Awaited<typeof runPromise>
      if (signal) {
        let onAbort: (() => void) | undefined
        const cancelled = new Promise<Awaited<typeof runPromise>>(resolve => {
          onAbort = () => {
            void Promise.resolve(channel.cancel({ requestId })).catch(() => undefined)
            resolve({ status: 'cancelled' } as Awaited<typeof runPromise>)
          }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        })
        try {
          reply = await Promise.race([runPromise, cancelled])
        } finally {
          if (onAbort) signal.removeEventListener('abort', onAbort)
        }
      } else {
        reply = await runPromise
      }
      if (signal?.aborted || reply.status === 'cancelled') {
        if (!reply || reply.status !== 'cancelled') void Promise.resolve(channel.cancel({ requestId })).catch(() => undefined)
        return cancelledResult()
      }
      if (reply.status !== 'ok') return imageError(reply.code, reply.message, reply.feature)

      const guardOwner = () => {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
        owner()
      }
      if (mode === 'decompose') {
        const imported = await importDesignAiLayers(this.editor, reply.result, anchor, guardOwner, pngImageDimensions)
        if (signal?.aborted) return cancelledResult()
        const layers = reply.result.layers.map(layer => ({ name: layer.name, zIndex: layer.zIndex, width: layer.width, height: layer.height }))
        const data = { frameId: imported.frameId, frameIds: [imported.frameId], variantCount: 1, count: imported.count, width: reply.result.width, height: reply.result.height, layers }
        return { ok: true, data, mutated: true, affectedNodeIds: [imported.frameId], output: JSON.stringify({ ok: true, ...data }) }
      }

      const variants = normalizeDesignAiVariants(reply.result)
      const imported = await importDesignAiVariants(this.editor, variants, anchor, guardOwner, pngImageDimensions)
      if (signal?.aborted) return cancelledResult()
      const summaryVariants = variants.map((variant, index) => ({
        frameId: imported.frameIds[index],
        width: variant.width,
        height: variant.height,
        layers: variant.layers.map(layer => ({ name: layer.name, zIndex: layer.zIndex, width: layer.width, height: layer.height })),
      }))
      const data = {
        frameId: imported.frameId,
        frameIds: imported.frameIds,
        variantCount: imported.variantCount,
        count: imported.count,
        width: reply.result.width,
        height: reply.result.height,
        layers: summaryVariants[0]?.layers ?? [],
        variants: summaryVariants,
      }
      return { ok: true, data, mutated: true, affectedNodeIds: imported.frameIds, output: JSON.stringify({ ok: true, ...data }) }
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) return cancelledResult()
      return imageError('DESIGN_AI_IMPORT', error instanceof Error ? error.message : '图片结果未能写入画布。')
    }
  }
}

function extractExternalMcpError(result: unknown): string {
  if (result && typeof result === 'object') {
    const rec = result as Record<string, unknown>
    if (Array.isArray(rec.content)) {
      const texts = rec.content
        .map(item => {
          if (!item || typeof item !== 'object') return ''
          const block = item as Record<string, unknown>
          return block.type === 'text' && typeof block.text === 'string' ? block.text.trim() : ''
        })
        .filter(Boolean)
      if (texts.length > 0) return truncateText(texts.join('\n'), 2000)
    }
    if (typeof rec.error === 'string' && rec.error.trim()) return truncateText(rec.error.trim(), 2000)
    if (rec.error && typeof rec.error === 'object' && typeof (rec.error as Record<string, unknown>).message === 'string') {
      const msg = ((rec.error as Record<string, unknown>).message as string).trim()
      if (msg) return truncateText(msg, 2000)
    }
    if (typeof rec.message === 'string' && rec.message.trim()) return truncateText(rec.message.trim(), 2000)
  }
  return '外部 MCP 工具返回错误 (isError=true)'
}

function extractNodeIds(value: unknown, depth = 0): string[] {
  if (!value || typeof value !== 'object' || depth > 3) return []
  const out = new Set<string>()
  const visit = (node: unknown, d: number) => {
    if (!node || typeof node !== 'object' || d > 3 || out.size >= 16) return
    if (Array.isArray(node)) {
      for (const item of node) visit(item, d + 1)
      return
    }
    const rec = node as Record<string, unknown>
    for (const key of ['nodeId', 'createdId', 'id']) {
      if (typeof rec[key] === 'string' && rec[key] && !rec[key].startsWith('agent-')) {
        out.add(rec[key] as string)
      }
    }
    if (Array.isArray(rec.nodeIds)) {
      for (const id of rec.nodeIds) if (typeof id === 'string') out.add(id)
    }
    for (const v of Object.values(rec)) {
      if (v && typeof v === 'object') visit(v, d + 1)
    }
  }
  visit(value, depth)
  return [...out]
}

interface AuditIssue {
  severity: 'error' | 'warning' | 'info'
  nodeId: string
  nodeName: string
  message: string
}

function topVisibleSolidPaint(node: DesignNode | undefined): {
  rawColor: string
  rgba: NonNullable<ReturnType<typeof parseCssColor>>
} | null {
  if (!node || !Array.isArray(node.fills)) return null
  const nodeOpacity = typeof node.opacity === 'number' && Number.isFinite(node.opacity)
    ? Math.max(0, Math.min(1, node.opacity))
    : 1
  if (nodeOpacity <= 0.01) return null
  for (let i = node.fills.length - 1; i >= 0; i -= 1) {
    const fill = node.fills[i]
    if (!fill || !fill.visible) continue
    const fillOpacity = typeof fill.opacity === 'number' && Number.isFinite(fill.opacity)
      ? Math.max(0, Math.min(1, fill.opacity))
      : 1
    if (fillOpacity * nodeOpacity <= 0.01) continue
    if (fill.kind !== 'solid') return null
    const parsed = parseCssColor(fill.color)
    if (!parsed) continue
    const alpha = Math.max(0, Math.min(1, parsed.a * fillOpacity * nodeOpacity))
    if (alpha <= 0.01) continue
    return {
      rawColor: fill.color,
      rgba: {
        r: parsed.r,
        g: parsed.g,
        b: parsed.b,
        a: alpha,
        ...(alpha === 1 && parsed.y !== undefined ? { y: parsed.y } : {}),
      },
    }
  }
  return null
}

function firstSolidHex(node: DesignNode | undefined): string | null {
  return topVisibleSolidPaint(node)?.rawColor ?? null
}

const TOOL_TRUNCATION_NOTICE = 'Result exceeds the model text budget; narrow the request.'

function stringifyJson(value: unknown): string {
  const text = JSON.stringify(value)
  return typeof text === 'string' ? text : 'null'
}

function cloneJsonValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return null
  seen.add(value)
  let cloned: unknown
  if (Array.isArray(value)) {
    cloned = value.map(item => cloneJsonValue(item, seen))
  } else {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = cloneJsonValue(item, seen)
    cloned = out
  }
  seen.delete(value)
  return cloned
}

function collectJsonArrays(value: unknown, out: unknown[][], depth = 0): void {
  if (depth > 12 || !value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    if (value.length > 1) out.push(value)
    for (const item of value) collectJsonArrays(item, out, depth + 1)
  } else {
    for (const item of Object.values(value)) collectJsonArrays(item, out, depth + 1)
  }
}

function boundedJsonFallback(data: unknown): string {
  const record = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined
  const ok = typeof record?.ok === 'boolean' ? record.ok : true
  const error = typeof record?.error === 'string' ? truncateText(record.error.trim(), 500) : ''
  return stringifyJson({ ok, truncated: true, ...(error ? { error } : {}), message: TOOL_TRUNCATION_NOTICE })
}

/** Serialize a tool payload without ever emitting truncated, invalid JSON:
 * shrink arrays until the text fits, then fall back to a compact notice. */
function boundedJson(data: unknown, limit = 14_000): string {
  const full = stringifyJson(data)
  if (full.length <= limit) return full
  const root = cloneJsonValue(data)
  const arrays: unknown[][] = []
  collectJsonArrays(root, arrays)
  const rootIsObject = Boolean(root) && typeof root === 'object' && !Array.isArray(root)
  for (let step = 0; step < 64; step += 1) {
    const candidate = rootIsObject
      ? { ...(root as Record<string, unknown>), truncated: true }
      : { ok: true, truncated: true, result: root }
    const text = stringifyJson(candidate)
    if (text.length <= limit) return text
    let largest: unknown[] | null = null
    for (const array of arrays) {
      if (array.length > 1 && (!largest || array.length > largest.length)) largest = array
    }
    if (!largest) break
    largest.length = Math.max(1, Math.floor(largest.length / 2))
  }
  return boundedJsonFallback(data)
}

async function runParallelDesignAudit(editor: Editor, rootNodeId?: string) {
  const doc = editor.state.doc
  const hidden = protectedPageIds(doc)
  if (rootNodeId ? isProtectedTarget(editor, rootNodeId) : hidden.has(editor.state.page)) {
    return {
      scannedNodes: 0,
      totalIssues: 0,
      auditors: [
        { name: '设计系统与栅格审计', uniqueColorCount: 0, issues: [] as AuditIssue[] },
        { name: 'WCAG 无障碍与字号审计', issues: [] as AuditIssue[] },
        { name: '布局边界与层级审计', issues: [] as AuditIssue[] },
      ],
      affectedNodeIds: [] as string[],
    }
  }
  const page = doc.pages.find(p => p.id === editor.state.page && !hidden.has(p.id))
  const rootIds = rootNodeId && doc.nodes[rootNodeId]
    ? [rootNodeId]
    : page?.children || []

  const visited: DesignNode[] = []
  const parentOf = new Map<string, string>()
  const walk = (id: string, parentId?: string) => {
    if (visited.length >= 250) return
    const n = doc.nodes[id]
    if (!n) return
    if (parentId) parentOf.set(id, parentId)
    visited.push(n)
    for (const cid of n.children) walk(cid, id)
  }
  for (const rid of rootIds) walk(rid)

  const [designSystemIssues, accessibilityIssues, layoutIssues] = await Promise.all([
    Promise.resolve().then(() => {
      const issues: AuditIssue[] = []
      const defaultNameRe = /^(Rectangle|Ellipse|Frame|Text|Line|Polygon|Group)\s*\d*$/i
      const uniqueColors = new Set<string>()
      for (const n of visited) {
        if (!n.visible) continue
        if (defaultNameRe.test(n.name.trim())) {
          issues.push({ severity: 'info', nodeId: n.id, nodeName: n.name, message: `使用默认图层名「${n.name}」，建议改为语义化命名` })
        }
        const hex = firstSolidHex(n)
        if (hex) uniqueColors.add(hex.toLowerCase())
        if ((n.kind === 'frame' || n.kind === 'rectangle') && n.width >= 32 && n.height >= 32) {
          if (Math.round(n.width) % 4 !== 0 || Math.round(n.height) % 4 !== 0) {
            issues.push({ severity: 'warning', nodeId: n.id, nodeName: n.name, message: `尺寸 ${Math.round(n.width)}×${Math.round(n.height)} 未对齐 4px/8px 栅格` })
          }
        }
      }
      return { name: '设计系统与栅格审计', uniqueColorCount: uniqueColors.size, issues: issues.slice(0, 15) }
    }),
    Promise.resolve().then(() => {
      const issues: AuditIssue[] = []
      const defaultBgRaw = page?.background || '#ffffff'
      const defaultBg = parseCssColor(defaultBgRaw) ?? { r: 255, g: 255, b: 255, a: 1 }
      for (const n of visited) {
        if (!n.visible || n.kind !== 'text' || (n.opacity ?? 1) <= 0.01) continue
        const size = n.fontSize || 14
        if (size < 11) {
          issues.push({ severity: 'warning', nodeId: n.id, nodeName: n.name, message: `字号 ${Math.round(size)}px 过小（建议 ≥ 12px）` })
        }
        const fgPaint = topVisibleSolidPaint(n)
        // Resolve the first painted ancestor: a transparent auto-layout inside a
        // dark card must not be audited against a fabricated white background.
        let bgPaint: ReturnType<typeof topVisibleSolidPaint> = null
        let occludedByNonSolid = false
        for (let cursor = parentOf.get(n.id); cursor; cursor = parentOf.get(cursor)) {
          const ancestor = doc.nodes[cursor]
          if (!ancestor) continue
          const paintInfo = topVisibleSolidPaint(ancestor)
          if (paintInfo) { bgPaint = paintInfo; break }
          const hasVisibleNonSolid = ancestor.fills.some(
            f => f.visible && (f.opacity ?? 1) * (ancestor.opacity ?? 1) > 0.01 && f.kind !== 'solid',
          )
          if (hasVisibleNonSolid) { occludedByNonSolid = true; break }
        }
        if (fgPaint && !occludedByNonSolid) {
          const bg = bgPaint?.rgba ?? defaultBg
          const bgLabel = bgPaint?.rawColor ?? defaultBgRaw
          const ratio = wcagContrastRatio(fgPaint.rgba, bg)
          const minRequired = size >= 18 ? 3.0 : 4.5
          if (ratio < minRequired) {
            issues.push({
              severity: 'error',
              nodeId: n.id,
              nodeName: n.name,
              message: `WCAG AA 对比度不足：${ratio.toFixed(2)}:1（要求 ≥ ${minRequired}:1，文字 ${fgPaint.rawColor} / 背景 ${bgLabel}）`,
            })
          }
        }
      }
      return { name: 'WCAG 无障碍与字号审计', issues: issues.slice(0, 15) }
    }),
    Promise.resolve().then(() => {
      const issues: AuditIssue[] = []
      for (const n of visited) {
        const clips = n.clip === true || (n as { clipsContent?: unknown }).clipsContent === true
        if (!n.visible || !n.children.length || clips) continue
        for (const cid of n.children) {
          const child = doc.nodes[cid]
          if (!child || !child.visible) continue
          const cx = child.transform[4]
          const cy = child.transform[5]
          if (cx < -2 || cy < -2 || cx + child.width > n.width + 2 || cy + child.height > n.height + 2) {
            issues.push({
              severity: 'warning',
              nodeId: child.id,
              nodeName: child.name,
              message: `子图层「${child.name}」超出父容器「${n.name}」(${Math.round(n.width)}×${Math.round(n.height)}) 边界`,
            })
          }
        }
      }
      return { name: '布局边界与层级审计', issues: issues.slice(0, 15) }
    }),
  ])

  const allIssues = [...designSystemIssues.issues, ...accessibilityIssues.issues, ...layoutIssues.issues]
  const affectedNodeIds = [...new Set(allIssues.map(i => i.nodeId))].slice(0, 20)
  return {
    scannedNodes: visited.length,
    totalIssues: allIssues.length,
    auditors: [designSystemIssues, accessibilityIssues, layoutIssues],
    affectedNodeIds,
  }
}
