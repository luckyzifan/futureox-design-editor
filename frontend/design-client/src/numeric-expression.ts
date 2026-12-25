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
  const shorthandRatio = shorthand && relative !== null && ['*', '/'].includes(relative[1])
  let at = 0, depth = 0, tokens = 0
  const factors: Record<string, number> = unit === 'length' ? { px: 1, pt: 96 / 72, pc: 16, in: 96, mm: 96 / 25.4, cm: 96 / 2.54 }
    : unit === 'angle' ? { deg: 1, '°': 1, 'º': 1, '˚': 1, rad: 180 / Math.PI, turn: 360 }
      : unit === 'time' ? { ms: 1, s: 1000 } : {}
  const skip = () => { while (/\s/.test(input[at] || '') && at < input.length) at++ }
  const finite = (value: number) => { if (!Number.isFinite(value)) throw new Error('数值不能为无限值'); return value }
  function primary(productOperand = false, leadingRatio = false): number {
    let value: number
    let fromVariable = false
    if (input[at] === '(') { at++; value = sum(); skip(); if (input[at++] !== ')') throw new Error('括号不匹配') }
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
      const asRatio = unit === 'percent'
        ? (explicitRatio || (leadingRatio && productOperand))
        : (explicitRatio || productOperand || input[at] === '*')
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
  function unary(productOperand = false, leadingRatio = false): number {
    skip()
    if (++tokens > 96 || ++depth > 16) throw new Error('数值表达式过长')
    try {
      if (input[at] === '+' || input[at] === '-') return finite((input[at++] === '-' ? -1 : 1) * unary(productOperand, leadingRatio))
      const value = primary(productOperand, leadingRatio)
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
  function product(leadingRatio = false): number {
    let value = unary(); skip()
    while (input[at] === '*' || input[at] === '/') {
      const op = input[at++], right = unary(true, leadingRatio)
      leadingRatio = false
      value = finite(op === '*' ? value * right : value / right); skip()
    }
    return value
  }
  function sum(): number {
    let value = product(shorthandRatio); skip()
    while (input[at] === '+' || input[at] === '-') { const op = input[at++], right = product(); value = finite(op === '+' ? value + right : value - right); skip() }
    return value
  }
  let value = sum(); skip(); if (at !== input.length) throw new Error('数值表达式包含不支持的内容')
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
  if (/^[XYWH]$|宽|高|尺寸|圆角|半径|字号|大小|间距|边距|位移|缩进|左上|右上|右下|左下|描边|粗细|模糊|\b(?:width|height|size|radius|corner|offset|spacing|gap|padding|margin|indent|blur|spread|stroke|weight|pivot|step\s+[xy]|[xy]\s+offset|position|distance)\b/i.test(label)) return 'length'
  return 'number'
}
