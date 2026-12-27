import { readSvgEmbeddedFonts, EMBEDDED_FONT_WARNING } from './svg-font-embedding'
import { readEditableSvgText, EDITABLE_TEXT_WARNING } from './svg-editable-text'
import { graphemeBoundarySet } from './intl-text'
import { localizedRuntimeError } from './runtime-error-i18n'
import { documentCapacity } from './document-capacity'
import { resourceLimits } from './resource-budget'
import { validTextLinkUrl } from './safe-url'
import {
  blank,
  GRADIENT_SPREAD_SCHEMA,
  INDIVIDUAL_STROKE_SCHEMA,
  TEXT_BASELINE_OFFSET_SCHEMA,
  hasSchema20Features,
  hasSchema21Features,
  hasSchema38Features,
  hasSchema42Features,
  hasSchema43Features,
  hasStrokeMarkers,
  node,
  paint,
  schema37Node,
  stroke,
  identity,
  uid,
  defaultTextStyle,
  type Blend,
  type Bounds,
  type DesignDocument,
  type DesignNode,
  type Effect,
  type Matrix,
  type Network,
  type Paint,
  type Stroke,
  type StrokeMarker,
  type TextRun,
} from './model'
import { emptySystem } from './design-system'
import { apply, bounds, boxPoints, inverse, multiply, translate, rotate, unionBounds } from './geometry'
import { geometry_bounds_json, VectorEngine } from './generated/design-kernel/design_kernel'
import {
  createSvgStylesheet,
  parseSvgStylesheet,
  svgPaintValue,
  svgPresentation,
  svgRootPresentation,
  type SvgStyle,
} from './svg-presentation'
import { parseSvgViewBox, svgViewportTransform } from './import-svg-viewport'
import { networkFromCommands, parseSvgPathCommands } from './path-network'
import { svgLength, svgNumber, svgNumberList, svgFraction, svgStrokeDasharray, type SvgLengthContext } from './svg-values'
import { assignSvgProfile, svgColorWithAlphaParser, svgStopOpacity } from './svg-color'
import { svgGradientParser } from './svg-gradient'
import {
  collapseSvgWrappers,
  collapseTextChunkWhitespace,
  ellipseSubpath,
  estimateSvgTextWidth,
  hasOpenFillableSubpath,
  hasValidEmbeddedRasterHeader,
  isInternalFutureoxSvgWrapper,
  isSvgItalic,
  parseSvgFontFamily,
  parseSvgFontWeight,
  parseSvgLetterSpacing,
  parseSvgMarkerOrient,
  parseSvgPaintOrder,
  parseSvgPathSubpaths,
  parseSvgTextAnchor,
  parseSvgTextDecoration,
  rectSubpath,
  singleSubpathToNetwork,
  subpathArcLength,
  subpathsFromCommands,
  subpathsToVectorGeometry,
  svgPathMarkerPlacements,
  svgShadowOffsetForCtm,
  transformSubpaths,
  uniformScaleOf,
  type SvgSubpath,
} from './svg-import-helpers'
const SVG_FILTER_PRIMITIVES = new Set([
  'feDropShadow', 'feGaussianBlur', 'feOffset', 'feFlood', 'feColorMatrix',
  'feComposite', 'feMerge', 'feBlend', 'feMorphology', 'feComponentTransfer',
])
export { pathNetwork } from './path-network'
export type UnsupportedFeatureDiagnostic = {
  code: 'unsupported_feature'
  feature: 'figma_code_layer' | 'figma_shader_fill'
  count: number
}
export type ImportedDesign = {
  document: DesignDocument
  warnings: string[]
  droppedOccurrences?: number
  diagnostics?: UnsupportedFeatureDiagnostic[]
}

const SVG_BLEND_MODES = new Set<Blend>([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
])

function isSvgNone(value: string | undefined | null): boolean {
  return (value || '').trim().toLowerCase() === 'none'
}

const SVG_XLINK_NS = 'http://www.w3.org/1999/xlink'
const SVG_ANCHOR_LINK_UNSAFE = 'SVG 链接地址不安全或不支持'

function isSvgHrefAttribute(attribute: Attr): boolean {
  return attribute.name === 'href' || attribute.name === 'xlink:href' || attribute.localName === 'href'
}

function isWellFormedSvgLink(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false
    }
  }
  return true
}

/** Validate an SVG `<a>` link target. Only explicit http(s)/mailto links are
 * representable on text runs; local/relative anchors keep their artwork but
 * drop the unsupported target. Active or malformed URL schemes fail closed. */
function normalizeSvgAnchorLink(raw: string): string | undefined {
  const value = raw.trim()
  if (!value) return undefined
  if (value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value) || !isWellFormedSvgLink(value)) {
    throw new Error(SVG_ANCHOR_LINK_UNSAFE)
  }
  const lower = value.toLowerCase()
  if (lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('mailto:')) {
    const colon = value.indexOf(':')
    const normalized = value.slice(0, colon).toLowerCase() + value.slice(colon)
    if (!validTextLinkUrl(normalized)) throw new Error(SVG_ANCHOR_LINK_UNSAFE)
    return normalized
  }
  if (value.startsWith('#')) return undefined
  const delimiter = value.search(/[/?#]/)
  const prefix = delimiter < 0 ? value : value.slice(0, delimiter)
  if (!prefix.includes(':')) return undefined
  throw new Error(SVG_ANCHOR_LINK_UNSAFE)
}

/** Validate every href/xlink:href on an `<a>` element and return its effective
 * supported target (plain href takes precedence over xlink:href). */
function svgAnchorLink(el: Element): string | undefined {
  let plainSeen = false
  let plainLink: string | undefined
  let xlinkLink: string | undefined
  for (const attribute of Array.from(el.attributes)) {
    if (!isSvgHrefAttribute(attribute)) continue
    const normalized = normalizeSvgAnchorLink(attribute.value)
    const plain = attribute.name === 'href' || (attribute.localName === 'href' && !attribute.prefix)
    if (plain) {
      plainSeen = true
      plainLink = normalized
    } else if (attribute.name === 'xlink:href' || attribute.prefix === 'xlink' || attribute.namespaceURI === SVG_XLINK_NS) {
      if (xlinkLink === undefined) xlinkLink = normalized
    }
  }
  if (plainSeen) return plainLink
  return xlinkLink
}

const FONT_SIZE_KEYWORDS: Readonly<Record<string, number>> = {
  'xx-small': 9,
  'x-small': 10,
  small: 13,
  medium: 16,
  large: 18,
  'x-large': 24,
  'xx-large': 32,
}

function parseSvgFontSize(raw: string | undefined, parentFontSize: number, rootFontSize: number): number {
  const trimmed = (raw || '').trim()
  if (!trimmed || trimmed.toLowerCase() === 'inherit') return parentFontSize
  const lower = trimmed.toLowerCase()
  if (Object.hasOwn(FONT_SIZE_KEYWORDS, lower)) return FONT_SIZE_KEYWORDS[lower]
  if (lower === 'smaller') return Math.min(4096, Math.max(1, parentFontSize / 1.2))
  if (lower === 'larger') return Math.min(4096, Math.max(1, parentFontSize * 1.2))
  try {
    const parsed = svgLength(trimmed, 'font-size', {
      percentBase: parentFontSize,
      emBase: parentFontSize,
      remBase: rootFontSize,
    })
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(4096, Math.max(1, parsed)) : parentFontSize
  } catch {
    return parentFontSize
  }
}

function ownDeclaredProperty(
  pres: { inline: SvgStyle; fromStylesheet: SvgStyle },
  el: Element,
  name: string,
): string | undefined {
  const value = pres.inline[name] || pres.fromStylesheet[name] || el.getAttribute(name)
  return value && value.trim().toLowerCase() !== 'inherit' ? value : undefined
}

function parseSvgCoordFirst(el: Element, key: string, context?: SvgLengthContext): number | undefined {
  const value = el.getAttribute(key)
  if (value === null || !value.trim()) return undefined
  const first = value.trim().split(/[\s,]+/)[0]
  return first ? svgLength(first, key, context) : undefined
}

function futureoxBuiltinMarker(markerEl: Element): StrokeMarker | null {
  const match = /^fx-marker-(arrow|triangle|reversed-triangle|circle|diamond|square|bar)$/.exec(markerEl.getAttribute('id') || '')
  return match ? (match[1] as StrokeMarker) : null
}

function graphemeBoundaries(text: string): Set<number> {
  return graphemeBoundarySet(text)
}
const SVG_COORD_LIMIT = 1e7
const withinSvgCoordLimit = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= SVG_COORD_LIMIT

const transformArities: Record<string, number[]> = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] }
export function svgTransform(value: string): Matrix {
  let result = identity(),
    end = 0, count = 0
  const source = value.trim(), operation = /([a-zA-Z]+)\s*\(([^()]*)\)/y
  const leading = /\s*/y, spaced = /\s*(?:,\s*)?/y
  while (end < source.length) {
    const separator = end ? spaced : leading
    separator.lastIndex = end
    const sepMatch = separator.exec(source)
    if (sepMatch) end += sepMatch[0].length
    operation.lastIndex = end
    const match = operation.exec(source)
    if (!match) throw new Error('SVG 变换语法无效')
    if (++count > 20000) throw new Error('SVG 变换超过 20000 项')
    end = operation.lastIndex
    const a = svgNumberList(match[2], '变换', true)
    if (Object.hasOwn(transformArities, match[1]) && !transformArities[match[1]].includes(a.length))
      throw new Error(`SVG ${match[1]} 参数数量无效`)
    let m: Matrix
    switch (match[1]) {
      case 'matrix':
        if (a.length !== 6) throw new Error('SVG matrix 需要六个参数')
        m = a as Matrix
        break
      case 'translate':
        m = translate(a[0], a[1] || 0)
        break
      case 'scale':
        m = [a[0], 0, 0, a[1] ?? a[0], 0, 0]
        break
      case 'rotate':
        m = multiply(
          multiply(translate(a[1] || 0, a[2] || 0), rotate(a[0])),
          translate(-(a[1] || 0), -(a[2] || 0)),
        )
        break
      case 'skewX': {
        const shear = Math.tan((a[0] * Math.PI) / 180)
        if (!withinSvgCoordLimit(shear)) throw localizedRuntimeError('SVG 变换超出有限数值范围')
        m = [1, 0, shear, 1, 0, 0]
        break
      }
      case 'skewY': {
        const shear = Math.tan((a[0] * Math.PI) / 180)
        if (!withinSvgCoordLimit(shear)) throw localizedRuntimeError('SVG 变换超出有限数值范围')
        m = [1, shear, 0, 1, 0, 0]
        break
      }
      default:
        throw new Error(`不支持的 SVG 变换 ${match[1]}`)
    }
    result = multiply(result, m)
    if (!result.every(Number.isFinite)) throw localizedRuntimeError('SVG 变换超出有限数值范围')
  }
  if (!result.every(withinSvgCoordLimit)) throw localizedRuntimeError('SVG 变换超出有限数值范围')
  return result
}
export type SvgXmlParser = (source: string) => { xml: Document; xmlError: boolean }

const SAFE_SVG_DOCTYPE_RE =
  /^<!DOCTYPE\s+svg(?:\s+(?:PUBLIC\s+(?:"[^"<>\[\]]*"|'[^'<>\[\]]*')\s+(?:"[^"<>\[\]]*"|'[^'<>\[\]]*')|SYSTEM\s+(?:"[^"<>\[\]]*"|'[^'<>\[\]]*')))?\s*>$/i

function stripSafeSvgDoctype(source: string): string {
  // Inspect only the XML prolog before the root element (outside XML comments)
  // so comments or <text> bodies mentioning "<!ENTITY" are allowed while DTD
  // internal subsets and entity declarations fail closed (#7675).
  let i = 0, out = '', sawDoctype = false
  const len = source.length
  const skipWs = () => {
    const start = i
    while (i < len && /\s/.test(source[i])) i++
    out += source.slice(start, i)
  }
  skipWs()
  while (i < len) {
    if (source.startsWith('<?', i)) {
      const end = source.indexOf('?>', i + 2)
      if (end < 0) throw localizedRuntimeError('SVG 大小或声明不受支持')
      out += source.slice(i, end + 2)
      i = end + 2
      skipWs()
    } else if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4)
      if (end < 0) throw localizedRuntimeError('SVG 大小或声明不受支持')
      out += source.slice(i, end + 3)
      i = end + 3
      skipWs()
    } else if (/^<!DOCTYPE\b/i.test(source.slice(i, i + 12))) {
      const gt = source.indexOf('>', i)
      if (sawDoctype || gt < 0 || !SAFE_SVG_DOCTYPE_RE.test(source.slice(i, gt + 1))) {
        throw localizedRuntimeError('SVG 大小或声明不受支持')
      }
      sawDoctype = true
      i = gt + 1
      skipWs()
    } else if (/^<!(?:ENTITY|ELEMENT|ATTLIST|NOTATION)\b/i.test(source.slice(i, i + 12))) {
      throw localizedRuntimeError('SVG 大小或声明不受支持')
    } else {
      break
    }
  }
  return out + source.slice(i)
}

export function importSvg(source: string, name = '导入 SVG', fonts?: DesignDocument['fonts'], budget: {sourceChars:number;fontBytes:number;strictTree?:boolean} = {sourceChars:16 * 1024 * 1024,fontBytes:4 * 1024 * 1024}, xmlParser?: SvgXmlParser): ImportedDesign {
  const svgImportLimits = resourceLimits()
  if (!Number.isSafeInteger(budget.sourceChars) || budget.sourceChars < 1 || budget.sourceChars > svgImportLimits.maxExportFileBytes || !Number.isSafeInteger(budget.fontBytes) || budget.fontBytes < 1 || budget.fontBytes > svgImportLimits.maxDocumentFontTotalBytes || (budget.sourceChars > 16 * 1024 * 1024 || budget.fontBytes > 4 * 1024 * 1024) && !budget.strictTree) throw new Error('Invalid SVG import budget')
  if (source.length > budget.sourceChars)
    throw localizedRuntimeError('SVG 大小或声明不受支持')
  source = stripSafeSvgDoctype(source)
  let xml: Document
  let xmlError = false
  try {
    if (typeof DOMParser !== 'undefined') {
      xml = new DOMParser().parseFromString(source, 'image/svg+xml')
    } else if (xmlParser) {
      const parsed = xmlParser(source)
      xml = parsed.xml
      xmlError = parsed.xmlError
    } else {
      throw localizedRuntimeError('SVG XML 格式无效，无法导入')
    }
  } catch {
    throw localizedRuntimeError('SVG XML 格式无效，无法导入')
  }
  const root = xml?.documentElement
  if (xmlError || !root || xml.getElementsByTagNameNS('*', 'parsererror').length)
    throw localizedRuntimeError('SVG XML 格式无效，无法导入')
  if (root.localName !== 'svg')
    throw localizedRuntimeError('文件内容不是有效的 SVG 文档')
  if (Array.from(root.attributes).some((attribute) => /^on/i.test(attribute.name)))
    throw localizedRuntimeError('SVG 事件脚本不能导入')
  // Host-owned admission: XML elements (including inline text <tspan> and
  // helper containers/defs) are a parse/traversal guard separate from the
  // produced design-layer budget. Both derive from the trusted session
  // document node capacity; inline markup may legitimately use two XML
  // elements per allowed design layer. Neither budget is caller/document set.
  const svgCapacity = documentCapacity()
  const maxDesignNodes = svgCapacity.nodeCount
  const maxXmlElements = maxDesignNodes * 2
  const descendants = root.getElementsByTagName('*')
  const xmlElementCount = descendants.length + 1
  if (xmlElementCount > maxXmlElements)
    throw new Error(`SVG 节点或层级超限：XML 元素数 ${xmlElementCount} 超过上限 ${maxXmlElements}`)
  if (budget.strictTree) {
    const pending: Array<{element:Element;depth:number}> = [{element:root,depth:0}]; let count=0
    const supportedStyle = new Set([
      'fill','fill-opacity','fill-rule','clip-rule','stroke','stroke-width','stroke-opacity',
      'stroke-linecap','stroke-linejoin','stroke-miterlimit','stroke-dasharray','stroke-dashoffset',
      'font-size','font-family','font-weight','font-style','letter-spacing','text-anchor','text-decoration',
      'dominant-baseline','marker','marker-start','marker-mid','marker-end','paint-order',
      'clip-path','mask','filter','stop-color','stop-opacity','flood-color','flood-opacity','vector-effect','overflow',
      'visibility','color','opacity','display',
    ])
    while (pending.length) {
      const {element,depth}=pending.pop()!
      if (depth > 64) throw new Error(`SVG artifact node/depth budget exceeded: depth ${depth} limit 64`)
      if (++count > maxXmlElements) throw new Error(`SVG artifact node/depth budget exceeded: element count ${count} limit ${maxXmlElements}`)
      if (element.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('SVG artifact namespace is unsupported')
      for (const declaration of (element.getAttribute('style')||'').split(';').filter(Boolean)) {
        const colon=declaration.indexOf(':'), property=declaration.slice(0,colon).trim().toLowerCase(), value=declaration.slice(colon+1).trim()
        const lowerValue = value.toLowerCase()
        if (colon<1 || !supportedStyle.has(property) &&
            !(property==='mix-blend-mode' && (lowerValue==='normal' || SVG_BLEND_MODES.has(lowerValue as Blend))) &&
            !(property==='white-space' && ['normal','pre'].includes(lowerValue)) &&
            !(property==='mask-type' && ['alpha','luminance'].includes(lowerValue)) &&
            !(property==='isolation' && ['auto','isolate'].includes(lowerValue))) {
          throw new Error('Unsupported SVG artifact inline style')
        }
      }
      if (element.localName === 'a') svgAnchorLink(element)
      for (const attribute of Array.from(element.attributes)) {
        const hrefAttribute = isSvgHrefAttribute(attribute)
        if (hrefAttribute && element.localName !== 'a') {
          const compactAttr = attribute.value.trim().replace(/\s+/g, '')
          if (!compactAttr.startsWith('#') && !/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(compactAttr)) {
            throw new Error('SVG artifact external URL is forbidden')
          }
        }
        if (!(hrefAttribute && element.localName === 'a') && /url\(/i.test(attribute.value) && !/^url\(#[^\s)]+\)$/.test(attribute.value.trim()) && attribute.name !== 'data-text-model') throw new Error('SVG artifact external or complex URL is forbidden')
      }
      for (let child = element.firstElementChild; child; child = child.nextElementSibling) pending.push({element:child,depth:depth+1})
    }
  }
  // Definitions are not painted during traversal, but must not conceal scripts.
  const forbiddenTags = budget.strictTree
    ? ['script','foreignObject','animate','animateTransform','set']
    : ['script','animate','animateTransform','set']
  const internalEditIds = new Set<string>()
  for (let index = 0, count = descendants.length; index < count; index++) {
    // Indexed access avoids resolving the named property "item" against
    // every element for each iteration of a live HTMLCollection.
    const element = descendants[index]
    if (forbiddenTags.includes(element.localName) || Array.from(element.attributes).some(a => /^on/i.test(a.name))) throw new Error('SVG 动态或活动内容不能导入')
    if (element.localName === 'a') svgAnchorLink(element)
    const editNode = element.getAttribute('data-edit-node')
    if (editNode) internalEditIds.add(editNode)
  }
  const collapsibleWrappers = new Set<string>()
  const namedInternalUseWrappers = new Set<string>()
  let inClipPath = false
  const withClipPath = <T>(active: boolean, fn: () => T): T => {
    const prev = inClipPath
    inClipPath = active
    try {
      return fn()
    } finally {
      inClipPath = prev
    }
  }
  const doc = blank(name),
    warnings = new Set<string>()
  let designNodeCount = 0
  const storeNode = (designNode: DesignNode) => {
    if (++designNodeCount > maxDesignNodes)
      throw new Error(`SVG 节点或层级超限：设计图层数 ${designNodeCount} 超过本次会话容量上限 ${maxDesignNodes}`)
    if (!withinSvgCoordLimit(designNode.width) || !withinSvgCoordLimit(designNode.height) || !designNode.transform.every(withinSvgCoordLimit)) {
      throw localizedRuntimeError('SVG 变换超出有限数值范围')
    }
    doc.nodes[designNode.id] = designNode
  }
  fonts = readSvgEmbeddedFonts(root, fonts, budget.fontBytes, true)
  doc.fonts = fonts
  const classStyles = createSvgStylesheet(), ignoredStyleHints = budget.strictTree ? undefined : new Set<string>()
  for (const styleEl of Array.from(root.getElementsByTagNameNS('*', 'style'))) {
    if (styleEl.getAttribute('data-svg-font') === '1') continue
    if (styleEl.children.length) throw new Error('SVG style 尚不能转换为可编辑图层')
    parseSvgStylesheet(styleEl.textContent || '', classStyles, ignoredStyleHints)
  }
  if (ignoredStyleHints?.has('enable-background') && Array.from(root.getElementsByTagName('*')).some(el => ['in', 'in2'].some(key => /^Background(?:Image|Alpha)$/.test(el.getAttribute(key) || ''))))
    throw new Error('SVG enable-background 滤镜背景输入暂不支持无损导入')
  for (const hint of ignoredStyleHints ?? []) warnings.add(`SVG ${hint} 渲染提示未保留；外观可能有差异`)
  const rootPresentation = svgRootPresentation(root, classStyles)
  const rootFontSize = parseSvgFontSize(ownDeclaredProperty(rootPresentation, root, 'font-size'), 16, 16)
  const editableFontWarning = Array.from(root.getElementsByTagNameNS('*', 'style')).some(style => style.getAttribute('data-svg-font') === '1')
    ? EMBEDDED_FONT_WARNING : EDITABLE_TEXT_WARNING
  let editableText = false
  let visitedXmlElements = 0
  let imageVerifier: VectorEngine | undefined
  const verifyEmbeddedRaster = (uri: string): [number, number] => {
    imageVerifier ??= new VectorEngine()
    const info = JSON.parse(imageVerifier.image_info(uri)) as unknown
    if (!Array.isArray(info) || info.length < 2 || typeof info[0] !== 'number' || typeof info[1] !== 'number' || info[0] < 1 || info[1] < 1) {
      throw new Error('SVG 内嵌图片数据无效或已损坏')
    }
    return [info[0], info[1]]
  }
  const admitElement = (depth: number) => {
    if (depth > 64) throw new Error(`SVG 节点或层级超限：层级深度 ${depth} 超过上限 64`)
    if (++visitedXmlElements > maxXmlElements)
      throw new Error(`SVG 节点或层级超限：XML 元素访问数 ${visitedXmlElements} 超过上限 ${maxXmlElements}`)
  }
  const vb = parseSvgViewBox(root.getAttribute('viewBox'))
  const rootLength = (key: 'width' | 'height', fallback: number) => {
    const value = root.getAttribute(key)
    if (value === null || value === '') return fallback
    const parsed = svgLength(value, key, { percentBase: fallback, emBase: rootFontSize, remBase: rootFontSize })
    if (parsed < 0) throw new Error(`SVG ${key} 不能为负数`)
    return parsed
  }
  const frame = node(
    'frame',
    0,
    0,
    rootLength('width', vb ? vb[2] : 800),
    rootLength('height', vb ? vb[3] : 600),
  )
  if (frame.width <= 0 || frame.height <= 0) throw new Error('SVG 视口需要正的有限尺寸')
  let viewport = { width: vb?.[2] ?? frame.width, height: vb?.[3] ?? frame.height }
  let viewportDiagonal = Math.hypot(viewport.width, viewport.height) / Math.SQRT2
  const withViewport = <T>(next: { width: number; height: number }, fn: () => T): T => {
    const prevVp = viewport
    const prevDiag = viewportDiagonal
    viewport = next
    viewportDiagonal = Math.hypot(next.width, next.height) / Math.SQRT2
    try {
      return fn()
    } finally {
      viewport = prevVp
      viewportDiagonal = prevDiag
    }
  }
  const rootVbMatrix: Matrix = vb
    ? svgViewportTransform(vb, frame.width, frame.height, root.getAttribute('preserveAspectRatio'))
    : identity()
  let currentCtm: Matrix = rootVbMatrix
  const withCtm = <T>(next: Matrix, fn: () => T): T => {
    const prev = currentCtm
    currentCtm = next
    try {
      return fn()
    } finally {
      currentCtm = prev
    }
  }
  let currentContextPaint: { fill?: string; stroke?: string } | undefined
  const withContextPaint = <T>(ctx: { fill?: string; stroke?: string } | undefined, fn: () => T): T => {
    const prev = currentContextPaint
    currentContextPaint = ctx
    try {
      return fn()
    } finally {
      currentContextPaint = prev
    }
  }
  const resolveContextPaintValue = (raw: string, style: Record<string, string>): string => {
    const lower = raw.trim().toLowerCase()
    if (lower === 'context-stroke') return currentContextPaint?.stroke ?? 'none'
    if (lower === 'context-fill') return currentContextPaint?.fill ?? 'none'
    return svgPaintValue(raw, style)
  }
  const percentBaseFor = (key: string) => {
    if (['x', 'x1', 'x2', 'cx', 'width', 'rx', 'dx'].includes(key)) return viewport.width
    if (['y', 'y1', 'y2', 'cy', 'height', 'ry', 'dy'].includes(key)) return viewport.height
    return viewportDiagonal
  }
  const length = (el: Element, key: string, fallback = 0, emBase = rootFontSize) => {
    const value = el.getAttribute(key)
    if (value === null || value === '') return fallback
    const parsed = svgLength(value, key, {
      percentBase: percentBaseFor(key),
      emBase,
      remBase: rootFontSize,
    })
    if (['width', 'height', 'r', 'rx', 'ry'].includes(key) && parsed < 0) throw new Error(`SVG ${key} 不能为负数`)
    return parsed
  }
  const colorWithAlpha = svgColorWithAlphaParser()
  const gradient = svgGradientParser(xml, colorWithAlpha, svgTransform, classStyles, rootFontSize)
  const ref = (value: string) => {
    const m = value.trim().match(/^url\(\s*(?:'([^']+)'|"([^"]+)"|([^\s)]+))\s*\)$/)
    const raw = m && (m[1] || m[2] || m[3])
    const id = raw && raw.startsWith('#') ? raw.slice(1) : null
    const e = id ? xml.getElementById(id) : null
    if (!e) throw new Error(`缺少 SVG 引用 ${value}`)
    return e
  }
  const inheritedAncestorPresentation = (el: Element): { style: Record<string, string>; fontSize: number } => {
    const ancestors: Element[] = []
    for (let cur = el.parentElement; cur; cur = cur.parentElement) ancestors.push(cur)
    ancestors.reverse()
    let accStyle: Record<string, string> = { fill: '#000000' }
    let accFontSize = rootFontSize
    for (const anc of ancestors) {
      const p = svgPresentation(anc, accStyle, classStyles)
      accStyle = p.style
      accFontSize = parseSvgFontSize(ownDeclaredProperty(p, anc, 'font-size'), accFontSize, rootFontSize)
    }
    return { style: accStyle, fontSize: accFontSize }
  }
  const cloneGeometryNode = (source: DesignNode): DesignNode => {
    const cloned = structuredClone(source)
    cloned.id = uid()
    cloned.children = []
    cloned.transform = identity()
    cloned.opacity = 1
    cloned.blend = 'normal'
    cloned.effects = []
    cloned.visible = true
    cloned.mask = false
    delete cloned.maskType
    return cloned
  }
  const scaleDashString = (dash: string, factor: number): string => {
    if (!dash) return ''
    return dash
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(token => {
        const val = Number(token)
        if (!Number.isFinite(val)) return token
        const scaled = val * factor
        if (val === 0) return '0'
        return String(Math.max(1e-6, Math.min(1e7, scaled)))
      })
      .join(' ')
  }
  const resolveSvgFilterEffects = (filterValue: string, fallbackColor: string | undefined, filterCtm: Matrix): Effect[] => {
    const match = filterValue.trim().match(/^url\(#([^\s)]+)\)$/)
    const filterEl = match ? xml.getElementById(match[1]) : null
    if (!filterEl || filterEl.localName !== 'filter') {
      throw new Error('SVG 滤镜导入需要先展开；请在 Illustrator 中执行「对象 → 扩展外观」或导出为 PNG')
    }
    const unsupportedFilterError = () =>
      new Error('SVG 滤镜包含暂不支持的复合原语；请在 Illustrator 中执行「对象 → 扩展外观」或导出为 PNG')
    const filterPres = svgPresentation(filterEl, inheritedAncestorPresentation(filterEl).style, classStyles)
    const floodPaint = (primitive: Element) => {
      const pres = svgPresentation(primitive, filterPres.style, classStyles)
      const rawFlood = pres.style['flood-color'] || '#000000'
      const rawColor = svgPaintValue(rawFlood, pres.style.color || !fallbackColor ? pres.style : { ...pres.style, color: fallbackColor })
      return {
        color: colorWithAlpha(rawColor),
        opacity: svgFraction(pres.style['flood-opacity'] || '1', 'flood-opacity'),
      }
    }
    const parseStdDev = (el: Element, fallback?: string): number | null => {
      const rawText = el.getAttribute('stdDeviation') ?? fallback ?? ''
      const raw = rawText.trim().split(/[\s,]+/).filter(Boolean)
      const sx = raw.length ? Number(raw[0]) : NaN
      const sy = raw.length > 1 ? Number(raw[1]) : sx
      if (raw.length >= 1 && raw.length <= 2 && Number.isFinite(sx) && Number.isFinite(sy) && sx >= 0 && sy >= 0 && Math.abs(sx - sy) <= 1e-6) {
        return sx * 2
      }
      return null
    }
    const parseDropShadowPrimitive = (p: Element): Effect => {
      const dx = Number(p.getAttribute('dx') ?? '2')
      const dy = Number(p.getAttribute('dy') ?? '2')
      const radius = parseStdDev(p, '2')
      const { color: parsedFlood, opacity: floodOpacity } = floodPaint(p)
      const effectiveOpacity = parsedFlood.alpha * floodOpacity
      if (radius !== null && Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(floodOpacity) && floodOpacity >= 0 && floodOpacity <= 1) {
        const off = svgShadowOffsetForCtm(filterCtm, dx, dy)
        return { id: uid(), kind: 'shadow', visible: true, x: off.x, y: off.y, radius, spread: 0, color: parsedFlood.color, opacity: effectiveOpacity, amount: 0 }
      }
      throw unsupportedFilterError()
    }
    const parseColorMatrix = (
      p: Element,
      isStartOfChain: boolean,
    ): 'alpha-extract' | { color: string; opacity: number } | null => {
      const type = (p.getAttribute('type') || 'matrix').trim()
      if (type !== 'matrix') return null
      const nums = (p.getAttribute('values') || '').trim().split(/[\s,]+/).filter(Boolean).map(Number)
      if (nums.length !== 20 || !nums.every(Number.isFinite)) return null
      const zero = (indices: readonly number[]) => indices.every(idx => Math.abs(nums[idx]) <= 1e-6)
      if (zero([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 19]) && nums[18] > 0) {
        // Alpha extraction (Futureox `1`, Figma `127`) occurs at the start of a
        // shadow chain (before blur/offset); a post-blur `0...0 A 0` matrix is a black shadow tint.
        const input = p.getAttribute('in') || ''
        const res = p.getAttribute('result') || ''
        if (
          nums[18] > 1 ||
          input === 'SourceGraphic' ||
          (input === 'SourceAlpha' && /alpha/i.test(res)) ||
          (isStartOfChain && Math.abs(nums[18] - 1) <= 1e-6)
        ) {
          return 'alpha-extract'
        }
        if (nums[18] >= 0 && nums[18] <= 1) {
          return { color: '#000000', opacity: nums[18] }
        }
      }
      if (zero([0, 1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13, 15, 16, 17, 19])) {
        const [r, g, b, a] = [nums[4], nums[9], nums[14], nums[18]]
        if ([r, g, b, a].every(v => v >= 0 && v <= 1)) {
          const hex = '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')
          return { color: hex, opacity: a }
        }
      }
      return null
    }

    const primitives = Array.from(filterEl.children)
    if (!primitives.length) throw unsupportedFilterError()
    if (primitives.length === 1 && primitives[0].localName === 'feGaussianBlur') {
      const radius = parseStdDev(primitives[0])
      if (radius !== null) {
        return [{ id: uid(), kind: 'blur', visible: true, x: 0, y: 0, radius, spread: 0, color: '#000000', opacity: 1, amount: 0 }]
      }
      throw unsupportedFilterError()
    }
    if (primitives.every(p => p.localName === 'feDropShadow')) {
      return primitives.map(parseDropShadowPrimitive)
    }

    if (primitives.some(p => !SVG_FILTER_PRIMITIVES.has(p.localName))) {
      throw unsupportedFilterError()
    }

    type ShadowDraft = {
      dx: number
      dy: number
      radius: number
      spread: number
      color: string
      opacity: number
      inner: boolean
      hasShadowOp: boolean
      alphaResult?: string
      offsetResult?: string
    }
    const newDraft = (alphaResult?: string): ShadowDraft => ({
      dx: 0,
      dy: 0,
      radius: 0,
      spread: 0,
      color: '#000000',
      opacity: 1,
      inner: false,
      hasShadowOp: false,
      alphaResult,
    })
    const effects: Effect[] = []
    let cur: (ShadowDraft & { morphOp?: 'dilate' | 'erode'; morphRadius?: number; blend?: Effect['blend'] }) | null = null
    let sawShadow = false
    const flushShadow = () => {
      if (!cur || !cur.hasShadowOp) {
        cur = null
        return
      }
      const spread = cur.morphOp
        ? (cur.inner ? (cur.morphOp === 'erode' ? cur.morphRadius ?? 0 : -(cur.morphRadius ?? 0)) : (cur.morphOp === 'dilate' ? cur.morphRadius ?? 0 : -(cur.morphRadius ?? 0)))
        : cur.spread
      const off = svgShadowOffsetForCtm(filterCtm, cur.dx, cur.dy)
      effects.push({
        id: uid(),
        kind: cur.inner ? 'inner-shadow' : 'shadow',
        visible: true,
        x: off.x,
        y: off.y,
        radius: cur.radius,
        spread,
        color: cur.color,
        opacity: cur.opacity,
        amount: 0,
        ...(cur.blend && cur.blend !== 'normal' ? { blend: cur.blend } : {}),
      })
      sawShadow = true
      cur = null
    }

    for (let i = 0; i < primitives.length; i++) {
      const p = primitives[i]
      const pTag = p.localName
      if (pTag === 'feDropShadow') {
        flushShadow()
        effects.push(parseDropShadowPrimitive(p))
        sawShadow = true
      } else if (pTag === 'feFlood') {
        const { color: parsedFlood, opacity: floodOpacity } = floodPaint(p)
        if (!Number.isFinite(floodOpacity) || floodOpacity < 0 || floodOpacity > 1) throw unsupportedFilterError()
        const res = p.getAttribute('result') || ''
        if (floodOpacity === 0 && (res === 'BackgroundImageFix' || !cur)) {
          continue
        }
        cur ??= newDraft()
        cur.color = parsedFlood.color
        cur.opacity = parsedFlood.alpha * floodOpacity
        cur.hasShadowOp = true
      } else if (pTag === 'feColorMatrix') {
        const parsed = parseColorMatrix(p, !cur || !cur.hasShadowOp)
        if (!parsed) throw unsupportedFilterError()
        if (parsed === 'alpha-extract') {
          if (cur?.hasShadowOp) flushShadow()
          cur = newDraft(p.getAttribute('result') || undefined)
        } else {
          cur ??= newDraft()
          cur.color = parsed.color
          cur.opacity = parsed.opacity
          cur.hasShadowOp = true
        }
      } else if (pTag === 'feMorphology') {
        const op = (p.getAttribute('operator') || 'erode').trim()
        if (op !== 'dilate' && op !== 'erode') throw unsupportedFilterError()
        const raw = (p.getAttribute('radius') || '0').trim().split(/[\s,]+/).filter(Boolean)
        const rx = raw.length ? Number(raw[0]) : NaN
        const ry = raw.length > 1 ? Number(raw[1]) : rx
        if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx < 0 || Math.abs(rx - ry) > 1e-6) {
          throw unsupportedFilterError()
        }
        cur ??= newDraft()
        cur.morphOp = op
        cur.morphRadius = rx
        cur.spread = op === 'dilate' ? rx : -rx
        cur.hasShadowOp = true
      } else if (pTag === 'feOffset') {
        const dx = Number(p.getAttribute('dx') ?? '0')
        const dy = Number(p.getAttribute('dy') ?? '0')
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw unsupportedFilterError()
        cur ??= newDraft()
        cur.dx = dx
        cur.dy = dy
        cur.offsetResult = p.getAttribute('result') || undefined
        cur.hasShadowOp = true
      } else if (pTag === 'feGaussianBlur') {
        const radius = parseStdDev(p)
        if (radius === null) throw unsupportedFilterError()
        const input = p.getAttribute('in') || ''
        const blurRes = p.getAttribute('result') || ''
        const rest = primitives.slice(i + 1)
        const consumedByShadow = blurRes !== '' && rest.some(next =>
          ['feOffset', 'feComposite'].includes(next.localName) &&
          (next.getAttribute('in') === blurRes || next.getAttribute('in2') === blurRes))
        const followedByFreshShadow = rest[0]?.localName === 'feColorMatrix' || rest[0]?.localName === 'feDropShadow'
        const isStandaloneBlur =
          !cur &&
          input !== 'SourceAlpha' &&
          (!rest.some(next => ['feOffset', 'feFlood', 'feColorMatrix', 'feComposite', 'feMerge', 'feMorphology'].includes(next.localName)) ||
            (!consumedByShadow && (input === 'SourceGraphic' || followedByFreshShadow)))
        if (isStandaloneBlur) {
          effects.push({ id: uid(), kind: 'blur', visible: true, x: 0, y: 0, radius, spread: 0, color: '#000000', opacity: 1, amount: 0 })
        } else {
          cur ??= newDraft()
          cur.radius = radius
          cur.hasShadowOp = true
        }
      } else if (pTag === 'feComponentTransfer') {
        const funcs = Array.from(p.children)
        if (!funcs.length || funcs.some(f => f.localName !== 'feFuncA')) throw unsupportedFilterError()
        const funcA = funcs[0]
        if ((funcA.getAttribute('type') || 'identity') !== 'linear') throw unsupportedFilterError()
        const slope = Number(funcA.getAttribute('slope') ?? '1')
        const intercept = Number(funcA.getAttribute('intercept') ?? '0')
        if (!Number.isFinite(slope) || !Number.isFinite(intercept) || Math.abs(intercept) > 1e-6 || slope < 0 || slope > 1) {
          throw unsupportedFilterError()
        }
        cur ??= newDraft()
        cur.opacity = slope
        cur.hasShadowOp = true
      } else if (pTag === 'feComposite') {
        const op = (p.getAttribute('operator') || 'over').trim()
        if (op === 'arithmetic') {
          const k1 = Number(p.getAttribute('k1') ?? '0')
          const k2 = Number(p.getAttribute('k2') ?? '0')
          const k3 = Number(p.getAttribute('k3') ?? '0')
          const k4 = Number(p.getAttribute('k4') ?? '0')
          if (Math.abs(k1) <= 1e-6 && Math.abs(k4) <= 1e-6 && Math.abs(k2 + 1) <= 1e-6 && Math.abs(k3 - 1) <= 1e-6) {
            cur ??= newDraft()
            cur.inner = true
            cur.hasShadowOp = true
          } else {
            throw unsupportedFilterError()
          }
        } else if (op === 'out') {
          const inp = p.getAttribute('in') || ''
          const in2 = p.getAttribute('in2') || ''
          cur ??= newDraft()
          if (cur.alphaResult && inp === cur.alphaResult && (!cur.offsetResult || in2 === cur.offsetResult)) {
            cur.inner = true
          }
          cur.hasShadowOp = true
        } else if (op === 'in') {
          cur ??= newDraft()
          cur.hasShadowOp = true
        } else {
          throw unsupportedFilterError()
        }
      } else if (pTag === 'feMerge') {
        if (Array.from(p.children).some(c => c.localName !== 'feMergeNode')) throw unsupportedFilterError()
        flushShadow()
      } else if (pTag === 'feBlend') {
        const mode = (p.getAttribute('mode') || 'normal').trim()
        if (mode !== 'normal') {
          if (cur?.inner && cur.hasShadowOp && SVG_BLEND_MODES.has(mode as Blend)) {
            cur.blend = mode as Effect['blend']
          } else {
            throw unsupportedFilterError()
          }
        }
        if (cur?.hasShadowOp) flushShadow()
      }
    }
    flushShadow()
    if (effects.length > 0 && (sawShadow || effects.every(e => e.kind === 'blur'))) {
      return effects
    }
    throw unsupportedFilterError()
  }
  const makePaint = (
    value: string,
    n: DesignNode,
    box: { x: number; y: number },
    opacity: number,
  ): Paint => {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('SVG 绘制透明度必须为 0–1')
    if (!value.startsWith('url(')) {
      const parsed = colorWithAlpha(value)
      return { ...paint(parsed.color), opacity: parsed.alpha * opacity }
    }
    return gradient(ref(value), n, box, viewport, opacity)
  }

  // SVG objectBoundingBox uses the tight fill-geometry box of the clipped
  // element in its own user space. For a group, union every rendered descendant
  // in that local space (transforms applied, masks and hidden/empty layers
  // excluded). Reuse the kernel's exact curve extrema instead of AABB corners
  // so rotated and nested content matches shape-level objectBoundingBox clips.
  const groupObjectBoundingBox = (group: DesignNode): Bounds => {
    const unreliable = () =>
      new Error('SVG 编组的 objectBoundingBox 裁剪边界为空或无法可靠计算，暂不能无损导入；原文件未修改')
    const measure = (nd: DesignNode, parentMatrix: Matrix, depth: number): Bounds | null => {
      if (depth > 128) throw unreliable()
      if (!nd.visible || nd.mask) return null
      if (!nd.transform.every(Number.isFinite) || !parentMatrix.every(Number.isFinite)) throw unreliable()
      const matrix = multiply(parentMatrix, nd.transform)
      if (!matrix.every(Number.isFinite)) throw unreliable()
      if (nd.kind === 'group') {
        let union: Bounds | null = null
        for (const childId of nd.children) {
          const child = doc.nodes[childId]
          if (!child) continue
          const childBounds = measure(child, matrix, depth + 1)
          if (childBounds) union = union ? unionBounds([union, childBounds]) : childBounds
        }
        return union
      }
      // Text bounding boxes depend on font metrics and cannot be measured
      // reliably here; keep the explicit diagnostic instead of guessing.
      if (nd.kind === 'text') throw unreliable()
      if (nd.kind === 'frame') {
        return bounds(
          boxPoints({ x: 0, y: 0, width: nd.width, height: nd.height }).map(point => apply(matrix, point)),
        )
      }
      let measured: Bounds | null
      try {
        measured = JSON.parse(
          geometry_bounds_json(
            JSON.stringify({
              id: nd.id,
              kind: nd.kind,
              width: nd.width,
              height: nd.height,
              network: nd.network,
              vectorGeometry: nd.vectorGeometry,
              vectorBrush: nd.vectorBrush,
              dynamicStroke: nd.dynamicStroke,
              radii: nd.radii,
              cornerStyle: nd.cornerStyle,
              cornerStyles: nd.cornerStyles,
              smoothing: nd.smoothing,
              arc: nd.arc,
              cornerRadius: nd.cornerRadius,
              pathOffset: nd.pathOffset,
              points: nd.points,
              innerRadius: nd.innerRadius,
            }),
            JSON.stringify(matrix),
          ),
        ) as Bounds | null
      } catch {
        throw unreliable()
      }
      if (measured === null) return null
      if (!measured || ![measured.x, measured.y, measured.width, measured.height].every(Number.isFinite)) {
        throw unreliable()
      }
      return measured
    }
    let groupBox: Bounds | null = null
    for (const childId of group.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const childBounds = measure(child, identity(), 0)
      if (childBounds) groupBox = groupBox ? unionBounds([groupBox, childBounds]) : childBounds
    }
    if (
      !groupBox ||
      ![groupBox.x, groupBox.y, groupBox.width, groupBox.height].every(
        value => Number.isFinite(value) && Math.abs(value) <= 1e7,
      ) ||
      !(groupBox.width > 0) ||
      !(groupBox.height > 0)
    ) {
      throw unreliable()
    }
    return groupBox
  }
  const attachMask = (
    el: Element,
    n: DesignNode,
    parent: string[],
    box: { x: number; y: number },
    style: Record<string, string>,
    depth: number,
    parentFontSize: number,
    wrappedShape = false,
  ) => {
    const elPres = svgPresentation(el, {}, classStyles)
    const maskAttribute = elPres.inline.mask || elPres.fromStylesheet.mask || el.getAttribute('mask'),
      clipAttribute = elPres.inline['clip-path'] || elPres.fromStylesheet['clip-path'] || el.getAttribute('clip-path')
    const maskValue = maskAttribute && !isSvgNone(maskAttribute) ? maskAttribute : null,
      clipValue = clipAttribute && !isSvgNone(clipAttribute) ? clipAttribute : null
    if (!maskValue && !clipValue) return n.id
    const originalIsGroup = !wrappedShape && n.kind === 'group'
    const applyOne = (targetNode: DesignNode, refValue: string, isClip: boolean): DesignNode => {
      const definition = ref(refValue)
      const definitionType = isClip ? 'clipPath' : 'mask'
      if (definition.localName !== definitionType)
        throw new Error(`SVG 裁切或蒙版导入失败，引用必须指向 ${definitionType} 定义`)
      const wrapper = node('group', 0, 0, targetNode.width, targetNode.height)
      wrapper.name = targetNode.name + ' / ' + (isClip ? '裁剪' : '蒙版')
      wrapper.fills = []
      wrapper.blend = 'pass-through'
      wrapper.transform = targetNode.transform
      targetNode.transform = identity()
      wrapper.children = [targetNode.id]
      const mask = node('group', 0, 0, targetNode.width, targetNode.height)
      mask.name = 'SVG mask'
      mask.fills = []
      mask.mask = true
      const defBaseStyle = inheritedAncestorPresentation(definition).style
      const defPres = svgPresentation(definition, defBaseStyle, classStyles)
      const rawMaskType = (
        defPres.inline['mask-type'] ||
        defPres.fromStylesheet['mask-type'] ||
        definition.getAttribute('mask-type') ||
        ''
      ).trim().toLowerCase()
      mask.maskType = isClip
        ? 'alpha'
        : rawMaskType === 'alpha'
          ? 'alpha'
          : 'luminance'
      const units =
        definition.getAttribute(isClip ? 'clipPathUnits' : 'maskContentUnits') || 'userSpaceOnUse'
      if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse')
        throw new Error(`不支持的 SVG 蒙版坐标单位 ${units}`)
      if (!isClip && units === 'objectBoundingBox' && originalIsGroup)
        throw new Error('SVG 容器的 objectBoundingBox 蒙版内容暂不能无损导入，请先展开；原文件未修改')
      const definitionStyle = defPres.inline
      if (definitionStyle.transform || definitionStyle['transform-origin'])
        throw new Error('SVG 裁剪定义的 CSS 变换暂不能无损导入，请转换为 transform 属性')
      if (!isClip && definition.hasAttribute('transform'))
        throw new Error('SVG mask 定义的 transform 暂不能无损导入，请将变换放入其内容组')
      const groupBox =
        units === 'objectBoundingBox' && isClip && targetNode.kind === 'group' && !(wrappedShape && targetNode === n)
          ? groupObjectBoundingBox(targetNode)
          : null
      const maskSpace: Matrix =
        units === 'objectBoundingBox'
          ? groupBox
            ? [groupBox.width, 0, 0, groupBox.height, groupBox.x, groupBox.y]
            : [targetNode.width, 0, 0, targetNode.height, 0, 0]
          : translate(-box.x, -box.y)
      mask.transform = multiply(maskSpace, svgTransform(definition.getAttribute('transform') || ''))
      storeNode(mask)
      storeNode(wrapper)
      wrapper.children.unshift(mask.id)
      const prevViewport = viewport
      const prevViewportDiag = viewportDiagonal
      if (units === 'objectBoundingBox') {
        viewport = { width: 1, height: 1 }
        viewportDiagonal = 1
      }
      try {
        if (isClip) {
          withClipPath(true, () => {
            for (const source of definition.children) {
              visit(source, mask.children, defPres.style, depth + 1, parentFontSize)
            }
          })
        } else {
          for (const source of definition.children) {
            visit(source, mask.children, defPres.style, depth + 1, parentFontSize)
          }
        }
      } finally {
        viewport = prevViewport
        viewportDiagonal = prevViewportDiag
      }
      if (isClip) {
        const normalizeClipNodes = (ids: string[]) => {
          for (const cid of ids) {
            const item = doc.nodes[cid]
            if (!item || !item.visible) continue
            item.opacity = 1
            item.effects = []
            if (item.kind === 'group') {
              normalizeClipNodes(item.children)
            } else {
              item.fills = [{ ...paint(), color: '#ffffff', opacity: 1 }]
              item.strokes = []
              if (item.children.length) normalizeClipNodes(item.children)
            }
          }
        }
        normalizeClipNodes(mask.children)
      }
      if (!isClip && rawMaskType !== 'luminance' && rawMaskType !== 'alpha') {
        const isPureOpaqueWhite = (color: string | undefined): boolean => {
          if (!color) return false
          const normalized = color.trim().toLowerCase().replace(/\s+/g, '')
          return (
            normalized === '#fff' ||
            normalized === '#ffffff' ||
            normalized === '#ffffffff' ||
            normalized === 'white' ||
            normalized === 'rgb(255,255,255)' ||
            normalized === 'rgba(255,255,255,1)' ||
            normalized === 'rgba(255,255,255,1.0)'
          )
        }
        const isPureWhiteAlphaMaskSubtree = (ids: string[], guard = 0): boolean => {
          if (!ids.length || guard > 32) return false
          for (const childId of ids) {
            const item = doc.nodes[childId]
            if (!item || !item.visible || item.opacity !== 1) return false
            if (item.blend !== 'normal' && item.blend !== 'pass-through') return false
            if (item.mask || item.effects.length > 0 || item.strokes.some((s) => s.visible && s.width > 0 && s.paint.visible && s.paint.opacity > 0)) return false
            const visibleFills = item.fills.filter((f) => f.visible && f.opacity > 0)
            if (item.kind === 'group' && visibleFills.length === 0) {
              if (!isPureWhiteAlphaMaskSubtree(item.children, guard + 1)) return false
              continue
            }
            if (visibleFills.length === 0) return false
            for (const fill of visibleFills) {
              if (fill.kind !== 'solid' || fill.opacity !== 1 || fill.blend !== 'normal' || !isPureOpaqueWhite(fill.color)) {
                return false
              }
            }
            if (item.children.length > 0 && !isPureWhiteAlphaMaskSubtree(item.children, guard + 1)) {
              return false
            }
          }
          return true
        }
        if (isPureWhiteAlphaMaskSubtree(mask.children)) {
          mask.maskType = 'alpha'
        }
      }
      return wrapper
    }
    let current = n
    if (clipValue) current = applyOne(current, clipValue, true)
    if (maskValue) current = applyOne(current, maskValue, false)
    const at = parent.indexOf(n.id)
    if (at >= 0) parent.splice(at, 1, current.id)
    return current.id
  }
  const activeUseIds = new Set<string>()
  const activePatternIds = new Set<string>()
  const activeMarkerIds = new Set<string>()
  let useDepth = 0
  const MAX_USE_DEPTH = 16
  const MAX_PATTERN_TILES = 1024
  const MAX_MARKER_INSTANCES = 512

  const elementToSubpaths = (target: Element, fontSize: number): SvgSubpath[] | null => {
    const t = target.localName
    if (t === 'path') {
      const d = (target.getAttribute('d') || '').trim()
      return d ? parseSvgPathSubpaths(d) : null
    }
    if (t === 'line') {
      const d = `M${length(target, 'x1', 0, fontSize)} ${length(target, 'y1', 0, fontSize)}L${length(target, 'x2', 0, fontSize)} ${length(target, 'y2', 0, fontSize)}`
      return parseSvgPathSubpaths(d)
    }
    if (t === 'polygon' || t === 'polyline') {
      const pts = (target.getAttribute('points') || '').trim()
      if (!pts) return null
      return parseSvgPathSubpaths('M' + pts + (t === 'polygon' ? 'Z' : ''))
    }
    if (t === 'rect') {
      const rx0 = length(target, 'x', 0, fontSize)
      const ry0 = length(target, 'y', 0, fontSize)
      const rw = length(target, 'width', 0, fontSize)
      const rh = length(target, 'height', 0, fontSize)
      if (rw <= 0 || rh <= 0) return null
      const rawRx = target.hasAttribute('rx') ? Math.max(0, length(target, 'rx', 0, fontSize)) : undefined
      const rawRy = target.hasAttribute('ry') ? Math.max(0, length(target, 'ry', 0, fontSize)) : undefined
      return [rectSubpath(rx0, ry0, rw, rh, rawRx ?? rawRy ?? 0, rawRy ?? rawRx ?? 0)]
    }
    if (t === 'circle' || t === 'ellipse') {
      const rx = length(target, t === 'circle' ? 'r' : 'rx', 0, fontSize)
      const ry = length(target, t === 'circle' ? 'r' : 'ry', 0, fontSize)
      if (rx <= 0 || ry <= 0) return null
      return [ellipseSubpath(length(target, 'cx', 0, fontSize), length(target, 'cy', 0, fontSize), rx, ry)]
    }
    return null
  }

  const resolvePatternTemplate = (patternEl: Element) => {
    const attrs = new Map<string, string>()
    const keys = [
      'patternUnits', 'patternContentUnits', 'patternTransform',
      'x', 'y', 'width', 'height', 'viewBox', 'preserveAspectRatio', 'overflow',
    ]
    let children: Element[] = []
    let contentOwner: Element = patternEl
    const seen = new Set<Element>()
    let at: Element | null = patternEl
    let hops = 0
    while (at) {
      if (at.localName !== 'pattern') throw new Error(`不支持的 SVG pattern 模板 ${at.localName}`)
      if (seen.has(at)) throw new Error('SVG pattern 模板循环引用')
      if (++hops > 64) throw new Error('SVG pattern 模板超过 64 层')
      seen.add(at)
      const itemPres = svgPresentation(at, {}, classStyles)
      if (itemPres.inline.transform || itemPres.inline['transform-origin']) {
        throw new Error('SVG pattern CSS 变换暂不能无损导入；请使用 patternTransform')
      }
      for (const key of keys) {
        if (!attrs.has(key)) {
          const val = key === 'overflow'
            ? ownDeclaredProperty(itemPres, at, 'overflow')
            : at.getAttribute(key)
          if (val !== null && val !== undefined) attrs.set(key, val)
        }
      }
      if (!children.length) {
        const content = Array.from(at.children).filter(
          child => !['title', 'desc', 'metadata', 'defs'].includes(child.localName),
        )
        if (content.length) {
          children = content
          contentOwner = at
        }
      }
      const href = at.getAttribute('href') ?? at.getAttribute('xlink:href')
      if (href === null) break
      if (!/^#[^\s#]+$/.test(href)) throw new Error('SVG pattern 外部引用不能导入')
      at = xml.getElementById(href.slice(1))
      if (!at) throw new Error(`缺少 SVG pattern 模板 ${href}`)
    }
    return { attrs, children, contentOwner }
  }

  const buildPatternFillGroup = (
    patternEl: Element,
    targetNode: DesignNode,
    box: { x: number; y: number },
    elCtm: Matrix,
    fillOpacity: number,
    depth: number,
  ): DesignNode | null => {
    const patId = patternEl.getAttribute('id') || uid()
    if (activePatternIds.has(patId)) throw new Error('SVG pattern 循环引用')
    const template = resolvePatternTemplate(patternEl)
    if (!template.children.length) return null
    const units = template.attrs.get('patternUnits') ?? 'objectBoundingBox'
    if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse') {
      throw new Error(`不支持的 SVG pattern 坐标单位 ${units}`)
    }
    const contentUnits = template.attrs.get('patternContentUnits') ?? 'userSpaceOnUse'
    if (contentUnits !== 'objectBoundingBox' && contentUnits !== 'userSpaceOnUse') {
      throw new Error(`不支持的 SVG pattern 内容单位 ${contentUnits}`)
    }
    const ownerAnc = inheritedAncestorPresentation(template.contentOwner)
    const ownerPres = svgPresentation(template.contentOwner, ownerAnc.style, classStyles)
    const ownerFontSize = parseSvgFontSize(
      ownDeclaredProperty(ownerPres, template.contentOwner, 'font-size'),
      ownerAnc.fontSize,
      rootFontSize,
    )
    let px: number, py: number, pw: number, ph: number
    if (units === 'objectBoundingBox') {
      px = box.x + svgFraction(template.attrs.get('x') ?? '0', 'pattern x') * targetNode.width
      py = box.y + svgFraction(template.attrs.get('y') ?? '0', 'pattern y') * targetNode.height
      pw = svgFraction(template.attrs.get('width') ?? '0', 'pattern width') * targetNode.width
      ph = svgFraction(template.attrs.get('height') ?? '0', 'pattern height') * targetNode.height
    } else {
      const parseUserLen = (raw: string | undefined, key: string, fallback = 0) => {
        if (!raw) return fallback
        return svgLength(raw, `pattern ${key}`, {
          percentBase: percentBaseFor(key),
          emBase: ownerFontSize,
          remBase: rootFontSize,
        })
      }
      px = parseUserLen(template.attrs.get('x'), 'x', 0)
      py = parseUserLen(template.attrs.get('y'), 'y', 0)
      pw = parseUserLen(template.attrs.get('width'), 'width', 0)
      ph = parseUserLen(template.attrs.get('height'), 'height', 0)
    }
    if (![px, py, pw, ph].every(Number.isFinite) || pw <= 0 || ph <= 0) return null
    if (![px, py, pw, ph].every(withinSvgCoordLimit)) {
      throw new Error('SVG pattern 尺寸超出可编辑范围')
    }
    const patTransform = svgTransform(template.attrs.get('patternTransform') ?? '')
    const patDet = patTransform[0] * patTransform[3] - patTransform[1] * patTransform[2]
    if (!Number.isFinite(patDet) || Math.abs(patDet) < 1e-12) return null
    const invPat = inverse(patTransform)
    const boxCorners = [
      apply(invPat, { x: box.x, y: box.y }),
      apply(invPat, { x: box.x + targetNode.width, y: box.y }),
      apply(invPat, { x: box.x + targetNode.width, y: box.y + targetNode.height }),
      apply(invPat, { x: box.x, y: box.y + targetNode.height }),
    ]
    const uMinX = Math.min(...boxCorners.map(c => c.x))
    const uMaxX = Math.max(...boxCorners.map(c => c.x))
    const uMinY = Math.min(...boxCorners.map(c => c.y))
    const uMaxY = Math.max(...boxCorners.map(c => c.y))
    const ixLo = Math.floor((uMinX - px) / pw) - 1
    const ixHi = Math.ceil((uMaxX - px) / pw) + 1
    const iyLo = Math.floor((uMinY - py) / ph) - 1
    const iyHi = Math.ceil((uMaxY - py) / ph) + 1
    const ixCount = ixHi - ixLo + 1
    const iyCount = iyHi - iyLo + 1
    // Bound candidate traversal before looping: tiny tiles can otherwise skip
    // every push forever without reaching the emitted-tile budget. Keep an
    // allowance for the one-tile margin on each side of the target box.
    const MAX_PATTERN_CANDIDATES = MAX_PATTERN_TILES * 4
    if (![ixLo, ixHi, iyLo, iyHi, ixCount, iyCount].every(Number.isFinite) ||
        !(ixCount > 0) || !(iyCount > 0) ||
        ixCount * iyCount > MAX_PATTERN_CANDIDATES) {
      warnings.add('SVG pattern 平铺数量超出上限，已跳过该图案填充')
      return null
    }
    const tiles: Array<[number, number]> = []
    for (let jy = 0; jy < iyCount; jy++) {
      const iy = iyLo + jy
      const ty0 = py + iy * ph
      const ty1 = ty0 + ph
      if (ty1 <= uMinY + 1e-6 || ty0 >= uMaxY - 1e-6) continue
      for (let jx = 0; jx < ixCount; jx++) {
        const ix = ixLo + jx
        const tx0 = px + ix * pw
        const tx1 = tx0 + pw
        if (tx1 <= uMinX + 1e-6 || tx0 >= uMaxX - 1e-6) continue
        tiles.push([ix, iy])
        if (tiles.length > MAX_PATTERN_TILES) {
          warnings.add('SVG pattern 平铺数量超出上限，已跳过该图案填充')
          return null
        }
      }
    }
    if (!tiles.length) return null
    const patVb = parseSvgViewBox(template.attrs.get('viewBox') ?? null)
    const contentMatrix: Matrix = patVb
      ? svgViewportTransform(patVb, pw, ph, template.attrs.get('preserveAspectRatio') ?? null)
      : contentUnits === 'objectBoundingBox'
        ? [targetNode.width, 0, 0, targetNode.height, 0, 0]
        : identity()
    const hasContentMatrix =
      contentMatrix[0] !== 1 || contentMatrix[1] !== 0 || contentMatrix[2] !== 0 ||
      contentMatrix[3] !== 1 || contentMatrix[4] !== 0 || contentMatrix[5] !== 0
    const tileViewport = patVb
      ? { width: patVb[2], height: patVb[3] }
      : contentUnits === 'objectBoundingBox'
        ? { width: 1, height: 1 }
        : viewport
    const patOverflow = (template.attrs.get('overflow') || '').trim().toLowerCase()
    const maskShape = cloneGeometryNode(targetNode)
    maskShape.name = `${targetNode.name} / pattern mask`
    maskShape.mask = true
    maskShape.maskType = 'alpha'
    maskShape.fills = [paint('#ffffff')]
    maskShape.strokes = []
    storeNode(maskShape)

    const fillGroup = node('group', 0, 0, targetNode.width, targetNode.height)
    fillGroup.name = `${targetNode.name} / pattern`
    fillGroup.fills = []
    fillGroup.strokes = []
    fillGroup.opacity = fillOpacity
    fillGroup.children = [maskShape.id]
    storeNode(fillGroup)

    const baseLocal = multiply(translate(-box.x, -box.y), patTransform)
    activePatternIds.add(patId)
    try {
      for (const [ix, iy] of tiles) {
        const tileFrame = node('frame', 0, 0, pw, ph)
        tileFrame.name = `pattern-tile-${ix}-${iy}`
        tileFrame.fills = []
        tileFrame.strokes = []
        tileFrame.clip = patOverflow !== 'visible'
        tileFrame.transform = multiply(baseLocal, translate(px + ix * pw, py + iy * ph))
        storeNode(tileFrame)
        fillGroup.children.push(tileFrame.id)
        const tileWorldCtm = multiply(
          multiply(elCtm, translate(box.x, box.y)),
          multiply(tileFrame.transform, contentMatrix),
        )
        withViewport(tileViewport, () =>
          withCtm(tileWorldCtm, () => {
            for (const child of template.children) {
              visit(child, tileFrame.children, ownerPres.style, depth + 1, ownerFontSize)
            }
          }),
        )
        if (hasContentMatrix) {
          for (const cid of tileFrame.children) {
            doc.nodes[cid].transform = multiply(contentMatrix, doc.nodes[cid].transform)
          }
        }
      }
    } finally {
      activePatternIds.delete(patId)
    }
    return fillGroup
  }

  const expandSvgMarkers = (
    style: Record<string, string>,
    subpaths: readonly SvgSubpath[],
    box: { x: number; y: number },
    elCtm: Matrix,
    effectiveStrokeWidth: number,
    targetStroke: Stroke | null,
    depth: number,
  ): string[] => {
    const shorthand = style.marker && !isSvgNone(style.marker) ? style.marker : undefined
    const resolveSlot = (attr: 'marker-start' | 'marker-mid' | 'marker-end'): Element | null => {
      const raw = (style[attr] || '').trim()
      const effective = raw ? (isSvgNone(raw) ? undefined : raw) : shorthand
      if (!effective) return null
      const m = /^url\(#([^\s)]+)\)$/i.exec(effective)
      const target = m ? xml.getElementById(m[1]) : null
      if (target && target.localName === 'marker') return target
      warnings.add(`SVG 路径标记 <marker>（${attr}）暂不能无损导入，已保留主路径`)
      return null
    }
    const startEl = resolveSlot('marker-start')
    const midEl = resolveSlot('marker-mid')
    const endEl = resolveSlot('marker-end')
    if (!startEl && !midEl && !endEl) return []

    // Round-trip Futureox's own exported built-in markers directly onto native Stroke markers.
    if (
      targetStroke &&
      !midEl &&
      (!startEl || futureoxBuiltinMarker(startEl) !== null) &&
      (!endEl || futureoxBuiltinMarker(endEl) !== null)
    ) {
      if (startEl) targetStroke.startMarker = futureoxBuiltinMarker(startEl)!
      if (endEl) targetStroke.endMarker = futureoxBuiltinMarker(endEl)!
      return []
    }

    const placements = svgPathMarkerPlacements(subpaths)
    if (!placements.length) return []

    const markerIds: string[] = []
    const resolvedFillCtx = style.fill ? resolveContextPaintValue(style.fill, style) : '#000000'
    const resolvedStrokeCtx = style.stroke ? resolveContextPaintValue(style.stroke, style) : 'none'
    let emitted = 0

    for (const placement of placements) {
      const markerEl =
        placement.slot === 'start' ? startEl : placement.slot === 'end' ? endEl : midEl
      if (!markerEl) continue
      const markerKey = markerEl.getAttribute('id') || uid()
      if (activeMarkerIds.has(markerKey)) continue
      if (++emitted > MAX_MARKER_INSTANCES) {
        warnings.add(`SVG 路径标记 <marker>（marker-${placement.slot}）暂不能无损导入，已保留主路径`)
        break
      }
      const markerUnits = (markerEl.getAttribute('markerUnits') || 'strokeWidth').trim()
      const unitScale = markerUnits === 'userSpaceOnUse' ? 1 : effectiveStrokeWidth
      if (!Number.isFinite(unitScale) || unitScale <= 0) continue

      const anc = inheritedAncestorPresentation(markerEl)
      const markerPres = svgPresentation(markerEl, anc.style, classStyles)
      if (markerPres.display === 'none') continue
      const markerFontSize = parseSvgFontSize(
        ownDeclaredProperty(markerPres, markerEl, 'font-size'),
        anc.fontSize,
        rootFontSize,
      )
      const mw = length(markerEl, 'markerWidth', 3, markerFontSize)
      const mh = length(markerEl, 'markerHeight', 3, markerFontSize)
      if (!Number.isFinite(mw) || !Number.isFinite(mh) || mw <= 0 || mh <= 0) continue

      const mVb = parseSvgViewBox(markerEl.getAttribute('viewBox'))
      const vbMatrix: Matrix = mVb
        ? svgViewportTransform(mVb, mw, mh, markerEl.getAttribute('preserveAspectRatio'))
        : identity()
      const markerViewport = { width: mVb?.[2] ?? mw, height: mVb?.[3] ?? mh }
      const parseRef = (raw: string | null, axis: 'x' | 'y'): number => {
        const trimmed = (raw || '').trim().toLowerCase()
        const origin = axis === 'x' ? (mVb?.[0] ?? 0) : (mVb?.[1] ?? 0)
        const span = axis === 'x' ? markerViewport.width : markerViewport.height
        if (!trimmed) return 0
        if (axis === 'x') {
          if (trimmed === 'left') return origin
          if (trimmed === 'center') return origin + span * 0.5
          if (trimmed === 'right') return origin + span
        } else {
          if (trimmed === 'top') return origin
          if (trimmed === 'center') return origin + span * 0.5
          if (trimmed === 'bottom') return origin + span
        }
        return svgLength(trimmed, axis === 'x' ? 'refX' : 'refY', {
          percentBase: span,
          emBase: markerFontSize,
          remBase: rootFontSize,
        })
      }
      const refPoint = apply(vbMatrix, {
        x: parseRef(markerEl.getAttribute('refX'), 'x'),
        y: parseRef(markerEl.getAttribute('refY'), 'y'),
      })
      const orient = parseSvgMarkerOrient(markerEl.getAttribute('orient'))
      const deg =
        orient.mode === 'angle'
          ? orient.deg
          : orient.mode === 'auto-start-reverse' && placement.slot === 'start'
            ? ((placement.angleRad + Math.PI) * 180) / Math.PI
            : (placement.angleRad * 180) / Math.PI
      const markerOverflow = (ownDeclaredProperty(markerPres, markerEl, 'overflow') || '').trim().toLowerCase()

      const mFrame = node('frame', 0, 0, mw, mh)
      mFrame.name = markerEl.getAttribute('id') || `marker-${placement.slot}`
      mFrame.fills = []
      mFrame.strokes = []
      mFrame.clip = markerOverflow !== 'visible'
      mFrame.opacity = markerPres.opacity
      mFrame.visible = true
      mFrame.transform = multiply(
        translate(placement.x - box.x, placement.y - box.y),
        multiply(
          rotate(deg),
          multiply([unitScale, 0, 0, unitScale, 0, 0], translate(-refPoint.x, -refPoint.y)),
        ),
      )
      storeNode(mFrame)

      const markerWorldCtm = multiply(
        multiply(elCtm, translate(box.x, box.y)),
        multiply(mFrame.transform, vbMatrix),
      )
      activeMarkerIds.add(markerKey)
      try {
        withContextPaint({ fill: resolvedFillCtx, stroke: resolvedStrokeCtx }, () =>
          withViewport(markerViewport, () =>
            withCtm(markerWorldCtm, () => {
              for (const child of Array.from(markerEl.children)) {
                visit(child, mFrame.children, markerPres.style, depth + 1, markerFontSize)
              }
            }),
          ),
        )
      } finally {
        activeMarkerIds.delete(markerKey)
      }
      if (mVb) {
        for (const cid of mFrame.children) {
          doc.nodes[cid].transform = multiply(vbMatrix, doc.nodes[cid].transform)
        }
      }
      markerIds.push(mFrame.id)
    }
    return markerIds
  }

  const visit = (
    el: Element,
    parent: string[],
    inherited: Record<string, string>,
    depth = 0,
    parentFontSize = rootFontSize,
    parentOpacity = 1,
    inheritedLink?: string,
  ): string | undefined => {
    admitElement(depth)
    const tag = el.localName
    if (['defs', 'symbol', 'marker', 'mask', 'clipPath', 'linearGradient', 'radialGradient', 'pattern', 'filter', 'title', 'desc', 'metadata', 'style'].includes(tag)) return
    if (tag === 'foreignObject') {
      if (budget.strictTree) throw new Error('SVG foreignObject 尚不能转换为可编辑图层')
      warnings.add('已跳过不支持的 SVG foreignObject 内容')
      return
    }
    if (['script', 'animate', 'animateTransform', 'set'].includes(tag))
      throw new Error(`SVG ${tag} 尚不能转换为可编辑图层`)
    if (Array.from(el.attributes).some((a) => /^on/i.test(a.name)))
      throw new Error('SVG 事件脚本不能导入')
    const resolveBlend = (raw: string): Blend => {
      if (!raw || raw === 'normal' || raw === 'inherit' || raw === 'initial' || raw === 'unset') return 'normal'
      if (SVG_BLEND_MODES.has(raw as Blend)) return raw as Blend
      warnings.add(`不支持的 SVG 混合模式 ${raw}，已回退为 normal`)
      return 'normal'
    }
    const pres = svgPresentation(el, inherited, classStyles, parentOpacity)
    const { style, inline, fromStylesheet, display, mixBlendMode } = pres
    const opacity = inClipPath ? 1 : pres.opacity
    if (inClipPath) {
      if (display === 'none') return
      if (tag !== 'g' && tag !== 'svg' && tag !== 'a' && tag !== 'use' && ['hidden', 'collapse'].includes((style.visibility || '').trim().toLowerCase())) return
    }
    const anchorLink = tag === 'a' ? svgAnchorLink(el) : inheritedLink
    const elFontSize = parseSvgFontSize(ownDeclaredProperty(pres, el, 'font-size'), parentFontSize, rootFontSize)
    const nodeBlend = inClipPath ? 'normal' : resolveBlend(mixBlendMode)
    if ((inline.transform && !isSvgNone(inline.transform)) || inline['transform-origin'] || el.hasAttribute('transform-origin'))
      throw new Error('SVG CSS transform/transform-origin 暂不能无损导入，请转换为 transform 属性；原文件未修改')
    const transformValue = isSvgNone(inline.transform) ? '' : el.getAttribute('transform') || ''
    const elOwnTransform = svgTransform(transformValue)
    const elCtm = multiply(currentCtm, elOwnTransform)
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('SVG opacity 必须为 0–1')
    const filterValue = inClipPath ? '' : (inline.filter || fromStylesheet.filter || el.getAttribute('filter') || '').trim()
    const filterEffects = filterValue && !isSvgNone(filterValue) ? resolveSvgFilterEffects(filterValue, style.color, elCtm) : []
    const isolationVal = (ownDeclaredProperty(pres, el, 'isolation') || '').trim().toLowerCase()
    const containerBlend: DesignNode['blend'] =
      nodeBlend !== 'normal'
        ? nodeBlend
        : !inClipPath && (isolationVal === 'isolate' || opacity < 1 || filterEffects.length > 0)
          ? 'normal'
          : 'pass-through'
    if (tag === 'svg') {
      const nx = length(el, 'x', 0, elFontSize)
      const ny = length(el, 'y', 0, elFontSize)
      const nw = el.hasAttribute('width') ? length(el, 'width', viewport.width, elFontSize) : viewport.width
      const nh = el.hasAttribute('height') ? length(el, 'height', viewport.height, elFontSize) : viewport.height
      const nestedVb = parseSvgViewBox(el.getAttribute('viewBox'))
      if (nw === 0 || nh === 0) return
      const nestedVbMatrix = nestedVb
        ? svgViewportTransform(nestedVb, nw, nh, el.getAttribute('preserveAspectRatio'))
        : identity()
      const overflowVal = (ownDeclaredProperty(pres, el, 'overflow') || '').trim().toLowerCase()
      const nestedFrame = node('frame', 0, 0, nw, nh)
      nestedFrame.name = el.getAttribute('id') || 'svg'
      nestedFrame.fills = []
      nestedFrame.strokes = []
      nestedFrame.clip = overflowVal !== 'visible'
      nestedFrame.opacity = opacity
      nestedFrame.blend = containerBlend
      if (filterEffects.length) nestedFrame.effects = filterEffects
      nestedFrame.visible = display !== 'none'
      nestedFrame.transform = multiply(elOwnTransform, translate(nx, ny))
      storeNode(nestedFrame)
      parent.push(nestedFrame.id)
      const nestedViewport = { width: nestedVb?.[2] ?? nw, height: nestedVb?.[3] ?? nh }
      const childCtm = multiply(multiply(currentCtm, nestedFrame.transform), nestedVbMatrix)
      withViewport(nestedViewport, () =>
        withCtm(childCtm, () => {
          for (const child of el.children) visit(child, nestedFrame.children, style, depth + 1, elFontSize, opacity, anchorLink)
        }),
      )
      if (nestedVb) {
        for (const cid of nestedFrame.children) {
          doc.nodes[cid].transform = multiply(nestedVbMatrix, doc.nodes[cid].transform)
        }
      }
      return attachMask(el, nestedFrame, parent, { x: nx, y: ny }, style, depth, elFontSize)
    }
    if (tag === 'use') {
      const href = el.getAttribute('href') || el.getAttribute('xlink:href') || ''
      if (!href.startsWith('#')) throw new Error('SVG 外部引用不能导入')
      const targetId = href.slice(1)
      if (activeUseIds.has(targetId) || useDepth >= MAX_USE_DEPTH) throw new Error('SVG 节点或层级超限')
      const target = xml.getElementById(targetId)
      if (!target) throw new Error('SVG use 引用不存在')
      const g = node('group')
      const useId = el.getAttribute('id')
      if (useId) g.name = useId
      g.fills = []
      g.opacity = opacity
      g.blend = containerBlend
      if (filterEffects.length) g.effects = filterEffects
      g.visible = display !== 'none'
      const useOwnTransform = elOwnTransform
      const useX = length(el, 'x', 0, elFontSize)
      const useY = length(el, 'y', 0, elFontSize)
      const useOffset = translate(useX, useY)
      const useEffectiveTransform = multiply(useOwnTransform, useOffset)
      const useClipAttr = inline['clip-path'] || fromStylesheet['clip-path'] || el.getAttribute('clip-path')
      const useMaskAttr = inline.mask || fromStylesheet.mask || el.getAttribute('mask')
      // SVG <use>'s clip-path/mask evaluates in <use>'s own coordinate system
      // (after transform, before the additional translate(x, y) on the referenced
      // shadow tree). Keep g.transform pre-(x,y) when clipped/masked and push
      // translate(x, y) onto the referenced children instead.
      const separateUseOffset = (useX !== 0 || useY !== 0) && (
        (!!useClipAttr && !isSvgNone(useClipAttr)) || (!!useMaskAttr && !isSvgNone(useMaskAttr))
      )
      g.transform = separateUseOffset ? useOwnTransform : useEffectiveTransform
      storeNode(g)
      if (isInternalFutureoxSvgWrapper(target, internalEditIds)) {
        if (!useId) collapsibleWrappers.add(g.id)
        else namedInternalUseWrappers.add(g.id)
      }
      parent.push(g.id)
      activeUseIds.add(targetId)
      useDepth += 1
      try {
        if (target.localName === 'symbol' || target.localName === 'svg') {
          const symPres = svgPresentation(target, style, classStyles, opacity)
          const symFontSize = parseSvgFontSize(ownDeclaredProperty(symPres, target, 'font-size'), elFontSize, rootFontSize)
          const targetX = length(target, 'x', 0, symFontSize)
          const targetY = length(target, 'y', 0, symFontSize)
          const symTransform = multiply(
            svgTransform(isSvgNone(symPres.inline.transform) ? '' : target.getAttribute('transform') || ''),
            translate(targetX, targetY),
          )
          const symVb = parseSvgViewBox(target.getAttribute('viewBox'))
          let vbMatrix: Matrix | undefined
          let symbolViewportSize: { width: number; height: number } | undefined
          if (symVb) {
            const useW = el.hasAttribute('width')
              ? length(el, 'width', viewport.width, elFontSize)
              : target.hasAttribute('width')
                ? length(target, 'width', viewport.width, symFontSize)
                : viewport.width
            const useH = el.hasAttribute('height')
              ? length(el, 'height', viewport.height, elFontSize)
              : target.hasAttribute('height')
                ? length(target, 'height', viewport.height, symFontSize)
                : viewport.height
            if (useW <= 0 || useH <= 0) {
              return attachMask(el, g, parent, { x: 0, y: 0 }, style, depth, elFontSize)
            }
            symbolViewportSize = { width: useW, height: useH }
            vbMatrix = svgViewportTransform(symVb, useW, useH, target.getAttribute('preserveAspectRatio'))
          } else if (
            el.hasAttribute('width') || el.hasAttribute('height') || target.hasAttribute('width') || target.hasAttribute('height')
          ) {
            const useW = el.hasAttribute('width')
              ? length(el, 'width', viewport.width, elFontSize)
              : target.hasAttribute('width')
                ? length(target, 'width', viewport.width, symFontSize)
                : viewport.width
            const useH = el.hasAttribute('height')
              ? length(el, 'height', viewport.height, elFontSize)
              : target.hasAttribute('height')
                ? length(target, 'height', viewport.height, symFontSize)
                : viewport.height
            if (useW <= 0 || useH <= 0) {
              return attachMask(el, g, parent, { x: 0, y: 0 }, style, depth, elFontSize)
            }
            symbolViewportSize = { width: useW, height: useH }
          }
          const symOverflow = (ownDeclaredProperty(symPres, target, 'overflow') || '').trim().toLowerCase()
          const hasViewportClip = !!(symbolViewportSize && symOverflow !== 'visible')
          const symClipAttr = symPres.inline['clip-path'] || symPres.fromStylesheet['clip-path'] || target.getAttribute('clip-path')
          const symMaskAttr = symPres.inline.mask || symPres.fromStylesheet.mask || target.getAttribute('mask')
          const symHasClipOrMask = (!!symClipAttr && !isSvgNone(symClipAttr)) || (!!symMaskAttr && !isSvgNone(symMaskAttr))
          const childMatrix = hasViewportClip || symHasClipOrMask ? (vbMatrix ?? identity()) : (vbMatrix ? multiply(symTransform, vbMatrix) : symTransform)
          const isIdentity =
            childMatrix[0] === 1 &&
            childMatrix[1] === 0 &&
            childMatrix[2] === 0 &&
            childMatrix[3] === 1 &&
            childMatrix[4] === 0 &&
            childMatrix[5] === 0
          const symFilterCtm = multiply(multiply(currentCtm, useEffectiveTransform), symTransform)
          const symFilterVal = inClipPath ? '' : (symPres.inline.filter || symPres.fromStylesheet.filter || target.getAttribute('filter') || '').trim()
          const symFilterEffects = symFilterVal && !isSvgNone(symFilterVal) ? resolveSvgFilterEffects(symFilterVal, symPres.style.color, symFilterCtm) : []
          const symBlend = inClipPath ? 'normal' : resolveBlend(symPres.mixBlendMode)
          const symIsolation = (ownDeclaredProperty(symPres, target, 'isolation') || '').trim().toLowerCase()
          const symOpacity = inClipPath ? 1 : symPres.opacity
          const symContainerBlend: DesignNode['blend'] =
            symBlend !== 'normal'
              ? symBlend
              : !inClipPath && (symIsolation === 'isolate' || symOpacity < 1 || symFilterEffects.length > 0)
                ? 'normal'
                : 'pass-through'
          const symContainer = symOpacity < 1 || symPres.display === 'none' || symFilterEffects.length > 0 || symBlend !== 'normal' || symIsolation === 'isolate' || (!hasViewportClip && symHasClipOrMask)
          let contentParent = g.children
          let symMaskHost: DesignNode | undefined
          if (hasViewportClip && symbolViewportSize) {
            const viewportFrame = node('frame', 0, 0, symbolViewportSize.width, symbolViewportSize.height)
            viewportFrame.name = `${target.getAttribute('id') || target.localName} / viewport`
            viewportFrame.fills = []
            viewportFrame.strokes = []
            viewportFrame.clip = true
            viewportFrame.blend = 'pass-through'
            viewportFrame.transform = symTransform
            storeNode(viewportFrame)
            g.children.push(viewportFrame.id)
            contentParent = viewportFrame.children
            symMaskHost = viewportFrame
          }
          let childParent = contentParent
          let applyVbToSgChildren = false
          if (symContainer) {
            const sg = node('group')
            sg.name = target.getAttribute('id') || target.localName
            sg.fills = []
            sg.opacity = symOpacity
            sg.blend = symContainerBlend
            if (symFilterEffects.length) sg.effects = symFilterEffects
            sg.visible = symPres.display !== 'none'
            if (!hasViewportClip && symHasClipOrMask) {
              sg.transform = symTransform
              symMaskHost = sg
              applyVbToSgChildren = !!vbMatrix
            } else {
              sg.transform = childMatrix
            }
            storeNode(sg)
            contentParent.push(sg.id)
            childParent = sg.children
          }
          const symViewport = symVb
            ? { width: symVb[2], height: symVb[3] }
            : symbolViewportSize ?? viewport
          withViewport(symViewport, () =>
            withCtm(multiply(symFilterCtm, vbMatrix ?? identity()), () => {
              for (const child of Array.from(target.children)) {
                visit(child, childParent, symPres.style, depth + 1, symFontSize, symOpacity, anchorLink)
              }
            }),
          )
          if (applyVbToSgChildren && vbMatrix) {
            for (const childId of childParent) {
              doc.nodes[childId].transform = multiply(vbMatrix, doc.nodes[childId].transform)
            }
          } else if (!symContainer && !isIdentity) {
            for (const childId of contentParent) {
              doc.nodes[childId].transform = multiply(childMatrix, doc.nodes[childId].transform)
            }
          }
          if (symHasClipOrMask && symMaskHost) {
            attachMask(target, symMaskHost, g.children, { x: targetX, y: targetY }, symPres.style, depth + 1, symFontSize)
          }
        } else {
          withCtm(multiply(currentCtm, useEffectiveTransform), () => {
            visit(target, g.children, style, depth + 1, elFontSize, opacity, anchorLink)
          })
        }
      } finally {
        useDepth -= 1
        activeUseIds.delete(targetId)
      }
      if (separateUseOffset) {
        for (const childId of g.children) {
          doc.nodes[childId].transform = multiply(useOffset, doc.nodes[childId].transform)
        }
      }
      return attachMask(el, g, parent, { x: 0, y: 0 }, style, depth, elFontSize)
    }
    const n = node(
      tag === 'g' || tag === 'svg' || tag === 'a'
        ? 'group'
        : tag === 'rect' || tag === 'image'
          ? 'rectangle'
          : tag === 'circle' || tag === 'ellipse'
            ? 'ellipse'
            : tag === 'text'
              ? 'text'
              : 'vector',
    )
    const isInternalGroup = tag === 'g' && isInternalFutureoxSvgWrapper(el, internalEditIds)
    n.name = isInternalGroup ? 'g' : (el.getAttribute('id') || tag)
    n.fills = []
    n.strokes = []
    n.transform = elOwnTransform
    n.opacity = opacity
    if (tag === 'g' || tag === 'svg' || tag === 'a') n.blend = containerBlend
    else if (nodeBlend !== 'normal') n.blend = nodeBlend
    if (filterEffects.length) n.effects = filterEffects
    // visibility inherits but may be overridden below a hidden container;
    // display:none suppresses the entire subtree and cannot be overridden.
    n.visible =
      display !== 'none' &&
      (tag === 'g' || tag === 'svg' || tag === 'a' || !['hidden', 'collapse'].includes((style.visibility || '').trim().toLowerCase()))
    const box = { x: 0, y: 0 }
    if (tag === 'g' || tag === 'svg' || tag === 'a') {
      storeNode(n)
      if (tag === 'g' && (isInternalGroup || (!el.getAttribute('id') && internalEditIds.size > 0))) {
        collapsibleWrappers.add(n.id)
      }
      parent.push(n.id)
      withCtm(elCtm, () => {
        for (const child of el.children) visit(child, n.children, style, depth + 1, elFontSize, opacity, anchorLink)
      })
      return attachMask(el, n, parent, box, style, depth, elFontSize)
    }
    if (tag === 'rect' || tag === 'image') {
      box.x = length(el, 'x', 0, elFontSize)
      box.y = length(el, 'y', 0, elFontSize)
      n.width = length(el, 'width', 0, elFontSize)
      n.height = length(el, 'height', 0, elFontSize)
      if (n.width <= 0 || n.height <= 0) return
      if (tag === 'rect') {
        // Zero geometry is legal SVG and has no rendered output.
        if (n.width === 0 || n.height === 0) return
        const hasRx = el.hasAttribute('rx')
        const hasRy = el.hasAttribute('ry')
        const rawRx = hasRx ? Math.max(0, length(el, 'rx', 0, elFontSize)) : undefined
        const rawRy = hasRy ? Math.max(0, length(el, 'ry', 0, elFontSize)) : undefined
        const rx = Math.min(n.width / 2, rawRx ?? rawRy ?? 0)
        const ry = Math.min(n.height / 2, rawRy ?? rawRx ?? 0)
        if (Math.abs(rx - ry) > 1e-6 && n.width > 0 && n.height > 0) {
          const w = n.width, h = n.height, k = 0.5522847498307936
          const kx = rx * k, ky = ry * k
          const pts: Array<{ x: number; y: number; c1?: { x: number; y: number }; c2?: { x: number; y: number } }> = []
          const addSeg = (x: number, y: number, c1?: { x: number; y: number }, c2?: { x: number; y: number }) => {
            const prev = pts[pts.length - 1]
            if (!c1 && !c2 && prev && Math.abs(prev.x - x) < 1e-9 && Math.abs(prev.y - y) < 1e-9) return
            pts.push({ x, y, c1, c2 })
          }
          pts.push({ x: rx, y: 0 })
          addSeg(w - rx, 0)
          addSeg(w, ry, { x: w - rx + kx, y: 0 }, { x: w, y: ry - ky })
          addSeg(w, h - ry)
          addSeg(w - rx, h, { x: w, y: h - ry + ky }, { x: w - rx + kx, y: h })
          addSeg(rx, h)
          addSeg(0, h - ry, { x: rx - kx, y: h }, { x: 0, y: h - ry + ky })
          addSeg(0, ry)
          const vertices = pts.map((p, idx) => ({ id: `v${idx}`, x: p.x, y: p.y }))
          const edges = pts.map((p, idx) => {
            const nextIdx = (idx + 1) % pts.length
            const next = pts[nextIdx]
            if (idx === pts.length - 1) {
              return { id: `e${idx}`, from: `v${idx}`, to: 'v0', c1: { x: 0, y: ry - ky }, c2: { x: rx - kx, y: 0 } }
            }
            return {
              id: `e${idx}`,
              from: `v${idx}`,
              to: `v${nextIdx}`,
              ...(next.c1 ? { c1: next.c1 } : {}),
              ...(next.c2 ? { c2: next.c2 } : {}),
            }
          })
          n.kind = 'vector'
          n.radii = [0, 0, 0, 0]
          n.network = { vertices, edges, fillRule: 'nonzero' }
          ;(n as DesignNode & { __svgSubpaths?: SvgSubpath[] }).__svgSubpaths = [rectSubpath(box.x, box.y, n.width, n.height, rx, ry)]
        } else {
          n.radii = [rx, rx, rx, rx]
        }
      } else {
        n.radii = [0, 0, 0, 0]
      }
    } else if (tag === 'circle' || tag === 'ellipse') {
      const radius = (key: 'rx' | 'ry') => {
        const value = el.getAttribute(key)?.trim().toLowerCase()
        return !value || value === 'auto' ? undefined : length(el, key, 0, elFontSize)
      }
      const xRadius = tag === 'circle' ? length(el, 'r', 0, elFontSize) : radius('rx')
      const yRadius = tag === 'circle' ? xRadius : radius('ry')
      // SVG 2 resolves an unspecified/auto ellipse radius from the other; an
      // explicit zero instead disables rendering. Keep invalid-length checks.
      const rx = xRadius ?? yRadius ?? 0, ry = yRadius ?? xRadius ?? 0
      if (rx === 0 || ry === 0) return
      n.width = rx * 2
      n.height = ry * 2
      if (n.width <= 0 || n.height <= 0) return
      box.x = length(el, 'cx', 0, elFontSize) - rx
      box.y = length(el, 'cy', 0, elFontSize) - ry
    } else if (tag === 'text') {
      if (readEditableSvgText(el, n, fonts, relativeDepth => admitElement(depth + relativeDepth))) {
        editableText = true
        warnings.add(editableFontWarning)
        warnings.add('Editable SVG imports its validated text model; unavailable font IDs use the built-in font. Visual equivalence is not guaranteed.')
      } else {
        let embeddedFontMatches: Map<string, string> | undefined
        const resolveEmbeddedFontId = (family: string | undefined): string => {
          if (!family || !doc.fonts) return 'default'
          if (!embeddedFontMatches) {
            const matches = new Map<string, string>()
            for (const [id, font] of Object.entries(doc.fonts)) {
              const name = font.family.toLowerCase()
              if (!matches.has(name)) matches.set(name, id)
              const postscript = font.postscript?.toLowerCase()
              if (postscript !== undefined && !matches.has(postscript)) matches.set(postscript, id)
            }
            embeddedFontMatches = matches
          }
          return embeddedFontMatches.get(family.toLowerCase()) ?? 'default'
        }
        const recordFontSource = (nodeId: string, styleFont?: string, runFonts?: Record<string, string>) => {
          const hasRuns = !!runFonts && Object.keys(runFonts).length > 0
          if (!styleFont && !hasRuns) return
          doc.designSystem ??= emptySystem()
          doc.designSystem.fontSources ??= {}
          doc.designSystem.fontSources[nodeId] = {
            ...(styleFont ? { style: styleFont } : {}),
            ...(hasRuns ? { runs: runFonts } : {}),
          }
        }
        const TRANSPARENT_TEXT_FILL = 'color(srgb 0 0 0 / 0)'
        const resolveSolidColor = (s: Record<string, string>, spanOpacity = 1): string | undefined => {
          const raw = s.fill
          if (isSvgNone(raw)) return TRANSPARENT_TEXT_FILL
          const paintVal = resolveContextPaintValue(raw || '#000000', s)
          if (isSvgNone(paintVal)) return TRANSPARENT_TEXT_FILL
          if (paintVal.startsWith('url(')) return undefined
          const fillOp = svgFraction(s['fill-opacity'] || '1', 'fill-opacity')
          const parsed = colorWithAlpha(paintVal)
          return svgStopOpacity(parsed.color, parsed.alpha * fillOp * spanOpacity)
        }
        type TextSegment = {
          text: string
          style: Record<string, string>
          fontSize: number
          weight: number
          italic: boolean
          letterSpacing: number
          underline: boolean
          strikethrough: boolean
          fontFamily?: string
          solidColor?: string
          spanOpacity: number
          preserveSpace: boolean
          link?: string
        }
        type TextPathBinding = {
          network: Network
          bounds: { x: number; y: number; width: number; height: number }
          arcLength: number
          startOffset: number
          reverse: boolean
          normal: number
        }
        type TextChunk = {
          x: number
          y: number
          anchor: 'start' | 'center' | 'end'
          segments: TextSegment[]
          baseStyle: Record<string, string>
          paintStyle: Record<string, string>
          baseFontSize: number
          textPath?: TextPathBinding
        }
        const isSpacePreserved = (targetEl: Element, targetPres: { inline: SvgStyle; fromStylesheet: SvgStyle }, fallback: boolean): boolean => {
          const ws = (targetPres.inline['white-space'] || targetPres.fromStylesheet['white-space'] || targetEl.getAttribute('white-space') || '').trim().toLowerCase()
          if (ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces') return true
          if (ws === 'normal' || ws === 'nowrap' || ws === 'pre-line') return false
          const xs = (targetEl.getAttribute('xml:space') || '').trim().toLowerCase()
          if (xs === 'preserve') return true
          if (xs === 'default') return false
          return fallback
        }
        let rootPreserveSpace = false
        for (let anc: Element | null = el; anc; anc = anc.parentElement) {
          const xs = (anc.getAttribute('xml:space') || '').trim().toLowerCase()
          if (xs === 'preserve' || xs === 'default') { rootPreserveSpace = xs === 'preserve'; break }
        }
        const preserveSpace = isSpacePreserved(el, pres, rootPreserveSpace)
        const chunks: TextChunk[] = []
        const rootDx = parseSvgCoordFirst(el, 'dx', { percentBase: viewport.width, emBase: elFontSize, remBase: rootFontSize }) ?? 0
        const rootDy = parseSvgCoordFirst(el, 'dy', { percentBase: viewport.height, emBase: elFontSize, remBase: rootFontSize }) ?? 0
        let curX = (parseSvgCoordFirst(el, 'x', { percentBase: viewport.width, emBase: elFontSize, remBase: rootFontSize }) ?? 0) + rootDx
        let curY = (parseSvgCoordFirst(el, 'y', { percentBase: viewport.height, emBase: elFontSize, remBase: rootFontSize }) ?? 0) + rootDy
        let currentChunk: TextChunk | null = null
        let hasTextInChunk = false
        const ensureChunk = (chunkStyle: Record<string, string>, chunkFontSize: number) => {
          if (!currentChunk) {
            currentChunk = {
              x: curX,
              y: curY,
              anchor: parseSvgTextAnchor(chunkStyle['text-anchor']),
              segments: [],
              baseStyle: chunkStyle,
              paintStyle: style,
              baseFontSize: chunkFontSize,
            }
            chunks.push(currentChunk)
          }
          return currentChunk
        }
        const makeSegment = (
          text: string,
          segStyle: Record<string, string>,
          resolvedFontSize: number,
          resolvedWeight?: number,
          link?: string,
          spanOpacity = 1,
          segPreserveSpace = preserveSpace,
        ): TextSegment => {
          const fontSize = Number.isFinite(resolvedFontSize) && resolvedFontSize > 0 ? Math.min(4096, Math.max(1, resolvedFontSize)) : 16
          const deco = parseSvgTextDecoration(segStyle['text-decoration'])
          const segment: TextSegment = {
            text,
            style: segStyle,
            fontSize,
            weight: resolvedWeight ?? parseSvgFontWeight(segStyle['font-weight']),
            italic: isSvgItalic(segStyle['font-style']),
            letterSpacing: parseSvgLetterSpacing(segStyle['letter-spacing'], fontSize),
            underline: deco.underline,
            strikethrough: deco.strikethrough,
            fontFamily: parseSvgFontFamily(segStyle['font-family']),
            solidColor: resolveSolidColor(segStyle, spanOpacity),
            spanOpacity,
            preserveSpace: segPreserveSpace,
          }
          if (link) segment.link = link
          return segment
        }
        const resolveTextPathBinding = (tpEl: Element, tpFontSize: number): TextPathBinding | null => {
          const hrefRaw = (tpEl.getAttribute('href') || tpEl.getAttribute('xlink:href') || '').trim()
          const inlinePathData = (tpEl.getAttribute('path') || '').trim()
          let subpaths: SvgSubpath[] | null = null
          let label = hrefRaw || 'path'
          if (hrefRaw) {
            if (!hrefRaw.startsWith('#')) throw new Error('SVG 外部引用不能导入')
            const targetEl = xml.getElementById(hrefRaw.slice(1))
            if (!targetEl) {
              warnings.add(`SVG textPath 路径引用 ${label} 无效或为空，已跳过`)
              return null
            }
            subpaths = elementToSubpaths(targetEl, tpFontSize)
            if (subpaths && targetEl.hasAttribute('transform')) {
              const targetTransform = svgTransform(targetEl.getAttribute('transform') || '')
              subpaths = transformSubpaths(subpaths, targetTransform)
            }
          } else if (inlinePathData) {
            subpaths = parseSvgPathSubpaths(inlinePathData)
          } else {
            warnings.add(`SVG textPath 路径引用 ${label} 无效或为空，已跳过`)
            return null
          }
          const nonEmpty = (subpaths || []).filter(sp => sp.segments.length > 0)
          if (!nonEmpty.length) {
            warnings.add(`SVG textPath 路径引用 ${label} 无效或为空，已跳过`)
            return null
          }
          if (nonEmpty.length > 1) {
            warnings.add('SVG textPath 引用包含多段路径，已仅沿首段连续路径排布文字')
          }
          const sp = nonEmpty[0]
          const arcLength = subpathArcLength(sp)
          if (!Number.isFinite(arcLength) || arcLength < 1e-6) {
            warnings.add(`SVG textPath 路径引用 ${label} 无效或为空，已跳过`)
            return null
          }
          const pathNet = singleSubpathToNetwork(sp)
          if (!pathNet.edges.length) {
            warnings.add(`SVG textPath 路径引用 ${label} 无效或为空，已跳过`)
            return null
          }
          const b = JSON.parse(
            geometry_bounds_json(
              JSON.stringify({ id: uid(), kind: 'vector', width: 100, height: 100, network: pathNet }),
              '[1,0,0,1,0,0]',
            ),
          ) as { x: number; y: number; width: number; height: number } | null
          if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) {
            warnings.add(`SVG textPath 路径引用 ${label} 无效或为空，已跳过`)
            return null
          }
          for (const v of pathNet.vertices) {
            v.x -= b.x
            v.y -= b.y
          }
          for (const e of pathNet.edges) {
            for (const p of [e.c1, e.c2]) {
              if (p) {
                p.x -= b.x
                p.y -= b.y
              }
            }
          }
          const rawStartOffset = (tpEl.getAttribute('startOffset') || '').trim()
          let startOffset = 0
          if (rawStartOffset) {
            startOffset = rawStartOffset.endsWith('%')
              ? svgFraction(rawStartOffset, 'startOffset') * arcLength
              : svgLength(rawStartOffset, 'startOffset', {
                  percentBase: arcLength,
                  emBase: tpFontSize,
                  remBase: rootFontSize,
                })
          }
          const side = (tpEl.getAttribute('side') || '').trim().toLowerCase()
          const reverse = side === 'right'
          return { network: pathNet, bounds: b, arcLength, startOffset, reverse, normal: 0 }
        }
        const collectTextPathSegments = (
          containerEl: Element,
          parentStyle: Record<string, string>,
          relDepth: number,
          parentWeight: number,
          containerFontSize: number,
          targetChunk: TextChunk,
          activeLink?: string,
          spanOpacity = 1,
          curPreserveSpace = preserveSpace,
        ) => {
          for (const childNode of Array.from(containerEl.childNodes)) {
            if (childNode.nodeType === 3) {
              const raw = childNode.nodeValue || ''
              if (!raw) continue
              if (!curPreserveSpace && targetChunk.segments.length === 0 && /^\s*$/.test(raw)) continue
              targetChunk.segments.push(makeSegment(raw, parentStyle, containerFontSize, parentWeight, activeLink, spanOpacity, curPreserveSpace))
            } else if (childNode.nodeType === 1) {
              const childEl = childNode as Element
              admitElement(depth + relDepth)
              const childTag = childEl.localName
              if (['title', 'desc', 'metadata'].includes(childTag)) continue
              if (childTag !== 'tspan' && childTag !== 'a') {
                if (budget.strictTree) throw new Error(`SVG ${childTag} 尚不能转换为可编辑图层`)
                warnings.add(`SVG 文本子节点 ${childTag} 暂不支持，已跳过`)
                continue
              }
              const childLink = childTag === 'a' ? svgAnchorLink(childEl) : activeLink
              const childPres = svgPresentation(childEl, parentStyle, classStyles, opacity)
              if (childPres.display === 'none') continue
              const childFontSize = parseSvgFontSize(ownDeclaredProperty(childPres, childEl, 'font-size'), containerFontSize, rootFontSize)
              const childOwnWeight = ownDeclaredProperty(childPres, childEl, 'font-weight')
              const childWeight = childOwnWeight
                ? parseSvgFontWeight(childOwnWeight, parentWeight)
                : parentWeight
              collectTextPathSegments(childEl, childPres.style, relDepth + 1, childWeight, childFontSize, targetChunk, childLink, spanOpacity * childPres.opacity, isSpacePreserved(childEl, childPres, curPreserveSpace))
            }
          }
        }
        const collectText = (
          containerEl: Element,
          parentStyle: Record<string, string>,
          relDepth: number,
          parentWeight: number,
          containerFontSize: number,
          activeLink?: string,
          spanOpacity = 1,
          curPreserveSpace = preserveSpace,
        ) => {
          for (const childNode of Array.from(containerEl.childNodes)) {
            if (childNode.nodeType === 3) {
              const raw = childNode.nodeValue || ''
              if (!raw) continue
              if (!curPreserveSpace && !hasTextInChunk && /^\s*$/.test(raw)) continue
              const chunk = ensureChunk(parentStyle, containerFontSize)
              chunk.segments.push(makeSegment(raw, parentStyle, containerFontSize, parentWeight, activeLink, spanOpacity, curPreserveSpace))
              hasTextInChunk = true
            } else if (childNode.nodeType === 1) {
              const childEl = childNode as Element
              admitElement(depth + relDepth)
              const childTag = childEl.localName
              if (['title', 'desc', 'metadata'].includes(childTag)) continue
              if (childTag === 'textPath') {
                const childPres = svgPresentation(childEl, parentStyle, classStyles, opacity)
                if (childPres.display === 'none') continue
                const childFontSize = parseSvgFontSize(ownDeclaredProperty(childPres, childEl, 'font-size'), containerFontSize, rootFontSize)
                const childOwnWeight = ownDeclaredProperty(childPres, childEl, 'font-weight')
                const childWeight = childOwnWeight
                  ? parseSvgFontWeight(childOwnWeight, parentWeight)
                  : parentWeight
                const binding = resolveTextPathBinding(childEl, childFontSize)
                if (!binding) continue
                const tpChunk: TextChunk = {
                  x: binding.bounds.x,
                  y: binding.bounds.y,
                  anchor: parseSvgTextAnchor(childPres.style['text-anchor']),
                  segments: [],
                  baseStyle: childPres.style,
                  paintStyle: childPres.style,
                  baseFontSize: childFontSize,
                  textPath: binding,
                }
                collectTextPathSegments(childEl, childPres.style, relDepth + 1, childWeight, childFontSize, tpChunk, activeLink, spanOpacity * childPres.opacity, isSpacePreserved(childEl, childPres, curPreserveSpace))
                chunks.push(tpChunk)
                currentChunk = null
                hasTextInChunk = false
                continue
              }
              if (childTag !== 'tspan' && childTag !== 'a') {
                if (budget.strictTree) throw new Error(`SVG ${childTag} 尚不能转换为可编辑图层`)
                warnings.add(`SVG 文本子节点 ${childTag} 暂不支持，已跳过`)
                continue
              }
              const childLink = childTag === 'a' ? svgAnchorLink(childEl) : activeLink
              const childPres = svgPresentation(childEl, parentStyle, classStyles, opacity)
              if (childPres.display === 'none') continue
              const childFontSize = parseSvgFontSize(ownDeclaredProperty(childPres, childEl, 'font-size'), containerFontSize, rootFontSize)
              const childOwnWeight = ownDeclaredProperty(childPres, childEl, 'font-weight')
              const childWeight = childOwnWeight
                ? parseSvgFontWeight(childOwnWeight, parentWeight)
                : parentWeight
              const tx = parseSvgCoordFirst(childEl, 'x', { percentBase: viewport.width, emBase: childFontSize, remBase: rootFontSize })
              const ty = parseSvgCoordFirst(childEl, 'y', { percentBase: viewport.height, emBase: childFontSize, remBase: rootFontSize })
              const tdx = parseSvgCoordFirst(childEl, 'dx', { percentBase: viewport.width, emBase: childFontSize, remBase: rootFontSize })
              const tdy = parseSvgCoordFirst(childEl, 'dy', { percentBase: viewport.height, emBase: childFontSize, remBase: rootFontSize })
              const hasRelativeDx = hasTextInChunk && tx === undefined && tdx !== undefined && Math.abs(tdx) > 1e-4 && !!currentChunk
              const prevChunkAdvance = hasRelativeDx && currentChunk
                ? currentChunk.segments.reduce((acc, seg) => acc + estimateSvgTextWidth(seg.text, seg.fontSize, seg.letterSpacing), 0)
                : 0
              const nextX = hasRelativeDx && currentChunk
                ? currentChunk.x + prevChunkAdvance + (tdx ?? 0)
                : (tx !== undefined ? tx : curX) + (tdx ?? 0)
              const nextY = (ty !== undefined ? ty : curY) + (tdy ?? 0)
              const startsNewLine = hasTextInChunk && (
                (ty !== undefined && Math.abs(nextY - curY) > 1e-4) ||
                (tdy !== undefined && Math.abs(tdy) > 1e-4) ||
                (tx !== undefined && Math.abs(nextX - curX) > 1e-4) ||
                hasRelativeDx
              )
              if (startsNewLine) {
                currentChunk = null
                hasTextInChunk = false
              }
              curX = nextX
              curY = nextY
              if (!hasTextInChunk && currentChunk) {
                currentChunk.x = curX
                currentChunk.y = curY
                currentChunk.anchor = parseSvgTextAnchor(childPres.style['text-anchor'])
                currentChunk.baseStyle = childPres.style
                currentChunk.baseFontSize = childFontSize
              }
              collectText(childEl, childPres.style, relDepth + 1, childWeight, childFontSize, childLink, spanOpacity * childPres.opacity, isSpacePreserved(childEl, childPres, curPreserveSpace))
            }
          }
        }
        const rootTextWeight = parseSvgFontWeight(style['font-weight'])
        collectText(el, style, 1, rootTextWeight, elFontSize, anchorLink)
        const effectiveChunks =
          chunks.length > 1 && chunks.some(c => c.textPath)
            ? chunks.filter(c => c.textPath || c.segments.some(s => s.text.trim().length > 0))
            : chunks
        const textVectorEffect = (ownDeclaredProperty(pres, el, 'vector-effect') || '').trim().toLowerCase()
        const textUniformScale = textVectorEffect === 'non-scaling-stroke' ? uniformScaleOf(elCtm) : null
        if (textVectorEffect && !['none', 'inherit', 'non-scaling-stroke'].includes(textVectorEffect)) {
          warnings.add(`SVG vector-effect=${textVectorEffect} 暂不支持无损导入，已按普通缩放描边保留`)
        }

        const populateTextNode = (target: DesignNode, chunk: TextChunk, applyOwnPaint: boolean): { x: number; y: number } => {
          const segs = collapseTextChunkWhitespace(chunk.segments)
          const fullText = segs.map(s => s.text).join('')
          const primary = segs[0] ?? makeSegment('', chunk.baseStyle, chunk.baseFontSize)
          const maxFontSize = segs.length ? Math.max(...segs.map(s => s.fontSize)) : primary.fontSize
          const baseFontId = resolveEmbeddedFontId(primary.fontFamily)
          target.text = fullText
          target.fontSize = primary.fontSize
          target.textStyle = {
            ...defaultTextStyle(),
            fontId: baseFontId,
            weight: primary.weight,
            letterSpacing: primary.letterSpacing,
            align: chunk.anchor,
          }
          let styleSourceFont: string | undefined
          if (primary.fontFamily && baseFontId === 'default') {
            styleSourceFont = primary.fontFamily
            warnings.add(`字体 ${primary.fontFamily} 需要在导入后匹配；当前使用内置字体`)
          }
          // Layer paint follows the containing <text>/<textPath>, not whichever
          // <tspan> happened to provide the first character. Per-span fills are
          // emitted as run colors below; unrepresentable per-span strokes fail
          // closed instead of leaking onto unrelated text.
          const singleSpanOpacity = segs.length === 1 ? primary.spanOpacity : 1
          let textPaintStyle = segs.length > 1 ? chunk.paintStyle : primary.style
          let baseColor = resolveSolidColor(textPaintStyle, singleSpanOpacity)
          if (segs.length > 1 && baseColor === TRANSPARENT_TEXT_FILL) {
            const visible = segs.find(s => s.solidColor !== undefined && s.solidColor !== TRANSPARENT_TEXT_FILL)
            if (visible) {
              textPaintStyle = visible.style
              baseColor = resolveSolidColor(textPaintStyle, 1)
            }
          }
          const needsRuns = fullText.length > 0 && segs.some(s =>
            s.italic || s.underline || s.strikethrough || s.link !== undefined ||
            s.weight !== primary.weight ||
            s.fontSize !== primary.fontSize ||
            s.letterSpacing !== primary.letterSpacing ||
            s.fontFamily !== primary.fontFamily ||
            (s.solidColor !== undefined && s.solidColor !== baseColor),
          )
          const runFonts: Record<string, string> = {}
          if (needsRuns) {
            const boundaries = graphemeBoundaries(fullText)
            const runs: TextRun[] = []
            let offset = 0
            for (const seg of segs) {
              const start = offset
              const end = offset + seg.text.length
              offset = end
              if (end <= start) continue
              if (!boundaries.has(start) || !boundaries.has(end)) continue
              const runFontId = seg.fontFamily && seg.fontFamily !== primary.fontFamily
                ? resolveEmbeddedFontId(seg.fontFamily) : undefined
              const run: TextRun = { start, end }
              if (seg.italic) run.italic = true
              if (seg.underline) run.underline = true
              if (seg.strikethrough) run.strikethrough = true
              if (seg.weight !== primary.weight) run.weight = seg.weight
              if (seg.fontSize !== primary.fontSize) run.fontSize = seg.fontSize
              if (seg.letterSpacing !== primary.letterSpacing) run.letterSpacing = seg.letterSpacing
              if (seg.solidColor !== undefined && seg.solidColor !== baseColor) run.color = seg.solidColor
              if (seg.link) run.link = seg.link
              if (runFontId && runFontId !== 'default') run.fontId = runFontId
              const runIndex = runs.length
              runs.push(run)
              if (seg.fontFamily && seg.fontFamily !== primary.fontFamily && runFontId === 'default') {
                runFonts[String(runIndex)] = seg.fontFamily
                warnings.add(`字体 ${seg.fontFamily} 需要在导入后匹配；当前使用内置字体`)
              }
            }
            if (runs.length) target.textRuns = runs
          }
          recordFontSource(target.id, styleSourceFont, runFonts)
          let localBox: { x: number; y: number }
          if (chunk.textPath) {
            const tp = chunk.textPath
            const anchorAdjust =
              chunk.anchor === 'center' ? -tp.arcLength * 0.5 : chunk.anchor === 'end' ? -tp.arcLength : 0
            const tpOffset = tp.startOffset + anchorAdjust
            if (!withinSvgCoordLimit(tpOffset) || !withinSvgCoordLimit(tp.arcLength)) {
              throw localizedRuntimeError('SVG 变换超出有限数值范围')
            }
            target.textPath = {
              network: tp.network,
              offset: tpOffset,
              normal: tp.normal,
              reverse: tp.reverse,
            }
            target.width = Math.max(1, tp.arcLength)
            target.height = Math.max(1, maxFontSize * 1.35)
            localBox = { x: tp.bounds.x, y: tp.bounds.y }
          } else {
            target.width = estimateSvgTextWidth(fullText, maxFontSize, primary.letterSpacing)
            target.height = maxFontSize * 1.35
            const baseline = (primary.style['dominant-baseline'] || '').trim().toLowerCase()
            let topY = chunk.y - maxFontSize
            if (baseline && !['auto', 'alphabetic', 'inherit', 'no-change', 'reset-size', 'use-script'].includes(baseline)) {
              if (baseline === 'central' || baseline === 'middle') topY = chunk.y - target.height / 2
              else if (baseline === 'hanging' || baseline === 'text-before-edge' || baseline === 'text-top') topY = chunk.y
              else if (baseline === 'text-after-edge' || baseline === 'text-bottom') topY = chunk.y - target.height
              else if (baseline === 'mathematical') topY = chunk.y - target.height * 0.55
              warnings.add(`SVG 文本基线 dominant-baseline=${baseline} 已近似换算，请核对垂直位置`)
            }
            localBox = {
              x: chunk.anchor === 'center' ? chunk.x - target.width / 2
                : chunk.anchor === 'end' ? chunk.x - target.width : chunk.x,
              y: topY,
            }
          }
          if (applyOwnPaint) {
            let strokeStyle = primary.style
            if (segs.length > 1) {
              const strokeKey = (seg: TextSegment) => {
                const rawStroke = seg.style.stroke ? resolveContextPaintValue(seg.style.stroke, seg.style) : ''
                if (!rawStroke || isSvgNone(rawStroke)) return 'none'
                const rawWidth = svgLength(seg.style['stroke-width'] || '1', 'stroke-width', {
                  percentBase: viewportDiagonal,
                  emBase: seg.fontSize,
                  remBase: rootFontSize,
                })
                if (rawWidth < 0) throw new Error('SVG stroke-width 不能为负数')
                return JSON.stringify([
                  rawStroke.startsWith('url(') ? rawStroke : colorWithAlpha(rawStroke),
                  rawWidth,
                  seg.style['stroke-opacity'] || '1',
                  seg.style['stroke-linecap'] || 'butt',
                  seg.style['stroke-linejoin'] || 'miter',
                  seg.style['stroke-miterlimit'] || '4',
                  seg.style['stroke-dasharray'] || '',
                  seg.style['stroke-dashoffset'] || '0',
                  seg.spanOpacity,
                ])
              }
              const firstStroke = strokeKey(segs[0])
              if (segs.some(seg => strokeKey(seg) !== firstStroke)) {
                throw new Error('SVG <text> 内不同 <tspan> 的描边样式不一致，暂不能无损导入；请将文字转换为轮廓')
              }
              strokeStyle = segs[0].style
            }
            const fillVal = resolveContextPaintValue(textPaintStyle.fill || '#000000', textPaintStyle)
            if (!isSvgNone(fillVal)) {
              target.fills = [makePaint(fillVal, target, localBox, svgFraction(textPaintStyle['fill-opacity'] || '1', 'fill-opacity') * singleSpanOpacity)]
            }
            const strokeVal = strokeStyle.stroke ? resolveContextPaintValue(strokeStyle.stroke, strokeStyle) : ''
            if (strokeVal && !isSvgNone(strokeVal)) {
              const rawWidth = svgLength(strokeStyle['stroke-width'] || '1', 'stroke-width', {
                percentBase: viewportDiagonal,
                emBase: primary.fontSize,
                remBase: rootFontSize,
              })
              if (rawWidth < 0) throw new Error('SVG stroke-width 不能为负数')
              const strokeScale = textUniformScale ?? 1
              const s = stroke('#000000', rawWidth / strokeScale)
              const strokeSpanOpacity = segs.length > 0 ? segs[0].spanOpacity : 1
              s.paint = makePaint(strokeVal, target, localBox, svgFraction(strokeStyle['stroke-opacity'] || '1', 'stroke-opacity') * strokeSpanOpacity)
              s.cap = (strokeStyle['stroke-linecap'] || 'butt').trim().toLowerCase() as typeof s.cap
              s.join = (strokeStyle['stroke-linejoin'] || 'miter').trim().toLowerCase() as typeof s.join
              const rawDash = svgStrokeDasharray(strokeStyle['stroke-dasharray'] || '', viewportDiagonal)
              s.dash = strokeScale !== 1 ? scaleDashString(rawDash, 1 / strokeScale) : rawDash
              s.dashOffset =
                svgLength(strokeStyle['stroke-dashoffset'] || '0', 'stroke-dashoffset', {
                  percentBase: viewportDiagonal,
                  emBase: primary.fontSize,
                  remBase: rootFontSize,
                }) / strokeScale
              if (strokeStyle['stroke-miterlimit']) {
                const limit = svgNumber(strokeStyle['stroke-miterlimit'], 'stroke-miterlimit')
                if (limit < 1 || limit > 1000) throw Error('SVG stroke-miterlimit 超出可编辑范围')
                if (limit !== 4) s.miterLimit = limit
              }
              target.strokes = [s]
            }
          }
          return localBox
        }

        const wrapTextForPaintOrder = (textNode: DesignNode, paintOrderStyle: Record<string, string>): DesignNode => {
          const order = parseSvgPaintOrder(paintOrderStyle['paint-order'])
          if (textNode.fills.length && textNode.strokes.length && order.indexOf('stroke') < order.indexOf('fill')) {
            const grp = node('group', 0, 0, textNode.width, textNode.height)
            grp.name = textNode.name
            grp.fills = []
            grp.strokes = []
            grp.transform = textNode.transform
            grp.opacity = textNode.opacity
            grp.blend = textNode.blend
            grp.effects = textNode.effects
            grp.visible = textNode.visible
            const strokeChild = cloneGeometryNode(textNode)
            strokeChild.name = `${textNode.name} / stroke`
            strokeChild.fills = []
            const fillChild = cloneGeometryNode(textNode)
            fillChild.name = `${textNode.name} / fill`
            fillChild.strokes = []
            storeNode(strokeChild)
            storeNode(fillChild)
            grp.children = [strokeChild.id, fillChild.id]
            return grp
          }
          return textNode
        }

        if (effectiveChunks.length <= 1) {
          const singleChunk: TextChunk = effectiveChunks[0] ?? {
            x: curX,
            y: curY,
            anchor: parseSvgTextAnchor(style['text-anchor']),
            segments: [],
            baseStyle: style,
            paintStyle: style,
            baseFontSize: elFontSize,
          }
          const singleBox = populateTextNode(n, singleChunk, true)
          n.transform = multiply(n.transform, translate(singleBox.x, singleBox.y))
          const outNode = wrapTextForPaintOrder(n, singleChunk.baseStyle)
          storeNode(outNode)
          parent.push(outNode.id)
          return attachMask(el, outNode, parent, singleBox, style, depth, elFontSize, outNode !== n)
        } else {
          n.kind = 'group'
          n.fills = []
          n.strokes = []
          storeNode(n)
          parent.push(n.id)
          for (let i = 0; i < effectiveChunks.length; i++) {
            const lineNode = node('text')
            lineNode.name = `${n.name} ${i + 1}`
            lineNode.fills = []
            lineNode.strokes = []
            lineNode.visible = n.visible
            const lineBox = populateTextNode(lineNode, effectiveChunks[i], true)
            lineNode.transform = translate(lineBox.x, lineBox.y)
            const outLine = wrapTextForPaintOrder(lineNode, effectiveChunks[i].baseStyle)
            storeNode(outLine)
            n.children.push(outLine.id)
          }
          return attachMask(el, n, parent, { x: 0, y: 0 }, style, depth, elFontSize)
        }
      }
    } else {
      let data = el.getAttribute('d') || ''
      if (tag === 'line')
        data = `M${length(el, 'x1', 0, elFontSize)} ${length(el, 'y1', 0, elFontSize)}L${length(el, 'x2', 0, elFontSize)} ${length(el, 'y2', 0, elFontSize)}`
      else if (tag === 'polygon' || tag === 'polyline')
        data = 'M' + (el.getAttribute('points') || '') + (tag === 'polygon' ? 'Z' : '')
      else if (tag !== 'path') throw new Error(`SVG ${tag} 尚不支持`)
      const fillRule: 'evenodd' | 'nonzero' =
        ((inClipPath ? style['clip-rule'] : style['fill-rule']) || '').trim().toLowerCase() === 'evenodd' ? 'evenodd' : 'nonzero'
      const resolvedFillForGeom = inClipPath ? '#ffffff' : resolveContextPaintValue(style.fill || '#000000', style)
      const pathCommands = parseSvgPathCommands(data)
      const parsedSubpaths = subpathsFromCommands(pathCommands)
      const useOpenFillGeometry =
        (tag === 'path' || tag === 'polyline') &&
        !isSvgNone(resolvedFillForGeom) &&
        hasOpenFillableSubpath(parsedSubpaths)
      if (useOpenFillGeometry) {
        const rawGeom = subpathsToVectorGeometry(parsedSubpaths, fillRule, 0, 0, true)
        const b = JSON.parse(
          geometry_bounds_json(
            JSON.stringify({ id: n.id, kind: n.kind, width: n.width, height: n.height, vectorGeometry: rawGeom }),
            '[1,0,0,1,0,0]',
          ),
        ) as { x: number; y: number; width: number; height: number } | null
        if (b) {
          box.x = b.x
          box.y = b.y
          n.width = Math.max(0.01, b.width)
          n.height = Math.max(0.01, b.height)
          n.vectorGeometry = subpathsToVectorGeometry(parsedSubpaths, fillRule, b.x, b.y, true)
        } else {
          n.vectorGeometry = rawGeom
        }
      } else {
        n.network = networkFromCommands(pathCommands)
        n.network.fillRule = fillRule
        // The import worker initializes WASM before loading layout fonts.
        // Its picking context may not exist yet. Query the same exact path
        // extrema directly, before normalizing vertices and paint coordinates.
        const b = JSON.parse(geometry_bounds_json(JSON.stringify({
          id:n.id,kind:n.kind,width:n.width,height:n.height,network:n.network,
        }), '[1,0,0,1,0,0]')) as {x:number;y:number;width:number;height:number}|null
        if (b) {
          box.x = b.x
          box.y = b.y
          n.width = Math.max(0.01, b.width)
          n.height = Math.max(0.01, b.height)
          for (const v of n.network.vertices) {
            v.x -= b.x
            v.y -= b.y
          }
          for (const e of n.network.edges)
            for (const p of [e.c1, e.c2])
              if (p) {
                p.x -= b.x
                p.y -= b.y
              }
        }
      }
      // Attach parsed subpaths for downstream marker / non-scaling-stroke processing.
      ;(n as DesignNode & { __svgSubpaths?: SvgSubpath[] }).__svgSubpaths = parsedSubpaths
    }
    const shapeSubpaths = (n as DesignNode & { __svgSubpaths?: SvgSubpath[] }).__svgSubpaths
    delete (n as DesignNode & { __svgSubpaths?: SvgSubpath[] }).__svgSubpaths
    n.transform = multiply(n.transform, translate(box.x, box.y))
    if (inClipPath) {
      n.fills = [{ ...paint(), color: '#ffffff', opacity: 1 }]
      n.strokes = []
      storeNode(n)
      parent.push(n.id)
      return attachMask(el, n, parent, box, style, depth, elFontSize)
    }
    let patternFillGroup: DesignNode | null = null
    if (tag === 'image') {
      const rawHref = (el.getAttribute('href') || el.getAttribute('xlink:href') || '').trim()
      if (/^data:/i.test(rawHref)) {
        const embeddedMatch = /^data:image\/(png|jpeg|jpg|webp|gif)(?:;[^,;]+)*;base64,([\s\S]+)$/i.exec(rawHref)
        if (!embeddedMatch) {
          throw new Error('SVG 图片必须内嵌 PNG/JPEG/WebP/GIF')
        }
        const canonicalMime = (embeddedMatch[1].toLowerCase() === 'jpg' ? 'jpeg' : embeddedMatch[1].toLowerCase()) as 'png' | 'jpeg' | 'webp' | 'gif'
        const compactBase64 = embeddedMatch[2].replace(/\s+/g, '')
        if (!hasValidEmbeddedRasterHeader(canonicalMime, compactBase64)) {
          throw new Error('SVG 内嵌图片数据无效或已损坏')
        }
        const compactHref = `data:image/${canonicalMime};base64,${compactBase64}`
        let embeddedSize: [number, number]
        try {
          embeddedSize = verifyEmbeddedRaster(compactHref)
        } catch {
          throw new Error('SVG 内嵌图片数据无效或已损坏')
        }
        const aspect = (el.getAttribute('preserveAspectRatio') || 'xMidYMid meet').trim().replace(/\s+/g, ' ').replace(/^defer /, '')
        // Any standard <align> <meetOrSlice> pair maps to stretch/contain/cover.
        if (!/^(?:none|(?:xMin|xMid|xMax)(?:YMin|YMid|YMax)(?: (?:meet|slice))?)$/.test(aspect))
          throw new Error('SVG 图片的 preserveAspectRatio 无效；原文件未修改')
        const fit: Paint['fit'] = aspect === 'none' ? 'stretch' : aspect.endsWith('slice') ? 'cover' : 'contain'
        const imagePaint: Paint = { ...paint('#ffffff', 'image'), image: compactHref, fit }
        if (fit !== 'stretch' && n.width > 0 && n.height > 0) {
          const align = aspect.split(' ')[0]
          const mode = aspect.endsWith('slice') ? 'slice' : 'meet'
          const ax = align.includes('xMax') ? 1 : align.includes('xMid') ? 0.5 : 0
          const ay = align.includes('YMax') ? 1 : align.includes('YMid') ? 0.5 : 0
          const [iw, ih] = embeddedSize
          const scale = mode === 'slice'
            ? Math.max(n.width / iw, n.height / ih)
            : Math.min(n.width / iw, n.height / ih)
          const scaledW = iw * scale
          const scaledH = ih * scale
          const offsetX = ax === 0 ? 0 : (n.width - scaledW) * ax
          const offsetY = ay === 0 ? 0 : (n.height - scaledH) * ay
          const centeredX = (n.width - scaledW) * 0.5
          const centeredY = (n.height - scaledH) * 0.5
          const tolerance = 1e-9 * Math.max(1, n.width, n.height)
          if (Math.abs(offsetX - centeredX) > tolerance || Math.abs(offsetY - centeredY) > tolerance) {
            // Paint transforms map image UV [0,1] to normalized node coordinates.
            // The node rectangle itself clips slice overflow; no centered fallback.
            const transform: Matrix = [
              scaledW / n.width,
              0,
              0,
              scaledH / n.height,
              offsetX / n.width,
              offsetY / n.height,
            ]
            const determinant = transform[0] * transform[3] - transform[1] * transform[2]
            if (transform.every(value => Number.isFinite(value) && Math.abs(value) <= 1e7) && determinant >= 1e-12) {
              imagePaint.transform = transform
            } else {
              warnings.add('SVG 图片 preserveAspectRatio 锚点超出可编辑精度范围，已按居中导入')
            }
          }
        }
        n.fills = [imagePaint]
      } else {
        if (budget.strictTree) throw new Error('SVG 图片必须内嵌 PNG/JPEG/WebP/GIF')
        warnings.add('SVG 外链图片已替换为占位图层（未加载外部链接）')
        n.fills = [paint('#e5e7eb')]
        const placeholderStroke = stroke('#9ca3af', 1)
        placeholderStroke.dash = '4 3'
        n.strokes = [placeholderStroke]
      }
    } else {
      const resolvedFill = resolveContextPaintValue(style.fill || '#000000', style)
      if (!isSvgNone(resolvedFill)) {
        const fillOpacity = svgFraction(style['fill-opacity'] || '1', 'fill-opacity')
        if (!Number.isFinite(fillOpacity) || fillOpacity < 0 || fillOpacity > 1) {
          throw new Error('SVG 绘制透明度必须为 0–1')
        }
        if (resolvedFill.startsWith('url(')) {
          const targetRef = ref(resolvedFill)
          if (targetRef.localName === 'pattern') {
            patternFillGroup = buildPatternFillGroup(targetRef, n, box, elCtm, fillOpacity, depth)
          } else {
            n.fills = [gradient(targetRef, n, box, viewport, fillOpacity)]
          }
        } else {
          n.fills = [makePaint(resolvedFill, n, box, fillOpacity)]
        }
      }
    }
    const rawStrokeWidth = svgLength(style['stroke-width'] || '1', 'stroke-width', {
      percentBase: viewportDiagonal,
      emBase: elFontSize,
      remBase: rootFontSize,
    })
    if (rawStrokeWidth < 0) throw new Error('SVG stroke-width 不能为负数')
    const vectorEffect = (ownDeclaredProperty(pres, el, 'vector-effect') || '').trim().toLowerCase()
    if (vectorEffect && !['none', 'inherit', 'non-scaling-stroke'].includes(vectorEffect)) {
      warnings.add(`SVG vector-effect=${vectorEffect} 暂不支持无损导入，已按普通缩放描边保留`)
    }
    let bakedStrokeNode: DesignNode | null = null
    let effectiveStrokeWidthForMarkers = rawStrokeWidth
    const resolvedStroke = style.stroke ? resolveContextPaintValue(style.stroke, style) : ''
    if (resolvedStroke && !isSvgNone(resolvedStroke)) {
      const s = stroke('#000000', rawStrokeWidth)
      s.paint = makePaint(resolvedStroke, n, box, svgFraction(style['stroke-opacity'] || '1', 'stroke-opacity'))
      s.cap = (style['stroke-linecap'] || 'butt').trim().toLowerCase() as typeof s.cap
      s.join = (style['stroke-linejoin'] || 'miter').trim().toLowerCase() as typeof s.join
      let pathLengthScale = 1
      if (['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse'].includes(tag)) {
        const rawPathLength = el.getAttribute('pathLength')
        if (rawPathLength !== null && rawPathLength.trim() !== '') {
          const declaredPathLength = svgNumber(rawPathLength, 'pathLength')
          if (!(declaredPathLength > 0)) throw new Error('SVG pathLength 必须为正数')
          const measuredSubpaths =
            shapeSubpaths ??
            (tag === 'rect'
              ? [rectSubpath(box.x, box.y, n.width, n.height, n.radii[0])]
              : tag === 'circle' || tag === 'ellipse'
                ? [ellipseSubpath(box.x + n.width / 2, box.y + n.height / 2, n.width / 2, n.height / 2)]
                : [])
          const actualLength = measuredSubpaths.reduce((sum, sp) => sum + subpathArcLength(sp), 0)
          if (actualLength > 0) {
            pathLengthScale = actualLength / declaredPathLength
            if (!Number.isFinite(pathLengthScale)) throw new Error('SVG pathLength 超出可编辑范围')
          }
        }
      }
      s.dash = svgStrokeDasharray(style['stroke-dasharray'] || '', viewportDiagonal)
      s.dashOffset = svgLength(style['stroke-dashoffset'] || '0', 'stroke-dashoffset', {
        percentBase: viewportDiagonal,
        emBase: elFontSize,
        remBase: rootFontSize,
      })
      if (pathLengthScale !== 1) {
        if (s.dash) s.dash = scaleDashString(s.dash, pathLengthScale)
        s.dashOffset *= pathLengthScale
      }
      if (style['stroke-miterlimit']) {
        const limit = svgNumber(style['stroke-miterlimit'], 'stroke-miterlimit')
        if (limit < 1 || limit > 1000) throw Error('SVG stroke-miterlimit 超出可编辑范围')
        if (limit !== 4) s.miterLimit = limit
      }
      if (n.kind === 'rectangle' && (s.paint.kind === 'linear' || s.paint.kind === 'radial')) {
        // Preserve an inactive Sketch preference only. A third-party edit
        // introducing real SVG dashes must never turn on native centering.
        if (!s.dash && el.getAttribute('data-futureox-center-dashes') === 'true') s.centerDashes = true
      }
      if (vectorEffect === 'non-scaling-stroke') {
        const uniformScale = uniformScaleOf(elCtm)
        if (uniformScale !== null) {
          s.width = rawStrokeWidth / uniformScale
          if (s.dash) s.dash = scaleDashString(s.dash, 1 / uniformScale)
          s.dashOffset = s.dashOffset / uniformScale
          effectiveStrokeWidthForMarkers = s.width
          n.strokes = [s]
        } else {
          const linear: Matrix = [elCtm[0], elCtm[1], elCtm[2], elCtm[3], 0, 0]
          const det = linear[0] * linear[3] - linear[1] * linear[2]
          const srcSubpaths =
            shapeSubpaths ??
            (tag === 'rect'
              ? [rectSubpath(box.x, box.y, n.width, n.height, n.radii[0])]
              : tag === 'circle' || tag === 'ellipse'
                ? [ellipseSubpath(box.x + n.width / 2, box.y + n.height / 2, n.width / 2, n.height / 2)]
                : null)
          if (srcSubpaths && Number.isFinite(det) && Math.abs(det) >= 1e-12) {
            const invLinear = inverse(linear)
            const bakedSubpaths = transformSubpaths(srcSubpaths, linear)
            const rawBakedGeom = subpathsToVectorGeometry(bakedSubpaths, 'nonzero', 0, 0, false)
            const bBaked = JSON.parse(
              geometry_bounds_json(
                JSON.stringify({ id: uid(), kind: 'vector', width: 100, height: 100, vectorGeometry: rawBakedGeom }),
                '[1,0,0,1,0,0]',
              ),
            ) as { x: number; y: number; width: number; height: number } | null
            if (bBaked && [bBaked.x, bBaked.y, bBaked.width, bBaked.height].every(Number.isFinite)) {
              const strokeNode = node('vector', 0, 0, Math.max(0.01, bBaked.width), Math.max(0.01, bBaked.height))
              strokeNode.name = `${n.name} / stroke`
              strokeNode.fills = []
              strokeNode.strokes = [s]
              strokeNode.vectorGeometry = subpathsToVectorGeometry(bakedSubpaths, 'nonzero', bBaked.x, bBaked.y, false)
              strokeNode.transform = multiply(
                translate(-box.x, -box.y),
                multiply(invLinear, translate(bBaked.x, bBaked.y)),
              )
              bakedStrokeNode = strokeNode
            } else {
              n.strokes = [s]
            }
          } else {
            n.strokes = [s]
          }
        }
      } else {
        n.strokes = [s]
      }
    }
    const markerLayerIds =
      (tag === 'path' || tag === 'line' || tag === 'polyline' || tag === 'polygon') && shapeSubpaths
        ? expandSvgMarkers(
            style,
            shapeSubpaths,
            box,
            elCtm,
            effectiveStrokeWidthForMarkers,
            n.strokes[0] ?? null,
            depth,
          )
        : []
    const paintOrder = parseSvgPaintOrder(style['paint-order'])
    const hasFillLayer = patternFillGroup !== null || n.fills.length > 0
    const hasStrokeLayer = bakedStrokeNode !== null || n.strokes.length > 0
    const reversedStrokeFill =
      hasFillLayer && hasStrokeLayer && paintOrder.indexOf('stroke') < paintOrder.indexOf('fill')
    const needsWrapper =
      patternFillGroup !== null ||
      bakedStrokeNode !== null ||
      markerLayerIds.length > 0 ||
      reversedStrokeFill

    if (!needsWrapper) {
      storeNode(n)
      parent.push(n.id)
      return attachMask(el, n, parent, box, style, depth, elFontSize)
    }

    const wrapper = node('group', 0, 0, n.width, n.height)
    wrapper.name = n.name
    wrapper.fills = []
    wrapper.strokes = []
    wrapper.transform = n.transform
    wrapper.opacity = n.opacity
    wrapper.blend = n.blend
    wrapper.effects = n.effects
    wrapper.visible = n.visible

    const fillIds: string[] = []
    if (patternFillGroup) {
      fillIds.push(patternFillGroup.id)
    } else if (n.fills.length > 0) {
      const fillNode = cloneGeometryNode(n)
      fillNode.name = `${n.name} / fill`
      fillNode.strokes = []
      storeNode(fillNode)
      fillIds.push(fillNode.id)
    }

    const strokeIds: string[] = []
    if (bakedStrokeNode) {
      storeNode(bakedStrokeNode)
      strokeIds.push(bakedStrokeNode.id)
    } else if (n.strokes.length > 0) {
      const strokeNode = cloneGeometryNode(n)
      strokeNode.name = `${n.name} / stroke`
      strokeNode.fills = []
      storeNode(strokeNode)
      strokeIds.push(strokeNode.id)
    }

    for (const layer of paintOrder) {
      if (layer === 'fill') wrapper.children.push(...fillIds)
      else if (layer === 'stroke') wrapper.children.push(...strokeIds)
      else if (layer === 'markers') wrapper.children.push(...markerLayerIds)
    }

    storeNode(wrapper)
    parent.push(wrapper.id)
    return attachMask(el, wrapper, parent, box, style, depth, elFontSize, true)
  }
  frame.name = name
  frame.fills = []
  frame.clip = true
  // Apply opacity once to the viewport group, never once per overlapping child.
  frame.opacity = rootPresentation.opacity
  frame.visible = rootPresentation.display !== 'none'
  storeNode(frame)
  doc.pages[0].children = [frame.id]
  try {
    for (const e of root.children)
      visit(e, frame.children, rootPresentation.style, 0, rootFontSize, rootPresentation.opacity)
  } finally {
    imageVerifier?.free()
  }
  if (vb) {
    const m = svgViewportTransform(vb, frame.width, frame.height, root.getAttribute('preserveAspectRatio'))
    for (const id of frame.children) {
      const nextTransform = multiply(m, doc.nodes[id].transform)
      if (!nextTransform.every(withinSvgCoordLimit)) throw localizedRuntimeError('SVG 变换超出有限数值范围')
      doc.nodes[id].transform = nextTransform
    }
  }
  collapseSvgWrappers(doc, frame.id, collapsibleWrappers, namedInternalUseWrappers)
  const nodes = Object.values(doc.nodes)
  let hasSchema37Text = false, hasListText = false, hasItalicRun = false, hasVectorGeometry = false, hasTextPath = false
  for (const item of nodes) {
    if (!hasSchema37Text && schema37Node(item)) hasSchema37Text = true
    if (!hasListText && (Boolean(item.textStyle?.list) ||
        item.textRuns?.some(r => r.paragraph?.list && r.paragraph.list !== 'none'))) hasListText = true
    if (!hasItalicRun && item.textRuns?.some(r => r.italic)) hasItalicRun = true
    if (!hasVectorGeometry && item.vectorGeometry !== undefined) hasVectorGeometry = true
    if (!hasTextPath && item.textPath !== undefined) hasTextPath = true
    if (hasSchema37Text && hasListText && hasItalicRun && hasVectorGeometry && hasTextPath) break
  }
  doc.schemaVersion = hasSchema37Text
    ? 37
    : hasListText
      ? 33
    : hasItalicRun
      ? 27
    : hasSchema21Features(doc, nodes)
      ? 21
      : hasSchema20Features(doc, nodes)
        ? 20
        : hasVectorGeometry
          ? 16
          : editableText
            ? 15
            : hasTextPath
              ? 10
              : hasStrokeMarkers(doc, nodes)
                ? 8
                : 4
  assignSvgProfile(doc)
  if (doc.schemaVersion < INDIVIDUAL_STROKE_SCHEMA && hasSchema38Features(doc, nodes)) doc.schemaVersion = INDIVIDUAL_STROKE_SCHEMA
  if (doc.schemaVersion < GRADIENT_SPREAD_SCHEMA && hasSchema42Features(doc, nodes)) doc.schemaVersion = GRADIENT_SPREAD_SCHEMA
  if (doc.schemaVersion < TEXT_BASELINE_OFFSET_SCHEMA && hasSchema43Features(doc, nodes)) doc.schemaVersion = TEXT_BASELINE_OFFSET_SCHEMA
  return { document: doc, warnings: [...warnings] }
}
