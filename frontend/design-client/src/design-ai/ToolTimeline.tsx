/**
 * Compact collapsible tool execution timeline & reasoning disclosure.
 * Adapted directly from Cookieboty/nomi-ai (`packages/ai-chat/src/components/Conversation/ToolTimeline.tsx`,
 * MIT License, Copyright (c) 2026 Cookieboty and contributors) for Futureox Design MCP tools.
 */
import { useState } from 'react'
import {
  Brain,
  Camera,
  Check,
  ChevronRight,
  Eye,
  Loader2,
  Pencil,
  Plug,
  Search,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react'
import type { AgentToolRecord } from './agent-loop'
import { translateAgent } from './agent-english'
import { useInterfacePreferences, type InterfaceLocale } from '../interface-preference'

/** The detached assistant window carries the editor locale in its snapshot and
 * has no shared interface-preference store; the docked panel keeps using it. */
function useToolText(locale?: InterfaceLocale) {
  const preference = useInterfacePreferences()
  const active = locale ?? preference.locale
  return { locale: active, tr: (source: string) => translateAgent(source, active) }
}

function formatDuration(ms?: number): string {
  if (!ms || ms < 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function toolLabel(tool: AgentToolRecord, tr: (source: string) => string): { verb: string; target: string } {
  const args = tool.arguments || {}
  if (tool.name === 'get_selection') return { verb: tr('读取选区'), target: 'selection' }
  if (tool.name === 'get_metadata') return { verb: tr('读取图层树'), target: String(args.nodeId || tr('当前页')) }
  if (tool.name === 'get_design_context') return { verb: tr('读取节点属性'), target: String(args.nodeId || tr('选区')) }
  if (tool.name === 'get_screenshot') return { verb: tr('画布截图'), target: String(args.nodeId || tr('当前页')) }
  if (tool.name === 'get_variable_defs') return { verb: tr('读取变量/样式'), target: String(args.nodeId || tr('文档')) }
  if (tool.name === 'search_design_system') return { verb: tr('检索设计系统'), target: String(args.query || '*') }
  if (tool.name === 'design_tool_search') return { verb: tr('检索 MCP 工具'), target: String(args.query || '') }
  if (tool.name === 'design_skill_load') return { verb: tr('加载设计技能'), target: String(args.name || '') }
  if (tool.name === 'design_batch_apply') {
    const ops = Array.isArray((args.params as { operations?: unknown[] } | undefined)?.operations)
      ? (args.params as { operations: unknown[] }).operations.length
      : Array.isArray(args.operations)
        ? args.operations.length
        : 0
    return { verb: tr('批量修改画布'), target: ops ? `${ops} ${tr('项操作')}` : 'design_batch_apply' }
  }
  if (tool.name.startsWith('mcp__')) {
    const parts = tool.name.split('__')
    return { verb: `外部 MCP`, target: `${parts[1] || ''}/${parts.slice(2).join('__')}` }
  }
  return {
    verb: tool.readOnly ? tr('读取') : tr('修改'),
    target: tool.name.replace(/^design_/, ''),
  }
}

function ToolKindIcon({ tool }: { tool: AgentToolRecord }) {
  if (tool.name === 'get_screenshot') return <Camera size={13} className="nomi-tool-kind" />
  if (tool.name === 'design_tool_search' || tool.name === 'search_design_system') return <Search size={13} className="nomi-tool-kind" />
  if (tool.name.startsWith('mcp__')) return <Plug size={13} className="nomi-tool-kind" />
  if (tool.name.startsWith('design_image_')) return <Sparkles size={13} className="nomi-tool-kind" />
  if (tool.readOnly) return <Eye size={13} className="nomi-tool-kind" />
  return <Pencil size={13} className="nomi-tool-kind" />
}

function ToolStatusBadge({ status, locale }: { status: AgentToolRecord['status']; locale?: InterfaceLocale }) {
  const { tr } = useToolText(locale)
  if (status === 'running') {
    return <span className="nomi-tool-status nomi-tool-spin" aria-label={tr('执行中')}><Loader2 size={13} /></span>
  }
  if (status === 'error' || status === 'denied') {
    return <span className="nomi-tool-status is-error" aria-label={tr('失败')}><X size={13} /></span>
  }
  return <span className="nomi-tool-status is-done" aria-label={tr('完成')}><Check size={13} /></span>
}

function ToolRow({
  tool,
  onSelectNode,
  onUndo,
  onZoomImage,
  locale,
}: {
  tool: AgentToolRecord
  onSelectNode?: (nodeId: string) => void
  onUndo?: () => void
  onZoomImage?: (src: string) => void
  locale?: InterfaceLocale
}) {
  const [open, setOpen] = useState(false)
  const { tr } = useToolText(locale)
  const { verb, target } = toolLabel(tool, tr)
  const statusAttr = tool.status === 'completed' ? 'done' : tool.status === 'running' ? 'running' : 'error'

  return (
    <div className="nomi-tool-item" data-open={open ? 'true' : 'false'} data-status={statusAttr}>
      <button
        type="button"
        className="nomi-tool-head"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <ChevronRight size={13} className="nomi-tool-chevron" />
        <ToolKindIcon tool={tool} />
        <span className="nomi-tool-label">
          <span className="nomi-tool-verb">{verb}</span>
          <span className="nomi-tool-target" title={tool.name}>{target}</span>
        </span>
        <span className="nomi-tool-tail">
          {tool.durationMs ? <span className="nomi-tool-duration">{formatDuration(tool.durationMs)}</span> : null}
          <ToolStatusBadge status={tool.status} locale={locale} />
        </span>
      </button>

      {tool.images && tool.images.length > 0 && (
        <div className="nomi-tool-images">
          {tool.images.map((img, idx) => (
            <button
              key={idx}
              type="button"
              className="nomi-img-thumb-btn"
              onClick={() => onZoomImage?.(img.data)}
              title={tr("点击放大截图")}
            >
              <img src={img.data} alt={`${tool.name} preview`} className="nomi-tool-shot" />
            </button>
          ))}
        </div>
      )}

      {open && (
        <div className="nomi-tool-body">
          <div className="nomi-tool-meta-row">
            <span className="nomi-tool-server">{tool.server} · <code>{tool.name}</code></span>
            {tool.affectedNodeIds?.slice(0, 4).map(nid => (
              onSelectNode ? (
                <button key={nid} type="button" className="nomi-node-chip" onClick={() => onSelectNode(nid)}>
                  {tr("定位")} {nid}
                </button>
              ) : null
            ))}
            {tool.mutated && tool.status === 'completed' && onUndo && (
              <button type="button" className="nomi-undo-chip" onClick={onUndo}>
                <Undo2 size={11} /> {tr("撤销画布修改")}
              </button>
            )}
          </div>
          {Object.keys(tool.arguments || {}).length > 0 && (
            <div className="nomi-tool-section">
              <span className="nomi-tool-sec-label">{tr("参数")}</span>
              <pre className="nomi-tool-pre">{JSON.stringify(tool.arguments, null, 2).slice(0, 2000)}</pre>
            </div>
          )}
          {tool.error && (
            <div className="nomi-tool-section">
              <span className="nomi-tool-sec-label">{tr("错误")}</span>
              <pre className="nomi-tool-pre is-error">{tool.error}</pre>
            </div>
          )}
          {tool.output && !tool.error && (
            <div className="nomi-tool-section">
              <span className="nomi-tool-sec-label">{tr("返回")}</span>
              <pre className="nomi-tool-pre">{tool.output.slice(0, 2400)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function ReasoningBlock({ text, streaming, locale }: { text: string; streaming?: boolean; locale?: InterfaceLocale }) {
  const { tr } = useToolText(locale)
  const [open, setOpen] = useState(Boolean(streaming))
  if (!text.trim()) return null
  return (
    <div className="nomi-tool-item nomi-think-block" data-open={open ? 'true' : 'false'} data-status={streaming ? 'running' : 'done'}>
      <button type="button" className="nomi-tool-head" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <ChevronRight size={13} className="nomi-tool-chevron" />
        <Brain size={13} className="nomi-tool-kind" />
        <span className="nomi-tool-label">
          <span className="nomi-tool-verb">{streaming ? tr('正在思考…') : tr('思考过程')}</span>
          <span className="nomi-tool-target">{text.length} 字</span>
        </span>
        {streaming && <span className="nomi-tool-tail"><span className="nomi-tool-status nomi-tool-spin"><Loader2 size={13} /></span></span>}
      </button>
      {open && (
        <div className="nomi-tool-body">
          <div className="nomi-think-text">{text}</div>
        </div>
      )}
    </div>
  )
}

type TimelineSegment =
  | { kind: 'single'; tool: AgentToolRecord }
  | { kind: 'read-group'; tools: AgentToolRecord[] }

function groupTools(tools: AgentToolRecord[]): TimelineSegment[] {
  const out: TimelineSegment[] = []
  let i = 0
  while (i < tools.length) {
    if (tools[i].readOnly && !(tools[i].images && tools[i].images!.length > 0)) {
      const run: AgentToolRecord[] = []
      while (i < tools.length && tools[i].readOnly && !(tools[i].images && tools[i].images!.length > 0)) {
        run.push(tools[i])
        i += 1
      }
      if (run.length >= 2) out.push({ kind: 'read-group', tools: run })
      else out.push({ kind: 'single', tool: run[0] })
    } else {
      out.push({ kind: 'single', tool: tools[i] })
      i += 1
    }
  }
  return out
}

function ReadGroup({
  tools,
  onSelectNode,
  onUndo,
  onZoomImage,
  locale,
}: {
  tools: AgentToolRecord[]
  onSelectNode?: (nodeId: string) => void
  onUndo?: () => void
  onZoomImage?: (src: string) => void
  locale?: InterfaceLocale
}) {
  const [open, setOpen] = useState(false)
  const { tr } = useToolText(locale)
  const running = tools.some(t => t.status === 'running')
  const failed = tools.some(t => t.status === 'error')
  const totalMs = tools.reduce((sum, t) => sum + (t.durationMs || 0), 0)
  return (
    <div className="nomi-tool-item nomi-tool-group" data-open={open ? 'true' : 'false'} data-status={running ? 'running' : failed ? 'error' : 'done'}>
      <button type="button" className="nomi-tool-head" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <ChevronRight size={13} className="nomi-tool-chevron" />
        <Eye size={13} className="nomi-tool-kind" />
        <span className="nomi-tool-label">
          <span className="nomi-tool-verb">{running ? tr('正在读取画布上下文') : `${tr('已读取')} ${tools.length} ${tr('项画布信息')}`}</span>
          <span className="nomi-tool-target">{tools.map(t => t.name.replace(/^design_/, '')).join(' · ')}</span>
        </span>
        <span className="nomi-tool-tail">
          {totalMs > 0 && <span className="nomi-tool-duration">{formatDuration(totalMs)}</span>}
          <ToolStatusBadge status={running ? 'running' : failed ? 'error' : 'completed'} locale={locale} />
        </span>
      </button>
      {open && (
        <div className="nomi-tool-body">
          <div className="nomi-tool-group-list">
            {tools.map(tool => (
              <ToolRow key={tool.id} tool={tool} onSelectNode={onSelectNode} onUndo={onUndo} onZoomImage={onZoomImage} locale={locale} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function ToolTimeline({
  tools,
  onSelectNode,
  onUndo,
  onZoomImage,
  locale,
}: {
  tools: AgentToolRecord[]
  onSelectNode?: (nodeId: string) => void
  onUndo?: () => void
  onZoomImage?: (src: string) => void
  locale?: InterfaceLocale
}) {
  const { tr } = useToolText(locale)
  if (!tools.length) return null
  const segments = groupTools(tools)
  return (
    <div className="nomi-tool-timeline">
      {segments.map((seg, idx) =>
        seg.kind === 'read-group' ? (
          <ReadGroup key={`grp-${idx}`} tools={seg.tools} onSelectNode={onSelectNode} onUndo={onUndo} onZoomImage={onZoomImage} locale={locale} />
        ) : (
          <ToolRow key={seg.tool.id} tool={seg.tool} onSelectNode={onSelectNode} onUndo={onUndo} onZoomImage={onZoomImage} locale={locale} />
        ),
      )}
    </div>
  )
}
