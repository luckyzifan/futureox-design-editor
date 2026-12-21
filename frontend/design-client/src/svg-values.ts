// SVG numeric grammar, deliberately independent from the path-data parser.
const numberSource = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?'
const number = new RegExp(`^${numberSource}$`)
const token = new RegExp(numberSource, 'y')
const separator = /[\t\n\r ]*(?:,[\t\n\r ]*)?/y
const length = new RegExp(`^(${numberSource})(px|in|cm|mm|q|pt|pc)?$`, 'i')
const relativeLength = new RegExp(`^(${numberSource})(%|em|rem)$`, 'i')
const scales: Record<string, number> = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 }

export type SvgLengthContext = {
  percentBase?: number
  emBase?: number
  remBase?: number
}

export function svgNumber(value: string, label: string): number {
  const source = value.trim(), parsed = Number(source)
  if (!number.test(source) || !Number.isFinite(parsed)) throw new Error(`SVG ${label} 需要有限数值`)
  return parsed
}

/** CSS Transforms 1 §7.2 permits adjacent signed/decimal number tokens. */
export function svgNumberList(value: string, label: string, adjacent = false): number[] {
  const source = value.trim(), values: number[] = []
  let at = 0
  while (at < source.length) {
    token.lastIndex = at
    const match = token.exec(source)
    if (!match) throw new Error(`SVG ${label} 数值列表无效`)
    values.push(svgNumber(match[0], label))
    if (values.length > 6) throw new Error(`SVG ${label} 参数数量超限`)
    at = token.lastIndex
    if (at === source.length) break
    separator.lastIndex = at
    const gap = separator.exec(source)![0]
    if (!gap && !adjacent) throw new Error(`SVG ${label} 数值列表缺少分隔符`)
    at += gap.length
    if (at === source.length) throw new Error(`SVG ${label} 数值列表不能以逗号结尾`)
  }
  return values
}

/** CSS absolute units use a 96px reference inch, in the current user space. */
export function svgAbsoluteLength(value: string, label: string): number {
  const match = length.exec(value.trim())
  if (!match) throw new Error(`SVG ${label} 需要绝对长度（px/in/cm/mm/Q/pt/pc）；相对单位暂不能无损导入`)
  const result = Number(match[1]) * scales[(match[2] || 'px').toLowerCase()]
  if (!Number.isFinite(result)) throw new Error(`SVG ${label} 需要有限长度`)
  return result
}

/** Resolve absolute CSS lengths as well as standard `%`, `em`, and `rem` lengths against caller-supplied reference bases. */
export function svgLength(value: string, label: string, context?: SvgLengthContext): number {
  const trimmed = value.trim()
  const abs = length.exec(trimmed)
  if (abs) {
    const result = Number(abs[1]) * scales[(abs[2] || 'px').toLowerCase()]
    if (!Number.isFinite(result)) throw new Error(`SVG ${label} 需要有限长度`)
    return result
  }
  const rel = relativeLength.exec(trimmed)
  if (rel) {
    const amount = Number(rel[1])
    const unit = rel[2].toLowerCase()
    if (unit === '%') {
      if (context?.percentBase === undefined || !Number.isFinite(context.percentBase)) {
        throw new Error(`SVG ${label} 百分比长度缺少有效参考尺寸`)
      }
      const result = (amount / 100) * context.percentBase
      if (!Number.isFinite(result)) throw new Error(`SVG ${label} 需要有限长度`)
      return result
    }
    const base = unit === 'rem' ? (context?.remBase ?? context?.emBase ?? 16) : (context?.emBase ?? 16)
    if (!Number.isFinite(base)) throw new Error(`SVG ${label} 相对字体长度缺少有效参考字号`)
    const result = amount * base
    if (!Number.isFinite(result)) throw new Error(`SVG ${label} 需要有限长度`)
    return result
  }
  throw new Error(`SVG ${label} 长度格式无效（支持 px/in/cm/mm/Q/pt/pc/%/em/rem）`)
}

export function svgFraction(value: string, label: string): number {
  const source = value.trim()
  return source.endsWith('%') ? svgNumber(source.slice(0, -1), label) / 100 : svgNumber(source, label)
}

/** SVG 2 §13.5.6 resolves dash percentages against the normalized viewport diagonal. */
export function svgStrokeDasharray(value: string, percentBase?: number): string {
  const source = value.trim()
  if (!source || source.toLowerCase() === 'none') return ''
  if (source.length > 1000 || /^,|,$|,\s*,/.test(source)) throw new Error('SVG stroke-dasharray 无效或超限')
  const result = source.split(/[\s,]+/).map(part => {
    const length = part.trim().endsWith('%')
      ? svgLength(part, 'stroke-dasharray', { percentBase })
      : svgAbsoluteLength(part, 'stroke-dasharray')
    if (length < 0 || length > 1e7 || (length > 0 && length < 1e-6)) throw new Error('SVG stroke-dasharray 超出可编辑精度范围')
    return String(length)
  }).join(' ')
  if (result.length > 1000) throw new Error('SVG stroke-dasharray 规范化后超限')
  return result
}
