import { localizedRuntimeError } from './runtime-error-i18n.ts'
import { svgFraction } from './svg-values.ts'

type SvgAttributes = {
  getAttribute(name: string): string | null
  localName?: string
  readonly parentElement?: SvgAttributes | null
}
export type SvgStyle = Record<string, string>

export type SvgSimpleSelector = {
  readonly tag?: string
  readonly id?: string
  readonly classes: readonly string[]
  readonly specificity: number
}

export type SvgAncestorStep = {
  readonly combinator: ' ' | '>'
  readonly selector: SvgSimpleSelector
}

export type SvgStyleRule = {
  readonly tag?: string
  readonly id?: string
  readonly classes: readonly string[]
  readonly ancestors?: readonly SvgAncestorStep[]
  readonly specificity: number
  readonly order: number
  readonly declarations: Readonly<SvgStyle>
}

export type SvgStylesheet = {
  readonly rules: SvgStyleRule[]
  readonly byTag: Map<string, SvgStyleRule[]>
  readonly byClass: Map<string, SvgStyleRule[]>
  readonly byId: Map<string, SvgStyleRule[]>
  totalBytes: number
  totalRules: number
}

const inheritedProperties = [
  'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'font-size', 'font-family', 'font-weight', 'font-style', 'letter-spacing', 'text-anchor', 'text-decoration',
  'dominant-baseline', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'paint-order',
  'visibility', 'color', 'flood-color', 'flood-opacity',
]
const allowedStylesheetProperties = new Set([
  ...inheritedProperties,
  'opacity', 'display', 'mix-blend-mode',
  'isolation', 'clip-path', 'mask', 'mask-type', 'filter',
  'white-space', 'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity', 'vector-effect', 'overflow',
])
// These are optional quality hints, not geometry. For editable imports only,
// report their omission; strict artifact parsing continues to reject them.
const renderingHintValues = new Map<string, ReadonlySet<string>>([
  ['enable-background', new Set(['new', 'accumulate'])],
  ['shape-rendering', new Set(['auto', 'optimizespeed', 'crispedges', 'geometricprecision'])],
  ['text-rendering', new Set(['auto', 'optimizespeed', 'optimizelegibility', 'geometricprecision'])],
  ['image-rendering', new Set(['auto', 'optimizespeed', 'optimizequality', 'crisp-edges', 'pixelated'])],
])
const ENABLE_BACKGROUND_BOX_RE = /^new(?:\s+[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?){4}$/i
function isValidRenderingHint(prop: string, value: string): boolean {
  const lower = value.trim().toLowerCase()
  if (prop === 'enable-background' && ENABLE_BACKGROUND_BOX_RE.test(lower)) return true
  return renderingHintValues.get(prop)?.has(lower) ?? false
}
const LOCAL_URL_OR_NONE_PROPS = new Set(['clip-path', 'mask', 'filter', 'marker', 'marker-start', 'marker-mid', 'marker-end'])
const LOCAL_SVG_URL_RE = /^url\(\s*(?:#[^\s)'"]+|'#[^\s'\r\n]+'|"#[^\s"\r\n]+")\s*\)$/i
const MAX_SVG_STYLE_BYTES = 256 * 1024
const MAX_SVG_STYLE_RULES = 2048
const MAX_SELECTOR_CHAIN = 8
const SIMPLE_SELECTOR_TOKEN = /(?:^[A-Za-z][A-Za-z0-9_-]*|[.#][A-Za-z_-][A-Za-z0-9_-]*)/g
const utf8Encoder = new TextEncoder()

function utf8ByteCount(text: string): number {
  return utf8Encoder.encode(text).byteLength
}

function stripCssComments(source: string): string {
  let out = ''
  let i = 0
  let quote: '"' | "'" | null = null
  while (i < source.length) {
    const ch = source[i]
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1]
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      i++
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      out += ' '
      if (end < 0) break
      i = end + 2
      continue
    }
    out += ch
    i++
  }
  return out
}

function stripCssQuotedStrings(source: string): string {
  let out = ''
  let i = 0
  let quote: '"' | "'" | null = null
  while (i < source.length) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\' && i + 1 < source.length) {
        out += '  '
        i += 2
        continue
      }
      if (ch === quote) {
        quote = null
        out += ch
      } else {
        out += ' '
      }
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      i++
      continue
    }
    out += ch
    i++
  }
  return out
}

function splitCssDeclarations(source: string): string[] {
  const cleaned = stripCssComments(source)
  const parts: string[] = []
  let start = 0
  let quote: '"' | "'" | null = null
  let parenDepth = 0
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]
    if (quote) {
      if (ch === '\\' && i + 1 < cleaned.length) {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '(') {
      parenDepth++
      continue
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth--
      continue
    }
    if (ch === ';' && parenDepth === 0) {
      parts.push(cleaned.slice(start, i))
      start = i + 1
    }
  }
  parts.push(cleaned.slice(start))
  return parts
}

function hasUnsupportedCssUrl(css: string): boolean {
  const urlStart = /\burl\s*\(/gi
  let match: RegExpExecArray | null
  while ((match = urlStart.exec(css)) !== null) {
    const close = css.indexOf(')', urlStart.lastIndex)
    if (close < 0) return true
    const full = css.slice(match.index, close + 1)
    if (!LOCAL_SVG_URL_RE.test(full)) return true
    urlStart.lastIndex = close + 1
  }
  return false
}

export function createSvgStylesheet(): SvgStylesheet {
  return { rules: [], byTag: new Map(), byClass: new Map(), byId: new Map(), totalBytes: 0, totalRules: 0 }
}

function parseSimpleSelector(raw: string): SvgSimpleSelector | null {
  const source = raw.trim()
  if (!source || /[\s>+~:*[\](),"']/.test(source)) return null
  let consumed = 0
  let tag: string | undefined
  let id: string | undefined
  const classes: string[] = []
  let parts = 0
  SIMPLE_SELECTOR_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SIMPLE_SELECTOR_TOKEN.exec(source)) !== null) {
    if (match.index !== consumed) return null
    consumed = SIMPLE_SELECTOR_TOKEN.lastIndex
    if (++parts > 8) return null
    const token = match[0]
    if (token.startsWith('#')) {
      if (id !== undefined) return null
      id = token.slice(1)
    } else if (token.startsWith('.')) {
      classes.push(token.slice(1))
    } else {
      if (tag !== undefined) return null
      tag = token.toLowerCase()
    }
  }
  if (consumed !== source.length || parts === 0) return null
  const specificity = (id ? 1_000_000 : 0) + classes.length * 1_000 + (tag ? 1 : 0)
  return { tag, id, classes, specificity }
}

/** Parse a simple compound selector or a bounded descendant/child selector
 * chain (e.g. `svg path`, `.icon path`, `#hero > g .stroke`). Rejects universal,
 * sibling, attribute, and pseudo selectors fail-closed. */
function parseSelectorChain(
  raw: string,
): { subject: SvgSimpleSelector; ancestors: SvgAncestorStep[]; specificity: number } | null {
  const source = raw.trim()
  if (!source || /[+~:*[\](),"']/.test(source)) return null
  const tokens: Array<{ combinator: ' ' | '>' | null; text: string }> = []
  let i = 0
  let pendingCombinator: ' ' | '>' | null = null
  while (i < source.length) {
    let sawSpace = false
    let sawChild = false
    while (i < source.length && (/\s/.test(source[i]) || source[i] === '>')) {
      if (source[i] === '>') {
        if (sawChild) return null
        sawChild = true
      } else {
        sawSpace = true
      }
      i++
    }
    if (i >= source.length) {
      if (sawChild) return null
      break
    }
    if (tokens.length > 0) {
      pendingCombinator = sawChild ? '>' : sawSpace ? ' ' : null
      if (!pendingCombinator) return null
    } else if (sawChild) {
      return null
    }
    const start = i
    while (i < source.length && !/\s/.test(source[i]) && source[i] !== '>') i++
    tokens.push({ combinator: pendingCombinator, text: source.slice(start, i) })
    if (tokens.length > MAX_SELECTOR_CHAIN) return null
  }
  if (!tokens.length) return null
  const parsed = tokens.map(t => parseSimpleSelector(t.text))
  if (parsed.some(item => item === null)) return null
  const selectors = parsed as SvgSimpleSelector[]
  const subject = selectors[selectors.length - 1]
  const ancestors: SvgAncestorStep[] = []
  for (let idx = 0; idx < selectors.length - 1; idx++) {
    ancestors.push({ combinator: tokens[idx + 1].combinator ?? ' ', selector: selectors[idx] })
  }
  const specificity = selectors.reduce((sum, sel) => sum + sel.specificity, 0)
  return { subject, ancestors, specificity }
}

function matchesSimpleSelector(element: SvgAttributes, sel: SvgSimpleSelector): boolean {
  if (sel.tag !== undefined && element.localName?.toLowerCase() !== sel.tag) return false
  if (sel.id !== undefined && (element.getAttribute('id') || undefined) !== sel.id) return false
  if (sel.classes.length > 0) {
    const rawClasses = (element.getAttribute('class') || '').trim()
    if (!rawClasses) return false
    const classSet = new Set(rawClasses.split(/\s+/))
    if (sel.classes.some(cls => !classSet.has(cls))) return false
  }
  return true
}

function matchesAncestorChain(element: SvgAttributes, ancestors: readonly SvgAncestorStep[]): boolean {
  const parents: SvgAttributes[] = []
  const seen = new Set<SvgAttributes>([element])
  let cur = element.parentElement
  while (cur && parents.length < 64 && !seen.has(cur)) {
    seen.add(cur)
    parents.push(cur)
    cur = cur.parentElement
  }
  const failed = new Set<number>()
  const matchFrom = (parentIndex: number, stepIndex: number): boolean => {
    if (stepIndex < 0) return true
    if (parentIndex >= parents.length) return false
    const memoKey = parentIndex * 16 + stepIndex
    if (failed.has(memoKey)) return false
    const step = ancestors[stepIndex]
    if (step.combinator === '>') {
      if (matchesSimpleSelector(parents[parentIndex], step.selector) &&
          matchFrom(parentIndex + 1, stepIndex - 1)) {
        return true
      }
      failed.add(memoKey)
      return false
    }
    for (let at = parentIndex; at < parents.length; at++) {
      if (matchesSimpleSelector(parents[at], step.selector) &&
          matchFrom(at + 1, stepIndex - 1)) {
        return true
      }
    }
    failed.add(memoKey)
    return false
  }
  return matchFrom(0, ancestors.length - 1)
}

function validateStylesheetDeclaration(prop: string, value: string): void {
  if (!allowedStylesheetProperties.has(prop) || !value) {
    throw localizedRuntimeError(`SVG style 属性 ${prop} 暂不支持无损导入；请改用表现属性重新导出 SVG`)
  }
  const lower = value.trim().toLowerCase()
  if (prop === 'isolation' && lower !== 'auto' && lower !== 'isolate' && lower !== 'inherit') {
    throw localizedRuntimeError(`SVG style 属性 ${prop} 值不受支持；请改用表现属性重新导出 SVG`)
  }
  if (prop === 'mask-type' && lower !== 'alpha' && lower !== 'luminance' && lower !== 'inherit') {
    throw localizedRuntimeError(`SVG style 属性 ${prop} 值不受支持；请改用表现属性重新导出 SVG`)
  }
  if (LOCAL_URL_OR_NONE_PROPS.has(prop) && lower !== 'none' && lower !== 'inherit' && !LOCAL_SVG_URL_RE.test(value.trim())) {
    throw localizedRuntimeError(`SVG style 属性 ${prop} 仅支持本地引用或 none；请改用表现属性重新导出 SVG`)
  }
  if (prop === 'white-space' && !['normal', 'pre', 'nowrap', 'pre-wrap', 'pre-line', 'inherit'].includes(lower)) {
    throw localizedRuntimeError(`SVG style 属性 ${prop} 值不受支持；请改用表现属性重新导出 SVG`)
  }
  if (prop === 'overflow' && !['visible', 'hidden', 'scroll', 'auto', 'inherit'].includes(lower)) {
    throw localizedRuntimeError(`SVG style 属性 ${prop} 值不受支持；请改用表现属性重新导出 SVG`)
  }
  if (prop === 'vector-effect' && !['none', 'non-scaling-stroke', 'inherit'].includes(lower)) {
    throw localizedRuntimeError(`SVG style 属性 ${prop} 值不受支持；请改用表现属性重新导出 SVG`)
  }
  if (prop === 'paint-order' && lower !== 'normal' && lower !== 'inherit') {
    const tokens = lower.split(/\s+/).filter(Boolean)
    const validTokens = new Set(['fill', 'stroke', 'markers'])
    if (!tokens.length || tokens.length > 3 || new Set(tokens).size !== tokens.length || tokens.some(t => !validTokens.has(t))) {
      throw localizedRuntimeError(`SVG style 属性 ${prop} 值不受支持；请改用表现属性重新导出 SVG`)
    }
  }
}

/** Parse a bounded SVG `<style>` stylesheet supporting class, tag, ID, and
 * simple compound/descendant selectors (`.cls-1`, `rect`, `#hero`, `path.cls-1`).
 * Rejects universal/sibling/pseudo selectors, at-rules, `!important`, external
 * URLs, and non-allowlisted properties fail-closed without mutating `target`. */
export function parseSvgStylesheet(css: string, target: SvgStylesheet = createSvgStylesheet(), ignoredHints?: Set<string>): SvgStylesheet {
  const nextTotalBytes = target.totalBytes + utf8ByteCount(css)
  if (nextTotalBytes > MAX_SVG_STYLE_BYTES) {
    throw localizedRuntimeError('SVG style 样式表超过 256 KiB 上限；请改用表现属性重新导出 SVG')
  }
  const stripped = stripCssComments(css).trim()
  if (!stripped) {
    target.totalBytes = nextTotalBytes
    return target
  }
  const unquoted = stripCssQuotedStrings(stripped)
  if (/@|!important\b|expression\s*\(/i.test(unquoted) || hasUnsupportedCssUrl(stripped)) {
    throw localizedRuntimeError('SVG style 包含暂不支持的 CSS 规则或外部引用；请改用表现属性重新导出 SVG')
  }
  let cursor = 0
  let nextTotalRules = target.totalRules
  const pendingRules: SvgStyleRule[] = []
  const pendingHints = ignoredHints ? new Set<string>() : undefined
  const ruleRe = /([^{}]+)\{([^{}]*)\}/gy
  while (cursor < stripped.length) {
    while (cursor < stripped.length && /\s/.test(stripped[cursor])) cursor++
    if (cursor >= stripped.length) break
    ruleRe.lastIndex = cursor
    const match = ruleRe.exec(stripped)
    if (!match) {
      throw localizedRuntimeError('SVG style 语法不受支持；请改用表现属性重新导出 SVG')
    }
    cursor = ruleRe.lastIndex
    const rawSelectors = match[1].split(',').map(s => s.trim())
    if (!rawSelectors.length || rawSelectors.some(sel => !sel)) {
      throw localizedRuntimeError('SVG style 仅支持简单标签、类、ID 及后代选择器（如 rect、.cls-1、#hero、svg path）；请改用表现属性重新导出 SVG')
    }
    const parsedSelectors = rawSelectors.map(parseSelectorChain)
    if (parsedSelectors.some(sel => sel === null)) {
      throw localizedRuntimeError('SVG style 仅支持简单标签、类、ID 及后代选择器（如 rect、.cls-1、#hero、svg path）；请改用表现属性重新导出 SVG')
    }
    const decls: SvgStyle = {}
    for (const part of splitCssDeclarations(match[2])) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const colon = trimmed.indexOf(':')
      if (colon <= 0) {
        throw localizedRuntimeError('SVG style 声明语法无效；请改用表现属性重新导出 SVG')
      }
      const prop = trimmed.slice(0, colon).trim().toLowerCase()
      const value = trimmed.slice(colon + 1).trim()
      if (pendingHints && isValidRenderingHint(prop, value)) { pendingHints.add(prop); continue }
      validateStylesheetDeclaration(prop, value)
      decls[prop] = value
    }
    for (const parsed of parsedSelectors as Array<{ subject: SvgSimpleSelector; ancestors: SvgAncestorStep[]; specificity: number }>) {
      if (++nextTotalRules > MAX_SVG_STYLE_RULES) {
        throw localizedRuntimeError('SVG style 规则数量超过 2048 上限；请改用表现属性重新导出 SVG')
      }
      pendingRules.push({
        tag: parsed.subject.tag,
        id: parsed.subject.id,
        classes: parsed.subject.classes,
        ...(parsed.ancestors.length ? { ancestors: parsed.ancestors } : {}),
        specificity: parsed.specificity,
        order: target.rules.length + pendingRules.length,
        declarations: decls,
      })
    }
  }
  if (!pendingRules.length) {
    throw localizedRuntimeError('SVG style 未包含可应用的样式规则；请改用表现属性重新导出 SVG')
  }
  target.totalBytes = nextTotalBytes
  target.totalRules = nextTotalRules
  for (const rule of pendingRules) {
    target.rules.push(rule)
    if (rule.id !== undefined) {
      const list = target.byId.get(rule.id)
      if (list) list.push(rule)
      else target.byId.set(rule.id, [rule])
    } else if (rule.classes.length > 0) {
      const key = rule.classes[0]
      const list = target.byClass.get(key)
      if (list) list.push(rule)
      else target.byClass.set(key, [rule])
    } else if (rule.tag !== undefined) {
      const list = target.byTag.get(rule.tag)
      if (list) list.push(rule)
      else target.byTag.set(rule.tag, [rule])
    }
  }
  if (ignoredHints && pendingHints) {
    for (const hint of pendingHints) ignoredHints.add(hint)
  }
  return target
}

function isStylesheet(value: SvgStylesheet | ReadonlyMap<string, SvgStyle> | undefined): value is SvgStylesheet {
  return !!value && !(value instanceof Map) && 'rules' in value
}

function resolveStylesheetProps(
  element: SvgAttributes,
  styles?: SvgStylesheet | ReadonlyMap<string, SvgStyle>,
): SvgStyle {
  const resolved: SvgStyle = {}
  if (!styles) return resolved
  const rawClasses = (element.getAttribute('class') || '').trim()
  const classList = rawClasses ? rawClasses.split(/\s+/) : []
  if (!isStylesheet(styles)) {
    if (!styles.size || !classList.length) return resolved
    for (const cls of classList) {
      const matched = styles.get(cls)
      if (matched) Object.assign(resolved, matched)
    }
    return resolved
  }
  if (!styles.rules.length) return resolved
  const tag = element.localName?.toLowerCase()
  const id = element.getAttribute('id') || undefined
  const classSet = classList.length ? new Set(classList) : undefined
  const candidates: SvgStyleRule[] = []
  const seen = new Set<SvgStyleRule>()
  const collect = (list: SvgStyleRule[] | undefined) => {
    if (!list) return
    for (const rule of list) {
      if (seen.has(rule)) continue
      if (rule.tag !== undefined && rule.tag !== tag) continue
      if (rule.id !== undefined && rule.id !== id) continue
      if (rule.classes.length > 0 && (!classSet || rule.classes.some(cls => !classSet.has(cls)))) continue
      if (rule.ancestors?.length && !matchesAncestorChain(element, rule.ancestors)) continue
      seen.add(rule)
      candidates.push(rule)
    }
  }
  if (tag) collect(styles.byTag.get(tag))
  if (classSet) for (const cls of classSet) collect(styles.byClass.get(cls))
  if (id) collect(styles.byId.get(id))
  if (!candidates.length) return resolved
  candidates.sort((a, b) => a.specificity - b.specificity || a.order - b.order)
  for (const rule of candidates) Object.assign(resolved, rule.declarations)
  return resolved
}

function parseInlineStyle(raw: string): SvgStyle {
  const inline: SvgStyle = {}
  const important = new Set<string>()
  for (const declaration of splitCssDeclarations(raw)) {
    const at = declaration.indexOf(':')
    if (at <= 0) continue
    const prop = declaration.slice(0, at).trim().toLowerCase()
    if (!prop) continue
    const rawValue = declaration.slice(at + 1).trim()
    const isImportant = /\s*!\s*important\s*$/i.test(rawValue)
    const value = isImportant ? rawValue.replace(/\s*!\s*important\s*$/i, '').trim() : rawValue
    if (!value) continue
    if (!isImportant && important.has(prop)) continue
    if (isImportant) important.add(prop)
    inline[prop] = value
  }
  return inline
}

function resolveInheritedCompositingProp(
  element: SvgAttributes,
  prop: 'display' | 'mix-blend-mode',
  ownValue: string,
  inherited: SvgStyle,
  classStyles: SvgStylesheet | ReadonlyMap<string, SvgStyle> | undefined,
  explicitParent?: string,
): string {
  if (ownValue !== 'inherit') return ownValue
  const normalizedExplicit = explicitParent?.trim().toLowerCase()
  if (normalizedExplicit && normalizedExplicit !== 'inherit') return normalizedExplicit
  const fromInherited = inherited[prop]?.trim().toLowerCase()
  if (fromInherited && fromInherited !== 'inherit') return fromInherited
  let cur: SvgAttributes | null | undefined = element.parentElement
  let steps = 0
  while (cur && ++steps <= 64) {
    const parentInline = parseInlineStyle(cur.getAttribute('style') || '')
    const parentSheet = resolveStylesheetProps(cur, classStyles)
    const candidate = (parentInline[prop] || parentSheet[prop] || cur.getAttribute(prop) || '').trim().toLowerCase()
    if (candidate && candidate !== 'inherit') return candidate
    cur = cur.parentElement
  }
  return ''
}

function resolveInheritedOpacity(
  element: SvgAttributes,
  classStyles: SvgStylesheet | ReadonlyMap<string, SvgStyle> | undefined,
  explicitParentOpacity?: number,
): number {
  if (explicitParentOpacity !== undefined) return explicitParentOpacity
  let cur: SvgAttributes | null | undefined = element.parentElement
  let steps = 0
  while (cur && ++steps <= 64) {
    const parentInline = parseInlineStyle(cur.getAttribute('style') || '')
    const parentSheet = resolveStylesheetProps(cur, classStyles)
    const candidate = (parentInline.opacity || parentSheet.opacity || cur.getAttribute('opacity') || '').trim()
    if (candidate && candidate.toLowerCase() !== 'inherit') {
      return svgFraction(candidate, 'opacity')
    }
    cur = cur.parentElement
  }
  return 1
}

/** Presentation attributes inherit; opacity/display belong to one compositing node. */
export function svgPresentation(
  element: SvgAttributes,
  inherited: SvgStyle = {},
  classStyles?: SvgStylesheet | ReadonlyMap<string, SvgStyle>,
  parentOpacity?: number,
  parentDisplay?: string,
  parentMixBlendMode?: string,
) {
  const inline = parseInlineStyle(element.getAttribute('style') || '')
  const fromStylesheet = resolveStylesheetProps(element, classStyles)
  const style = { ...inherited }
  for (const property of inheritedProperties) {
    const value = inline[property] || fromStylesheet[property] || element.getAttribute(property)
    if (value && value.trim().toLowerCase() !== 'inherit') style[property] = value
  }
  const rawOpacity = (inline.opacity || fromStylesheet.opacity || element.getAttribute('opacity') || '').trim()
  const opacity = !rawOpacity
    ? 1
    : rawOpacity.toLowerCase() === 'inherit'
      ? resolveInheritedOpacity(element, classStyles, parentOpacity)
      : svgFraction(rawOpacity, 'opacity')
  const rawDisplay = (inline.display || fromStylesheet.display || element.getAttribute('display') || '').trim().toLowerCase()
  const rawMixBlendMode = (inline['mix-blend-mode'] || fromStylesheet['mix-blend-mode'] || element.getAttribute('mix-blend-mode') || '').trim().toLowerCase()
  return {
    style,
    inline,
    fromStylesheet,
    opacity,
    display: resolveInheritedCompositingProp(element, 'display', rawDisplay, inherited, classStyles, parentDisplay),
    mixBlendMode: resolveInheritedCompositingProp(element, 'mix-blend-mode', rawMixBlendMode, inherited, classStyles, parentMixBlendMode),
  }
}

/** Resolve at the painted node so a descendant's color can override currentColor. */
export function svgPaintValue(value: string, style: SvgStyle) {
  return value.trim().toLowerCase() === 'currentcolor' ? style.color || '#000000' : value
}

export function svgRootPresentation(
  root: SvgAttributes,
  classStyles?: SvgStylesheet | ReadonlyMap<string, SvgStyle>,
) {
  const presentation = svgPresentation(root, { fill: '#000000' }, classStyles)
  for (const property of ['transform', 'filter', 'mask', 'clip-path', 'mix-blend-mode']) {
    const value = presentation.inline[property] || presentation.fromStylesheet[property] || root.getAttribute(property)
    let normalized = value?.trim().toLowerCase()
    if (normalized === 'inherit') {
      let inheritedValue = ''
      let cur: SvgAttributes | null | undefined = root.parentElement
      let steps = 0
      while (cur && ++steps <= 64) {
        const parentInline = parseInlineStyle(cur.getAttribute('style') || '')
        const parentSheet = resolveStylesheetProps(cur, classStyles)
        const candidate = (parentInline[property] || parentSheet[property] || cur.getAttribute(property) || '').trim().toLowerCase()
        if (candidate && candidate !== 'inherit') {
          inheritedValue = candidate
          break
        }
        cur = cur.parentElement
      }
      normalized = inheritedValue
    }
    if (normalized && normalized !== 'none' && !(property === 'mix-blend-mode' && normalized === 'normal')) {
      throw localizedRuntimeError(`SVG 根元素 ${property} 暂不支持无损导入，请先展开；原文件未修改`)
    }
  }
  if (!Number.isFinite(presentation.opacity) || presentation.opacity < 0 || presentation.opacity > 1) {
    throw localizedRuntimeError('SVG 根元素 opacity 必须为 0–1')
  }
  return presentation
}

