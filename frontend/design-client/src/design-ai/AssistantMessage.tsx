/**
 * One assistant/user message body, shared by the docked design assistant and
 * the detached assistant window (#3069). The detached window renders the same
 * Markdown, reasoning disclosure and tool timeline instead of a plain `<p>`.
 */
import { Loader2 } from 'lucide-react'
import type { InterfaceLocale } from '../interface-preference'
import type { AssistantWindowTool } from '../assistant-window-contract'
import type { AgentToolRecord } from './agent-loop'
import { LayerRichText, MarkdownView } from './MarkdownView'
import { ReasoningBlock, ToolTimeline } from './ToolTimeline'

type KnownNodeIds = Pick<ReadonlySet<string>, 'has'>

/** The IPC snapshot omits unbounded tool payloads; the timeline still gets a
 * complete record with the same status, duration and bounded result text. */
export function assistantToolRecord(tool: AssistantWindowTool): AgentToolRecord {
  return {
    id: tool.id,
    name: tool.name,
    server: tool.server,
    readOnly: tool.readOnly,
    arguments: {},
    status: tool.status,
    startedAt: 0,
    durationMs: tool.durationMs,
    output: tool.output,
    error: tool.error,
    mutated: tool.mutated,
    affectedNodeIds: tool.affectedNodeIds,
  }
}

export function AssistantMessageView({
  role,
  text,
  reasoning,
  tools,
  locale,
  streaming = false,
  knownNodeIds,
  onSelectNode,
  onUndo,
  onZoomImage,
}: {
  role: 'user' | 'assistant' | 'system'
  text: string
  reasoning?: string
  tools?: AgentToolRecord[]
  locale: InterfaceLocale
  streaming?: boolean
  knownNodeIds?: KnownNodeIds
  onSelectNode?: (nodeId: string) => void
  onUndo?: () => void
  onZoomImage?: (src: string) => void
}) {
  if (role === 'user') {
    return <LayerRichText text={text} knownNodeIds={knownNodeIds} onSelectNode={onSelectNode} locale={locale} />
  }
  return (
    <>
      {reasoning && <ReasoningBlock text={reasoning} streaming={streaming && !text} locale={locale} />}
      {tools && tools.length > 0 && (
        <ToolTimeline
          tools={tools}
          onSelectNode={onSelectNode}
          onUndo={onUndo}
          onZoomImage={onZoomImage}
          locale={locale}
        />
      )}
      {text ? (
        <MarkdownView text={text} knownNodeIds={knownNodeIds} onSelectNode={onSelectNode} locale={locale} />
      ) : streaming ? (
        <div className="nomi-status-line">
          <span className="nomi-tool-status nomi-tool-spin"><Loader2 size={13} /></span>
          <span>{locale === 'en' ? 'Generating a reply…' : '正在生成回复…'}</span>
        </div>
      ) : null}
    </>
  )
}
