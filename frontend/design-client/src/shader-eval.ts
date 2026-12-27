/** Deterministic, bounded CPU reference evaluator for the local WGSL shader
 * subset. It renders preview/export thumbnails when a GPU pipeline is absent
 * (SSR, SVG export, tests) without touching network or host resources. */
import { packShaderUniforms, shaderError, shaderUniforms, stripWgslComments, type ShaderDefinition } from './shader-model'

export const SHADER_PREVIEW_MAX_SIDE = 256
export const SHADER_PREVIEW_MAX_PIXELS = 65536
export const SHADER_EVAL_MAX_STEPS = 4096
export const SHADER_EVAL_MAX_DEPTH = 32

type Scalar = number | boolean
type Value = Scalar | number[] | boolean[] | FutureoxValue | FutureoxParams
type FutureoxValue = { readonly __futureox: true; resolution: [number, number]; time: number; params: number[][] }
type FutureoxParams = { readonly __futureoxParams: true; values: number[][] }

type Token = { kind: 'ident' | 'number' | 'op' | 'punct'; value: string }

const TYPE_CONSTRUCTORS = new Set(['f32', 'i32', 'u32', 'bool', 'vec2', 'vec3', 'vec4', 'vec2f', 'vec3f', 'vec4f'])
const XYZW_SWIZZLE = new Map<string, number>([['x', 0], ['y', 1], ['z', 2], ['w', 3]])
const RGBA_SWIZZLE = new Map<string, number>([['r', 0], ['g', 1], ['b', 2], ['a', 3]])
const MAX_VECTOR = 4
const BUILTINS = new Set([
  'abs', 'min', 'max', 'clamp', 'mix', 'step', 'smoothstep', 'fract', 'floor', 'ceil', 'round', 'trunc',
  'sqrt', 'inverseSqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'exp', 'exp2', 'log', 'log2',
  'pow', 'length', 'distance', 'dot', 'normalize', 'reflect', 'sign', 'fma', 'select', 'saturate', 'mod',
  'degrees', 'radians', 'min', 'max',
])

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const isIdentStart = (c: string) => /[A-Za-z_]/.test(c)
  const isIdent = (c: string) => /[A-Za-z0-9_]/.test(c)
  while (i < source.length) {
    const ch = source[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '.' && /[0-9]/.test(source[i + 1] ?? '')) {
      let j = i + 1
      while (j < source.length && /[0-9]/.test(source[j])) j++
      if (source[j] === 'e' || source[j] === 'E') {
        j++
        if (source[j] === '+' || source[j] === '-') j++
        while (j < source.length && /[0-9]/.test(source[j])) j++
      }
      if (/[fui]/.test(source[j] ?? '')) j++
      tokens.push({ kind: 'number', value: source.slice(i, j) })
      i = j
      continue
    }
    if (/[0-9]/.test(ch)) {
      let j = i
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        j += 2
        while (j < source.length && /[0-9a-fA-F]/.test(source[j])) j++
      } else {
        while (j < source.length && /[0-9]/.test(source[j])) j++
        if (source[j] === '.' && source[j + 1] !== '.') {
          j++
          while (j < source.length && /[0-9]/.test(source[j])) j++
        }
        if (source[j] === 'e' || source[j] === 'E') {
          j++
          if (source[j] === '+' || source[j] === '-') j++
          while (j < source.length && /[0-9]/.test(source[j])) j++
        }
      }
      if (/[fui]/.test(source[j] ?? '')) j++
      tokens.push({ kind: 'number', value: source.slice(i, j) })
      i = j
      continue
    }
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < source.length && isIdent(source[j])) j++
      tokens.push({ kind: 'ident', value: source.slice(i, j) })
      i = j
      continue
    }
    const two = source.slice(i, i + 2)
    if (['==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '->', '++', '--', '<<', '>>'].includes(two)) {
      tokens.push({ kind: 'op', value: two })
      i += 2
      continue
    }
    if ('+-*/%<>=!&|^~?:@'.includes(ch)) { tokens.push({ kind: 'op', value: ch }); i++; continue }
    if ('()[]{}.,;:'.includes(ch)) { tokens.push({ kind: 'punct', value: ch }); i++; continue }
    throw new Error(`Unsupported shader token ${JSON.stringify(ch)}`)
  }
  return tokens
}

type Expr =
  | { kind: 'number'; value: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'ident'; name: string }
  | { kind: 'call'; name: string; args: Expr[] }
  | { kind: 'unary'; op: string; value: Expr }
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'member'; target: Expr; name: string }
  | { kind: 'index'; target: Expr; index: Expr }
  | { kind: 'vectorCtor'; size: number; args: Expr[] }

type AssignTarget =
  | { kind: 'var'; name: string }
  | { kind: 'swizzle'; name: string; swizzle: string }
  | { kind: 'index'; name: string; index: Expr }

type Stmt =
  | { kind: 'let'; name: string; mutable: boolean; expr: Expr }
  | { kind: 'return'; expr?: Expr }
  | { kind: 'if'; test: Expr; then: Stmt[]; else?: Stmt[] }
  | { kind: 'assign'; target: AssignTarget; op: string; expr: Expr }
  | { kind: 'expr'; expr: Expr }

type FunctionDef = { name: string; params: string[]; body: Stmt[] }

class Parser {
  private at = 0
  private functions = new Map<string, FunctionDef>()
  constructor(private readonly tokens: Token[]) {}

  parse(): FunctionDef {
    while (this.at < this.tokens.length) {
      this.skipAnnotations()
      const word = this.expectIdent()
      if (word !== 'fn') throw new Error(`Unsupported top-level shader declaration ${word}`)
      const name = this.expectIdent()
      this.expect('(')
      const params: string[] = []
      while (!this.peek(')')) {
        // Annotation(s) before a parameter, e.g. @location(0) uv: vec2<f32>.
        while (this.peek('@')) { this.advance(); this.expectIdent(); if (this.peek('(')) this.skipBalanced('(', ')') }
        const paramName = this.expectIdent()
        this.expect(':')
        this.parseType()
        params.push(paramName)
        if (this.peek(',')) this.advance()
        else break
      }
      this.expect(')')
      if (this.peekOp('->')) {
        this.advance()
        while (this.peek('@')) { this.advance(); this.expectIdent(); if (this.peek('(')) this.skipBalanced('(', ')') }
        this.parseType()
      }
      const body = this.parseBlock()
      const def: FunctionDef = { name, params, body }
      if (this.functions.has(name)) throw new Error(`Duplicate shader function ${name}`)
      this.functions.set(name, def)
    }
    const main = this.functions.get('main') ?? [...this.functions.values()][0]
    if (!main) throw new Error('Missing fragment entry')
    return main
  }

  allFunctions(): Map<string, FunctionDef> { return this.functions }

  private parseType(): number {
    const name = this.expectIdent()
    if (!TYPE_CONSTRUCTORS.has(name) && name !== 'array' && !/^mat\d/.test(name) && !/^vec\d/.test(name)) {
      // User-defined struct types are not supported by the CPU reference.
      if (!this.functions.has(name)) throw new Error(`Unsupported shader type ${name}`)
    }
    const vectorSize = name === 'vec2' || name === 'vec2f' ? 2
      : name === 'vec3' || name === 'vec3f' ? 3
      : name === 'vec4' || name === 'vec4f' ? 4
      : 0
    if (this.peekOp('<')) this.skipGenerics()
    return vectorSize
  }

  private skipGenerics(): void {
    let depth = 0
    while (this.at < this.tokens.length) {
      const tok = this.advance()
      if (tok.value === '<') depth++
      else if (tok.value === '>') { depth--; if (depth === 0) return }
    }
    throw new Error('Unterminated shader generic type')
  }

  private skipAnnotations(): void {
    while (this.peek('@')) {
      this.advance()
      this.expectIdent()
      if (this.peek('(')) this.skipBalanced('(', ')')
    }
  }

  private skipBalanced(open: string, close: string): void {
    let depth = 0
    while (this.at < this.tokens.length) {
      const tok = this.advance()
      if (tok.value === open) depth++
      else if (tok.value === close) { depth--; if (depth === 0) return }
    }
    throw new Error('Unbalanced shader annotation')
  }

  private parseBlock(): Stmt[] {
    this.expect('{')
    const body: Stmt[] = []
    while (!this.peek('}')) body.push(this.parseStatement())
    this.expect('}')
    return body
  }

  private parseStatement(): Stmt {
    if (this.peek('{')) return { kind: 'if', test: { kind: 'bool', value: true }, then: this.parseBlock() }
    const word = this.peekIdent()
    if (word === 'let' || word === 'var' || word === 'const') {
      const mutable = word === 'var'
      this.advance()
      const name = this.expectIdent()
      const vectorSize = this.peek(':') ? (this.advance(), this.parseType()) : 0
      if (this.peek('=')) { this.advance(); const expr = this.parseExpression(); this.expect(';'); return { kind: 'let', name, mutable, expr } }
      this.expect(';')
      return {
        kind: 'let',
        name,
        mutable,
        expr: vectorSize > 0 ? { kind: 'vectorCtor', size: vectorSize, args: [] } : { kind: 'number', value: 0 },
      }
    }
    if (word === 'return') {
      this.advance()
      if (this.peek(';')) { this.advance(); return { kind: 'return' } }
      const expr = this.parseExpression()
      this.expect(';')
      return { kind: 'return', expr }
    }
    if (word === 'if') {
      this.advance()
      const test = this.parseExpression()
      const then = this.peek('{') ? this.parseBlock() : [this.parseStatement()]
      let otherwise: Stmt[] | undefined
      if (this.peekIdent() === 'else') {
        this.advance()
        otherwise = this.peek('{') ? this.parseBlock() : [this.parseStatement()]
      }
      return { kind: 'if', test, then, ...(otherwise ? { else: otherwise } : {}) }
    }
    if (word === 'for' || word === 'while' || word === 'loop' || word === 'switch' || word === 'break' || word === 'continue' || word === 'discard') {
      throw new Error(`Unsupported shader statement ${word}`)
    }
    // Assignment or expression statement.
    const lhs = this.parseExpression()
    const nextOp = this.peekToken()?.value
    if (nextOp === '=' || nextOp === '+=' || nextOp === '-=' || nextOp === '*=' || nextOp === '/=' || nextOp === '%=') {
      const op = this.advance().value
      let target: AssignTarget
      if (lhs.kind === 'ident' && lhs.name !== 'futureox') {
        target = { kind: 'var', name: lhs.name }
      } else if (lhs.kind === 'member' && lhs.target.kind === 'ident' && lhs.target.name !== 'futureox') {
        target = { kind: 'swizzle', name: lhs.target.name, swizzle: lhs.name }
      } else if (lhs.kind === 'index' && lhs.target.kind === 'ident' && lhs.target.name !== 'futureox') {
        target = { kind: 'index', name: lhs.target.name, index: lhs.index }
      } else {
        throw new Error('Invalid shader assignment target')
      }
      const expr = this.parseExpression()
      this.expect(';')
      return { kind: 'assign', target, op, expr }
    }
    this.expect(';')
    return { kind: 'expr', expr: lhs }
  }

  private parseExpression(): Expr { return this.parseBinary(1) }

  private precedence(op: string): number {
    switch (op) {
      case '||': return 1
      case '&&': return 2
      case '==': case '!=': return 3
      case '<': case '>': case '<=': case '>=': return 4
      case '+': case '-': return 5
      case '*': case '/': case '%': return 6
      default: return 0
    }
  }

  private parseBinary(minPrec: number): Expr {
    let left = this.parseUnary()
    for (;;) {
      const op = this.peekOp() ? this.peekToken()?.value ?? '' : ''
      const prec = this.precedence(op)
      if (prec < minPrec) break
      this.advance()
      const right = this.parseBinary(prec + 1)
      left = { kind: 'binary', op, left, right }
    }
    return left
  }

  private parseUnary(): Expr {
    const tok = this.peekToken()
    if (tok && ['-', '+', '!', '~'].includes(tok.value)) {
      this.advance()
      return { kind: 'unary', op: tok.value, value: this.parseUnary() }
    }
    return this.parsePostfix(this.parsePrimary())
  }

  private parsePostfix(expr: Expr): Expr {
    for (;;) {
      if (this.peek('.')) {
        this.advance()
        const name = this.expectIdent()
        expr = { kind: 'member', target: expr, name }
        continue
      }
      if (this.peek('[')) {
        this.advance()
        const index = this.parseExpression()
        this.expect(']')
        expr = { kind: 'index', target: expr, index }
        continue
      }
      if (this.peekOp('++') || this.peekOp('--')) throw new Error('Increment operators are not supported in shader reference evaluation')
      return expr
    }
  }

  private parsePrimary(): Expr {
    const tok = this.peekToken()
    if (!tok) throw new Error('Unexpected end of shader')
    if (tok.kind === 'number') {
      this.advance()
      let raw = tok.value
      if (/[fui]$/.test(raw)) raw = raw.slice(0, -1)
      let value: number
      if (/^0[xX]/.test(raw)) value = parseInt(raw.slice(2), 16)
      else value = Number(raw)
      if (!Number.isFinite(value)) throw new Error('Non-finite shader literal')
      return { kind: 'number', value }
    }
    if (tok.kind === 'ident') {
      this.advance()
      if (tok.value === 'true' || tok.value === 'false') return { kind: 'bool', value: tok.value === 'true' }
      if (tok.value === 'return') throw new Error('Unexpected shader return')
      if (TYPE_CONSTRUCTORS.has(tok.value)) {
        let vectorSize = 0
        if (tok.value.startsWith('vec')) vectorSize = Number(tok.value[3])
        if (this.peekOp('<')) {
          const generic = this.peekAt(1)?.value
          if (generic && TYPE_CONSTRUCTORS.has(generic)) this.skipGenerics()
          else this.skipGenerics()
        }
        if (this.peek('(')) {
          this.advance()
          const args: Expr[] = []
          while (!this.peek(')')) {
            args.push(this.parseExpression())
            if (this.peek(',')) this.advance()
            else break
          }
          this.expect(')')
          return vectorSize ? { kind: 'vectorCtor', size: vectorSize, args } : { kind: 'call', name: tok.value, args }
        }
        return { kind: 'ident', name: tok.value }
      }
      if (this.peek('(')) {
        this.advance()
        const args: Expr[] = []
        while (!this.peek(')')) {
          args.push(this.parseExpression())
          if (this.peek(',')) this.advance()
          else break
        }
        this.expect(')')
        return { kind: 'call', name: tok.value, args }
      }
      return { kind: 'ident', name: tok.value }
    }
    if (tok.value === '(') {
      this.advance()
      const expr = this.parseExpression()
      this.expect(')')
      return expr
    }
    throw new Error(`Unexpected shader token ${tok.value}`)
  }

  private peekToken(): Token | undefined { return this.tokens[this.at] }
  private peekAt(offset: number): Token | undefined { return this.tokens[this.at + offset] }
  private peek(value: string): boolean { return this.peekToken()?.value === value }
  private peekOp(value?: string): boolean {
    const tok = this.peekToken()
    return tok?.kind === 'op' && (value === undefined || tok.value === value)
  }
  private peekIdent(): string | undefined {
    const tok = this.peekToken()
    return tok?.kind === 'ident' ? tok.value : undefined
  }
  private advance(): Token {
    const tok = this.tokens[this.at++]
    if (!tok) throw new Error('Unexpected end of shader')
    return tok
  }
  private expect(value: string): Token {
    const tok = this.advance()
    if (tok.value !== value) throw new Error(`Expected ${value} in shader, got ${tok.value}`)
    return tok
  }
  private expectIdent(): string {
    const tok = this.advance()
    if (tok.kind !== 'ident') throw new Error(`Expected shader identifier, got ${tok.value}`)
    return tok.value
  }
}

const isFutureox = (v: unknown): v is FutureoxValue => !!v && typeof v === 'object' && (v as FutureoxValue).__futureox === true
const isFutureoxParams = (v: unknown): v is FutureoxParams => !!v && typeof v === 'object' && (v as FutureoxParams).__futureoxParams === true
const isNumberArray = (v: unknown): v is number[] => Array.isArray(v) && v.every(item => typeof item === 'number')
const isBoolArray = (v: unknown): v is boolean[] => Array.isArray(v) && v.every(item => typeof item === 'boolean')

function scalarize(value: Value): number[] {
  if (typeof value === 'number') return [value]
  if (Array.isArray(value)) return value.map(item => Number(item)) as number[]
  throw new Error('Expected numeric shader value')
}

function boolScalarize(value: Value): boolean {
  if (typeof value === 'boolean') return value
  if (isBoolArray(value)) return value.some(Boolean)
  if (typeof value === 'number') return value !== 0
  throw new Error('Expected boolean shader value')
}

function mapUnary(value: Value, fn: (n: number) => number): Value {
  if (typeof value === 'number') return fn(value)
  if (isNumberArray(value)) return value.map(fn)
  throw new Error('Unsupported shader operand')
}

function mapBinary(a: Value, b: Value, fn: (x: number, y: number) => number): Value {
  const av = scalarize(a), bv = scalarize(b)
  if (av.length === 1 && bv.length === 1) return fn(av[0], bv[0])
  const size = Math.max(av.length, bv.length)
  if (av.length !== 1 && av.length !== size) throw new Error('Shader vector size mismatch')
  if (bv.length !== 1 && bv.length !== size) throw new Error('Shader vector size mismatch')
  const out: number[] = []
  for (let i = 0; i < size; i++) out.push(fn(av[av.length === 1 ? 0 : i], bv[bv.length === 1 ? 0 : i]))
  return out
}

function mapCompare(a: Value, b: Value, fn: (x: number, y: number) => boolean): Value {
  const av = scalarize(a), bv = scalarize(b)
  if (av.length === 1 && bv.length === 1) return fn(av[0], bv[0])
  const size = Math.max(av.length, bv.length)
  if (av.length !== 1 && av.length !== size) throw new Error('Shader vector size mismatch')
  if (bv.length !== 1 && bv.length !== size) throw new Error('Shader vector size mismatch')
  const out: boolean[] = []
  for (let i = 0; i < size; i++) out.push(fn(av[av.length === 1 ? 0 : i], bv[bv.length === 1 ? 0 : i]))
  return out
}

function swizzleIndices(swizzle: string, vecLen: number, unique: boolean): number[] {
  if (!swizzle.length || swizzle.length > MAX_VECTOR) throw new Error(`Invalid shader swizzle ${swizzle}`)
  const table = XYZW_SWIZZLE.has(swizzle[0]) ? XYZW_SWIZZLE : RGBA_SWIZZLE.has(swizzle[0]) ? RGBA_SWIZZLE : undefined
  if (!table) throw new Error(`Invalid shader swizzle ${swizzle}`)
  const indices: number[] = []
  for (const ch of swizzle) {
    const index = table.get(ch)
    if (index === undefined || index >= vecLen || (unique && indices.includes(index)))
      throw new Error(`Invalid shader swizzle ${swizzle}`)
    indices.push(index)
  }
  return indices
}

/** WGSL §17.2.21 round(): IEEE-754 roundTiesToEven (banker's rounding). */
function wgslRound(x: number): number {
  if (!Number.isFinite(x)) return x
  const fl = Math.floor(x)
  const diff = x - fl
  if (diff < 0.5) return fl
  if (diff > 0.5) return fl + 1
  return fl % 2 === 0 ? fl : fl + 1
}

const binaryNumeric = (op: string, a: Value, b: Value): Value => {
  if (op === '+') return mapBinary(a, b, (x, y) => x + y)
  if (op === '-') return mapBinary(a, b, (x, y) => x - y)
  if (op === '*') return mapBinary(a, b, (x, y) => x * y)
  if (op === '/') return mapBinary(a, b, (x, y) => x / y)
  if (op === '%') return mapBinary(a, b, (x, y) => x - y * Math.trunc(x / y))
  if (op === '<') return mapCompare(a, b, (x, y) => x < y)
  if (op === '>') return mapCompare(a, b, (x, y) => x > y)
  if (op === '<=') return mapCompare(a, b, (x, y) => x <= y)
  if (op === '>=') return mapCompare(a, b, (x, y) => x >= y)
  if (op === '==') return mapCompare(a, b, (x, y) => x === y)
  if (op === '!=') return mapCompare(a, b, (x, y) => x !== y)
  throw new Error(`Unsupported shader operator ${op}`)
}

function evaluateBuiltin(name: string, args: Value[]): Value {
  switch (name) {
    case 'f32': return scalarize(args[0])[0]
    case 'i32': {
      const n = Math.trunc(scalarize(args[0])[0]) | 0
      return n
    }
    case 'u32': return Math.trunc(scalarize(args[0])[0]) >>> 0
    case 'bool': return boolScalarize(args[0])
    case 'select': {
      const cond = args[2]
      const truthy = Array.isArray(cond) ? (cond as unknown[]).map(Boolean) : boolScalarize(cond)
      if (typeof truthy === 'boolean') return truthy ? args[1] : args[0]
      const a = args[0], b = args[1]
      if (isNumberArray(a) && isNumberArray(b)) {
        if (a.length !== b.length || a.length !== truthy.length) throw new Error('select size mismatch')
        return a.map((v, i) => truthy[i] ? b[i] : v)
      }
      if (isBoolArray(a) && isBoolArray(b)) {
        if (a.length !== b.length || a.length !== truthy.length) throw new Error('select size mismatch')
        return a.map((v, i) => truthy[i] ? b[i] : v)
      }
      throw new Error('select size mismatch')
    }
    case 'dot': {
      const a = scalarize(args[0]), b = scalarize(args[1])
      if (a.length !== b.length) throw new Error('dot size mismatch')
      return a.reduce((sum, v, i) => sum + v * b[i], 0)
    }
    case 'length': {
      const a = scalarize(args[0])
      return Math.hypot(...a)
    }
    case 'distance': {
      const a = scalarize(args[0]), b = scalarize(args[1])
      if (a.length !== b.length) throw new Error('distance size mismatch')
      return Math.hypot(...a.map((v, i) => v - b[i]))
    }
    case 'normalize': {
      const a = scalarize(args[0]), len = Math.hypot(...a)
      return a.length === 1 ? (len ? a[0] / len : 0) : a.map(v => len ? v / len : 0)
    }
    case 'reflect': {
      const i = scalarize(args[0]), n = scalarize(args[1])
      if (i.length !== n.length) throw new Error('reflect size mismatch')
      const d = i.reduce((sum, v, k) => sum + v * n[k], 0) * 2
      return i.length === 1 ? i[0] - d * n[0] : i.map((v, k) => v - d * n[k])
    }
    case 'atan2': return mapBinary(args[0], args[1], Math.atan2)
    case 'pow': return mapBinary(args[0], args[1], Math.pow)
    case 'mod': return mapBinary(args[0], args[1], (x, y) => x - y * Math.floor(x / y))
    case 'min': return mapBinary(args[0], args[1], Math.min)
    case 'max': return mapBinary(args[0], args[1], Math.max)
    case 'step': return mapBinary(args[0], args[1], (edge, x) => (x < edge ? 0 : 1))
    case 'smoothstep': {
      const e0 = scalarize(args[0]), e1 = scalarize(args[1]), x = scalarize(args[2])
      const size = Math.max(e0.length, e1.length, x.length)
      if ((e0.length !== 1 && e0.length !== size) || (e1.length !== 1 && e1.length !== size) || (x.length !== 1 && x.length !== size))
        throw new Error('smoothstep size mismatch')
      const pick = (list: number[], i: number) => list[list.length === 1 ? 0 : i]
      const out = Array.from({ length: size }, (_, i) => smoothstepScalar(pick(e0, i), pick(e1, i), pick(x, i)))
      return out.length === 1 ? out[0] : out
    }
    case 'clamp': return mapBinary(mapBinary(args[0], args[1], Math.max), args[2], Math.min)
    case 'mix': {
      const a = args[0], b = args[1], t = args[2]
      const av = scalarize(a), bv = scalarize(b), tv = scalarize(t)
      const size = Math.max(av.length, bv.length, tv.length)
      if ((av.length !== 1 && av.length !== size) || (bv.length !== 1 && bv.length !== size) || (tv.length !== 1 && tv.length !== size))
        throw new Error('mix size mismatch')
      const out = Array.from({ length: size }, (_, i) => {
        const x = av[av.length === 1 ? 0 : i], y = bv[bv.length === 1 ? 0 : i], w = tv[tv.length === 1 ? 0 : i]
        return x * (1 - w) + y * w
      })
      return out.length === 1 ? out[0] : out
    }
    case 'fma': {
      const a = scalarize(args[0]), b = scalarize(args[1]), c = scalarize(args[2])
      const size = Math.max(a.length, b.length, c.length)
      if ((a.length !== 1 && a.length !== size) || (b.length !== 1 && b.length !== size) || (c.length !== 1 && c.length !== size))
        throw new Error('fma size mismatch')
      const out = Array.from({ length: size }, (_, i) => a[a.length === 1 ? 0 : i] * b[b.length === 1 ? 0 : i] + c[c.length === 1 ? 0 : i])
      return out.length === 1 ? out[0] : out
    }
    case 'abs': return mapUnary(args[0], Math.abs)
    case 'sign': return mapUnary(args[0], Math.sign)
    case 'floor': return mapUnary(args[0], Math.floor)
    case 'ceil': return mapUnary(args[0], Math.ceil)
    case 'round': return mapUnary(args[0], wgslRound)
    case 'trunc': return mapUnary(args[0], Math.trunc)
    case 'fract': return mapUnary(args[0], x => x - Math.floor(x))
    case 'sqrt': return mapUnary(args[0], Math.sqrt)
    case 'inverseSqrt': return mapUnary(args[0], x => 1 / Math.sqrt(x))
    case 'sin': return mapUnary(args[0], Math.sin)
    case 'cos': return mapUnary(args[0], Math.cos)
    case 'tan': return mapUnary(args[0], Math.tan)
    case 'asin': return mapUnary(args[0], Math.asin)
    case 'acos': return mapUnary(args[0], Math.acos)
    case 'atan': return mapUnary(args[0], Math.atan)
    case 'exp': return mapUnary(args[0], Math.exp)
    case 'exp2': return mapUnary(args[0], x => 2 ** x)
    case 'log': return mapUnary(args[0], Math.log)
    case 'log2': return mapUnary(args[0], Math.log2)
    case 'saturate': return mapUnary(args[0], x => Math.max(0, Math.min(1, x)))
    case 'degrees': return mapUnary(args[0], x => x * 180 / Math.PI)
    case 'radians': return mapUnary(args[0], x => x * Math.PI / 180)
    default: throw new Error(`Unsupported shader builtin ${name}`)
  }
}

function smoothstepScalar(edge0: number, edge1: number, x: number): number {
  const t = edge1 === edge0 ? 0 : Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

type Binding = { value: Value; mutable: boolean }
type BlockResult = { returned: false } | { returned: true; value: Value | undefined }

class Evaluator {
  private steps = 0
  constructor(
    private readonly uniforms: Float32Array,
    private readonly width: number,
    private readonly height: number,
    private readonly time: number,
  ) {}

  run(entry: FunctionDef, functions: Map<string, FunctionDef>, uv: [number, number]): [number, number, number, number] {
    const env = new Map<string, Binding>()
    const uvValue = [uv[0], uv[1]]
    if (entry.params[0]) env.set(entry.params[0], { value: uvValue, mutable: false })
    const futureox: FutureoxValue = {
      __futureox: true,
      resolution: [this.width, this.height],
      time: this.time,
      params: Array.from({ length: 16 }, (_, i) => [
        this.uniforms[4 + i * 4] ?? 0, this.uniforms[5 + i * 4] ?? 0,
        this.uniforms[6 + i * 4] ?? 0, this.uniforms[7 + i * 4] ?? 0,
      ]),
    }
    env.set('futureox', { value: futureox, mutable: false })
    const outcome = this.execBlock(entry.body, env, functions, 0)
    const returned = outcome.returned ? outcome.value : undefined
    if (!Array.isArray(returned) || returned.length !== 4 || !returned.every(v => typeof v === 'number' && Number.isFinite(v)))
      throw new Error('Shader entry must return vec4<f32>')
    const values = returned as number[]
    return [Math.max(0, Math.min(1, values[0])), Math.max(0, Math.min(1, values[1])), Math.max(0, Math.min(1, values[2])), Math.max(0, Math.min(1, values[3]))] as [number, number, number, number]
  }

  private execBlock(stmts: Stmt[], env: Map<string, Binding>, functions: Map<string, FunctionDef>, depth: number): BlockResult {
    if (depth > SHADER_EVAL_MAX_DEPTH) throw new Error('Shader call depth exceeded')
    const saved: Array<{ name: string; previous: Binding | undefined }> = []
    const declare = (name: string, value: Value, mutable: boolean) => {
      if (!saved.some(entry => entry.name === name)) saved.push({ name, previous: env.get(name) })
      env.set(name, { value, mutable })
    }
    try {
      for (const stmt of stmts) {
        if (++this.steps > SHADER_EVAL_MAX_STEPS) throw new Error('Shader evaluation budget exceeded')
        if (stmt.kind === 'let') declare(stmt.name, this.evalExpr(stmt.expr, env, functions, depth), stmt.mutable)
        else if (stmt.kind === 'assign') {
          const targetName = stmt.target.name
          const binding = env.get(targetName)
          if (!binding) throw new Error(`Cannot assign to undeclared shader variable ${targetName}`)
          if (!binding.mutable) throw new Error(`Cannot assign to immutable shader binding ${targetName}`)
          const next = this.evalExpr(stmt.expr, env, functions, depth)
          const applyOp = (current: Value, rhs: Value): Value => {
            if (stmt.op === '=') return rhs
            if (stmt.op === '+=') return binaryNumeric('+', current, rhs)
            if (stmt.op === '-=') return binaryNumeric('-', current, rhs)
            if (stmt.op === '*=') return binaryNumeric('*', current, rhs)
            if (stmt.op === '/=') return binaryNumeric('/', current, rhs)
            if (stmt.op === '%=') return binaryNumeric('%', current, rhs)
            throw new Error(`Unsupported shader assignment ${stmt.op}`)
          }
          if (stmt.target.kind === 'var') {
            env.set(targetName, { value: applyOp(binding.value, next), mutable: true })
          } else if (stmt.target.kind === 'swizzle') {
            const current = binding.value
            if (!isNumberArray(current)) throw new Error(`Invalid shader swizzle target ${targetName}`)
            const indices = swizzleIndices(stmt.target.swizzle, current.length, true)
            const copy = [...current]
            if (indices.length === 1) {
              const updated = applyOp(copy[indices[0]], next)
              if (typeof updated !== 'number') throw new Error('Invalid shader component assignment value')
              copy[indices[0]] = updated
            } else {
              const slice = indices.map(index => copy[index])
              const updated = applyOp(slice, next)
              if (!isNumberArray(updated) || updated.length !== indices.length)
                throw new Error('Invalid shader swizzle assignment arity')
              for (let i = 0; i < indices.length; i++) copy[indices[i]] = updated[i]
            }
            env.set(targetName, { value: copy, mutable: true })
          } else {
            const current = binding.value
            if (!isNumberArray(current)) throw new Error(`Invalid shader index target ${targetName}`)
            const idx = Math.trunc(Number(scalarize(this.evalExpr(stmt.target.index, env, functions, depth))[0]))
            if (!Number.isInteger(idx) || idx < 0 || idx >= current.length)
              throw new Error('Shader vector index out of range')
            const copy = [...current]
            const updated = applyOp(copy[idx], next)
            if (typeof updated !== 'number') throw new Error('Invalid shader component assignment value')
            copy[idx] = updated
            env.set(targetName, { value: copy, mutable: true })
          }
        } else if (stmt.kind === 'return') {
          return { returned: true, value: stmt.expr ? this.evalExpr(stmt.expr, env, functions, depth) : undefined }
        } else if (stmt.kind === 'if') {
          const test = this.evalExpr(stmt.test, env, functions, depth)
          if (boolScalarize(test)) {
            const outcome = this.execBlock(stmt.then, env, functions, depth)
            if (outcome.returned) return outcome
          } else if (stmt.else) {
            const outcome = this.execBlock(stmt.else, env, functions, depth)
            if (outcome.returned) return outcome
          }
        } else if (stmt.kind === 'expr') this.evalExpr(stmt.expr, env, functions, depth)
      }
      return { returned: false }
    } finally {
      for (let index = saved.length - 1; index >= 0; index--) {
        const entry = saved[index]
        if (entry.previous === undefined) env.delete(entry.name)
        else env.set(entry.name, entry.previous)
      }
    }
  }

  private evalExpr(expr: Expr, env: Map<string, Binding>, functions: Map<string, FunctionDef>, depth: number): Value {
    if (++this.steps > SHADER_EVAL_MAX_STEPS) throw new Error('Shader evaluation budget exceeded')
    switch (expr.kind) {
      case 'number': return expr.value
      case 'bool': return expr.value
      case 'ident': {
        const stored = env.get(expr.name)
        if (stored !== undefined) return stored.value
        if (expr.name === 'futureox') {
          return {
            __futureox: true,
            resolution: [this.width, this.height],
            time: this.time,
            params: Array.from({ length: 16 }, (_, i) => [
              this.uniforms[4 + i * 4] ?? 0, this.uniforms[5 + i * 4] ?? 0,
              this.uniforms[6 + i * 4] ?? 0, this.uniforms[7 + i * 4] ?? 0,
            ]),
          }
        }
        throw new Error(`Unknown shader identifier ${expr.name}`)
      }
      case 'unary': {
        const value = this.evalExpr(expr.value, env, functions, depth)
        if (expr.op === '-') return mapUnary(value, x => -x)
        if (expr.op === '+') return value
        if (expr.op === '!') return !boolScalarize(value)
        if (expr.op === '~') return mapUnary(value, x => ~Number(x))
        throw new Error(`Unsupported shader unary operator ${expr.op}`)
      }
      case 'binary': {
        const a = this.evalExpr(expr.left, env, functions, depth)
        if (expr.op === '&&') return boolScalarize(a) && boolScalarize(this.evalExpr(expr.right, env, functions, depth))
        if (expr.op === '||') return boolScalarize(a) || boolScalarize(this.evalExpr(expr.right, env, functions, depth))
        const b = this.evalExpr(expr.right, env, functions, depth)
        return binaryNumeric(expr.op, a, b)
      }
      case 'vectorCtor': {
        if (expr.args.length === 0) return Array(expr.size).fill(0)
        const out: number[] = []
        let singleScalar = expr.args.length === 1
        for (const arg of expr.args) {
          const value = this.evalExpr(arg, env, functions, depth)
          if (isNumberArray(value)) { singleScalar = false; out.push(...value) }
          else if (typeof value === 'number') out.push(value)
          else throw new Error('Invalid shader vector constructor argument')
        }
        if (singleScalar && out.length === 1) return Array(expr.size).fill(out[0])
        if (out.length !== expr.size) throw new Error('Invalid shader vector constructor arity')
        return out
      }
      case 'call': {
        if (BUILTINS.has(expr.name) || ['f32', 'i32', 'u32', 'bool'].includes(expr.name)) {
          return evaluateBuiltin(expr.name, expr.args.map(arg => this.evalExpr(arg, env, functions, depth)))
        }
        const fn = functions.get(expr.name)
        if (!fn) throw new Error(`Unsupported shader call ${expr.name}`)
        if (expr.args.length !== fn.params.length) {
          throw new Error(`Shader function ${expr.name} expected ${fn.params.length} argument(s), got ${expr.args.length}`)
        }
        const fnEnv = new Map<string, Binding>()
        for (let i = 0; i < fn.params.length; i++) {
          fnEnv.set(fn.params[i], { value: this.evalExpr(expr.args[i], env, functions, depth), mutable: false })
        }
        // Keep the host uniform visible to helper functions too.
        const hostUniform = env.get('futureox')
        if (hostUniform !== undefined) fnEnv.set('futureox', hostUniform)
        const outcome = this.execBlock(fn.body, fnEnv, functions, depth + 1)
        if (!outcome.returned || outcome.value === undefined) throw new Error(`Shader helper ${expr.name} did not return a value`)
        return outcome.value
      }
      case 'member': {
        const target = this.evalExpr(expr.target, env, functions, depth)
        if (isFutureox(target)) {
          if (expr.name === 'resolution') return target.resolution
          if (expr.name === 'time') return target.time
          if (expr.name === 'params') return { __futureoxParams: true, values: target.params } satisfies FutureoxParams
          throw new Error(`Unknown futureox field ${expr.name}`)
        }
        if (isNumberArray(target) || isBoolArray(target)) {
          const indices = swizzleIndices(expr.name, target.length, false)
          if (indices.length === 1) return target[indices[0]]
          return indices.map(index => target[index]) as number[] | boolean[]
        }
        throw new Error(`Unsupported shader member ${expr.name}`)
      }
      case 'index': {
        const target = this.evalExpr(expr.target, env, functions, depth)
        const index = Math.trunc(Number(scalarize(this.evalExpr(expr.index, env, functions, depth))[0]))
        if (isFutureoxParams(target)) {
          if (!Number.isInteger(index) || index < 0 || index >= target.values.length) throw new Error('Shader uniform index out of range')
          return target.values[index]
        }
        if (isNumberArray(target) || isBoolArray(target)) {
          if (!Number.isInteger(index) || index < 0 || index >= target.length) throw new Error('Shader vector index out of range')
          return target[index] as number | boolean
        }
        throw new Error('Unsupported shader indexing')
      }
    }
  }
}

type CompiledShader = { shader: ShaderDefinition; functions: Map<string, FunctionDef>; entry: FunctionDef; uniforms: Float32Array }

const compiledCache = new Map<string, CompiledShader | null>()

function compileShader(shader: ShaderDefinition): CompiledShader {
  const key = JSON.stringify({ id: shader.id, entry: shader.entryPoint, source: shader.source, uniforms: shaderUniforms(shader) })
  if (compiledCache.has(key)) {
    const cached = compiledCache.get(key)
    if (!cached) throw new Error('Shader cannot be evaluated on the CPU reference')
    return cached
  }
  try {
    const stripped = stripWgslComments(shader.source)
    if (stripped === null) throw new Error('Unterminated comment')
    const parser = new Parser(tokenize(stripped))
    const fallback = parser.parse()
    const functions = new Map<string, FunctionDef>()
    for (const [name, def] of parser.allFunctions()) functions.set(name, def)
    const entry = functions.get(shader.entryPoint ?? 'main') ?? fallback
    functions.set(entry.name, entry)
    const compiled: CompiledShader = { shader, functions, entry, uniforms: new Float32Array(0) }
    if (compiledCache.size > 128) compiledCache.clear()
    compiledCache.set(key, compiled)
    return compiled
  } catch (error) {
    if (compiledCache.size > 128) compiledCache.clear()
    compiledCache.set(key, null)
    throw new Error(`Shader cannot be evaluated on the CPU reference: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Evaluate one shader pixel at normalized uv. Exposed for tests and previews. */
export function evaluateShader(shader: ShaderDefinition, uv: [number, number], resolution: [number, number], time = 0): [number, number, number, number] {
  const problem = shaderError(shader)
  if (problem) throw new Error(problem)
  const compiled = compileShader(shader)
  const uniforms = packShaderUniforms(shader, resolution, time)
  const evaluator = new Evaluator(uniforms, resolution[0], resolution[1], Math.max(0, time))
  return evaluator.run(compiled.entry, compiled.functions, uv)
}

/** Render a bounded RGBA8 buffer for a shader. Host caps cannot be widened by
 * callers: width/height are clamped and total pixels stay under 64K. */
export function renderShaderRgba(shader: ShaderDefinition, width: number, height: number, options: { time?: number; maxSide?: number; maxPixels?: number } = {}): { width: number; height: number; data: Uint8Array } {
  const maxSide = Math.max(1, Math.min(SHADER_PREVIEW_MAX_SIDE, Math.floor(options.maxSide ?? SHADER_PREVIEW_MAX_SIDE)))
  const maxPixels = Math.max(1, Math.min(SHADER_PREVIEW_MAX_PIXELS, Math.floor(options.maxPixels ?? SHADER_PREVIEW_MAX_PIXELS)))
  let w = Math.max(1, Math.min(maxSide, Math.round(Number.isFinite(width) ? width : 1)))
  let h = Math.max(1, Math.min(maxSide, Math.round(Number.isFinite(height) ? height : 1)))
  if (w * h > maxPixels) {
    const scale = Math.sqrt(maxPixels / (w * h))
    w = Math.max(1, Math.floor(w * scale))
    h = Math.max(1, Math.floor(h * scale))
  }
  const requestedTime = options.time ?? 0
  const time = Math.max(0, Math.min(3600, Number.isFinite(requestedTime) ? requestedTime : 0))
  const problem = shaderError(shader)
  if (problem) throw new Error(problem)
  const compiled = compileShader(shader)
  const uniforms = packShaderUniforms(shader, [w, h], time)
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const evaluator = new Evaluator(uniforms, w, h, Math.max(0, time))
      const [r, g, b, a] = evaluator.run(compiled.entry, compiled.functions, [(x + 0.5) / w, (y + 0.5) / h])
      const at = (y * w + x) * 4
      data[at] = Math.round(r * 255)
      data[at + 1] = Math.round(g * 255)
      data[at + 2] = Math.round(b * 255)
      data[at + 3] = Math.round(a * 255)
    }
  }
  return { width: w, height: h, data }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1, b = 0
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521 }
  return ((b << 16) | a) >>> 0
}

function zlibStore(bytes: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535))
  const out = new Uint8Array(2 + bytes.length + blocks * 5 + 4)
  let at = 0
  out[at++] = 0x78; out[at++] = 0x01
  for (let block = 0; block < blocks; block++) {
    const start = block * 65535
    const end = Math.min(bytes.length, start + 65535)
    const len = end - start
    out[at++] = block === blocks - 1 ? 1 : 0
    out[at++] = len & 0xff; out[at++] = (len >>> 8) & 0xff
    out[at++] = (~len) & 0xff; out[at++] = ((~len) >>> 8) & 0xff
    out.set(bytes.subarray(start, end), at)
    at += len
  }
  const adler = adler32(bytes)
  out[at++] = (adler >>> 24) & 0xff; out[at++] = (adler >>> 16) & 0xff
  out[at++] = (adler >>> 8) & 0xff; out[at++] = adler & 0xff
  return out
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** Minimal deterministic RGBA8 PNG encoder for bounded shader thumbnails. */
export function encodeRgbaPng(width: number, height: number, data: Uint8Array): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > SHADER_PREVIEW_MAX_PIXELS)
    throw new Error('Invalid PNG dimensions')
  if (data.length !== width * height * 4) throw new Error('Invalid PNG pixel buffer')
  const raw = new Uint8Array((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0
    raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  }
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width); ihdrView.setUint32(4, height)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const chunks = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibStore(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]
  const total = chunks.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of chunks) { out.set(part, at); at += part.length }
  return out
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function base64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2]
    out += BASE64[a >> 2]
    out += BASE64[((a & 3) << 4) | ((b ?? 0) >> 4)]
    out += b === undefined ? '=' : BASE64[((b & 15) << 2) | ((c ?? 0) >> 6)]
    out += c === undefined ? '=' : BASE64[c & 63]
  }
  return out
}

const previewCache = new Map<string, string | null>()

/** Rasterize a bounded shader preview to a PNG data URL. Returns null when the
 * source uses a construct outside the CPU reference subset, so callers can
 * keep the authored shader and fail closed instead of inventing pixels. */
export function shaderPreviewDataUrl(shader: ShaderDefinition, width: number, height: number, options: { time?: number } = {}): string | null {
  const key = `${shader.id}\u0000${shader.version ?? ''}\u0000${shader.entryPoint ?? ''}\u0000${shader.source}\u0000${JSON.stringify(shader.uniforms ?? [])}\u0000${Math.round(width)}x${Math.round(height)}\u0000${options.time ?? 0}`
  const cached = previewCache.get(key)
  if (cached !== undefined) return cached
  let result: string | null = null
  try {
    const image = renderShaderRgba(shader, width, height, { time: options.time })
    const png = encodeRgbaPng(image.width, image.height, image.data)
    result = `data:image/png;base64,${base64(png)}`
  } catch {
    result = null
  }
  if (previewCache.size > 128) previewCache.clear()
  previewCache.set(key, result)
  return result
}
