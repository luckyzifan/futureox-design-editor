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
import { immutableDocument } from '../immutable-document'
import type { DesignNode } from '../model'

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
  rawNode?: DesignNode
}

export interface PropertyDiff {
  field: string
  label: string
  before?: string
  after?: string
  isColor?: boolean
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

function formatRadius(radii: DesignNode['radii']): string {
  if (!Array.isArray(radii)) return '0'
  const rounded = radii.map(r => Math.round(r))
  if (rounded.every(r => r === rounded[0])) return `${rounded[0]}px`
  return rounded.map(r => `${r}px`).join(' / ')
}

export function findNodePageId(editor: Editor, nodeId: string): string | undefined {
  const doc = editor.state.doc
  const visit = (id: string, pageId: string): boolean => {
    if (id === nodeId) return true
    const n = doc.nodes[id]
    if (!n) return false
    for (const cid of n.children) {
      if (visit(cid, pageId)) return true
    }
    return false
  }
  for (const page of doc.pages) {
    for (const rid of page.children) {
      if (visit(rid, page.id)) return page.id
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
      x: Math.round(n.transform[4]),
      y: Math.round(n.transform[5]),
      width: Math.round(n.width),
      height: Math.round(n.height),
      opacity: Math.round(n.opacity * 100),
      radius: formatRadius(n.radii),
      fill: primaryFill(n),
      stroke: primaryStroke(n),
      text: n.kind === 'text' ? String(n.text || '').slice(0, 120) : '',
      fontSize: n.kind === 'text' ? Math.round(n.fontSize || 0) : 0,
      visible: n.visible,
      // Private frozen nodes remain valid across later editor commits.
      rawNode: includeUndoState ? immutableDocument(n) ? n : cloneNode(n) : undefined,
    })
  }
  return map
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
        { field: 'bounds', label: '尺寸与位置', after: `${next.width}×${next.height} @ (${next.x}, ${next.y})` },
      ]
      if (next.fill) props.push({ field: 'fill', label: '填充', after: next.fill, isColor: next.fill.startsWith('#') })
      if (next.text) props.push({ field: 'text', label: '文本', after: next.text })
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
    }
    if (prev.stroke !== next.stroke) {
      props.push({ field: 'stroke', label: '描边', before: prev.stroke || '无', after: next.stroke || '无' })
    }
    if (prev.x !== next.x || prev.y !== next.y) {
      props.push({ field: 'pos', label: '位置', before: `(${prev.x}, ${prev.y})`, after: `(${next.x}, ${next.y})` })
    }
    if (prev.width !== next.width || prev.height !== next.height) {
      props.push({ field: 'size', label: '尺寸', before: `${prev.width}×${prev.height}`, after: `${next.width}×${next.height}` })
    }
    if (prev.radius !== next.radius) {
      props.push({ field: 'radius', label: '圆角', before: prev.radius, after: next.radius })
    }
    if (prev.opacity !== next.opacity) {
      props.push({ field: 'opacity', label: '不透明度', before: `${prev.opacity}%`, after: `${next.opacity}%` })
    }
    if (prev.fontSize !== next.fontSize) {
      props.push({ field: 'fontSize', label: '字号', before: `${prev.fontSize}px`, after: `${next.fontSize}px` })
    }
    if (prev.visible !== next.visible) {
      props.push({ field: 'visible', label: '可见性', before: prev.visible ? '显示' : '隐藏', after: next.visible ? '显示' : '隐藏' })
    }
    if (props.length > 0) {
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
          { field: 'bounds', label: '原尺寸', before: `${prev.width}×${prev.height}` },
        ],
        pageId: prev.pageId,
        parentId: prev.parentId,
        childIndex: prev.childIndex,
        beforeNode: prev.rawNode && cloneNode(prev.rawNode),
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
  if (item.changeType === 'modified') {
    if (!item.beforeNode || !editor.state.doc.nodes[item.nodeId]) return false
    const restored = cloneNode(item.beforeNode)
    editor.change(`撤销图层修改：${item.name}`, draft => {
      const target = draft.nodes[item.nodeId]
      if (!target) return
      target.name = restored.name
      target.transform = restored.transform
      target.width = restored.width
      target.height = restored.height
      target.opacity = restored.opacity
      target.radii = restored.radii
      target.fills = restored.fills
      target.strokes = restored.strokes
      target.visible = restored.visible
      target.locked = restored.locked
      if (target.kind === 'text' && restored.kind === 'text') {
        target.text = restored.text
        target.fontSize = restored.fontSize
        target.textStyle = restored.textStyle
      }
    })
    return true
  }

  if (item.changeType === 'added') {
    if (!editor.state.doc.nodes[item.nodeId]) return false
    editor.change(`撤销新增图层：${item.name}`, draft => {
      const purge = (id: string) => {
        const n = draft.nodes[id]
        if (n) {
          for (const cid of n.children) purge(cid)
          delete draft.nodes[id]
        }
      }
      for (const p of draft.pages) {
        p.children = p.children.filter(cid => cid !== item.nodeId)
      }
      for (const n of Object.values(draft.nodes)) {
        if (n.children.includes(item.nodeId)) {
          n.children = n.children.filter(cid => cid !== item.nodeId)
        }
      }
      purge(item.nodeId)
    })
    if (editor.state.selection.includes(item.nodeId)) {
      editor.select(editor.state.selection.filter(id => id !== item.nodeId))
    }
    return true
  }

  if (item.changeType === 'deleted') {
    if (!item.beforeNode || editor.state.doc.nodes[item.nodeId]) return false
    const restored = cloneNode(item.beforeNode)
    editor.change(`恢复被删图层：${item.name}`, draft => {
      draft.nodes[item.nodeId] = restored
      const parent = item.parentId ? draft.nodes[item.parentId] : undefined
      if (parent) {
        if (!parent.children.includes(item.nodeId)) {
          const idx = Math.min(item.childIndex ?? parent.children.length, parent.children.length)
          parent.children.splice(idx, 0, item.nodeId)
        }
      } else {
        const page = draft.pages.find(p => p.id === item.pageId) || draft.pages.find(p => p.id === editor.state.page) || draft.pages[0]
        if (page && !page.children.includes(item.nodeId)) {
          const idx = Math.min(item.childIndex ?? page.children.length, page.children.length)
          page.children.splice(idx, 0, item.nodeId)
        }
      }
    })
    return true
  }

  return false
}
