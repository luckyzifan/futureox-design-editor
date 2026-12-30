/**
 * Linear-time structural ReDoS gate for user-authored regular expressions
 * shared by Batch Rename (⌘R) and Layer Find/Replace (⌘F).
 *
 * Accepts standard O(n) patterns — including single-match optional groups
 * (`(card|btn)?`, `(?:px|rem)?`, `(foo|bar){0,1}`, `((icon)_)?16`) and
 * adjacent disjoint quantified character sets (`^([a-z]+)(\d+)$`,
 * `(\D+)(\d+)`, `([A-Z]+)([a-z]+)`, `(\S+)(\s+)`) — while failing closed on
 * backreferences, lookbehinds, nested repeating quantifiers, alternations
 * under repeating quantifiers, and adjacent overlapping repeating atoms.
 */

type CharSet = {
  /** 128-bit ASCII mask (four unsigned 32-bit words covering 0..127). */
  w0: number
  w1: number
  w2: number
  w3: number
  nonAsciiSpace: boolean
  nonAsciiOther: boolean
}

const ALL_BITS = 0xffffffff >>> 0
const MAX_PATTERN_LENGTH = 1024
const MAX_GROUP_DEPTH = 32
const MAX_OPTIONAL_QUANTIFIERS = 12
const MAX_QUANTIFIER_BOUND = 1000
const MAX_BACKTRACK_PATHS = 1 << MAX_OPTIONAL_QUANTIFIERS
const MAX_BRIDGE_BRANCHES = 16
const MAX_LEADING_PAIRS = 16

function emptyCharSet(): CharSet {
  return { w0: 0, w1: 0, w2: 0, w3: 0, nonAsciiSpace: false, nonAsciiOther: false }
}

function anyCharSet(): CharSet {
  return { w0: ALL_BITS, w1: ALL_BITS, w2: ALL_BITS, w3: ALL_BITS, nonAsciiSpace: true, nonAsciiOther: true }
}

function addCodePoint(set: CharSet, code: number, ignoreCase = false): void {
  if (code < 0) return
  if (code < 32) set.w0 = (set.w0 | (1 << code)) >>> 0
  else if (code < 64) set.w1 = (set.w1 | (1 << (code - 32))) >>> 0
  else if (code < 96) set.w2 = (set.w2 | (1 << (code - 64))) >>> 0
  else if (code < 128) set.w3 = (set.w3 | (1 << (code - 96))) >>> 0
  else if (/\s/.test(String.fromCodePoint(code))) set.nonAsciiSpace = true
  else set.nonAsciiOther = true

  if (ignoreCase) {
    if (code >= 65 && code <= 90) {
      const lower = code + 32
      set.w3 = (set.w3 | (1 << (lower - 96))) >>> 0
    } else if (code >= 97 && code <= 122) {
      const upper = code - 32
      set.w2 = (set.w2 | (1 << (upper - 64))) >>> 0
    } else if (code === 0x017f) {
      // Latin small letter long s (ſ) folds to S/s under Unicode /iu.
      addCodePoint(set, 83, false)
      addCodePoint(set, 115, false)
    } else if (code === 0x212a) {
      // Kelvin sign (K) folds to K/k under Unicode /iu.
      addCodePoint(set, 75, false)
      addCodePoint(set, 107, false)
    }
  }
}

function addRange(set: CharSet, from: number, to: number, ignoreCase = false): void {
  const asciiEnd = Math.min(to, 127)
  for (let code = Math.max(from, 0); code <= asciiEnd; code++) addCodePoint(set, code, ignoreCase)
  if (to >= 128) {
    if (to - Math.max(from, 128) <= 256) {
      for (let code = Math.max(from, 128); code <= to; code++) addCodePoint(set, code, ignoreCase)
    } else {
      set.nonAsciiSpace = true
      set.nonAsciiOther = true
      if (ignoreCase) {
        if (from <= 0x017f && to >= 0x017f) {
          addCodePoint(set, 83, false)
          addCodePoint(set, 115, false)
        }
        if (from <= 0x212a && to >= 0x212a) {
          addCodePoint(set, 75, false)
          addCodePoint(set, 107, false)
        }
      }
    }
  }
}

function unionCharSets(a: CharSet | null, b: CharSet | null): CharSet | null {
  if (!a) return b
  if (!b) return a
  return {
    w0: (a.w0 | b.w0) >>> 0,
    w1: (a.w1 | b.w1) >>> 0,
    w2: (a.w2 | b.w2) >>> 0,
    w3: (a.w3 | b.w3) >>> 0,
    nonAsciiSpace: a.nonAsciiSpace || b.nonAsciiSpace,
    nonAsciiOther: a.nonAsciiOther || b.nonAsciiOther,
  }
}

function invertCharSet(set: CharSet): CharSet {
  return {
    w0: (~set.w0) >>> 0,
    w1: (~set.w1) >>> 0,
    w2: (~set.w2) >>> 0,
    w3: (~set.w3) >>> 0,
    nonAsciiSpace: !set.nonAsciiSpace,
    nonAsciiOther: !set.nonAsciiOther,
  }
}

function charSetsOverlap(a: CharSet, b: CharSet): boolean {
  return (
    ((a.w0 & b.w0) !== 0) ||
    ((a.w1 & b.w1) !== 0) ||
    ((a.w2 & b.w2) !== 0) ||
    ((a.w3 & b.w3) !== 0) ||
    (a.nonAsciiSpace && b.nonAsciiSpace) ||
    (a.nonAsciiOther && b.nonAsciiOther)
  )
}

function singleCharSet(char: string, ignoreCase = false): CharSet {
  const set = emptyCharSet()
  const code = char.codePointAt(0)
  if (code !== undefined) addCodePoint(set, code, ignoreCase)
  return set
}

function buildDigitSet(): CharSet {
  const set = emptyCharSet()
  addRange(set, 48, 57) // 0-9
  return set
}

function buildWordSet(): CharSet {
  const set = emptyCharSet()
  addRange(set, 48, 57) // 0-9
  addRange(set, 65, 90) // A-Z
  addCodePoint(set, 95) // _
  addRange(set, 97, 122) // a-z
  return set
}

function buildSpaceSet(): CharSet {
  const set = emptyCharSet()
  for (const code of [9, 10, 11, 12, 13, 32]) addCodePoint(set, code)
  set.nonAsciiSpace = true
  return set
}

const DIGIT_SET = buildDigitSet()
const NON_DIGIT_SET = invertCharSet(DIGIT_SET)
const WORD_SET = buildWordSet()
const NON_WORD_SET = invertCharSet(WORD_SET)
const SPACE_SET = buildSpaceSet()
const NON_SPACE_SET = invertCharSet(SPACE_SET)
const ANY_SET = anyCharSet()

function shorthandCharSet(escaped: string): CharSet | null {
  if (escaped === 'd') return DIGIT_SET
  if (escaped === 'D') return NON_DIGIT_SET
  if (escaped === 'w') return WORD_SET
  if (escaped === 'W') return NON_WORD_SET
  if (escaped === 's') return SPACE_SET
  if (escaped === 'S') return NON_SPACE_SET
  return null
}

type QuantifierInfo = {
  quantified: boolean
  repeating: boolean
  nullable: boolean
  optional: boolean
  next: number
  invalid?: boolean
}

function readQuantifier(pattern: string, at: number): QuantifierInfo {
  const char = pattern[at]
  let end: number | null = null
  let min = 1
  let max = 1
  if (char === '*') {
    end = at + 1
    min = 0
    max = Infinity
  } else if (char === '+') {
    end = at + 1
    min = 1
    max = Infinity
  } else if (char === '?') {
    end = at + 1
    min = 0
    max = 1
  } else if (char === '{') {
    let cursor = at + 1
    const minStart = cursor
    while (cursor < pattern.length && pattern.charCodeAt(cursor) >= 48 && pattern.charCodeAt(cursor) <= 57) {
      cursor++
    }
    if (cursor > minStart) {
      let hasComma = false
      let maxStart = -1
      let maxEnd = -1
      const minEnd = cursor
      if (pattern[cursor] === ',') {
        hasComma = true
        cursor++
        maxStart = cursor
        while (cursor < pattern.length && pattern.charCodeAt(cursor) >= 48 && pattern.charCodeAt(cursor) <= 57) {
          cursor++
        }
        maxEnd = cursor
      }
      if (pattern[cursor] === '}') {
        end = cursor + 1
        min = Number(pattern.slice(minStart, minEnd))
        const maxSpecified = hasComma && maxEnd > maxStart
        max = !hasComma ? min : maxSpecified ? Number(pattern.slice(maxStart, maxEnd)) : Infinity
        if (
          !Number.isSafeInteger(min) ||
          min > MAX_QUANTIFIER_BOUND ||
          (maxSpecified && (!Number.isSafeInteger(max) || max < min || max > MAX_QUANTIFIER_BOUND))
        ) {
          return { quantified: true, repeating: true, nullable: false, optional: false, next: end, invalid: true }
        }
      }
    }
  }
  if (end === null) {
    return { quantified: false, repeating: false, nullable: false, optional: false, next: at }
  }
  // `a+?`, `a*?`, `a??` and `a{1,2}?` use the trailing `?` as a laziness modifier.
  const next = pattern[end] === '?' ? end + 1 : end
  const repeating = max > 1
  const nullable = min === 0
  const optional = nullable && !repeating
  return { quantified: true, repeating, nullable, optional, next }
}

type ParsedClassAtom = {
  charset: CharSet
  singleCodePoint: number | null
  unknown: boolean
  next: number
}

function readClassAtom(pattern: string, at: number, ignoreCase = false): ParsedClassAtom | null {
  if (at >= pattern.length) return null
  const char = pattern[at]
  if (char !== '\\') {
    const code = pattern.codePointAt(at)
    if (code === undefined) return null
    const step = code > 0xffff ? 2 : 1
    const set = emptyCharSet()
    addCodePoint(set, code, ignoreCase)
    return { charset: set, singleCodePoint: code, unknown: false, next: at + step }
  }
  const next = at + 1
  if (next >= pattern.length) return null
  const escaped = pattern[next]
  const shorthand = shorthandCharSet(escaped)
  if (shorthand) {
    return { charset: shorthand, singleCodePoint: null, unknown: false, next: next + 1 }
  }
  if ((escaped === 'p' || escaped === 'P') && pattern[next + 1] === '{') {
    const close = pattern.indexOf('}', next + 2)
    if (close < 0) return null
    return { charset: ANY_SET, singleCodePoint: null, unknown: true, next: close + 1 }
  }
  if (escaped === 'x' && /^[0-9a-fA-F]{2}$/.test(pattern.slice(next + 1, next + 3))) {
    const code = Number.parseInt(pattern.slice(next + 1, next + 3), 16)
    const set = emptyCharSet()
    addCodePoint(set, code, ignoreCase)
    return { charset: set, singleCodePoint: code, unknown: false, next: next + 3 }
  }
  if (escaped === 'u' && pattern[next + 1] === '{') {
    const close = pattern.indexOf('}', next + 2)
    if (close < 0) return null
    const raw = pattern.slice(next + 2, close)
    if (!/^[0-9a-fA-F]+$/.test(raw)) return null
    const code = Number.parseInt(raw, 16)
    if (code > 0x10ffff) return null
    const set = emptyCharSet()
    addCodePoint(set, code, ignoreCase)
    return { charset: set, singleCodePoint: code, unknown: false, next: close + 1 }
  }
  if (escaped === 'u' && /^[0-9a-fA-F]{4}$/.test(pattern.slice(next + 1, next + 5))) {
    const code = Number.parseInt(pattern.slice(next + 1, next + 5), 16)
    const set = emptyCharSet()
    addCodePoint(set, code, ignoreCase)
    return { charset: set, singleCodePoint: code, unknown: false, next: next + 5 }
  }
  if (escaped === 'c' && next + 1 < pattern.length) {
    const code = pattern.charCodeAt(next + 1) % 32
    const set = emptyCharSet()
    addCodePoint(set, code, ignoreCase)
    return { charset: set, singleCodePoint: code, unknown: false, next: next + 2 }
  }
  const literal =
    escaped === 'n' ? '\n'
      : escaped === 'r' ? '\r'
        : escaped === 't' ? '\t'
          : escaped === 'f' ? '\f'
            : escaped === 'v' ? '\v'
              : escaped === 'b' ? '\b'
                : escaped === '0' ? '\0'
                  : escaped
  const code = literal.codePointAt(0)
  if (code === undefined) return null
  const set = emptyCharSet()
  addCodePoint(set, code, ignoreCase)
  return { charset: set, singleCodePoint: code, unknown: false, next: next + 1 }
}

function parseCharacterClass(pattern: string, openIndex: number, ignoreCase = false): { charset: CharSet; next: number } | null {
  let cursor = openIndex + 1
  const negated = pattern[cursor] === '^'
  if (negated) cursor++
  const set = emptyCharSet()
  let hasUnknown = false
  while (cursor < pattern.length) {
    // ECMAScript RegExp closes `[]` and `[^]` immediately on the first `]`.
    if (pattern[cursor] === ']') {
      // Fail closed on negated classes containing opaque Unicode properties so
      // we never falsely claim disjointness.
      const finalSet = negated ? (hasUnknown ? ANY_SET : invertCharSet(set)) : (hasUnknown ? ANY_SET : set)
      return { charset: finalSet, next: cursor + 1 }
    }
    const startAtom = readClassAtom(pattern, cursor, ignoreCase)
    if (!startAtom) return null
    cursor = startAtom.next
    if (
      startAtom.singleCodePoint !== null &&
      pattern[cursor] === '-' &&
      cursor + 1 < pattern.length &&
      pattern[cursor + 1] !== ']'
    ) {
      const endAtom = readClassAtom(pattern, cursor + 1, ignoreCase)
      if (!endAtom || endAtom.singleCodePoint === null || endAtom.singleCodePoint < startAtom.singleCodePoint) {
        return null
      }
      addRange(set, startAtom.singleCodePoint, endAtom.singleCodePoint, ignoreCase)
      cursor = endAtom.next
    } else {
      if (startAtom.unknown) hasUnknown = true
      set.w0 = (set.w0 | startAtom.charset.w0) >>> 0
      set.w1 = (set.w1 | startAtom.charset.w1) >>> 0
      set.w2 = (set.w2 | startAtom.charset.w2) >>> 0
      set.w3 = (set.w3 | startAtom.charset.w3) >>> 0
      set.nonAsciiSpace = set.nonAsciiSpace || startAtom.charset.nonAsciiSpace
      set.nonAsciiOther = set.nonAsciiOther || startAtom.charset.nonAsciiOther
    }
  }
  return null
}

type LeadingPair = {
  prefix: CharSet[]
  repeating: CharSet
}

type RegexFrame = {
  hasQuantifier: boolean
  alternation: boolean
  hasAtom: boolean
  zeroWidth: boolean
  /** Multiplicative backtracking path counts along the current branch and across completed branches. */
  branchPaths: number
  groupPaths: number
  /** Current branch state. */
  branchNullable: boolean
  branchBridge: CharSet[][] | null
  branchLeadingPairs: LeadingPair[] | null
  lastRepeating: CharSet | null
  /** Aggregate across completed alternation branches in this group. */
  groupNullable: boolean
  groupBridge: CharSet[][] | null
  groupLeadingPairs: LeadingPair[] | null
  groupTrailing: CharSet | null
  allAtoms: CharSet | null
}

function createFrame(zeroWidth = false): RegexFrame {
  return {
    hasQuantifier: false,
    alternation: false,
    hasAtom: false,
    zeroWidth,
    branchPaths: 1,
    groupPaths: 0,
    branchNullable: true,
    branchBridge: [[]],
    branchLeadingPairs: [],
    lastRepeating: null,
    groupNullable: false,
    groupBridge: [],
    groupLeadingPairs: [],
    groupTrailing: null,
    allAtoms: null,
  }
}

function canBridge(repeating: CharSet, branches: readonly CharSet[][] | null, nullable: boolean): boolean {
  if (nullable || branches === null) return true
  return branches.some(branch => branch.every(atom => charSetsOverlap(repeating, atom)))
}

function concatBranches(left: CharSet[][] | null, right: CharSet[][] | null): CharSet[][] | null {
  if (left === null || right === null) return null
  const out: CharSet[][] = []
  for (const a of left) {
    for (const b of right) {
      if (out.length >= MAX_BRIDGE_BRANCHES) return null
      out.push(b.length ? [...a, ...b] : a)
    }
  }
  return out
}

function mergeBranches(a: CharSet[][] | null, b: CharSet[][] | null): CharSet[][] | null {
  if (a === null || b === null) return null
  if (a.length + b.length > MAX_BRIDGE_BRANCHES) return null
  return [...a, ...b]
}

function mergeLeadingPairs(a: LeadingPair[] | null, b: LeadingPair[] | null): LeadingPair[] | null {
  if (a === null || b === null) return null
  if (a.length + b.length > MAX_LEADING_PAIRS) return null
  return [...a, ...b]
}

function multiplyPaths(frame: RegexFrame, factor: number): boolean {
  if (factor <= 1) return true
  frame.branchPaths *= factor
  return frame.branchPaths <= MAX_BACKTRACK_PATHS
}

function commitBranch(frame: RegexFrame): boolean {
  frame.groupLeadingPairs = mergeLeadingPairs(frame.groupLeadingPairs, frame.branchLeadingPairs)
  frame.groupBridge = mergeBranches(frame.groupBridge, frame.branchBridge)
  frame.groupTrailing = unionCharSets(frame.groupTrailing, frame.lastRepeating)
  frame.groupNullable = frame.groupNullable || frame.branchNullable
  frame.groupPaths += frame.branchPaths
  return frame.groupPaths <= MAX_BACKTRACK_PATHS
}

type PushedElement = {
  leadingPairs: LeadingPair[] | null
  trailingRepeating: CharSet | null
  bridgeBranches: CharSet[][] | null
  nullable: boolean
  atoms: CharSet
  quantified: boolean
}

function checkAndPropagateLeadingPairs(frame: RegexFrame, leadingPairs: LeadingPair[] | null): boolean {
  if (frame.lastRepeating) {
    if (leadingPairs === null) return false
    for (const pair of leadingPairs) {
      if (
        charSetsOverlap(frame.lastRepeating, pair.repeating) &&
        pair.prefix.every(atom => charSetsOverlap(frame.lastRepeating as CharSet, atom))
      ) {
        return false
      }
    }
  }
  if (leadingPairs === null) {
    frame.branchLeadingPairs = null
  } else if (leadingPairs.length > 0 && frame.branchLeadingPairs !== null) {
    if (frame.branchBridge === null) {
      frame.branchLeadingPairs = null
    } else {
      for (const branch of frame.branchBridge) {
        for (const pair of leadingPairs) {
          if (frame.branchLeadingPairs.length >= MAX_LEADING_PAIRS) {
            frame.branchLeadingPairs = null
            break
          }
          frame.branchLeadingPairs.push({
            prefix: branch.length ? [...branch, ...pair.prefix] : pair.prefix,
            repeating: pair.repeating,
          })
        }
        if (frame.branchLeadingPairs === null) break
      }
    }
  }
  return true
}

function pushElement(frame: RegexFrame, el: PushedElement): boolean {
  if (!checkAndPropagateLeadingPairs(frame, el.leadingPairs)) return false
  frame.hasAtom = true
  if (el.quantified) frame.hasQuantifier = true
  frame.allAtoms = unionCharSets(frame.allAtoms, el.atoms)
  if (!el.nullable) {
    frame.branchBridge = concatBranches(frame.branchBridge, el.bridgeBranches)
    frame.branchNullable = false
  }
  if (frame.lastRepeating && canBridge(frame.lastRepeating, el.bridgeBranches, el.nullable)) {
    frame.lastRepeating = unionCharSets(frame.lastRepeating, el.trailingRepeating)
  } else {
    frame.lastRepeating = el.trailingRepeating
  }
  return true
}

function atomElement(charset: CharSet, q: QuantifierInfo): PushedElement {
  return {
    leadingPairs: q.repeating ? [{ prefix: [], repeating: charset }] : [],
    trailingRepeating: q.repeating ? charset : null,
    bridgeBranches: q.nullable ? [[]] : [[charset]],
    nullable: q.nullable,
    atoms: charset,
    quantified: q.quantified,
  }
}

export type SafeRegexOptions = {
  ignoreCase?: boolean
}

/** Fail closed on patterns that could backtrack catastrophically or that the
 * replacement syntax cannot express safely. The message never echoes the
 * pattern or the engine error text. */
export function safeRegex(pattern: string, options?: SafeRegexOptions): boolean {
  if (pattern.length > MAX_PATTERN_LENGTH) return false
  const ignoreCase = options?.ignoreCase === true
  const root = createFrame(false)
  const frames: RegexFrame[] = [root]
  const current = () => frames[frames.length - 1]
  let optionalCount = 0
  let at = 0

  while (at < pattern.length) {
    const char = pattern[at]
    if (char === '\\') {
      let next = at + 1
      if (next >= pattern.length) return false
      const escaped = pattern[next]
      if (escaped >= '1' && escaped <= '9') return false
      if (escaped === 'b' || escaped === 'B') {
        // Zero-width boundary assertions never clear `lastRepeating` so
        // overlapping quantifiers like `a+\Ba+` and `\w+\B\w+` stay rejected.
        at = next + 1
        continue
      }
      if (escaped === 'k' && pattern[next + 1] === '<') return false
      let charset: CharSet
      const shorthand = shorthandCharSet(escaped)
      if (shorthand) {
        next += 1
        charset = shorthand
      } else if ((escaped === 'p' || escaped === 'P') && pattern[next + 1] === '{') {
        const close = pattern.indexOf('}', next + 2)
        if (close < 0) return false
        next = close + 1
        charset = ANY_SET
      } else if (escaped === 'x' && /^[0-9a-fA-F]{2}$/.test(pattern.slice(next + 1, next + 3))) {
        const code = Number.parseInt(pattern.slice(next + 1, next + 3), 16)
        next += 3
        charset = emptyCharSet()
        addCodePoint(charset, code, ignoreCase)
      } else if (escaped === 'u' && pattern[next + 1] === '{') {
        const close = pattern.indexOf('}', next + 2)
        if (close < 0) return false
        const raw = pattern.slice(next + 2, close)
        if (!/^[0-9a-fA-F]+$/.test(raw)) return false
        const code = Number.parseInt(raw, 16)
        if (code > 0x10ffff) return false
        next = close + 1
        charset = emptyCharSet()
        addCodePoint(charset, code, ignoreCase)
      } else if (escaped === 'u' && /^[0-9a-fA-F]{4}$/.test(pattern.slice(next + 1, next + 5))) {
        const code = Number.parseInt(pattern.slice(next + 1, next + 5), 16)
        next += 5
        charset = emptyCharSet()
        addCodePoint(charset, code, ignoreCase)
      } else if (escaped === 'c' && next + 1 < pattern.length) {
        const code = pattern.charCodeAt(next + 1) % 32
        next += 2
        charset = emptyCharSet()
        addCodePoint(charset, code, ignoreCase)
      } else {
        const literal =
          escaped === 'n' ? '\n'
            : escaped === 'r' ? '\r'
              : escaped === 't' ? '\t'
                : escaped === 'f' ? '\f'
                  : escaped === 'v' ? '\v'
                    : escaped === '0' ? '\0'
                      : escaped
        next += 1
        charset = singleCharSet(literal, ignoreCase)
      }
      const q = readQuantifier(pattern, next)
      if (q.invalid) return false
      if (q.optional && (++optionalCount > MAX_OPTIONAL_QUANTIFIERS || !multiplyPaths(current(), 2))) return false
      const ok = pushElement(current(), atomElement(charset, q))
      if (!ok) return false
      at = q.next
      continue
    }

    if (char === '[') {
      const parsed = parseCharacterClass(pattern, at, ignoreCase)
      if (!parsed) return false
      const q = readQuantifier(pattern, parsed.next)
      if (q.invalid) return false
      if (q.optional && (++optionalCount > MAX_OPTIONAL_QUANTIFIERS || !multiplyPaths(current(), 2))) return false
      const ok = pushElement(current(), atomElement(parsed.charset, q))
      if (!ok) return false
      at = q.next
      continue
    }

    if (char === '(') {
      if (frames.length >= MAX_GROUP_DEPTH) return false
      let next = at + 1
      let zeroWidth = false
      if (pattern[next] === '?') {
        const kind = pattern[next + 1]
        if (kind === ':' || kind === '=' || kind === '!') {
          if (kind === '=' || kind === '!') zeroWidth = true
          next += 2
        } else if (kind === '<') {
          const after = pattern[next + 2]
          if (after === '=' || after === '!') return false
          const close = pattern.indexOf('>', next + 2)
          if (close <= next + 2) return false
          next = close + 1
        } else {
          // Reject ES2025 inline modifier groups (`(?i:...)`) and unknown `(?...)`
          // extensions fail-closed rather than silently dropping flags.
          return false
        }
      }
      if (next > pattern.length) return false
      frames.push(createFrame(zeroWidth))
      at = next
      continue
    }

    if (char === ')') {
      if (frames.length === 1) return false
      const frame = frames.pop()
      if (!frame) return false
      if (!commitBranch(frame)) return false
      const q = readQuantifier(pattern, at + 1)
      if (q.invalid) return false
      if (q.optional && ++optionalCount > MAX_OPTIONAL_QUANTIFIERS) return false
      if (q.repeating && (frame.hasQuantifier || frame.alternation || frame.zeroWidth || !frame.hasAtom)) {
        return false
      }
      if (q.quantified && !q.repeating && (frame.zeroWidth || !frame.hasAtom)) {
        return false
      }
      const parent = frames[frames.length - 1]
      const factor = q.optional ? frame.groupPaths + 1 : frame.groupPaths
      if (!multiplyPaths(parent, factor)) return false
      if (frame.zeroWidth) {
        // Zero-width lookaheads never wipe out `parent.lastRepeating` (so
        // `a+(?=a)a+` remains rejected), check inner repeating quantifiers
        // against `parent.lastRepeating` (so `a+(?=a+b)c` and `.*(?=.*a)b`
        // are rejected), and propagate inner complexity upward.
        if (!checkAndPropagateLeadingPairs(parent, frame.groupLeadingPairs)) return false
        if (frame.hasQuantifier) parent.hasQuantifier = true
        if (frame.alternation) parent.alternation = true
        at = q.next
        continue
      }
      if (!frame.hasAtom) {
        // Empty groups like `(?:)` must not reset `parent.lastRepeating`,
        // while groups wrapping only lookaheads still propagate leading pairs.
        if (!checkAndPropagateLeadingPairs(parent, frame.groupLeadingPairs)) return false
        at = q.next
        continue
      }
      const groupAtoms = frame.allAtoms ?? ANY_SET
      const leadingPairs: LeadingPair[] | null = q.repeating
        ? [{ prefix: [], repeating: groupAtoms }]
        : frame.groupLeadingPairs
      const trailingRepeating = q.repeating ? groupAtoms : frame.groupTrailing
      const nullable = q.nullable || frame.groupNullable
      const ok = pushElement(parent, {
        leadingPairs,
        trailingRepeating,
        bridgeBranches: nullable ? [[]] : frame.groupBridge,
        nullable,
        atoms: groupAtoms,
        quantified: q.quantified || frame.hasQuantifier,
      })
      if (!ok) return false
      if (frame.alternation) parent.alternation = true
      at = q.next
      continue
    }

    if (char === '|') {
      const frame = current()
      if (!commitBranch(frame)) return false
      frame.alternation = true
      frame.branchPaths = 1
      frame.branchNullable = true
      frame.branchBridge = [[]]
      frame.branchLeadingPairs = []
      frame.lastRepeating = null
      at += 1
      continue
    }

    if (char === '^' || char === '$') {
      // Zero-width anchors never clear `lastRepeating` so `a+^a+` / `a+$a+` stay rejected.
      at += 1
      continue
    }

    if (char === '*' || char === '+' || char === '?') return false
    if (char === '{') {
      const bare = readQuantifier(pattern, at)
      if (bare.quantified) return false
    }

    const code = pattern.codePointAt(at)
    if (code === undefined) return false
    const step = code > 0xffff ? 2 : 1
    const charset = char === '.' ? ANY_SET : singleCharSet(pattern.slice(at, at + step), ignoreCase)
    const q = readQuantifier(pattern, at + step)
    if (q.invalid) return false
    if (q.optional && (++optionalCount > MAX_OPTIONAL_QUANTIFIERS || !multiplyPaths(current(), 2))) return false
    const ok = pushElement(current(), atomElement(charset, q))
    if (!ok) return false
    at = q.next
  }

  return frames.length === 1 && commitBranch(root)
}
