import { interfacePreference, type InterfaceLocale } from './interface-preference'
import type { DesignDocument } from './model'

export type ChangeKind = 'add' | 'delete' | 'move' | 'style' | 'text' | 'property'
export type DocumentChange = { id: string; name: string; kind: ChangeKind; field: string; before?: string; after?: string }

type DiffCopy = {
  changeLabels: Record<ChangeKind, string>
  labels: Record<string, string>
  transformRotation: string
  transformScaleX: string
  transformScaleY: string
  transformFlip: string
  transformSkew: string
  flipNone: string
  flipHorizontal: string
  flipVertical: string
  unset: string
  set: string
  resourceOmitted: string
  resourceContent: string
  items: (count: number) => string
  layer: string
  page: string
  document: string
  pageOrder: string
  fontAssets: string
}

const DIFF_COPY: Record<InterfaceLocale, DiffCopy> = {
  'zh-CN': {
    changeLabels: { add: '新增', delete: '删除', move: '移动 / 排序', style: '样式', text: '文本', property: '属性' },
    labels: {
      name: '名称', text: '文本内容', transform: '位置 / 变换', width: '宽度', height: '高度', fills: '填充', strokes: '描边', effects: '效果',
      opacity: '不透明度', fontSize: '字号', textStyle: '文字样式', children: '子图层顺序', parent: '所属容器 / 顺序',
      designSystem: '设计系统', variables: '变量', styles: '样式', collections: '集合', activeModes: '启用模式', values: '值', value: '值',
      modes: '模式', defaultMode: '默认模式', kind: '类型', description: '说明', collection: '集合', alias: '别名', bindings: '绑定',
      styleRefs: '样式引用', overrides: '覆盖', extendsCollectionId: '继承集合', nodeMap: '图层映射', componentIds: '组件',
      codeSyntax: '代码语法', scopes: '作用域', libraries: '组件库', order: '顺序',
    },
    transformRotation: '旋转',
    transformScaleX: '缩放.X',
    transformScaleY: '缩放.Y',
    transformFlip: '翻转',
    transformSkew: '错切',
    flipNone: '无',
    flipHorizontal: '水平',
    flipVertical: '垂直',
    unset: '未设置',
    set: '已设置',
    resourceOmitted: '[资源内容已省略]',
    resourceContent: '[资源内容]',
    items: count => `${count} 项`,
    layer: '图层',
    page: '页面',
    document: '文档',
    pageOrder: '页面顺序',
    fontAssets: '字体资源',
  },
  en: {
    changeLabels: { add: 'Added', delete: 'Deleted', move: 'Moved / Reordered', style: 'Style', text: 'Text', property: 'Property' },
    labels: {
      name: 'Name', text: 'Text', transform: 'Position / Transform', width: 'Width', height: 'Height', fills: 'Fills', strokes: 'Strokes', effects: 'Effects',
      opacity: 'Opacity', fontSize: 'Font size', textStyle: 'Text style', children: 'Child order', parent: 'Parent / Order',
      designSystem: 'Design system', variables: 'Variables', styles: 'Styles', collections: 'Collections', activeModes: 'Active modes', values: 'Values', value: 'Value',
      modes: 'Modes', defaultMode: 'Default mode', kind: 'Kind', description: 'Description', collection: 'Collection', alias: 'Alias', bindings: 'Bindings',
      styleRefs: 'Style refs', overrides: 'Overrides', extendsCollectionId: 'Extends collection', nodeMap: 'Node map', componentIds: 'Components',
      codeSyntax: 'Code syntax', scopes: 'Scopes', libraries: 'Libraries', order: 'Order',
    },
    transformRotation: 'Rotation',
    transformScaleX: 'Scale.X',
    transformScaleY: 'Scale.Y',
    transformFlip: 'Flip',
    transformSkew: 'Skew',
    flipNone: 'None',
    flipHorizontal: 'Horizontal',
    flipVertical: 'Vertical',
    unset: 'Unset',
    set: 'Set',
    resourceOmitted: '[Resource omitted]',
    resourceContent: '[Resource]',
    items: count => `${count} ${count === 1 ? 'item' : 'items'}`,
    layer: 'Layer',
    page: 'Page',
    document: 'Document',
    pageOrder: 'Page order',
    fontAssets: 'Font assets',
  },
}

export const changeLabels: Record<ChangeKind, string> = DIFF_COPY['zh-CN'].changeLabels

export function diffChangeLabels(locale: InterfaceLocale = interfacePreference.getSnapshot().locale): Record<ChangeKind, string> {
  return DIFF_COPY[locale].changeLabels
}

const styleFields = new Set(['fills', 'strokes', 'effects', 'opacity', 'blend', 'radii', 'smoothing', 'fontSize', 'textStyle', 'textRuns', 'styleRefs', 'visible'])
const moveFields = new Set(['transform', 'width', 'height', 'layout', 'sizing', 'constraints'])
const RESOURCE_FIELD = /^(image|data|bytes|fonts)$/i
const INTERNAL_KEYS = new Set(['id'])
const MAX_DEPTH = 10
const MAX_EQUAL_DEPTH = 64
const MAX_PLAIN_KEYS = 100
const MAX_SUMMARY_LENGTH = 120
type SemanticMap = 'variable' | 'style' | 'collection' | 'library' | 'activeMode' | undefined
type NameContext = {
  variables: Map<string, string>
  styles: Map<string, string>
  collections: Map<string, string>
  libraries: Map<string, string>
  nodes: Map<string, string>
  pages: Map<string, string>
}
const emptyNames = (): NameContext => ({
  variables: new Map(), styles: new Map(), collections: new Map(), libraries: new Map(), nodes: new Map(), pages: new Map(),
})
function recordNames(map: Map<string, string>, catalog: unknown) {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return
  const entries = catalog as Record<string, unknown>
  for (const id in entries) {
    if (!Object.hasOwn(entries, id)) continue
    const value = entries[id]
    if (!value || typeof value !== 'object') continue
    const name = (value as { name?: unknown }).name
    if (typeof name === 'string' && name.trim()) map.set(id, name.trim())
  }
}
function collectNames(document: DesignDocument): NameContext {
  const names = emptyNames()
  for (const page of document.pages) {
    if (typeof page.name === 'string' && page.name.trim()) names.pages.set(page.id, page.name.trim())
  }
  recordNames(names.nodes, document.nodes)
  const system = document.designSystem
  if (system) {
    recordNames(names.variables, system.variables)
    recordNames(names.styles, system.styles)
    recordNames(names.collections, system.collections)
    recordNames(names.libraries, system.libraries)
  }
  return names
}
function mergeNames(...contexts: NameContext[]): NameContext {
  const merged = emptyNames()
  for (const context of contexts) {
    for (const key of Object.keys(merged) as (keyof NameContext)[]) {
      for (const [id, name] of context[key]) if (!merged[key].has(id)) merged[key].set(id, name)
    }
  }
  return merged
}
function resolveReference(value: string, context: NameContext): string {
  for (const names of [context.variables, context.styles, context.collections, context.libraries, context.nodes, context.pages]) {
    const resolved = names.get(value)
    if (resolved !== undefined) return resolved
  }
  return value
}
function isBuiltinValueObject(value: unknown): boolean {
  return value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Set ||
    value instanceof Map ||
    ArrayBuffer.isView(value)
}

function equalInner(
  a: unknown,
  b: unknown,
  depth: number,
  seen: WeakMap<object, Set<object>>,
): boolean {
  if (a === b || Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (depth >= MAX_EQUAL_DEPTH) return false
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  }
  if (a instanceof RegExp || b instanceof RegExp) {
    return a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags
  }
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false
    if (a.constructor !== b.constructor || a.byteLength !== b.byteLength) return false
    const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
    for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false
    return true
  }
  let partners = seen.get(a)
  if (partners?.has(b)) return true
  if (!partners) {
    partners = new Set<object>()
    seen.set(a, partners)
  }
  partners.add(b)
  try {
    if (a instanceof Set || b instanceof Set) {
      if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false
      if (a.size === 0) return true
      const bValues = [...b]
      const matched = new Array<boolean>(bValues.length).fill(false)
      for (const av of a) {
        let found = false
        for (let i = 0; i < bValues.length; i++) {
          if (!matched[i] && equalInner(av, bValues[i], depth + 1, seen)) {
            matched[i] = true
            found = true
            break
          }
        }
        if (!found) return false
      }
      return true
    }
    if (a instanceof Map || b instanceof Map) {
      if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false
      if (a.size === 0) return true
      for (const [key, av] of a) {
        if (!b.has(key)) return false
        if (!equalInner(av, b.get(key), depth + 1, seen)) return false
      }
      return true
    }
    const aArray = Array.isArray(a), bArray = Array.isArray(b)
    if (aArray !== bArray) return false
    if (aArray) {
      const left = a as unknown[], right = b as unknown[]
      if (left.length !== right.length) return false
      for (let i = 0; i < left.length; i++) {
        const av = left[i], bv = right[i]
        if (av === bv || Object.is(av, bv)) continue
        if (!equalInner(av, bv, depth + 1, seen)) return false
      }
      return true
    }
    const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>
    const keys = Object.keys(aa), other = Object.keys(bb)
    const length = keys.length
    if (length === other.length) {
      let ordered = true
      for (let i = 0; i < length; i++) if (keys[i] !== other[i]) { ordered = false; break }
      if (ordered) {
        for (let i = 0; i < length; i++) {
          const key = keys[i], av = aa[key], bv = bb[key]
          if (av === bv || Object.is(av, bv)) continue
          if (!av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equalInner(av, bv, depth + 1, seen)) return false
        }
        return true
      }
    }
    for (let i = 0; i < length; i++) {
      const key = keys[i], av = aa[key]
      if (av === undefined) continue
      if (!Object.hasOwn(bb, key)) return false
      const bv = bb[key]
      if (av === bv || Object.is(av, bv)) continue
      if (!av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equalInner(av, bv, depth + 1, seen)) return false
    }
    for (let i = 0; i < other.length; i++) {
      const key = other[i]
      if (bb[key] !== undefined && (!Object.hasOwn(aa, key) || aa[key] === undefined)) return false
    }
    return true
  } finally {
    partners.delete(b)
  }
}

// Compare real values but never serialize asset payloads into the readable report.
// Key order is immaterial: common same-order objects skip the membership probe,
// and different-order objects fall back to an order-independent check.
export const equal = (a: unknown, b: unknown): boolean => {
  if (a === b || Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  return equalInner(a, b, 0, new WeakMap<object, Set<object>>())
}

function truncateSummary(text: string): string {
  return text.length > MAX_SUMMARY_LENGTH ? `${text.slice(0, MAX_SUMMARY_LENGTH)}…` : text
}

function summary(value: unknown, context: NameContext, copy: DiffCopy, resource = false): string {
  if (value === undefined) return copy.unset
  if (resource) return copy.resourceOmitted
  if (typeof value === 'string') {
    if (/^data:|^[A-Za-z0-9+/]{128}/.test(value)) return copy.resourceContent
    return truncateSummary(resolveReference(value, context))
  }
  if (value === null || typeof value !== 'object') return String(value)
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : String(value)
  if (value instanceof RegExp) return truncateSummary(value.toString())
  if (value instanceof Set || value instanceof Map) return copy.items(value.size)
  if (Array.isArray(value)) {
    if (!value.length) return copy.items(0)
    return value.every(v => typeof v === 'number') ? truncateSummary(value.join(', ')) : copy.items(value.length)
  }
  return copy.set
}
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  const rounded = Math.round(value * 10_000) / 10_000
  return String(Object.is(rounded, -0) ? 0 : rounded)
}
function isMatrix(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 6 && value.every(entry => typeof entry === 'number')
}
type TransformFlip = 'none' | 'horizontal' | 'vertical'
type DecomposedTransform = {
  x: number
  y: number
  rotation: number
  scaleX: number
  scaleY: number
  skew: number
  flip: TransformFlip
}
const TRANSFORM_EPS = 1e-12
function cleanZero(value: number): number {
  return Math.abs(value) < TRANSFORM_EPS ? 0 : value
}
function normalizeAngle(degrees: number): number {
  const cleaned = cleanZero(degrees)
  if (Math.abs(cleaned + 180) < 1e-9) return 180
  return cleaned
}
function decomposeTransform(matrix: number[]): DecomposedTransform | null {
  if (!matrix.every(Number.isFinite)) return null
  const [m0, m1, m2, m3, tx, ty] = matrix
  const scaleX = Math.hypot(m0, m1)
  const det = m0 * m3 - m1 * m2
  const dot = m0 * m2 + m1 * m3
  if (scaleX < TRANSFORM_EPS) {
    const scaleY = Math.hypot(m2, m3)
    const rotation = scaleY < TRANSFORM_EPS ? 0 : normalizeAngle(Math.atan2(-m2, m3) * 180 / Math.PI)
    return { x: tx, y: ty, rotation, scaleX: 0, scaleY, skew: 0, flip: 'none' }
  }
  const reflected = det < -TRANSFORM_EPS
  let flip: TransformFlip = 'none'
  let rotation: number
  if (reflected) {
    const ax = cleanZero(m0), bx = cleanZero(m1)
    if (ax < 0 || (ax === 0 && bx < 0)) {
      flip = 'horizontal'
      rotation = normalizeAngle(Math.atan2(-m1, -m0) * 180 / Math.PI)
    } else {
      flip = 'vertical'
      rotation = normalizeAngle(Math.atan2(m1, m0) * 180 / Math.PI)
    }
  } else {
    rotation = normalizeAngle(Math.atan2(m1, m0) * 180 / Math.PI)
  }
  const scaleY = Math.abs(det) / scaleX
  const skew = Math.abs(det) > TRANSFORM_EPS
    ? cleanZero(Math.atan2(reflected ? -dot : dot, Math.abs(det)) * 180 / Math.PI)
    : Math.hypot(m2, m3) > TRANSFORM_EPS
      ? (dot >= 0 ? 90 : -90)
      : 0
  return { x: tx, y: ty, rotation, scaleX, scaleY, skew, flip }
}
function flipLabel(flip: TransformFlip, copy: DiffCopy): string {
  if (flip === 'horizontal') return copy.flipHorizontal
  if (flip === 'vertical') return copy.flipVertical
  return copy.flipNone
}
function transformChanges(a: number[], b: number[], copy: DiffCopy) {
  const before = decomposeTransform(a), after = decomposeTransform(b)
  if (!before || !after) return null
  const changes: { field: string; before: string; after: string }[] = []
  const pushNumber = (suffix: string, prev: number, next: number) => {
    const beforeText = formatNumber(prev), afterText = formatNumber(next)
    if (beforeText !== afterText) changes.push({ field: `${copy.labels.transform}.${suffix}`, before: beforeText, after: afterText })
  }
  pushNumber('X', before.x, after.x)
  pushNumber('Y', before.y, after.y)
  pushNumber(copy.transformRotation, before.rotation, after.rotation)
  pushNumber(copy.transformScaleX, before.scaleX, after.scaleX)
  pushNumber(copy.transformScaleY, before.scaleY, after.scaleY)
  if (before.flip !== after.flip) {
    changes.push({ field: `${copy.labels.transform}.${copy.transformFlip}`, before: flipLabel(before.flip, copy), after: flipLabel(after.flip, copy) })
  }
  pushNumber(copy.transformSkew, before.skew, after.skew)
  return changes
}
type IdArray = { ids: string[]; byId: Map<string, Record<string, unknown>> }
function identifyArray(value: unknown[]): IdArray | null {
  if (!value.length) return null
  const ids: string[] = [], byId = new Map<string, Record<string, unknown>>()
    for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const id = (item as { id?: unknown }).id
    if (typeof id !== 'string' || !id || byId.has(id)) return null
    ids.push(id)
    byId.set(id, item as Record<string, unknown>)
  }
  return { ids, byId }
}
function childSemantic(key: string): SemanticMap {
  if (key === 'variables') return 'variable'
  if (key === 'styles') return 'style'
  if (key === 'collections') return 'collection'
  if (key === 'libraries') return 'library'
  if (key === 'activeModes') return 'activeMode'
  return undefined
}
function segmentLabel(key: string, semantic: SemanticMap, value: unknown, context: NameContext, copy: DiffCopy): string {
  if (semantic === 'variable' || semantic === 'style' || semantic === 'collection' || semantic === 'library') {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const name = (value as { name?: unknown }).name
      if (typeof name === 'string' && name.trim()) return name.trim()
    }
    return key
  }
  if (semantic === 'activeMode') return context.collections.get(key) ?? key
  return copy.labels[key] ?? key
}
function changedFields(
  a: unknown,
  b: unknown,
  segments: string[],
  depth: number,
  context: NameContext,
  copy: DiffCopy,
  semantic: SemanticMap = undefined,
  resource = false,
): { path: string; before: string; after: string }[] {
  if (equal(a, b)) return []
  const path = segments.join('.')
  if (depth >= MAX_DEPTH || resource)
    return [{ path, before: summary(a, context, copy, resource), after: summary(b, context, copy, resource) }]
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b))
      return [{ path, before: summary(a, context, copy), after: summary(b, context, copy) }]
    const last = segments[segments.length - 1]
    if (last === copy.labels.children)
      return [{ path, before: summary(a, context, copy), after: summary(b, context, copy) }]
    const left = identifyArray(a), right = identifyArray(b)
    if (left && right && left.ids.length === right.ids.length && left.ids.every(id => right.byId.has(id))) {
      const changes: { path: string; before: string; after: string }[] = []
      if (left.ids.some((id, index) => right.ids[index] !== id))
        changes.push({ path: [...segments, copy.labels.order].join('.'), before: copy.items(left.ids.length), after: copy.items(right.ids.length) })
      for (let index = 0; index < right.ids.length; index++) {
        const id = right.ids[index], before = left.byId.get(id), after = right.byId.get(id)
        if (before && after) changes.push(...changedFields(before, after, [...segments, String(index)], depth + 1, context, copy))
      }
      return changes
    }
    const length = Math.max(a.length, b.length)
    const changes: { path: string; before: string; after: string }[] = []
    for (let index = 0; index < length; index++) {
      changes.push(...changedFields(a[index], b[index], [...segments, String(index)], depth + 1, context, copy))
    }
    return changes
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !isBuiltinValueObject(a) && !isBuiltinValueObject(b)) {
    const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>
    const bothSolid = aa.kind === 'solid' && bb.kind === 'solid'
    const keys = [...new Set([...Object.keys(aa), ...Object.keys(bb)])].filter(key =>
      !INTERNAL_KEYS.has(key) && !(bothSolid && key === 'stops'))
    if (keys.length > MAX_PLAIN_KEYS && semantic === undefined && !segments.includes(copy.labels.designSystem))
      return [{ path, before: summary(a, context, copy), after: summary(b, context, copy) }]
    const entries = keys
      .map(key => ({
        key,
        label: segmentLabel(key, semantic, aa[key] ?? bb[key], context, copy),
        before: aa[key],
        after: bb[key],
      }))
      .sort((left, right) => left.label.localeCompare(right.label) || left.key.localeCompare(right.key))
    return entries.flatMap(entry => changedFields(
      entry.before,
      entry.after,
      [...segments, entry.label],
      depth + 1,
      context,
      copy,
      semantic ? undefined : childSemantic(entry.key),
      // User-facing names and catalog IDs are not document resource fields.
      !semantic && RESOURCE_FIELD.test(entry.key),
    ))
  }
  return [{ path, before: summary(a, context, copy), after: summary(b, context, copy) }]
}

// Keep parent links as id/index pairs so an unchanged node comparison never
// allocates a display label; labels are built only for reported changes.
type ParentIndex = {
  parentIds: Map<string, string>
  positions: Map<string, number>
  names: Map<string, string>
  children: Map<string, string[]>
}
function parents(document: DesignDocument): ParentIndex {
  const parentIds = new Map<string, string>(), positions = new Map<string, number>()
  const names = new Map<string, string>(), children = new Map<string, string[]>()
  const record = (parent: { id: string; name?: string; children: string[] }) => {
    if (typeof parent.name === 'string' && parent.name) names.set(parent.id, parent.name)
    children.set(parent.id, parent.children)
    for (let index = 0; index < parent.children.length; index++) {
      const id = parent.children[index]
      parentIds.set(id, parent.id)
      positions.set(id, index)
    }
  }
  for (let i = 0; i < document.pages.length; i++) record(document.pages[i])
  const nodes = document.nodes
  for (const id in nodes) if (Object.hasOwn(nodes, id)) record(nodes[id])
  return { parentIds, positions, names, children }
}
function stabilizedIds(before: readonly string[], after: readonly string[]): Set<string> {
  const afterIndex = new Map<string, number>()
  for (let index = 0; index < after.length; index++) afterIndex.set(after[index], index)
  const positions: number[] = [], ids: string[] = []
  for (const id of before) {
    const index = afterIndex.get(id)
    if (index !== undefined) { positions.push(index); ids.push(id) }
  }
  const tails: number[] = [], tailIndex: number[] = [], previous: number[] = []
  for (let index = 0; index < positions.length; index++) {
    const position = positions[index]
    let low = 0, high = tails.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (tails[mid] < position) low = mid + 1; else high = mid
    }
    tails[low] = position
    tailIndex[low] = index
    previous[index] = low > 0 ? tailIndex[low - 1] : -1
  }
  const stable = new Set<string>()
  let cursor = tails.length ? tailIndex[tails.length - 1] : -1
  while (cursor >= 0) {
    stable.add(ids[cursor])
    cursor = previous[cursor]
  }
  return stable
}
function movedIds(oldParents: ParentIndex, newParents: ParentIndex): Set<string> {
  const moved = new Set<string>()
  const ids = new Set([...oldParents.parentIds.keys(), ...newParents.parentIds.keys()])
  for (const id of ids) {
    const oldParent = oldParents.parentIds.get(id), newParent = newParents.parentIds.get(id)
    if (oldParent !== newParent) moved.add(id)
  }
  const parentIds = new Set([...oldParents.children.keys(), ...newParents.children.keys()])
  for (const parentId of parentIds) {
    const oldChildren = oldParents.children.get(parentId) ?? [], newChildren = newParents.children.get(parentId) ?? []
    if (oldChildren.length === 0 || newChildren.length === 0) continue
    if (oldChildren === newChildren) continue
    if (oldChildren.length === newChildren.length) {
      let sameOrder = true
      for (let i = 0; i < oldChildren.length; i++) if (oldChildren[i] !== newChildren[i]) { sameOrder = false; break }
      if (sameOrder) continue
    }
    const stable = stabilizedIds(oldChildren, newChildren)
    for (const id of newChildren) {
      if (oldParents.parentIds.get(id) === parentId && newParents.parentIds.get(id) === parentId && !stable.has(id))
        moved.add(id)
    }
  }
  return moved
}
function parentLabel(parents: ParentIndex, id: string) {
  const parent = parents.parentIds.get(id)
  if (parent === undefined) return undefined
  const name = parents.names.get(parent)
  const position = (parents.positions.get(id) ?? 0) + 1
  return name ? `${name} · ${position}` : `#${position}`
}
const nodeKeyExcluded = (key: string) => key === 'id' || key === 'children' || key === 'parent'
/** Idempotent node check: compares the same fields as compare() without
 * sorting a union of keys or copying unchanged node records. */
function sameNode(a: Record<string, unknown>, b: Record<string, unknown>) {
  const left = Object.keys(a), right = Object.keys(b), length = left.length
  if (length === right.length) {
    let ordered = true
    for (let i = 0; i < length; i++) if (left[i] !== right[i]) { ordered = false; break }
    if (ordered) {
      for (let i = 0; i < length; i++) {
        const key = left[i]
        if (nodeKeyExcluded(key)) continue
        const av = a[key], bv = b[key]
        if (av === bv || Object.is(av, bv)) continue
        if (!av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equal(av, bv)) return false
      }
      return true
    }
  }
  for (let i = 0; i < length; i++) {
    const key = left[i]
    if (nodeKeyExcluded(key)) continue
    const av = a[key]
    if (av === undefined) continue
    const bv = b[key]
    if (av === bv || Object.is(av, bv)) continue
    if (!Object.hasOwn(b, key) || !av || !bv || typeof av !== 'object' || typeof bv !== 'object' || !equal(av, bv)) return false
  }
  const rightLength = right.length
  for (let i = 0; i < rightLength; i++) {
    const key = right[i]
    if (!nodeKeyExcluded(key) && b[key] !== undefined && (!Object.hasOwn(a, key) || a[key] === undefined)) return false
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
function compare(
  changes: DocumentChange[],
  id: string,
  name: string,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  context: NameContext,
  copy: DiffCopy,
  excluded: string[] = [],
) {
  for (const field of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (excluded.includes(field)) continue
    const before = a[field], after = b[field]
    if (equal(before, after)) continue
    const kind: ChangeKind = field === 'text' ? 'text'
      : moveFields.has(field) || field === 'parent' || field === 'children' ? 'move'
      : styleFields.has(field) ? 'style' : 'property'
    if (field === 'transform' && isMatrix(before) && isMatrix(after)) {
      const decomposed = transformChanges(before, after, copy)
      if (decomposed !== null) {
        for (const change of decomposed) changes.push({ id, name, kind, field: change.field, before: change.before, after: change.after })
        continue
      }
      changes.push({ id, name, kind, field: copy.labels.transform, before: summary(before, context, copy), after: summary(after, context, copy) })
      continue
    }
    const segments = [copy.labels[field] ?? field]
    for (const change of changedFields(before, after, segments, 0, context, copy, childSemantic(field), RESOURCE_FIELD.test(field))) {
      changes.push({ id, name, kind, field: change.path, before: change.before, after: change.after })
    }
  }
}

/** Compare only the authored properties of a complete node selection.
 * Parent locations require the full scene and remain in diffDocuments. */
export function diffSelectedNodes(
  before: Readonly<DesignDocument['nodes']>,
  after: Readonly<DesignDocument['nodes']>,
  locale: InterfaceLocale = interfacePreference.getSnapshot().locale,
) {
  const copy = DIFF_COPY[locale]
  const changes: DocumentChange[] = []
  const left = emptyNames(), right = emptyNames()
  recordNames(left.nodes, before)
  recordNames(right.nodes, after)
  const context = mergeNames(left, right)
  for (const id of sortedNodeIds(before, after)) {
    const a = before[id], b = after[id]
    if (!a || !b) throw Error('Incomplete history selection')
    compare(changes, id, b.name, { ...a }, { ...b }, context, copy, ['id'])
  }
  return changes
}

export function diffDocuments(
  before: DesignDocument,
  after: DesignDocument,
  locale: InterfaceLocale = interfacePreference.getSnapshot().locale,
): DocumentChange[] {
  const copy = DIFF_COPY[locale]
  const changes: DocumentChange[] = []
  const oldParents = parents(before), newParents = parents(after)
  const moved = movedIds(oldParents, newParents)
  const context = mergeNames(collectNames(before), collectNames(after))
  for (const id of sortedNodeIds(before.nodes, after.nodes)) {
    const a = before.nodes[id], b = after.nodes[id]
    if (!a || !b) {
      const existing = b ?? a
      if (existing) changes.push({ id, name: existing.name, kind: b ? 'add' : 'delete', field: copy.layer })
      continue
    }
    const isMoved = moved.has(id)
    if (!isMoved && sameNode(a as unknown as Record<string, unknown>, b as unknown as Record<string, unknown>)) continue
    const oldRecord: Record<string, unknown> = { ...a }, newRecord: Record<string, unknown> = { ...b }
    if (isMoved) {
      oldRecord.parent = parentLabel(oldParents, id)
      newRecord.parent = parentLabel(newParents, id)
    }
    compare(changes, id, b.name, oldRecord, newRecord, context, copy, ['id', 'children'])
  }
  const oldPages = new Map(before.pages.map(p => [p.id, p])), newPages = new Map(after.pages.map(p => [p.id, p]))
  for (const id of new Set([...oldPages.keys(), ...newPages.keys()])) {
    const a = oldPages.get(id), b = newPages.get(id)
    if (!a || !b) {
      const existing = b ?? a
      if (existing) changes.push({ id, name: existing.name, kind: b ? 'add' : 'delete', field: copy.page })
    } else compare(changes, id, b.name, a as unknown as Record<string, unknown>, b as unknown as Record<string, unknown>, context, copy, ['id', 'children'])
  }
  compare(changes, after.id, copy.document, before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, context, copy, ['id', 'nodes', 'pages', 'fonts'])
  if (!equal(before.pages.map(p => p.id), after.pages.map(p => p.id))) changes.push({ id: after.id, name: copy.document, kind: 'move', field: copy.pageOrder })
  if (!equal(before.fonts, after.fonts)) changes.push({ id: after.id, name: copy.document, kind: 'style', field: copy.fontAssets, before: copy.items(Object.keys(before.fonts || {}).length), after: copy.items(Object.keys(after.fonts || {}).length) })
  return changes
}
