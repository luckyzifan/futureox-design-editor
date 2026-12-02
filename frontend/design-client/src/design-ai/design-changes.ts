/**
 * Live Canvas Design Changes Diff Engine (Figma edition of nomi-ai changes-panel-git).
 *
 * Captures lightweight layer snapshots before and after AI tool mutations and
 * computes structured added / modified / deleted layer diffs with property-level
 * Before → After comparisons (fill color swatches, text, geometry, radius, opacity).
 */
import type { Editor } from '../engine'
import type { DesignNode } from '../model'

export interface LayerSnapshot {
  id: string
  name: string
  kind: string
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

export function captureCanvasSnapshot(editor: Editor): Map<string, LayerSnapshot> {
  const map = new Map<string, LayerSnapshot>()
  const nodes = editor.state.doc.nodes
  for (const id of Object.keys(nodes)) {
    const n = nodes[id]
    if (!n) continue
    map.set(id, {
      id: n.id,
      name: n.name,
      kind: n.kind,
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
      })
    }
  }

  for (const [id, prev] of before.entries()) {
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
      })
    }
  }

  return changes.slice(0, 120)
}
