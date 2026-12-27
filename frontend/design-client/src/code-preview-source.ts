/**
 * Pure-local interactive code preview source model.
 *
 * This module owns bounded HTML/CSS source editing for the sandboxed "Point
 * and edit" code preview. It never fetches network resources, never evaluates
 * source scripts, and never mutates a DesignDocument. Preview documents are
 * assembled with a closed CSP that admits only the generated inspector bridge
 * by SHA-256 hash plus inline stylesheet rules and embedded raster images.
 */
import { referenceHash } from './automation/context'
import { parseCssColorEntry } from './color-field'
import { resourceLimits } from './resource-budget'
import { escapeHtml } from './shared/format-helpers'

export const CODE_PREVIEW_LIMITS = Object.freeze({
  maxHtmlChars: 2 * 1024 * 1024,
  maxCssChars: 2 * 1024 * 1024,
  maxTextChars: resourceLimits().maxWebIrTextChars,
  maxSelectedText: 20_000,
  maxNodes: resourceLimits().maxWebIrNodes,
  maxDepth: 64,
  maxComponents: 64,
  maxPromptChars: 500,
  maxStyleValueChars: 200,
})

export type CodePreviewAsset = { readonly path: string; readonly dataUrl?: string; readonly emitted?: boolean }
export type CodePreviewSource = {
  readonly html: string
  readonly css: string
  readonly assets?: readonly CodePreviewAsset[]
}

export type PreviewStyleProperty =
  | 'font-size'
  | 'font-family'
  | 'font-weight'
  | 'line-height'
  | 'letter-spacing'
  | 'color'
  | 'background-color'
  | 'text-align'
  | 'padding'
  | 'padding-top'
  | 'padding-right'
  | 'padding-bottom'
  | 'padding-left'
  | 'margin'
  | 'margin-top'
  | 'margin-right'
  | 'margin-bottom'
  | 'margin-left'
  | 'gap'
  | 'row-gap'
  | 'column-gap'
  | 'border-radius'
  | 'border-color'
  | 'border-width'
  | 'border-style'
  | 'opacity'
  | 'box-shadow'
  | 'display'
  | 'flex-direction'
  | 'align-items'
  | 'justify-content'
  | 'flex-wrap'
  | 'width'
  | 'height'

export const PREVIEW_STYLE_PROPERTIES: readonly PreviewStyleProperty[] = Object.freeze([
  'font-size',
  'font-family',
  'font-weight',
  'line-height',
  'letter-spacing',
  'color',
  'background-color',
  'text-align',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'gap',
  'row-gap',
  'column-gap',
  'border-radius',
  'border-color',
  'border-width',
  'border-style',
  'opacity',
  'box-shadow',
  'display',
  'flex-direction',
  'align-items',
  'justify-content',
  'flex-wrap',
  'width',
  'height',
])

export type PreviewElementTarget = {
  readonly nodeId?: string
  readonly elementId?: string
  readonly path?: readonly number[]
}

export type PreviewElementStyle = Readonly<Record<string, string>>

export type PreviewElementSelection = {
  readonly tag: string
  readonly nodeId: string
  readonly elementId: string
  readonly path: readonly number[]
  readonly name: string
  readonly component: string
  readonly layout: string
  readonly text: string
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly style: PreviewElementStyle
}

export type PreviewSnapshotStyle = Readonly<Record<string, string>>

export type PreviewSnapshotVectorPath = {
  readonly d: string
  readonly fill?: string
  readonly fillRule?: string
  readonly stroke?: string
  readonly strokeWidth?: string
}

export type PreviewSnapshotNode = {
  readonly tag: string
  readonly id?: string
  readonly nodeId?: string
  readonly name?: string
  readonly component?: string
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly style: PreviewSnapshotStyle
  readonly ownText?: string
  readonly image?: string
  readonly paths?: readonly PreviewSnapshotVectorPath[]
  readonly children: readonly PreviewSnapshotNode[]
}

export type PreviewLayerSnapshot = {
  readonly width: number
  readonly height: number
  readonly background?: string
  readonly root: PreviewSnapshotNode
  readonly truncated?: boolean
}

export class CodePreviewError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'CodePreviewError'
    this.code = code
  }
}

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])

export type HtmlAttr = {
  readonly name: string
  readonly value: string
  readonly start: number
  readonly end: number
}

export type HtmlElement = {
  readonly tag: string
  readonly start: number
  readonly startTagEnd: number
  readonly contentStart: number
  contentEnd: number
  end: number
  readonly selfClosing: boolean
  readonly attrs: readonly HtmlAttr[]
  readonly children: HtmlElement[]
  parent: HtmlElement | null
  path: number[]
}

export type ParsedHtml = {
  readonly source: string
  readonly roots: HtmlElement[]
  readonly all: HtmlElement[]
  readonly body: HtmlElement | null
}

function decodeNumericEntity(raw: string, hex: boolean): string {
  const code = Number.parseInt(raw, hex ? 16 : 10)
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '\uFFFD'
  try {
    return String.fromCodePoint(code)
  } catch {
    return '\uFFFD'
  }
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]+);?|#([0-9]+);?|(quot|apos|lt|gt|amp|colon|tab|newline);)/gi,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) return decodeNumericEntity(hex, true)
      if (dec !== undefined) return decodeNumericEntity(dec, false)
      switch (named?.toLowerCase()) {
        case 'quot': return '"'
        case 'apos': return "'"
        case 'lt': return '<'
        case 'gt': return '>'
        case 'amp': return '&'
        case 'colon': return ':'
        case 'tab': return '\t'
        case 'newline': return '\n'
        default: return match
      }
    },
  )
}

function decodeCssEscapes(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => decodeNumericEntity(hex, true))
    .replace(/\\([^\n\r\f0-9a-f])/gi, '$1')
}

function hasUnsafeUrlScheme(raw: string): boolean {
  const decoded = decodeEntities(raw)
  const compact = decoded.replace(/[\u0000-\u0020\u007f]+/g, '')
  return /(?:javascript|vbscript):/i.test(compact) || /data:text\/html/i.test(compact)
}

function encodeAttr(text: string): string {
  return escapeHtml(text)
}

function parseStartTag(
  source: string,
  start: number,
  tag: string,
  tagNameEnd: number,
): { attrs: HtmlAttr[]; end: number; selfClosing: boolean } {
  const attrs: HtmlAttr[] = []
  let at = tagNameEnd
  let selfClosing = false
  const length = source.length
  while (at < length) {
    while (at < length && /\s/.test(source[at])) at += 1
    if (at >= length) break
    const char = source[at]
    if (char === '>') {
      at += 1
      break
    }
    if (char === '/' && source[at + 1] === '>') {
      selfClosing = true
      at += 2
      break
    }
    if (char === '/') {
      at += 1
      continue
    }
    const nameStart = at
    while (at < length && !/[\s=/>]/.test(source[at])) at += 1
    if (at === nameStart) {
      at += 1
      continue
    }
    const name = source.slice(nameStart, at).toLowerCase()
    let value = ''
    const attrStart = nameStart
    while (at < length && /\s/.test(source[at])) at += 1
    if (source[at] === '=') {
      at += 1
      while (at < length && /\s/.test(source[at])) at += 1
      const quote = source[at]
      if (quote === '"' || quote === "'") {
        at += 1
        const valueStart = at
        while (at < length && source[at] !== quote) at += 1
        value = decodeEntities(source.slice(valueStart, at))
        if (source[at] === quote) at += 1
      } else {
        const valueStart = at
        while (at < length && !/[\s>]/.test(source[at])) at += 1
        value = decodeEntities(source.slice(valueStart, at))
      }
    }
    attrs.push({ name, value, start: attrStart, end: at })
  }
  return { attrs, end: Math.min(at, length), selfClosing }
}

/** Bounded tolerant HTML element scanner used only for source editing and the
 * deterministic source snapshot fallback. It keeps original byte offsets so
 * edits touch the selected element and nothing else. */
export function parseHtmlElements(source: string): ParsedHtml {
  if (source.length > CODE_PREVIEW_LIMITS.maxHtmlChars) {
    throw new CodePreviewError('source_too_large', 'Preview source exceeds the local size limit')
  }
  const roots: HtmlElement[] = []
  const all: HtmlElement[] = []
  const stack: HtmlElement[] = []
  let at = 0
  const length = source.length
  while (at < length) {
    const lt = source.indexOf('<', at)
    if (lt < 0) break
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4)
      at = end < 0 ? length : end + 3
      continue
    }
    if (source[lt + 1] === '!' || source[lt + 1] === '?') {
      const end = source.indexOf('>', lt + 2)
      at = end < 0 ? length : end + 1
      continue
    }
    if (source[lt + 1] === '/') {
      const match = /^<\/([a-zA-Z][\w:-]*)/.exec(source.slice(lt, lt + 80))
      if (!match) {
        at = lt + 1
        continue
      }
      const name = match[1].toLowerCase()
      const end = source.indexOf('>', lt + match[0].length)
      const tagEnd = end < 0 ? length : end + 1
      let index = stack.length - 1
      while (index >= 0 && stack[index].tag !== name) index -= 1
      if (index >= 0) {
        for (let i = stack.length - 1; i > index; i -= 1) {
          const node = stack[i]
          node.contentEnd = lt
          node.end = lt
        }
        const node = stack[index]
        node.contentEnd = lt
        node.end = tagEnd
        stack.splice(index, stack.length - index)
      }
      at = tagEnd
      continue
    }
    const match = /^<([a-zA-Z][\w:-]*)/.exec(source.slice(lt, lt + 80))
    if (!match) {
      at = lt + 1
      continue
    }
    const tag = match[1].toLowerCase()
    const parsed = parseStartTag(source, lt, tag, lt + match[0].length)
    const element: HtmlElement = {
      tag,
      start: lt,
      startTagEnd: parsed.end,
      contentStart: parsed.end,
      contentEnd: parsed.end,
      end: parsed.end,
      selfClosing: parsed.selfClosing || VOID_TAGS.has(tag),
      attrs: parsed.attrs,
      children: [],
      parent: stack.length ? stack[stack.length - 1] : null,
      path: [],
    }
    if (element.parent) element.parent.children.push(element)
    else roots.push(element)
    all.push(element)
    at = parsed.end
    if (element.selfClosing) {
      element.contentEnd = element.end
      continue
    }
    if (RAW_TEXT_TAGS.has(tag)) {
      const close = source.toLowerCase().indexOf(`</${tag}`, at)
      const contentEnd = close < 0 ? length : close
      element.contentEnd = contentEnd
      const closeEnd = close < 0 ? length : source.indexOf('>', close)
      element.end = closeEnd < 0 ? length : closeEnd + 1
      at = element.end
      continue
    }
    stack.push(element)
  }
  for (const node of stack) {
    node.contentEnd = node.end = length
  }
  const body = all.find((node) => node.tag === 'body') ?? null
  if (body) {
    const assign = (children: readonly HtmlElement[], prefix: number[]) => {
      for (let index = 0; index < children.length; index += 1) {
        const child = children[index]
        child.path = [...prefix, index]
        assign(child.children, child.path)
      }
    }
    assign(body.children, [])
  } else {
    const assign = (children: readonly HtmlElement[], prefix: number[]) => {
      for (let index = 0; index < children.length; index += 1) {
        const child = children[index]
        child.path = [...prefix, index]
        assign(child.children, child.path)
      }
    }
    assign(roots, [])
  }
  return { source, roots, all, body }
}

export function htmlAttr(element: HtmlElement, name: string): string | undefined {
  const lower = name.toLowerCase()
  return element.attrs.find((attr) => attr.name === lower)?.value
}

function pathEqual(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function findPreviewElement(parsed: ParsedHtml, target: PreviewElementTarget): HtmlElement | undefined {
  if (target.nodeId) {
    const byNode = parsed.all.find((element) => htmlAttr(element, 'data-node-id') === target.nodeId)
    if (byNode) return byNode
  }
  if (target.elementId) {
    const byId = parsed.all.find((element) => htmlAttr(element, 'id') === target.elementId)
    if (byId) return byId
  }
  if (target.path?.length) {
    const start = parsed.body ? parsed.body.children : parsed.roots
    let current: HtmlElement | undefined
    let list: readonly HtmlElement[] = start
    for (const index of target.path) {
      current = list[index]
      if (!current) return undefined
      list = current.children
    }
    return current
  }
  if (target.path?.length === 0 && parsed.body) return parsed.body
  if (target.path && target.path.length === 0) return parsed.roots[0]
  return undefined
}

function hasBalancedCssDelimiters(value: string): boolean {
  let quote = ''
  let depth = 0
  for (let index = 0; index < value.length; index += 1) {
    const ch = value[index]
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return quote === '' && depth === 0
}

function validateCssValue(property: PreviewStyleProperty, raw: string): string {
  const value = raw.trim()
  if (!value || value.length > CODE_PREVIEW_LIMITS.maxStyleValueChars) {
    throw new CodePreviewError('invalid_style_value', `Invalid ${property} value`)
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new CodePreviewError('invalid_style_value', `Invalid ${property} value`)
  }
  if (/(?:url\s*\(|expression\s*\(|javascript:|@import|\/\*|\*\/|<\/|<!--|-->|[;{}<>\\!])/i.test(value) || !hasBalancedCssDelimiters(value)) {
    throw new CodePreviewError('invalid_style_value', `Unsafe ${property} value`)
  }
  if (property === 'display' && !['block', 'inline-block', 'inline', 'flex', 'inline-flex', 'grid', 'none'].includes(value)) {
    throw new CodePreviewError('invalid_style_value', 'Unsupported display value')
  }
  if (property === 'flex-direction' && !['row', 'row-reverse', 'column', 'column-reverse'].includes(value)) {
    throw new CodePreviewError('invalid_style_value', 'Unsupported flex-direction value')
  }
  if (property === 'text-align' && !['left', 'right', 'center', 'justify', 'start', 'end'].includes(value)) {
    throw new CodePreviewError('invalid_style_value', 'Unsupported text-align value')
  }
  if (property === 'border-style' && !['none', 'solid', 'dashed', 'dotted', 'double'].includes(value)) {
    throw new CodePreviewError('invalid_style_value', 'Unsupported border-style value')
  }
  return value
}

function splitCssDeclarations(style: string): [string, string][] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let quote = ''
  for (let index = 0; index < style.length; index += 1) {
    const char = style[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (quote) {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === ';' && depth === 0) {
      parts.push(style.slice(start, index))
      start = index + 1
    }
  }
  parts.push(style.slice(start))
  const declarations: [string, string][] = []
  for (const part of parts) {
    const colon = part.indexOf(':')
    if (colon <= 0) continue
    const name = part.slice(0, colon).trim().toLowerCase()
    const value = part.slice(colon + 1).trim()
    if (!name || !value) continue
    declarations.push([name, value])
  }
  return declarations
}

function styleAttrValue(declarations: readonly (readonly [string, string])[]): string {
  return declarations.map(([name, value]) => `${name}:${value}`).join(';')
}

function replaceRange(source: string, start: number, end: number, replacement: string): string {
  return source.slice(0, start) + replacement + source.slice(end)
}

function setElementAttrs(
  source: string,
  element: HtmlElement,
  updates: readonly (readonly [string, string | null])[],
): string {
  const normalized = new Map<string, string | null>()
  for (const [name, value] of updates) normalized.set(name.toLowerCase(), value)
  if (!normalized.size) return source

  const edits: { start: number; end: number; text: string }[] = []
  const insertions: string[] = []

  for (const [lower, value] of normalized) {
    const existing = element.attrs.filter((item) => item.name === lower)
    if (existing.length) {
      existing.forEach((attr, index) => {
        if (value === null || index > 0) {
          let start = attr.start
          while (start > element.start && /\s/.test(source[start - 1])) start -= 1
          edits.push({ start, end: attr.end, text: '' })
        } else {
          edits.push({ start: attr.start, end: attr.end, text: `${lower}="${encodeAttr(value)}"` })
        }
      })
    } else if (value !== null) {
      insertions.push(` ${lower}="${encodeAttr(value)}"`)
    }
  }

  if (insertions.length) {
    let insertAt = source[element.startTagEnd - 1] === '>' ? element.startTagEnd - 1 : element.startTagEnd
    if (insertAt > element.start && source[insertAt - 1] === '/') insertAt -= 1
    edits.push({ start: insertAt, end: insertAt, text: insertions.join('') })
  }

  edits.sort((a, b) => b.start - a.start || b.end - a.end)
  let next = source
  for (const edit of edits) next = replaceRange(next, edit.start, edit.end, edit.text)
  return next
}

function setElementAttr(source: string, element: HtmlElement, name: string, value: string | null): string {
  return setElementAttrs(source, element, [[name, value]])
}

function updateStyleOnElement(
  source: string,
  element: HtmlElement,
  updates: readonly (readonly [PreviewStyleProperty, string | null])[],
): string {
  const existing = htmlAttr(element, 'style') ?? ''
  const declarations = splitCssDeclarations(existing)
  const pending = new Map<string, string | null>()
  for (const [property, raw] of updates) pending.set(property, raw === null ? null : validateCssValue(property, raw))
  const next: [string, string][] = []
  for (const [name, value] of declarations) {
    if (pending.has(name)) continue
    next.push([name, value])
  }
  for (const [property, value] of pending) {
    if (value !== null) next.push([property, value])
  }
  return setElementAttr(source, element, 'style', next.length ? styleAttrValue(next) : null)
}

function directText(content: string): string {
  return decodeEntities(content.replace(/<[^>]*>/g, ''))
}

function replaceElementText(source: string, element: HtmlElement, text: string): string {
  if (VOID_TAGS.has(element.tag) || element.selfClosing) {
    throw new CodePreviewError('non_text_element', `Cannot edit text content of void or self-closing <${element.tag}> element`)
  }
  if (text.length > CODE_PREVIEW_LIMITS.maxTextChars) {
    throw new CodePreviewError('text_too_large', 'Preview text exceeds the local size limit')
  }
  if (/[\u0000]/.test(text)) throw new CodePreviewError('invalid_text', 'Preview text contains a null character')
  if (!element.children.length) {
    return source.slice(0, element.contentStart) + escapeHtml(text) + source.slice(element.contentEnd)
  }
  // Preserve nested child elements and all inter-child / trailing text nodes
  // instead of silently discarding text after child elements.
  const firstChild = element.children[0]
  const lastChild = element.children[element.children.length - 1]
  const hasLeadingText = source.slice(element.contentStart, firstChild.start).trim().length > 0
  const hasTrailingText = source.slice(lastChild.end, element.contentEnd).trim().length > 0
  if (!hasLeadingText && hasTrailingText) {
    return source.slice(0, lastChild.end) + escapeHtml(text) + source.slice(element.contentEnd)
  }
  return source.slice(0, element.contentStart) + escapeHtml(text) + source.slice(firstChild.start)
}

function safeInlineAssetCss(source: CodePreviewSource): string {
  let css = source.css
  for (const asset of source.assets ?? []) {
    if (
      !asset.emitted ||
      !asset.dataUrl ||
      !/^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(asset.dataUrl) ||
      !/^assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpg|webp|gif|avif)$/.test(asset.path)
    ) continue
    css = css.split(asset.path).join(asset.dataUrl)
  }
  return css
}

function safeInlineAssetHtml(source: CodePreviewSource): string {
  let html = source.html
  for (const asset of source.assets ?? []) {
    if (
      !asset.emitted ||
      !asset.dataUrl ||
      !/^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(asset.dataUrl) ||
      !/^assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpg|webp|gif|avif)$/.test(asset.path)
    ) continue
    html = html.split(asset.path).join(asset.dataUrl)
  }
  return html
}

/** Validate source bounds and fail closed on executable markup. Scripts,
 * inline event handlers and javascript: URLs are rejected before the preview
 * iframe is constructed instead of being silently discarded. */
export function validateCodePreviewSource(source: CodePreviewSource): CodePreviewSource {
  if (typeof source.html !== 'string' || typeof source.css !== 'string') {
    throw new CodePreviewError('invalid_source', 'Preview source must provide HTML and CSS strings')
  }
  if (source.html.length > CODE_PREVIEW_LIMITS.maxHtmlChars || source.css.length > CODE_PREVIEW_LIMITS.maxCssChars) {
    throw new CodePreviewError('source_too_large', 'Preview source exceeds the local size limit')
  }
  if (/<\s*script\b/i.test(source.html) || /<\s*script\b/i.test(source.css)) {
    throw new CodePreviewError('unsafe_source', 'Scripts are not allowed in the sandboxed code preview source')
  }
  if (/<\s*(?:iframe|object|embed|applet)\b/i.test(source.html) || /<\s*(?:iframe|object|embed|applet)\b/i.test(source.css)) {
    throw new CodePreviewError('unsafe_source', 'Embedded documents are not allowed in the sandboxed code preview source')
  }
  const parsedHtml = parseHtmlElements(source.html)
  if (parsedHtml.all.some((element) => element.attrs.some((attr) => /^on[a-z]+$/i.test(attr.name)))) {
    throw new CodePreviewError('unsafe_source', 'Inline event handlers are not allowed in the sandboxed code preview source')
  }
  const decodedHtml = decodeEntities(source.html)
  if (
    /(?:javascript|vbscript)\s*:/i.test(decodedHtml) ||
    /data\s*:\s*text\/html/i.test(decodedHtml) ||
    parsedHtml.all.some((element) => element.attrs.some((attr) => hasUnsafeUrlScheme(attr.value)))
  ) {
    throw new CodePreviewError('unsafe_source', 'Unsafe URL schemes are not allowed in the sandboxed code preview source')
  }
  const styleBlocks = [
    source.css,
    ...parsedHtml.all
      .filter((element) => element.tag === 'style')
      .map((element) => source.html.slice(element.contentStart, element.contentEnd)),
  ]
  for (const cssText of styleBlocks) {
    const decodedCss = decodeCssEscapes(cssText)
    if (/@import\b/i.test(decodedCss)) {
      throw new CodePreviewError('unsafe_source', 'CSS @import rules are not allowed in the sandboxed code preview source')
    }
    if (/(?:javascript|vbscript)\s*:/i.test(decodedCss) || /data\s*:\s*text\/html/i.test(decodedCss)) {
      throw new CodePreviewError('unsafe_source', 'Unsafe URL schemes are not allowed in the sandboxed code preview source')
    }
  }
  return source
}

export function codePreviewSourceFromDesignCode(result: {
  html: string
  css: string
  assets?: readonly { path: string; dataUrl?: string; emitted?: boolean }[]
}): CodePreviewSource {
  return {
    html: result.html,
    css: result.css,
    assets: (result.assets ?? []).map((asset) => ({
      path: asset.path,
      ...(asset.dataUrl ? { dataUrl: asset.dataUrl } : {}),
      emitted: asset.emitted === true,
    })),
  }
}

export function applyPreviewTextEdit(source: CodePreviewSource, target: PreviewElementTarget, text: string): CodePreviewSource {
  validateCodePreviewSource(source)
  const parsed = parseHtmlElements(source.html)
  const element = findPreviewElement(parsed, target)
  if (!element) throw new CodePreviewError('element_missing', 'The selected preview element is no longer present')
  return { ...source, html: replaceElementText(source.html, element, text) }
}

export function applyPreviewStyleEdit(
  source: CodePreviewSource,
  target: PreviewElementTarget,
  property: PreviewStyleProperty,
  value: string | null,
): CodePreviewSource {
  validateCodePreviewSource(source)
  if (!PREVIEW_STYLE_PROPERTIES.includes(property)) {
    throw new CodePreviewError('invalid_style_property', `Unsupported style property: ${String(property)}`)
  }
  const parsed = parseHtmlElements(source.html)
  const element = findPreviewElement(parsed, target)
  if (!element) throw new CodePreviewError('element_missing', 'The selected preview element is no longer present')
  return { ...source, html: updateStyleOnElement(source.html, element, [[property, value]]) }
}

export function applyPreviewLayoutEdit(
  source: CodePreviewSource,
  target: PreviewElementTarget,
  layout: {
    display?: 'block' | 'flex' | 'grid' | 'inline-flex' | 'inline-block' | 'none'
    direction?: 'row' | 'column' | 'row-reverse' | 'column-reverse'
    gap?: string
    padding?: string
    justify?: 'start' | 'center' | 'end' | 'space-between' | 'space-around' | 'space-evenly'
    align?: 'start' | 'center' | 'end' | 'stretch' | 'baseline'
    wrap?: boolean
  },
): CodePreviewSource {
  validateCodePreviewSource(source)
  const parsed = parseHtmlElements(source.html)
  const element = findPreviewElement(parsed, target)
  if (!element) throw new CodePreviewError('element_missing', 'The selected preview element is no longer present')
  const updates: (readonly [PreviewStyleProperty, string | null])[] = []
  if (layout.display !== undefined) updates.push(['display', layout.display])
  if (layout.direction !== undefined) updates.push(['flex-direction', layout.direction])
  if (layout.gap !== undefined) updates.push(['gap', layout.gap])
  if (layout.padding !== undefined) updates.push(['padding', layout.padding])
  if (layout.justify !== undefined) {
    updates.push(['justify-content', layout.justify === 'start' ? 'flex-start' : layout.justify === 'end' ? 'flex-end' : layout.justify])
  }
  if (layout.align !== undefined) {
    updates.push(['align-items', layout.align === 'start' ? 'flex-start' : layout.align === 'end' ? 'flex-end' : layout.align])
  }
  if (layout.wrap !== undefined) updates.push(['flex-wrap', layout.wrap ? 'wrap' : 'nowrap'])
  if (!updates.length) return source
  return { ...source, html: updateStyleOnElement(source.html, element, updates) }
}

export function collectPreviewComponentNames(source: CodePreviewSource): string[] {
  const parsed = parseHtmlElements(source.html)
  const names: string[] = []
  const seen = new Set<string>()
  for (const element of parsed.all) {
    const name = htmlAttr(element, 'data-component') ?? htmlAttr(element, 'data-fx-component')
    if (!name || seen.has(name) || names.length >= CODE_PREVIEW_LIMITS.maxComponents) continue
    seen.add(name)
    names.push(name)
  }
  return names
}

export function swapPreviewElementComponent(
  source: CodePreviewSource,
  target: PreviewElementTarget,
  componentName: string,
): CodePreviewSource {
  validateCodePreviewSource(source)
  const name = componentName.trim()
  if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new CodePreviewError('invalid_component', 'Component name is invalid')
  }
  const parsed = parseHtmlElements(source.html)
  const element = findPreviewElement(parsed, target)
  if (!element) throw new CodePreviewError('element_missing', 'The selected preview element is no longer present')
  const template = parsed.all.find((candidate) => {
    if (candidate === element) return false
    const value = htmlAttr(candidate, 'data-component') ?? htmlAttr(candidate, 'data-fx-component')
    return value === name
  })
  if (!template) {
    throw new CodePreviewError('unknown_component', `No component named ${name} was found in the preview source`)
  }
  const templateOuter = source.html.slice(template.start, template.end)
  const templateParsed = parseHtmlElements(templateOuter)
  const templateRoot = templateParsed.roots[0]
  if (!templateRoot) throw new CodePreviewError('unknown_component', 'The target component could not be read')
  // Keep the selected element's placement and identity so swapping does not
  // move the preview element; the template supplies component structure and
  // visual classes. Original template IDs inside nested children stay intact
  // so generated selectors continue to match the preview copy.
  const originalId = htmlAttr(element, 'id')
  const originalNodeId = htmlAttr(element, 'data-node-id')
  const originalStyle = htmlAttr(element, 'style')
  const originalLabel = htmlAttr(element, 'aria-label')
  const next = setElementAttrs(templateOuter, templateRoot, [
    ['id', originalId ?? null],
    ['data-node-id', originalNodeId ?? null],
    ['style', originalStyle ?? null],
    ['aria-label', originalLabel ?? name],
    ['data-component', name],
  ])
  return { ...source, html: replaceRange(source.html, element.start, element.end, next) }
}

export type PreviewPromptEditResult =
  | { readonly ok: true; readonly source: CodePreviewSource; readonly applied: readonly string[] }
  | { readonly ok: false; readonly code: string; readonly message: string }

function parseLengthList(raw: string): string[] | null {
  const tokens = raw.trim().split(/\s+/)
  if (!tokens.length || tokens.length > 4) return null
  const normalized: string[] = []
  for (const token of tokens) {
    const match = /^(-?(?:\d+|\d*\.\d+))(px)?$/i.exec(token)
    if (!match) return null
    normalized.push(`${match[1]}px`)
  }
  return normalized
}

function normalizePreviewColor(raw: string): string | null {
  const entry = parseCssColorEntry(raw.trim(), '', 8)
  if (!entry) return null
  if (/^#[0-9a-f]{6}$/i.test(entry.color)) {
    if (entry.opacity === undefined) return entry.color
    const alpha = Number(entry.opacity) / 100
    if (!Number.isFinite(alpha) || alpha >= 1) return entry.color
    const channels = entry.color.slice(1).match(/../g)
    if (!channels) return entry.color
    const [r, g, b] = channels.map((part) => Number.parseInt(part, 16))
    return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`
  }
  return entry.color
}

function findColorAfter(prompt: string, index: number): string | null {
  const rest = prompt.slice(index)
  const match = /^\s*(?:(?:颜色|改为|换成|设为|设置|变为|改|换|设|为|成|to|:|=)\s*)*\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-zA-Z]+)/i.exec(rest)
  if (!match) return null
  return normalizePreviewColor(match[1])
}

type PromptPart = { property: PreviewStyleProperty; value: string } | { text: string } | { component: string }

function parsePromptParts(prompt: string, componentNames: readonly string[]): PromptPart[] | null {
  const parts: PromptPart[] = []
  const lowered = prompt.toLowerCase()
  const has = (pattern: RegExp) => pattern.test(prompt) || pattern.test(lowered)

  const textPatterns: RegExp[] = [
    /^(?:把|将)?(?:文字|文案|文本|内容)(?:改|换|设置?|修改)?(?:为|成|改成|换成|改为)\s*[:：]?\s*(.+)$/,
    /^(?:修改|更改|更新|替换)(?:文字|文案|文本|内容)(?:为|成|到)\s*[:：]?\s*(.+)$/,
    /^(?:change|set|edit|update)\s+(?:the\s+)?(?:text|copy|label|content)\s+(?:to\s+|:)?\s*(.+)$/i,
    /^(?:text|copy|label|content)\s*(?:to|:|=)\s*(.+)$/i,
  ]
  for (const pattern of textPatterns) {
    const match = pattern.exec(prompt.trim())
    if (!match) continue
    let value = match[1].trim()
    const quoted = /^(["“'‘])([\s\S]*)(["”'’])$/.exec(value)
    if (quoted) value = quoted[2]
    if (!value) return null
    parts.push({ text: value })
    return parts
  }

  // Component swap: only accept names present in the preview source or an
  // explicit component keyword, so ordinary styling prompts never match.
  const componentPatterns: RegExp[] = [
    /^(?:替换|换|切换|更换|改成|换成)(?:组件)?\s*(?:为|成)?\s*([^\s,，。]+)\s*(?:组件)?$/,
    /^(?:swap|replace|switch)(?:\s+(?:component|with|to))*\s+([^\s,，。]+)(?:\s+component)?$/i,
  ]
  for (const pattern of componentPatterns) {
    const match = pattern.exec(prompt.trim())
    if (!match) continue
    const candidate = match[1]
    if (componentNames.includes(candidate)) {
      parts.push({ component: candidate })
      return parts
    }
    if (/组件|component/i.test(prompt)) {
      return null
    }
  }

  const styleEdits: PromptStyleEdit[] = []
  const pushStyle = (property: PreviewStyleProperty, value: string | null) => {
    if (value !== null) styleEdits.push({ property, value })
  }

  const background = /(?:背景|背景色|填充|background)(?:颜色)?/i.exec(prompt)
  if (background) pushStyle('background-color', findColorAfter(prompt, background.index + background[0].length))
  const foreground = /(?:文字颜色|字体颜色|文字色|文本颜色|前景色|text\s*color)/i.exec(prompt)
  if (foreground) pushStyle('color', findColorAfter(prompt, foreground.index + foreground[0].length))
  if (!foreground && /颜色|color/i.test(prompt) && !background) {
    const at = prompt.search(/颜色|color/i)
    const color = findColorAfter(prompt, at)
    if (color) pushStyle('color', color)
  }

  if (!foreground) {
    const colorOnly = /^(?:把|将)?(?:颜色|文字|文本)?(?:改|换|设置?|修改)?(?:为|成|to)?\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-zA-Z]+)\s*$/i.exec(prompt.trim())
    if (colorOnly) {
      const color = normalizePreviewColor(colorOnly[1])
      if (color) pushStyle('color', color)
    }
  }

  const fontSize = /(?:字体大小|字号|font[- ]?size)\s*(?:改|设为|为|到|设置|to|:)*\s*(\d+(?:\.\d+)?)\s*(px)?/i.exec(prompt)
  if (fontSize) pushStyle('font-size', `${fontSize[1]}px`)

  const fontWeight = /(?:字体粗细|字重|font[- ]?weight)\s*(?:改|设为|为|到|设置|to|:)*\s*(\d{2,3})/i.exec(prompt)
  if (fontWeight) pushStyle('font-weight', fontWeight[1])
  else if (/(?:加粗|粗体|\bbold\b)/i.test(prompt) && !/(?:取消加粗|不加粗|unbold)/i.test(prompt)) pushStyle('font-weight', '700')
  else if (/(?:变细|细体|\bnormal weight\b)/i.test(prompt)) pushStyle('font-weight', '400')

  if (!/(?:字体大小|字号|font[- ]?size)/i.test(prompt)) {
    const fontFamily = /(?:字体(?:改为|换成|设为|设置为|为)?|font[- ]?family(?:\s+to)?)\s*[:：]?\s*(["“'‘]?)([A-Za-z][A-Za-z0-9 _,"'\-]*?)\1(?:\s|$|[,，;；])/i.exec(prompt)
    if (fontFamily) {
      const family = fontFamily[2].trim().replace(/^["']|["']$/g, '')
      if (family) pushStyle('font-family', /[",]/.test(family) ? family : `"${family}"`)
    }
  }

  const lineHeight = /(?:行高|line[- ]?height)\s*(?:改|设为|为|到|设置|to|:)*\s*(\d+(?:\.\d+)?)\s*(px)?/i.exec(prompt)
  if (lineHeight) {
    const numeric = Number(lineHeight[1])
    const unit = lineHeight[2] ?? (numeric <= 10 ? '' : 'px')
    pushStyle('line-height', `${lineHeight[1]}${unit}`)
  }

  const letterSpacing = /(?:字间距|字距|letter[- ]?spacing)\s*(?:改|设为|为|到|设置|to|:)*\s*(-?\d+(?:\.\d+)?)\s*(px)?/i.exec(prompt)
  if (letterSpacing) pushStyle('letter-spacing', `${letterSpacing[1]}px`)

  const padding = /(?:内边距|padding)\s*(?:改|设为|为|到|设置|to|:)*\s*([0-9px.\s]+)/i.exec(prompt)
  if (padding) {
    const values = parseLengthList(padding[1].trim())
    if (values) pushStyle('padding', values.join(' '))
  }
  const margin = /(?:外边距|margin)\s*(?:改|设为|为|到|设置|to|:)*\s*([0-9px.\s]+)/i.exec(prompt)
  if (margin) {
    const values = parseLengthList(margin[1].trim())
    if (values) pushStyle('margin', values.join(' '))
  }
  const gap = /(?:间距|间隔|gap)\s*(?:改|设为|为|到|设置|to|:)*\s*(-?\d+(?:\.\d+)?)\s*(px)?/i.exec(prompt)
  if (gap) pushStyle('gap', `${gap[1]}px`)

  const radius = /(?:圆角|border[- ]?radius|radius)\s*(?:改|设为|为|到|设置|to|:)*\s*(\d+(?:\.\d+)?)\s*(px)?/i.exec(prompt)
  if (radius) pushStyle('border-radius', `${radius[1]}px`)

  if (has(/(?:改为|换为|设为)?\s*(?:横向|横向排列|水平排列|一排)|flex[- ]?direction\s*[:=]?\s*row|row layout|horizontal layout|\bhorizontal\b/i)) {
    pushStyle('display', 'flex')
    pushStyle('flex-direction', 'row')
  } else if (has(/(?:改为|换为|设为)?\s*(?:纵向|纵向排列|垂直排列|竖直排列|竖排)|flex[- ]?direction\s*[:=]?\s*column|column layout|vertical layout|\bvertical\b/i)) {
    pushStyle('display', 'flex')
    pushStyle('flex-direction', 'column')
  } else if (has(/\bgrid\b|网格布局/i)) {
    pushStyle('display', 'grid')
  }

  if (has(/(?:居中|center)/i) && !parts.length) {
    pushStyle('justify-content', 'center')
    pushStyle('align-items', 'center')
  } else if (has(/(?:两端对齐|space-between)/i)) {
    pushStyle('justify-content', 'space-between')
  }

  if (!styleEdits.length) return null
  for (const edit of styleEdits) {
    if (!parts.some((part) => 'property' in part && part.property === edit.property)) parts.push(edit)
  }
  return parts
}

type PromptStyleEdit = { property: PreviewStyleProperty; value: string }

export function applyPreviewPromptEdit(
  source: CodePreviewSource,
  target: PreviewElementTarget,
  prompt: string,
): PreviewPromptEditResult {
  const trimmed = typeof prompt === 'string' ? prompt.trim() : ''
  if (!trimmed || trimmed.length > CODE_PREVIEW_LIMITS.maxPromptChars || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, code: 'invalid_prompt', message: 'Prompt is empty or invalid' }
  }
  try {
    validateCodePreviewSource(source)
    const componentNames = collectPreviewComponentNames(source)
    const parts = parsePromptParts(trimmed, componentNames)
    if (!parts?.length) {
      return { ok: false, code: 'unsupported_prompt', message: 'The local prompt editor could not interpret this instruction' }
    }
    let next = source
    const applied: string[] = []
    const parsed = parseHtmlElements(next.html)
    const element = findPreviewElement(parsed, target)
    if (!element) return { ok: false, code: 'element_missing', message: 'The selected preview element is no longer present' }
    for (const part of parts) {
      if ('text' in part) {
        next = applyPreviewTextEdit(next, target, part.text)
        applied.push('text')
      } else if ('component' in part) {
        next = swapPreviewElementComponent(next, target, part.component)
        applied.push('component')
      } else {
        next = applyPreviewStyleEdit(next, target, part.property, part.value)
        applied.push(part.property)
      }
    }
    return { ok: true, source: next, applied }
  } catch (error) {
    if (error instanceof CodePreviewError) return { ok: false, code: error.code, message: error.message }
    return { ok: false, code: 'preview_edit_failed', message: error instanceof Error ? error.message : String(error) }
  }
}

export const CODE_PREVIEW_CHANNEL = 'futureox-code-preview'
export const CODE_PREVIEW_PROTOCOL_VERSION = 1
export const INTERACTIVE_PREVIEW_SANDBOX = 'allow-scripts'

const PREVIEW_BRIDGE_SCRIPT = [
  '(function(){',
  'var CHANNEL="futureox-code-preview",VERSION=1,LIMIT=2000,TEXT_LIMIT=20000;',
  'var count=0,overlay=null,selected=null;',
  'function pathOf(el){var path=[],cur=el;while(cur&&cur!==document.body){var parent=cur.parentElement;if(!parent)break;path.unshift(Array.prototype.indexOf.call(parent.children,cur));cur=parent}return path}',
  'function styleOf(el){var cs=getComputedStyle(el);var props=["display","position","flex-direction","flex-wrap","align-items","justify-content","gap","row-gap","column-gap","padding-top","padding-right","padding-bottom","padding-left","margin-top","margin-right","margin-bottom","margin-left","background-color","background-image","color","font-family","font-size","font-weight","line-height","letter-spacing","text-align","border-radius","border-top-width","border-right-width","border-bottom-width","border-left-width","border-color","box-shadow","opacity","overflow","width","height","grid-template-columns"];var out={};for(var i=0;i<props.length;i++){out[props[i]]=String(cs.getPropertyValue(props[i])||"")}return out}',
  'function rectOf(el){var r=el.getBoundingClientRect();return{x:r.left+(window.scrollX||0),y:r.top+(window.scrollY||0),width:r.width,height:r.height}}',
  'function info(el){return{tag:el.tagName.toLowerCase(),nodeId:el.getAttribute("data-node-id")||"",elementId:el.id||"",path:pathOf(el),name:el.getAttribute("aria-label")||"",component:el.getAttribute("data-component")||el.getAttribute("data-fx-component")||"",layout:el.getAttribute("data-layout")||"",text:(el.textContent||"").slice(0,TEXT_LIMIT),rect:rectOf(el),style:styleOf(el)}}',
  'function send(message){try{window.parent.postMessage(message,"*")}catch(error){}}',
  'function ensureOverlay(){if(overlay)return overlay;overlay=document.createElement("div");overlay.setAttribute("data-fx-preview-overlay","");overlay.style.position="fixed";overlay.style.pointerEvents="none";overlay.style.zIndex="2147483647";overlay.style.border="2px solid #2563eb";overlay.style.background="rgba(37,99,235,0.12)";overlay.style.boxSizing="border-box";overlay.style.display="none";document.documentElement.appendChild(overlay);return overlay}',
  'function showOverlay(el){var box=ensureOverlay();if(!el){box.style.display="none";return}var r=el.getBoundingClientRect();box.style.display="block";box.style.left=r.left+"px";box.style.top=r.top+"px";box.style.width=Math.max(1,r.width)+"px";box.style.height=Math.max(1,r.height)+"px"}',
  'function targetOf(node){if(!node)return null;var el=node.nodeType===3?node.parentElement:node;if(!(el instanceof Element))return null;if(el.closest("[data-fx-preview-overlay]"))return null;var marked=el.closest("[data-node-id],[data-component],[data-fx-component]");if(marked)return marked;if(el===document.body||el===document.documentElement)return null;return el}',
  'document.addEventListener("pointermove",function(event){if(!overlay)return;var el=targetOf(event.target);if(el&&el!==selected)showOverlay(el);else if(!el&&!selected)showOverlay(null)},true);',
  'document.addEventListener("click",function(event){var el=targetOf(event.target);if(!el)return;event.preventDefault();event.stopPropagation();selected=el;showOverlay(el);send({channel:CHANNEL,version:VERSION,type:"select",selection:info(el)})},true);',
  'document.addEventListener("submit",function(event){event.preventDefault()},true);',
  'function pathInfo(path){var cs=getComputedStyle(path);return{d:path.getAttribute("d")||"",fill:path.getAttribute("fill")||cs.fill||"",fillRule:path.getAttribute("fill-rule")||cs.fillRule||"",stroke:path.getAttribute("stroke")||cs.stroke||"",strokeWidth:path.getAttribute("stroke-width")||cs.strokeWidth||""}}',
  'function svgPaths(el){var list=el.querySelectorAll("path");var out=[];for(var i=0;i<list.length&&out.length<64;i++){out.push(pathInfo(list[i]))}return out}',
  'function snapshotEl(el,depth){if(!el||depth>64||count>=LIMIT)return null;if(el.getAttribute&&el.getAttribute("data-fx-preview-overlay")!==null)return null;var tag=el.tagName.toLowerCase();if(tag==="script"||tag==="style"||tag==="meta"||tag==="link"||tag==="noscript"||tag==="head")return null;var cs=getComputedStyle(el);if(cs.display==="none"||cs.visibility==="hidden")return null;count++;var node={tag:tag,id:el.id||"",nodeId:el.getAttribute("data-node-id")||"",name:el.getAttribute("aria-label")||el.getAttribute("title")||"",component:el.getAttribute("data-component")||el.getAttribute("data-fx-component")||"",rect:rectOf(el),style:styleOf(el),ownText:"",children:[],paths:[]};if(tag==="img"){var src=el.getAttribute("src")||"";if(/^data:image\\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(src))node.image=src}var own="";for(var i=0;i<el.childNodes.length;i++){var child=el.childNodes[i];if(child.nodeType===3)own+=child.nodeValue||""}node.ownText=own.trim().slice(0,120000);if(tag==="svg"){node.paths=svgPaths(el);return node}for(var j=0;j<el.children.length;j++){var item=snapshotEl(el.children[j],depth+1);if(item)node.children.push(item)}return node}',
  'function snapshot(){count=0;var scrollW=Math.max(document.documentElement.scrollWidth,document.body?document.body.scrollWidth:0,1);var scrollH=Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0,1);var root=snapshotEl(document.body,0);if(!root)return{width:scrollW,height:scrollH,root:{tag:"body",rect:{x:0,y:0,width:scrollW,height:scrollH},style:{},children:[]}};root.rect={x:0,y:0,width:scrollW,height:scrollH};var bg=getComputedStyle(document.body).backgroundColor;var htmlBg=getComputedStyle(document.documentElement).backgroundColor;if((!bg||bg==="rgba(0, 0, 0, 0)")&&htmlBg&&htmlBg!=="rgba(0, 0, 0, 0)")bg=htmlBg;return{width:scrollW,height:scrollH,background:bg||"",root:root,truncated:count>=LIMIT}}',
  'window.addEventListener("message",function(event){var data=event.data;if(!data||data.channel!==CHANNEL||data.version!==VERSION||data.type!=="request-snapshot")return;var value=snapshot();send({channel:CHANNEL,version:VERSION,type:"snapshot",requestId:data.requestId,snapshot:value})});',
  'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",function(){send({channel:CHANNEL,version:VERSION,type:"ready"})});else send({channel:CHANNEL,version:VERSION,type:"ready"});',
  '})();',
].join('\n')

function previewScriptIntegrity(script: string): string {
  const match = /^([0-9a-f]+)$/i.exec(referenceHash(script))
  if (!match) throw new CodePreviewError('preview_unavailable', 'Could not derive preview script integrity')
  const bytes = match[1].match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? []
  const binary = bytes.map((byte) => String.fromCharCode(byte)).join('')
  return `sha256-${btoa(binary)}`
}

export function previewBridgeScriptIntegrity(): string {
  return previewScriptIntegrity(PREVIEW_BRIDGE_SCRIPT)
}

function findUnclosedCommentStart(source: string): number {
  let at = 0
  const length = source.length
  while (at < length) {
    const lt = source.indexOf('<', at)
    if (lt < 0) return -1
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4)
      if (end < 0) return lt
      at = end + 3
      continue
    }
    let cursor = lt + 1
    let quote = ''
    while (cursor < length) {
      const ch = source[cursor]
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        cursor += 1
        break
      }
      cursor += 1
    }
    at = cursor
  }
  return -1
}

/** Build the closed sandbox document for the interactive preview. The iframe
 * MUST use sandbox="allow-scripts" without allow-same-origin; the caller
 * receives the exact sandbox token alongside the document. */
export function sandboxedInteractivePreview(source: CodePreviewSource): { srcDoc: string; sandbox: typeof INTERACTIVE_PREVIEW_SANDBOX } {
  const validated = validateCodePreviewSource(source)
  const css = safeInlineAssetCss(validated).replace(/</g, '\\3c ')
  let inlinedLink = false
  let html = safeInlineAssetHtml(validated)
  const parsed = parseHtmlElements(html)
  const edits: { start: number; end: number; text: string }[] = []
  for (const element of parsed.all) {
    if (element.tag === 'meta') {
      const equiv = (htmlAttr(element, 'http-equiv') ?? '').trim().toLowerCase()
      if (equiv === 'content-security-policy' || equiv === 'content-security-policy-report-only' || equiv === 'refresh') {
        edits.push({ start: element.start, end: element.end, text: '' })
      }
      continue
    }
    if (element.tag === 'link') {
      const rel = (htmlAttr(element, 'rel') ?? '').trim().toLowerCase()
      const href = (htmlAttr(element, 'href') ?? '').trim()
      if (rel === 'stylesheet' && href === 'styles.css') {
        inlinedLink = true
        edits.push({ start: element.start, end: element.end, text: `<style>${css}</style>` })
      }
    }
  }
  if (edits.length) {
    edits.sort((a, b) => b.start - a.start || b.end - a.end)
    for (const edit of edits) html = replaceRange(html, edit.start, edit.end, edit.text)
  }
  const script = PREVIEW_BRIDGE_SCRIPT
  const integrity = previewScriptIntegrity(script)
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; font-src data:; script-src '${integrity}'; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">`
  const styleTag = css && !inlinedLink ? `<style>${css}</style>` : ''
  const scriptTag = `<script>${script}</script>`

  // Compute all injection offsets strictly from parsed HTML elements so
  // comments (e.g. <!-- <head> -->, <!-- </head> -->, <!-- </body> -->) or
  // quoted attributes can never trap CSP, styles, or the bridge script.
  const afterStrip = parseHtmlElements(html)
  const htmlEl = afterStrip.all.find((el) => el.tag === 'html' && !el.parent) ?? null
  const headEl = afterStrip.all.find((el) => el.tag === 'head' && (!el.parent || el.parent.tag === 'html')) ?? null
  const bodyEl = afterStrip.all.find((el) => el.tag === 'body' && (!el.parent || el.parent.tag === 'html')) ?? null
  const insertions: { at: number; order: number; text: string }[] = []

  if (headEl) {
    insertions.push({ at: headEl.startTagEnd, order: 0, text: policy })
    if (styleTag) {
      const styleAt = headEl.contentEnd < headEl.end ? headEl.contentEnd : headEl.startTagEnd
      insertions.push({ at: styleAt, order: 1, text: styleTag })
    }
  } else {
    const syntheticHead = `<head>${policy}${styleTag}</head>`
    const doctype = /^\s*<!doctype\b[^>]*>/i.exec(html)
    const headAt = htmlEl ? htmlEl.startTagEnd : bodyEl ? bodyEl.start : doctype ? doctype[0].length : 0
    insertions.push({ at: headAt, order: 0, text: syntheticHead })
  }

  if (bodyEl && bodyEl.contentEnd < bodyEl.end) {
    insertions.push({ at: bodyEl.contentEnd, order: 2, text: scriptTag })
  } else {
    const unclosedComment = findUnclosedCommentStart(html)
    insertions.push({ at: unclosedComment >= 0 ? unclosedComment : html.length, order: 2, text: scriptTag })
  }

  insertions.sort((a, b) => b.at - a.at || b.order - a.order)
  for (const insertion of insertions) {
    html = replaceRange(html, insertion.at, insertion.at, insertion.text)
  }
  return { srcDoc: html, sandbox: INTERACTIVE_PREVIEW_SANDBOX }
}

export const PREVIEW_BRIDGE = Object.freeze({
  channel: CODE_PREVIEW_CHANNEL,
  version: CODE_PREVIEW_PROTOCOL_VERSION,
  script: PREVIEW_BRIDGE_SCRIPT,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseRect(value: unknown): PreviewSnapshotNode['rect'] | null {
  if (!isRecord(value)) return null
  const { x, y, width, height } = value
  if (!finiteNumber(x) || !finiteNumber(y) || !finiteNumber(width) || !finiteNumber(height)) return null
  if (Math.abs(x) > 1e7 || Math.abs(y) > 1e7 || Math.abs(width) > 1e7 || Math.abs(height) > 1e7) return null
  return { x, y, width, height }
}

const RESERVED_STYLE_KEYS = new Set(['constructor', '__proto__', 'prototype'])
const SNAPSHOT_TAG_RE = /^[a-zA-Z][\w:-]{0,63}$/

function parseStyleRecord(value: unknown): PreviewSnapshotStyle {
  const style: Record<string, string> = Object.create(null)
  if (!isRecord(value)) return style
  let count = 0
  for (const [key, raw] of Object.entries(value)) {
    if (count >= 128 || RESERVED_STYLE_KEYS.has(key) || !/^[a-z-]{1,64}$/.test(key) || !boundedString(raw, 2048)) continue
    style[key] = raw
    count += 1
  }
  return style
}

function parseSnapshotNode(value: unknown, depth: number, state: { nodes: number; truncated: boolean }): PreviewSnapshotNode | null {
  if (depth > CODE_PREVIEW_LIMITS.maxDepth) {
    state.truncated = true
    return null
  }
  if (!isRecord(value)) return null
  if (++state.nodes > CODE_PREVIEW_LIMITS.maxNodes) {
    state.truncated = true
    return null
  }
  if (!boundedString(value.tag, 64) || !SNAPSHOT_TAG_RE.test(value.tag)) return null
  const rect = parseRect(value.rect)
  if (!rect) return null
  const children: PreviewSnapshotNode[] = []
  if (Array.isArray(value.children)) {
    if (value.children.length > 4096) state.truncated = true
    for (const child of value.children.slice(0, 4096)) {
      const parsed = parseSnapshotNode(child, depth + 1, state)
      if (!parsed) {
        state.truncated = true
        continue
      }
      children.push(parsed)
    }
  }
  const paths: PreviewSnapshotVectorPath[] = []
  if (Array.isArray(value.paths)) {
    for (const raw of value.paths.slice(0, 64)) {
      if (!isRecord(raw) || !boundedString(raw.d, 200000)) continue
      paths.push({
        d: raw.d,
        ...(boundedString(raw.fill, 2048) ? { fill: raw.fill } : {}),
        ...(boundedString(raw.fillRule, 64) ? { fillRule: raw.fillRule } : {}),
        ...(boundedString(raw.stroke, 2048) ? { stroke: raw.stroke } : {}),
        ...(boundedString(raw.strokeWidth, 64) ? { strokeWidth: raw.strokeWidth } : {}),
      })
    }
  }
  return {
    tag: value.tag.toLowerCase(),
    ...(boundedString(value.id, 512) ? { id: value.id } : {}),
    ...(boundedString(value.nodeId, 512) ? { nodeId: value.nodeId } : {}),
    ...(boundedString(value.name, 512) ? { name: value.name } : {}),
    ...(boundedString(value.component, 512) ? { component: value.component } : {}),
    rect,
    style: parseStyleRecord(value.style),
    ...(boundedString(value.ownText, CODE_PREVIEW_LIMITS.maxTextChars) ? { ownText: value.ownText } : {}),
    ...(boundedString(value.image, 4 * 1024 * 1024) && /^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(value.image)
      ? { image: value.image }
      : {}),
    ...(paths.length ? { paths } : {}),
    children,
  }
}

function parseSelection(value: unknown): PreviewElementSelection | null {
  if (!isRecord(value) || !boundedString(value.tag, 64) || !SNAPSHOT_TAG_RE.test(value.tag)) return null
  const rect = parseRect(value.rect)
  if (!rect) return null
  const path = Array.isArray(value.path)
    ? value.path.slice(0, 64).filter((entry): entry is number => typeof entry === 'number' && Number.isInteger(entry) && entry >= 0)
    : []
  return {
    tag: value.tag.toLowerCase(),
    nodeId: boundedString(value.nodeId, 512) ? value.nodeId : '',
    elementId: boundedString(value.elementId, 512) ? value.elementId : '',
    path,
    name: boundedString(value.name, 512) ? value.name : '',
    component: boundedString(value.component, 512) ? value.component : '',
    layout: boundedString(value.layout, 64) ? value.layout : '',
    text: boundedString(value.text, CODE_PREVIEW_LIMITS.maxSelectedText) ? value.text : '',
    rect,
    style: parseStyleRecord(value.style),
  }
}

export type PreviewBridgeMessage =
  | { readonly channel: typeof CODE_PREVIEW_CHANNEL; readonly version: 1; readonly type: 'ready' }
  | { readonly channel: typeof CODE_PREVIEW_CHANNEL; readonly version: 1; readonly type: 'select'; readonly selection: PreviewElementSelection }
  | {
      readonly channel: typeof CODE_PREVIEW_CHANNEL
      readonly version: 1
      readonly type: 'snapshot'
      readonly requestId: number
      readonly snapshot: PreviewLayerSnapshot
    }

/** Validate a message from the sandboxed preview iframe. Callers must also
 * verify event.source === iframe.contentWindow. */
export function parsePreviewBridgeMessage(value: unknown): PreviewBridgeMessage | null {
  if (!isRecord(value)) return null
  if (value.channel !== CODE_PREVIEW_CHANNEL || value.version !== CODE_PREVIEW_PROTOCOL_VERSION) return null
  if (value.type === 'ready') return { channel: CODE_PREVIEW_CHANNEL, version: 1, type: 'ready' }
  if (value.type === 'select') {
    const selection = parseSelection(value.selection)
    return selection ? { channel: CODE_PREVIEW_CHANNEL, version: 1, type: 'select', selection } : null
  }
  if (value.type === 'snapshot') {
    if (!finiteNumber(value.requestId) || !isRecord(value.snapshot)) return null
    const width = value.snapshot.width
    const height = value.snapshot.height
    if (!finiteNumber(width) || !finiteNumber(height) || width <= 0 || height <= 0 || width > 1e7 || height > 1e7) return null
    const state = { nodes: 0, truncated: false }
    const root = parseSnapshotNode(value.snapshot.root, 0, state)
    if (!root) return null
    const truncated = value.snapshot.truncated === true || state.truncated
    return {
      channel: CODE_PREVIEW_CHANNEL,
      version: 1,
      type: 'snapshot',
      requestId: value.requestId,
      snapshot: {
        width,
        height,
        ...(boundedString(value.snapshot.background, 2048) ? { background: value.snapshot.background } : {}),
        root,
        ...(truncated ? { truncated: true } : {}),
      },
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Deterministic source snapshot fallback (used when a live browser iframe is
// unavailable, e.g. jsdom tests, and as a deterministic conversion control).
// ---------------------------------------------------------------------------

export type ParsedCssDeclarations = Record<string, string>

type CssRule = { selectors: string[]; declarations: ParsedCssDeclarations }

function splitTopLevel(raw: string, separator: string): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let quote = ''
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (quote) {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === separator && depth === 0) {
      parts.push(raw.slice(start, index))
      start = index + 1
    }
  }
  parts.push(raw.slice(start))
  return parts
}

function parseCssBlock(css: string, start: number, end: number, rules: CssRule[]): void {
  let at = start
  let selectorStart = start
  while (at < end) {
    const char = css[at]
    if (char === '/' && css[at + 1] === '*') {
      const close = css.indexOf('*/', at + 2)
      at = close < 0 ? end : close + 2
      continue
    }
    if (char === '{') {
      let depth = 1
      let cursor = at + 1
      while (cursor < end && depth > 0) {
        if (css[cursor] === '{') depth += 1
        else if (css[cursor] === '}') depth -= 1
        cursor += 1
      }
      const header = css.slice(selectorStart, at).trim()
      const bodyEnd = cursor - 1
      if (header.startsWith('@')) {
        if (!/^@(?:keyframes|-webkit-keyframes|font-face|page)/i.test(header)) parseCssBlock(css, at + 1, bodyEnd, rules)
      } else {
        const selectors = splitTopLevel(header, ',')
          .map((value) => value.trim())
          .filter((value) => value && !value.includes(':'))
        const declarations: ParsedCssDeclarations = {}
        for (const [name, value] of splitCssDeclarations(css.slice(at + 1, bodyEnd))) declarations[name] = value
        if (selectors.length) rules.push({ selectors, declarations })
      }
      at = cursor
      selectorStart = cursor
      continue
    }
    if (char === '}' || char === ';') selectorStart = at + 1
    at += 1
  }
}

export type ParsedCssRule = { readonly selectors: readonly string[]; readonly declarations: ParsedCssDeclarations }

export function parsePreviewCssRules(css: string): ParsedCssRule[] {
  if (css.length > CODE_PREVIEW_LIMITS.maxCssChars) {
    throw new CodePreviewError('source_too_large', 'Preview stylesheet exceeds the local size limit')
  }
  const rules: CssRule[] = []
  parseCssBlock(css, 0, css.length, rules)
  return rules
}

type SelectorStep = { readonly compound: string; readonly combinator: ' ' | '>' | '+' | '~' | null }

function parseSelectorSteps(selector: string): SelectorStep[] | null {
  const trimmed = selector.trim()
  if (!trimmed) return null
  const steps: SelectorStep[] = []
  let i = 0
  let combinator: SelectorStep['combinator'] = null
  while (i < trimmed.length) {
    const start = i
    let bracketDepth = 0
    let parenDepth = 0
    let quote = ''
    while (i < trimmed.length) {
      const ch = trimmed[i]
      if (quote) {
        if (ch === quote) quote = ''
        i += 1
        continue
      }
      if (ch === '"' || ch === "'") quote = ch
      else if (ch === '[') bracketDepth += 1
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1)
      else if (ch === '(') parenDepth += 1
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
      else if (bracketDepth === 0 && parenDepth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) {
        break
      }
      i += 1
    }
    const compound = trimmed.slice(start, i)
    if (!compound) return null
    steps.push({ compound, combinator })
    if (i >= trimmed.length) break
    let nextComb: SelectorStep['combinator'] = null
    while (i < trimmed.length && /\s/.test(trimmed[i])) {
      nextComb = ' '
      i += 1
    }
    if (i < trimmed.length && (trimmed[i] === '>' || trimmed[i] === '+' || trimmed[i] === '~')) {
      nextComb = trimmed[i] as '>' | '+' | '~'
      i += 1
      while (i < trimmed.length && /\s/.test(trimmed[i])) i += 1
    }
    if (!nextComb || i >= trimmed.length) return null
    combinator = nextComb
  }
  return steps.length ? steps : null
}

function simpleSelectorMatches(element: HtmlElement, token: string): boolean {
  const withoutAttrs = token.replace(/\[([^\]]+)\]/g, '')
  const simple = withoutAttrs.replace(/::?[a-zA-Z-]+(?:\([^)]*\))?/g, '')
  if (simple === '*' && withoutAttrs === token) return true
  let matchedAny = simple === '*'
  if (simple && simple !== '*') {
    const tagMatch = /^([a-zA-Z][\w-]*)/.exec(simple)
    if (tagMatch) {
      if (tagMatch[1].toLowerCase() !== element.tag) return false
      matchedAny = true
    }
    for (const match of simple.matchAll(/#([A-Za-z0-9_-]+)/g)) {
      if (htmlAttr(element, 'id') !== match[1]) return false
      matchedAny = true
    }
    for (const match of simple.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
      const classes = (htmlAttr(element, 'class') ?? '').split(/\s+/)
      if (!classes.includes(match[1])) return false
      matchedAny = true
    }
  }
  for (const match of token.matchAll(/\[\s*([A-Za-z_][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?\s*\]/g)) {
    const attrVal = htmlAttr(element, match[1])
    if (attrVal === undefined) return false
    const expected = match[2] ?? match[3] ?? match[4]
    if (expected !== undefined && attrVal !== expected) return false
    matchedAny = true
  }
  return matchedAny
}

function matchSelectorSteps(element: HtmlElement, steps: readonly SelectorStep[], index: number): boolean {
  if (!simpleSelectorMatches(element, steps[index].compound)) return false
  if (index === 0) return true
  const combinator = steps[index].combinator
  if (combinator === '>') {
    return element.parent !== null && matchSelectorSteps(element.parent, steps, index - 1)
  }
  if (combinator === ' ') {
    let ancestor = element.parent
    while (ancestor) {
      if (matchSelectorSteps(ancestor, steps, index - 1)) return true
      ancestor = ancestor.parent
    }
    return false
  }
  if (combinator === '+' || combinator === '~') {
    const siblings = element.parent ? element.parent.children : null
    if (!siblings) return false
    const pos = siblings.indexOf(element)
    if (pos <= 0) return false
    if (combinator === '+') return matchSelectorSteps(siblings[pos - 1], steps, index - 1)
    for (let j = pos - 1; j >= 0; j -= 1) {
      if (matchSelectorSteps(siblings[j], steps, index - 1)) return true
    }
    return false
  }
  return false
}

function selectorMatches(element: HtmlElement, selector: string): boolean {
  const steps = parseSelectorSteps(selector)
  if (!steps) return false
  return matchSelectorSteps(element, steps, steps.length - 1)
}

export function computedElementDeclarations(rules: readonly ParsedCssRule[], element: HtmlElement): ParsedCssDeclarations {
  const declarations: ParsedCssDeclarations = {}
  for (const rule of rules) {
    if (!rule.selectors.some((selector) => selectorMatches(element, selector))) continue
    Object.assign(declarations, rule.declarations)
  }
  const inline = htmlAttr(element, 'style')
  if (inline) Object.assign(declarations, Object.fromEntries(splitCssDeclarations(inline)))
  return declarations
}

function parsePx(value: string | undefined): number | null {
  if (!value) return null
  const match = /^(-?(?:\d+|\d*\.\d+))(?:px)?$/i.exec(value.trim())
  if (!match) return null
  const parsed = Number(match[1])
  return Number.isFinite(parsed) ? parsed : null
}

function parsePadding(value: string | undefined): [number, number, number, number] | null {
  if (!value) return null
  const tokens = value.trim().split(/\s+/)
  if (!tokens.length || tokens.length > 4) return null
  const values = tokens.map((token) => parsePx(token))
  if (values.some((entry) => entry === null)) return null
  const [first, second = first, third = first, fourth = second] = values as number[]
  return [first, second, third, fourth]
}

function parseTransform(value: string | undefined): { x: number; y: number } | null {
  if (!value) return null
  const matrix = /matrix\(([^)]+)\)/i.exec(value)
  if (matrix) {
    const parts = matrix[1].split(',').map((part) => Number(part.trim()))
    if (parts.length === 6 && parts.every(Number.isFinite)) return { x: parts[4], y: parts[5] }
  }
  const translate = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/i.exec(value)
  if (translate) return { x: Number(translate[1]), y: Number(translate[2]) }
  return null
}

function mapStyleFromDeclarations(declarations: ParsedCssDeclarations): PreviewSnapshotStyle {
  const style: Record<string, string> = {}
  const keys = [
    'display', 'position', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'gap',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'background-color', 'color', 'font-family', 'font-size', 'font-weight', 'line-height',
    'letter-spacing', 'text-align', 'border-radius', 'border-color', 'border-width',
    'box-shadow', 'opacity', 'overflow', 'width', 'height',
  ]
  for (const key of keys) if (declarations[key] !== undefined) style[key] = declarations[key]
  if (declarations.padding) {
    const padding = parsePadding(declarations.padding)
    if (padding) {
      style['padding-top'] = `${padding[0]}px`
      style['padding-right'] = `${padding[1]}px`
      style['padding-bottom'] = `${padding[2]}px`
      style['padding-left'] = `${padding[3]}px`
    }
  }
  if (declarations.gap) {
    const tokens = declarations.gap.trim().split(/\s+/)
    if (tokens.length >= 2) {
      style['row-gap'] = tokens[0]
      style['column-gap'] = tokens[1]
    } else if (tokens.length === 1) {
      style['row-gap'] = tokens[0]
      style['column-gap'] = tokens[0]
    }
  }
  if (declarations.background && !style['background-color']) style['background-color'] = declarations.background
  if (declarations.border && !style['border-width']) {
    const parts = declarations.border.trim().split(/\s+/)
    const width = parts.find((part) => parsePx(part) !== null)
    if (width) style['border-width'] = width
    const color = parts.find((part) => parsePx(part) === null && part !== 'solid' && part !== 'dashed' && part !== 'dotted' && part !== 'none')
    if (color) style['border-color'] = color
  }
  return style
}

function svgPathsFromMarkup(markup: string): PreviewSnapshotVectorPath[] {
  const paths: PreviewSnapshotVectorPath[] = []
  const pattern = /<path\b([^>]*)\/?>/gi
  for (const match of markup.matchAll(pattern)) {
    const attrs = match[1]
    const read = (name: string) => {
      const found = new RegExp(`\\b${name}=["']([^"']*)["']`, 'i').exec(attrs)
      return found ? found[1] : undefined
    }
    const d = read('d')
    if (!d) continue
    paths.push({
      d,
      ...(read('fill') !== undefined ? { fill: read('fill') } : {}),
      ...(read('fill-rule') !== undefined ? { fillRule: read('fill-rule') } : {}),
      ...(read('stroke') !== undefined ? { stroke: read('stroke') } : {}),
      ...(read('stroke-width') !== undefined ? { strokeWidth: read('stroke-width') } : {}),
    })
    if (paths.length >= 64) break
  }
  return paths
}

/** Deterministic preview snapshot derived from the HTML/CSS source without a
 * live layout engine. Absolute transformed nodes keep exact authored offsets;
 * Flex/Grid flow children are stacked from the emitted CSS gap and padding. */
export function snapshotFromPreviewSource(source: CodePreviewSource): PreviewLayerSnapshot {
  validateCodePreviewSource(source)
  const parsed = parseHtmlElements(source.html)
  const rules = parsePreviewCssRules(source.css)
  const declarations = new Map<HtmlElement, ParsedCssDeclarations>()
  for (const element of parsed.all) declarations.set(element, computedElementDeclarations(rules, element))
  const body = parsed.body
  const main = parsed.all.find((element) => element.tag === 'main') ?? body
  const sceneDecls = main ? declarations.get(main) ?? {} : {}
  const width = Math.max(1, parsePx(sceneDecls.width) ?? parsePx(sceneDecls['min-width']) ?? 1)
  const height = Math.max(1, parsePx(sceneDecls.height) ?? parsePx(sceneDecls['min-height']) ?? 1)
  let count = 0
  let truncated = false
  const rects = new Map<HtmlElement, { x: number; y: number; width: number; height: number }>()

  const build = (element: HtmlElement, parentRect: { x: number; y: number; width: number; height: number }, parentDecls: ParsedCssDeclarations | undefined, flowAt?: { x: number; y: number; columnGap: number; rowGap: number; horizontal: boolean; columns: number; index: number; grid: boolean }): PreviewSnapshotNode | null => {
    if (count >= CODE_PREVIEW_LIMITS.maxNodes) {
      truncated = true
      return null
    }
    const decls = declarations.get(element) ?? {}
    const style = mapStyleFromDeclarations(decls)
    if (style.display === 'none' || style.visibility === 'hidden') return null
    count += 1
    const ownWidth = parsePx(decls.width)
    const ownHeight = parsePx(decls.height)
    const matrix = parseTransform(decls.transform)
    const position = decls.position
    let x = 0
    let y = 0
    if (element === body || element === main) {
      x = 0
      y = 0
    } else if (flowAt) {
      x = flowAt.x
      y = flowAt.y
    } else if (position === 'absolute' || matrix || decls.left !== undefined || decls.top !== undefined) {
      x = parentRect.x + (matrix?.x ?? parsePx(decls.left) ?? 0)
      y = parentRect.y + (matrix?.y ?? parsePx(decls.top) ?? 0)
    } else {
      x = parentRect.x + (parsePx(decls.left) ?? 0)
      y = parentRect.y + (parsePx(decls.top) ?? 0)
    }
    const elementWidth = Math.max(0, ownWidth ?? (element === body || element === main ? width : 0))
    const elementHeight = Math.max(0, ownHeight ?? (element === body || element === main ? height : 0))
    const rect = element === body || element === main
      ? { x: 0, y: 0, width, height }
      : { x, y, width: elementWidth, height: elementHeight }
    rects.set(element, rect)
    const ownText = element.children.length
      ? ''
      : directText(source.html.slice(element.contentStart, element.contentEnd)).trim().slice(0, 120000)
    const children: PreviewSnapshotNode[] = []
    const childList = element.children
    const parentLayout = style.display === 'flex' || style.display === 'inline-flex' || style.display === 'grid'
    const padding = parsePadding(decls.padding) ?? [0, 0, 0, 0]
    const horizontal = style.display === 'grid' || style['flex-direction'] !== 'column' && style['flex-direction'] !== 'column-reverse'
    const columnGap = parsePx(decls['column-gap'] ?? decls.gap?.split(/\s+/)[1] ?? decls.gap) ?? 0
    const rowGap = parsePx(decls['row-gap'] ?? decls.gap?.split(/\s+/)[0] ?? decls.gap) ?? 0
    const columns = style.display === 'grid'
      ? Math.max(1, (decls['grid-template-columns'] ?? '').trim().split(/\s+/).filter(Boolean).length || 1)
      : 1
    const cursor = { x: rect.x + padding[3], y: rect.y + padding[0] }
    let maxRowHeight = 0
    let indexInRow = 0
    for (const child of childList) {
      if (count >= CODE_PREVIEW_LIMITS.maxNodes) {
        truncated = true
        break
      }
      const childDecls = declarations.get(child) ?? {}
      const childPosition = childDecls.position
      const childFlow = parentLayout && childPosition !== 'absolute'
      let flowAt: Parameters<typeof build>[3]
      if (childFlow) {
        const gridColumn = (indexInRow % columns) + 1
        if (style.display === 'grid') {
          const offsetX = (gridColumn - 1) * ((parsePx(childDecls.width) ?? 0) + columnGap)
          const offsetY = Math.floor(indexInRow / columns) * ((parsePx(childDecls.height) ?? 0) + rowGap)
          flowAt = { x: cursor.x + offsetX, y: cursor.y + offsetY, columnGap, rowGap, horizontal, columns, index: indexInRow, grid: true }
        } else if (horizontal) {
          flowAt = { x: cursor.x, y: cursor.y, columnGap, rowGap, horizontal, columns, index: indexInRow, grid: false }
        } else {
          flowAt = { x: cursor.x, y: cursor.y, columnGap, rowGap, horizontal, columns, index: indexInRow, grid: false }
        }
      }
      const childNode = build(child, rect, decls, flowAt)
      if (!childNode) continue
      children.push(childNode)
      if (childFlow) {
        const childRect = rects.get(child)
        const childGapX = parsePx(childDecls.width ?? style.width) ?? childRect?.width ?? 0
        const childGapY = parsePx(childDecls.height ?? style.height) ?? childRect?.height ?? 0
        if (style.display === 'grid') {
          indexInRow += 1
        } else if (horizontal) {
          cursor.x += childGapX + columnGap
          maxRowHeight = Math.max(maxRowHeight, childGapY)
        } else {
          cursor.y += childGapY + rowGap
        }
      }
    }
    const paths = element.tag === 'svg' ? svgPathsFromMarkup(source.html.slice(element.start, element.end)) : []
    const imageMatch = element.tag === 'img' ? /^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i.exec(htmlAttr(element, 'src') ?? '') : null
    return {
      tag: element.tag,
      ...(htmlAttr(element, 'id') ? { id: htmlAttr(element, 'id') } : {}),
      ...(htmlAttr(element, 'data-node-id') ? { nodeId: htmlAttr(element, 'data-node-id') } : {}),
      ...(htmlAttr(element, 'aria-label') ? { name: htmlAttr(element, 'aria-label') } : {}),
      ...(htmlAttr(element, 'data-component') ? { component: htmlAttr(element, 'data-component') } : {}),
      rect,
      style,
      ...(ownText ? { ownText } : {}),
      ...(imageMatch ? { image: htmlAttr(element, 'src') } : {}),
      ...(paths.length ? { paths } : {}),
      children,
    }
  }

  const rootElement = body ?? parsed.roots[0]
  if (!rootElement) {
    return {
      width,
      height,
      root: { tag: 'body', rect: { x: 0, y: 0, width, height }, style: {}, children: [] },
    }
  }
  const root = build(rootElement, { x: 0, y: 0, width, height }, undefined)
  if (!root) {
    return {
      width,
      height,
      root: { tag: 'body', rect: { x: 0, y: 0, width, height }, style: {}, children: [] },
    }
  }
  const backgroundRaw = (rootElement === main ? sceneDecls['background-color'] : undefined) ?? root.style['background-color'] ?? sceneDecls['background-color']
  const background = backgroundRaw && normalizePreviewColor(backgroundRaw) ? normalizePreviewColor(backgroundRaw) ?? undefined : undefined
  return {
    width,
    height,
    ...(background ? { background } : {}),
    root: { ...root, rect: { x: 0, y: 0, width, height } },
    ...(truncated ? { truncated: true } : {}),
  }
}
