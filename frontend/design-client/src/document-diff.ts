import type { DesignDocument } from './model'

export type ChangeKind = 'add' | 'delete' | 'move' | 'style' | 'text' | 'property'
export type DocumentChange = { id: string; name: string; kind: ChangeKind; field: string; before?: string; after?: string }
export const changeLabels: Record<ChangeKind, string> = { add: '新增', delete: '删除', move: '移动 / 排序', style: '样式', text: '文本', property: '属性' }
const styleFields = new Set(['fills', 'strokes', 'effects', 'opacity', 'blend', 'radii', 'smoothing', 'fontSize', 'textStyle', 'textRuns', 'styleRefs', 'visible'])
const moveFields = new Set(['transform', 'width', 'height', 'layout', 'sizing', 'constraints'])
const labels: Record<string, string> = { name: '名称', text: '文本内容', transform: '位置 / 变换', width: '宽度', height: '高度', fills: '填充', strokes: '描边', effects: '效果', opacity: '不透明度', fontSize: '字号', textStyle: '文字样式', children: '子图层顺序', parent: '所属容器 / 顺序' }
// Compare real values but never serialize asset payloads into the readable report.
// Key order is immaterial: common same-order objects skip the membership probe,
// and different-order objects fall back to an order-independent check.
const equal = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>
  const keys = Object.keys(aa), other = Object.keys(bb)
  const length = keys.length
  if (length !== other.length) return false
  let ordered = true
  for (let i = 0; i < length; i++) if (keys[i] !== other[i]) { ordered = false; break }
  if (ordered) {
    for (let i = 0; i < length; i++) {
      const key = keys[i], av = aa[key], bv = bb[key]
      if (av === bv) continue
      if (!av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equal(av, bv)) return false
    }
    return true
  }
  for (let i = 0; i < length; i++) {
    const key = keys[i]
    if (!Object.hasOwn(bb, key)) return false
    const av = aa[key], bv = bb[key]
    if (av === bv) continue
    if (!av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equal(av, bv)) return false
  }
  return true
}
function summary(value: unknown, field = ''): string {
  if (value === undefined) return '未设置'
  if (/(^|\.)(image|data|bytes|fonts)(\.|$)/i.test(field)) return '[资源内容已省略]'
  if (typeof value === 'string') return /^data:|^[A-Za-z0-9+/]{128}/.test(value) ? '[资源内容]' : value.length > 120 ? `${value.slice(0, 120)}…` : value
  if (value === null || typeof value !== 'object') return String(value)
  if (Array.isArray(value)) return value.every(v => typeof v === 'number') ? value.join(', ') : `${value.length} 项`
  return '已设置'
}
function changedFields(a: unknown, b: unknown, path: string, depth = 0): { path: string; before: string; after: string }[] {
  if (equal(a, b)) return []
  if (depth < 5 && a && b && typeof a === 'object' && typeof b === 'object' && !/(^|\.)(image|data|bytes|fonts)(\.|$)/i.test(path)) {
    const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>
    const keys = [...new Set([...Object.keys(aa), ...Object.keys(bb)])].sort()
    if (keys.length <= 100) return keys.flatMap(key => changedFields(aa[key], bb[key], `${path}.${key}`, depth + 1))
  }
  return [{ path, before: summary(a, path), after: summary(b, path) }]
}

// Keep parent links as id/index pairs so an unchanged node comparison never
// allocates a display label; labels are built only for reported changes.
type ParentIndex = { parentIds: Map<string, string>; positions: Map<string, number> }
function parents(document: DesignDocument): ParentIndex {
  const parentIds = new Map<string, string>(), positions = new Map<string, number>()
  const record = (parent: { id: string; children: string[] }) => {
    const children = parent.children
    for (let index = 0; index < children.length; index++) {
      const id = children[index]
      parentIds.set(id, parent.id)
      positions.set(id, index)
    }
  }
  for (let i = 0; i < document.pages.length; i++) record(document.pages[i])
  const nodes = document.nodes
  for (const id in nodes) if (Object.hasOwn(nodes, id)) record(nodes[id])
  return { parentIds, positions }
}
function parentLabel(parents: ParentIndex, id: string) {
  const parent = parents.parentIds.get(id)
  return parent === undefined ? undefined : `${parent} · ${parents.positions.get(id)! + 1}`
}
const nodeKeyExcluded = (key: string) => key === 'id' || key === 'children' || key === 'parent'
/** Idempotent node check: compares the same fields as compare() without
 * sorting a union of keys or copying unchanged node records. */
function sameNode(
  a: Record<string, unknown>, b: Record<string, unknown>,
  oldParents: ParentIndex, newParents: ParentIndex, id: string,
) {
  if (oldParents.parentIds.get(id) !== newParents.parentIds.get(id) ||
      oldParents.positions.get(id) !== newParents.positions.get(id)) return false
  const left = Object.keys(a), right = Object.keys(b), length = left.length
  if (length === right.length) {
    let ordered = true
    for (let i = 0; i < length; i++) if (left[i] !== right[i]) { ordered = false; break }
    if (ordered) {
      for (let i = 0; i < length; i++) {
        const key = left[i]
        if (nodeKeyExcluded(key)) continue
        const av = a[key], bv = b[key]
        if (av === bv) continue
        if (!av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equal(av, bv)) return false
      }
      return true
    }
  }
  for (let i = 0; i < length; i++) {
    const key = left[i]
    if (nodeKeyExcluded(key)) continue
    const av = a[key], bv = b[key]
    if (av === bv) continue
    if (!Object.hasOwn(b, key) || !av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equal(av, bv)) return false
  }
  const rightLength = right.length
  for (let i = 0; i < rightLength; i++) {
    const key = right[i]
    if (!nodeKeyExcluded(key) && !Object.hasOwn(a, key) && b[key] !== undefined) return false
  }
  return true
}
function sortedNodeIds(before: DesignDocument['nodes'], after: DesignDocument['nodes']) {
  const left = Object.keys(before), right = Object.keys(after)
  if (left.length === right.length) {
    let sameKeys = true
    for (let i = 0; i < left.length; i++) if (!Object.hasOwn(after, left[i])) { sameKeys = false; break }
    if (sameKeys) return left.sort()
  }
  return [...new Set([...left, ...right])].sort()
}
/** Stable IDs, not names or object insertion order, identify nodes across snapshots. */
function compare(changes: DocumentChange[], id: string, name: string, a: Record<string, unknown>, b: Record<string, unknown>, excluded: string[] = []) {
  for (const field of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (excluded.includes(field) || equal(a[field], b[field])) continue
    for (const change of changedFields(a[field], b[field], field))
      changes.push({ id, name, kind: field === 'text' ? 'text' : moveFields.has(field) || field === 'parent' || field === 'children' ? 'move' : styleFields.has(field) ? 'style' : 'property', field: change.path.replace(field, labels[field] || field), before: change.before, after: change.after })
  }
}

/** Compare only the authored properties of a complete node selection.
 * Parent locations require the full scene and remain in diffDocuments. */
export function diffSelectedNodes(before: Readonly<DesignDocument['nodes']>, after: Readonly<DesignDocument['nodes']>) {
  const changes: DocumentChange[] = []
  for (const id of sortedNodeIds(before, after)) {
    const a = before[id], b = after[id]
    if (!a || !b) throw Error('Incomplete history selection')
    compare(changes, id, b.name, { ...a }, { ...b }, ['id'])
  }
  return changes
}

export function diffDocuments(before: DesignDocument, after: DesignDocument): DocumentChange[] {
  const changes: DocumentChange[] = [], oldParents = parents(before), newParents = parents(after)
  for (const id of sortedNodeIds(before.nodes, after.nodes)) {
    const a = before.nodes[id], b = after.nodes[id]
    if (!a || !b) { changes.push({ id, name: (b || a).name, kind: b ? 'add' : 'delete', field: '图层' }); continue }
    if (sameNode(a as unknown as Record<string, unknown>, b as unknown as Record<string, unknown>, oldParents, newParents, id)) continue
    compare(changes, id, b.name, { ...a, parent: parentLabel(oldParents, id) }, { ...b, parent: parentLabel(newParents, id) }, ['id', 'children'])
  }
  const oldPages = new Map(before.pages.map(p => [p.id, p])), newPages = new Map(after.pages.map(p => [p.id, p]))
  for (const id of new Set([...oldPages.keys(), ...newPages.keys()])) {
    const a = oldPages.get(id), b = newPages.get(id)
    if (!a || !b) changes.push({ id, name: (b || a)!.name, kind: b ? 'add' : 'delete', field: '页面' })
    else compare(changes, id, b.name, a, b, ['id', 'children'])
  }
  compare(changes, after.id, '文档', before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, ['id', 'nodes', 'pages', 'fonts'])
  if (!equal(before.pages.map(p => p.id), after.pages.map(p => p.id))) changes.push({ id: after.id, name: '文档', kind: 'move', field: '页面顺序' })
  if (!equal(before.fonts, after.fonts)) changes.push({ id: after.id, name: '文档', kind: 'style', field: '字体资源', before: `${Object.keys(before.fonts || {}).length} 项`, after: `${Object.keys(after.fonts || {}).length} 项` })
  return changes
}
