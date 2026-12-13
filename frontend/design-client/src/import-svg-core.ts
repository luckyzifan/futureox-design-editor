import { readSvgEmbeddedFonts, EMBEDDED_FONT_WARNING } from './svg-font-embedding'
import { readEditableSvgText, EDITABLE_TEXT_WARNING } from './svg-editable-text'
import {
  blank,
  hasSchema20Features,
  hasSchema21Features,
  node,
  paint,
  stroke,
  identity,
  uid,
  defaultTextStyle,
  type DesignDocument,
  type DesignNode,
  type Effect,
  type Matrix,
  type Paint,
  type TextRun,
} from './model'
import { emptySystem } from './design-system'
import { multiply, translate, rotate } from './geometry'
import { geometry_bounds_json } from './generated/design-kernel/design_kernel'
import { parseSvgClassStylesheet, svgPaintValue, svgPresentation, svgRootPresentation, type SvgStyle } from './svg-presentation'
import { parseSvgViewBox, svgViewportTransform } from './import-svg-viewport'
import { pathNetwork } from './path-network'
import { svgAbsoluteLength, svgNumber, svgNumberList, svgFraction, svgStrokeDasharray } from './svg-values'
import { assignSvgProfile, svgColorParser, svgStopOpacity } from './svg-color'
import { svgGradientParser } from './svg-gradient'
export { pathNetwork } from './path-network'
export type ImportedDesign = { document: DesignDocument; warnings: string[]; droppedOccurrences?: number }

const GENERIC_FONT_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math',
  'fangsong', 'inherit', 'initial', 'unset',
])

function parseSvgFontFamily(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const tokens: string[] = []
  let current = '', quote: '"' | "'" | '' = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === '\\' && i + 1 < raw.length) { current += raw[++i]; continue }
      if (ch === quote) { quote = ''; continue }
      current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ',') {
      tokens.push(current.trim()); current = ''
    } else {
      current += ch
    }
  }
  tokens.push(current.trim())
  for (const token of tokens) {
    const clean = token.replace(/^['"]+|['"]+$/g, '').trim()
    if (!clean || GENERIC_FONT_FAMILIES.has(clean.toLowerCase())) continue
    return clean.slice(0, 200)
  }
  return undefined
}

function parseSvgFontWeight(raw: string | undefined, inherited = 400): number {
  const token = (raw || '').trim().toLowerCase()
  if (!token) return inherited
  if (token === 'normal') return 400
  if (token === 'bold') return 700
  if (token === 'bolder') return inherited < 350 ? 400 : inherited < 550 ? 700 : 900
  if (token === 'lighter') return inherited < 550 ? 100 : inherited < 750 ? 400 : 700
  const numeric = Number(token)
  if (Number.isFinite(numeric) && numeric >= 1) return Math.min(1000, Math.max(1, numeric))
  return inherited
}

function isSvgItalic(raw: string | undefined): boolean {
  return /^(?:italic|oblique)\b/i.test((raw || '').trim())
}

function parseSvgLetterSpacing(raw: string | undefined, fontSize: number): number {
  const token = (raw || '').trim().toLowerCase()
  if (!token || token === 'normal') return 0
  const em = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)em$/i.exec(token)
  if (em) {
    const value = Number(em[1]) * fontSize
    return Number.isFinite(value) ? Math.max(-1000, Math.min(1000, value)) : 0
  }
  try {
    const value = svgAbsoluteLength(token, 'letter-spacing')
    return Number.isFinite(value) ? Math.max(-1000, Math.min(1000, value)) : 0
  } catch {
    return 0
  }
}

function parseSvgTextAnchor(raw: string | undefined): 'start' | 'center' | 'end' {
  const token = (raw || '').trim().toLowerCase()
  if (token === 'middle') return 'center'
  if (token === 'end') return 'end'
  return 'start'
}

function parseSvgTextDecoration(raw: string | undefined): { underline: boolean; strikethrough: boolean } {
  const tokens = (raw || '').trim().toLowerCase().split(/\s+/)
  return { underline: tokens.includes('underline'), strikethrough: tokens.includes('line-through') }
}

function parseSvgCoordFirst(el: Element, key: string): number | undefined {
  const value = el.getAttribute(key)
  if (value === null || !value.trim()) return undefined
  const first = value.trim().split(/[\s,]+/)[0]
  return first ? svgAbsoluteLength(first, key) : undefined
}

function estimateSvgTextWidth(text: string, fontSize: number, letterSpacing: number): number {
  let units = 0, chars = 0
  for (const ch of text) {
    chars++
    const code = ch.codePointAt(0) || 0
    units += code > 0x2e7f ? 1 : ch === ' ' ? 0.35 : 0.62
  }
  return Math.max(1, units * fontSize + Math.max(0, chars - 1) * letterSpacing)
}

function graphemeBoundaries(text: string): Set<number> {
  const set = new Set([0, text.length])
  const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' })
  for (const part of segmenter.segment(text)) set.add(part.index)
  return set
}
const transformArities: Record<string, number[]> = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] }
export function svgTransform(value: string): Matrix {
  let result = identity(),
    end = 0, count = 0
  const source = value.trim(), operation = /([a-zA-Z]+)\s*\(([^()]*)\)/y
  while (end < source.length) {
    const separator = (end ? /^\s*(?:,\s*)?/ : /^\s*/).exec(source.slice(end))![0]
    end += separator.length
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
      case 'skewX':
        m = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0]
        break
      case 'skewY':
        m = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0]
        break
      default:
        throw new Error(`不支持的 SVG 变换 ${match[1]}`)
    }
    result = multiply(result, m)
    if (!result.every(Number.isFinite)) throw new Error('SVG 变换超出有限数值范围')
  }
  return result
}
export type SvgXmlParser = (source: string) => { xml: Document; xmlError: boolean }

export function importSvg(source: string, name = '导入 SVG', fonts?: DesignDocument['fonts'], budget: {sourceChars:number;fontBytes:number;strictTree?:boolean} = {sourceChars:16 * 1024 * 1024,fontBytes:4 * 1024 * 1024}, xmlParser?: SvgXmlParser): ImportedDesign {
  if (!Number.isSafeInteger(budget.sourceChars) || budget.sourceChars < 1 || budget.sourceChars > 48 * 1024 * 1024 || !Number.isSafeInteger(budget.fontBytes) || budget.fontBytes < 1 || budget.fontBytes > 24 * 1024 * 1024 || (budget.sourceChars > 16 * 1024 * 1024 || budget.fontBytes > 4 * 1024 * 1024) && !budget.strictTree) throw new Error('Invalid SVG import budget')
  if (source.length > budget.sourceChars || /<!DOCTYPE|<!ENTITY/i.test(source))
    throw new Error('SVG 大小或声明不受支持')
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
      throw new Error('SVG XML 解析器不可用')
    }
  } catch {
    throw new Error('SVG XML 格式无效，无法导入')
  }
  const root = xml?.documentElement
  if (xmlError || !root || xml.getElementsByTagNameNS('*', 'parsererror').length)
    throw new Error('SVG XML 格式无效，无法导入')
  if (root.localName !== 'svg')
    throw new Error('文件内容不是有效的 SVG 文档')
  if (Array.from(root.attributes).some((attribute) => /^on/i.test(attribute.name)))
    throw new Error('SVG 事件脚本不能导入')
  if (budget.strictTree) {
    const pending: Array<{element:Element;depth:number}> = [{element:root,depth:0}]; let count=0
    while (pending.length) {
      const {element,depth}=pending.pop()!
      if (++count>20000 || depth>64) throw new Error('SVG artifact node/depth budget exceeded')
      if (element.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('SVG artifact namespace is unsupported')
      const supportedStyle = new Set(['fill','fill-opacity','fill-rule','stroke','stroke-width','stroke-opacity','stroke-linecap','stroke-linejoin','stroke-dasharray','stroke-dashoffset','font-size','font-family','font-weight','font-style','letter-spacing','text-anchor','text-decoration','visibility','color','opacity','display'])
      for (const declaration of (element.getAttribute('style')||'').split(';').filter(Boolean)) {
        const colon=declaration.indexOf(':'), property=declaration.slice(0,colon).trim(), value=declaration.slice(colon+1).trim()
        if (colon<1 || !supportedStyle.has(property) && !(property==='mix-blend-mode'&&value==='normal') && !(property==='white-space'&&value==='pre') && !(property==='isolation'&&['auto','isolate'].includes(value))) throw new Error('Unsupported SVG artifact inline style')
      }
      for (const attribute of Array.from(element.attributes)) {
        if ((attribute.name === 'href' || attribute.name === 'xlink:href') && !attribute.value.startsWith('#') && !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(attribute.value)) throw new Error('SVG artifact external URL is forbidden')
        if (/url\(/i.test(attribute.value) && !/^url\(#[^\s)]+\)$/.test(attribute.value) && attribute.name !== 'data-text-model') throw new Error('SVG artifact external or complex URL is forbidden')
      }
      for (const child of Array.from(element.children)) pending.push({element:child,depth:depth+1})
    }
  }
  // Definitions are not painted during traversal, but must not conceal scripts.
  const forbiddenTags = budget.strictTree
    ? ['script','foreignObject','animate','animateTransform','set']
    : ['script','animate','animateTransform','set']
  const descendants = root.getElementsByTagName('*')
  for (let index = 0, count = descendants.length; index < count; index++) {
    // Indexed access avoids resolving the named property "item" against
    // every element for each iteration of a live HTMLCollection.
    const element = descendants[index]
    if (forbiddenTags.includes(element.localName) || Array.from(element.attributes).some(a => /^on/i.test(a.name))) throw new Error('SVG 动态或活动内容不能导入')
  }
  const rootPresentation = svgRootPresentation(root)
  const doc = blank(name),
    warnings = new Set<string>()
  fonts = readSvgEmbeddedFonts(root, fonts, budget.fontBytes, !budget.strictTree)
  doc.fonts = fonts
  const classStyles = new Map<string, SvgStyle>()
  if (!budget.strictTree) {
    for (const styleEl of Array.from(root.getElementsByTagNameNS('*', 'style'))) {
      if (styleEl.getAttribute('data-svg-font') === '1') continue
      if (styleEl.children.length) throw new Error('SVG style 尚不能转换为可编辑图层')
      const parsed = parseSvgClassStylesheet(styleEl.textContent || '')
      for (const [cls, props] of parsed) {
        classStyles.set(cls, { ...(classStyles.get(cls) || {}), ...props })
      }
    }
  }
  const editableFontWarning = Array.from(root.getElementsByTagNameNS('*', 'style')).some(style => style.getAttribute('data-svg-font') === '1')
    ? EMBEDDED_FONT_WARNING : EDITABLE_TEXT_WARNING
  let editableText = false
  let count = 0
  const admitElement = (depth: number) => {
    if (depth > 64 || ++count > 20000) throw new Error('SVG 节点或层级超限')
  }
  const length = (el: Element, key: string, fallback = 0) => {
    const value = el.getAttribute(key)
    if (value === null || value === '') return fallback
    const parsed = svgAbsoluteLength(value, key)
    if (['width', 'height', 'r', 'rx', 'ry'].includes(key) && parsed < 0) throw new Error(`SVG ${key} 不能为负数`)
    return parsed
  }
  const color = svgColorParser()
  const gradient = svgGradientParser(xml, color, svgTransform, classStyles)
  const ref = (value: string) => {
    const m = value.match(/^url\(#([^\s)]+)\)$/)
    const e = m && xml.getElementById(m[1])
    if (!e) throw new Error(`缺少 SVG 引用 ${value}`)
    return e
  }
  const resolveSvgFilterEffects = (filterValue: string): Effect[] => {
    const match = filterValue.trim().match(/^url\(#([^\s)]+)\)$/)
    const filterEl = match ? xml.getElementById(match[1]) : null
    if (!filterEl || filterEl.localName !== 'filter') {
      throw new Error('SVG 滤镜导入需要先展开；请在 Illustrator 中执行「对象 → 扩展外观」或导出为 PNG')
    }
    const primitives = Array.from(filterEl.children)
    if (primitives.length === 1 && primitives[0].localName === 'feGaussianBlur') {
      const raw = (primitives[0].getAttribute('stdDeviation') || '').trim().split(/[\s,]+/).filter(Boolean)
      const sx = raw.length ? Number(raw[0]) : NaN
      const sy = raw.length > 1 ? Number(raw[1]) : sx
      if (raw.length >= 1 && raw.length <= 2 && Number.isFinite(sx) && Number.isFinite(sy) && sx >= 0 && sy >= 0 && Math.abs(sx - sy) <= 1e-6) {
        return [{ id: uid(), kind: 'blur', visible: true, x: 0, y: 0, radius: sx * 2, spread: 0, color: '#000000', opacity: 1, amount: 0 }]
      }
    }
    if (primitives.length === 1 && primitives[0].localName === 'feDropShadow') {
      const p = primitives[0]
      const dx = Number(p.getAttribute('dx') ?? '2')
      const dy = Number(p.getAttribute('dy') ?? '2')
      const raw = (p.getAttribute('stdDeviation') || '2').trim().split(/[\s,]+/).filter(Boolean)
      const sx = Number(raw[0])
      const sy = raw.length > 1 ? Number(raw[1]) : sx
      const floodColor = color(p.getAttribute('flood-color') || '#000000')
      const floodOpacity = svgFraction(p.getAttribute('flood-opacity') || '1', 'flood-opacity')
      if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(sx) && Number.isFinite(sy) && sx >= 0 && Math.abs(sx - sy) <= 1e-6 && Number.isFinite(floodOpacity) && floodOpacity >= 0 && floodOpacity <= 1) {
        return [{ id: uid(), kind: 'shadow', visible: true, x: dx, y: dy, radius: sx * 2, spread: 0, color: floodColor, opacity: floodOpacity, amount: 0 }]
      }
    }
    throw new Error('SVG 滤镜包含暂不支持的复合原语；请在 Illustrator 中执行「对象 → 扩展外观」或导出为 PNG')
  }
  const makePaint = (
    value: string,
    n: DesignNode,
    box: { x: number; y: number },
    opacity: number,
  ): Paint => {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('SVG 绘制透明度必须为 0–1')
    if (!value.startsWith('url(')) return { ...paint(color(value)), opacity }
    return gradient(ref(value), n, box, viewport, opacity)
  }

  const attachMask = (
    el: Element,
    n: DesignNode,
    parent: string[],
    box: { x: number; y: number },
    style: Record<string, string>,
    depth: number,
  ) => {
    const inline = svgPresentation(el).inline
    const maskAttribute = inline.mask || el.getAttribute('mask'),
      clipAttribute = inline['clip-path'] || el.getAttribute('clip-path')
    const maskValue = maskAttribute && maskAttribute !== 'none' ? maskAttribute : null,
      clipValue = clipAttribute && clipAttribute !== 'none' ? clipAttribute : null
    if (!maskValue && !clipValue) return n.id
    if (maskValue && clipValue) throw new Error('请将同时含 mask 与 clip-path 的 SVG 拆成嵌套组')
    const definition = ref((maskValue || clipValue)!)
    const definitionType = clipValue ? 'clipPath' : 'mask'
    if (definition.localName !== definitionType)
      throw new Error(`SVG 裁切或蒙版导入失败，引用必须指向 ${definitionType} 定义`)
    const wrapper = node('group', 0, 0, n.width, n.height)
    wrapper.name = n.name + ' / ' + (maskValue ? '蒙版' : '裁剪')
    wrapper.fills = []
    wrapper.transform = n.transform
    n.transform = identity()
    wrapper.children = [n.id]
    const mask = node('group', 0, 0, n.width, n.height)
    mask.name = 'SVG mask'
    mask.fills = []
    mask.mask = true
    mask.maskType = clipValue
      ? 'alpha'
      : definition.getAttribute('mask-type') === 'alpha'
        ? 'alpha'
        : 'luminance'
    const units =
      definition.getAttribute(clipValue ? 'clipPathUnits' : 'maskContentUnits') || 'userSpaceOnUse'
    if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse')
      throw new Error(`不支持的 SVG 蒙版坐标单位 ${units}`)
    if (units === 'objectBoundingBox' && n.kind === 'group')
      throw new Error('SVG 容器的 objectBoundingBox 裁剪或蒙版内容暂不能无损导入，请先展开；原文件未修改')
    const definitionStyle = svgPresentation(definition).inline
    if (definitionStyle.transform || definitionStyle['transform-origin'])
      throw new Error('SVG 裁剪定义的 CSS 变换暂不能无损导入，请转换为 transform 属性')
    if (!clipValue && definition.hasAttribute('transform'))
      throw new Error('SVG mask 定义的 transform 暂不能无损导入，请将变换放入其内容组')
    const maskSpace: Matrix =
      units === 'objectBoundingBox' ? [n.width, 0, 0, n.height, 0, 0] : translate(-box.x, -box.y)
    mask.transform = multiply(maskSpace, svgTransform(definition.getAttribute('transform') || ''))
    doc.nodes[mask.id] = mask
    doc.nodes[wrapper.id] = wrapper
    wrapper.children.unshift(mask.id)
    for (const source of definition.children) {
      const child = source.cloneNode(true) as Element
      if (clipValue)
        for (const shape of [child, ...child.getElementsByTagName('*')]) {
          shape.setAttribute('fill', '#ffffff')
          shape.setAttribute('stroke', 'none')
          shape.removeAttribute('style')
          const rule = shape.getAttribute('clip-rule')
          if (rule) shape.setAttribute('fill-rule', rule)
        }
      visit(child, mask.children, style, depth + 1)
    }
    const at = parent.indexOf(n.id)
    parent.splice(at, 1, wrapper.id)
    return wrapper.id
  }
  const visit = (
    el: Element,
    parent: string[],
    inherited: Record<string, string>,
    depth = 0,
  ): string | undefined => {
    admitElement(depth)
    const tag = el.localName
    if (['defs', 'title', 'desc', 'metadata'].includes(tag)) return
    if (tag === 'style' && !budget.strictTree) return
    if (tag === 'svg')
      throw new Error('嵌套 SVG 视口暂不能无损导入，请先展开为单一视口；原文件未修改')
    if (tag === 'foreignObject') {
      if (budget.strictTree) throw new Error('SVG foreignObject 尚不能转换为可编辑图层')
      warnings.add('已跳过不支持的 SVG foreignObject 内容')
      return
    }
    if (['script', 'style', 'animate', 'animateTransform', 'set'].includes(tag))
      throw new Error(`SVG ${tag} 尚不能转换为可编辑图层`)
    if (Array.from(el.attributes).some((a) => /^on/i.test(a.name)))
      throw new Error('SVG 事件脚本不能导入')
    const { style, inline, opacity, display } = svgPresentation(el, inherited, classStyles)
    if ((inline.transform && inline.transform !== 'none') || inline['transform-origin'] || el.hasAttribute('transform-origin'))
      throw new Error('SVG CSS transform/transform-origin 暂不能无损导入，请转换为 transform 属性；原文件未修改')
    const transformValue = inline.transform === 'none' ? '' : el.getAttribute('transform') || ''
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('SVG opacity 必须为 0–1')
    const filterValue = (inline.filter || el.getAttribute('filter') || '').trim()
    const filterEffects = filterValue && filterValue !== 'none' ? resolveSvgFilterEffects(filterValue) : []
    if (tag === 'use') {
      const href = el.getAttribute('href') || el.getAttribute('xlink:href') || ''
      if (!href.startsWith('#')) throw new Error('SVG 外部引用不能导入')
      const target = xml.getElementById(href.slice(1))
      if (!target) throw new Error('SVG use 引用不存在')
      const g = node('group')
      g.fills = []
      g.opacity = opacity
      if (filterEffects.length) g.effects = filterEffects
      g.visible = display !== 'none'
      g.transform = multiply(
        svgTransform(transformValue),
        translate(length(el, 'x'), length(el, 'y')),
      )
      doc.nodes[g.id] = g
      parent.push(g.id)
      visit(target, g.children, style, depth + 1)
      return attachMask(el, g, parent, { x: 0, y: 0 }, style, depth)
    }
    const n = node(
      tag === 'g' || tag === 'svg'
        ? 'group'
        : tag === 'rect' || tag === 'image'
          ? 'rectangle'
          : tag === 'circle' || tag === 'ellipse'
            ? 'ellipse'
            : tag === 'text'
              ? 'text'
              : 'vector',
    )
    n.name = el.getAttribute('id') || tag
    n.fills = []
    n.strokes = []
    n.transform = svgTransform(transformValue)
    n.opacity = opacity
    if (filterEffects.length) n.effects = filterEffects
    // visibility inherits but may be overridden below a hidden container;
    // display:none suppresses the entire subtree and cannot be overridden.
    n.visible =
      display !== 'none' &&
      (tag === 'g' || tag === 'svg' || !['hidden', 'collapse'].includes(style.visibility))
    const box = { x: 0, y: 0 }
    if (tag === 'g' || tag === 'svg') {
      doc.nodes[n.id] = n
      parent.push(n.id)
      for (const child of el.children) visit(child, n.children, style, depth + 1)
      return attachMask(el, n, parent, box, style, depth)
    }
    if (tag === 'rect' || tag === 'image') {
      box.x = length(el, 'x')
      box.y = length(el, 'y')
      n.width = length(el, 'width')
      n.height = length(el, 'height')
      if (tag === 'rect') {
        const rx = length(el, 'rx', length(el, 'ry')), ry = length(el, 'ry', rx)
        if (rx !== ry)
          throw new Error('SVG 椭圆圆角暂不能无损导入，请先转换为路径；原文件未修改')
      }
      n.radii = [1, 1, 1, 1].map(() => length(el, 'rx', length(el, 'ry'))) as [
        number,
        number,
        number,
        number,
      ]
    } else if (tag === 'circle' || tag === 'ellipse') {
      const rx = length(el, tag === 'circle' ? 'r' : 'rx'),
        ry = length(el, tag === 'circle' ? 'r' : 'ry')
      n.width = rx * 2
      n.height = ry * 2
      box.x = length(el, 'cx') - rx
      box.y = length(el, 'cy') - ry
    } else if (tag === 'text') {
      if (readEditableSvgText(el, n, fonts, relativeDepth => admitElement(depth + relativeDepth))) {
        editableText = true
        warnings.add(editableFontWarning)
        warnings.add('Editable SVG imports its validated text model; unavailable font IDs use the built-in font. Visual equivalence is not guaranteed.')
      } else {
        const resolveEmbeddedFontId = (family: string | undefined): string => {
          if (!family || !doc.fonts) return 'default'
          const key = family.toLowerCase()
          const hit = Object.entries(doc.fonts).find(([, f]) => f.family.toLowerCase() === key || f.postscript?.toLowerCase() === key)
          return hit ? hit[0] : 'default'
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
        const resolveSolidColor = (s: Record<string, string>): string | undefined => {
          const raw = s.fill
          if (raw === 'none') return undefined
          const paintVal = svgPaintValue(raw || '#000000', s)
          if (paintVal.startsWith('url(')) return undefined
          const fillOp = svgFraction(s['fill-opacity'] || '1', 'fill-opacity')
          return svgStopOpacity(color(paintVal), fillOp)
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
        }
        type TextChunk = {
          x: number
          y: number
          anchor: 'start' | 'center' | 'end'
          segments: TextSegment[]
          baseStyle: Record<string, string>
        }
        const preserveSpace = el.getAttribute('xml:space') === 'preserve' || inline['white-space'] === 'pre'
        const hasElementChildren = el.children.length > 0
        const chunks: TextChunk[] = []
        let curX = parseSvgCoordFirst(el, 'x') ?? 0
        let curY = parseSvgCoordFirst(el, 'y') ?? 0
        let currentChunk: TextChunk | null = null
        let hasTextInChunk = false
        const ensureChunk = (chunkStyle: Record<string, string>) => {
          if (!currentChunk) {
            currentChunk = {
              x: curX,
              y: curY,
              anchor: parseSvgTextAnchor(chunkStyle['text-anchor']),
              segments: [],
              baseStyle: chunkStyle,
            }
            chunks.push(currentChunk)
          }
          return currentChunk
        }
        const makeSegment = (text: string, segStyle: Record<string, string>, resolvedWeight?: number): TextSegment => {
          const rawSize = Number.parseFloat(segStyle['font-size'] || '16')
          const fontSize = Number.isFinite(rawSize) && rawSize > 0 ? Math.min(4096, Math.max(1, rawSize)) : 16
          const deco = parseSvgTextDecoration(segStyle['text-decoration'])
          return {
            text,
            style: segStyle,
            fontSize,
            weight: resolvedWeight ?? parseSvgFontWeight(segStyle['font-weight']),
            italic: isSvgItalic(segStyle['font-style']),
            letterSpacing: parseSvgLetterSpacing(segStyle['letter-spacing'], fontSize),
            underline: deco.underline,
            strikethrough: deco.strikethrough,
            fontFamily: parseSvgFontFamily(segStyle['font-family']),
            solidColor: resolveSolidColor(segStyle),
          }
        }
        const collectText = (containerEl: Element, parentStyle: Record<string, string>, relDepth: number, parentWeight: number) => {
          for (const childNode of Array.from(containerEl.childNodes)) {
            if (childNode.nodeType === 3) {
              const raw = childNode.nodeValue || ''
              if (!raw) continue
              if (!preserveSpace && hasElementChildren && /^\s*$/.test(raw) && /[\r\n]/.test(raw)) continue
              const chunk = ensureChunk(parentStyle)
              chunk.segments.push(makeSegment(raw, parentStyle, parentWeight))
              hasTextInChunk = true
            } else if (childNode.nodeType === 1) {
              const childEl = childNode as Element
              admitElement(depth + relDepth)
              const childTag = childEl.localName
              if (['title', 'desc', 'metadata'].includes(childTag)) continue
              if (childTag !== 'tspan') {
                if (budget.strictTree) throw new Error(`SVG ${childTag} 尚不能转换为可编辑图层`)
                warnings.add(`SVG 文本子节点 ${childTag} 暂不支持，已跳过`)
                continue
              }
              const childPres = svgPresentation(childEl, parentStyle, classStyles)
              if (childPres.display === 'none') continue
              const childOwnWeight = childPres.inline['font-weight'] || childEl.getAttribute('font-weight')
              const childWeight = childOwnWeight && childOwnWeight !== 'inherit'
                ? parseSvgFontWeight(childOwnWeight, parentWeight)
                : parentWeight
              const tx = parseSvgCoordFirst(childEl, 'x')
              const ty = parseSvgCoordFirst(childEl, 'y')
              const tdx = parseSvgCoordFirst(childEl, 'dx')
              const tdy = parseSvgCoordFirst(childEl, 'dy')
              const nextX = (tx !== undefined ? tx : curX) + (tdx ?? 0)
              const nextY = (ty !== undefined ? ty : curY) + (tdy ?? 0)
              const startsNewLine = hasTextInChunk && (
                (ty !== undefined && Math.abs(nextY - curY) > 1e-4) ||
                (tdy !== undefined && Math.abs(tdy) > 1e-4) ||
                (tx !== undefined && Math.abs(nextX - curX) > 1e-4)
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
              }
              collectText(childEl, childPres.style, relDepth + 1, childWeight)
            }
          }
        }
        const rootTextWeight = parseSvgFontWeight(style['font-weight'])
        collectText(el, style, 1, rootTextWeight)

        const populateTextNode = (target: DesignNode, chunk: TextChunk, applyOwnPaint: boolean): { x: number; y: number } => {
          const segs = chunk.segments
          const fullText = segs.map(s => s.text).join('')
          const primary = segs[0] ?? makeSegment('', chunk.baseStyle)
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
          const baseColor = primary.solidColor
          const needsRuns = fullText.length > 0 && segs.some(s =>
            s.italic || s.underline || s.strikethrough ||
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
          target.width = estimateSvgTextWidth(fullText, maxFontSize, primary.letterSpacing)
          target.height = maxFontSize * 1.35
          const localBox = {
            x: chunk.anchor === 'center' ? chunk.x - target.width / 2
              : chunk.anchor === 'end' ? chunk.x - target.width : chunk.x,
            y: chunk.y - maxFontSize,
          }
          if (applyOwnPaint) {
            const paintStyle = primary.style
            if (paintStyle.fill !== 'none') {
              target.fills = [makePaint(svgPaintValue(paintStyle.fill || '#000000', paintStyle), target, localBox, svgFraction(paintStyle['fill-opacity'] || '1', 'fill-opacity'))]
            }
            if (paintStyle.stroke && paintStyle.stroke !== 'none') {
              const width = svgAbsoluteLength(paintStyle['stroke-width'] || '1', 'stroke-width')
              if (width < 0) throw new Error('SVG stroke-width 不能为负数')
              const s = stroke('#000000', width)
              s.paint = makePaint(svgPaintValue(paintStyle.stroke, paintStyle), target, localBox, svgFraction(paintStyle['stroke-opacity'] || '1', 'stroke-opacity'))
              s.cap = (paintStyle['stroke-linecap'] || 'butt') as typeof s.cap
              s.join = (paintStyle['stroke-linejoin'] || 'miter') as typeof s.join
              s.dash = svgStrokeDasharray(paintStyle['stroke-dasharray'] || '')
              s.dashOffset = svgAbsoluteLength(paintStyle['stroke-dashoffset'] || '0', 'stroke-dashoffset')
              target.strokes = [s]
            }
          }
          return localBox
        }

        if (chunks.length <= 1) {
          const singleChunk: TextChunk = chunks[0] ?? {
            x: curX,
            y: curY,
            anchor: parseSvgTextAnchor(style['text-anchor']),
            segments: [],
            baseStyle: style,
          }
          const singleBox = populateTextNode(n, singleChunk, true)
          n.transform = multiply(n.transform, translate(singleBox.x, singleBox.y))
          doc.nodes[n.id] = n
          parent.push(n.id)
          return attachMask(el, n, parent, singleBox, style, depth)
        } else {
          n.kind = 'group'
          n.fills = []
          n.strokes = []
          doc.nodes[n.id] = n
          parent.push(n.id)
          for (let i = 0; i < chunks.length; i++) {
            const lineNode = node('text')
            lineNode.name = `${n.name} ${i + 1}`
            lineNode.fills = []
            lineNode.strokes = []
            lineNode.visible = n.visible
            const lineBox = populateTextNode(lineNode, chunks[i], true)
            lineNode.transform = translate(lineBox.x, lineBox.y)
            doc.nodes[lineNode.id] = lineNode
            n.children.push(lineNode.id)
          }
          return attachMask(el, n, parent, { x: 0, y: 0 }, style, depth)
        }
      }
    } else {
      let data = el.getAttribute('d') || ''
      if (tag === 'line')
        data = `M${length(el, 'x1')} ${length(el, 'y1')}L${length(el, 'x2')} ${length(el, 'y2')}`
      else if (tag === 'polygon' || tag === 'polyline')
        data = 'M' + (el.getAttribute('points') || '') + (tag === 'polygon' ? 'Z' : '')
      else if (tag !== 'path') throw new Error(`SVG ${tag} 尚不支持`)
      n.network = pathNetwork(data)
      n.network.fillRule = style['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero'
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
    n.transform = multiply(n.transform, translate(box.x, box.y))
    if (tag === 'image') {
      const rawHref = (el.getAttribute('href') || el.getAttribute('xlink:href') || '').trim()
      const embeddedMatch = /^data:image\/(png|jpeg|webp);base64,([\s\S]+)$/i.exec(rawHref)
      const compactHref = embeddedMatch ? `data:image/${embeddedMatch[1].toLowerCase()};base64,${embeddedMatch[2].replace(/\s+/g, '')}` : ''
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(compactHref)) {
        if (budget.strictTree) throw new Error('SVG 图片必须内嵌 PNG/JPEG/WebP')
        warnings.add('SVG 外链图片已替换为占位图层（未加载外部链接）')
        n.fills = [paint('#e5e7eb')]
        const placeholderStroke = stroke('#9ca3af', 1)
        placeholderStroke.dash = '4 3'
        n.strokes = [placeholderStroke]
      } else {
        const aspect = (el.getAttribute('preserveAspectRatio') || 'xMidYMid meet').trim().replace(/\s+/g, ' ').replace(/^defer /, '')
        // Any standard <align> <meetOrSlice> pair maps to stretch/contain/cover.
        if (!/^(?:none|(?:xMin|xMid|xMax)(?:YMin|YMid|YMax)(?: (?:meet|slice))?)$/.test(aspect))
          throw new Error('SVG 图片的 preserveAspectRatio 无效；原文件未修改')
        n.fills = [
          {
            ...paint('#ffffff', 'image'),
            image: compactHref,
            fit: aspect === 'none' ? 'stretch' : aspect.endsWith('slice') ? 'cover' : 'contain',
          },
        ]
      }
    } else if (style.fill !== 'none')
      n.fills = [makePaint(svgPaintValue(style.fill || '#000000', style), n, box, svgFraction(style['fill-opacity'] || '1', 'fill-opacity'))]
    if (style.stroke && style.stroke !== 'none') {
      const width = svgAbsoluteLength(style['stroke-width'] || '1', 'stroke-width')
      if (width < 0) throw new Error('SVG stroke-width 不能为负数')
      const s = stroke('#000000', width)
      s.paint = makePaint(svgPaintValue(style.stroke, style), n, box, svgFraction(style['stroke-opacity'] || '1', 'stroke-opacity'))
      s.cap = (style['stroke-linecap'] || 'butt') as typeof s.cap
      s.join = (style['stroke-linejoin'] || 'miter') as typeof s.join
      s.dash = svgStrokeDasharray(style['stroke-dasharray'] || '')
      s.dashOffset = svgAbsoluteLength(style['stroke-dashoffset'] || '0', 'stroke-dashoffset')
      if (n.kind === 'rectangle' && (s.paint.kind === 'linear' || s.paint.kind === 'radial')) {
        if (style['stroke-miterlimit']) {
          const limit = svgNumber(style['stroke-miterlimit'], 'stroke-miterlimit')
          if (limit < 1 || limit > 1000) throw Error('SVG stroke-miterlimit 超出可编辑范围')
          if (limit !== 4) s.miterLimit = limit
        }
        // Preserve an inactive Sketch preference only. A third-party edit
        // introducing real SVG dashes must never turn on native centering.
        if (!s.dash && el.getAttribute('data-futureox-center-dashes') === 'true') s.centerDashes = true
      }
      n.strokes = [s]
    }
    doc.nodes[n.id] = n
    parent.push(n.id)
    return attachMask(el, n, parent, box, style, depth)
  }
  const vb = parseSvgViewBox(root.getAttribute('viewBox'))
  const frame = node(
    'frame',
    0,
    0,
    length(root, 'width', vb ? vb[2] : 800),
    length(root, 'height', vb ? vb[3] : 600),
  )
  if (frame.width <= 0 || frame.height <= 0) throw new Error('SVG 视口需要正的有限尺寸')
  const viewport = { width: vb?.[2] ?? frame.width, height: vb?.[3] ?? frame.height }
  frame.name = name
  frame.fills = []
  frame.clip = true
  // Apply opacity once to the viewport group, never once per overlapping child.
  frame.opacity = rootPresentation.opacity
  frame.visible = rootPresentation.display !== 'none'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  for (const e of root.children)
    visit(e, frame.children, rootPresentation.style)
  if (vb) {
    const m = svgViewportTransform(vb, frame.width, frame.height, root.getAttribute('preserveAspectRatio'))
    for (const id of frame.children) doc.nodes[id].transform = multiply(m, doc.nodes[id].transform)
  }
  const hasItalicRun = Object.values(doc.nodes).some(item => item.textRuns?.some(r => r.italic))
  doc.schemaVersion = hasItalicRun ? 27 : hasSchema21Features(doc) ? 21 : hasSchema20Features(doc) ? 20 : editableText ? 15 : 4
  assignSvgProfile(doc)
  return { document: doc, warnings: [...warnings] }
}
