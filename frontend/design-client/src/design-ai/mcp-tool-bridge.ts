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
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import type { DesignNode } from '../model'
import { createEditorDesignAutomation } from '../automation'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
import { agentFence, explainApplyFailure } from './apply-operations'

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
  source: 'facade' | 'design-api' | 'image-ai' | 'skill' | 'external-mcp'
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

  reset(): void {
    this.unlockedGroups.clear()
    this.unlockedGroups.add('core')
    this.unlockedTools.clear()
  }
}

function classifyDesignApiGroup(toolName: string): ToolDomainGroup {
  if (toolName === 'design_node_find' || toolName === 'design_node_get' || toolName === 'design_batch_apply' || toolName === 'design_history_undo') {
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
    if (n.kind === 'text' && n.text) attrs.push(`text="${escapeXml(n.text.slice(0, 80))}"`)
    if (!n.visible) attrs.push('visible="false"')
    if (!n.children.length) return `${indent}<${n.kind} ${attrs.join(' ')} />\n`
    const inner = n.children.map(cid => renderNode(cid, `${indent}  `)).join('')
    return `${indent}<${n.kind} ${attrs.join(' ')}>\n${inner}${indent}</${n.kind}>\n`
  }

  if (nodeId && doc.nodes[nodeId]) {
    const xml = renderNode(nodeId, '')
    return truncated ? `${xml}<!-- truncated at ${maxNodes} nodes -->` : xml
  }
  const pageTarget = nodeId ? doc.pages.find(p => p.id === nodeId) : undefined
  if (pageTarget) {
    const inner = pageTarget.children.map(cid => renderNode(cid, '  ')).join('')
    return `<canvas id="${escapeXml(pageTarget.id)}" name="${escapeXml(pageTarget.name)}">\n${inner}</canvas>${truncated ? `\n<!-- truncated at ${maxNodes} nodes -->` : ''}`
  }
  const lines = doc.pages.map(page => {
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

export class DesignMcpBridge {
  private readonly backend: OperationBackend
  private readonly designApiTools: AgentToolSpec[]
  private externalServers: ExternalMcpSnapshot[] = []
  private skills: SkillSummary[] = []
  private readonly editor: Editor
  private readonly desktop?: DesktopBridge | null

  constructor(editor: Editor, desktop?: DesktopBridge | null) {
    this.editor = editor
    this.desktop = desktop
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

  async refreshExternalAndSkills(): Promise<{ externalServers: ExternalMcpSnapshot[]; skills: SkillSummary[] }> {
    const [mcpRes, skillsRes] = await Promise.all([
      this.desktop?.externalMcp?.list().catch(() => null),
      this.desktop?.designSkills?.list().catch(() => null),
    ])
    if (mcpRes?.status === 'ok' && Array.isArray(mcpRes.servers)) {
      this.externalServers = mcpRes.servers
    }
    if (skillsRes?.status === 'ok' && Array.isArray(skillsRes.skills)) {
      this.skills = skillsRes.skills
    }
    return { externalServers: this.externalServers, skills: this.skills }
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
    ]

    if (this.desktop?.designAi) {
      tools.push(
        {
          name: 'design_image_generate',
          description: 'Generate an AI visual asset using the configured Seedream image generator and place it on the canvas.',
          inputSchema: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'Detailed visual prompt describing the image to generate.' },
              size: { type: 'string', description: 'Optional size e.g. 2K or 1024x1024.' },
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
          description: 'Decompose a raster image or current selection into editable foreground/background layers using AI.',
          inputSchema: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'Optional layer separation guidance.' },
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

  allTools(): AgentToolSpec[] {
    return [...this.facadeTools(), ...this.designApiTools, ...this.externalTools()]
  }

  /** Returns the currently unlocked tool subset for the LLM step (monotonic gating). */
  activeTools(gate: DesignToolGate): AgentToolSpec[] {
    const all = this.allTools()
    const picked: AgentToolSpec[] = []
    const seen = new Set<string>()
    for (const tool of all) {
      const enabled =
        gate.unlockedGroups.has(tool.group) ||
        gate.unlockedTools.has(tool.name) ||
        tool.group === 'external_mcp'
      if (enabled && !seen.has(tool.name)) {
        seen.add(tool.name)
        picked.push(tool)
      }
    }
    return picked
  }

  findTool(name: string): AgentToolSpec | undefined {
    return this.allTools().find(t => t.name === name)
  }

  /** Builds a concise, high-signal system prompt documenting live canvas state + MCP + skills. */
  buildSystemPrompt(targetPageId: string, gate: DesignToolGate): string {
    const doc = this.editor.state.doc
    const fence = agentFence(this.editor)
    const currentPage = doc.pages.find(p => p.id === this.editor.state.page)
    const targetPage = doc.pages.find(p => p.id === targetPageId) || currentPage
    const selNodes = this.editor.state.selection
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
    const activeCount = this.activeTools(gate).length

    return [
      '你是 Futureox Design 的内置 Figma 级 AI 设计助手，直接连接到当前画布的实时 MCP 工具系统。',
      '工作原则：',
      '1. 先读后写：修改画布前，先用 get_selection / get_metadata / get_design_context / design_node_get 读取真实图层 ID 与属性，不要臆造节点 ID。',
      '2. 原子批量写入：多项关联设计修改尽量合并到单次 design_batch_apply，确保单步撤销（Undo）与版本锁一致。',
      '3. 视觉自检：完成重要视觉/布局改动后，如当前模型支持视觉能力，可调用 get_screenshot 复核排版与对比度。',
      '4. 工具发现：除当前已激活的工具外，系统内置 147 个 Design API 工具；需要矢量、变量、组件、动效、导出等专业能力时，调用 design_tool_search 按关键词即时解锁。',
      '5. 引用图层时用反引号包裹节点 ID（如 `node_id`），用户可直接点击定位到画布图层。',
      '',
      `当前文档：${doc.name} (documentId=${fence.documentId}, session=${fence.session}, revision=${fence.revision})`,
      `当前页：${currentPage?.name || '未命名'} (${currentPage?.id || ''}) · 目标页：${targetPage?.name || '未命名'} (${targetPage?.id || ''})`,
      `文档页面列表：${doc.pages.map(p => `${p.name}(${p.id})`).join('、')}`,
      `当前选中：${selNodes.length ? selNodes.join('；') : '无'}`,
      `MCP 工具就绪：当前激活 ${activeCount} / ${this.allTools().length}（内置 Design API ${this.designApiTools.length} + Figma Facade + 外部 MCP）。${extBlock}${skillsBlock}`,
    ].join('\n')
  }

  async executeTool(
    name: string,
    args: Record<string, unknown>,
    gate: DesignToolGate,
  ): Promise<ToolExecutionResult> {
    const spec = this.findTool(name)
    if (!spec) {
      return { ok: false, output: JSON.stringify({ ok: false, error: `Unknown tool: ${name}. Try design_tool_search.` }), error: `Unknown tool: ${name}` }
    }

    try {
      // 1. High-level Facade & Meta Tools
      if (name === 'get_selection') {
        const fence = agentFence(this.editor)
        const doc = this.editor.state.doc
        const page = doc.pages.find(p => p.id === this.editor.state.page)
        const nodes = this.editor.state.selection
          .map(id => doc.nodes[id])
          .filter((n): n is DesignNode => Boolean(n))
          .slice(0, 20)
          .map(summarizeNode)
        const data = {
          documentId: fence.documentId,
          session: fence.session,
          revision: fence.revision,
          page: page ? { id: page.id, name: page.name, childCount: page.children.length } : null,
          selectionCount: this.editor.state.selection.length,
          selection: nodes,
        }
        return { ok: true, data, output: JSON.stringify(data) }
      }

      if (name === 'get_metadata') {
        const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined
        const xml = buildMetadataXml(this.editor, nodeId)
        const fence = agentFence(this.editor)
        return {
          ok: true,
          data: { ...fence, xml },
          output: `<!-- documentId=${fence.documentId} session=${fence.session} revision=${fence.revision} -->\n${xml}`,
        }
      }

      if (name === 'get_design_context') {
        const targetId =
          (typeof args.nodeId === 'string' && args.nodeId.trim()) ||
          this.editor.state.selection[0] ||
          this.editor.state.doc.pages.find(p => p.id === this.editor.state.page)?.children[0]
        if (!targetId) {
          return { ok: true, output: JSON.stringify({ empty: true, message: '当前页面或选区没有图层' }) }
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
          : this.editor.state.selection[0]
        const scale = typeof args.scale === 'number' && args.scale > 0 && args.scale <= 2 ? args.scale : 1
        const params: Record<string, unknown> = { format: 'png', scale }
        if (nodeId) params.nodeId = nodeId
        else params.pageId = this.editor.state.page
        const raw = await this.backend.callTool('design_preview_capture', { params }) as Record<string, unknown>
        if (!raw || raw.ok !== true) {
          const msg = (raw?.error as { message?: string } | undefined)?.message || '截图渲染失败'
          return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg }
        }
        const result = (raw.result || {}) as Record<string, unknown>
        const base64 = typeof result.base64 === 'string'
          ? result.base64
          : typeof result.pngBase64 === 'string'
            ? result.pngBase64
            : typeof result.dataUrl === 'string'
              ? result.dataUrl
              : ''
        const images: ToolExecutionImage[] = base64
          ? [{ mimeType: 'image/png', data: base64.startsWith('data:') ? base64 : `data:image/png;base64,${base64}` }]
          : []
        const summary = {
          ok: true,
          nodeId: nodeId || this.editor.state.page,
          width: result.width,
          height: result.height,
          hasImage: images.length > 0,
        }
        return { ok: true, data: summary, images, output: JSON.stringify(summary), affectedNodeIds: nodeId ? [nodeId] : [] }
      }

      if (name === 'get_variable_defs') {
        const [varsRes, stylesRes] = await Promise.all([
          this.backend.callTool('design_variable_list', { params: {} }).catch(() => null),
          this.backend.callTool('design_style_list', { params: {} }).catch(() => null),
        ])
        const data = {
          variables: (varsRes as { result?: unknown } | null)?.result ?? [],
          styles: (stylesRes as { result?: unknown } | null)?.result ?? [],
        }
        return { ok: true, data, output: JSON.stringify(data).slice(0, 14_000) }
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
          return arr.filter(item => JSON.stringify(item).toLowerCase().includes(query)).slice(0, 30)
        }
        const data = {
          query,
          components: filterList((compsRes as { result?: unknown } | null)?.result),
          styles: filterList((stylesRes as { result?: unknown } | null)?.result),
          variables: filterList((varsRes as { result?: unknown } | null)?.result),
        }
        return { ok: true, data, output: JSON.stringify(data).slice(0, 14_000) }
      }

      if (name === 'design_tool_search') {
        const query = String(args.query || '').trim().toLowerCase()
        const limit = Math.min(24, Math.max(1, Number(args.limit) || 12))
        const tokens = query.split(/[\s,._-]+/).filter(Boolean)
        const all = this.allTools()
        const scored = all
          .map(tool => {
            const hay = `${tool.name} ${tool.description} ${tool.group} ${tool.server}`.toLowerCase()
            let score = 0
            if (tool.name.toLowerCase().includes(query)) score += 6
            for (const tok of tokens) {
              if (tool.name.toLowerCase().includes(tok)) score += 3
              else if (hay.includes(tok)) score += 1
            }
            return { tool, score }
          })
          .filter(x => x.score > 0 || !query)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
        for (const item of scored) {
          gate.unlockTool(item.tool.name)
        }
        const unlocked = scored.map(({ tool }) => ({
          name: tool.name,
          description: tool.description.slice(0, 180),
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
        return {
          ok: true,
          data: { name: res.skill.name, title: res.skill.title },
          output: res.skill.body,
        }
      }

      // 2. Seedream AI Image Tools
      if (spec.source === 'image-ai' && this.desktop?.designAi) {
        const mode = name === 'design_image_decompose' ? 'decompose' : 'generate'
        const res = await this.desktop.designAi.run({
          mode,
          prompt: String(args.prompt || ''),
          ...(typeof args.size === 'string' ? { size: args.size } : {}),
        } as Parameters<NonNullable<DesktopBridge['designAi']>['run']>[0])
        if (res.status !== 'ok') {
          const msg = res.status === 'error' ? res.message : '生图取消'
          return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg }
        }
        return { ok: true, data: res, mutated: true, output: JSON.stringify(res).slice(0, 8000) }
      }

      // 3. External MCP Server Tool Call (tainted!)
      if (spec.source === 'external-mcp' && this.desktop?.externalMcp) {
        const res = await this.desktop.externalMcp.call({
          server: spec.server,
          tool: spec.externalToolName || name,
          arguments: args,
        })
        if (res.status !== 'ok') {
          const msg = res.status === 'error' ? res.message : '外部 MCP 调用失败'
          return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg, tainted: true }
        }
        return {
          ok: true,
          data: res.result,
          tainted: true,
          mutated: !spec.readOnly,
          output: JSON.stringify(res.result).slice(0, 14_000),
        }
      }

      // 4. Native 147 Design API Operations via OperationBackend
      const fence = agentFence(this.editor)
      const callArgs: Record<string, unknown> =
        args && typeof args === 'object' && ('params' in args || 'documentId' in args || 'expectedRevision' in args)
          ? { ...args }
          : { params: args || {} }
      if (!spec.readOnly) {
        if (callArgs.documentId === undefined) callArgs.documentId = fence.documentId
        if (callArgs.session === undefined) callArgs.session = fence.session
        if (callArgs.expectedRevision === undefined) callArgs.expectedRevision = fence.revision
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
        output: JSON.stringify({ ok: true, revision: this.editor.state.version, result: raw.result }).slice(0, 14_000),
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, output: JSON.stringify({ ok: false, error: msg }), error: msg }
    }
  }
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
