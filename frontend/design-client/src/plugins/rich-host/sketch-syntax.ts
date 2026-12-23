/**
 * Static lexical detector and bounded translator for Objective-C / CocoaScript
 * bracketed selector expressions (e.g. `[receiver selector]` or
 * `[receiver selector:arg]`) in legacy Sketch `.cocoascript` / `.js` plugins.
 *
 * Only a small receiver-validated selector set used by Smartboards (#5626) is
 * translated to calls into the guest's checked selector dispatcher. Every
 * other Objective-C selector (including native AppKit classes) remains an
 * explicit `unsupported_api` compatibility diagnostic and is never executed.
 */

const UNARY_OR_DECLARATION_PREFIX = new Set([
  'typeof', 'void', 'delete', 'new', 'await', 'yield', 'async',
  'function', 'class', 'var', 'let', 'const', 'return', 'throw',
  'case', 'in', 'of', 'instanceof', 'else', 'do', 'export', 'import',
])

const BINARY_KEYWORD = new Set(['in', 'instanceof', 'of', 'as', 'satisfies'])

const EXPR_START_PUNCT = new Set([
  '(', ',', '=', ':', ';', '{', '[', '?', '!', '&', '|', '^',
  '+', '-', '*', '/', '%', '<', '>', '~', '=>',
])

type Token = { kind: 'ident' | 'punct' | 'literal'; value: string; line: number; start: number; end: number }

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57)
}

function canPrecedeRegex(prev: Token | undefined): boolean {
  if (!prev) return true
  if (prev.kind === 'punct') return prev.value !== ')' && prev.value !== ']' && prev.value !== '++' && prev.value !== '--'
  if (prev.kind === 'ident') return UNARY_OR_DECLARATION_PREFIX.has(prev.value)
  return false
}

function tokenizeJs(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  let line = 1
  const len = source.length

  const skipQuoted = (quote: string) => {
    i++
    while (i < len) {
      const ch = source[i]
      if (ch === '\\') { i += 2; continue }
      if (ch === '\n') line++
      if (ch === quote) { i++; break }
      i++
    }
  }

  while (i < len) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue }
    if (ch === '\n') { line++; i++; continue }
    // Line comment
    if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < len && source[i] !== '\n') i++
      continue
    }
    // Block comment
    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++
        i++
      }
      i += 2
      continue
    }
    // Strings
    if (ch === '"' || ch === "'") {
      const start = i
      const startLine = line
      skipQuoted(ch)
      tokens.push({ kind: 'literal', value: 'string', line: startLine, start, end: i })
      continue
    }
    // Template literals (skip whole template crudely including nested expressions as literal to avoid false positives)
    if (ch === '`') {
      const start = i
      const startLine = line
      i++
      let depth = 0
      while (i < len) {
        const c = source[i]
        if (c === '\\') { i += 2; continue }
        if (c === '\n') line++
        if (c === '$' && source[i + 1] === '{') { depth++; i += 2; continue }
        if (c === '}' && depth > 0) { depth--; i++; continue }
        if (c === '`' && depth === 0) { i++; break }
        i++
      }
      tokens.push({ kind: 'literal', value: 'template', line: startLine, start, end: i })
      continue
    }
    // Regex literal
    if (ch === '/' && canPrecedeRegex(tokens[tokens.length - 1])) {
      const start = i
      const startLine = line
      i++
      let inClass = false
      while (i < len && source[i] !== '\n') {
        const c = source[i]
        if (c === '\\') { i += 2; continue }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) { i++; break }
        i++
      }
      while (i < len && isIdentPart(source.charCodeAt(i))) i++
      tokens.push({ kind: 'literal', value: 'regex', line: startLine, start, end: i })
      continue
    }
    // Numbers
    const code = source.charCodeAt(i)
    if (code >= 48 && code <= 57) {
      const start = i
      while (i < len && (isIdentPart(source.charCodeAt(i)) || source[i] === '.')) i++
      tokens.push({ kind: 'literal', value: source.slice(start, i), line, start, end: i })
      continue
    }
    // Identifiers
    if (isIdentStart(code)) {
      const start = i
      while (i < len && isIdentPart(source.charCodeAt(i))) i++
      tokens.push({ kind: 'ident', value: source.slice(start, i), line, start, end: i })
      continue
    }
    // Multi-char punctuators relevant to regex/expression boundary
    const two = source.slice(i, i + 2)
    if (two === '=>' || two === '++' || two === '--' || two === '&&' || two === '||' || two === '??' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ kind: 'punct', value: two, line, start: i, end: i + 2 })
      i += 2
      continue
    }
    tokens.push({ kind: 'punct', value: ch, line, start: i, end: i + 1 })
    i++
  }
  return tokens
}

function isExpressionStartBefore(prev: Token | undefined): boolean {
  if (!prev) return true
  if (prev.kind === 'punct') return EXPR_START_PUNCT.has(prev.value)
  if (prev.kind === 'ident') return UNARY_OR_DECLARATION_PREFIX.has(prev.value)
  return false
}

/** Skip one simple receiver expression starting at `index` (identifier chain or nested `[...]`). */
function scanReceiverEnd(tokens: Token[], index: number): number {
  const first = tokens[index]
  if (!first) return -1
  if (first.kind === 'punct' && first.value === '[') {
    let depth = 1
    let j = index + 1
    while (j < tokens.length && depth > 0) {
      if (tokens[j].kind === 'punct' && tokens[j].value === '[') depth++
      else if (tokens[j].kind === 'punct' && tokens[j].value === ']') depth--
      j++
    }
    return depth === 0 ? j : -1
  }
  if (first.kind === 'ident' && !UNARY_OR_DECLARATION_PREFIX.has(first.value)) {
    let j = index + 1
    while (j + 1 < tokens.length && tokens[j].kind === 'punct' && tokens[j].value === '.' && tokens[j + 1].kind === 'ident') {
      j += 2
    }
    return j
  }
  return -1
}

export type CocoaScriptObjCSyntax = {
  line: number
  snippet: string
  selector: string
  receiver?: string
}

type ParsedObjCMessage = {
  objc: CocoaScriptObjCSyntax
  afterReceiver: number
  nextIndex: number
}

function parseObjCMessageAt(tokens: Token[], source: string, openIndex: number): ParsedObjCMessage | null {
  const tok = tokens[openIndex]
  if (!tok || tok.kind !== 'punct' || tok.value !== '[') return null
  if (!isExpressionStartBefore(tokens[openIndex - 1])) return null
  const afterReceiver = scanReceiverEnd(tokens, openIndex + 1)
  if (afterReceiver < 0 || afterReceiver >= tokens.length) return null
  const selector = tokens[afterReceiver]
  if (selector.kind !== 'ident') return null
  if (BINARY_KEYWORD.has(selector.value)) return null
  // In valid JS array literals, two adjacent identifiers without an operator/comma/close-bracket
  // inside `[receiver selector...]` is always a syntax error and matches Objective-C message syntax.
  const next = tokens[afterReceiver + 1]
  if (!next || next.kind !== 'punct' || (next.value !== ']' && next.value !== ':')) return null
  const endPos = Math.min(source.length, next.start + 1)
  const firstReceiver = tokens[openIndex + 1]
  const receiver = firstReceiver?.kind === 'ident' && !UNARY_OR_DECLARATION_PREFIX.has(firstReceiver.value)
    ? firstReceiver.value : undefined
  return {
    objc: {
      line: tok.line,
      snippet: source.slice(tok.start, endPos).replace(/\s+/g, ' ').slice(0, 80),
      selector: selector.value,
      ...(receiver ? { receiver } : {}),
    },
    afterReceiver,
    nextIndex: afterReceiver + 1,
  }
}

export function detectCocoaScriptObjCSyntax(source: string): CocoaScriptObjCSyntax | null {
  const tokens = tokenizeJs(source)
  for (let i = 0; i < tokens.length; i++) {
    const parsed = parseObjCMessageAt(tokens, source, i)
    if (parsed) return parsed.objc
  }
  return null
}

const COCOA_SELECTOR_ARITY: Readonly<Record<string, 0 | 1>> = Object.freeze({
  currentPage: 0,
  artboards: 0,
  frame: 0,
  'setName:': 1,
  'setX:': 1,
  'setY:': 1,
  'showMessage:': 1,
})

export type CocoaScriptTranslation =
  | { ok: true; code: string }
  | { ok: false; unsupported: CocoaScriptObjCSyntax }

type MessageAnalysis =
  | {
    ok: true
    selector: string
    openIndex: number
    closeIndex: number
    receiverFrom: number
    receiverTo: number
    argFrom: number | null
    argTo: number | null
  }
  | { ok: false; unsupported: CocoaScriptObjCSyntax }

/**
 * Translate only the bounded selector subset Smartboards uses into calls to
 * `__sketchCocoaSend`. Unknown selectors, malformed selectors, and nested
 * native classes fail closed with the unsupported Objective-C diagnostic.
 */
export function translateCocoaScriptObjCSyntax(source: string): CocoaScriptTranslation {
  const tokens = tokenizeJs(source)
  const brackets = new Map<number, number>()
  const stack: number[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.kind !== 'punct') continue
    if (tok.value === '[') stack.push(i)
    else if (tok.value === ']') {
      const open = stack.pop()
      if (open !== undefined) brackets.set(open, i)
    }
  }

  function analyze(openIndex: number, limit: number): MessageAnalysis | null {
    const parsed = parseObjCMessageAt(tokens, source, openIndex)
    if (!parsed) return null
    const closeIndex = brackets.get(openIndex)
    if (closeIndex === undefined || closeIndex >= limit) return { ok: false, unsupported: parsed.objc }
    const next = tokens[parsed.nextIndex]
    if (next.value === ']') {
      if (parsed.nextIndex !== closeIndex) return { ok: false, unsupported: parsed.objc }
      if (COCOA_SELECTOR_ARITY[parsed.objc.selector] !== 0) return { ok: false, unsupported: parsed.objc }
      return {
        ok: true,
        selector: parsed.objc.selector,
        openIndex,
        closeIndex,
        receiverFrom: openIndex + 1,
        receiverTo: parsed.afterReceiver,
        argFrom: null,
        argTo: null,
      }
    }
    // One trailing-colon argument selector. Multi-part selectors and bare
    // top-level colons fail closed; Smartboards parenthesizes its ternaries.
    const colonIndex = parsed.nextIndex
    const selectorKey = `${parsed.objc.selector}:`
    if (colonIndex >= closeIndex || COCOA_SELECTOR_ARITY[selectorKey] !== 1) {
      return { ok: false, unsupported: parsed.objc }
    }
    if (colonIndex + 1 >= closeIndex) return { ok: false, unsupported: parsed.objc }
    let depth = 0
    for (let j = colonIndex + 1; j < closeIndex; j++) {
      const tok = tokens[j]
      if (tok.kind !== 'punct') continue
      if (tok.value === '(' || tok.value === '[' || tok.value === '{') depth++
      else if (tok.value === ')' || tok.value === ']' || tok.value === '}') {
        if (depth > 0) depth--
      } else if (tok.value === ':' && depth === 0) {
        return { ok: false, unsupported: parsed.objc }
      }
    }
    return {
      ok: true,
      selector: selectorKey,
      openIndex,
      closeIndex,
      receiverFrom: openIndex + 1,
      receiverTo: parsed.afterReceiver,
      argFrom: colonIndex + 1,
      argTo: closeIndex,
    }
  }

  function rewriteRange(from: number, to: number, rangeStart: number, rangeEnd: number): CocoaScriptTranslation {
    let out = ''
    let pos = rangeStart
    let i = from
    while (i < to) {
      const tok = tokens[i]
      if (tok.kind === 'punct' && tok.value === '[') {
        const analysis = analyze(i, to)
        if (analysis) {
          if (!analysis.ok) return analysis
          const receiverStart = tokens[analysis.receiverFrom].start
          const receiverEnd = tokens[analysis.receiverTo - 1].end
          const receiver = rewriteRange(analysis.receiverFrom, analysis.receiverTo, receiverStart, receiverEnd)
          if (!receiver.ok) return receiver
          let argCode = ''
          if (analysis.argFrom !== null && analysis.argTo !== null) {
            const argStart = tokens[analysis.argFrom].start
            const argEnd = tokens[analysis.argTo - 1].end
            const arg = rewriteRange(analysis.argFrom, analysis.argTo, argStart, argEnd)
            if (!arg.ok) return arg
            argCode = `, ${arg.code}`
          }
          out += source.slice(pos, tok.start)
          out += `__sketchCocoaSend(${receiver.code}, ${JSON.stringify(analysis.selector)}${argCode})`
          pos = tokens[analysis.closeIndex].end
          i = analysis.closeIndex + 1
          continue
        }
      }
      i++
    }
    out += source.slice(pos, rangeEnd)
    return { ok: true, code: out }
  }

  return rewriteRange(0, tokens.length, 0, source.length)
}
