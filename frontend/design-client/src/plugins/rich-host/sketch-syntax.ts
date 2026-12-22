/**
 * Static lexical detector for Objective-C / CocoaScript bracketed selector
 * expressions (e.g. `[receiver selector]` or `[receiver selector:arg]`) in
 * legacy Sketch `.cocoascript` / `.js` plugin scripts.
 *
 * Used strictly to surface an explicit `unsupported_api` compatibility
 * diagnostic instead of a raw QuickJS `expecting ']'` syntax error, without
 * executing or transpiling Objective-C.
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

type Token = { kind: 'ident' | 'punct' | 'literal'; value: string; line: number; start: number }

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
      tokens.push({ kind: 'literal', value: 'string', line: startLine, start })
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
      tokens.push({ kind: 'literal', value: 'template', line: startLine, start })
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
      tokens.push({ kind: 'literal', value: 'regex', line: startLine, start })
      continue
    }
    // Numbers
    const code = source.charCodeAt(i)
    if (code >= 48 && code <= 57) {
      const start = i
      while (i < len && (isIdentPart(source.charCodeAt(i)) || source[i] === '.')) i++
      tokens.push({ kind: 'literal', value: source.slice(start, i), line, start })
      continue
    }
    // Identifiers
    if (isIdentStart(code)) {
      const start = i
      while (i < len && isIdentPart(source.charCodeAt(i))) i++
      tokens.push({ kind: 'ident', value: source.slice(start, i), line, start })
      continue
    }
    // Multi-char punctuators relevant to regex/expression boundary
    const two = source.slice(i, i + 2)
    if (two === '=>' || two === '++' || two === '--' || two === '&&' || two === '||' || two === '??' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ kind: 'punct', value: two, line, start: i })
      i += 2
      continue
    }
    tokens.push({ kind: 'punct', value: ch, line, start: i })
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

export function detectCocoaScriptObjCSyntax(source: string): CocoaScriptObjCSyntax | null {
  const tokens = tokenizeJs(source)
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.kind !== 'punct' || tok.value !== '[') continue
    if (!isExpressionStartBefore(tokens[i - 1])) continue
    const afterReceiver = scanReceiverEnd(tokens, i + 1)
    if (afterReceiver < 0 || afterReceiver >= tokens.length) continue
    const selector = tokens[afterReceiver]
    if (selector.kind !== 'ident') continue
    if (BINARY_KEYWORD.has(selector.value)) continue
    // In valid JS array literals, two adjacent identifiers without an operator/comma/close-bracket
    // inside `[receiver selector...]` is always a syntax error and matches Objective-C message syntax.
    const next = tokens[afterReceiver + 1]
    if (next && next.kind === 'punct' && (next.value === ']' || next.value === ':')) {
      const endPos = Math.min(source.length, next.start + 1)
      const firstReceiver = tokens[i + 1]
      const receiver = firstReceiver?.kind === 'ident' && !UNARY_OR_DECLARATION_PREFIX.has(firstReceiver.value)
        ? firstReceiver.value : undefined
      return {
        line: tok.line,
        snippet: source.slice(tok.start, endPos).replace(/\s+/g, ' ').slice(0, 80),
        selector: selector.value,
        ...(receiver ? { receiver } : {}),
      }
    }
  }
  return null
}
