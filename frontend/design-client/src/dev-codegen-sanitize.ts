type ParseState = { pos: number }

const MAX_CODE_SYNTAX_LENGTH = 256
const MAX_CALL_DEPTH = 6

function skipSpaces(src: string, state: ParseState): void {
  while (state.pos < src.length && src[state.pos] === ' ') state.pos += 1
}

function readIdent(src: string, state: ParseState): string | undefined {
  const start = state.pos
  if (start >= src.length || !/[A-Za-z_]/.test(src[start])) return undefined
  state.pos += 1
  while (state.pos < src.length && /[A-Za-z0-9_]/.test(src[state.pos])) state.pos += 1
  return src.slice(start, state.pos)
}

function readNumberLiteral(src: string, state: ParseState): boolean {
  const slice = src.slice(state.pos)
  const hex = /^0[xX][0-9A-Fa-f]+[lL]?\b/.exec(slice)
  if (hex) {
    state.pos += hex[0].length
    return true
  }
  const dec = /^-?\d+(?:\.\d+)?(?:[fFlL])?\b/.exec(slice)
  if (dec) {
    state.pos += dec[0].length
    // Allow Compose / Swift numeric unit properties such as `16.dp` or `14.sp`.
    while (state.pos < src.length && src[state.pos] === '.') {
      const saved = state.pos
      state.pos += 1
      if (!readIdent(src, state)) {
        state.pos = saved
        return false
      }
    }
    return true
  }
  return false
}

/** Allow simple unescaped double-quoted resource/asset names inside call
 * arguments (e.g. `Color("Surface/Card")`), rejecting escapes, interpolation,
 * comments, and structural delimiters. */
function readSafeStringLiteral(src: string, state: ParseState): boolean {
  if (src[state.pos] !== '"') return false
  state.pos += 1
  const start = state.pos
  while (state.pos < src.length && src[state.pos] !== '"') {
    const ch = src[state.pos]
    if (!/[A-Za-z0-9_ .:/-]/.test(ch)) return false
    state.pos += 1
  }
  if (state.pos >= src.length || src[state.pos] !== '"') return false
  const content = src.slice(start, state.pos)
  if (content.includes('//') || content.includes('/*') || content.includes('*/')) return false
  state.pos += 1
  return true
}

function parseArgList(src: string, state: ParseState, platform: 'swiftui' | 'compose', depth: number): boolean {
  if (depth > MAX_CALL_DEPTH || src[state.pos] !== '(') return false
  state.pos += 1
  skipSpaces(src, state)
  if (state.pos < src.length && src[state.pos] === ')') {
    state.pos += 1
    return true
  }
  const labelOp = platform === 'swiftui' ? ':' : '='
  while (state.pos < src.length) {
    skipSpaces(src, state)
    const saved = state.pos
    const maybeLabel = readIdent(src, state)
    if (maybeLabel) {
      skipSpaces(src, state)
      if (src[state.pos] === labelOp && src[state.pos + 1] !== labelOp) {
        state.pos += 1
        skipSpaces(src, state)
      } else {
        state.pos = saved
      }
    }
    const ok = readSafeStringLiteral(src, state) || parseExpr(src, state, platform, depth + 1)
    if (!ok) return false
    skipSpaces(src, state)
    if (src[state.pos] === ',') {
      state.pos += 1
      continue
    }
    if (src[state.pos] === ')') {
      state.pos += 1
      return true
    }
    return false
  }
  return false
}

function parseExpr(src: string, state: ParseState, platform: 'swiftui' | 'compose', depth: number): boolean {
  if (depth > MAX_CALL_DEPTH || state.pos >= src.length) return false
  if (readNumberLiteral(src, state)) return true
  if (src[state.pos] === '.') {
    // Swift supports implicit member syntax like `.brandPrimary`; Kotlin does not.
    if (platform !== 'swiftui') return false
    state.pos += 1
  }
  if (!readIdent(src, state)) return false
  let canCall = true
  while (state.pos < src.length) {
    const ch = src[state.pos]
    if (ch === '.') {
      state.pos += 1
      if (!readIdent(src, state)) return false
      canCall = true
    } else if (ch === '(') {
      if (!canCall) return false
      if (!parseArgList(src, state, platform, depth + 1)) return false
      canCall = false
    } else {
      break
    }
  }
  return true
}

/** Fail-closed allowlist for iOS (`swiftui`) and Android (`compose`) token
 * `codeSyntax` values before they enter generated expressions. Rejects control
 * characters, line breaks, comments, statement separators, braces, unbalanced
 * parentheses, quote escapes, and string interpolation. */
export function sanitizeDevMobileCodeSyntax(
  value: string | undefined,
  platform: 'swiftui' | 'compose',
): string | undefined {
  if (typeof value !== 'string') return undefined
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_CODE_SYNTAX_LENGTH) return undefined
  if (trimmed.includes('//') || trimmed.includes('/*') || trimmed.includes('*/')) return undefined
  const state: ParseState = { pos: 0 }
  if (!parseExpr(trimmed, state, platform, 0)) return undefined
  if (state.pos !== trimmed.length) return undefined
  return trimmed
}
