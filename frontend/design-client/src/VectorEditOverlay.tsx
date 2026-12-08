import { useMemo, useRef } from 'react'
import type { Editor, Tool } from './engine'
import { editableNetwork } from './editable-network'
import { add, matrixString, sub } from './geometry'
import type { DesignNode, Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { rotateCopiesTargetIsCurrent } from './sketch-rotate-copies'
import {
  computeRotateCopyPreviewOutlines,
  vectorNetworkStats,
  type RotateCopiesPreviewState,
  type ScissorsHoverHit,
} from './vector-editing-depth'

export function VectorEditBar({
  editor,
  node,
  tool,
  locale,
}: {
  editor: Editor
  node: DesignNode
  tool: Tool
  locale: 'zh-CN' | 'en'
}) {
  const en = locale === 'en'
  const stats = useMemo(() => {
    try {
      return vectorNetworkStats(editableNetwork(node))
    } catch {
      return null
    }
  }, [node])

  const switchTool = (next: Tool) => {
    if (!commitPendingEdits(editor)) return
    if (next === 'select') {
      editor.set({ tool: 'select', editingVertex: null, editingVertices: [] })
      return
    }
    editor.set({ tool: next })
  }

  const tools: { id: Tool; label: string; title: string; glyph: string }[] = [
    { id: 'vector', label: en ? 'Nodes' : '锚点', title: en ? 'Edit vertices & handles (Enter)' : '编辑锚点与手柄（Alt+点击从锚点分叉）', glyph: '◇' },
    { id: 'pen', label: en ? 'Branch' : '钢笔分叉', title: en ? 'Pen tool — branch 3+ edges from any vertex (P)' : '钢笔工具：从任意顶点分叉连接多条边 (P)', glyph: '✒' },
    { id: 'bend', label: en ? 'Bend' : '弯折', title: en ? 'Bend path segment directly' : '直接拖弯路径边', glyph: '⌒' },
    { id: 'paint-bucket', label: en ? 'Bucket' : '油漆桶', title: en ? 'Toggle fill on closed Vector Network faces (B)' : '点击闭合面独立填色/取消填色', glyph: '▧' },
    { id: 'cut', label: en ? 'Scissors' : '剪刀', title: en ? 'Cut path edge at hovered point (X)' : '悬停并点击剪断路径边 (X)', glyph: '✂' },
  ]

  return (
    <div
      className="vector-edit-bar"
      data-testid="vector-edit-toolbar"
      role="toolbar"
      aria-label={en ? 'Vector network editing' : '矢量网络编辑工具栏'}
      onPointerDown={e => e.stopPropagation()}
    >
      <div className="vector-edit-bar-tools">
        {tools.map(item => (
          <button
            key={item.id}
            type="button"
            className={tool === item.id ? 'active' : undefined}
            aria-pressed={tool === item.id}
            title={item.title}
            onClick={() => switchTool(item.id)}
          >
            <span aria-hidden="true">{item.glyph}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
      {stats && (
        <span className="vector-edit-bar-stats" data-testid="vector-network-stats">
          {en
            ? `${stats.vertexCount}V · ${stats.edgeCount}E${stats.hubVertexIds.length ? ` · ${stats.hubVertexIds.length} hub` : ''}${stats.filledFaceCount ? ` · ${stats.filledFaceCount} face` : ''}`
            : `${stats.vertexCount} 点 · ${stats.edgeCount} 边${stats.hubVertexIds.length ? ` · ${stats.hubVertexIds.length} 分叉` : ''}${stats.filledFaceCount ? ` · ${stats.filledFaceCount} 填面` : ''}`}
        </span>
      )}
      <button
        type="button"
        className="vector-edit-bar-done"
        onClick={() => switchTool('select')}
      >
        {en ? 'Done' : '完成'}
      </button>
    </div>
  )
}

export function ScissorsHoverOverlay({
  hit,
  zoom,
}: {
  hit: ScissorsHoverHit
  zoom: number
}) {
  return (
    <g
      data-testid="scissors-hover-edge"
      data-node-id={hit.nodeId}
      data-edge-id={hit.edgeId}
      pointerEvents="none"
    >
      <g transform={matrixString(hit.matrix)}>
        <path
          d={hit.d}
          fill="none"
          stroke="#ef4444"
          strokeWidth={3 / zoom}
          strokeLinecap="round"
          opacity={0.92}
        />
      </g>
      <circle
        data-testid="scissors-cut-marker"
        cx={hit.cutPointWorld.x}
        cy={hit.cutPointWorld.y}
        r={5 / zoom}
        fill="#ffffff"
        stroke="#ef4444"
        strokeWidth={1.75 / zoom}
      />
      <path
        d={`M${hit.cutPointWorld.x - 3 / zoom} ${hit.cutPointWorld.y - 3 / zoom} L${hit.cutPointWorld.x + 3 / zoom} ${hit.cutPointWorld.y + 3 / zoom} M${hit.cutPointWorld.x + 3 / zoom} ${hit.cutPointWorld.y - 3 / zoom} L${hit.cutPointWorld.x - 3 / zoom} ${hit.cutPointWorld.y + 3 / zoom}`}
        stroke="#ef4444"
        strokeWidth={1.25 / zoom}
      />
    </g>
  )
}

export function RotateCopiesPreviewOverlay({
  editor,
  preview,
  zoom,
  pivotPoint,
  onMovePivot,
  locale,
}: {
  editor: Editor
  preview: RotateCopiesPreviewState
  zoom: number
  pivotPoint: (event: React.PointerEvent<SVGGElement>) => Point
  onMovePivot: (center: Point) => void
  locale: 'zh-CN' | 'en'
}) {
  const current = rotateCopiesTargetIsCurrent(editor, preview.target)
  const items = useMemo(
    () => (current ? computeRotateCopyPreviewOutlines(preview.target, preview.copies, preview.center) : []),
    [current, preview.target, preview.copies, preview.center],
  )
  const pivotDrag = useRef<{ pointer: number; center: Point; grab: Point } | null>(null)
  if (!current || !items.length) return null
  const c = preview.center
  const move = (event: React.PointerEvent<SVGGElement>) => {
    const active = pivotDrag.current
    if (active?.pointer !== event.pointerId) return
    event.stopPropagation()
    onMovePivot(add(active.center, sub(pivotPoint(event), active.grab)))
  }
  const cancel = (event: React.PointerEvent<SVGGElement>) => {
    const active = pivotDrag.current
    if (active?.pointer !== event.pointerId) return
    event.stopPropagation()
    pivotDrag.current = null
    onMovePivot(active.center)
  }
  return (
    <g data-testid="rotate-copies-preview-overlay">
      {items.map(item => (
        <g key={item.copyIndex} data-testid="rotate-copies-ghost" pointerEvents="none">
          <line
            x1={c.x}
            y1={c.y}
            x2={item.centroid.x}
            y2={item.centroid.y}
            stroke="#0d99ff"
            strokeWidth={1 / zoom}
            strokeDasharray={`${3 / zoom} ${3 / zoom}`}
            opacity={0.45}
          />
          {item.polygons.map((poly, pi) => (
            <polygon
              key={pi}
              points={poly.map(p => `${p.x},${p.y}`).join(' ')}
              fill="#0d99ff18"
              stroke="#0d99ff"
              strokeWidth={1.25 / zoom}
              strokeDasharray={`${4 / zoom} ${2.5 / zoom}`}
            />
          ))}
        </g>
      ))}
      <g
        data-testid="rotate-copies-pivot"
        transform={`translate(${c.x} ${c.y})`}
        style={{ cursor: 'move' }}
        onPointerDown={e => {
          e.stopPropagation()
          if (e.button !== 0 || !e.isPrimary || pivotDrag.current) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          pivotDrag.current = { pointer: e.pointerId, center: c, grab: pivotPoint(e) }
        }}
        onPointerMove={move}
        onPointerUp={e => {
          if (pivotDrag.current?.pointer !== e.pointerId) return
          move(e)
          pivotDrag.current = null
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      >
        <circle r={12 / zoom} fill="transparent" pointerEvents="all" />
        <circle r={6 / zoom} fill="#ffffff" stroke="#0d99ff" strokeWidth={1.5 / zoom} />
        <path
          d={`M${-10 / zoom} 0 H${10 / zoom} M0 ${-10 / zoom} V${10 / zoom}`}
          fill="none"
          stroke="#0d99ff"
          strokeWidth={1.25 / zoom}
        />
        <title>{locale === 'en' ? 'Drag to move Rotate Copies pivot center' : '拖动调整旋转副本中心点'}</title>
      </g>
    </g>
  )
}
