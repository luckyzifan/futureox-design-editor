import { svgFraction } from './svg-values.ts'

type SvgAttributes = { getAttribute(name: string): string | null }
export type SvgStyle = Record<string, string>

const inheritedProperties = [
  'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'font-size', 'font-family', 'font-weight', 'font-style', 'letter-spacing', 'text-anchor', 'text-decoration',
  'visibility', 'color',
]
const allowedClassProperties = new Set([...inheritedProperties, 'opacity', 'display', 'mix-blend-mode'])
const MAX_SVG_STYLE_BYTES = 256 * 1024
const MAX_SVG_STYLE_RULES = 2048

/** Parse a bounded Illustrator-style class stylesheet (`.cls-1 { fill: #fff; }`).
 * Rejects empty sheets, tag/universal selectors, at-rules, `!important`, and
 * non-allowlisted properties so untrusted CSS fails closed with clear guidance. */
export function parseSvgClassStylesheet(css: string): Map<string, SvgStyle> {
  if (css.length > MAX_SVG_STYLE_BYTES) {
    throw new Error('SVG style 样式表超过 256 KiB 上限；请在 Illustrator 中以「表现属性」重新导出')
  }
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '').trim()
  if (!stripped) {
    throw new Error('SVG style 为空或尚不能转换为可编辑图层；请在 Illustrator 中以「表现属性」重新导出')
  }
  if (/@|!important\b|expression\s*\(|url\s*\(\s*['"]?(?!#)/i.test(stripped)) {
    throw new Error('SVG style 包含暂不支持的 CSS 规则或外部引用；请在 Illustrator 中选择「样式：表现属性」重新导出')
  }
  const rules = new Map<string, SvgStyle>()
  let cursor = 0
  let ruleCount = 0
  const ruleRe = /([^{}]+)\{([^{}]*)\}/gy
  while (cursor < stripped.length) {
    while (cursor < stripped.length && /\s/.test(stripped[cursor])) cursor++
    if (cursor >= stripped.length) break
    ruleRe.lastIndex = cursor
    const match = ruleRe.exec(stripped)
    if (!match) {
      throw new Error('SVG style 语法不受支持；请在 Illustrator 中选择「样式：表现属性」重新导出')
    }
    if (++ruleCount > MAX_SVG_STYLE_RULES) {
      throw new Error('SVG style 规则数量超过 2048 上限；请在 Illustrator 中选择「样式：表现属性」重新导出')
    }
    cursor = ruleRe.lastIndex
    const selectors = match[1].split(',').map(s => s.trim()).filter(Boolean)
    if (!selectors.length || selectors.some(s => !/^\.[A-Za-z_-][A-Za-z0-9_-]*$/.test(s))) {
      throw new Error('SVG style 仅支持类选择器（如 .cls-1）；请在 Illustrator 中选择「样式：表现属性」重新导出')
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
      if (!allowedClassProperties.has(prop) || !value) {
        throw new Error(`SVG style 属性 ${prop} 暂不支持无损导入；请在 Illustrator 中选择「样式：表现属性」重新导出`)
      }
      decls[prop] = value
    }
    for (const selector of selectors) {
      const className = selector.slice(1)
      rules.set(className, { ...(rules.get(className) || {}), ...decls })
    }
  }
  if (!rules.size) {
    throw new Error('SVG style 未包含可应用的类样式；请在 Illustrator 中选择「样式：表现属性」重新导出')
  }
  return rules
}

/** Presentation attributes inherit; opacity/display belong to one compositing node. */
export function svgPresentation(
  element: SvgAttributes,
  inherited: SvgStyle = {},
  classStyles?: ReadonlyMap<string, SvgStyle>,
) {
  const inline = Object.fromEntries((element.getAttribute('style') || '').split(';').flatMap(declaration => {
    const at = declaration.indexOf(':')
    if (at < 0) return []
    return [[declaration.slice(0, at).trim().toLowerCase(), declaration.slice(at + 1).trim()]]
  }))
  const fromClass: SvgStyle = {}
  if (classStyles && classStyles.size) {
    const rawClasses = (element.getAttribute('class') || '').trim()
    if (rawClasses) {
      for (const cls of rawClasses.split(/\s+/)) {
        const matched = classStyles.get(cls)
        if (matched) Object.assign(fromClass, matched)
      }
    }
  }
  const style = { ...inherited }
  for (const property of inheritedProperties) {
    const value = inline[property] || fromClass[property] || element.getAttribute(property)
    if (value && value !== 'inherit') style[property] = value
  }
  return {
    style,
    inline,
    opacity: svgFraction(inline.opacity || fromClass.opacity || element.getAttribute('opacity') || '1', 'opacity'),
    display: inline.display || fromClass.display || element.getAttribute('display') || '',
    mixBlendMode: (inline['mix-blend-mode'] || fromClass['mix-blend-mode'] || element.getAttribute('mix-blend-mode') || '').trim().toLowerCase(),
  }
}

/** Resolve at the painted node so a descendant's color can override currentColor. */
export function svgPaintValue(value: string, style: SvgStyle) {
  return value === 'currentColor' ? style.color || '#000000' : value
}

export function svgRootPresentation(root: SvgAttributes) {
  const presentation = svgPresentation(root, { fill: '#000000' })
  for (const property of ['transform', 'filter', 'mask', 'clip-path', 'mix-blend-mode']) {
    const value = presentation.inline[property] || root.getAttribute(property)
    if (value && value !== 'none' && !(property === 'mix-blend-mode' && value === 'normal')) {
      throw new Error(`SVG 根元素 ${property} 暂不支持无损导入，请先展开；原文件未修改`)
    }
  }
  if (!Number.isFinite(presentation.opacity) || presentation.opacity < 0 || presentation.opacity > 1) {
    throw new Error('SVG 根元素 opacity 必须为 0–1')
  }
  return presentation
}

