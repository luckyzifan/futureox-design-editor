/** Rich clipboard paste parser for HTML and RTF. Produces plain text plus
 * optional per-range text-run patches shared by canvas and inline editing. */
import { defaultColorSettings, validColor, type ColorSettings } from './color'
import { downgradeColorForDocument } from './color-field'
import { CSS_NAMED_COLORS } from './css-color-names'
import { graphemeBoundaries } from './intl-text'
import type { TextRun } from './model'
import { normalizeSafePrototypeUrl, validTextLinkUrl } from './safe-url'
import { svgColorWithAlphaParser } from './svg-color'

export type RichTextRun = {
  start: number
  end: number
  weight?: number
  italic?: boolean
  underline?: boolean
  strikethrough?: boolean
  color?: string
  fontSize?: number
  link?: string
}
export type ParsedRichText = { text: string; runs: RichTextRun[] }
export type RichClipboardContent = { html?: string; rtf?: string; text?: string }

type StyleState = {
  weight?: number
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
  fontSize?: number
  link?: string
}

const emptyStyle = (): StyleState => ({ italic: false, underline: false, strike: false })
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
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return '\ufffd'
      }
      return String.fromCodePoint(code)
    }
    const name = body.toLowerCase()
    return Object.hasOwn(namedEntities, name) ? namedEntities[name] : match
  })
}

const parseSvgColorWithAlpha = svgColorWithAlphaParser()

function roundChannel(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6
  return Object.is(rounded, -0) ? 0 : rounded
}

function parseColorFunctionToken(raw: string): number | undefined {
  const trimmed = raw.trim()
  const percent = trimmed.endsWith('%')
  const numberText = percent ? trimmed.slice(0, -1) : trimmed
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(numberText)) return undefined
  const value = Number(numberText)
  if (!Number.isFinite(value)) return undefined
  return percent ? value / 100 : value
}

function normalizeColor(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const value = raw.trim().replace(/\s*!important\s*$/i, '').trim()
  if (!value) return undefined
  const lowered = value.toLowerCase()
  if (lowered === 'transparent') return 'color(srgb 0 0 0 / 0)'
  if (Object.hasOwn(CSS_NAMED_COLORS, lowered)) return CSS_NAMED_COLORS[lowered]
  // Bare legacy 3/6-digit hex without leading '#' (e.g. <font color="ff0000">)
  if (/^[0-9a-f]{6}$/i.test(lowered)) return `#${lowered}`
  if (/^[0-9a-f]{3}$/i.test(lowered)) return `#${lowered.split('').map(c => c + c).join('')}`
  const colorFn = /^color\(\s*(display-p3|srgb)\s+([^\s/)]+)\s+([^\s/)]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i.exec(value)
  if (colorFn) {
    const space = colorFn[1].toLowerCase()
    const channels = [colorFn[2], colorFn[3], colorFn[4]].map(parseColorFunctionToken)
    if (channels.some(c => c === undefined)) return undefined
    const alpha = colorFn[5] !== undefined ? parseColorFunctionToken(colorFn[5]) : undefined
    if (colorFn[5] !== undefined && (alpha === undefined || alpha < 0 || alpha > 1)) return undefined
    const formatted = (channels as number[]).map(roundChannel).join(' ')
    const canonical = alpha !== undefined && alpha < 1
      ? `color(${space} ${formatted} / ${roundChannel(alpha)})`
      : `color(${space} ${formatted})`
    return validColor(canonical, true) ? canonical : undefined
  }
  try {
    const parsed = parseSvgColorWithAlpha(value)
    if (parsed.alpha >= 1) return parsed.color
    if (/^#[0-9a-f]{6}$/i.test(parsed.color)) {
      const channels = [1, 3, 5].map(i => roundChannel(parseInt(parsed.color.slice(i, i + 2), 16) / 255))
      return `color(srgb ${channels.join(' ')} / ${roundChannel(parsed.alpha)})`
    }
    return parsed.color
  } catch {
    return undefined
  }
}

function resolveRelativeFontWeight(current: number | undefined, keyword: 'bolder' | 'lighter'): number | undefined {
  const base = current ?? 400
  if (keyword === 'bolder') {
    if (base < 350) return undefined
    return base < 550 ? 700 : 900
  }
  if (base > 750) return 700
  return base >= 550 ? undefined : 100
}

function parseStyleAttribute(style: string, state: StyleState) {
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const key = declaration.slice(0, colon).trim().toLowerCase()
    const rawValue = declaration.slice(colon + 1).trim().replace(/\s*!important\s*$/i, '').trim()
    const value = rawValue.toLowerCase()
    if (!key || !value) continue
    if (key === 'font-weight') {
      if (value === 'bold') state.weight = 700
      else if (value === 'normal') state.weight = undefined
      else if (value === 'bolder' || value === 'lighter') state.weight = resolveRelativeFontWeight(state.weight, value)
      else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
        const numeric = Number(value)
        if (Number.isFinite(numeric) && numeric >= 1 && numeric <= 1000) {
          const rounded = Math.round(numeric)
          state.weight = rounded === 400 ? undefined : rounded
        }
      }
    } else if (key === 'font-style') {
      state.italic = value === 'italic' || value === 'oblique' || value.startsWith('oblique ')
    } else if (key === 'text-decoration' || key === 'text-decoration-line') {
      const tokens = value.split(/\s+/)
      const hasUnderline = tokens.includes('underline')
      const hasLineThrough = tokens.includes('line-through')
      if (tokens.includes('none') && !hasUnderline && !hasLineThrough) {
        state.underline = false
        state.strike = false
      } else {
        if (hasUnderline) state.underline = true
        if (hasLineThrough) state.strike = true
      }
    } else if (key === 'color') {
      const parsed = normalizeColor(rawValue)
      if (parsed) state.color = parsed
    } else if (key === 'font-size') {
      const size = /^(\d+(?:\.\d+)?|\.\d+)\s*(px|pt|rem)$/.exec(value)
      if (size) {
        const amount = Number(size[1])
        const px = size[2] === 'pt' ? (amount * 4) / 3 : size[2] === 'rem' ? amount * 16 : amount
        if (Number.isFinite(px) && px >= 1 && px <= 4096) {
          state.fontSize = px
        }
      }
    }
  }
}

const blockTags = new Set(['p', 'div', 'li', 'tr', 'ul', 'ol', 'table', 'dl', 'dt', 'dd', 'caption', 'figure', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside'])
const structuralStyleTags = new Set(['tbody', 'thead', 'tfoot', 'body', 'html'])
const formattingTags = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'span', 'font', 'a', 'code', 'td', 'th', 'mark', 'label', 'small', 'sub', 'sup', 'abbr', 'cite', 'q', 'time', 'kbd', 'samp', 'var'])
const tableCellTags = new Set(['td', 'th'])

function nextHtmlTag(input: string, from: number): { start: number; end: number; raw: string } | null {
  let start = input.indexOf('<', from)
  while (start >= 0) {
    const lead = input[start + 1]
    if (lead && /[a-zA-Z/?!]/.test(lead)) {
      let quote = ''
      for (let i = start + 1; i < input.length; i++) {
        const ch = input[i]
        if (quote) {
          if (ch === quote) quote = ''
        } else if (ch === '"' || ch === "'") {
          quote = ch
        } else if (ch === '>') {
          return { start, end: i + 1, raw: input.slice(start + 1, i) }
        }
      }
      return null
    }
    start = input.indexOf('<', start + 1)
  }
  return null
}

function parseHtmlAttributes(attrs: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (let match: RegExpExecArray | null; (match = re.exec(attrs));) {
    const attrName = match[1].toLowerCase()
    const attrValue = match[2] ?? match[3] ?? match[4] ?? ''
    if (!Object.hasOwn(out, attrName)) out[attrName] = attrValue
  }
  return out
}

function preservesWhitespaceStyle(style: string): boolean {
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    if (declaration.slice(0, colon).trim().toLowerCase() !== 'white-space') continue
    const val = declaration.slice(colon + 1).trim().replace(/\s*!important\s*$/i, '').trim().toLowerCase()
    return val === 'pre' || val === 'pre-wrap' || val === 'break-spaces'
  }
  return false
}

const RAW_IGNORED_TAGS = new Set(['script', 'style', 'title'])

function stripIgnoredHtmlBlocks(input: string): string {
  const withoutComments = input.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  let out = ''
  let cursor = 0
  while (cursor < withoutComments.length) {
    const tagToken = nextHtmlTag(withoutComments, cursor)
    if (!tagToken) {
      out += withoutComments.slice(cursor)
      break
    }
    const raw = tagToken.raw.trim()
    const match = !raw.startsWith('/') && !raw.startsWith('!') && !raw.startsWith('?')
      ? /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(raw)
      : null
    const tag = match ? match[1].toLowerCase() : ''
    const selfClosing = raw.endsWith('/')
    if (!selfClosing && (RAW_IGNORED_TAGS.has(tag) || tag === 'head')) {
      const closeRe = new RegExp(`<\\/${tag}(?=[\\s/>])[^>]*>`, 'gi')
      closeRe.lastIndex = tagToken.end
      const closeMatch = closeRe.exec(withoutComments)
      if (closeMatch) {
        out += withoutComments.slice(cursor, tagToken.start)
        cursor = closeMatch.index + closeMatch[0].length
        continue
      }
      if (RAW_IGNORED_TAGS.has(tag)) {
        // HTML5 raw-text elements without a closing tag extend to EOF so CSS/JS
        // source is never pasted as plain text.
        out += withoutComments.slice(cursor, tagToken.start)
        cursor = withoutComments.length
        break
      }
      // HTML5 <head> has an optional end tag; drop the opening tag without
      // swallowing a following <body>, while still stripping nested style/script/title.
      out += withoutComments.slice(cursor, tagToken.start)
      cursor = tagToken.end
      continue
    }
    out += withoutComments.slice(cursor, tagToken.end)
    cursor = tagToken.end
  }
  return out
}

export function parseRichTextHtml(input: string): ParsedRichText | null {
  if (typeof input !== 'string' || !input) return null
  const cleaned = stripIgnoredHtmlBlocks(input)
  const pieces: { text: string; style: StyleState }[] = []
  const stack: { tag: string; prev: StyleState; prevPre: boolean }[] = []
  const rowCellCounts: number[] = []
  let state = emptyStyle()
  let preformatted = false
  let text = ''
  let atLineStart = true
  let pendingSpace: StyleState | null = null

  const pushChar = (char: string, style: StyleState) => {
    text += char
    pieces.push({ text: char, style: copyStyle(style) })
  }
  const emitLineBreak = (current: StyleState, explicit: boolean) => {
    pendingSpace = null
    if (explicit) {
      if (text.length > 0) pushChar('\n', current)
      atLineStart = true
      return
    }
    if (text.length > 0 && !atLineStart) {
      pushChar('\n', current)
      atLineStart = true
    }
  }
  const emitTab = (current: StyleState) => {
    pendingSpace = null
    pushChar('\t', current)
    atLineStart = true
  }
  const appendText = (chunk: string, current: StyleState) => {
    if (!chunk) return
    const normalized = chunk.replace(/\r\n?/g, '\n')
    if (preformatted) {
      if (pendingSpace) {
        pushChar(' ', pendingSpace)
        pendingSpace = null
      }
      for (let index = 0; index < normalized.length; index++) {
        const char = normalized[index]
        pushChar(char, current)
        atLineStart = char === '\n'
      }
      return
    }
    for (let index = 0; index < normalized.length; index++) {
      const char = normalized[index]
      if (char === ' ' || char === '\t' || char === '\n' || char === '\f') {
        if (!atLineStart && !pendingSpace) pendingSpace = copyStyle(current)
      } else {
        if (pendingSpace) {
          pushChar(' ', pendingSpace)
          pendingSpace = null
        }
        pushChar(char, current)
        atLineStart = false
      }
    }
  }
  let at = 0
  for (let tagToken = nextHtmlTag(cleaned, at); tagToken; tagToken = nextHtmlTag(cleaned, at)) {
    if (tagToken.start > at) appendText(decodeEntities(cleaned.slice(at, tagToken.start)), state)
    at = tagToken.end
    const raw = tagToken.raw.trim()
    if (!raw || raw.startsWith('!') || raw.startsWith('?')) continue
    const closing = raw.startsWith('/')
    const body = closing ? raw.slice(1).trim() : raw
    const selfClosing = body.endsWith('/')
    const cleanBody = selfClosing ? body.slice(0, -1).trim() : body
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(cleanBody)
    if (!tagMatch) continue
    const tag = tagMatch[1].toLowerCase()
    if (!closing) {
      if (tag === 'br') { emitLineBreak(state, true); continue }
      if (tag === 'tr') {
        emitLineBreak(state, false)
        if (!selfClosing) rowCellCounts.push(0)
      } else if (tableCellTags.has(tag)) {
        if (!rowCellCounts.length) rowCellCounts.push(0)
        const currentCount = rowCellCounts[rowCellCounts.length - 1]
        if (currentCount > 0) emitTab(state)
        rowCellCounts[rowCellCounts.length - 1] = currentCount + 1
      } else if (blockTags.has(tag)) {
        emitLineBreak(state, false)
      }
      const attrs = parseHtmlAttributes(cleanBody.slice(tagMatch[0].length))
      const next = copyStyle(state)
      if (tag === 'b' || tag === 'strong' || tag === 'th') next.weight = 700
      else if (tag === 'i' || tag === 'em') next.italic = true
      else if (tag === 'u' || tag === 'ins') next.underline = true
      else if (tag === 's' || tag === 'strike' || tag === 'del') next.strike = true
      else if (tag === 'a' && attrs.href) {
        const safeUrl = normalizeSafePrototypeUrl(decodeEntities(attrs.href))
        if (safeUrl && validTextLinkUrl(safeUrl)) next.link = safeUrl
      }
      const decodedStyle = attrs.style ? decodeEntities(attrs.style) : ''
      if (decodedStyle) parseStyleAttribute(decodedStyle, next)
      if (tag === 'font' && attrs.color) {
        const parsed = normalizeColor(decodeEntities(attrs.color))
        if (parsed) next.color = parsed
      }
      const nextPre: boolean = preformatted || tag === 'pre' || (decodedStyle ? preservesWhitespaceStyle(decodedStyle) : false)
      if (tag === 'span' || formattingTags.has(tag) || blockTags.has(tag) || structuralStyleTags.has(tag)) {
        if (!selfClosing) {
          stack.push({ tag, prev: state, prevPre: preformatted })
          state = next
          preformatted = nextPre
        }
      }
      if (blockTags.has(tag) && selfClosing) emitLineBreak(state, false)
      continue
    }
    if (tag === 'br') continue
    if (tag === 'tr' && rowCellCounts.length) rowCellCounts.pop()
    const entry = [...stack].reverse().find(item => item.tag === tag)
    if (entry) {
      while (stack.length) {
        const popped = stack.pop()
        if (!popped) break
        if (popped.tag === tag) {
          state = popped.prev
          preformatted = popped.prevPre
          break
        }
      }
    }
    if (blockTags.has(tag)) emitLineBreak(state, false)
  }
  if (at < cleaned.length) appendText(decodeEntities(cleaned.slice(at)), state)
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
    if (style.weight !== undefined) run.weight = style.weight
    if (style.italic) run.italic = true
    if (style.underline) run.underline = true
    if (style.strike) run.strikethrough = true
    if (style.color) run.color = style.color
    if (style.fontSize && Number.isFinite(style.fontSize) && style.fontSize >= 1 && style.fontSize <= 4096) run.fontSize = Math.round(style.fontSize * 100) / 100
    if (style.link) run.link = style.link
    if (Object.keys(run).length === 2) continue
    const previous = runs[runs.length - 1]
    if (previous && previous.end === start) {
      const same = previous.weight === run.weight && previous.italic === run.italic &&
        previous.underline === run.underline && previous.strikethrough === run.strikethrough &&
        previous.color === run.color && previous.fontSize === run.fontSize && previous.link === run.link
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
        previous.color === run.color && previous.fontSize === run.fontSize && previous.link === run.link) {
      previous.end = run.end
    } else merged.push(run)
  }
  return { text, runs: merged }
}

function rtfColorTable(rtf: string): string[] {
  const match = /\{\\colortbl\b([\s\S]*?)\}/i.exec(rtf)
  if (!match) return []
  // Every entry in an RTF \colortbl is terminated by ';', starting at index 0.
  // A leading ';' represents the auto-color slot at index 0; when absent, the
  // first RGB entry directly occupies index 0.
  const parts = match[1].split(';')
  if (parts.length && !parts[parts.length - 1].trim()) parts.pop()
  const colors: string[] = []
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')
  for (const entry of parts) {
    const r = /\\red(\d+)/i.exec(entry)
    const g = /\\green(\d+)/i.exec(entry)
    const b = /\\blue(\d+)/i.exec(entry)
    if (!r && !g && !b) {
      colors.push('')
      continue
    }
    colors.push(`#${hex(r ? Number(r[1]) : 0)}${hex(g ? Number(g[1]) : 0)}${hex(b ? Number(b[1]) : 0)}`)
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

const WIN1252_80_9F: readonly string[] = [
  '\u20ac', '\u0081', '\u201a', '\u0192', '\u201e', '\u2026', '\u2020', '\u2021',
  '\u02c6', '\u2030', '\u0160', '\u2039', '\u0152', '\u008d', '\u017d', '\u008f',
  '\u0090', '\u2018', '\u2019', '\u201c', '\u201d', '\u2022', '\u2013', '\u2014',
  '\u02dc', '\u2122', '\u0161', '\u203a', '\u0153', '\u009d', '\u017e', '\u0178',
]

const MAC_ROMAN_80_FF =
  '\u00c4\u00c5\u00c7\u00c9\u00d1\u00d6\u00dc\u00e1\u00e0\u00e2\u00e4\u00e3\u00e5\u00e7\u00e9\u00e8' +
  '\u00ea\u00eb\u00ed\u00ec\u00ee\u00ef\u00f1\u00f3\u00f2\u00f4\u00f6\u00f5\u00fa\u00f9\u00fb\u00fc' +
  '\u2020\u00b0\u00a2\u00a3\u00a7\u2022\u00b6\u00df\u00ae\u00a9\u2122\u00b4\u00a8\u2260\u00c6\u00d8' +
  '\u221e\u00b1\u2264\u2265\u00a5\u00b5\u2202\u2211\u220f\u03c0\u222b\u00aa\u00ba\u03a9\u00e6\u00f8' +
  '\u00bf\u00a1\u00ac\u221a\u0192\u2248\u2206\u00ab\u00bb\u2026\u00a0\u00c0\u00c3\u00d5\u0152\u0153' +
  '\u2013\u2014\u201c\u201d\u2018\u2019\u00f7\u25ca\u00ff\u0178\u2044\u20ac\u2039\u203a\ufb01\ufb02' +
  '\u2021\u00b7\u201a\u201e\u2030\u00c2\u00ca\u00c1\u00cb\u00c8\u00cd\u00ce\u00cf\u00cc\u00d3\u00d4' +
  '\uf8ff\u00d2\u00da\u00db\u00d9\u0131\u02c6\u02dc\u00af\u02d8\u02d9\u02da\u00b8\u02dd\u02db\u02c7'

const RTF_CODEPAGE_ENCODINGS: Readonly<Record<number, string>> = {
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  10000: 'macintosh',
  65001: 'utf-8',
}

const RTF_SKIPPED_DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer',
  'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf',
  'listtable', 'listoverridetable', 'fldinst', 'xmlnstbl', 'rsidtbl', 'generator',
])

const RTF_TYPOGRAPHY_SYMBOLS: Readonly<Record<string, string>> = {
  lquote: '\u2018',
  rquote: '\u2019',
  ldblquote: '\u201c',
  rdblquote: '\u201d',
  endash: '\u2013',
  emdash: '\u2014',
  bullet: '\u2022',
}

function decodeWin1252Bytes(bytes: readonly number[]): string {
  let out = ''
  for (const code of bytes) {
    out += code >= 0x80 && code <= 0x9f ? WIN1252_80_9F[code - 0x80] : String.fromCharCode(code)
  }
  return out
}

function decodeRtfBytes(bytes: readonly number[], encoding: string): string {
  if (!bytes.length) return ''
  if (encoding === 'windows-1252') return decodeWin1252Bytes(bytes)
  if (encoding === 'macintosh') {
    let out = ''
    for (const code of bytes) {
      out += code >= 0x80 && code <= 0xff ? MAC_ROMAN_80_FF[code - 0x80] : String.fromCharCode(code)
    }
    return out
  }
  if (typeof TextDecoder === 'function') {
    try {
      return new TextDecoder(encoding).decode(Uint8Array.from(bytes))
    } catch {
      return decodeWin1252Bytes(bytes)
    }
  }
  return decodeWin1252Bytes(bytes)
}

function extractRtfFieldHyperlink(rtf: string, fieldGroupStart: number, encoding: string): string | undefined {
  const fieldEnd = skipRtfGroup(rtf, fieldGroupStart)
  const slice = rtf.slice(fieldGroupStart, fieldEnd)
  const instMatch = /\{(?:\\\*\\fldinst|\\fldinst)\b/i.exec(slice)
  if (!instMatch) return undefined
  const instStart = fieldGroupStart + instMatch.index
  const instEnd = skipRtfGroup(rtf, instStart)
  let raw = ''
  const hexBytes: number[] = []
  const flushHex = () => {
    if (!hexBytes.length) return
    raw += decodeRtfBytes(hexBytes, encoding)
    hexBytes.length = 0
  }
  for (let i = instStart + instMatch[0].length; i < instEnd - 1;) {
    const ch = rtf[i]
    if (ch === '{' || ch === '}' || ch === '\r' || ch === '\n') {
      flushHex()
      i++
      continue
    }
    if (ch !== '\\') {
      flushHex()
      raw += ch
      i++
      continue
    }
    const next = rtf[i + 1]
    if (next === undefined) break
    if (next === '\\' || next === '{' || next === '}') {
      flushHex()
      raw += next
      i += 2
      continue
    }
    if (next === "'") {
      const code = parseInt(rtf.slice(i + 2, i + 4), 16)
      if (Number.isFinite(code)) hexBytes.push(code)
      i += 4
      continue
    }
    flushHex()
    const word = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i))
    if (!word) { i += 2; continue }
    const name = word[1].toLowerCase(), param = word[2] ? Number(word[2]) : undefined
    i += word[0].length
    if (name === 'u' && param !== undefined) {
      const code = param < 0 ? param + 65536 : param
      if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        raw += String.fromCodePoint(code)
      }
    }
  }
  flushHex()
  const match = /\bHYPERLINK\s+(?:"([^"]+)"|'([^']+)'|([^\s]+))/i.exec(raw)
  const candidate = match?.[1] ?? match?.[2] ?? match?.[3]
  if (!candidate) return undefined
  const safeUrl = normalizeSafePrototypeUrl(candidate)
  return safeUrl && validTextLinkUrl(safeUrl) ? safeUrl : undefined
}

export function parseRichTextRtf(input: string): ParsedRichText | null {
  if (typeof input !== 'string' || !input.trimStart().startsWith('{\\rtf')) return null
  const colors = rtfColorTable(input)
  let state = emptyStyle()
  let encoding = 'windows-1252'
  const stack: Array<{ style: StyleState; ucSkip: number }> = []
  const groupStarts: number[] = []
  let text = ''
  const pieces: { text: string; style: StyleState }[] = []
  let ucSkip = 1
  const popGroup = () => {
    const popped = stack.pop()
    state = popped?.style ?? emptyStyle()
    ucSkip = popped?.ucSkip ?? 1
  }
  const append = (value: string) => {
    for (let index = 0; index < value.length; index++) {
      const char = value[index]
      text += char
      pieces.push({ text: char, style: copyStyle(state) })
    }
  }
  for (let i = 0; i < input.length;) {
    const ch = input[i]
    if (ch === '{') { stack.push({ style: copyStyle(state), ucSkip }); groupStarts.push(i); i++; continue }
    if (ch === '}') { popGroup(); groupStarts.pop(); i++; continue }
    if (ch === '\r' || ch === '\n') { i++; continue }
    if (ch !== '\\') { append(ch); i++; continue }
    const next = input[i + 1]
    if (next === undefined) break
    if (next === '\\' || next === '{' || next === '}') { append(next); i += 2; continue }
    if (next === '\n') { append('\n'); i += 2; continue }
    if (next === '\r') { append('\n'); i += input[i + 2] === '\n' ? 3 : 2; continue }
    if (next === '~') { append('\u00a0'); i += 2; continue }
    if (next === '-' || next === '_') { i += 2; continue }
    if (next === '*') {
      const start = groupStarts.pop() ?? Math.max(0, i - 1)
      popGroup()
      i = skipRtfGroup(input, start)
      continue
    }
    if (next === "'") {
      const bytes: number[] = []
      while (input[i] === '\\' && input[i + 1] === "'") {
        const hex = input.slice(i + 2, i + 4)
        const code = parseInt(hex, 16)
        if (Number.isFinite(code)) bytes.push(code)
        i += 4
      }
      if (bytes.length) append(decodeRtfBytes(bytes, encoding))
      continue
    }
    const word = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(input.slice(i))
    if (!word) { i += 2; continue }
    const name = word[1].toLowerCase(), param = word[2] ? Number(word[2]) : undefined
    i += word[0].length
    if (name === 'mac') { encoding = 'macintosh'; continue }
    if (name === 'ansi') { encoding = 'windows-1252'; continue }
    if (name === 'ansicpg' && param !== undefined && Object.hasOwn(RTF_CODEPAGE_ENCODINGS, param)) {
      encoding = RTF_CODEPAGE_ENCODINGS[param]
      continue
    }
    if (name === 'field') {
      const fieldStart = groupStarts[groupStarts.length - 1]
      if (fieldStart !== undefined) {
        const link = extractRtfFieldHyperlink(input, fieldStart, encoding)
        if (link) state.link = link
      }
      continue
    }
    if (RTF_SKIPPED_DESTINATIONS.has(name)) {
      let depth = 1
      while (i < input.length && depth > 0) {
        if (input[i] === '{') depth++
        else if (input[i] === '}') depth--
        else if (input[i] === '\\') i++
        i++
      }
      popGroup()
      groupStarts.pop()
      continue
    }
    if (Object.hasOwn(RTF_TYPOGRAPHY_SYMBOLS, name)) {
      append(RTF_TYPOGRAPHY_SYMBOLS[name])
      continue
    }
    if (name === 'uc') { ucSkip = Math.max(0, Math.min(4, param ?? 1)); continue }
    if (name === 'u') {
      const value = param ?? 0
      const code = value < 0 ? value + 65536 : value
      if (code > 0 && code <= 0xffff) {
        append(String.fromCharCode(code))
      } else if (code > 0xffff && code <= 0x10ffff) {
        append(String.fromCodePoint(code))
      } else if (code !== 0) {
        append('\ufffd')
      }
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
    if (name === 'plain') {
      const inheritedLink = state.link
      state = emptyStyle()
      if (inheritedLink) state.link = inheritedLink
      continue
    }
    if (name === 'pard') { continue }
    if (name === 'b') { state.weight = param !== 0 ? 700 : undefined; continue }
    if (name === 'i') { state.italic = param !== 0; continue }
    if (name === 'ul') { state.underline = param !== 0; continue }
    if (name === 'ulnone') { state.underline = false; continue }
    if (name === 'strike' || name === 'strikethrough') { state.strike = param !== 0; continue }
    // RTF \fsN is in half-points (N / 2 pt); convert pt -> CSS px at 96/72 = 4/3.
    if (name === 'fs') { if (param && param > 0) state.fontSize = (param / 2) * (4 / 3); continue }
    if (name === 'cf') {
      const index = param ?? 0
      if (index >= 0 && index < colors.length) state.color = colors[index] || undefined
      else if (index === 0) state.color = undefined
      continue
    }
    // Unknown control word: ignore it (and an optional delimiter was consumed by the regex).
  }
  // Strip NUL bytes and replace unpaired UTF-16 surrogates with U+FFFD while
  // keeping valid high+low surrogate pairs (e.g. RTF emoji `\u-10179?\u-8704?`).
  const nonNul = pieces.filter(piece => piece.text !== '\u0000')
  const sanitizedPieces: { text: string; style: StyleState }[] = []
  for (let index = 0; index < nonNul.length; index++) {
    const piece = nonNul[index]
    const code = piece.text.charCodeAt(0)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = nonNul[index + 1]
      const nextCode = next ? next.text.charCodeAt(0) : -1
      if (next && nextCode >= 0xdc00 && nextCode <= 0xdfff) {
        sanitizedPieces.push(piece, next)
        index += 1
      } else {
        sanitizedPieces.push({ text: '\ufffd', style: piece.style })
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      sanitizedPieces.push({ text: '\ufffd', style: piece.style })
    } else {
      sanitizedPieces.push(piece)
    }
  }
  while (sanitizedPieces.length && sanitizedPieces[sanitizedPieces.length - 1].text === '\n') {
    sanitizedPieces.pop()
  }
  text = sanitizedPieces.map(piece => piece.text).join('')
  if (!text.length) return null
  return buildParsed(text, sanitizedPieces)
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

export function richTextRunPatch(run: RichTextRun, managed = true): Partial<Omit<TextRun, 'start' | 'end'>> {
  const patch: Partial<Omit<TextRun, 'start' | 'end'>> = {}
  if (run.weight !== undefined) patch.weight = run.weight
  if (run.italic !== undefined) patch.italic = run.italic
  if (run.underline !== undefined) patch.underline = run.underline
  if (run.strikethrough !== undefined) patch.strikethrough = run.strikethrough
  if (run.color !== undefined) patch.color = managed ? run.color : downgradeColorForDocument(run.color, false)
  if (run.fontSize !== undefined) patch.fontSize = run.fontSize
  if (run.link !== undefined) patch.link = run.link
  return patch
}

export function richTextColorManagement(parsed: ParsedRichText): ColorSettings | undefined {
  if (!parsed.runs.some(run => run.color && !validColor(run.color, false))) return undefined
  return { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
}
