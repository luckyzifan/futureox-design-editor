/**
 * Lightweight zero-dependency Markdown renderer for streaming assistant replies.
 * Supports headings, paragraphs, bold/italic/code, fenced code blocks with copy,
 * lists, blockquotes, and clickable canvas node-ID chips.
 */
import { Fragment, useState } from 'react'
import { Check, Copy, Layers } from 'lucide-react'
import { unescapeLayerLabel } from './layer-references'

type KnownNodeIds = Pick<ReadonlySet<string>, 'has'>

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }
  return (
    <div className="nomi-md-codeblock">
      <div className="nomi-md-codehead">
        <span>{lang || 'text'}</span>
        <button type="button" className="nomi-md-copy" onClick={copy} aria-label="复制代码">
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  )
}

function renderInline(
  text: string,
  knownNodeIds?: KnownNodeIds,
  onSelectNode?: (nodeId: string) => void,
) {
  const parts: Array<
    | string
    | { kind: 'code' | 'bold' | 'italic'; value: string }
    | { kind: 'layer'; label: string; id: string }
  > = []
  const re = /\[((?:\\.|[^\]])*)\]\(layer:([^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index))
    if (match[1] !== undefined && match[2] !== undefined) {
      parts.push({ kind: 'layer', label: unescapeLayerLabel(match[1]) || match[2], id: match[2].trim() })
    } else if (match[3] !== undefined) parts.push({ kind: 'code', value: match[3] })
    else if (match[4] !== undefined) parts.push({ kind: 'bold', value: match[4] })
    else if (match[5] !== undefined) parts.push({ kind: 'italic', value: match[5] })
    last = re.lastIndex
  }
  if (last < text.length) parts.push(text.slice(last))

  return parts.map((part, i) => {
    if (typeof part === 'string') return <Fragment key={i}>{part}</Fragment>
    if (part.kind === 'layer') {
      if (!onSelectNode) return <Fragment key={i}>{part.label}</Fragment>
      const missing = knownNodeIds ? !knownNodeIds.has(part.id) : false
      return (
        <button
          key={i}
          type="button"
          className={`nomi-node-chip nomi-layer-pill${missing ? ' is-missing' : ''}`}
          data-layer-ref={part.id}
          data-missing={missing ? 'true' : undefined}
          title={missing ? `图层不存在或已移除 (${part.id})` : `在画布中定位图层：${part.label}`}
          onClick={() => onSelectNode(part.id)}
        >
          <Layers size={11} aria-hidden="true" />
          <span>{part.label}</span>
        </button>
      )
    }
    if (part.kind === 'bold') return <strong key={i}>{part.value}</strong>
    if (part.kind === 'italic') return <em key={i}>{part.value}</em>
    if (knownNodeIds?.has(part.value) && onSelectNode) {
      return (
        <button
          key={i}
          type="button"
          className="nomi-node-chip"
          title={`选中画布图层 ${part.value}`}
          onClick={() => onSelectNode(part.value)}
        >
          {part.value}
        </button>
      )
    }
    return <code key={i} className="nomi-inline-code">{part.value}</code>
  })
}

export function LayerRichText({
  text,
  knownNodeIds,
  onSelectNode,
}: {
  text: string
  knownNodeIds?: KnownNodeIds
  onSelectNode?: (nodeId: string) => void
}) {
  if (!text) return null
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  return (
    <>
      {lines.map((line, idx) => (
        <Fragment key={idx}>
          {idx > 0 && <br />}
          {renderInline(line, knownNodeIds, onSelectNode)}
        </Fragment>
      ))}
    </>
  )
}

export function MarkdownView({
  text,
  knownNodeIds,
  onSelectNode,
}: {
  text: string
  knownNodeIds?: KnownNodeIds
  onSelectNode?: (nodeId: string) => void
}) {
  if (!text) return null
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: Array<
    | { kind: 'code'; lang: string; code: string }
    | { kind: 'heading'; level: number; text: string }
    | { kind: 'ul'; items: string[] }
    | { kind: 'ol'; items: string[] }
    | { kind: 'quote'; lines: string[] }
    | { kind: 'p'; lines: string[] }
  > = []

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }
    const fence = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim())
    if (fence) {
      const lang = fence[1] || ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') })
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim() })
      i += 1
      continue
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''))
        i += 1
      }
      blocks.push({ kind: 'ul', items })
      continue
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i += 1
      }
      blocks.push({ kind: 'ol', items })
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      blocks.push({ kind: 'quote', lines: quoteLines })
      continue
    }
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      para.push(lines[i])
      i += 1
    }
    // A malformed fence can be an ordinary paragraph. Always consume it so
    // unfinished Markdown remains editable.
    if (!para.length) para.push(lines[i++])
    blocks.push({ kind: 'p', lines: para })
  }

  return (
    <div className="nomi-md">
      {blocks.map((block, idx) => {
        if (block.kind === 'code') return <CodeBlock key={idx} lang={block.lang} code={block.code} />
        if (block.kind === 'heading') {
          const content = renderInline(block.text, knownNodeIds, onSelectNode)
          if (block.level === 1) return <h3 key={idx} className="nomi-md-h1">{content}</h3>
          if (block.level === 2) return <h4 key={idx} className="nomi-md-h2">{content}</h4>
          return <h5 key={idx} className="nomi-md-h3">{content}</h5>
        }
        if (block.kind === 'ul') {
          return (
            <ul key={idx} className="nomi-md-list">
              {block.items.map((item, j) => <li key={j}>{renderInline(item, knownNodeIds, onSelectNode)}</li>)}
            </ul>
          )
        }
        if (block.kind === 'ol') {
          return (
            <ol key={idx} className="nomi-md-list">
              {block.items.map((item, j) => <li key={j}>{renderInline(item, knownNodeIds, onSelectNode)}</li>)}
            </ol>
          )
        }
        if (block.kind === 'quote') {
          return (
            <blockquote key={idx} className="nomi-md-quote">
              {block.lines.map((l, j) => <p key={j}>{renderInline(l, knownNodeIds, onSelectNode)}</p>)}
            </blockquote>
          )
        }
        return (
          <p key={idx} className="nomi-md-p">
            {block.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {renderInline(line, knownNodeIds, onSelectNode)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}
