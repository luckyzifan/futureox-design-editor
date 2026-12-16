import { identity, paint, type Matrix, type Paint } from './model'
import { multiply } from './geometry'
import { svgAbsoluteLength, svgFraction, svgLength } from './svg-values'
import { svgPresentation, type SvgStyle, type SvgStylesheet } from './svg-presentation'
import { svgStopOpacity, type ParsedSvgColor } from './svg-color'
import { originalSvgRamp } from './svg-perceptual'

type Template = { attributes: Map<string, string>; stops: Element[]; parsedStops?: Paint['stops']; mode?:'oklab'|'oklch'; opacity?:number; matrix?: Matrix }
const attributes = ['gradientUnits', 'gradientTransform', 'spreadMethod', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'fx', 'fy', 'fr']
const isGradient = (element: Element) => ['linearGradient', 'radialGradient'].includes(element.localName)

function specifiedColor(value: string | undefined): string | undefined {
  const keyword = value?.trim().toLowerCase()
  if (!keyword || ['inherit', 'unset', 'currentcolor'].includes(keyword)) return undefined
  return keyword === 'initial' ? '#000000' : value
}

/** SVG interpolates straight sRGB channels and opacity independently. The
 * editable kernel preserves that ordering only for an explicit RGB ramp;
 * premultiplied stops would darken every interval where both the colour and
 * alpha change. */
function needsStraightRamp(stops: Paint['stops']) {
  const alpha = (color: string) => {
    const match = /\/([^)]*)\)$/.exec(color)
    return match ? Number(match[1]) : 1
  }
  const channels = (color: string) => color.replace(/\s*\/[^)]*\)$/, ')')
  return new Set(stops.map(stop => alpha(stop.color))).size > 1 &&
    new Set(stops.map(stop => channels(stop.color))).size > 1
}

/** Resolve local template chains once per import, never external resources. */
export function svgGradientParser(
  xml: Document,
  color: (value: string) => ParsedSvgColor | string,
  transform: (value: string) => Matrix,
  classStyles: SvgStylesheet | ReadonlyMap<string, SvgStyle>,
  rootFontSize = 16,
) {
  const cache = new Map<Element, Template>()
  const resolve = (element: Element): Template => {
    const cached = cache.get(element)
    if (cached) return cached
    // This inherited property follows the defining XML tree, not the painted
    // shape or the href template's attribute fallback chain.
    let ancestor: Element | null = element
    while (ancestor) {
      const inline = svgPresentation(ancestor).inline
      const interpolation = inline['color-interpolation'] || ancestor.getAttribute('color-interpolation')
      if (interpolation && interpolation !== 'inherit') {
        if (!['sRGB', 'auto'].includes(interpolation)) throw new Error('SVG 渐变 color-interpolation 暂不能无损导入；原文件未修改')
        break
      }
      ancestor = ancestor.parentElement
    }
    const chain: Element[] = [], seen = new Set<Element>()
    let at: Element | null = element
    while (at) {
      if (!isGradient(at)) throw new Error(`不支持的 SVG 渐变模板 ${at.localName}`)
      if (seen.has(at)) throw new Error('SVG 渐变模板循环引用')
      if (chain.length >= 64) throw new Error('SVG 渐变模板超过 64 层')
      seen.add(at)
      chain.push(at)
      const href = at.getAttribute('href') ?? at.getAttribute('xlink:href')
      if (href === null) break
      if (!/^#[^\s#]+$/.test(href)) throw new Error('SVG 渐变外部引用不能导入')
      at = xml.getElementById(href.slice(1))
      if (!at) throw new Error(`缺少 SVG 渐变模板 ${href}`)
    }
    const result: Template = { attributes: new Map(), stops: [] }
    for (const item of chain) {
      const inline = svgPresentation(item).inline
      if (inline.transform || inline['transform-origin']) throw new Error('SVG 渐变 CSS 变换暂不能无损导入；请使用 gradientTransform')
      for (const key of attributes) if (!result.attributes.has(key) && item.hasAttribute(key)) result.attributes.set(key, item.getAttribute(key)!)
      if (!result.stops.length) {
        const content = Array.from(item.children).filter(child => !['title', 'desc', 'metadata'].includes(child.localName))
        if (content.some(child => child.localName !== 'stop')) throw new Error('SVG 渐变包含尚不支持的动态或非色标内容')
        const original=originalSvgRamp(item,content)
        if(original){
          if(item!==element)throw Error('SVG 渐变引用已更改，无法安全恢复原始插值')
          result.parsedStops=original.stops
          result.mode=original.mode
          result.opacity=original.opacity
        }else if (content.length > 64) throw new Error('SVG 渐变超过 64 个色标；不能无损缩减')
        result.stops = content
      }
    }
    cache.set(element, result)
    return result
  }
  return (element: Element, size: { width: number; height: number }, box: { x: number; y: number }, viewport: { width: number; height: number }, opacity: number): Paint => {
    if (!isGradient(element)) throw new Error(`不支持的 SVG 填充 ${element.localName}`)
    const template = resolve(element), radial = element.localName === 'radialGradient'
    if(template.mode && opacity!==template.opacity)
      throw Error('SVG 填充不透明度已更改，无法安全恢复原始插值')
    const attr = (key: string, fallback: string) => template.attributes.get(key) ?? fallback
    const units = attr('gradientUnits', 'objectBoundingBox')
    if (!['objectBoundingBox', 'userSpaceOnUse'].includes(units)) throw new Error(`不支持的 SVG 渐变坐标单位 ${units}`)
    const spreadMethod = attr('spreadMethod', 'pad').trim()
    if (!['pad', 'repeat', 'reflect'].includes(spreadMethod))
      throw new Error(`SVG 渐变 spreadMethod=${spreadMethod} 不支持；原文件未修改`)
    if (radial && spreadMethod !== 'pad')
      throw new Error('SVG 径向渐变的 repeat / reflect 扩展模式暂不能无损导入；原文件未修改')
    const gradientMatrix = template.matrix ??= transform(attr('gradientTransform', ''))
    const user = units === 'userSpaceOnUse'
    const coordinate = (value: string, axis: 'x' | 'y' | 'r') => {
      const source = value.trim()
      if (!user) return svgFraction(source, '渐变坐标')
      const reference = axis === 'x' ? viewport.width : axis === 'y' ? viewport.height : Math.hypot(viewport.width, viewport.height) / Math.SQRT2
      if (!source.endsWith('%')) {
        return /em$/i.test(source) ? svgLength(source, '渐变坐标', { percentBase: reference, emBase: rootFontSize, remBase: rootFontSize }) : svgAbsoluteLength(source, '渐变坐标')
      }
      return svgFraction(source, '渐变坐标') * reference
    }
    if (!template.parsedStops) {
      let previousOffset = 0
      let inheritedColor: string | undefined
      template.parsedStops = template.stops.map(stop => {
        const { inline, fromStylesheet, style } = svgPresentation(stop, {}, classStyles)
        const opacity = svgFraction(inline['stop-opacity'] || fromStylesheet['stop-opacity'] || stop.getAttribute('stop-opacity') || '1', 'stop-opacity')
        const offset = Math.max(previousOffset, Math.min(1, Math.max(0, svgFraction(stop.getAttribute('offset') || '0', '渐变 offset'))))
        previousOffset = offset
        let value = inline['stop-color'] || fromStylesheet['stop-color'] || stop.getAttribute('stop-color') || '#000000'
        if (value.trim().toLowerCase() === 'currentcolor') {
          const stopColor = specifiedColor(style.color)
          if (stopColor) value = stopColor
          else {
            if (inheritedColor === undefined) {
              // Match Chromium and librsvg: referenced stops inherit from
              // their defining gradient's XML tree.
              for (let owner = stop.parentElement; owner; owner = owner.parentElement) {
                inheritedColor = specifiedColor(svgPresentation(owner, {}, classStyles).style.color)
                if (inheritedColor !== undefined) break
              }
              inheritedColor ??= '#000000'
            }
            value = inheritedColor
          }
        }
        const parsed = color(value)
        const baseColor = typeof parsed === 'string' ? parsed : parsed.color
        const effectiveOpacity = typeof parsed === 'string' ? opacity : parsed.alpha * opacity
        return { offset, color: svgStopOpacity(baseColor, effectiveOpacity) }
      })
      if (!template.parsedStops.length) throw new Error('SVG 渐变没有色标')
      if (template.parsedStops.length === 1) template.parsedStops.push({ ...template.parsedStops[0], offset: 1 })
    }
    // Never share mutable stops between independently editable layer paints.
    const stops = template.parsedStops.map(stop => ({ ...stop }))
    let basis: Matrix
    if (radial) {
      const cx = coordinate(attr('cx', '50%'), 'x'), cy = coordinate(attr('cy', '50%'), 'y'), r = coordinate(attr('r', '50%'), 'r')
      const fx = coordinate(attr('fx', attr('cx', '50%')), 'x'), fy = coordinate(attr('fy', attr('cy', '50%')), 'y')
      if (fx !== cx || fy !== cy || coordinate(attr('fr', '0'), 'r') !== 0) throw new Error('当前 SVG 导入不支持偏心或非零焦点半径的径向渐变')
      if (r < 0) throw new Error('SVG 径向渐变半径不能为负数')
      if (r === 0) return { ...paint(stops.at(-1)!.color), opacity }
      basis = [2 * r, 0, 0, 2 * r, cx - r, cy - r]
    } else {
      const x = coordinate(attr('x1', '0%'), 'x'), y = coordinate(attr('y1', '0%'), 'y')
      const dx = coordinate(attr('x2', '100%'), 'x') - x, dy = coordinate(attr('y2', '0%'), 'y') - y
      if (dx === 0 && dy === 0) return { ...paint(stops.at(-1)!.color), opacity }
      basis = [dx, dy, -dy, dx, x, y]
    }
    if (size.width <= 0 || size.height <= 0) throw new Error('SVG 渐变需要非零图形边界')
    const normalize: Matrix = user ? [1 / size.width, 0, 0, 1 / size.height, -box.x / size.width, -box.y / size.height] : identity()
    // Preserve the whole affine basis. Reconstructing a perpendicular after
    // gradientTransform would change sheared/nonuniformly scaled gradients.
    const matrix = multiply(multiply(normalize, gradientMatrix), basis)
    const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2]
    if (!matrix.every(Number.isFinite) || !Number.isFinite(determinant) || Math.abs(determinant) < 1e-12)
      throw new Error('SVG 渐变变换无效或超出可编辑精度范围；原文件未修改')
    return { ...paint(stops[0].color, radial ? 'radial' : 'linear'), opacity, stops, transform: matrix,
      ...(spreadMethod !== 'pad' ? { spreadMethod: spreadMethod as 'repeat' | 'reflect' } : {}),
      ...(template.mode ? { colorInterpolation: template.mode }
        : needsStraightRamp(stops) ? { colorInterpolation: 'rgb' as const } : {}) }
  }
}
