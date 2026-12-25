import { allParents } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { layerTreeRows } from './layer-tree'
import type { DesignDocument } from './model'
import { sketchLayerRenameBlocked } from './sketch-variants'
import { isInstanceSublayer, syncVariantPropertiesFromName } from './variant-names'

export type BatchRenameSyntax = 'figma' | 'sketch' | 'both'
export type BatchRenameCase = 'original' | 'uppercase' | 'lowercase' | 'titlecase' | 'upper' | 'lower' | 'title'
export type BatchRenameAlphabetical = {
  direction?: 'asc' | 'desc'
  uppercase?: boolean
  case?: 'upper' | 'lower'
  position?: 'prefix' | 'suffix'
  separator?: string
}
export type BatchRenameOptions = {
  /** Whole-name template replacing the layer name when non-empty. */
  renameTo?: string
  prefix?: string
  suffix?: string
  find?: string
  replace?: string
  /** Literal replacement matches case exactly unless this is false. */
  matchCase?: boolean
  /** Treat find/replace as a regular expression with $1 capture groups. */
  useRegex?: boolean
  numbering?: { start: number; step: number; padding: number; position: 'prefix' | 'suffix'; separator: string }
  /** Page-scoped Rename All filter: keep only layers whose current name contains this text. */
  filter?: string
  /** Convert the final generated name case. Modifier tokens also support %*u%/%*l%. */
  caseTransform?: BatchRenameCase
  caseConversion?: BatchRenameCase
  /** Alphabetical sequence (A–Z / Z–A) for Rename All. */
  alphabetical?: boolean | BatchRenameAlphabetical
  /** Explicit preview order (drag reorder / reverse) for sequence assignment. */
  order?: readonly string[]
  reverseOrder?: boolean
  reverse?: boolean
  /** Restrict placeholder token expansion to the active layout syntax. */
  tokenSyntax?: BatchRenameSyntax
}
export type BatchRenameEntry = Readonly<{ id: string; from: string; to: string }>
export type BatchRenamePlan = Readonly<{ pageId: string; entries: readonly BatchRenameEntry[] }>
const validUnicode = (value: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)
function text(value: unknown, label: string) {
  if (typeof value !== 'string' || value.length > 200 || !validUnicode(value) || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${label}无效，最多 200 个字符且不能含控制字符`)
  return value
}
function name(value: unknown) {
  const result = text(value, '图层名称')
  if (!result.trim()) throw new Error('图层名称不能为空')
  return result
}
function targets(document: DesignDocument, pageId: string, selected: readonly string[]) {
  if (!selected.length || new Set(selected).size !== selected.length) throw new Error('请选择不重复的图层')
  const requested = new Set(selected)
  const ordered = layerTreeRows(document, pageId, new Set(), '').map(row => row.id).filter(id => requested.has(id))
  if (ordered.length !== selected.length) throw new Error('所选图层不属于当前页面或已不存在')
  const parents = allParents(document)
  for (const id of ordered) {
    // Locking prevents canvas edits, not a names-only rename. Figma and the
    // single-layer rename command both rename locked layers.
    if (isInstanceSublayer(document, id, parents)) throw new Error('实例内部图层由主组件继承，请先分离实例再批量重命名')
  }
  return ordered
}
/** All renameable layers on a page in layer-panel order. Inherited instance
 * internals are excluded because their names belong to the main component. */
export function pageRenameLayerIds(
  document: DesignDocument,
  pageId: string,
  options?: { excludeSketchVariants?: boolean },
) {
  const parents = allParents(document)
  const excludeSketchVariants = options?.excludeSketchVariants === true
  return layerTreeRows(document, pageId, new Set(), '').map(row => row.id).filter(id => {
    const node = document.nodes[id]
    if (!node || isInstanceSublayer(document, id, parents)) return false
    if (excludeSketchVariants && sketchLayerRenameBlocked(document, id, parents)) return false
    return true
  })
}
/** Sketch (%*, %n, %N, %w, %h, %p) and Figma ($&, $n, $N, $W, $H) rename tokens:
 * %* / $& current name, %n.. / $n.. ascending number padded to the marker width,
 * %N.. / $N.. descending number, %w/%h / $W/$H layer size, %p parent or page name. */
const sketchTokenPattern = '%\\*(?:uf%|[ultc]%)?|%(?:n+|N+|[AaZz]|[uUlLtT]|[whpWRH])'
const figmaTokenPattern = '\\$(?:&|n+|N+|[WH])'
const renameTokenBySyntax: Readonly<Record<BatchRenameSyntax, RegExp>> = {
  figma: new RegExp(figmaTokenPattern, 'g'),
  sketch: new RegExp(sketchTokenPattern, 'g'),
  both: new RegExp(`${sketchTokenPattern}|${figmaTokenPattern}`, 'g'),
}
const regexReplaceTokenBySyntax: Readonly<Record<BatchRenameSyntax, RegExp>> = {
  figma: new RegExp("\\$(?:\\$|&|`|'|\\d{1,2}|n+|N+|[WH])", 'g'),
  sketch: new RegExp(`\\$(?:\\$|&|\`|'|\\d{1,2})|${sketchTokenPattern}`, 'g'),
  both: new RegExp(`\\$(?:\\$|&|\`|'|\\d{1,2}|n+|N+|[WH])|${sketchTokenPattern}`, 'g'),
}
type TokenValues = {
  name: string
  index: number
  count: number
  width: number
  height: number
  parent: string
  numbering?: BatchRenameOptions['numbering']
  alphabeticalDirection?: 'asc' | 'desc'
  onNumberToken?: () => void
  onAlphabetToken?: () => void
}
function numberText(value: number) {
  if (!Number.isFinite(value)) return '0'
  return String(Math.round(value * 1e6) / 1e6)
}
function randomToken(values: TokenValues) {
  // Deterministic during preview and apply; Sketch's %R is a random integer.
  let hash = 2166136261
  for (const char of `${values.name}\u0000${values.index}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0
  return String(hash % 1000)
}
function caseText(value: string, mode: 'u' | 'l' | 't' | 'uf' | 'c') {
  if (mode === 'u') return value.toLocaleUpperCase()
  if (mode === 'l') return value.toLocaleLowerCase()
  if (mode === 'uf') return value.replace(/^(\s*)(\p{L})/u, (_match, space: string, letter: string) => space + letter.toLocaleUpperCase())
  if (mode === 'c') {
    return value
      .toLocaleLowerCase()
      .replace(/[\s_-]+(\p{L})/gu, (_match, letter: string) => letter.toLocaleUpperCase())
      .replace(/^(\s*)(\p{L})/u, (_match, space: string, letter: string) => space + letter.toLocaleLowerCase())
  }
  return value
    .toLocaleLowerCase()
    .replace(/(^|[\s_-]+)(\p{L})/gu, (_match, prefix: string, letter: string) => prefix + letter.toLocaleUpperCase())
}
function alphabeticText(index: number, uppercase: boolean) {
  if (!Number.isInteger(index) || index < 0) throw new Error('字母序列超出有效范围')
  let value = index, result = ''
  do {
    result = String.fromCharCode(65 + value % 26) + result
    value = Math.floor(value / 26) - 1
  } while (value >= 0)
  return uppercase ? result : result.toLowerCase()
}
function expandRenameToken(token: string, values: TokenValues, matchedText?: string) {
  if (token === '%*') return values.name
  if (token === '$&') return matchedText ?? values.name
  if (token === '%w' || token === '%W' || token === '$W') return numberText(values.width)
  if (token === '%h' || token === '%H' || token === '$H') return numberText(values.height)
  if (token === '%R') return randomToken(values)
  if (token === '%p') return values.parent
  const caseMatch = /^%\*(uf|[ultc])%$/i.exec(token)
  if (caseMatch) return caseText(values.name, caseMatch[1].toLowerCase() as 'u' | 'l' | 't' | 'uf' | 'c')
  const caseAlias = /^%([uUlLtT])$/.exec(token)
  if (caseAlias) {
    const mode = caseAlias[1].toLowerCase()
    if (mode !== 'u' && mode !== 'l' && mode !== 't') throw new Error('大小写修饰符无效')
    return caseText(values.name, mode)
  }
  if (token === '%A' || token === '%a' || token === '%Z' || token === '%z') {
    values.onAlphabetToken?.()
    const upper = token === '%A' || token === '%Z'
    const descending = token === '%Z' || token === '%z' || ((token === '%A' || token === '%a') && values.alphabeticalDirection === 'desc')
    return alphabeticText(descending ? values.count - 1 - values.index : values.index, upper)
  }
  const marker = token.slice(1)
  values.onNumberToken?.()
  const numbering = values.numbering
  if (numbering) {
    const stepIndex = marker[0] === 'n' ? values.index : values.count - 1 - values.index
    const value = numbering.start + stepIndex * numbering.step
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('编号超出有效整数范围')
    return String(value).padStart(Math.max(marker.length, numbering.padding), '0')
  }
  const value = marker[0] === 'n' ? values.index + 1 : values.count - values.index
  return String(value).padStart(marker.length, '0')
}
function expandTokens(template: string, values: TokenValues, syntax: BatchRenameSyntax, matchedText?: string) {
  return template.replace(renameTokenBySyntax[syntax], token => expandRenameToken(token, values, matchedText))
}
type RegexAtom =
  | { kind: 'any' }
  | { kind: 'literal'; char: string }
  | { kind: 'predicate'; predicate: 'd' | 'w' | 's' }
  | { kind: 'unknown' }

type RegexFrame = {
  quantified: boolean
  alternation: boolean
  hasAtom: boolean
  zeroWidth: boolean
  last: { atom: RegexAtom; quantified: boolean } | null
}

function regexQuantifierEnd(pattern: string, at: number) {
  const char = pattern[at]
  if (char === '*' || char === '+' || char === '?') return at + 1
  if (char === '{') {
    const match = /^\{\d+(?:,\d*)?\}/.exec(pattern.slice(at))
    if (match) return at + match[0].length
  }
  return null
}

function regexAtomsOverlap(a: RegexAtom, b: RegexAtom) {
  if (a.kind === 'unknown' || b.kind === 'unknown' || a.kind === 'any' || b.kind === 'any') return true
  const matches = (predicate: 'd' | 'w' | 's', char: string) =>
    predicate === 'd' ? /[0-9]/.test(char) : predicate === 'w' ? /[A-Za-z0-9_]/.test(char) : /\s/.test(char)
  if (a.kind === 'literal' && b.kind === 'literal') return a.char.toLowerCase() === b.char.toLowerCase()
  if (a.kind === 'predicate' && b.kind === 'literal') return matches(a.predicate, b.char)
  if (a.kind === 'literal' && b.kind === 'predicate') return matches(b.predicate, a.char)
  if (a.kind === 'predicate' && b.kind === 'predicate') {
    const disjoint = (a.predicate === 's' && b.predicate !== 's') || (b.predicate === 's' && a.predicate !== 's')
    return !disjoint
  }
  return true
}

function pushRegexAtom(frame: RegexFrame, atom: RegexAtom, quantified: boolean) {
  if (quantified && frame.last?.quantified && regexAtomsOverlap(frame.last.atom, atom)) return false
  frame.hasAtom = true
  frame.last = { atom, quantified }
  if (quantified) frame.quantified = true
  return true
}

function readQuantifiedAtom(pattern: string, at: number) {
  const end = regexQuantifierEnd(pattern, at)
  if (end === null) return { quantified: false, next: at }
  // `a+?`, `a*?`, `a??` and `a{1,2}?` use the trailing question mark as a
  // laziness modifier rather than a second quantifier.
  return { quantified: true, next: pattern[end] === '?' ? end + 1 : end }
}

/** Fail closed on patterns that could backtrack catastrophically or that the
 * replacement syntax cannot express safely. The message never echoes the
 * pattern or the engine error text. */
export function safeRegex(pattern: string) {
  if (/\\[1-9]/.test(pattern) || /\(\?<[=!]/.test(pattern)) return false
  // Reject any quantified group that already contains a quantifier or an
  // overlapping alternation (`(a+)+`, `((a+))+`, `(a|aa)+`), and reject
  // adjacent overlapping quantified atoms at every nesting depth including
  // the top level (`a+a+`, `.*.*`, `\w+\w+`). A single linear scan tracks the
  // last atom per group so a keystroke cannot trigger exponential backtracking.
  const root: RegexFrame = { quantified: false, alternation: false, hasAtom: false, zeroWidth: false, last: null }
  const frames: RegexFrame[] = [root]
  const current = () => frames[frames.length - 1]
  let at = 0
  while (at < pattern.length) {
    const char = pattern[at]
    if (char === '\\') {
      let next = at + 1
      if (next >= pattern.length) return false
      const escaped = pattern[next]
      let atom: RegexAtom
      if (escaped === 'b' || escaped === 'B') {
        current().last = null
        at = next + 1
        continue
      }
      if ((escaped === 'p' || escaped === 'P') && pattern[next + 1] === '{') {
        const close = pattern.indexOf('}', next + 2)
        if (close < 0) return false
        next = close + 1
        atom = { kind: 'unknown' }
      } else if (escaped === 'd' || escaped === 'D' || escaped === 'w' || escaped === 'W' || escaped === 's' || escaped === 'S') {
        next += 1
        atom = escaped === 'd' || escaped === 'w' || escaped === 's'
          ? { kind: 'predicate', predicate: escaped }
          : { kind: 'unknown' }
      } else if (escaped === 'k' && pattern[next + 1] === '<') {
        // Reject named backreferences (`\k<name>`), matching numbered backreference rejection.
        return false
      } else if (escaped === 'x' && /^[0-9a-fA-F]{2}$/.test(pattern.slice(next + 1, next + 3))) {
        next += 3
        atom = { kind: 'unknown' }
      } else if (escaped === 'u' && pattern[next + 1] === '{') {
        const close = pattern.indexOf('}', next + 2)
        if (close < 0) return false
        next = close + 1
        atom = { kind: 'unknown' }
      } else if (escaped === 'u' && /^[0-9a-fA-F]{4}$/.test(pattern.slice(next + 1, next + 5))) {
        next += 5
        atom = { kind: 'unknown' }
      } else if (escaped === 'c' && next + 1 < pattern.length) {
        next += 2
        atom = { kind: 'unknown' }
      } else {
        const literal = escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped === 't' ? '\t'
          : escaped === 'f' ? '\f' : escaped === 'v' ? '\v' : escaped === '0' ? '\0' : escaped
        next += 1
        atom = { kind: 'literal', char: literal }
      }
      const quantifier = readQuantifiedAtom(pattern, next)
      if (!pushRegexAtom(current(), atom, quantifier.quantified)) return false
      at = quantifier.next
      continue
    }
    if (char === '[') {
      let close = at + 1
      if (pattern[close] === '^') close++
      if (pattern[close] === ']') close++
      let closed = false
      while (close < pattern.length) {
        const item = pattern[close]
        if (item === '\\') {
          const escaped = pattern[close + 1]
          if ((escaped === 'p' || escaped === 'P' || escaped === 'u') && pattern[close + 2] === '{') {
            const end = pattern.indexOf('}', close + 3)
            if (end < 0) return false
            close = end + 1
          } else {
            close += 2
          }
        } else if (item === ']') {
          close += 1
          closed = true
          break
        } else {
          close += 1
        }
      }
      if (!closed) return false
      const quantifier = readQuantifiedAtom(pattern, close)
      if (!pushRegexAtom(current(), { kind: 'unknown' }, quantifier.quantified)) return false
      at = quantifier.next
      continue
    }
    if (char === '(') {
      let next = at + 1
      let zeroWidth = false
      if (pattern[next] === '?') {
        if (pattern[next + 1] === '<') {
          const close = pattern.indexOf('>', next + 2)
          if (close < 0) return false
          next = close + 1
        } else {
          if (pattern[next + 1] === '=' || pattern[next + 1] === '!') zeroWidth = true
          next += 2
        }
      }
      if (next > pattern.length) return false
      frames.push({ quantified: false, alternation: false, hasAtom: false, zeroWidth, last: null })
      at = next
      continue
    }
    if (char === ')') {
      if (frames.length === 1) return false
      const frame = frames.pop()
      if (!frame) return false
      const quantifier = readQuantifiedAtom(pattern, at + 1)
      if (quantifier.quantified && (frame.quantified || frame.alternation || frame.zeroWidth || !frame.hasAtom)) return false
      const parent = frames[frames.length - 1]
      // An empty group `(?:)` or zero-width lookahead `(?=a)` must not wipe out
      // `parent.last`, otherwise `a+(?:)a+` bypasses adjacent quantifier checks.
      if (!frame.zeroWidth && frame.hasAtom) {
        if (!pushRegexAtom(parent, { kind: 'unknown' }, quantifier.quantified || frame.quantified)) return false
        // A nested group marks its parent as already complex, preserving the
        // original rejection of `((a+))+` at any nesting depth.
        parent.quantified = true
      } else if (frame.quantified) {
        parent.quantified = true
      }
      at = quantifier.next
      continue
    }
    if (char === '|') {
      current().alternation = true
      current().last = null
      at += 1
      continue
    }
    if (char === '^' || char === '$') {
      current().last = null
      at += 1
      continue
    }
    if (char === '*' || char === '+' || char === '?') return false
    if (char === '{' && regexQuantifierEnd(pattern, at) !== null) return false
    const quantifier = readQuantifiedAtom(pattern, at + 1)
    const atom: RegexAtom = char === '.' ? { kind: 'any' } : { kind: 'literal', char }
    if (!pushRegexAtom(current(), atom, quantifier.quantified)) return false
    at = quantifier.next
  }
  return frames.length === 1
}
/** Escape a literal string for verbatim matching inside a RegExp. */
function escapeRegExpLiteral(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}
function replaceLiteral(source: string, find: string, replaceTemplate: string, matchCase: boolean, values: TokenValues, syntax: BatchRenameSyntax) {
  // Case-insensitive matching must not index into a lowercased copy: folding
  // can expand a code point (notably U+0130 İ -> i + U+0307), shifting every
  // later UTF-16 index. A Unicode-aware literal regex reports match.index and
  // match[0] in the ORIGINAL string, so slices and $& tokens stay aligned.
  if (!matchCase) {
    const re = new RegExp(escapeRegExpLiteral(find), 'giu')
    let result = '', cursor = 0, match: RegExpExecArray | null
    while ((match = re.exec(source))) {
      result += source.slice(cursor, match.index) + expandTokens(replaceTemplate, values, syntax, match[0])
      cursor = match.index + match[0].length
    }
    return result + source.slice(cursor)
  }
  let result = '', at = 0
  for (;;) {
    const index = source.indexOf(find, at)
    if (index < 0) return result + source.slice(at)
    const matched = source.slice(index, index + find.length)
    result += source.slice(at, index) + expandTokens(replaceTemplate, values, syntax, matched)
    at = index + find.length
  }
}
function replaceRegex(source: string, pattern: RegExp, replaceTemplate: string, values: TokenValues, syntax: BatchRenameSyntax) {
  const re = new RegExp(pattern.source, pattern.flags)
  let result = '', cursor = 0, lastNonEmptyEnd = -1
  for (;;) {
    const match = re.exec(source)
    if (!match) break
    const matched = match[0]
    const index = match.index
    // Prevent empty-capable patterns like `.*` from matching a second empty
    // span at the immediate end of a non-empty match.
    if (matched.length === 0 && index === lastNonEmptyEnd) {
      if (re.lastIndex >= source.length) break
      const step = source.codePointAt(re.lastIndex)! > 0xffff ? 2 : 1
      re.lastIndex += step
      continue
    }
    result += source.slice(cursor, index)
    result += replaceTemplate.replace(regexReplaceTokenBySyntax[syntax], token => {
      if (token === '$$') return '$'
      if (token === '$&') return matched
      if (token === '$`') return source.slice(0, index)
      if (token === "$'") return source.slice(index + matched.length)
      if (/^\$\d{1,2}$/.test(token)) {
        const group = Number(token.slice(1))
        if (group >= 1 && group < match.length) return match[group] ?? ''
        if (token.length === 3) {
          const first = Number(token[1])
          if (first >= 1 && first < match.length) return (match[first] ?? '') + token[2]
        }
        return token
      }
      return expandRenameToken(token, values, matched)
    })
    cursor = index + matched.length
    if (matched.length > 0) {
      lastNonEmptyEnd = cursor
    } else {
      if (re.lastIndex >= source.length) break
      const step = source.codePointAt(re.lastIndex)! > 0xffff ? 2 : 1
      re.lastIndex += step
    }
  }
  return result + source.slice(cursor)
}
function parentName(document: DesignDocument, pageId: string, parentId: string | undefined) {
  const parent = parentId ? document.nodes[parentId] : undefined
  if (parent) return parent.name
  const page = document.pages.find(candidate => candidate.id === (parentId ?? pageId))
  return page?.name ?? document.name
}

/** Stable front-to-back layer-panel order, independent of selection click order.
 * Only explicitly selected names are planned; parent selection never expands. */
export function planBatchRename(document: DesignDocument, pageId: string, selected: readonly string[], options: BatchRenameOptions): BatchRenamePlan {
  let ordered = targets(document, pageId, selected)
  const filter = options.filter === undefined ? '' : text(options.filter, '过滤')
  const filterKey = filter.trim().toLocaleLowerCase()
  if (filterKey) ordered = ordered.filter(id => document.nodes[id].name.toLocaleLowerCase().includes(filterKey))
  if (options.order !== undefined) {
    if (options.order.length !== ordered.length || new Set(options.order).size !== ordered.length ||
        options.order.some(id => !ordered.includes(id))) throw new Error('重命名顺序无效，请重新打开')
    ordered = [...options.order]
  }
  if (options.reverseOrder === true || options.reverse === true) ordered = [...ordered].reverse()
  const renameTo = text(options.renameTo ?? '', '重命名模板')
  const prefix = text(options.prefix ?? '', '前缀'), suffix = text(options.suffix ?? '', '后缀')
  const find = text(options.find ?? '', '查找文字'), replace = options.replace === undefined ? '' : text(options.replace, '替换文字'), numbering = options.numbering
  const matchCase = options.matchCase !== false, useRegex = options.useRegex === true
  const syntax: BatchRenameSyntax = options.tokenSyntax === 'figma' || options.tokenSyntax === 'sketch' ? options.tokenSyntax : 'both'
  const requestedCase = options.caseTransform ?? options.caseConversion
  const caseMode = requestedCase === undefined || requestedCase === 'original' ? undefined
    : requestedCase === 'uppercase' || requestedCase === 'upper' ? 'u'
      : requestedCase === 'lowercase' || requestedCase === 'lower' ? 'l' : 't'
  const alphabeticalRaw = options.alphabetical
  const alphabetical = alphabeticalRaw === true ? { direction: 'asc' as const, uppercase: true, position: 'suffix' as const, separator: ' ' }
    : alphabeticalRaw && typeof alphabeticalRaw === 'object'
      ? {
        direction: alphabeticalRaw.direction === 'desc' ? 'desc' as const : alphabeticalRaw.direction === 'asc' || alphabeticalRaw.direction === undefined ? 'asc' as const : (() => { throw new Error('字母序列参数无效') })(),
        uppercase: alphabeticalRaw.uppercase ?? alphabeticalRaw.case !== 'lower',
        position: alphabeticalRaw.position === 'prefix' ? 'prefix' as const : alphabeticalRaw.position === 'suffix' || alphabeticalRaw.position === undefined ? 'suffix' as const : (() => { throw new Error('字母序列参数无效') })(),
        separator: alphabeticalRaw.separator === undefined ? ' ' : text(alphabeticalRaw.separator, '序列分隔符'),
      }
      : undefined
  if (!find && replace) throw new Error('请填写要替换的查找文字')
  if (numbering && (!Number.isSafeInteger(numbering.start) || numbering.start < 0 || !Number.isSafeInteger(numbering.step) || !numbering.step ||
    !Number.isInteger(numbering.padding) || numbering.padding < 0 || numbering.padding > 12 || !['prefix', 'suffix'].includes(numbering.position))) throw new Error('编号参数无效')
  if (numbering) text(numbering.separator, '编号分隔符')
  let pattern: RegExp | undefined
  if (find && useRegex) {
    try {
      pattern = new RegExp(find, matchCase ? 'gu' : 'giu')
    } catch {
      try { pattern = new RegExp(find, matchCase ? 'g' : 'gi') } catch { throw new Error('正则表达式无效，请检查语法') }
    }
    if (!safeRegex(find)) throw new Error('正则表达式超出安全复杂度，请简化后重试')
  }
  const parents = allParents(document)
  const entries = ordered.map((id, index) => {
    const node = document.nodes[id]
    const from = node.name
    // A group's authored width/height can lag its children after edits.
    const box = node.kind === 'group' ? selectionLocalBounds(document, id) : node
    let usedNumberToken = false, usedAlphabetToken = false
    const rawValues: TokenValues = {
      name: from, index, count: ordered.length, width: box.width, height: box.height,
      parent: parentName(document, pageId, parents.get(id)),
      numbering, alphabeticalDirection: alphabetical?.direction,
      onNumberToken: () => { usedNumberToken = true },
      onAlphabetToken: () => { usedAlphabetToken = true },
    }
    const replaced = !find ? from : pattern ? replaceRegex(from, pattern, replace, rawValues, syntax) : replaceLiteral(from, find, replace, matchCase, rawValues, syntax)
    const values: TokenValues = replaced === from ? rawValues : { ...rawValues, name: replaced }
    const base = renameTo ? expandTokens(renameTo, values, syntax) : replaced
    let to = expandTokens(prefix, values, syntax) + base + expandTokens(suffix, values, syntax)
    if (numbering && !usedNumberToken) {
      const value = numbering.start + index * numbering.step
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('编号超出有效整数范围')
      const serial = String(value).padStart(numbering.padding, '0')
      to = numbering.position === 'prefix' ? serial + numbering.separator + to : to + numbering.separator + serial
    }
    if (alphabetical && !usedAlphabetToken) {
      const serial = alphabeticText(alphabetical.direction === 'desc' ? ordered.length - 1 - index : index, alphabetical.uppercase)
      to = alphabetical.position === 'prefix' ? serial + alphabetical.separator + to : to + alphabetical.separator + serial
    }
    if (caseMode) to = caseText(to, caseMode)
    return Object.freeze({ id, from, to: name(to) })
  })
  return Object.freeze({ pageId, entries: Object.freeze(entries) })
}

/** Validate the complete plan before touching a draft. The same plan can be
 * used by Editor commands or an automation transaction without a second model. */
export function applyBatchRename(document: DesignDocument, plan: BatchRenamePlan) {
  const ordered = targets(document, plan.pageId, plan.entries.map(entry => entry.id))
  if (ordered.length !== plan.entries.length || new Set(plan.entries.map(entry => entry.id)).size !== plan.entries.length)
    throw new Error('重命名预览已过期，请重新打开')
  const available = new Set(ordered)
  for (const entry of plan.entries) {
    if (!available.delete(entry.id) || document.nodes[entry.id].name !== entry.from) throw new Error('重命名预览已过期，请重新打开')
    name(entry.to)
  }
  const parents = allParents(document)
  for (const entry of plan.entries) {
    document.nodes[entry.id].name = entry.to
    syncVariantPropertiesFromName(document, entry.id, parents)
  }
}
