export type NumericUnit = 'number' | 'length' | 'angle' | 'percent' | 'time'

function relativeOperation(text: string, shorthand: boolean) {
  // Keep a bare negative number available for absolute coordinates. The
  // other leading operators can use the current value without an equals sign.
  return text.match(/^([+\-*/])=(.*)$/s) ?? (shorthand ? text.match(/^([+*/])(.*)$/s) : null)
}

export function isRelativeNumericExpression(source: string) {
  return relativeOperation(source.trim(), true) !== null
}

export type NumericVariables = Readonly<Record<string, number>>

export function propertyExpression(source: string, base: number, unit: NumericUnit = 'number', variables?: NumericVariables) {
  return numericExpression(source, base, unit, true, variables)
}

/** Bounded arithmetic parser for property fields. Never executes JavaScript. */
export function numericExpression(source: string, base: number, unit: NumericUnit = 'number', relativeShorthand = false, variables?: NumericVariables): number {
  if (!source.trim() || source.length > 256 || !Number.isFinite(base)) throw new Error('数值表达式无效')
  const text = source.trim(), relative = relativeOperation(text, relativeShorthand)
  // Shorthand leading operators are part of the formula: `*2+10` means
  // `(base * 2) + 10`, not `base * (2 + 10)`. Explicit `*=...` keeps applying
  // its operator to the entire right-hand expression.
  const shorthand = relative !== null && relative[0][1] !== '='
  const input = relative ? (shorthand ? `${base}${relative[1]}${relative[2]}` : relative[2]) : text
  const explicitRatio = !shorthand && relative !== null && ['*', '/'].includes(relative[1])
  let at = 0, depth = 0, tokens = 0
  const factors: Record<string, number> = unit === 'length' ? { px: 1, pt: 96 / 72, pc: 16, in: 96, mm: 96 / 25.4, cm: 96 / 2.54, rem: 16, em: 16 }
    : unit === 'angle' ? { deg: 1, '°': 1, 'º': 1, '˚': 1, rad: 180 / Math.PI, turn: 360 }
      : unit === 'time' ? { ms: 1, s: 1000 } : {}
  const skip = () => { while (/\s/.test(input[at] || '') && at < input.length) at++ }
  const finite = (value: number) => { if (!Number.isFinite(value)) throw new Error('数值不能为无限值'); return value }
  function primary(asRatio = false): number {
    let value: number
    let fromVariable = false
    if (input[at] === '(') { at++; value = sum(asRatio); skip(); if (input[at++] !== ')') throw new Error('括号不匹配') }
    else {
      const identifier = input.slice(at).match(/^[a-z]+/i)
      if (identifier) {
        const key = identifier[0].toLowerCase()
        const variable = variables && Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : undefined
        if (typeof variable !== 'number') throw new Error('需要数值')
        at += identifier[0].length; value = finite(variable); fromVariable = true
      } else {
        const match = input.slice(at).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+\-]?\d+)?/i)
        if (!match) throw new Error('需要数值')
        at += match[0].length; value = finite(Number(match[0]))
      }
    }
    skip()
    if (input[at] === '%') {
      at++
      skip()
      value *= (asRatio ? 1 : unit === 'percent' ? 100 : base) / 100
    } else if (fromVariable) {
      // Unit suffixes only apply to numeric literals; a following identifier is
      // left for the outer parser so malformed expressions still fail closed.
    } else {
      const suffix = input.slice(at).match(/^[a-z°º˚]+/i)?.[0]
      if (suffix) {
        const factor = factors[suffix.toLowerCase()]
        if (factor === undefined) throw new Error('此属性不支持该单位')
        at += suffix.length; value *= factor
      }
    }
    return finite(value)
  }
  function unary(asRatio = false): number {
    skip()
    if (++tokens > 96 || ++depth > 16) throw new Error('数值表达式过长')
    try {
      if (input[at] === '+' || input[at] === '-') return finite((input[at++] === '-' ? -1 : 1) * unary(asRatio))
      const value = primary(asRatio)
      skip()
      if (input[at] !== '^') return value
      at++
      // A recursive exponent binds more tightly than multiplication and
      // permits signed powers while keeping the same nesting bound.
      return finite(value ** unary())
    } finally {
      depth--
    }
  }
  function product(asRatio = false): number {
    let value = unary(asRatio); skip()
    while (input[at] === '*' || input[at] === '/') {
      const op = input[at++], right = unary(true)
      value = finite(op === '*' ? value * right : value / right); skip()
    }
    return value
  }
  function sum(asRatio = false): number {
    let value = product(asRatio); skip()
    while (input[at] === '+' || input[at] === '-') { const op = input[at++], right = product(asRatio); value = finite(op === '+' ? value + right : value - right); skip() }
    return value
  }
  let value = sum(explicitRatio); skip(); if (at !== input.length) throw new Error('数值表达式包含不支持的内容')
  if (relative && !shorthand) value = relative[1] === '+' ? base + value : relative[1] === '-' ? base - value : relative[1] === '*' ? base * value : base / value
  return finite(value)
}

/** 0–100 display. Two decimal places, trailing zeros removed. */
export function formatPercent(value: number) {
  if (!Number.isFinite(value)) return ''
  return String(Number(value.toFixed(2)))
}

export function propertyUnit(label: string): NumericUnit {
  if (label.includes('%')) return 'percent'
  if (/°|角度|旋转|\b(?:angle|rotation|rotate|deg|degree|degrees)\b/i.test(label)) return 'angle'
  if (/\b(?:ms|sec|second|seconds|duration|delay)\b|毫秒|时长/i.test(label)) return 'time'
  if (/^[XYWH]$|宽|高|尺寸|圆角|半径|字号|大小|间距|边距|位移|缩进|左上|右上|右下|左下|描边|粗细|模糊|\b(?:width|height|size|radius|corner|offset|spacing|gap|padding|margin|indent|blur|spread|stroke|pivot|step\s+[xy]|[xy]\s+offset|position|distance)\b/i.test(label)) return 'length'
  return 'number'
}

export type NumericAnchorAxis = 'x' | 'y' | 'width' | 'height'
export type NumericAnchorFraction = 0 | 0.5 | 1
export type ParsedNumericAnchor = Readonly<{
  expression: string
  anchor: NumericAnchorFraction
  suffix: 'l' | 'c' | 'r' | 't' | 'm' | 'b'
}>

/** Parse Sketch directional scale/position anchor suffixes (`l`/`c`/`r` for X/W,
 * `t`/`m`/`b` for Y/H — plus `c`/`m` center aliases on either axis) without
 * colliding with length units such as `pt`, `cm`, `mm`, `em`, or `rem`. */
export function parseNumericAnchorSuffix(raw: string, axis: NumericAnchorAxis): ParsedNumericAnchor | undefined {
  const text = raw.trim()
  const last = text.at(-1)?.toLowerCase() ?? ''
  if (!last || !'lrtbcm'.includes(last)) return undefined
  const beforeLast = text.slice(0, -1)
  const hadSpace = /\s$/.test(beforeLast)
  const expression = beforeLast.trimEnd()
  if (!expression) return undefined
  const endsLikeValue = /(?:[0-9.)%]|px|pt|pc|in|mm|cm|rem|em)$/i.test(expression)
  const endsLikeVariable = hadSpace && /[a-z]$/i.test(expression)
  if (!endsLikeValue && !endsLikeVariable) return undefined
  const horizontal = axis === 'x' || axis === 'width'
  if (last !== 'c' && last !== 'm' && !(horizontal ? 'lr' : 'tb').includes(last)) {
    throw new Error('该边缘后缀不适用于此字段')
  }
  const anchor: NumericAnchorFraction = last === 'c' || last === 'm' ? 0.5 : 'rb'.includes(last) ? 1 : 0
  return Object.freeze({
    expression,
    anchor,
    suffix: last as ParsedNumericAnchor['suffix'],
  })
}

/** Evaluate a width/height expression with optional Sketch directional anchor
 * suffix (`200r`, `50%c`, `120b`, `100+20r`), returning the resolved size and
 * anchor fraction (defaulting to `0` when no suffix is present). */
export function anchoredPropertyExpression(
  source: string,
  base: number,
  axis: 'width' | 'height',
  options?: { parentSize?: number; variables?: NumericVariables },
): Readonly<{ value: number; anchor: NumericAnchorFraction; hasAnchor: boolean }> {
  const parsed = parseNumericAnchorSuffix(source, axis)
  const expression = parsed ? parsed.expression : source
  const parentSize = options?.parentSize
  const useParent = parentSize !== undefined && expression.includes('%') && !isRelativeNumericExpression(expression)
  const value = propertyExpression(expression, useParent ? parentSize : base, 'length', options?.variables)
  return Object.freeze({
    value,
    anchor: parsed ? parsed.anchor : 0,
    hasAnchor: parsed !== undefined,
  })
}
