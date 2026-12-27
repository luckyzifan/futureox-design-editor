/**
 * Lightweight zero-dependency Markdown renderer for streaming assistant replies.
 * Supports headings, paragraphs, bold/italic/code, fenced code blocks with copy,
 * lists, blockquotes, and clickable canvas node-ID chips.
 */
import { Fragment, useEffect, useRef, useState } from 'react'
import { Check, Copy, Layers } from 'lucide-react'
import { useInterfacePreferences, type InterfaceLocale } from '../interface-preference'
import { findLayerRefBlockIndex, findLayerRefClosers, unescapeLayerLabel } from './layer-references'

type KnownNodeIds = Pick<ReadonlySet<string>, 'has'>

type InlinePart =
  | string
  | { kind: 'code' | 'bold' | 'italic'; value: string }
  | { kind: 'layer'; label: string; id: string }

function CodeBlock({ lang, code, locale }: { lang: string; code: string; locale: InterfaceLocale }) {
  const [copied, setCopied] = useState(false)
  const mountedRef = useRef(true)
  const timerRef = useRef<number | null>(null)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      if (!mountedRef.current) return
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        if (mountedRef.current) setCopied(false)
      }, 1500)
    }).catch(error => {
      void error
    })
  }
  const copyLabel = locale === 'en' ? 'Copy code' : '复制代码'
  const buttonText = copied
    ? (locale === 'en' ? 'Copied' : '已复制')
    : (locale === 'en' ? 'Copy' : '复制')
  return (
    <div className="nomi-md-codeblock">
      <div className="nomi-md-codehead">
        <span>{lang || 'text'}</span>
        <button type="button" className="nomi-md-copy" onClick={copy} aria-label={copyLabel}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{buttonText}</span>
        </button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  )
}

/**
 * Strictly linear-time O(n) inline Markdown tokenizer for `[label](layer:id)`,
 * `` `code` ``, `**bold**`, and `*italic*`. Eliminates regex backtracking on
 * adversarial escape sequences such as `[` + `\\`.repeat(n) + `a`.
 */
export function tokenizeInlineMarkdown(text: string): InlinePart[] {
  if (!text) return []
  const parts: InlinePart[] = []
  const closers = findLayerRefClosers(text)
  let closerPtr = 0
  let failedBracketUntil = 0
  let hasBacktick = true
  let hasStar = true
  let nextDoubleStar = text.indexOf('**')
  let nextNl = text.indexOf('\n')
  let plainStart = 0
  let i = 0

  while (i < text.length) {
    while (nextNl >= 0 && nextNl <= i) nextNl = text.indexOf('\n', i + 1)
    const ch = text.charCodeAt(i)
    if (ch === 91 && closerPtr < closers.length) {
      while (closerPtr < closers.length && closers[closerPtr].closeIdx <= i) closerPtr += 1
      if (closerPtr < closers.length && i >= failedBracketUntil) {
        const closer = closers[closerPtr]
        const blockedAt = findLayerRefBlockIndex(text, i, closer)
        if (blockedAt === -1) {
          if (i > plainStart) parts.push(text.slice(plainStart, i))
          const rawLabel = text.slice(i + 1, closer.closeIdx)
          parts.push({ kind: 'layer', label: unescapeLayerLabel(rawLabel) || closer.id, id: closer.id })
          i = closer.endIdx
          plainStart = i
          continue
        }
        failedBracketUntil = blockedAt + 1
      }
    } else if (ch === 96 && hasBacktick) {
      const close = text.indexOf('`', i + 1)
      if (close < 0) {
        hasBacktick = false
      } else if (close > i + 1 && (nextNl < 0 || nextNl > close)) {
        if (i > plainStart) parts.push(text.slice(plainStart, i))
        parts.push({ kind: 'code', value: text.slice(i + 1, close) })
        i = close + 1
        plainStart = i
        continue
      }
    } else if (ch === 42 && hasStar) {
      if (text.charCodeAt(i + 1) === 42) {
        while (nextDoubleStar >= 0 && nextDoubleStar < i + 2) nextDoubleStar = text.indexOf('**', i + 2)
        if (nextDoubleStar > i + 2 && (nextNl < 0 || nextNl > nextDoubleStar)) {
          if (i > plainStart) parts.push(text.slice(plainStart, i))
          parts.push({ kind: 'bold', value: text.slice(i + 2, nextDoubleStar) })
          i = nextDoubleStar + 2
          plainStart = i
          continue
        }
        if (nextDoubleStar < 0 && text.indexOf('*', i + 2) < 0) {
          hasStar = false
        }
      } else {
        const close = text.indexOf('*', i + 1)
        if (close < 0) {
          hasStar = false
        } else if (close > i + 1 && (nextNl < 0 || nextNl > close)) {
          if (i > plainStart) parts.push(text.slice(plainStart, i))
          parts.push({ kind: 'italic', value: text.slice(i + 1, close) })
          i = close + 1
          plainStart = i
          continue
        }
      }
    }
    i += 1
  }

  if (plainStart < text.length) parts.push(text.slice(plainStart))
  return parts
}

function renderInline(
  text: string,
  locale: InterfaceLocale,
  knownNodeIds?: KnownNodeIds,
  onSelectNode?: (nodeId: string) => void,
) {
  const parts = tokenizeInlineMarkdown(text)

  return parts.map((part, i) => {
    if (typeof part === 'string') return <Fragment key={i}>{part}</Fragment>
    if (part.kind === 'layer') {
      if (!onSelectNode) return <Fragment key={i}>{part.label}</Fragment>
      const missing = knownNodeIds ? !knownNodeIds.has(part.id) : false
      const title = missing
        ? (locale === 'en' ? `Layer not found or removed (${part.id})` : `图层不存在或已移除 (${part.id})`)
        : (locale === 'en' ? `Locate layer on canvas: ${part.label}` : `在画布中定位图层：${part.label}`)
      return (
        <button
          key={i}
          type="button"
          className={`nomi-node-chip nomi-layer-pill${missing ? ' is-missing' : ''}`}
          data-layer-ref={part.id}
          data-missing={missing ? 'true' : undefined}
          title={title}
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
          title={locale === 'en' ? `Select canvas layer ${part.value}` : `选中画布图层 ${part.value}`}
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
  locale: preferredLocale,
}: {
  text: string
  knownNodeIds?: KnownNodeIds
  onSelectNode?: (nodeId: string) => void
  /** A detached window can carry the editor locale without its preference store. */
  locale?: InterfaceLocale
}) {
  const preference = useInterfacePreferences()
  const locale = preferredLocale ?? preference.locale
  if (!text) return null
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  return (
    <>
      {lines.map((line, idx) => (
        <Fragment key={idx}>
          {idx > 0 && <br />}
          {renderInline(line, locale, knownNodeIds, onSelectNode)}
        </Fragment>
      ))}
    </>
  )
}

export function MarkdownView({
  text,
  knownNodeIds,
  onSelectNode,
  locale: preferredLocale,
}: {
  text: string
  knownNodeIds?: KnownNodeIds
  onSelectNode?: (nodeId: string) => void
  /** A detached window can carry the editor locale without its preference store. */
  locale?: InterfaceLocale
}) {
  const preference = useInterfacePreferences()
  const locale = preferredLocale ?? preference.locale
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
        if (block.kind === 'code') return <CodeBlock key={idx} lang={block.lang} code={block.code} locale={locale} />
        if (block.kind === 'heading') {
          const content = renderInline(block.text, locale, knownNodeIds, onSelectNode)
          if (block.level === 1) return <h3 key={idx} className="nomi-md-h1">{content}</h3>
          if (block.level === 2) return <h4 key={idx} className="nomi-md-h2">{content}</h4>
          return <h5 key={idx} className="nomi-md-h3">{content}</h5>
        }
        if (block.kind === 'ul') {
          return (
            <ul key={idx} className="nomi-md-list">
              {block.items.map((item, j) => <li key={j}>{renderInline(item, locale, knownNodeIds, onSelectNode)}</li>)}
            </ul>
          )
        }
        if (block.kind === 'ol') {
          return (
            <ol key={idx} className="nomi-md-list">
              {block.items.map((item, j) => <li key={j}>{renderInline(item, locale, knownNodeIds, onSelectNode)}</li>)}
            </ol>
          )
        }
        if (block.kind === 'quote') {
          return (
            <blockquote key={idx} className="nomi-md-quote">
              {block.lines.map((l, j) => <p key={j}>{renderInline(l, locale, knownNodeIds, onSelectNode)}</p>)}
            </blockquote>
          )
        }
        return (
          <p key={idx} className="nomi-md-p">
            {block.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {renderInline(line, locale, knownNodeIds, onSelectNode)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}
