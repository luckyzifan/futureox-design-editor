import { svgFraction } from './svg-values.ts'

type SvgAttributes = { getAttribute(name: string): string | null; localName?: string }
export type SvgStyle = Record<string, string>

export type SvgStyleRule = {
  readonly tag?: string
  readonly id?: string
  readonly classes: readonly string[]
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
const LOCAL_URL_OR_NONE_PROPS = new Set(['clip-path', 'mask', 'filter', 'marker', 'marker-start', 'marker-mid', 'marker-end'])
const MAX_SVG_STYLE_BYTES = 256 * 1024
const MAX_SVG_STYLE_RULES = 2048
const SIMPLE_SELECTOR_TOKEN = /(?:^[A-Za-z][A-Za-z0-9_-]*|[.#][A-Za-z_-][A-Za-z0-9_-]*)/g

export function createSvgStylesheet(): SvgStylesheet {
  return { rules: [], byTag: new Map(), byClass: new Map(), byId: new Map(), totalBytes: 0, totalRules: 0 }
}

function parseSimpleSelector(raw: string): { tag?: string; id?: string; classes: string[]; specificity: number } | null {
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

function validateStylesheetDeclaration(prop: string, value: string): void {
  if (!allowedStylesheetProperties.has(prop) || !value) {
    throw new Error(`SVG style 属性 ${prop} 暂不支持无损导入；请在 Illustrator 中选择「样式：表现属性」重新导出`)
  }
  const lower = value.trim().toLowerCase()
  if (prop === 'isolation' && lower !== 'auto' && lower !== 'isolate' && lower !== 'inherit') {
    throw new Error(`SVG style 属性 ${prop} 值不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出`)
  }
  if (prop === 'mask-type' && lower !== 'alpha' && lower !== 'luminance' && lower !== 'inherit') {
    throw new Error(`SVG style 属性 ${prop} 值不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出`)
  }
  if (LOCAL_URL_OR_NONE_PROPS.has(prop) && lower !== 'none' && lower !== 'inherit' && !/^url\(#[^\s)]+\)$/i.test(value.trim())) {
    throw new Error(`SVG style 属性 ${prop} 仅支持本地引用或 none；请在 Illustrator 中选择「样式：表现属性」重新导出`)
  }
  if (prop === 'white-space' && !['normal', 'pre', 'nowrap', 'pre-wrap', 'pre-line', 'inherit'].includes(lower)) {
    throw new Error(`SVG style 属性 ${prop} 值不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出`)
  }
  if (prop === 'overflow' && !['visible', 'hidden', 'scroll', 'auto', 'inherit'].includes(lower)) {
    throw new Error(`SVG style 属性 ${prop} 值不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出`)
  }
  if (prop === 'vector-effect' && !['none', 'non-scaling-stroke', 'inherit'].includes(lower)) {
    throw new Error(`SVG style 属性 ${prop} 值不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出`)
  }
  if (prop === 'paint-order' && lower !== 'normal' && lower !== 'inherit') {
    const tokens = lower.split(/\s+/).filter(Boolean)
    const validTokens = new Set(['fill', 'stroke', 'markers'])
    if (!tokens.length || tokens.length > 3 || new Set(tokens).size !== tokens.length || tokens.some(t => !validTokens.has(t))) {
      throw new Error(`SVG style 属性 ${prop} 值不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出`)
    }
  }
}

/** Parse a bounded Illustrator/web SVG `<style>` stylesheet supporting class,
 * tag, ID, and simple compound selectors (`.cls-1`, `rect`, `#hero`, `path.cls-1`).
 * Rejects empty sheets, universal/combinator selectors, at-rules, `!important`,
 * external URLs, and non-allowlisted properties fail-closed. */
export function parseSvgStylesheet(css: string, target: SvgStylesheet = createSvgStylesheet(), ignoredHints?: Set<string>): SvgStylesheet {
  target.totalBytes += css.length
  if (target.totalBytes > MAX_SVG_STYLE_BYTES) {
    throw new Error('SVG style 样式表超过 256 KiB 上限；请在 Illustrator 中以「表现属性」重新导出')
  }
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '').trim()
  if (!stripped) {
    return target
  }
  if (/@|!important\b|expression\s*\(|url\s*\(\s*['"]?(?!#)/i.test(stripped)) {
    throw new Error('SVG style 包含暂不支持的 CSS 规则或外部引用；请在 Illustrator 中选择「样式：表现属性」重新导出')
  }
  let cursor = 0
  let addedRules = 0
  const ruleRe = /([^{}]+)\{([^{}]*)\}/gy
  while (cursor < stripped.length) {
    while (cursor < stripped.length && /\s/.test(stripped[cursor])) cursor++
    if (cursor >= stripped.length) break
    ruleRe.lastIndex = cursor
    const match = ruleRe.exec(stripped)
    if (!match) {
      throw new Error('SVG style 语法不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出')
    }
    if (++target.totalRules > MAX_SVG_STYLE_RULES) {
      throw new Error('SVG style 规则数量超过 2048 上限；请在 Illustrator 中选择「样式：表现属性」重新导出')
    }
    cursor = ruleRe.lastIndex
    const rawSelectors = match[1].split(',').map(s => s.trim()).filter(Boolean)
    const parsedSelectors = rawSelectors.map(parseSimpleSelector)
    if (!rawSelectors.length || parsedSelectors.some(sel => sel === null)) {
      throw new Error('SVG style 仅支持简单标签、类或 ID 选择器（如 rect、.cls-1、#hero）；请在 Illustrator 中选择「样式：表现属性」重新导出')
    }
    const decls: SvgStyle = {}
    for (const part of match[2].split(';')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const colon = trimmed.indexOf(':')
      if (colon <= 0) {
        throw new Error('SVG style 声明语法无效；请在 Illustrator 中选择「样式：表现属性」重新导出')
      }
      const prop = trimmed.slice(0, colon).trim().toLowerCase()
      const value = trimmed.slice(colon + 1).trim()
      if (ignoredHints && renderingHintValues.get(prop)?.has(value.toLowerCase())) { ignoredHints.add(prop); continue }
      validateStylesheetDeclaration(prop, value)
      decls[prop] = value
    }
    for (const selector of parsedSelectors as Array<{ tag?: string; id?: string; classes: string[]; specificity: number }>) {
      const rule: SvgStyleRule = {
        tag: selector.tag,
        id: selector.id,
        classes: selector.classes,
        specificity: selector.specificity,
        order: target.rules.length,
        declarations: decls,
      }
      target.rules.push(rule)
      addedRules++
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
  }
  if (!addedRules) {
    throw new Error('SVG style 未包含可应用的样式规则；请在 Illustrator 中选择「样式：表现属性」重新导出')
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

/** Presentation attributes inherit; opacity/display belong to one compositing node. */
export function svgPresentation(
  element: SvgAttributes,
  inherited: SvgStyle = {},
  classStyles?: SvgStylesheet | ReadonlyMap<string, SvgStyle>,
  parentOpacity = 1,
) {
  const inline = Object.fromEntries((element.getAttribute('style') || '').split(';').flatMap(declaration => {
    const at = declaration.indexOf(':')
    if (at < 0) return []
    return [[declaration.slice(0, at).trim().toLowerCase(), declaration.slice(at + 1).trim()]]
  }))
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
      ? parentOpacity
      : svgFraction(rawOpacity, 'opacity')
  return {
    style,
    inline,
    fromStylesheet,
    opacity,
    display: (inline.display || fromStylesheet.display || element.getAttribute('display') || '').trim().toLowerCase(),
    mixBlendMode: (inline['mix-blend-mode'] || fromStylesheet['mix-blend-mode'] || element.getAttribute('mix-blend-mode') || '').trim().toLowerCase(),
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
    const normalized = value?.trim().toLowerCase()
    if (normalized && normalized !== 'none' && !(property === 'mix-blend-mode' && normalized === 'normal')) {
      throw new Error(`SVG 根元素 ${property} 暂不支持无损导入，请先展开；原文件未修改`)
    }
  }
  if (!Number.isFinite(presentation.opacity) || presentation.opacity < 0 || presentation.opacity > 1) {
    throw new Error('SVG 根元素 opacity 必须为 0–1')
  }
  return presentation
}

