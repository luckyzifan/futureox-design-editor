/** Rich clipboard paste parser for HTML and RTF. Produces plain text plus
 * optional per-range text-run patches shared by canvas and inline editing. */
import { graphemeBoundaries } from './intl-text'
import type { TextRun } from './model'

export type RichTextRun = {
  start: number
  end: number
  weight?: number
  italic?: boolean
  underline?: boolean
  strikethrough?: boolean
  color?: string
  fontSize?: number
}
export type ParsedRichText = { text: string; runs: RichTextRun[] }
export type RichClipboardContent = { html?: string; rtf?: string; text?: string }

type StyleState = {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
  fontSize?: number
}

const emptyStyle = (): StyleState => ({ bold: false, italic: false, underline: false, strike: false })
const copyStyle = (state: StyleState): StyleState => ({ ...state })

const namedEntities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', copy: '\u00a9', reg: '\u00ae',
  trade: '\u2122', bull: '\u2022', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return namedEntities[body.toLowerCase()] ?? match
  })
}

function normalizeColor(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const value = raw.trim().toLowerCase()
  const hex = /^#?([0-9a-f]{6})$/.exec(value)
  if (hex) return `#${hex[1]}`
  const short = /^#?([0-9a-f]{3})$/.exec(value)
  if (short) return `#${short[1].split('').map(c => c + c).join('')}`
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value)
  if (rgb) {
    const hexPart = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')
    return `#${hexPart(Number(rgb[1]))}${hexPart(Number(rgb[2]))}${hexPart(Number(rgb[3]))}`
  }
  if (value === 'black') return '#000000'
  if (value === 'white') return '#ffffff'
  if (value === 'red') return '#ff0000'
  return undefined
}

function parseStyleAttribute(style: string, state: StyleState) {
  for (const declaration of style.split(';')) {
    const [rawKey, rawValue] = declaration.split(':')
    if (!rawKey || rawValue === undefined) continue
    const key = rawKey.trim().toLowerCase(), value = rawValue.trim().toLowerCase()
    if (key === 'font-weight') {
      if (value === 'bold' || value === 'bolder' || Number(value) >= 600) state.bold = true
      else if (value === 'normal' || value === 'lighter' || Number(value) < 600) state.bold = false
    } else if (key === 'font-style') {
      state.italic = value === 'italic' || value === 'oblique' || value.startsWith('oblique ')
    } else if (key === 'text-decoration' || key === 'text-decoration-line') {
      if (value.includes('underline')) state.underline = true
      if (value.includes('line-through')) state.strike = true
      if (value === 'none') { state.underline = false; state.strike = false }
    } else if (key === 'color') {
      state.color = normalizeColor(value)
    } else if (key === 'font-size') {
      const size = /^([\d.]+)\s*(px|pt)$/.exec(value)
      if (size) state.fontSize = size[2] === 'pt' ? Number(size[1]) * 4 / 3 : Number(size[1])
    }
  }
}

const blockTags = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'section', 'article'])
const formattingTags = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'span', 'font', 'a', 'code'])

export function parseRichTextHtml(input: string): ParsedRichText | null {
  if (typeof input !== 'string' || !input) return null
  const cleaned = input
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(?:script|style|head|title)\b[^>]*>[\s\S]*?<\/(?:script|style|head|title)>/gi, '')
  const pieces: { text: string; style: StyleState }[] = []
  const stack: { tag: string; prev: StyleState }[] = []
  let state = emptyStyle()
  let text = ''
  let lastWasNewline = true
  const append = (chunk: string, current: StyleState) => {
    if (!chunk) return
    const normalized = chunk.replace(/\r\n?/g, '\n')
    for (let index = 0; index < normalized.length; index++) {
      const char = normalized[index]
      if (char === '\n') {
        if (!text.length || text.endsWith('\n')) { lastWasNewline = true; continue }
        text += '\n'
        pieces.push({ text: '\n', style: copyStyle(current) })
        lastWasNewline = true
      } else {
        text += char
        pieces.push({ text: char, style: copyStyle(current) })
        lastWasNewline = false
      }
    }
  }
  let at = 0
  const tokens = /<[^>]*>/g
  for (let match: RegExpExecArray | null; (match = tokens.exec(cleaned));) {
    if (match.index > at) append(decodeEntities(cleaned.slice(at, match.index)), state)
    at = tokens.lastIndex
    const raw = match[0].slice(1, -1).trim()
    if (!raw || raw.startsWith('!') || raw.startsWith('?')) continue
    const closing = raw.startsWith('/')
    const body = closing ? raw.slice(1).trim() : raw
    const selfClosing = body.endsWith('/')
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(body)
    if (!tagMatch) continue
    const tag = tagMatch[1].toLowerCase()
    if (!closing) {
      if (tag === 'br') { append('\n', state); continue }
      if (blockTags.has(tag) && text.length && !lastWasNewline) append('\n', state)
      const attrs = body.slice(tagMatch[0].length)
      const next = copyStyle(state)
      if (tag === 'b' || tag === 'strong') next.bold = true
      else if (tag === 'i' || tag === 'em') next.italic = true
      else if (tag === 'u' || tag === 'ins') next.underline = true
      else if (tag === 's' || tag === 'strike' || tag === 'del') next.strike = true
      const styleAttr = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
      if (styleAttr) parseStyleAttribute(styleAttr[1] ?? styleAttr[2] ?? '', next)
      if (tag === 'font') {
        const color = /\bcolor\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
        const parsed = normalizeColor(color?.[1] ?? color?.[2])
        if (parsed) next.color = parsed
      }
      if (tag === 'span' || formattingTags.has(tag) || blockTags.has(tag)) {
        if (!selfClosing) stack.push({ tag, prev: state })
        state = next
        if (formattingTags.has(tag) && !styleAttr && tag === 'span') state = next
      }
      if (blockTags.has(tag) && selfClosing) append('\n', state)
      continue
    }
    if (tag === 'br') continue
    const entry = [...stack].reverse().find(item => item.tag === tag)
    if (entry) {
      while (stack.length) {
        const popped = stack.pop()!
        if (popped.tag === tag) { state = popped.prev; break }
      }
    }
    if (blockTags.has(tag) && text.length && !text.endsWith('\n')) append('\n', state)
  }
  if (at < cleaned.length) append(decodeEntities(cleaned.slice(at)), state)
  while (text.endsWith('\n')) { text = text.slice(0, -1); pieces.pop() }
  if (!text.length) return null
  const chars = pieces.slice(0, text.length)
  return buildParsed(text, chars)
}

function buildParsed(text: string, pieces: { text: string; style: StyleState }[]): ParsedRichText {
  const boundaries = graphemeBoundaries(text)
  const snapStart = (pos: number) => {
    for (let i = boundaries.length - 1; i >= 0; i--) if (boundaries[i] <= pos) return boundaries[i]
    return 0
  }
  const snapEnd = (pos: number) => {
    for (const boundary of boundaries) if (boundary >= pos) return boundary
    return text.length
  }
  const runs: RichTextRun[] = []
  let offset = 0
  for (const piece of pieces) {
    const start = offset, end = offset + piece.text.length
    offset = end
    const style = piece.style
    const run: RichTextRun = { start, end }
    if (style.bold) run.weight = 700
    if (style.italic) run.italic = true
    if (style.underline) run.underline = true
    if (style.strike) run.strikethrough = true
    if (style.color) run.color = style.color
    if (style.fontSize && Number.isFinite(style.fontSize) && style.fontSize >= 1 && style.fontSize <= 4096) run.fontSize = Math.round(style.fontSize * 100) / 100
    if (Object.keys(run).length === 2) continue
    const previous = runs[runs.length - 1]
    if (previous && previous.end === start) {
      const same = previous.weight === run.weight && previous.italic === run.italic &&
        previous.underline === run.underline && previous.strikethrough === run.strikethrough &&
        previous.color === run.color && previous.fontSize === run.fontSize
      if (same) { previous.end = end; continue }
    }
    run.start = snapStart(start)
    run.end = snapEnd(end)
    if (run.start < run.end) runs.push(run)
  }
  // Merge after snapping and keep only valid non-overlapping ranges.
  const merged: RichTextRun[] = []
  for (const run of runs) {
    if (run.start >= run.end) continue
    const previous = merged[merged.length - 1]
    if (previous && run.start < previous.end) {
      if (run.end <= previous.end) continue
      run.start = previous.end
      if (run.start >= run.end) continue
    }
    if (previous && previous.end === run.start &&
        previous.weight === run.weight && previous.italic === run.italic &&
        previous.underline === run.underline && previous.strikethrough === run.strikethrough &&
        previous.color === run.color && previous.fontSize === run.fontSize) {
      previous.end = run.end
    } else merged.push(run)
  }
  return { text, runs: merged }
}

function rtfColorTable(rtf: string): string[] {
  const match = /\{\\colortbl\b([\s\S]*?)\}/i.exec(rtf)
  if (!match) return []
  const colors: string[] = ['']
  for (const entry of match[1].split(';')) {
    const r = /\\red(\d+)/i.exec(entry), g = /\\green(\d+)/i.exec(entry), b = /\\blue(\d+)/i.exec(entry)
    if (!r || !g || !b) { if (entry.trim()) colors.push(''); continue }
    const hex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')
    colors.push(`#${hex(r[1])}${hex(g[1])}${hex(b[1])}`)
  }
  return colors
}

function skipRtfGroup(rtf: string, start: number): number {
  let depth = 0
  for (let i = start; i < rtf.length; i++) {
    if (rtf[i] === '{') depth++
    else if (rtf[i] === '}') { depth--; if (depth <= 0) return i + 1 }
    else if (rtf[i] === '\\') i++
  }
  return rtf.length
}

export function parseRichTextRtf(input: string): ParsedRichText | null {
  if (typeof input !== 'string' || !input.trimStart().startsWith('{\\rtf')) return null
  const colors = rtfColorTable(input)
  let state = emptyStyle()
  const stack: StyleState[] = []
  const groupStarts: number[] = []
  let text = ''
  const pieces: { text: string; style: StyleState }[] = []
  let ucSkip = 1
  const append = (value: string) => {
    for (let index = 0; index < value.length; index++) {
      const char = value[index]
      text += char
      pieces.push({ text: char, style: copyStyle(state) })
    }
  }
  for (let i = 0; i < input.length;) {
    const ch = input[i]
    if (ch === '{') { stack.push(copyStyle(state)); groupStarts.push(i); i++; continue }
    if (ch === '}') { state = stack.pop() ?? emptyStyle(); groupStarts.pop(); i++; continue }
    if (ch === '\r' || ch === '\n') { i++; continue }
    if (ch !== '\\') { append(ch); i++; continue }
    const next = input[i + 1]
    if (next === undefined) break
    if (next === '\\' || next === '{' || next === '}') { append(next); i += 2; continue }
    if (next === '~') { append('\u00a0'); i += 2; continue }
    if (next === '-' || next === '_') { i += 2; continue }
    if (next === '*') {
      const start = groupStarts.pop() ?? Math.max(0, i - 1)
      state = stack.pop() ?? emptyStyle()
      i = skipRtfGroup(input, start)
      continue
    }
    if (next === "'") {
      const hex = input.slice(i + 2, i + 4)
      const code = parseInt(hex, 16)
      if (Number.isFinite(code)) append(String.fromCharCode(code))
      i += 4
      continue
    }
    const word = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(input.slice(i))
    if (!word) { i += 2; continue }
    const name = word[1].toLowerCase(), param = word[2] ? Number(word[2]) : undefined
    i += word[0].length
    if (name === 'fonttbl' || name === 'stylesheet' || name === 'info' || name === 'pict' || name === 'header' || name === 'footer' || name === 'listtable' || name === 'listoverridetable') {
      if (i > 0 && input[i - 1] === '{') { /* current group skip */ }
      // Skip the contents of this group up to its closing brace.
      let depth = 1
      while (i < input.length && depth > 0) {
        if (input[i] === '{') depth++
        else if (input[i] === '}') depth--
        else if (input[i] === '\\') i++
        i++
      }
      stack.pop()
      groupStarts.pop()
      continue
    }
    if (name === 'colortbl') {
      let depth = 1
      while (i < input.length && depth > 0) {
        if (input[i] === '{') depth++
        else if (input[i] === '}') depth--
        else if (input[i] === '\\') i++
        i++
      }
      stack.pop()
      groupStarts.pop()
      continue
    }
    if (name === 'uc') { ucSkip = Math.max(0, Math.min(4, param ?? 1)); continue }
    if (name === 'u') {
      const value = param ?? 0
      append(String.fromCharCode(value < 0 ? value + 65536 : value))
      let skipped = 0
      while (i < input.length && skipped < ucSkip) {
        if (input[i] === '\\' && input[i + 1] === "'") { i += 4; skipped++; continue }
        if (input[i] === '{' || input[i] === '}') break
        i++; skipped++
      }
      continue
    }
    if (name === 'par' || name === 'line') { append('\n'); continue }
    if (name === 'tab') { append('\t'); continue }
    if (name === 'plain') { state = emptyStyle(); ucSkip = 1; continue }
    if (name === 'pard') { continue }
    if (name === 'b') { state.bold = param !== 0; continue }
    if (name === 'i') { state.italic = param !== 0; continue }
    if (name === 'ul') { state.underline = param !== 0; continue }
    if (name === 'ulnone') { state.underline = false; continue }
    if (name === 'strike' || name === 'strikethrough') { state.strike = param !== 0; continue }
    if (name === 'fs') { if (param && param > 0) state.fontSize = param / 2; continue }
    if (name === 'cf') {
      const index = param ?? 1
      if (index >= 1 && index < colors.length && colors[index]) state.color = colors[index]
      continue
    }
    // Unknown control word: ignore it (and an optional delimiter was consumed by the regex).
  }
  while (text.endsWith('\n')) text = text.slice(0, -1)
  if (!text.length) return null
  return buildParsed(text, pieces.slice(0, text.length))
}

export function parseClipboardRichText(content: RichClipboardContent | null | undefined): ParsedRichText | null {
  if (!content) return null
  if (typeof content.html === 'string' && content.html.trim()) {
    const parsed = parseRichTextHtml(content.html)
    if (parsed) return parsed
  }
  if (typeof content.rtf === 'string' && content.rtf.trim()) {
    const parsed = parseRichTextRtf(content.rtf)
    if (parsed) return parsed
  }
  const text = content.text
  if (typeof text === 'string' && text.trim()) {
    if (/^\s*\{\\rtf/i.test(text)) {
      const parsed = parseRichTextRtf(text)
      if (parsed) return parsed
    }
    return { text: text.replace(/\r\n?/g, '\n'), runs: [] }
  }
  return null
}

export function richTextRunPatch(run: RichTextRun): Partial<Omit<TextRun, 'start' | 'end'>> {
  const patch: Partial<Omit<TextRun, 'start' | 'end'>> = {}
  if (run.weight !== undefined) patch.weight = run.weight
  if (run.italic !== undefined) patch.italic = run.italic
  if (run.underline !== undefined) patch.underline = run.underline
  if (run.strikethrough !== undefined) patch.strikethrough = run.strikethrough
  if (run.color !== undefined) patch.color = run.color
  if (run.fontSize !== undefined) patch.fontSize = run.fontSize
  return patch
}
