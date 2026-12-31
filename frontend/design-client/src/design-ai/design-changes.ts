/**
 * Live Canvas Design Changes Diff & Per-Layer Revert Engine
 * (Figma edition of nomi-ai `changes-panel-git`).
 *
 * Captures layer snapshots (including deep-cloned node payloads and parent links)
 * before and after AI tool mutations, computes structured added / modified / deleted
 * diffs with property-level Before → After comparisons (fill color swatches, text,
 * geometry, radius, opacity), and supports true per-layer revert without rolling
 * back unrelated layers.
 */
import type { Editor } from '../engine'
import { allParents, type ParentMap } from '../geometry'
import { immutableDocument } from '../immutable-document'
import { isEffectivelyLocked } from '../layer-lock'
import type { DesignNode, DesignDocument } from '../model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, type ProtectedNodeScope } from '../protected-node'
import type { Interaction } from '../prototype'
import { decomposeLayerMatrix } from '../rotation-field'

export interface LayerSnapshot {
  id: string
  name: string
  kind: string
  pageId?: string
  parentId?: string
  childIndex?: number
  x: number
  y: number
  width: number
  height: number
  opacity: number
  radius: string
  fill: string
  stroke: string
  text: string
  fontSize: number
  visible: boolean
  locked?: boolean
  radiiJson?: string
  transformLinear?: string
  transformSummary?: string
  fillsJson?: string
  strokesJson?: string
  textStyleJson?: string
  textRunsJson?: string
  rawNode?: DesignNode
  /** Child node ids in z-order, used to restore single-parent tree moves safely. */
  childIds: string[]
  /** Stable fingerprint of attributes the flat columns above do not cover:
   * auto layout, sizing, constraints, effects, blend, clip, variable bindings,
   * and child order. */
  advanced: string
  /** Prototype interactions live on the document, keyed by node id. */
  interactionsJson: string
}

export interface PropertyDiff {
  field: string
  label: string
  before?: string
  after?: string
  isColor?: boolean
}

export interface NodeLocation {
  pageId?: string
  parentId?: string
  childIndex?: number
}

export interface DesignChangeItem {
  id: string
  nodeId: string
  name: string
  nodeKind: string
  changeType: 'added' | 'modified' | 'deleted'
  toolName?: string
  timestamp: number
  props: PropertyDiff[]
  pageId?: string
  parentId?: string
  childIndex?: number
  beforeNode?: DesignNode
  beforeInteractionsJson?: string
  /** Original locations of pre-existing layers displaced into an added or
   * modified AI container, so a revert never deletes user-owned layers. */
  originalLocations?: Record<string, NodeLocation>
  reverted?: boolean
}

const MAX_DISPLAYED_CHANGES = 120

function cloneNode(node: DesignNode): DesignNode {
  return JSON.parse(JSON.stringify(node)) as DesignNode
}

function primaryFill(node: DesignNode): string {
  const solid = node.fills.find(f => f.visible && f.kind === 'solid')
  if (solid && solid.kind === 'solid') return solid.color
  const first = node.fills.find(f => f.visible)
  return first ? first.kind : ''
}

function primaryStroke(node: DesignNode): string {
  const first = node.strokes.find(s => s.visible)
  if (!first) return ''
  return first.paint.kind === 'solid' ? `${first.paint.color} (${first.width}px)` : `${first.paint.kind} (${first.width}px)`
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

function formatMetric(value: number): string {
  const clean = normalizeZero(value)
  const rounded = Math.round(clean * 100) / 100
  return String(normalizeZero(rounded))
}

function formatPairMetric(before: number, after: number): [string, string] {
  const b = formatMetric(before)
  const a = formatMetric(after)
  return b === a ? [String(normalizeZero(before)), String(normalizeZero(after))] : [b, a]
}

function formatRadius(radii: DesignNode['radii']): string {
  if (!Array.isArray(radii)) return '0'
  const formatted = radii.map(formatMetric)
  if (formatted.every(r => r === formatted[0])) return `${formatted[0]}px`
  return formatted.map(r => `${r}px`).join(' / ')
}

const EXPLICIT_SNAPSHOT_KEYS = new Set([
  'id', 'name', 'kind', 'transform', 'width', 'height', 'opacity', 'radii',
  'fills', 'strokes', 'strokeWeights', 'text', 'fontSize', 'textStyle', 'textRuns',
  'visible', 'locked',
])

function captureAdvancedFingerprint(n: DesignNode): string {
  const extra: Record<string, unknown> = {}
  for (const key of Object.keys(n).sort()) {
    if (EXPLICIT_SNAPSHOT_KEYS.has(key)) continue
    const value = (n as unknown as Record<string, unknown>)[key]
    if (value !== undefined) extra[key] = value
  }
  if (n.kind === 'text' && String(n.text || '').length > 120) {
    extra.__textTail = String(n.text).slice(120)
  }
  return JSON.stringify(extra)
}

function formatTransformSummary(transform: DesignNode['transform']): string {
  const { rotation, flipH, flipV } = decomposeLayerMatrix(transform)
  const sx = Math.round(Math.hypot(transform[0], transform[1]) * 100) / 100
  const sy = Math.round(Math.hypot(transform[2], transform[3]) * 100) / 100
  const parts: string[] = []
  if (Math.abs(rotation) > 0.01) parts.push(`${Math.round(rotation * 100) / 100}°`)
  if (flipH) parts.push('水平翻转')
  if (flipV) parts.push('垂直翻转')
  if (Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01) parts.push(`缩放 ${sx}×${sy}`)
  return parts.length ? parts.join(' / ') : '默认'
}

function formatLinearMatrix(transform: DesignNode['transform']): string {
  return transform.slice(0, 4).map(v => Math.round(v * 1e4) / 1e4).join(',')
}

export function findNodePageId(editor: Editor, nodeId: string): string | undefined {
  const doc = editor.state.doc
  const visited = new Set<string>()
  for (const page of doc.pages) {
    const stack = [...page.children]
    while (stack.length) {
      const id = stack.pop()
      if (!id) continue
      if (id === nodeId) return page.id
      if (visited.has(id)) continue
      visited.add(id)
      const n = doc.nodes[id]
      if (!n || !Array.isArray(n.children)) continue
      for (let i = n.children.length - 1; i >= 0; i -= 1) {
        stack.push(n.children[i])
      }
    }
  }
  return undefined
}

export function captureCanvasSnapshot(editor: Editor, includeUndoState = true): Map<string, LayerSnapshot> {
  const map = new Map<string, LayerSnapshot>()
  const doc = editor.state.doc
  const nodes = doc.nodes

  const locationMap = new Map<string, { pageId: string; parentId?: string; childIndex: number }>()
  const indexTree = (id: string, pageId: string, parentId: string | undefined, childIndex: number) => {
    if (locationMap.has(id)) return
    locationMap.set(id, { pageId, parentId, childIndex })
    const n = nodes[id]
    if (!n) return
    for (let i = 0; i < n.children.length; i += 1) {
      indexTree(n.children[i], pageId, id, i)
    }
  }
  for (const page of doc.pages) {
    for (let i = 0; i < page.children.length; i += 1) {
      indexTree(page.children[i], page.id, undefined, i)
    }
  }

  for (const id of Object.keys(nodes)) {
    const n = nodes[id]
    if (!n) continue
    const loc = locationMap.get(id)
    map.set(id, {
      id: n.id,
      name: n.name,
      kind: n.kind,
      pageId: loc?.pageId,
      parentId: loc?.parentId,
      childIndex: loc?.childIndex,
      x: normalizeZero(n.transform[4]),
      y: normalizeZero(n.transform[5]),
      width: normalizeZero(n.width),
      height: normalizeZero(n.height),
      opacity: normalizeZero(n.opacity * 100),
      radius: formatRadius(n.radii),
      radiiJson: JSON.stringify(n.radii),
      fill: primaryFill(n),
      stroke: primaryStroke(n),
      text: n.kind === 'text' ? String(n.text || '').slice(0, 120) : '',
      fontSize: n.kind === 'text' ? normalizeZero(n.fontSize || 0) : 0,
      visible: n.visible,
      locked: n.locked,
      transformLinear: formatLinearMatrix(n.transform),
      transformSummary: formatTransformSummary(n.transform),
      fillsJson: JSON.stringify(n.fills),
      strokesJson: JSON.stringify({ strokes: n.strokes, strokeWeights: n.strokeWeights ?? null }),
      textStyleJson: n.kind === 'text' ? JSON.stringify(n.textStyle ?? null) : '',
      textRunsJson: n.kind === 'text' ? JSON.stringify(n.textRuns ?? null) : '',
      childIds: [...n.children],
      // Private frozen nodes remain valid across later editor commits.
      rawNode: includeUndoState ? (immutableDocument(n) ? n : cloneNode(n)) : undefined,
      advanced: captureAdvancedFingerprint(n),
      interactionsJson: JSON.stringify(doc.prototype?.interactions?.[id] ?? []),
    })
  }
  return map
}

function snapshotLocation(snapshot: LayerSnapshot): NodeLocation {
  return {
    ...(snapshot.pageId ? { pageId: snapshot.pageId } : {}),
    ...(snapshot.parentId ? { parentId: snapshot.parentId } : {}),
    ...(snapshot.childIndex !== undefined ? { childIndex: snapshot.childIndex } : {}),
  }
}

/** Records original locations for pre-existing layers that the AI moved into
 * the subtree rooted at `rootId` (stopping at the layer itself so its own
 * authored subtree moves intact). */
function recordDisplacedLocations(
  after: Map<string, LayerSnapshot>,
  before: Map<string, LayerSnapshot>,
  rootId: string,
  keptIds: ReadonlySet<string>,
  out: Record<string, NodeLocation>,
) {
  const visited = new Set<string>()
  const visit = (id: string) => {
    if (visited.has(id)) return
    visited.add(id)
    const node = after.get(id)
    if (!node) return
    for (const childId of node.childIds) {
      if (childId === id || keptIds.has(childId)) continue
      const previous = before.get(childId)
      if (previous) {
        out[childId] = snapshotLocation(previous)
      } else {
        visit(childId)
      }
    }
  }
  visit(rootId)
}

export function diffCanvasSnapshots(
  before: Map<string, LayerSnapshot>,
  after: Map<string, LayerSnapshot>,
  toolName?: string,
): DesignChangeItem[] {
  const changes: DesignChangeItem[] = []
  const now = Date.now()

  for (const [id, next] of after.entries()) {
    if (changes.length === MAX_DISPLAYED_CHANGES) return changes
    const prev = before.get(id)
    if (!prev) {
      const props: PropertyDiff[] = [
        { field: 'bounds', label: '尺寸与位置', after: `${formatMetric(next.width)}×${formatMetric(next.height)} @ (${formatMetric(next.x)}, ${formatMetric(next.y)})` },
      ]
      if (next.fill) props.push({ field: 'fill', label: '填充', after: next.fill, isColor: next.fill.startsWith('#') })
      if (next.text) props.push({ field: 'text', label: '文本', after: next.text })
      const originalLocations: Record<string, NodeLocation> = {}
      recordDisplacedLocations(after, before, id, new Set(), originalLocations)
      changes.push({
        id: `chg-${id}-${now}`,
        nodeId: id,
        name: next.name,
        nodeKind: next.kind,
        changeType: 'added',
        toolName,
        timestamp: now,
        props,
        pageId: next.pageId,
        parentId: next.parentId,
        childIndex: next.childIndex,
        ...(Object.keys(originalLocations).length ? { originalLocations } : {}),
      })
      continue
    }

    const props: PropertyDiff[] = []
    if (prev.name !== next.name) props.push({ field: 'name', label: '名称', before: prev.name, after: next.name })
    if (prev.text !== next.text) props.push({ field: 'text', label: '文本', before: prev.text, after: next.text })
    if (prev.fill !== next.fill) {
      props.push({
        field: 'fill',
        label: '填充',
        before: prev.fill || '无',
        after: next.fill || '无',
        isColor: prev.fill.startsWith('#') || next.fill.startsWith('#'),
      })
    } else if (prev.fillsJson !== next.fillsJson) {
      props.push({ field: 'fills', label: '填充样式', before: '修改前填充', after: 'AI 修改后填充' })
    }
    if (prev.stroke !== next.stroke) {
      props.push({ field: 'stroke', label: '描边', before: prev.stroke || '无', after: next.stroke || '无' })
    } else if (prev.strokesJson !== next.strokesJson) {
      props.push({ field: 'strokes', label: '描边样式', before: '修改前描边', after: 'AI 修改后描边' })
    }
    if (prev.x !== next.x || prev.y !== next.y) {
      const [bx, ax] = prev.x !== next.x ? formatPairMetric(prev.x, next.x) : [formatMetric(prev.x), formatMetric(next.x)]
      const [by, ay] = prev.y !== next.y ? formatPairMetric(prev.y, next.y) : [formatMetric(prev.y), formatMetric(next.y)]
      props.push({ field: 'pos', label: '位置', before: `(${bx}, ${by})`, after: `(${ax}, ${ay})` })
    }
    if (prev.transformLinear !== next.transformLinear) {
      props.push({
        field: 'transform',
        label: '旋转/变换',
        before: prev.transformSummary ?? '默认',
        after: next.transformSummary ?? '默认',
      })
    }
    if (prev.width !== next.width || prev.height !== next.height) {
      const [bw, aw] = prev.width !== next.width ? formatPairMetric(prev.width, next.width) : [formatMetric(prev.width), formatMetric(next.width)]
      const [bh, ah] = prev.height !== next.height ? formatPairMetric(prev.height, next.height) : [formatMetric(prev.height), formatMetric(next.height)]
      props.push({ field: 'size', label: '尺寸', before: `${bw}×${bh}`, after: `${aw}×${ah}` })
    }
    if (prev.radius !== next.radius || prev.radiiJson !== next.radiiJson) {
      props.push({ field: 'radius', label: '圆角', before: prev.radius, after: next.radius })
    }
    if (prev.opacity !== next.opacity) {
      const [bo, ao] = formatPairMetric(prev.opacity, next.opacity)
      props.push({ field: 'opacity', label: '不透明度', before: `${bo}%`, after: `${ao}%` })
    }
    if (prev.fontSize !== next.fontSize) {
      const [bf, af] = formatPairMetric(prev.fontSize, next.fontSize)
      props.push({ field: 'fontSize', label: '字号', before: `${bf}px`, after: `${af}px` })
    }
    if (prev.textStyleJson !== next.textStyleJson) {
      props.push({ field: 'textStyle', label: '字体样式', before: '修改前样式', after: 'AI 修改后样式' })
    }
    if (prev.textRunsJson !== next.textRunsJson) {
      props.push({ field: 'textRuns', label: '富文本样式', before: '修改前富文本', after: 'AI 修改后富文本' })
    }
    if (prev.visible !== next.visible) {
      props.push({ field: 'visible', label: '可见性', before: prev.visible ? '显示' : '隐藏', after: next.visible ? '显示' : '隐藏' })
    }
    if (prev.locked !== next.locked) {
      props.push({ field: 'locked', label: '锁定状态', before: prev.locked ? '已锁定' : '未锁定', after: next.locked ? '已锁定' : '未锁定' })
    }
    if (prev.advanced !== next.advanced) {
      props.push({ field: 'attributes', label: '布局/效果/约束等属性', before: '修改前属性', after: 'AI 修改后属性' })
    }
    if (prev.interactionsJson !== next.interactionsJson) {
      props.push({ field: 'interactions', label: '原型交互', before: '修改前交互', after: 'AI 修改后交互' })
    }
    if (prev.pageId !== next.pageId || prev.parentId !== next.parentId || prev.childIndex !== next.childIndex) {
      props.push({
        field: 'parent',
        label: '层级位置',
        before: prev.parentId ? '原父容器内' : '原页面顶层',
        after: next.parentId ? '新父容器内' : '页面顶层',
      })
    }
    if (props.length > 0) {
      const originalLocations: Record<string, NodeLocation> = {}
      if (prev.rawNode) recordDisplacedLocations(after, before, id, new Set(prev.childIds), originalLocations)
      changes.push({
        id: `chg-${id}-${now}`,
        nodeId: id,
        name: next.name,
        nodeKind: next.kind,
        changeType: 'modified',
        toolName,
        timestamp: now,
        props,
        pageId: prev.pageId,
        parentId: prev.parentId,
        childIndex: prev.childIndex,
        beforeNode: prev.rawNode && cloneNode(prev.rawNode),
        beforeInteractionsJson: prev.interactionsJson,
        ...(Object.keys(originalLocations).length ? { originalLocations } : {}),
      })
    }
  }

  for (const [id, prev] of before.entries()) {
    if (changes.length === MAX_DISPLAYED_CHANGES) return changes
    if (!after.has(id)) {
      changes.push({
        id: `chg-${id}-${now}`,
        nodeId: id,
        name: prev.name,
        nodeKind: prev.kind,
        changeType: 'deleted',
        toolName,
        timestamp: now,
        props: [
          { field: 'bounds', label: '原尺寸', before: `${formatMetric(prev.width)}×${formatMetric(prev.height)}` },
        ],
        pageId: prev.pageId,
        parentId: prev.parentId,
        childIndex: prev.childIndex,
        beforeNode: prev.rawNode && cloneNode(prev.rawNode),
        beforeInteractionsJson: prev.interactionsJson,
      })
    }
  }

  return changes
}

/**
 * Reverts a single AI layer change (`added` / `modified` / `deleted`) inside one
 * undoable `editor.change(...)` transaction without rolling back unrelated layers.
 */
export function revertDesignChange(editor: Editor, item: DesignChangeItem): boolean {
  const ok = applyRevert(editor, item)
  sanitizeSelection(editor)
  return ok
}

/** One atomic transaction reverts every change of a single AI turn, so the whole
 * batch behaves like one ⌘Z step. Fails closed atomically (zero partial reverts)
 * if any target is missing, locked, or resides on a protected page/library. */
export function revertDesignChanges(editor: Editor, items: readonly DesignChangeItem[]): string[] {
  if (editor.readOnly) return []
  const list = items.filter(item => !item.reverted)
  if (!list.length) return []
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const fallbackPageId = editor.state.page
  const added = list.filter(item => item.changeType === 'added')
  const modified = list.filter(item => item.changeType === 'modified')
  const deleted = deletedParentsFirst(list.filter(item => item.changeType === 'deleted'))
  // Layers that existed before the AI turn must survive even while an added
  // container that captured them is being removed.
  const preserveIds = new Set(list.filter(item => item.changeType !== 'added').map(item => item.nodeId))
  const pendingRestoreIds = new Set(deleted.map(item => item.nodeId))
  for (const item of list) {
    if (item.changeType === 'added') {
      if (!doc.nodes[item.nodeId] || isRevertTargetBlocked(doc, item, fallbackPageId, protectedScope, preserveIds)) {
        return []
      }
    } else if (item.changeType === 'modified') {
      if (!item.beforeNode || !doc.nodes[item.nodeId] || isRevertTargetBlocked(doc, item, fallbackPageId, protectedScope, preserveIds)) {
        return []
      }
    } else if (item.changeType === 'deleted') {
      if (!item.beforeNode || doc.nodes[item.nodeId] || isRevertTargetBlocked(doc, item, fallbackPageId, protectedScope, preserveIds)) {
        return []
      }
    } else {
      return []
    }
  }
  const reverted: string[] = []
  const result = editor.change(`撤销本轮 AI 修改（${list.length} 项）`, draft => {
    const purgedAddedNodeIds = new Set<string>()
    for (const item of added) {
      if (purgedAddedNodeIds.has(item.nodeId)) {
        reverted.push(item.id)
        continue
      }
      const doomed = draft.nodes[item.nodeId] ? subtreeIds(draft, item.nodeId) : undefined
      if (restoreAddedNode(draft, item, fallbackPageId, preserveIds)) {
        reverted.push(item.id)
        if (doomed) {
          for (const id of doomed) {
            if (!draft.nodes[id]) purgedAddedNodeIds.add(id)
          }
        }
      }
    }
    for (const item of modified) {
      if (restoreModifiedNode(draft, item, fallbackPageId, preserveIds, pendingRestoreIds)) reverted.push(item.id)
    }
    for (const item of deleted) {
      if (restoreDeletedNode(draft, item, fallbackPageId, pendingRestoreIds)) reverted.push(item.id)
    }
  })
  sanitizeSelection(editor)
  return result.status === 'committed' ? reverted : []
}

function sanitizeSelection(editor: Editor) {
  const alive = editor.state.selection.filter(id => !!editor.state.doc.nodes[id])
  if (alive.length !== editor.state.selection.length) editor.select(alive)
}

function isLocationProtectedOrLocked(
  doc: DesignDocument,
  location: NodeLocation,
  fallbackPageId: string,
  scope: ProtectedNodeScope,
): boolean {
  if (location.parentId && doc.nodes[location.parentId]) {
    if (protectedNodeReason(doc, location.parentId, scope) !== null) return true
    if (isEffectivelyLocked(doc, location.parentId, scope.parents)) return true
  }
  if (location.pageId && isProtectedPage(doc, location.pageId)) return true
  if (!location.parentId && !location.pageId && isProtectedPage(doc, fallbackPageId)) return true
  return false
}

function isRevertTargetBlocked(
  doc: DesignDocument,
  item: DesignChangeItem,
  fallbackPageId: string,
  scope: ProtectedNodeScope = createProtectedNodeScope(doc),
  preserveIds: ReadonlySet<string> = new Set(),
): boolean {
  if (isLocationProtectedOrLocked(doc, { pageId: item.pageId, parentId: item.parentId }, fallbackPageId, scope)) {
    return true
  }
  if (item.originalLocations) {
    for (const [movedId, location] of Object.entries(item.originalLocations)) {
      if (!doc.nodes[movedId]) continue
      if (protectedNodeReason(doc, movedId, scope) !== null) return true
      if (isEffectivelyLocked(doc, movedId, scope.parents)) return true
      if (isLocationProtectedOrLocked(doc, location, fallbackPageId, scope)) return true
    }
  }
  if (item.changeType === 'modified') {
    if (doc.nodes[item.nodeId] && protectedNodeReason(doc, item.nodeId, scope) !== null) return true
    if (isEffectivelyLocked(doc, item.nodeId, scope.parents)) return true
    return false
  }
  if (item.changeType === 'added') {
    if (doc.nodes[item.nodeId] && protectedNodeReason(doc, item.nodeId, scope) !== null) return true
    if (isEffectivelyLocked(doc, item.nodeId, scope.parents)) return true
    for (const id of subtreeIds(doc, item.nodeId)) {
      if (id === item.nodeId || preserveIds.has(id) || item.originalLocations?.[id]) continue
      if (doc.nodes[id] && (doc.nodes[id].locked || protectedNodeReason(doc, id, scope) !== null)) return true
    }
    return false
  }
  if (item.changeType === 'deleted') {
    const beforeChildren = item.beforeNode?.children ?? []
    for (const childId of beforeChildren) {
      if (childId === item.nodeId || !doc.nodes[childId]) continue
      if (protectedNodeReason(doc, childId, scope) !== null || isEffectivelyLocked(doc, childId, scope.parents)) {
        return true
      }
    }
    return false
  }
  return true
}

function applyRevert(editor: Editor, item: DesignChangeItem): boolean {
  if (editor.readOnly) return false
  const doc = editor.state.doc
  const parents: ParentMap = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  const fallbackPageId = editor.state.page
  if (item.changeType === 'modified') {
    if (!item.beforeNode || !doc.nodes[item.nodeId] || isRevertTargetBlocked(doc, item, fallbackPageId, scope)) return false
    let ok = false
    const result = editor.change(`撤销图层修改：${item.name}`, draft => { ok = restoreModifiedNode(draft, item, fallbackPageId) })
    return result.status === 'committed' && ok
  }

  if (item.changeType === 'added') {
    if (!doc.nodes[item.nodeId] || isRevertTargetBlocked(doc, item, fallbackPageId, scope)) return false
    let ok = false
    const result = editor.change(`撤销新增图层：${item.name}`, draft => { ok = restoreAddedNode(draft, item, fallbackPageId) })
    return result.status === 'committed' && ok
  }

  if (item.changeType === 'deleted') {
    if (!item.beforeNode || doc.nodes[item.nodeId] || isRevertTargetBlocked(doc, item, fallbackPageId, scope)) return false
    let ok = false
    const result = editor.change(`恢复被删图层：${item.name}`, draft => { ok = restoreDeletedNode(draft, item, fallbackPageId) })
    return result.status === 'committed' && ok
  }

  return false
}

function detachNode(draft: DesignDocument, id: string) {
  for (const page of draft.pages) {
    if (page.children.includes(id)) page.children = page.children.filter(childId => childId !== id)
  }
  for (const node of Object.values(draft.nodes)) {
    if (node.id === id || !node.children.includes(id)) continue
    node.children = node.children.filter(childId => childId !== id)
  }
}

function attachNode(draft: DesignDocument, id: string, location: NodeLocation, fallbackPageId: string) {
  const parent = location.parentId && location.parentId !== id ? draft.nodes[location.parentId] : undefined
  if (parent) {
    if (parent.children.includes(id)) return
    const index = Math.max(0, Math.min(location.childIndex ?? parent.children.length, parent.children.length))
    parent.children.splice(index, 0, id)
    return
  }
  const page = draft.pages.find(item => item.id === location.pageId)
    || draft.pages.find(item => item.id === fallbackPageId)
    || draft.pages[0]
  if (!page || page.children.includes(id)) return
  const index = Math.max(0, Math.min(location.childIndex ?? page.children.length, page.children.length))
  page.children.splice(index, 0, id)
}

function relocateNode(draft: DesignDocument, id: string, location: NodeLocation, fallbackPageId: string) {
  if (!draft.nodes[id]) return
  detachNode(draft, id)
  attachNode(draft, id, location, fallbackPageId)
}

function restoreOriginalLocations(draft: DesignDocument, item: DesignChangeItem, fallbackPageId: string) {
  if (!item.originalLocations) return
  for (const [id, location] of Object.entries(item.originalLocations)) {
    if (draft.nodes[id]) relocateNode(draft, id, location, fallbackPageId)
  }
}

function subtreeIds(draft: DesignDocument, rootId: string): Set<string> {
  const ids = new Set<string>()
  const visit = (id: string) => {
    if (ids.has(id)) return
    ids.add(id)
    const node = draft.nodes[id]
    if (!node) return
    for (const childId of node.children) visit(childId)
  }
  visit(rootId)
  return ids
}

/** Deletes an AI-created subtree while never touching pre-existing layers that
 * were relocated out first (or are still owned by another revert item). */
function purgeCreatedSubtree(draft: DesignDocument, id: string, visited = new Set<string>()) {
  if (visited.has(id)) return
  visited.add(id)
  const node = draft.nodes[id]
  if (!node) return
  for (const childId of [...node.children]) purgeCreatedSubtree(draft, childId, visited)
  delete draft.nodes[id]
}

/** Restores the node's prototype interactions from the pre-AI snapshot. */
function restoreInteractions(draft: DesignDocument, item: DesignChangeItem) {
  if (item.beforeInteractionsJson === undefined) return
  let interactions: Interaction[] = []
  try { interactions = JSON.parse(item.beforeInteractionsJson) as Interaction[] } catch { return }
  if (!Array.isArray(interactions)) return
  const prototype = draft.prototype ?? { interactions: {} }
  if (interactions.length) prototype.interactions[item.nodeId] = interactions
  else delete prototype.interactions[item.nodeId]
  draft.prototype = prototype
}

/** Restores the whole snapshot node — layout, sizing, constraints, effects, blend,
 * clip, interactions, variable bindings and children order — while keeping node
 * identity, reclaiming pre-existing children, and reclaiming only AI-created
 * descendants so user layers are never deleted. */
function restoreModifiedNode(
  draft: DesignDocument,
  item: DesignChangeItem,
  fallbackPageId: string,
  preserveIds: ReadonlySet<string> = new Set(),
  pendingRestoreIds: ReadonlySet<string> = new Set(),
): boolean {
  if (!item.beforeNode || !draft.nodes[item.nodeId] || isRevertTargetBlocked(draft, item, fallbackPageId, createProtectedNodeScope(draft, allParents(draft)), preserveIds)) return false
  restoreOriginalLocations(draft, item, fallbackPageId)
  const beforeChildren = item.beforeNode.children.filter(id => id !== item.nodeId)
  const beforeSet = new Set(beforeChildren)
  const currentTarget = draft.nodes[item.nodeId]
  if (!currentTarget) return false
  for (const childId of [...currentTarget.children]) {
    if (beforeSet.has(childId)) continue
    if (preserveIds.has(childId) || item.originalLocations?.[childId]) {
      detachNode(draft, childId)
      continue
    }
    detachNode(draft, childId)
    purgeCreatedSubtree(draft, childId)
  }
  const restored = cloneNode(item.beforeNode)
  const children = beforeChildren.filter(id => id !== item.nodeId && (!!draft.nodes[id] || pendingRestoreIds.has(id)))
  for (const childId of children) {
    for (const page of draft.pages) {
      if (page.children.includes(childId)) page.children = page.children.filter(cid => cid !== childId)
    }
    for (const node of Object.values(draft.nodes)) {
      if (node.id !== item.nodeId && node.children.includes(childId)) {
        node.children = node.children.filter(cid => cid !== childId)
      }
    }
  }
  draft.nodes[item.nodeId] = { ...restored, id: item.nodeId, children }
  restoreInteractions(draft, item)
  relocateNode(draft, item.nodeId, { pageId: item.pageId, parentId: item.parentId, childIndex: item.childIndex }, fallbackPageId)
  return true
}

function restoreAddedNode(
  draft: DesignDocument,
  item: DesignChangeItem,
  fallbackPageId: string,
  preserveIds: ReadonlySet<string> = new Set(),
): boolean {
  if (!draft.nodes[item.nodeId] || isRevertTargetBlocked(draft, item, fallbackPageId, createProtectedNodeScope(draft, allParents(draft)), preserveIds)) return false
  // Pre-existing layers moved into the AI container go back to their original
  // parent/page before the container itself is removed.
  restoreOriginalLocations(draft, item, fallbackPageId)
  for (const id of subtreeIds(draft, item.nodeId)) {
    if (id !== item.nodeId && preserveIds.has(id)) detachNode(draft, id)
  }
  detachNode(draft, item.nodeId)
  purgeCreatedSubtree(draft, item.nodeId)
  return true
}

function deletedParentsFirst(items: readonly DesignChangeItem[]): DesignChangeItem[] {
  const byNodeId = new Map(items.map(item => [item.nodeId, item]))
  const ordered: DesignChangeItem[] = []
  const visiting = new Set<string>()
  const done = new Set<string>()
  const visit = (item: DesignChangeItem) => {
    if (done.has(item.nodeId)) return
    if (visiting.has(item.nodeId)) return
    visiting.add(item.nodeId)
    const parent = item.parentId ? byNodeId.get(item.parentId) : undefined
    if (parent) visit(parent)
    visiting.delete(item.nodeId)
    done.add(item.nodeId)
    ordered.push(item)
  }
  for (const item of items) visit(item)
  return ordered
}

function restoreDeletedNode(
  draft: DesignDocument,
  item: DesignChangeItem,
  fallbackPageId: string,
  pendingRestoreIds: ReadonlySet<string> = new Set(),
): boolean {
  if (!item.beforeNode || draft.nodes[item.nodeId] || isRevertTargetBlocked(draft, item, fallbackPageId, createProtectedNodeScope(draft, allParents(draft)))) return false
  const restored = cloneNode(item.beforeNode)
  const children = restored.children.filter(id => id !== item.nodeId && (!!draft.nodes[id] || pendingRestoreIds.has(id)))
  // Existing children may have been reparented by the AI; reclaim them so the
  // restored tree keeps the single-parent invariant.
  for (const childId of children) {
    if (draft.nodes[childId]) detachNode(draft, childId)
  }
  restored.children = children
  detachNode(draft, item.nodeId)
  draft.nodes[item.nodeId] = restored
  attachNode(draft, item.nodeId, { pageId: item.pageId, parentId: item.parentId, childIndex: item.childIndex }, fallbackPageId)
  restoreInteractions(draft, item)
  return true
}
