/** Entry-point specialization of an assembled WGSL module.
 *
 * The Windows backend translator inlines every callee and folds pipeline
 * constants only afterwards, so one generic entry that carries every
 * compositor mode costs minutes per program. For one entry and its bound
 * constants this appends clones in which the bound variable is a literal and
 * every `if` the literal decides is removed or unwrapped. Nothing else is
 * rewritten: each remaining statement keeps its original text, operands and
 * operations, so the specialized program is the same numeric program with
 * unreachable branches absent. A condition is decided only when it consists
 * of comparisons joined by `&&`/`||` whose calls all go to functions that
 * merely return a read, so the transform never skips a side effect. A source
 * shape this module does not recognise throws; the caller then keeps the
 * generic entry and its constants. */
export type WgslSpecialization =
  /** Binds `override name` to `value`: each reachable function that declares
   * `let local = ... name ...` gets a clone where that local is the literal. */
  | { readonly kind: 'override'; readonly name: string; readonly value: number }
  /** Calls `fn(...)` whose argument for parameter `variable` is the integer
   * literal `value` call a clone that no longer has the parameter. */
  | { readonly kind: 'argument'; readonly fn: string; readonly variable: string; readonly value: number }

export type WgslStageEntry = { readonly entryPoint: string; readonly constants?: Record<string, number> }

const IDENT = '[A-Za-z_][A-Za-z0-9_]*'
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const wholeWord = (name: string) => new RegExp(`\\b${escape(name)}\\b`)
// A copy of equal length with line comments blanked, so indices stay valid.
const blank = (code: string) => code.replace(/\/\/[^\n]*/g, comment => ' '.repeat(comment.length))
const integerLiteral = (text: string) => (/^-?\d+$/.test(text) ? Number(text) : undefined)
const valueToken = (value: number) => (value < 0 ? `n${Math.abs(value)}` : String(value))

type WgslFunction = {
  name: string
  /** Index of the first attribute or of `fn`, of the name token, of the
   * parameter list and of the body. */
  start: number
  nameAt: number
  paramsOpen: number
  paramsClose: number
  bodyOpen: number
  bodyClose: number
  stage: boolean
}
type WgslCall = { callee: string; nameAt: number; open: number; close: number; args: string[]; commas: number[] }
type Bound = { variable: string; value: number; typeAnnotation?: string }
type Edit = { start: number; end: number; text: string }
type Clones = { entryPoint: string; clones: string[] }

function closeOf(code: string, at: number, open: string, close: string): number {
  for (let depth = 1, i = at + 1; i < code.length; i++) {
    if (code[i] === open) depth++
    else if (code[i] === close && --depth === 0) return i
  }
  throw Error('Unbalanced WGSL delimiters')
}

function indexFunctions(code: string): Map<string, WgslFunction> {
  if (code.includes('/*')) throw Error('WGSL specialization requires line comments only')
  const functions = new Map<string, WgslFunction>()
  for (const match of code.matchAll(new RegExp(`(?:^|\\n)((?:@[\\w()=, \\t]+\\s*)*fn\\s+(${IDENT})\\s*\\()`, 'g'))) {
    const paramsOpen = match.index + match[0].length - 1
    const paramsClose = closeOf(code, paramsOpen, '(', ')')
    const bodyOpen = code.indexOf('{', paramsClose)
    const fn: WgslFunction = {
      name: match[2]!, start: match.index + (code[match.index] === '\n' ? 1 : 0), nameAt: match.index + match[0].lastIndexOf(match[2]!),
      paramsOpen, paramsClose, bodyOpen, bodyClose: closeOf(code, bodyOpen, '{', '}'), stage: /^\s*@/.test(match[1]),
    }
    if (functions.has(fn.name)) throw Error(`Duplicate WGSL function ${fn.name}`)
    functions.set(fn.name, fn)
  }
  // A function this index missed would be cloned without its callee.
  if ([...code.matchAll(/\bfn\s+/g)].length !== functions.size)
    throw Error('WGSL specialization requires one top-level function per line')
  return functions
}

const parameters = (code: string, fn: WgslFunction) => {
  const raw = code.slice(fn.paramsOpen + 1, fn.paramsClose)
  const list: string[] = []
  let angle = 0, paren = 0, bracket = 0, start = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '<') angle++
    else if (ch === '>' && angle > 0) angle--
    else if (ch === '(') paren++
    else if (ch === ')' && paren > 0) paren--
    else if (ch === '[') bracket++
    else if (ch === ']' && bracket > 0) bracket--
    else if (ch === ',' && angle === 0 && paren === 0 && bracket === 0) {
      list.push(raw.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = raw.slice(start).trim()
  if (tail || list.length > 0) list.push(tail)
  return list.filter(Boolean)
}

function genericConstructorEnd(code: string, at: number, limit: number): number {
  if (code[at] !== '<') return -1
  let depth = 0
  for (let i = at; i < limit; i++) {
    const ch = code[i]
    if (ch === '<') depth++
    else if (ch === '>') {
      if (--depth === 0) {
        let next = i + 1
        while (next < limit && /\s/.test(code[next])) next++
        return code[next] === '(' ? i : -1
      }
    } else if (!/[A-Za-z0-9_,\s]/.test(ch)) {
      return -1
    }
  }
  return -1
}

/** Every call of an indexed function in `code`, which must be comment-free. */
function calls(code: string, functions: ReadonlyMap<string, WgslFunction>): WgslCall[] {
  const list: WgslCall[] = []
  for (const match of code.matchAll(new RegExp(`(?<![\\w.])(${IDENT})\\s*\\(`, 'g'))) {
    if (!functions.has(match[1]!)) continue
    const open = match.index + match[0].length - 1
    const close = closeOf(code, open, '(', ')')
    const args: string[] = [], commas: number[] = []
    let depth = 0, start = open + 1
    for (let i = open; i <= close; i++) {
      if (code[i] === '<' && depth === 1) {
        const genericEnd = genericConstructorEnd(code, i, close)
        if (genericEnd > i) { i = genericEnd; continue }
      }
      if (code[i] === '(') depth++
      else if (code[i] === ')') { if (--depth === 0) args.push(code.slice(start, i).trim()) }
      else if (code[i] === ',' && depth === 1) { args.push(code.slice(start, i).trim()); commas.push(i); start = i + 1 }
    }
    list.push({ callee: match[1]!, nameAt: match.index, open, close, args: args.length === 1 && !args[0] ? [] : args, commas })
  }
  return list
}

const apply = (text: string, edits: readonly Edit[]) => {
  let out = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
  return out
}

// ---- statements ----
type WgslStatement =
  | { kind: 'simple' | 'control'; start: number; end: number }
  | { kind: 'block'; start: number; end: number; bodyStart: number; bodyEnd: number }
  | { kind: 'if'; start: number; end: number; condStart: number; condEnd: number; then: WgslStatement; else?: WgslStatement }

const skip = (code: string, at: number) => {
  for (;;) {
    while (at < code.length && /\s/.test(code[at]!)) at++
    if (code[at] === '/' && code[at + 1] === '/') { const end = code.indexOf('\n', at); at = end < 0 ? code.length : end; continue }
    return at
  }
}

/** One statement starting at `at` (already skipped). Loops and switches stay
 * whole: their bodies are never pruned. */
function statement(code: string, at: number): WgslStatement {
  const keyword = (code.slice(at).match(/^([a-z]+)(?![\w])/) || [])[1]
  if (keyword === 'if') {
    const condAt = skip(code, at + 2)
    let condStart = condAt
    let condEnd = -1
    let thenAt = -1
    if (code[condAt] === '(') {
      const close = closeOf(code, condAt, '(', ')')
      const afterClose = skip(code, close + 1)
      if (code[afterClose] === '{' || !/^[&|!=<>+\-*/%^.\[,]/.test(code.slice(afterClose, afterClose + 1))) {
        condStart = condAt + 1
        condEnd = close
        thenAt = afterClose
      }
    }
    if (thenAt < 0) {
      let depth = 0
      for (let i = condAt; i < code.length; i++) {
        const ch = code[i]
        if (ch === '(' || ch === '[') depth++
        else if (ch === ')' || ch === ']') {
          if (--depth < 0) throw Error('Unbalanced WGSL delimiters')
        } else if (depth === 0) {
          if (ch === '{') { condEnd = i; thenAt = i; break }
          if (ch === ';' || ch === '}') throw Error('Unterminated WGSL statement')
        }
      }
    }
    if (thenAt < 0 || !code.slice(condStart, condEnd).trim()) throw Error('Unterminated WGSL statement')
    const then = statement(code, thenAt)
    const afterThen = skip(code, then.end)
    const branch = /^else(?![\w])/.test(code.slice(afterThen, afterThen + 5)) ? statement(code, skip(code, afterThen + 4)) : undefined
    return { kind: 'if', start: at, condStart, condEnd, then, else: branch, end: branch ? branch.end : then.end }
  }
  if (keyword === 'for' || keyword === 'while' || keyword === 'loop' || keyword === 'switch') {
    // `switch value {}` and `loop {}` have no header parentheses; no
    // expression contains a brace, so the first one opens the body.
    return { kind: 'control', start: at, end: closeOf(code, code.indexOf('{', skip(code, at + keyword.length)), '{', '}') + 1 }
  }
  if (code[at] === '{') {
    const end = closeOf(code, at, '{', '}')
    return { kind: 'block', start: at, end: end + 1, bodyStart: at + 1, bodyEnd: end }
  }
  let depth = 0, end = at
  for (; end < code.length; end++) {
    const char = code[end]
    if (char === '(' || char === '[' || char === '{') depth++
    else if (char === ')' || char === ']' || char === '}') depth--
    else if (char === ';' && depth === 0) break
  }
  if (end >= code.length) throw Error('Unterminated WGSL statement')
  return { kind: 'simple', start: at, end: end + 1 }
}

function statements(code: string, from: number, to: number): WgslStatement[] {
  const list: WgslStatement[] = []
  let at = skip(code, from)
  while (at < to) {
    const item = statement(code, at)
    if (item.end > to) throw Error('WGSL statement crosses its block')
    list.push(item)
    at = skip(code, item.end)
  }
  return list
}

// ---- deciding a pure condition for `variable == value` ----
const split = (expression: string, operator: string) => {
  const parts: string[] = []
  let depth = 0, start = 0
  for (let i = 0; i < expression.length; i++) {
    const char = expression[i]
    if (char === '(') depth++
    else if (char === ')') depth--
    else if (depth === 0 && expression.startsWith(operator, i)) { parts.push(expression.slice(start, i)); i += operator.length - 1; start = i + 1 }
  }
  parts.push(expression.slice(start))
  return parts
}
// Comparisons of literals, locals, members and reads: every call goes to a
// function that only returns a read, so deciding never skips a side effect.
const pure = (condition: string, readers: ReadonlySet<string>) =>
  /^[\w\s.()[\]!=&|<>-]*$/.test(condition) && [...condition.matchAll(/([A-Za-z_]\w*)\s*\(/g)].every(match => readers.has(match[1]))
const stripOuterParens = (expression: string): string => {
  let text = expression.trim()
  while (text.startsWith('(') && text.endsWith(')')) {
    let depth = 0
    let wrapsWhole = true
    for (let i = 0; i < text.length - 1; i++) {
      if (text[i] === '(') depth++
      else if (text[i] === ')' && --depth === 0) { wrapsWhole = false; break }
    }
    if (!wrapsWhole) break
    text = text.slice(1, -1).trim()
  }
  return text
}
const equality = (term: string, variable: string) => {
  const match = stripOuterParens(term).match(new RegExp(`^${escape(variable)}\\s*==\\s*(-?\\d+)$`))
  return match ? Number(match[1]) : undefined
}

type Decision = { bound: Bound | 'managed'; readers: ReadonlySet<string> }
/** 'false' or 'true' when the pure condition is decided for the bound value.
 * A conjunction is false when it compares the variable with another value,
 * and true when every one of its terms compares it with the bound value; a
 * disjunction is false when all of its conjunctions are, and true when one is. */
function decide(condition: string, decision: Decision): 'false' | 'true' | undefined {
  if (!pure(condition, decision.readers)) return undefined
  if (decision.bound === 'managed') {
    const terms = split(condition, '||').map(or => split(or, '&&').map(term => term.trim()))
    if (terms.every(and => and.includes('u(60).x<0.5'))) return 'false'
    if (terms.some(and => and.every(term => term === 'u(60).x>0.5'))) return 'true'
    return undefined
  }
  const { variable, value } = decision.bound
  const disjuncts = split(condition, '||').map(disjunct => split(disjunct, '&&').map(term => equality(term, variable)))
  if (disjuncts.every(terms => terms.some(other => other !== undefined && other !== value))) return 'false'
  if (disjuncts.some(terms => terms.length > 0 && terms.every(other => other === value))) return 'true'
  return undefined
}

const isReturn = (code: string, item: WgslStatement) => item.kind === 'simple' && /^return\b/.test(code.slice(item.start, item.end))
// True when the last statement of the range returns on every path.
function endsWithReturn(code: string, from: number, to: number): boolean {
  const last = statements(code, from, to).at(-1)
  if (!last) return false
  if (isReturn(code, last)) return true
  return last.kind === 'block' && endsWithReturn(code, last.bodyStart, last.bodyEnd)
}

/** Replacement for [from,to), or null when pruning changes nothing. */
function pruneRange(code: string, from: number, to: number, decision: Decision): string | null {
  let out = '', changed = false, cursor = from
  const list = statements(code, from, to)
  for (let index = 0; index < list.length; index++) {
    const item = list[index]!
    const replacement = pruneStatement(code, item, decision)
    if (replacement !== null) { out += code.slice(cursor, item.start) + replacement; changed = true }
    // Statements after one that returns on every path are unreachable.
    const exits = replacement === null ? endsWithReturn(code, item.start, item.end) : endsWithReturn(replacement, 0, replacement.length)
    if (exits) {
      if (replacement === null) out += code.slice(cursor, item.end)
      return index === list.length - 1 && !changed ? null : out
    }
    if (replacement !== null) cursor = item.end
  }
  return changed ? out + code.slice(cursor, to) : null
}

function pruneStatement(code: string, item: WgslStatement, decision: Decision): string | null {
  if (item.kind !== 'block' && item.kind !== 'if') return null
  if (item.kind === 'block') {
    const inner = pruneRange(code, item.bodyStart, item.bodyEnd, decision)
    return inner === null ? null : code.slice(item.start, item.bodyStart) + inner + code.slice(item.bodyEnd, item.end)
  }
  const verdict = decide(code.slice(item.condStart, item.condEnd), decision)
  if (verdict === 'false') {
    // The then-branch cannot run; only an else branch executes.
    if (!item.else) return ''
    const text = pruneStatement(code, item.else, decision)
    return text === null ? code.slice(item.else.start, item.else.end) : text
  }
  const then = pruneStatement(code, item.then, decision)
  if (verdict === 'true') {
    // The then-branch is what runs; an else branch never does.
    const inner = then ?? code.slice(item.then.start, item.then.end)
    return item.then.kind === 'block' ? inner : '{' + inner + '}'
  }
  const branch = item.else ? pruneStatement(code, item.else, decision) : null
  if (then === null && branch === null) return null
  let out = code.slice(item.start, item.then.start) + (then ?? code.slice(item.then.start, item.then.end))
  if (item.else) out += code.slice(item.then.end, item.else.start) + (branch ?? code.slice(item.else.start, item.else.end))
  return out
}

// ---- clones ----
/** Indexes a module once; each call clones the functions one entry needs and
 * names its specialized entry. Returns undefined when nothing in the entry
 * depends on the bindings, so the generic entry can be used as it is. */
function specializer(source: string) {
  const code = blank(source), functions = indexFunctions(code)
  const bodyOf = (fn: WgslFunction) => code.slice(fn.bodyOpen + 1, fn.bodyClose)
  // Functions whose whole body returns one expression of reads can only read,
  // so a decided condition may skip their calls.
  const readers = new Set<string>()
  for (let grew = true; grew;) {
    grew = false
    for (const fn of functions.values()) {
      const at = skip(code, fn.bodyOpen + 1), first = statement(code, at)
      const text = code.slice(at, first.end)
      if (!readers.has(fn.name) && text.startsWith('return') && skip(code, first.end) >= fn.bodyClose && calls(text, functions).every(call => readers.has(call.callee))) {
        readers.add(fn.name)
        grew = true
      }
    }
  }
  // Calls, override locals and clone reachability are properties of the module
  // and of the binding names, not of the bound integer values. Index them once
  // and reuse them across all entries/constants of this compositor module.
  const callsByFn = new Map<string, WgslCall[]>()
  const callsOf = (fn: WgslFunction) => {
    let list = callsByFn.get(fn.name)
    if (list === undefined) {
      list = calls(bodyOf(fn), functions)
      callsByFn.set(fn.name, list)
    }
    return list
  }
  type OverrideBindingInfo = { variable: string; typeAnnotation?: string; guardedNonNegative: boolean }
  const parseGuardedOverrideSelect = (rhs: string, overrideName: string): boolean => {
    const match = /^select\s*\(/.exec(rhs)
    if (!match) return false
    const open = rhs.indexOf('(')
    if (open < 0) return false
    let close: number
    try { close = closeOf(rhs, open, '(', ')') }
    catch { return false }
    if (rhs.slice(close + 1).trim()) return false
    const args: string[] = []
    let depth = 0
    let start = open + 1
    for (let i = open; i <= close; i++) {
      if (rhs[i] === '(' || rhs[i] === '[') depth++
      else if (rhs[i] === ')' || rhs[i] === ']') {
        if (--depth === 0) args.push(rhs.slice(start, i).trim())
      } else if (rhs[i] === ',' && depth === 1) {
        args.push(rhs.slice(start, i).trim())
        start = i + 1
      }
    }
    if (args.length !== 3) return false
    const fallback = args[0]
    const selected = stripOuterParens(args[1])
    const cond = stripOuterParens(args[2])
    if (selected !== overrideName) return false
    if (wholeWord(overrideName).test(fallback)) return false
    const geZero = new RegExp(`^(?:${escape(overrideName)}\\s*>=\\s*0|0\\s*<=\\s*${escape(overrideName)})$`)
    if (!geZero.test(cond)) return false
    return calls(fallback, functions).every(call => readers.has(call.callee))
  }
  const parseOverrideLetStatement = (stmtText: string, overrideName: string): OverrideBindingInfo | undefined => {
    const match = /^let\s+([A-Za-z_]\w*)(?:\s*:\s*([A-Za-z_][\w<>]*))?\s*=\s*([\s\S]+);$/.exec(stmtText.trim())
    if (!match) return undefined
    const variable = match[1]
    const typeAnnotation = match[2]
    const rhs = stripOuterParens(match[3])
    if (rhs === overrideName) return { variable, typeAnnotation, guardedNonNegative: false }
    if (parseGuardedOverrideSelect(rhs, overrideName)) return { variable, typeAnnotation, guardedNonNegative: true }
    return undefined
  }
  const localCache = new Map<string, OverrideBindingInfo | null | Error>()
  const reachCache = new Map<string, Set<string>>()
  const neededCaches = new Map<string, Map<string, boolean>>()
  return (entryPoint: string, specs: readonly WgslSpecialization[]): Clones | undefined => {
    // An entry this module does not define has nothing to specialize.
    const entry = functions.get(entryPoint)
    if (!entry) return undefined
    if (!entry.stage) throw Error(`WGSL specialization entry ${entryPoint} is not a stage function`)
    if (!specs.length) throw Error('WGSL specialization needs a binding')
    const argumentSpecs = specs.filter(spec => spec.kind === 'argument')
    const overrides = specs.filter(spec => spec.kind === 'override')
    const argument = argumentSpecs[0]
    const argumentFn = argument ? functions.get(argument.fn) : undefined
    const argumentIndex = argument && argumentFn ? parameters(code, argumentFn).findIndex(part => part.split(':')[0].trim() === argument.variable) : -1
    if (argument && (!argumentFn || argumentIndex < 0 || !Number.isSafeInteger(argument.value) || argument.fn === entryPoint))
      throw Error(`WGSL specialization parameter ${argument.fn}.${argument.variable} is missing`)
    const uniqueOverrideNames = new Set(overrides.map(spec => spec.name))
    if (
      argumentSpecs.length > 1 ||
      uniqueOverrideNames.size !== overrides.length ||
      overrides.some(spec => !Number.isSafeInteger(spec.value))
    ) {
      throw Error('WGSL specialization accepts one override and one argument binding')
    }
    // The one immutable local a function declares from one override, if any.
    const overrideLocal = (fn: WgslFunction, override: Extract<WgslSpecialization, { kind: 'override' }>): OverrideBindingInfo | undefined => {
      const key = fn.name + '\0' + override.name
      let info: OverrideBindingInfo | null | undefined
      const cached = localCache.get(key)
      if (cached !== undefined) {
        if (cached instanceof Error) throw cached
        info = cached
      } else {
        try {
          const body = bodyOf(fn), found: OverrideBindingInfo[] = []
          for (const match of body.matchAll(/\blet\s+([A-Za-z_]\w*)(?:\s*:\s*[A-Za-z_][\w<>]*)?\s*=/g)) {
            const stmtText = body.slice(match.index, statement(body, match.index).end)
            if (!wholeWord(override.name).test(stmtText)) continue
            const parsed = parseOverrideLetStatement(stmtText, override.name)
            if (!parsed) throw Error(`WGSL specialization cannot bind ${override.name} in ${fn.name}`)
            found.push(parsed)
          }
          // A second declaration, or a mutable one, could change the bound value.
          if (found.length > 1 || (found[0] !== undefined && [...body.matchAll(new RegExp(`\\b(?:let|var)\\s+${escape(found[0].variable)}\\b`, 'g'))].length !== 1))
            throw Error(`WGSL specialization cannot bind ${override.name} in ${fn.name}`)
          // An override that reaches a function any other way would keep its default.
          if (!found.length && wholeWord(override.name).test(body)) throw Error(`WGSL specialization cannot bind ${override.name} in ${fn.name}`)
          info = found[0] ?? null
          localCache.set(key, info)
        } catch (error) {
          localCache.set(key, error instanceof Error ? error : Error(String(error)))
          throw error
        }
      }
      if (!info) return undefined
      if (info.guardedNonNegative && override.value < 0) {
        throw Error(`WGSL specialization cannot bind ${override.name} in ${fn.name}`)
      }
      if (info.typeAnnotation === 'u32' && override.value < 0) {
        throw Error(`WGSL specialization cannot bind ${override.name} in ${fn.name}`)
      }
      return info
    }
    // The argument's own function is bound only through calls that pass the literal.
    const isArgument = (fn: WgslFunction) => fn.name === argument?.fn
    // The call passes the bound literal for the argument's parameter. A call
    // inside the bound clone itself would recurse; it stays generic.
    const literalCall = (fn: WgslFunction, call: WgslCall) =>
      !!argument && !!argumentFn && !isArgument(fn) && call.callee === argument.fn && integerLiteral(call.args[argumentIndex] ?? '') === argument.value
    // The bindings that change a function's own body: the locals it declares
    // from overrides, and the parameter the argument removes.
    const bindings = (fn: WgslFunction): Bound[] => {
      const boundList: Bound[] = []
      const seenVars = new Set<string>()
      for (const override of overrides) {
        const local = overrideLocal(fn, override)
        if (!local) continue
        if (isArgument(fn) || seenVars.has(local.variable)) {
          throw Error(`WGSL specialization cannot bind ${fn.name} twice`)
        }
        seenVars.add(local.variable)
        boundList.push({
          variable: local.variable,
          value: override.value,
          ...(local.typeAnnotation ? { typeAnnotation: local.typeAnnotation } : {}),
        })
      }
      if (boundList.length) return boundList
      return isArgument(fn) && argument ? [{ variable: argument.variable, value: argument.value }] : []
    }
    // The binding names + sign polarity + argument signature decide which
    // functions need a clone; the bound integer values decide the clone bodies.
    const contextKey = [
      ...overrides.map(spec => `${spec.name}:${spec.value < 0 ? 'n' : 'p'}`),
      argument?.fn ?? '', argument?.variable ?? '', argument?.value ?? '',
    ].join('\0')
    const memo = neededCaches.get(contextKey) ?? new Map<string, boolean>()
    neededCaches.set(contextKey, memo)
    const visiting = new Set<string>()
    let sawCycle = false
    const needed = (fn: WgslFunction): boolean => {
      const cached = memo.get(fn.name)
      if (cached !== undefined) return cached
      if (visiting.has(fn.name)) {
        sawCycle = true
        return false
      }
      visiting.add(fn.name)
      const cycleBefore = sawCycle
      sawCycle = false
      try {
        const selfBound = bindings(fn).length > 0 && !isArgument(fn)
        let childNeeds = false
        for (const call of callsOf(fn)) {
          const callee = functions.get(call.callee)
          if (!callee) continue
          const isLiteral = literalCall(fn, call)
          const calleeNeeded = needed(callee)
          if (isLiteral || calleeNeeded) childNeeds = true
        }
        const result = selfBound || childNeeds
        if (!sawCycle || result) memo.set(fn.name, result)
        return result
      } finally {
        visiting.delete(fn.name)
        sawCycle = cycleBefore || sawCycle
      }
    }
    if (!needed(entry)) return undefined
    const reachKey = entry.name + '\0' + contextKey
    let cloned = reachCache.get(reachKey)
    if (cloned === undefined) {
      const next = new Set<string>()
      const visit = (fn: WgslFunction, byLiteral: boolean) => {
        if ((!byLiteral && !needed(fn)) || next.has(fn.name)) return
        next.add(fn.name)
        for (const call of callsOf(fn)) {
          const callee = functions.get(call.callee)
          if (callee && (literalCall(fn, call) || needed(callee))) visit(callee, literalCall(fn, call))
        }
      }
      visit(entry, false)
      reachCache.set(reachKey, next)
      cloned = next
    }

    const suffix = '_' + specs.map(spec => `${spec.kind === 'override' ? spec.name : spec.variable}${valueToken(spec.value)}`).join('_')
    const clones: string[] = []
    for (const fn of functions.values()) {
      if (!cloned.has(fn.name)) continue
      const name = fn.name + suffix
      if (functions.has(name)) throw Error(`WGSL specialization name ${name} is taken`)
      const fnBindings = bindings(fn)
      const headerEdits: Edit[] = [{ start: fn.nameAt - fn.start, end: fn.nameAt - fn.start + fn.name.length, text: name }]
      let body = bodyOf(fn)
      if (fnBindings.length) {
        if (isArgument(fn)) {
          const bound = fnBindings[0]
          // The parameter becomes a local literal.
          headerEdits.push({ start: fn.paramsOpen + 1 - fn.start, end: fn.paramsClose - fn.start,
            text: parameters(code, fn).filter((_, index) => index !== argumentIndex).join(',') })
          body = `let ${bound.variable}=${bound.value};` + body
          body = pruneRange(body, 0, body.length, { bound, readers }) ?? body
        } else {
          for (const bound of fnBindings) {
            const at = body.search(new RegExp(`\\blet\\s+${escape(bound.variable)}(?:\\s*:\\s*[A-Za-z_][\\w<>]*)?\\s*=`))
            if (at < 0) throw Error(`WGSL specialization lost ${bound.variable} in ${fn.name}`)
            const typePart = bound.typeAnnotation ? `:${bound.typeAnnotation}` : ''
            body = apply(body, [{ start: at, end: statement(body, at).end, text: `let ${bound.variable}${typePart}=${bound.value};` }])
          }
          for (let pass = 0; pass < fnBindings.length; pass++) {
            let changed = false
            for (const bound of fnBindings) {
              const next = pruneRange(body, 0, body.length, { bound, readers })
              if (next !== null) {
                body = next
                changed = true
              }
            }
            if (!changed) break
          }
        }
      }
      // A call reaches the clone of a function that has one; only a call that
      // passes the bound literal may leave the generic argument function.
      body = apply(body, (fnBindings.length ? calls(body, functions) : callsOf(fn)).flatMap(call => {
        const callee = functions.get(call.callee)
        if (!callee) return []
        const literal = literalCall(fn, call)
        if (!cloned.has(callee.name) || (isArgument(callee) && !literal)) return []
        // The literal leaves with one neighbouring comma; when dropping a
        // trailing or sole argument, stop before `call.close` so `)` stays intact.
        const from = argumentIndex ? call.commas[argumentIndex - 1] : call.open + 1
        const trailing = argumentIndex === call.args.length - 1
        const drop: Edit = trailing
          ? { start: from, end: call.close, text: '' }
          : { start: from, end: call.commas[argumentIndex] + (argumentIndex ? 0 : 1), text: '' }
        return [{ start: call.nameAt, end: call.open, text: callee.name + suffix }, ...(literal ? [drop] : [])]
      }))
      const clone = apply(source.slice(fn.start, fn.bodyOpen + 1), headerEdits) + body + '}'
      // An override that survives in a clone would fall back to its default.
      for (const override of overrides) {
        if (wholeWord(override.name).test(clone)) throw Error(`WGSL specialization left ${override.name} in ${name}`)
      }
      clones.push(clone)
    }
    return { entryPoint: entryPoint + suffix, clones }
  }
}

/** Specializes one stage entry of `source`; the clones are appended to it. */
export function specializeWgslEntry(source: string, entryPoint: string, specs: readonly WgslSpecialization[]): (Clones & { code: string }) | undefined {
  const result = specializer(source)(entryPoint, specs)
  return result && { ...result, code: source + '\n' + result.clones.join('\n') + '\n' }
}

const entryKey = (entryPoint: string, constants: Record<string, number> | undefined) =>
  entryPoint + JSON.stringify(Object.entries(constants ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))

const STRAIGHT_BS_BILINEAR4 =
  ' return vec4<f32>(\n' +
  '  bsBilinearWithWeights(vec4<f32>(a.x,b.x,c.x,d.x),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),\n' +
  '  bsBilinearWithWeights(vec4<f32>(a.y,b.y,c.y,d.y),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),\n' +
  '  bsBilinearWithWeights(vec4<f32>(a.z,b.z,c.z,d.z),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),\n' +
  '  bsBilinearWithWeights(vec4<f32>(a.w,b.w,c.w,d.w),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount)\n' +
  ' );\n' +
  '}'
const LOOP_BS_BILINEAR4 =
  ' var result:vec4<f32>=vec4<f32>(0.);\n' +
  ' for(var channel:u32=0u;channel<4u;channel=channel+1u){result[channel]=bsBilinearWithWeights(vec4<f32>(a[channel],b[channel],c[channel],d[channel]),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount);}\n' +
  ' return result;\n' +
  '}'
const STRAIGHT_SHADOW_CORNERS =
  'let shadow=bsCorner4(exactShadowValue(p),exactShadowValue(p+vec2<f32>(1,0)),exactShadowValue(p+vec2<f32>(0,1)),exactShadowValue(p+vec2<f32>(1,1)));'
const LOOP_SHADOW_CORNERS =
  'var corners:array<vec4<f32>,4>;\n for(var corner:u32=0u;corner<4u;corner=corner+1u){corners[corner]=exactShadowValue(p+vec2<f32>(f32(corner&1u),f32(corner>>1u)));}\n let shadow=bsCorner4(corners[0],corners[1],corners[2],corners[3]);'

// PaintBindings pins u(60).x to one for every managed draw. Fold only the
// known terminal sample branches before Dawn inlines the unused arithmetic.
// Keep the literal arguments from the assembled shader (including coverage
// routing), and leave changed or unfamiliar function shapes untouched.
function managedSamplerBodies(code: string): string {
  const edits: Edit[] = []
  const guard = 'if(u(60).x>0.5){'
  const samplers = /^fn (materialSample|smp(?:Index)?|coverage_smp(?:Index)?_[ABCD])\(/gm
  for (const match of code.matchAll(samplers)) {
    const open = code.indexOf('{', match.index)
    if (open < 0) continue
    const end = closeOf(code, open, '{', '}')
    const body = code.slice(open + 1, end)
    const branch = body.indexOf(guard)
    if (branch < 0 || branch !== body.lastIndexOf(guard)) continue
    const first = branch + guard.length
    const last = body.indexOf('}', first)
    const exact = body.slice(first, last)
    const rest = body.slice(last + 1).trim()
    if (!/^return bsBilinear4\([^;{}]+\);$/.test(exact)) continue
    if (match[1] === 'materialSample' ? !rest.startsWith('let x:f32=addRN(') : !rest.startsWith('return mix(')) continue
    edits.push({ start: open + 1 + branch, end, text: exact })
  }
  return apply(code, edits)
}

// Reduce repeated inlining of the integer round-to-nearest routines.
// Each lane still runs the same scalar operation. For hue, saturation,
// color and luminosity (12..15), only luminosity uses the source luma.
// Match the complete original cases so a change in their inputs opts out.
function compactManagedMath(code: string): string {
  // DXC inlines nine signed products per sampling site. Keep the common
  // four-weight fast path. Fine fractions can go directly to the same
  // exact 19-limb fallback. Only fold the recognized terminal branch.
  code = code.replace(
    `  let win=bsWindowed(p,u,v);
  if(win.y==1u){return bitcast<f32>(win.x);}
 }
 return bsBilinearWide(p,u,v,wordLimit,termCount);`,
    ` }
 return bsBilinearWide(p,u,v,wordLimit,termCount);`,
  )
  // Hosted byte decoding already happens inside linearImageTexel. When the
  // wrapper is a pure alias, keep a single call to the same exact sampler.
  // Otherwise preserve both arms, including any future decoder differences.
  const hosted = 'else if(u(60).x>0.5&&u(51).w>0.5){paint=mulRN4(hostedStraightByteImage(p),vec4<f32>(opacity));}'
  const linear = 'else {paint=mulRN4(linearImage(p),vec4<f32>(opacity));}'
  if (code.includes('fn hostedStraightByteImage(p:vec2<f32>)->vec4<f32>{return linearImage(p);}'))
    code = code.replace(hosted + '\n   ' + linear, linear)
  for (const op of ['addRN', 'mulRN']) {
    const signature = `fn ${op}4(a:vec4<f32>,b:vec4<f32>)->vec4<f32>{`
    const lanes = ['x', 'y', 'z', 'w'].map(c => `${op}(a.${c},b.${c})`)
    code = code.replace(
      signature + `return vec4<f32>(${lanes.join(',')});}`,
      signature + `var v:vec4<f32>;for(var c=0u;c<4u;c++){v[c]=${op}(a[c],b[c]);}return v;}`,
    )
  }
  return code.replace(
    'return vec3<f32>(divideRN(pixel.x,pixel.a),divideRN(pixel.y,pixel.a),divideRN(pixel.z,pixel.a));',
    'var rgb:vec3<f32>;for(var i=0u;i<3u;i++){rgb[i]=divideRN(pixel[i],pixel.a);}return rgb;',
  ).replace(
    'components=vec3<f32>(channelRN(cb.x,cs.x,mode),channelRN(cb.y,cs.y,mode),channelRN(cb.z,cs.z,mode));',
    'for(var i=0u;i<3u;i++){components[i]=channelRN(cb[i],cs[i],mode);}',
  ).replace(
    `if(mode==12){components=setLumRN(setSatRN(cs,satRN(cb)),lumRN(cb),minBound,maxBound);}
 if(mode==13){components=setLumRN(setSatRN(cb,satRN(cs)),lumRN(cb),minBound,maxBound);}
 if(mode==14){components=setLumRN(cs,lumRN(cb),minBound,maxBound);}
 if(mode==15){components=setLumRN(cb,lumRN(cs),minBound,maxBound);}`,
    `if(mode>=12&&mode<=15){
  var base=select(cs,cb,mode==13||mode==15);
  if(mode<14){base=setSatRN(base,satRN(select(cb,cs,mode==13)));}
  components=setLumRN(base,lumRN(select(cb,cs,mode==15)),minBound,maxBound);
 }`,
  )
}

// PaintBindings pins u(60).x to 1 for every managed draw. Fold only
// shade and over, before cloning modes. This lets the existing return
// analysis stop at the exact branch instead of also inlining the byte
// implementation of the same mode (notably backdrop replacement).
function managedBranches(code: string): string {
  if (code.includes('/*')) return code
  try {
    const clean = blank(code)
    const edits: Edit[] = []
    for (const signature of ['fn shade(p:vec2<f32>)->vec4<f32>{', 'fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{']) {
      const index = clean.indexOf(signature)
      if (index < 0) continue
      const start = index + signature.length
      const end = closeOf(clean, start - 1, '{', '}')
      const text = pruneRange(clean, start, end, { bound: 'managed', readers: new Set(['u']) })
      if (text !== null) edits.push({ start, end, text })
    }
    return compactManagedMath(apply(code, edits))
  } catch {
    return code
  }
}

/** Folds the four straight-line channel/corner calls of `bsBilinear4` and
 * `exactShadowOver` into single-call loops for the Windows HLSL/DXC translator,
 * while keeping the shared WGSL sources unrolled on Metal/Vulkan/Web. */
export function translatorSamplingSource(code: string, managed = false): string {
  const source = code.replaceAll('\r\n', '\n')
  return (managed ? managedBranches(managedSamplerBodies(source)) : source)
    .replace(STRAIGHT_BS_BILINEAR4, LOOP_BS_BILINEAR4)
    .replace(STRAIGHT_SHADOW_CORNERS, LOOP_SHADOW_CORNERS)
}

/** A clone body's canonical name is the first name that produced its exact
 * module: hash-consing at the function level. Call-graph reachability is
 * fixed point, so a caller that reaches two different clones is never merged
 * with a caller that reaches only one. Bound constants still change `shade`'s
 * body and therefore its clone identity. */
function shareClones(groups: readonly { suffix: string; clones: string[] }[]) {
  const nameOf = (text: string) => text.match(/^(?:@[\w()=, \t]+\s*)*fn\s+(\w+)/)?.[1]
  type Clone = { name: string; base: string; suffix: string; text: string }
  const records = new Map<string, Clone>()
  for (const group of groups) for (const text of group.clones) {
    const name = nameOf(text)
    if (!name || !name.endsWith(group.suffix)) throw Error(`WGSL specialization clone ${name} lacks ${group.suffix}`)
    // Distinct entries with the same binding suffix share clones by name. One
    // name with identical text is one clone; different text under it fails.
    const seen = records.get(name)
    if (seen) {
      if (seen.text !== text) throw Error(`WGSL specialization duplicate clone ${name}`)
      continue
    }
    records.set(name, { name, base: name.slice(0, -group.suffix.length), suffix: group.suffix, text })
  }
  function lookup<K, V>(table: Map<K, V>, key: K) {
    const value = table.get(key)
    if (value === undefined) throw Error('Incomplete WGSL specialization clone map')
    return value
  }
  const idOf = (name: string) => lookup(ids, name)
  let ids = new Map<string, number>()
  for (let round = 0; ; round++) {
    const keys = new Map<string, number>()
    const next = new Map<string, number>()
    for (const record of records.values()) {
      const template = record.text.replaceAll(record.suffix, '\u0000')
        .replace(/\b([A-Za-z_]\w*)\u0000/g, (whole, base) => {
          const callee = base + record.suffix
          return ids.has(callee) ? '#' + ids.get(callee) : whole
        })
      const key = record.base + '|' + template
      let id = keys.get(key)
      if (id === undefined) { id = keys.size; keys.set(key, id) }
      next.set(record.name, id)
    }
    const stable = next.size === ids.size && [...next].every(([name, id]) => ids.get(name) === id)
    ids = next
    if (stable) break
    if (round > records.size + 4) throw Error('WGSL specialization clone sharing did not converge')
  }
  const canonical = new Map<number, string>()
  for (const record of records.values()) {
    const id = idOf(record.name)
    if (!canonical.has(id)) canonical.set(id, record.name)
  }
  const renamed = new Map<string, string>()
  for (const record of records.values()) renamed.set(record.name, lookup(canonical, idOf(record.name)))
  const kept = new Map<string, string>()
  const oldNames = [...renamed.keys()].sort((a, b) => b.length - a.length)
  for (const record of records.values()) {
    const name = lookup(renamed, record.name)
    if (kept.has(name)) continue
    const present = oldNames.filter(old => old !== name && record.text.includes(old))
    let text = record.text
    if (present.length) {
      const pattern = new RegExp(`\\b(?:${present.map(escape).join('|')})\\b`, 'g')
      text = text.replace(pattern, old => lookup(renamed, old))
    }
    kept.set(name, text)
  }
  return { kept, renamed }
}

/** Keep declarations and reachable functions in source order, including
 * their original attributes. Only static, already specialized WGSL enters
 * this index. Unknown syntax rejects the optional compact module. */
export function stageSources(source: string, groups: readonly (readonly string[])[]) {
  const code = blank(source)
  const functions = indexFunctions(code)
  return groups.map(entries => {
    const needed = new Set(entries)
    for (const name of needed) {
      const fn = functions.get(name)
      if (!fn) throw Error('Missing WGSL stage dependency')
      const body = code.slice(fn.bodyOpen + 1, fn.bodyClose)
      for (const match of body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
        const called = match[1]
        if (called && functions.has(called)) needed.add(called)
      }
    }
    const parts: string[] = []
    let start = 0
    for (const fn of functions.values()) {
      if (needed.has(fn.name)) continue
      parts.push(source.slice(start, fn.start))
      start = fn.bodyClose + 1
    }
    return parts.join('') + source.slice(start)
  })
}

/** Apply the native DX12 coverage helpers to the Windows WebGPU area
 * program. Only replace complete helpers with matching parameter and return
 * types. An unfamiliar layout keeps the entire original program. */
export function windowsAreaSource(source: string, overrides: string): string {
  const expected = ['cvShl128', 'cvAdd128', 'cvSub128', 'cvWidth', 'cvAxis']
  try {
    const base = indexFunctions(blank(source))
    const helpers = indexFunctions(blank(overrides))
    if (helpers.size !== expected.length) return source
    const edits = []
    for (const name of expected) {
      const from = base.get(name), to = helpers.get(name)
      if (!from || !to || from.stage || to.stage ||
          source.slice(from.start, from.bodyOpen) !== overrides.slice(to.start, to.bodyOpen)) return source
      edits.push({ start: from.start, end: from.bodyClose + 1, text: overrides.slice(to.start, to.bodyClose + 1) })
    }
    let result = source
    for (const edit of edits.sort((a, b) => b.start - a.start))
      result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
    return stageSources(result, [['areaQuad', 'areaFragment']])[0] ?? source
  } catch {
    return source
  }
}

/** Specialized copies of the requested stage entries, appended to `code`.
 * Each entry binds its pipeline constants and normal `over`; one that depends
 * on neither is left out and resolved to the generic entry with its constants.
 * Requests with the same bindings and structurally identical clones are kept
 * once and shared through canonical clone names. */
export function compositorSpecialization(code: string, requests: readonly WgslStageEntry[]) {
  const specialize = specializer(code)
  const normal: WgslSpecialization = { kind: 'argument', fn: 'over', variable: 'mode', value: 0 }
  const table = new Map<string, string>()
  const groups: { suffix: string; clones: string[] }[] = []
  const seen = new Set<string>()
  for (const request of requests) {
    const key = entryKey(request.entryPoint, request.constants)
    if (seen.has(key)) continue
    seen.add(key)
    const sortedConstants = Object.entries(request.constants ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const specs: WgslSpecialization[] = [
      ...sortedConstants.map(([name, value]): WgslSpecialization => ({ kind: 'override', name, value })),
      normal,
    ]
    let result: Clones | undefined
    try {
      result = specialize(request.entryPoint, specs)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('WGSL specialization cannot bind ')) {
        continue
      }
      throw error
    }
    if (!result) continue
    if (!result.entryPoint.startsWith(request.entryPoint)) throw Error(`WGSL specialization changed entry ${request.entryPoint}`)
    const suffix = result.entryPoint.slice(request.entryPoint.length)
    groups.push({ suffix, clones: result.clones })
    table.set(key, result.entryPoint)
  }
  const { kept, renamed } = shareClones(groups)
  for (const [key, entry] of table) table.set(key, renamed.get(entry) ?? entry)
  return {
    code: kept.size ? code + '\n' + [...kept.values()].join('\n') + '\n' : code,
    /** Number of requested entries that got a specialized copy. */
    entries: table.size,
    /** The specialized entry, or the generic entry with its constants. */
    entry: (entryPoint: string, constants?: Record<string, number>): WgslStageEntry => {
      const specialized = table.get(entryKey(entryPoint, constants))
      return specialized ? { entryPoint: specialized } : { entryPoint, ...(constants !== undefined ? { constants } : {}) }
    },
  }
}
