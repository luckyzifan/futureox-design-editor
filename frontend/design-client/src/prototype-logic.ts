/** Closed, typed prototype expressions. No source code, coercion, I/O or recursion references. */
import type { DesignDocument } from './model'
import type { PrototypeAction } from './prototype'
import { validColor } from './color'
import { protectedPageIds } from './fig-document'
import { normalizeSafePrototypeUrl } from './safe-url'
import { utf8ByteLength } from './shared/encoding'
export type Scalar = string | number | boolean
export type BuiltinFunc = 'round' | 'floor' | 'ceil' | 'abs' | 'min' | 'max' | 'length'
export const PROTOTYPE_BUILTIN_FUNCS: readonly BuiltinFunc[] = [
  'round', 'floor', 'ceil', 'abs', 'min', 'max', 'length',
] as const
export type ConditionalBranch = { condition: Expr; actions: PrototypeAction[] }
export type Expr =
  | { kind: 'literal'; value: Scalar }
  | { kind: 'variable'; id: string }
  | { kind: 'unary'; op: 'not' | 'negate' | 'stringify'; arg: Expr }
  | { kind: 'binary'; op: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'and' | 'or' | 'add' | 'subtract' | 'multiply' | 'divide' | 'mod' | 'concat'; left: Expr; right: Expr }
  | { kind: 'ternary'; cond: Expr; thenExpr: Expr; elseExpr: Expr }
  | { kind: 'call'; func: BuiltinFunc; args: Expr[] }
export const LOGIC_LIMITS = {depth:16,nodes:256,steps:512,number:1e12,stringBytes:4096} as const
export function scalar(value:unknown):Scalar {
  if(typeof value==='boolean')return value
  if(typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=LOGIC_LIMITS.number)return Object.is(value,-0)?0:value
  if(typeof value==='string'&&utf8ByteLength(value)<=LOGIC_LIMITS.stringBytes)return value
  throw new Error('Prototype scalar exceeds finite number/string limits')
}
export type LogicBudget = {steps:number}
export function tick(budget:LogicBudget){if(++budget.steps>LOGIC_LIMITS.steps)throw new Error('Prototype execution step budget exceeded')}
export function expressionType(expr:Expr,doc:DesignDocument,budget={nodes:0},depth=0,seen=new Set<object>()):string {
  if(!expr||typeof expr!=='object'||seen.has(expr)||depth>LOGIC_LIMITS.depth||++budget.nodes>LOGIC_LIMITS.nodes)throw new Error('Prototype expression cycle/depth/node budget')
  seen.add(expr)
  const fields:Record<string,string[]>={
    literal:['kind','value'],
    variable:['kind','id'],
    unary:['kind','op','arg'],
    binary:['kind','op','left','right'],
    ternary:['kind','cond','thenExpr','elseExpr'],
    call:['kind','func','args'],
  }
  if(!Object.hasOwn(fields,expr.kind)||Object.keys(expr).some(k=>!fields[expr.kind].includes(k)))throw new Error('Unknown prototype expression field')
  const child=(e:Expr)=>expressionType(e,doc,budget,depth+1,seen)
  let result:string
  if(expr.kind==='literal')result=typeof scalar(expr.value)
  else if(expr.kind==='variable'){
    const variables=doc.designSystem?.variables
    const variable=typeof expr.id==='string'&&variables&&Object.hasOwn(variables,expr.id)?variables[expr.id]:undefined
    if(!variable||!['number','timing','string','boolean','color'].includes(variable.kind))throw new Error('Prototype expression variable missing or unsupported')
    result=variable.kind==='timing'?'number':variable.kind
  }else if(expr.kind==='unary'){
    const type=child(expr.arg)
    if(expr.op==='stringify'){
      if(!['number','string','boolean','color'].includes(type))throw new Error('Prototype unary type mismatch')
      result='string'
    }else{
      const wanted=expr.op==='not'?'boolean':expr.op==='negate'?'number':''
      if(type!==wanted)throw new Error('Prototype unary type mismatch')
      result=wanted
    }
  }else if(expr.kind==='ternary'){
    if(child(expr.cond)!=='boolean')throw new Error('Prototype ternary condition requires boolean')
    const t1=child(expr.thenExpr),t2=child(expr.elseExpr)
    if(t1===t2)result=t1
    else if((t1==='color'&&t2==='string')||(t1==='string'&&t2==='color'))result='color'
    else throw new Error('Prototype ternary branch type mismatch')
  }else if(expr.kind==='call'){
    if(!Array.isArray(expr.args))throw new Error('Prototype function arity mismatch')
    if(['round','floor','ceil','abs'].includes(expr.func)){
      if(expr.args.length!==1)throw new Error('Prototype function arity mismatch')
      if(child(expr.args[0])!=='number')throw new Error('Prototype function argument type mismatch')
      result='number'
    }else if(expr.func==='min'||expr.func==='max'){
      if(expr.args.length!==2)throw new Error('Prototype function arity mismatch')
      if(child(expr.args[0])!=='number'||child(expr.args[1])!=='number')throw new Error('Prototype function argument type mismatch')
      result='number'
    }else if(expr.func==='length'){
      if(expr.args.length!==1)throw new Error('Prototype function arity mismatch')
      if(child(expr.args[0])!=='string')throw new Error('Prototype function argument type mismatch')
      result='number'
    }else{
      throw new Error('Unknown prototype function')
    }
  }else{
    const left=child(expr.left),right=child(expr.right)
    if(expr.op==='add'){
      if((left!=='number'&&left!=='string')||left!==right)throw new Error('Prototype binary type mismatch')
      result=left
    }else{
      const wanted=['and','or'].includes(expr.op)?'boolean':expr.op==='concat'?'string':['subtract','multiply','divide','mod','lt','lte','gt','gte'].includes(expr.op)?'number':undefined
      const colorStringEq=(expr.op==='eq'||expr.op==='ne')&&((left==='color'&&right==='string')||(left==='string'&&right==='color'))
      if((left!==right&&!colorStringEq)||(wanted&&left!==wanted)||(!wanted&&!['eq','ne'].includes(expr.op)))throw new Error('Prototype binary type mismatch')
      result=['eq','ne','lt','lte','gt','gte','and','or'].includes(expr.op)?'boolean':left
    }
  }
  seen.delete(expr);return result
}
type ComparableColor = { space: string; r: number; g: number; b: number; a: number }

const COLOR_NUM = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?'
const COLOR_CHAN = `${COLOR_NUM}%?`
const RGB_COMMA_RE = new RegExp(`^rgba?\\(\\s*(${COLOR_CHAN})\\s*,\\s*(${COLOR_CHAN})\\s*,\\s*(${COLOR_CHAN})(?:\\s*,\\s*(${COLOR_CHAN}))?\\s*\\)$`, 'i')
const RGB_SPACE_RE = new RegExp(`^rgba?\\(\\s*(${COLOR_CHAN})\\s+(${COLOR_CHAN})\\s+(${COLOR_CHAN})(?:\\s*\\/\\s*(${COLOR_CHAN}))?\\s*\\)$`, 'i')
const COLOR_FN_RE = new RegExp(`^color\\(\\s*([a-z0-9-]+)\\s+(${COLOR_CHAN})\\s+(${COLOR_CHAN})\\s+(${COLOR_CHAN})(?:\\s*\\/\\s*(${COLOR_CHAN}))?\\s*\\)$`, 'i')

function parseColor4Component(token: string): number {
  return token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token)
}

function parseRgbComponent(token: string): number {
  return token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token) / 255
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function parseComparableColor(value: string): ComparableColor | null {
  const trimmed = value.trim()
  const hexShort = /^#([0-9a-f]{3}|[0-9a-f]{4})$/i.exec(trimmed)
  if (hexShort) {
    const h = hexShort[1]
    return {
      space: 'srgb',
      r: parseInt(h[0] + h[0], 16) / 255,
      g: parseInt(h[1] + h[1], 16) / 255,
      b: parseInt(h[2] + h[2], 16) / 255,
      a: h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1,
    }
  }
  const hexLong = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed)
  if (hexLong) {
    const h = hexLong[1]
    return {
      space: 'srgb',
      r: parseInt(h.slice(0, 2), 16) / 255,
      g: parseInt(h.slice(2, 4), 16) / 255,
      b: parseInt(h.slice(4, 6), 16) / 255,
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    }
  }
  const rgb = RGB_COMMA_RE.exec(trimmed) ?? RGB_SPACE_RE.exec(trimmed)
  if (rgb) {
    const r = parseRgbComponent(rgb[1])
    const g = parseRgbComponent(rgb[2])
    const b = parseRgbComponent(rgb[3])
    const a = rgb[4] === undefined ? 1 : parseColor4Component(rgb[4])
    if (![r, g, b, a].every(Number.isFinite)) return null
    return { space: 'srgb', r: clampUnit(r), g: clampUnit(g), b: clampUnit(b), a: clampUnit(a) }
  }
  const fn = COLOR_FN_RE.exec(trimmed)
  if (fn) {
    const r = parseColor4Component(fn[2])
    const g = parseColor4Component(fn[3])
    const b = parseColor4Component(fn[4])
    const a = fn[5] === undefined ? 1 : parseColor4Component(fn[5])
    if (![r, g, b, a].every(Number.isFinite)) return null
    return { space: fn[1].toLowerCase(), r, g, b, a: clampUnit(a) }
  }
  return null
}

/** Compare prototype scalars, normalizing case and canonical color formats when both sides are color strings. */
export function prototypeScalarsEqual(left: Scalar, right: Scalar): boolean {
  if (left === right) return true
  if (typeof left === 'string' && typeof right === 'string') {
    const c1 = parseComparableColor(left)
    const c2 = parseComparableColor(right)
    if (c1 && c2) {
      return c1.space === c2.space &&
        Math.abs(c1.r - c2.r) <= 1e-5 &&
        Math.abs(c1.g - c2.g) <= 1e-5 &&
        Math.abs(c1.b - c2.b) <= 1e-5 &&
        Math.abs(c1.a - c2.a) <= 1e-5
    }
  }
  return false
}

export function evaluate(expr:Expr,read:(id:string)=>Scalar,budget:LogicBudget):Scalar {
  tick(budget)
  if(expr.kind==='literal')return scalar(expr.value)
  if(expr.kind==='variable')return scalar(read(expr.id))
  if(expr.kind==='unary'){
    const value=evaluate(expr.arg,read,budget)
    if(expr.op==='stringify')return scalar(String(value))
    if(typeof value!==(expr.op==='not'?'boolean':'number'))throw new Error('Prototype unary runtime type mismatch')
    return expr.op==='not'?!value:scalar(-(value as number))
  }
  if(expr.kind==='ternary'){
    const cond=evaluate(expr.cond,read,budget)
    if(typeof cond!=='boolean')throw new Error('Prototype ternary runtime condition mismatch')
    return evaluate(cond?expr.thenExpr:expr.elseExpr,read,budget)
  }
  if(expr.kind==='call'){
    if(!Array.isArray(expr.args))throw new Error('Prototype function arity mismatch')
    if(['round','floor','ceil','abs'].includes(expr.func)){
      if(expr.args.length!==1)throw new Error('Prototype function arity mismatch')
      const arg=evaluate(expr.args[0],read,budget)
      if(typeof arg!=='number')throw new Error('Prototype function argument type mismatch')
      if(expr.func==='round')return scalar(Math.sign(arg)*Math.floor(Math.abs(arg)+0.5))
      if(expr.func==='floor')return scalar(Math.floor(arg))
      if(expr.func==='ceil')return scalar(Math.ceil(arg))
      return scalar(Math.abs(arg))
    }
    if(expr.func==='min'||expr.func==='max'){
      if(expr.args.length!==2)throw new Error('Prototype function arity mismatch')
      const a=evaluate(expr.args[0],read,budget),b=evaluate(expr.args[1],read,budget)
      if(typeof a!=='number'||typeof b!=='number')throw new Error('Prototype function argument type mismatch')
      return scalar(expr.func==='min'?Math.min(a,b):Math.max(a,b))
    }
    if(expr.func==='length'){
      if(expr.args.length!==1)throw new Error('Prototype function arity mismatch')
      const arg=evaluate(expr.args[0],read,budget)
      if(typeof arg!=='string')throw new Error('Prototype function argument type mismatch')
      return scalar(Array.from(arg).length)
    }
    throw new Error('Unknown prototype function')
  }
  const left=evaluate(expr.left,read,budget)
  if(expr.op==='add'){
    if(typeof left!=='number'&&typeof left!=='string')throw new Error('Prototype binary runtime type mismatch')
    const right=evaluate(expr.right,read,budget)
    if(typeof right!==typeof left)throw new Error('Prototype binary runtime type mismatch')
    return typeof left==='string'?scalar(left+(right as string)):scalar(left+(right as number))
  }
  const expected=['and','or'].includes(expr.op)?'boolean':expr.op==='concat'?'string':['eq','ne'].includes(expr.op)?typeof left:'number'
  if(typeof left!==expected)throw new Error('Prototype binary runtime type mismatch')
  if(expr.op==='and'&&left===false)return false
  if(expr.op==='or'&&left===true)return true
  const right=evaluate(expr.right,read,budget)
  if(typeof right!==expected)throw new Error('Prototype binary runtime type mismatch')
  switch(expr.op){
    case 'eq':return prototypeScalarsEqual(left,right);case 'ne':return !prototypeScalarsEqual(left,right)
    case 'lt':return left<right;case 'lte':return left<=right;case 'gt':return left>right;case 'gte':return left>=right
    case 'and':return left===true&&right===true;case 'or':return left===true||right===true
    case 'concat':return scalar((left as string)+(right as string))
    case 'subtract':return scalar((left as number)-(right as number));case 'multiply':return scalar((left as number)*(right as number))
    case 'divide':if(right===0||!Number.isFinite(right as number))throw new Error('Prototype division by zero');return scalar((left as number)/(right as number))
    case 'mod':if(right===0||!Number.isFinite(right as number))throw new Error('Prototype modulo by zero');return scalar((left as number)%(right as number))
  }
}

/** Select the first matching action list for an `if` / `elseIf` / `else` chain. */
export function selectConditionalBranch(
  action: PrototypeAction,
  read: (id: string) => Scalar,
  budget: LogicBudget,
): PrototypeAction[] {
  if (!action.expression) throw new Error('Prototype if requires boolean expression and branches')
  if (evaluate(action.expression, read, budget) === true) return action.thenActions ?? []
  for (const branch of action.elseIf ?? []) {
    tick(budget)
    if (evaluate(branch.condition, read, budget) === true) return branch.actions
  }
  return action.elseActions ?? []
}

/** Evaluate an `open-link` action's URL (dynamic `linkParam` expression or static `url`),
 * failing closed on unsafe schemes (`javascript:`, `data:`, `file:`, `vbscript:`, etc.). */
export function resolveOpenLinkUrl(
  action: PrototypeAction,
  read: (id: string) => Scalar,
  budget: LogicBudget,
): string {
  let raw: string | undefined
  if (action.linkParam !== undefined) {
    const evaluated = evaluate(action.linkParam, read, budget)
    if (typeof evaluated !== 'string') throw new Error('Prototype linkParam expression must return string')
    raw = evaluated
  } else {
    raw = action.url
  }
  const safeUrl = normalizeSafePrototypeUrl(raw)
  if (!safeUrl) throw new Error('外部链接仅支持 http、https 或 mailto 协议')
  return safeUrl
}

/** Apply a `SetVariableMode` switch either globally or scoped to a container/frame/instance node. */
export function applyScopedVariableMode(
  state: { activeModes?: Record<string, string>; nodeVariableModes?: Record<string, Record<string, string>> },
  collectionId: string,
  modeId: string,
  targetNodeId?: string,
): void {
  if (targetNodeId) {
    const byNode = (state.nodeVariableModes ??= {})
    byNode[targetNodeId] = { ...(byNode[targetNodeId] ?? {}), [collectionId]: modeId }
  } else {
    ;(state.activeModes ??= {})[collectionId] = modeId
  }
}

/** Resolve effective variable modes for `nodeId`, layering runtime global modes,
 * authored page/node modes, and runtime container-scoped `nodeVariableModes`. */
export function resolveNodeScopedModes(
  doc: DesignDocument,
  nodeId: string,
  state: { activeModes?: Record<string, string>; nodeVariableModes?: Record<string, Record<string, string>> },
): Record<string, string> {
  const parents = new Map<string, string>()
  const nodePage = new Map<string, string>()
  for (const page of doc.pages) {
    const stack = [...page.children]
    const seen = new Set<string>()
    while (stack.length) {
      const cur = stack.pop()
      if (!cur || seen.has(cur)) continue
      seen.add(cur)
      nodePage.set(cur, page.id)
      const n = Object.hasOwn(doc.nodes, cur) ? doc.nodes[cur] : undefined
      if (!n) continue
      for (const child of n.children) {
        parents.set(child, cur)
        stack.push(child)
      }
    }
  }
  const chain: string[] = []
  let at: string | undefined = nodeId
  const guard = new Set<string>()
  while (at && !guard.has(at) && Object.hasOwn(doc.nodes, at)) {
    guard.add(at)
    chain.push(at)
    at = parents.get(at)
  }
  chain.reverse()
  const out: Record<string, string> = { ...(doc.designSystem?.activeModes ?? {}), ...(state.activeModes ?? {}) }
  const pid = nodePage.get(nodeId)
  const page = pid ? doc.pages.find(p => p.id === pid) : undefined
  if (page?.variableModes) Object.assign(out, page.variableModes)
  for (const id of chain) {
    const authored = doc.nodes[id]?.variableModes
    if (authored) Object.assign(out, authored)
    const runtime = state.nodeVariableModes?.[id]
    if (runtime) Object.assign(out, runtime)
  }
  return out
}

type ExprTok =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'id'; v: string }
  | { k: 'var'; v: string }
  | { k: 'op'; v: string }

function tokenizePrototypeExpr(input: string): ExprTok[] {
  if (utf8ByteLength(input) > LOGIC_LIMITS.stringBytes) throw new Error('Prototype expression exceeds length limit')
  const out: ExprTok[] = []
  let i = 0
  while (i < input.length) {
    const ch = input[i]
    if (/\s/.test(ch)) { i += 1; continue }
    if (out.length >= LOGIC_LIMITS.nodes * 2) throw new Error('Prototype expression cycle/depth/node budget')
    const two = input.slice(i, i + 2)
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      out.push({ k: 'op', v: two }); i += 2; continue
    }
    if ('(),?:+-*/%!<>'.includes(ch)) { out.push({ k: 'op', v: ch }); i += 1; continue }
    if (ch === '`') {
      i += 1
      const start = i
      while (i < input.length && input[i] !== '`') i += 1
      if (i >= input.length) throw new Error('Unterminated variable reference')
      const id = input.slice(start, i)
      i += 1
      if (!id || /[\r\n\0]/.test(id)) throw new Error('Invalid prototype variable reference')
      out.push({ k: 'var', v: id })
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch; i += 1
      let s = '', closed = false
      while (i < input.length) {
        const c = input[i]; i += 1
        if (c === quote) { closed = true; break }
        if (c === '\\') {
          if (i >= input.length) throw new Error('Unterminated string escape')
          const esc = input[i]; i += 1
          s += esc === 'n' ? '\n' : esc === 'r' ? '\r' : esc === 't' ? '\t' : esc
        } else s += c
      }
      if (!closed) throw new Error('Unterminated string literal')
      out.push({ k: 'str', v: s }); continue
    }
    if (/[0-9]/.test(ch)) {
      const start = i
      while (i < input.length && /[0-9]/.test(input[i])) i += 1
      if (input[i] === '.') { i += 1; while (i < input.length && /[0-9]/.test(input[i])) i += 1 }
      const n = Number(input.slice(start, i))
      if (!Number.isFinite(n) || Math.abs(n) > LOGIC_LIMITS.number) throw new Error('Prototype scalar exceeds finite number/string limits')
      out.push({ k: 'num', v: n }); continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      while (i < input.length && /[A-Za-z0-9_]/.test(input[i])) i += 1
      const id = input.slice(start, i)
      if (id === 'true' || id === 'false') out.push({ k: 'bool', v: id === 'true' })
      else out.push({ k: 'id', v: id })
      continue
    }
    throw new Error('Unexpected character in prototype expression')
  }
  return out
}

/** Parse a bounded prototype expression string (supporting `%`, `round`/`floor`/
 * `ceil`/`abs`/`min`/`max`/`length`, ternary, arithmetic, comparisons, and boolean logic). */
export function parsePrototypeExpr(input: string, doc?: DesignDocument): Expr {
  const tokens = tokenizePrototypeExpr(input)
  if (!tokens.length) throw new Error('Empty prototype expression')
  let pos = 0, nodes = 0
  const count = (depth: number) => {
    if (depth > LOGIC_LIMITS.depth || ++nodes > LOGIC_LIMITS.nodes) throw new Error('Prototype expression cycle/depth/node budget')
  }
  const isStringExpr = (expr: Expr): boolean => {
    if (expr.kind === 'literal') return typeof expr.value === 'string'
    if (expr.kind === 'unary') return expr.op === 'stringify'
    if (expr.kind === 'binary') return expr.op === 'concat'
    if (expr.kind === 'ternary') return isStringExpr(expr.thenExpr) && isStringExpr(expr.elseExpr)
    if (expr.kind === 'variable' && doc) {
      const variables = doc.designSystem?.variables
      return !!(variables && Object.hasOwn(variables, expr.id) && variables[expr.id]?.kind === 'string')
    }
    return false
  }
  const peekOp = (v: string) => tokens[pos]?.k === 'op' && tokens[pos].v === v
  const parseTernary = (d: number): Expr => {
    count(d)
    const cond = parseOr(d + 1)
    if (!peekOp('?')) return cond
    pos += 1
    const thenExpr = parseTernary(d + 1)
    if (!peekOp(':')) throw new Error("Expected ':' in ternary expression")
    pos += 1
    const elseExpr = parseTernary(d + 1)
    return { kind: 'ternary', cond, thenExpr, elseExpr }
  }
  const parseOr = (d: number): Expr => {
    let left = parseAnd(d)
    while (peekOp('||')) { pos += 1; count(d); left = { kind: 'binary', op: 'or', left, right: parseAnd(d) } }
    return left
  }
  const parseAnd = (d: number): Expr => {
    let left = parseEq(d)
    while (peekOp('&&')) { pos += 1; count(d); left = { kind: 'binary', op: 'and', left, right: parseEq(d) } }
    return left
  }
  const parseEq = (d: number): Expr => {
    let left = parseCmp(d)
    while (peekOp('==') || peekOp('!=')) {
      const op = tokens[pos].v === '==' ? 'eq' : 'ne'; pos += 1; count(d)
      left = { kind: 'binary', op, left, right: parseCmp(d) }
    }
    return left
  }
  const parseCmp = (d: number): Expr => {
    let left = parseAdd(d)
    while (peekOp('<') || peekOp('<=') || peekOp('>') || peekOp('>=')) {
      const v = tokens[pos].v; pos += 1; count(d)
      const op = v === '<' ? 'lt' : v === '<=' ? 'lte' : v === '>' ? 'gt' : 'gte'
      left = { kind: 'binary', op, left, right: parseAdd(d) }
    }
    return left
  }
  const parseAdd = (d: number): Expr => {
    let left = parseMul(d)
    while (peekOp('+') || peekOp('-')) {
      const isPlus = tokens[pos].v === '+'; pos += 1; count(d)
      const right = parseMul(d)
      const isStr = isPlus && (isStringExpr(left) || isStringExpr(right))
      left = { kind: 'binary', op: isPlus ? (isStr ? 'concat' : 'add') : 'subtract', left, right }
    }
    return left
  }
  const parseMul = (d: number): Expr => {
    let left = parseUnary(d)
    while (peekOp('*') || peekOp('/') || peekOp('%')) {
      const v = tokens[pos].v; pos += 1; count(d)
      const op = v === '*' ? 'multiply' : v === '/' ? 'divide' : 'mod'
      left = { kind: 'binary', op, left, right: parseUnary(d) }
    }
    return left
  }
  const parseUnary = (d: number): Expr => {
    if (peekOp('!')) { pos += 1; count(d); return { kind: 'unary', op: 'not', arg: parseUnary(d + 1) } }
    if (peekOp('-')) { pos += 1; count(d); return { kind: 'unary', op: 'negate', arg: parseUnary(d + 1) } }
    return parsePrimary(d)
  }
  const parsePrimary = (d: number): Expr => {
    count(d)
    const tok = tokens[pos]
    if (!tok) throw new Error('Unexpected end of prototype expression')
    pos += 1
    if (tok.k === 'num') return { kind: 'literal', value: tok.v }
    if (tok.k === 'str') return { kind: 'literal', value: tok.v }
    if (tok.k === 'bool') return { kind: 'literal', value: tok.v }
    if (tok.k === 'var') return { kind: 'variable', id: tok.v }
    if (tok.k === 'id') {
      if (peekOp('(')) {
        pos += 1
        const args: Expr[] = []
        if (!peekOp(')')) {
          for (;;) {
            args.push(parseTernary(d + 1))
            if (peekOp(',')) pos += 1
            else break
          }
        }
        if (!peekOp(')')) throw new Error("Expected ')' after function arguments")
        pos += 1
        if (tok.v === 'stringify') {
          if (args.length !== 1) throw new Error('Prototype function arity mismatch')
          return { kind: 'unary', op: 'stringify', arg: args[0] }
        }
        if (!(PROTOTYPE_BUILTIN_FUNCS as readonly string[]).includes(tok.v)) throw new Error('Unknown prototype function')
        return { kind: 'call', func: tok.v as BuiltinFunc, args }
      }
      return { kind: 'variable', id: tok.v }
    }
    if (tok.k === 'op' && tok.v === '(') {
      const inner = parseTernary(d + 1)
      if (!peekOp(')')) throw new Error("Expected ')'")
      pos += 1
      return inner
    }
    throw new Error('Unexpected token in prototype expression')
  }
  const parsed = parseTernary(0)
  if (pos !== tokens.length) throw new Error('Trailing tokens in prototype expression')
  return parsed
}
const VARIABLE_EASING_NAMES = new Set([
  'linear','ease-in','ease-out','ease-in-out','spring','gentle-spring','quick-spring','bouncy-spring','slow-spring','custom-spring',
  'ease-in-sine','ease-out-sine','ease-in-out-sine','ease-in-quad','ease-out-quad','ease-in-out-quad',
  'ease-in-cubic','ease-out-cubic','ease-in-out-cubic','ease-in-quart','ease-out-quart','ease-in-out-quart',
  'ease-in-quint','ease-out-quint','ease-in-out-quint','ease-in-expo','ease-out-expo','ease-in-out-expo',
  'ease-in-circ','ease-out-circ','ease-in-out-circ',
])
function validVariableEasing(value:unknown):boolean {
  if(typeof value!=='string')return false
  if(VARIABLE_EASING_NAMES.has(value))return true
  const match=/^cubic-bezier\(([^)]+)\)$/.exec(value)
  if(!match)return false
  const parts=match[1].split(',').map(part=>part.trim())
  if(parts.length!==4||!parts.every(part=>/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(part)))return false
  const values=parts.map(Number)
  return values.every((component,index)=>Number.isFinite(component)&&
    (index%2===0?component>=0&&component<=1:Math.abs(component)<=10))
}
function validSetVariableLiteral(doc:DesignDocument,kind:string,value:unknown):boolean {
  if(kind==='number')return typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=LOGIC_LIMITS.number
  if(kind==='timing')return typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1e7
  if(kind==='boolean')return typeof value==='boolean'
  if(kind==='easing')return validVariableEasing(value)&&utf8ByteLength(value as string)<=LOGIC_LIMITS.stringBytes
  if(kind==='color')return typeof value==='string'&&utf8ByteLength(value)<=LOGIC_LIMITS.stringBytes&&validColor(value,!!doc.colorManagement)
  if(kind==='string')return typeof value==='string'&&utf8ByteLength(value)<=LOGIC_LIMITS.stringBytes
  return false
}
function foldConstantPrototypeExpr(expr:Expr):{ok:true;value:Scalar}|{ok:false} {
  if(expressionVariables(expr).length>0)return {ok:false}
  try{
    return {ok:true,value:evaluate(expr,()=>{throw new Error('Non-constant prototype expression')},{steps:0})}
  }catch{
    return {ok:false}
  }
}
const MAX_COLLECTION_INHERITANCE_DEPTH = 16

/** Return true iff `candidateId` exists and matches or transitively extends
 * `baseId` within the 16-level acyclic inheritance bound. */
export function resolvesVariableCollection(
  collections: Record<string, { extendsCollectionId?: string }> | undefined,
  candidateId: string,
  baseId: string,
): boolean {
  if (!collections || !Object.hasOwn(collections, candidateId)) return false
  let current: string | undefined = candidateId
  const seen = new Set<string>()
  let matched = false
  for (let depth = 0; current !== undefined; depth++) {
    if (depth > MAX_COLLECTION_INHERITANCE_DEPTH || seen.has(current) || !Object.hasOwn(collections, current)) return false
    seen.add(current)
    if (current === baseId) matched = true
    const next: string | undefined = collections[current].extendsCollectionId
    if (next !== undefined && !next) return false
    current = next
  }
  return matched
}

function nodeOnAnyEditablePage(doc: DesignDocument, nodeId: string): boolean {
  if (!nodeId || !Object.hasOwn(doc.nodes, nodeId)) return false
  const protectedPages = protectedPageIds(doc)
  const libraryOwned = new Set<string>()
  for (const library of Object.values(doc.designSystem?.libraries || {})) {
    for (const id of library.componentIds) libraryOwned.add(id)
    for (const id of Object.values(library.nodeMap)) libraryOwned.add(id)
  }
  const visited = new Set<string>()
  const stack: string[] = []
  for (const page of doc.pages) {
    if (protectedPages.has(page.id)) continue
    stack.push(...page.children)
  }
  while (stack.length) {
    const id = stack.pop()
    if (!id || visited.has(id) || libraryOwned.has(id)) continue
    visited.add(id)
    if (id === nodeId) return true
    const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
    if (node) stack.push(...node.children)
  }
  return false
}

function validateSetVariableAction(doc:DesignDocument,a:PrototypeAction,budget:{nodes:number}) {
  for(const field of ['targetVariable','targetVariableModeId','targetVariableSetId','targetVariableSetKey'] as const){
    const ref=a[field]
    if(ref!==undefined&&(typeof ref!=='string'||!ref))throw new Error('Empty prototype variable reference')
  }
  if(a.target!==undefined&&typeof a.target!=='string')throw new Error('Missing prototype variable')
  const rawData=a.targetVariableData as unknown
  if(rawData!==undefined){
    if(!rawData||typeof rawData!=='object'||Array.isArray(rawData))throw new Error('Invalid prototype variable data')
    const data=rawData as Record<string,unknown>
    for(const key of ['id','modeId'] as const){
      const value=data[key]
      if(value!==undefined&&(typeof value!=='string'||!value))throw new Error('Invalid prototype variable data')
    }
  }
  if(a.expression!==undefined&&a.value!==undefined)throw new Error('Expression requires assignment without literal value')
  const data=a.targetVariableData
  const varId=a.targetVariable||data?.id||a.target
  const modeId=a.targetVariableModeId||data?.modeId
  const collectionId=a.targetVariableSetId||a.targetVariableSetKey
  if(!varId){
    if(a.value===undefined&&a.expression===undefined&&modeId&&collectionId){
      const collections=doc.designSystem?.collections
      const collection=collections&&Object.hasOwn(collections,collectionId)?collections[collectionId]:undefined
      if(!collection)throw new Error('Missing prototype variable collection')
      if(!collection.modes.includes(modeId))throw new Error('Unknown prototype variable mode')
      if(a.targetNodeId!==undefined){
        if(typeof a.targetNodeId!=='string'||!nodeOnAnyEditablePage(doc,a.targetNodeId))throw new Error('Missing prototype target node')
      }
      return
    }
    throw new Error('Missing prototype variable')
  }
  if(a.targetNodeId!==undefined)throw new Error('Prototype targetNodeId requires a set-variable mode action')
  const variables=doc.designSystem?.variables
  const variable=variables&&Object.hasOwn(variables,varId)?variables[varId]:undefined
  if(!variable)throw new Error('Missing prototype variable')
  if(modeId!==undefined){
    const collections=doc.designSystem?.collections
    const targetColId=collectionId??variable.collection
    const collection=collections&&Object.hasOwn(collections,targetColId)?collections[targetColId]:undefined
    if(!collection||(collectionId&&!resolvesVariableCollection(collections,collectionId,variable.collection))||!collection.modes.includes(modeId))throw new Error('Unknown prototype variable mode')
  }
  if(a.expression!==undefined){
    const exprKind=expressionType(a.expression,doc,budget)
    if(exprKind!==variable.kind&&!(variable.kind==='color'&&exprKind==='string')&&!(variable.kind==='timing'&&exprKind==='number'))throw new Error('Prototype assignment expression type mismatch')
    const folded=foldConstantPrototypeExpr(a.expression)
    if(variable.kind==='color'&&folded.ok&&!validSetVariableLiteral(doc,'color',folded.value))throw new Error('Prototype value type mismatch')
    if(variable.kind==='timing'&&folded.ok&&!validSetVariableLiteral(doc,'timing',folded.value))throw new Error('Prototype value type mismatch')
    return
  }
  if(a.value===undefined)throw new Error('Missing prototype value')
  if(!validSetVariableLiteral(doc,variable.kind,a.value))throw new Error('Prototype value type mismatch')
}
const MEDIA_TIME_MAX = 1e6

export function validateLogicActions(doc:DesignDocument,actions:PrototypeAction[],budget={nodes:0},depth=0,seen=new Set<object>()) {
  if(!Array.isArray(actions)||actions.length>32||depth>LOGIC_LIMITS.depth||seen.has(actions))throw new Error('Prototype action depth/cycle/list budget')
  seen.add(actions)
  for(const a of actions){
    if(!a||typeof a!=='object'||++budget.nodes>LOGIC_LIMITS.nodes)throw new Error('Prototype action node budget')
    for(const time of [a.mediaSkipByAmount,a.mediaSkipToTime]){
      if(time!==undefined&&(typeof time!=='number'||!Number.isFinite(time)||time<0||time>MEDIA_TIME_MAX))throw new Error('Invalid prototype media time')
    }
    if(a.targetNodeId!==undefined&&a.kind!=='set-variable')throw new Error('Prototype targetNodeId requires a set-variable mode action')
    if(a.linkParam!==undefined&&a.kind!=='open-link')throw new Error('Prototype linkParam requires open-link action')
    if(a.kind==='if'){
      if(!a.expression||expressionType(a.expression,doc,budget)!=='boolean'||!Array.isArray(a.thenActions)||!Array.isArray(a.elseActions))throw new Error('Prototype if requires boolean expression and branches')
      validateLogicActions(doc,a.thenActions,budget,depth+1,seen)
      if(a.elseIf!==undefined){
        if(!Array.isArray(a.elseIf)||a.elseIf.length>32)throw new Error('Prototype action depth/cycle/list budget')
        for(const branch of a.elseIf){
          if(!branch||typeof branch!=='object'||++budget.nodes>LOGIC_LIMITS.nodes)throw new Error('Prototype action node budget')
          if(Object.keys(branch).some(k=>k!=='condition'&&k!=='actions'))throw new Error('Unknown prototype branch field')
          if(!branch.condition||expressionType(branch.condition,doc,budget)!=='boolean'||!Array.isArray(branch.actions))throw new Error('Prototype if requires boolean expression and branches')
          validateLogicActions(doc,branch.actions,budget,depth+1,seen)
        }
      }
      validateLogicActions(doc,a.elseActions,budget,depth+1,seen)
    }else{
      if(a.thenActions!==undefined||a.elseActions!==undefined||(a.elseIf!==undefined&&a.elseIf.length>0))throw new Error('Branches require if action')
      if(a.kind==='set-variable'){
        validateSetVariableAction(doc,a,budget)
      }else if(a.kind==='open-link'&&a.linkParam!==undefined){
        if(expressionType(a.linkParam,doc,budget)!=='string')throw new Error('Prototype linkParam expression must return string')
        if(a.linkParam.kind==='literal'&&!normalizeSafePrototypeUrl(String(a.linkParam.value)))throw new Error('Invalid or unsafe prototype link URL')
      }else if(a.expression!==undefined){
        throw new Error('Expression requires assignment without literal value')
      }
    }
  }
  seen.delete(actions)
}
export const hasLogic = (actions:PrototypeAction[]):boolean => actions.some(a=>a.kind==='if'||a.expression!==undefined||a.linkParam!==undefined||(a.elseIf?.length??0)>0)
/** Visitors also keep clipboard, variable deletion and graph edits lossless. */
export function allActions(actions:PrototypeAction[]):PrototypeAction[]{return actions.flatMap(a=>[a,...allActions(a.thenActions||[]),...(a.elseIf||[]).flatMap(b=>allActions(b.actions||[])),...allActions(a.elseActions||[])])}
export function expressionVariables(expr?:Expr):Extract<Expr,{kind:'variable'}>[]{
  if(!expr)return []
  if(expr.kind==='variable')return [expr]
  if(expr.kind==='unary')return expressionVariables(expr.arg)
  if(expr.kind==='binary')return [...expressionVariables(expr.left),...expressionVariables(expr.right)]
  if(expr.kind==='ternary')return [...expressionVariables(expr.cond),...expressionVariables(expr.thenExpr),...expressionVariables(expr.elseExpr)]
  if(expr.kind==='call')return expr.args.flatMap(expressionVariables)
  return []
}

export type PrototypeInteractionReference = {
  condition?: { variable: string }
  actions: PrototypeAction[]
  endActions?: PrototypeAction[]
}

function actionVariableFields(action: PrototypeAction): string[] {
  const refs: string[] = []
  if (typeof action.targetVariable === 'string') refs.push(action.targetVariable)
  if (typeof action.targetVariableData?.id === 'string') refs.push(action.targetVariableData.id)
  if (action.kind === 'set-variable' && typeof action.target === 'string') refs.push(action.target)
  if (typeof action.transitionDurationVar === 'string') refs.push(action.transitionDurationVar)
  if (typeof action.transitionEasingVar === 'string') refs.push(action.transitionEasingVar)
  refs.push(...expressionVariables(action.expression).map(variable => variable.id))
  refs.push(...expressionVariables(action.linkParam).map(variable => variable.id))
  for (const branch of action.elseIf ?? []) {
    refs.push(...expressionVariables(branch.condition).map(variable => variable.id))
  }
  return refs
}

function actionCollectionFields(action: PrototypeAction): string[] {
  const refs: string[] = []
  if (typeof action.targetVariableSetId === 'string') refs.push(action.targetVariableSetId)
  if (typeof action.targetVariableSetKey === 'string') refs.push(action.targetVariableSetKey)
  return refs
}

export function isOverrideInteractionList(raw: unknown): raw is PrototypeInteractionReference[] {
  if (!Array.isArray(raw)) return false
  for (const item of raw) {
    if (!item || typeof item !== 'object') return false
    const candidate = item as { trigger?: unknown; actions?: unknown }
    if (typeof candidate.trigger !== 'string' || !Array.isArray(candidate.actions)) return false
    if (candidate.actions.some(action => !action || typeof action !== 'object' || typeof (action as { kind?: unknown }).kind !== 'string')) return false
  }
  return true
}

/** Check one prototype interaction list (node-level or instance override) for
 * dangling variable or collection references. */
export function prototypeInteractionListReferences(
  events: readonly PrototypeInteractionReference[] | undefined,
  foreign: (id: string) => boolean,
): boolean {
  if (!events) return false
  for (const event of events) {
    if (typeof event.condition?.variable === 'string' && foreign(event.condition.variable)) return true
    for (const action of allActions([...(event.actions ?? []), ...(event.endActions ?? [])])) {
      if (actionVariableFields(action).some(foreign) || actionCollectionFields(action).some(foreign)) return true
    }
  }
  return false
}

/** Check document-level prototype interactions for dangling variable or
 * collection references before a library release is uninstalled. */
export function prototypeInteractionsReference(
  interactions: Record<string, readonly PrototypeInteractionReference[]> | undefined,
  foreign: (id: string) => boolean,
): boolean {
  if (!interactions) return false
  for (const events of Object.values(interactions)) {
    if (prototypeInteractionListReferences(events, foreign)) return true
  }
  return false
}

/** Remap variable and collection references inside a prototype interaction list
 * (used by both document-level interactions and component instance overrides). */
export function remapPrototypeInteractionListReferences(
  events: PrototypeInteractionReference[] | undefined,
  ids: { variables: ReadonlyMap<string, string>; collections: ReadonlyMap<string, string> },
): void {
  if (!events?.length) return
  for (const event of events) {
    if (typeof event.condition?.variable === 'string') {
      event.condition.variable = ids.variables.get(event.condition.variable) ?? event.condition.variable
    }
    for (const action of allActions([...(event.actions ?? []), ...(event.endActions ?? [])])) {
      if (action.kind === 'set-variable' && typeof action.target === 'string') {
        action.target = ids.variables.get(action.target) ?? action.target
      }
      if (typeof action.targetVariable === 'string') {
        action.targetVariable = ids.variables.get(action.targetVariable) ?? action.targetVariable
      }
      if (typeof action.targetVariableData?.id === 'string') {
        action.targetVariableData.id = ids.variables.get(action.targetVariableData.id) ?? action.targetVariableData.id
      }
      if (typeof action.targetVariableSetId === 'string') {
        action.targetVariableSetId = ids.collections.get(action.targetVariableSetId) ?? action.targetVariableSetId
      }
      if (typeof action.targetVariableSetKey === 'string') {
        action.targetVariableSetKey = ids.collections.get(action.targetVariableSetKey) ?? action.targetVariableSetKey
      }
      if (typeof action.transitionDurationVar === 'string') {
        action.transitionDurationVar = ids.variables.get(action.transitionDurationVar) ?? action.transitionDurationVar
      }
      if (typeof action.transitionEasingVar === 'string') {
        action.transitionEasingVar = ids.variables.get(action.transitionEasingVar) ?? action.transitionEasingVar
      }
      for (const ref of expressionVariables(action.expression)) {
        ref.id = ids.variables.get(ref.id) ?? ref.id
      }
      for (const ref of expressionVariables(action.linkParam)) {
        ref.id = ids.variables.get(ref.id) ?? ref.id
      }
      for (const branch of action.elseIf ?? []) {
        for (const ref of expressionVariables(branch.condition)) {
          ref.id = ids.variables.get(ref.id) ?? ref.id
        }
      }
    }
  }
}

/** Remove dangling library prototype actions/conditions from one interaction
 * list while keeping clean interactions valid. */
export function stripPrototypeInteractionListVariableReferences(
  events: PrototypeInteractionReference[],
  foreign: (id: string) => boolean,
): { events: PrototypeInteractionReference[]; changed: boolean } {
  const cleanActions = (actions: PrototypeAction[]): { actions: PrototypeAction[]; changed: boolean } => {
    let mutated = false
    const next: PrototypeAction[] = []
    for (const action of actions) {
      if (!action || typeof action !== 'object') {
        mutated = true
        continue
      }
      if (action.kind === 'if') {
        if (expressionVariables(action.expression).some(variable => foreign(variable.id))) {
          mutated = true
          continue
        }
        const thenResult = Array.isArray(action.thenActions) ? cleanActions(action.thenActions) : undefined
        const elseResult = Array.isArray(action.elseActions) ? cleanActions(action.elseActions) : undefined
        let elseIfChanged = false
        const nextElseIf = Array.isArray(action.elseIf)
          ? action.elseIf.flatMap(branch => {
            if (expressionVariables(branch.condition).some(variable => foreign(variable.id))) {
              elseIfChanged = true
              return []
            }
            const cleaned = cleanActions(branch.actions ?? [])
            if (cleaned.changed) {
              elseIfChanged = true
              return [{ ...branch, actions: cleaned.actions }]
            }
            return [branch]
          })
          : undefined
        if (thenResult?.changed || elseResult?.changed || elseIfChanged) {
          mutated = true
          const updated: PrototypeAction = {
            ...action,
            ...(thenResult ? { thenActions: thenResult.actions } : {}),
            ...(elseResult ? { elseActions: elseResult.actions } : {}),
          }
          if (nextElseIf && nextElseIf.length) updated.elseIf = nextElseIf
          else delete updated.elseIf
          next.push(updated)
        } else next.push(action)
        continue
      }
      if (typeof action.targetVariable === 'string' && foreign(action.targetVariable) ||
          typeof action.targetVariableData?.id === 'string' && foreign(action.targetVariableData.id) ||
          action.kind === 'set-variable' && typeof action.target === 'string' && foreign(action.target)) {
        mutated = true
        continue
      }
      if (expressionVariables(action.expression).some(variable => foreign(variable.id)) ||
          expressionVariables(action.linkParam).some(variable => foreign(variable.id))) {
        mutated = true
        continue
      }
      if (typeof action.transitionDurationVar === 'string' && foreign(action.transitionDurationVar)) {
        delete action.transitionDurationVar
        mutated = true
      }
      if (typeof action.transitionEasingVar === 'string' && foreign(action.transitionEasingVar)) {
        delete action.transitionEasingVar
        mutated = true
      }
      const collectionFields = actionCollectionFields(action).filter(foreign)
      if (collectionFields.length) {
        const hasVariableTarget = typeof action.targetVariable === 'string' ||
          typeof action.targetVariableData?.id === 'string' ||
          (action.kind === 'set-variable' && typeof action.target === 'string')
        for (const field of ['targetVariableSetId', 'targetVariableSetKey'] as const)
          if (typeof action[field] === 'string' && foreign(action[field])) delete action[field]
        mutated = true
        if (action.kind === 'set-variable' && !hasVariableTarget) continue
      }
      next.push(action)
    }
    return { actions: next, changed: mutated }
  }
  let entryChanged = false
  const retained = events.flatMap(event => {
    if (typeof event.condition?.variable === 'string' && foreign(event.condition.variable)) {
      entryChanged = true
      return []
    }
    const actions = cleanActions(event.actions ?? [])
    const endActions = event.endActions ? cleanActions(event.endActions) : undefined
    if (!actions.actions.length && !endActions?.actions.length) {
      entryChanged = true
      return []
    }
    if (!actions.changed && !endActions?.changed) return [event]
    entryChanged = true
    const next: PrototypeInteractionReference = { ...event, actions: actions.actions }
    if (endActions?.actions.length) next.endActions = endActions.actions
    else delete next.endActions
    return [next]
  })
  return { events: retained, changed: entryChanged }
}

/** Remove dangling library prototype actions/conditions while keeping clean
 * interactions valid. Transition variable fields fall back to literal motion. */
export function stripPrototypeVariableReferences(
  interactions: Record<string, PrototypeInteractionReference[]> | undefined,
  foreign: (id: string) => boolean,
): boolean {
  if (!interactions) return false
  let changed = false
  for (const [id, events] of Object.entries(interactions)) {
    const cleaned = stripPrototypeInteractionListVariableReferences(events, foreign)
    if (!cleaned.events.length) {
      delete interactions[id]
      changed = true
    } else if (cleaned.changed) {
      interactions[id] = cleaned.events
      changed = true
    }
  }
  return changed
}
