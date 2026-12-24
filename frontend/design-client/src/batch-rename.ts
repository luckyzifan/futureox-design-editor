import { allParents } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { layerTreeRows } from './layer-tree'
import type { DesignDocument } from './model'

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
    for (let at: string | undefined = id; at && document.nodes[at]; at = parents.get(at)) {
      const n = document.nodes[at]
      // Locking prevents canvas edits, not a names-only rename. Figma and the
      // single-layer rename command both rename locked layers.
      if (n.instanceOrigin || (at !== id && n.instance)) throw new Error('实例内部图层由主组件继承，请先分离实例再批量重命名')
    }
  }
  return ordered
}
/** Sketch (%*, %n, %N, %w, %h, %p) and Figma ($&, $n, $N, $W, $H) rename tokens:
 * %* / $& current name, %n.. / $n.. ascending number padded to the marker width,
 * %N.. / $N.. descending number, %w/%h / $W/$H layer size, %p parent or page name. */
const renameToken = /%(?:\*|n+|N+|[whpWRH])|\$(?:&|n+|N+|[WH])/g
const regexReplaceToken = /\$(?:\$|&|`|'|\d{1,2}|n+|N+|[WH])|%(?:\*|n+|N+|[whpWRH])/g
type TokenValues = {
  name: string
  index: number
  count: number
  width: number
  height: number
  parent: string
  numbering?: BatchRenameOptions['numbering']
  onNumberToken?: () => void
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
function expandRenameToken(token: string, values: TokenValues, matchedText?: string) {
  if (token === '%*') return values.name
  if (token === '$&') return matchedText ?? values.name
  if (token === '%w' || token === '%W' || token === '$W') return numberText(values.width)
  if (token === '%h' || token === '%H' || token === '$H') return numberText(values.height)
  if (token === '%R') return randomToken(values)
  if (token === '%p') return values.parent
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
function expandTokens(template: string, values: TokenValues, matchedText?: string) {
  return template.replace(renameToken, token => expandRenameToken(token, values, matchedText))
}
/** Fail closed on patterns that could backtrack catastrophically or that the
 * replacement syntax cannot express safely. The message never echoes the
 * pattern or the engine error text. */
export function safeRegex(pattern: string) {
  if (/\\[1-9]/.test(pattern) || /\(\?<[=!]/.test(pattern)) return false
  // Reject any group that already contains a quantifier and is quantified
  // again, at any nesting depth. A flat regex could not see `((a+))+` or an
  // overlapping alternation such as `(a|aa)+`, both of which backtrack
  // exponentially on a long layer name.
  const groups: { quantified: boolean; alternation: boolean }[] = []
  let inClass = false
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at]
    if (char === '\\') {
      if ((pattern[at + 1] === 'p' || pattern[at + 1] === 'P') && pattern[at + 2] === '{') {
        at += 3
        while (at < pattern.length && pattern[at] !== '}') at++
      } else {
        at++
      }
      continue
    }
    if (inClass) { if (char === ']') inClass = false; continue }
    if (char === '[') { inClass = true; continue }
    if (char === '(') {
      if (pattern[at + 1] === '?') at++
      groups.push({ quantified: false, alternation: false })
      continue
    }
    if (char === ')') {
      const group = groups.pop()
      if (!group) return false
      const next = pattern[at + 1]
      const quantified = next === '*' || next === '+' || next === '{'
      if (quantified && (group.quantified || group.alternation)) return false
      if (quantified) {
        at++
        if (pattern[at] === '{') { while (at < pattern.length && pattern[at] !== '}') at++ }
      }
      if (groups.length) groups[groups.length - 1].quantified = true
      continue
    }
    if (char === '|' && groups.length) groups[groups.length - 1].alternation = true
    if ((char === '*' || char === '+' || char === '{') && groups.length) {
      groups[groups.length - 1].quantified = true
    }
  }
  return groups.length === 0
}
/** Escape a literal string for verbatim matching inside a RegExp. */
function escapeRegExpLiteral(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}
function replaceLiteral(source: string, find: string, replaceTemplate: string, matchCase: boolean, values: TokenValues) {
  // Case-insensitive matching must not index into a lowercased copy: folding
  // can expand a code point (notably U+0130 İ -> i + U+0307), shifting every
  // later UTF-16 index. A Unicode-aware literal regex reports match.index and
  // match[0] in the ORIGINAL string, so slices and $& tokens stay aligned.
  if (!matchCase) {
    const re = new RegExp(escapeRegExpLiteral(find), 'giu')
    let result = '', cursor = 0, match: RegExpExecArray | null
    while ((match = re.exec(source))) {
      result += source.slice(cursor, match.index) + expandTokens(replaceTemplate, values, match[0])
      cursor = match.index + match[0].length
    }
    return result + source.slice(cursor)
  }
  let result = '', at = 0
  for (;;) {
    const index = source.indexOf(find, at)
    if (index < 0) return result + source.slice(at)
    const matched = source.slice(index, index + find.length)
    result += source.slice(at, index) + expandTokens(replaceTemplate, values, matched)
    at = index + find.length
  }
}
function replaceRegex(source: string, pattern: RegExp, replaceTemplate: string, values: TokenValues) {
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
    result += replaceTemplate.replace(regexReplaceToken, token => {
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
  const ordered = targets(document, pageId, selected)
  const renameTo = text(options.renameTo ?? '', '重命名模板')
  const prefix = text(options.prefix ?? '', '前缀'), suffix = text(options.suffix ?? '', '后缀')
  const find = text(options.find ?? '', '查找文字'), replace = options.replace === undefined ? '' : text(options.replace, '替换文字'), numbering = options.numbering
  const matchCase = options.matchCase !== false, useRegex = options.useRegex === true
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
    let usedNumberToken = false
    const rawValues: TokenValues = {
      name: from, index, count: ordered.length, width: box.width, height: box.height,
      parent: parentName(document, pageId, parents.get(id)),
      numbering,
      onNumberToken: () => { usedNumberToken = true },
    }
    const replaced = !find ? from : pattern ? replaceRegex(from, pattern, replace, rawValues) : replaceLiteral(from, find, replace, matchCase, rawValues)
    const values: TokenValues = replaced === from ? rawValues : { ...rawValues, name: replaced }
    const base = renameTo ? expandTokens(renameTo, values) : replaced
    let to = expandTokens(prefix, values) + base + expandTokens(suffix, values)
    if (numbering && !usedNumberToken) {
      const value = numbering.start + index * numbering.step
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('编号超出有效整数范围')
      const serial = String(value).padStart(numbering.padding, '0')
      to = numbering.position === 'prefix' ? serial + numbering.separator + to : to + numbering.separator + serial
    }
    return Object.freeze({ id, from, to: name(to) })
  })
  return Object.freeze({ pageId, entries: Object.freeze(entries) })
}

/** Validate the complete plan before touching a draft. The same plan can be
 * used by Editor commands or an automation transaction without a second model. */
export function applyBatchRename(document: DesignDocument, plan: BatchRenamePlan) {
  const ordered = targets(document, plan.pageId, plan.entries.map(entry => entry.id))
  for (const [index, entry] of plan.entries.entries()) {
    if (ordered[index] !== entry.id || document.nodes[entry.id].name !== entry.from) throw new Error('重命名预览已过期，请重新打开')
    name(entry.to)
  }
  for (const entry of plan.entries) document.nodes[entry.id].name = entry.to
}
