import { allParents } from './geometry'
import { layerTreeRows } from './layer-tree'
import type { DesignDocument } from './model'

export type BatchRenameOptions = {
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
      if (n.locked) throw new Error('选区包含锁定图层或锁定父级，请先解锁')
      if (n.instanceOrigin || (at !== id && n.instance)) throw new Error('实例内部图层由主组件继承，请先分离实例再批量重命名')
    }
  }
  return ordered
}
/** Sketch rename tokens use one percent sign and a bounded marker:
 * %* current name, %n.. ascending number padded to the marker width,
 * %N.. descending number, %w/%h layer size, %p parent or page name. */
const renameToken = /%(?:\*|n+|N+|[whp])/g
type TokenValues = { name: string; index: number; count: number; width: number; height: number; parent: string }
function numberText(value: number) {
  if (!Number.isFinite(value)) return '0'
  return String(Math.round(value * 1e6) / 1e6)
}
function expandTokens(template: string, values: TokenValues) {
  return template.replace(renameToken, token => {
    if (token === '%*') return values.name
    if (token === '%w') return numberText(values.width)
    if (token === '%h') return numberText(values.height)
    if (token === '%p') return values.parent
    const marker = token.slice(1)
    const value = marker[0] === 'n' ? values.index + 1 : values.count - values.index
    return String(value).padStart(marker.length, '0')
  })
}
/** Fail closed on patterns that could backtrack catastrophically or that the
 * replacement syntax cannot express safely. The message never echoes the
 * pattern or the engine error text. */
function safeRegex(pattern: string) {
  if (/\\[1-9]/.test(pattern) || /\(\?<[=!]/.test(pattern)) return false
  // A quantified group whose body already quantifies can grow without bound.
  if (/\((?:\?:)?[^()]*[*+{][^()]*\)\s*[*+{]/.test(pattern)) return false
  return true
}
function replaceLiteral(source: string, find: string, replaceWith: string, matchCase: boolean) {
  if (matchCase) return source.split(find).join(replaceWith)
  const lowered = source.toLowerCase(), target = find.toLowerCase()
  let result = '', at = 0
  for (;;) {
    const index = lowered.indexOf(target, at)
    if (index < 0) return result + source.slice(at)
    result += source.slice(at, index) + replaceWith
    at = index + target.length
  }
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
  const prefix = text(options.prefix ?? '', '前缀'), suffix = text(options.suffix ?? '', '后缀')
  const find = text(options.find ?? '', '查找文字'), replace = options.replace === undefined ? '' : text(options.replace, '替换文字'), numbering = options.numbering
  const matchCase = options.matchCase !== false, useRegex = options.useRegex === true
  if (!find && replace) throw new Error('请填写要替换的查找文字')
  if (numbering && (!Number.isSafeInteger(numbering.start) || numbering.start < 0 || !Number.isSafeInteger(numbering.step) || !numbering.step ||
    !Number.isInteger(numbering.padding) || numbering.padding < 0 || numbering.padding > 12 || !['prefix', 'suffix'].includes(numbering.position))) throw new Error('编号参数无效')
  if (numbering) text(numbering.separator, '编号分隔符')
  let pattern: RegExp | undefined
  if (find && useRegex) {
    if (!safeRegex(find)) throw new Error('正则表达式超出安全复杂度，请简化后重试')
    try { pattern = new RegExp(find, matchCase ? 'g' : 'gi') } catch { throw new Error('正则表达式无效，请检查语法') }
  }
  const parents = allParents(document)
  const entries = ordered.map((id, index) => {
    const node = document.nodes[id]
    const from = node.name
    const base = !find ? from : pattern ? from.replace(pattern, replace) : replaceLiteral(from, find, replace, matchCase)
    const values: TokenValues = {
      name: from, index, count: ordered.length, width: node.width, height: node.height,
      parent: parentName(document, pageId, parents.get(id)),
    }
    let to = expandTokens(prefix, values) + base + expandTokens(suffix, values)
    if (numbering) {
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
