import { useMemo } from 'react'
import type { Editor } from './engine'
import type { CurveMode, DesignNode, Network } from './model'
import { applyEditableNetwork, editablePointNetwork } from './editable-network'
import { pointNetworkPatch } from './vector-point-corners'
import { editablePointCorner, setEditablePointCorner } from './vector-point-corners'
import { changeCurveModes, explicitCurveMode } from './pen-geometry'
import { UnitNumberField } from './UnitNumberField'
import { commitPendingEdits } from './pending-edits'
import { usePropertyText } from './property-interface-messages'

const modes: { mode: CurveMode; zh: string; en: string }[] = [
  { mode: 'straight', zh: '拐角', en: 'Corner' },
  { mode: 'independent', zh: '断开', en: 'No mirroring' },
  { mode: 'asymmetric', zh: '镜像角度', en: 'Mirror angle' },
  { mode: 'mirrored', zh: '平滑', en: 'Mirror angle and length' },
]

/** Anchor radius and handle mirroring for Figma vector edit. Sketch keeps its own point card. */
export function FigmaVectorPointControls({ editor, node, styleScale }: {
  editor: Editor
  node: DesignNode
  styleScale: number
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const network = useMemo(() => {
    try { return editablePointNetwork(node, false) } catch { return undefined }
  }, [node])
  if (!network) return null
  const { editingVertex, editingVertices } = editor.state
  const ids = editingVertices?.length ? editingVertices : editingVertex ? [editingVertex] : []
  const points = network.vertices.filter(point => ids.includes(point.id))
  const enabled = editor.topSelection()[0] === node.id && !editor.state.busy && !editor.interactionActive
    && editor.state.tool === 'vector'
  // A sharp rectangle anchor and a closed straight contour anchor both expose
  // a per-vertex radius. Curved/open anchors have no authored corner radius.
  const corner = points.length === 1 ? editablePointCorner(node, network, points[0].id) : undefined
  const cornerValue = corner ? (corner.kind === 'rectangle' ? corner.radius : corner.radius * corner.scale) : 0
  const session = editor.sessionGeneration
  const radiusLabel = en ? 'Radius' : '顶点圆角'
  function edit(label: string, applyEdit: (net: Network) => Network | undefined) {
    if (!enabled || editor.state.doc.nodes[node.id] !== node || editor.sessionGeneration !== session ||
        editor.state.tool !== 'vector' || editor.topSelection()[0] !== node.id) return
    const next = applyEdit(structuredClone(network!))
    // Keep existing per-point corner radii when the anchor mode changes.
    // applyEditableNetwork deletes vectorGeometry, taking every radius with it.
    if (next) editor.update([node.id], draft => {
      const patch = pointNetworkPatch(draft, next)
      if (patch.kind === 'vector' && patch.vectorGeometry === undefined && patch.network) applyEditableNetwork(draft, next)
      else Object.assign(draft, patch)
    }, label)
  }
  return <section className="vector-point-controls" data-testid="vector-point-controls" data-property-section="vector-anchors">
    <h3>{en ? 'Vector anchors' : '矢量锚点'}</h3>
    {points.length === 0 ? <p className="vector-point-empty">{en ? 'Select an anchor' : '选择一个锚点'}</p>
      : points.length > 1 ? <p className="vector-point-empty">{en ? `${points.length} anchors selected` : `已选择 ${points.length} 个锚点`}</p>
      : null}
    {corner === undefined ? <label className="number-field">
      <span>{radiusLabel}</span>
      <input aria-label={radiusLabel} disabled value="" placeholder={points.length === 1 ? (en ? 'No corner' : '无圆角') : points.length > 1 ? (en ? 'Multiple anchors' : '多个锚点') : (en ? 'Select an anchor' : '选择锚点')} />
    </label> : <UnitNumberField historyLabel="顶点圆角" diagnosticFamily={2} unit="length" unitScale={styleScale}
      label={radiusLabel} value={cornerValue} min={0} max={1e7}
      onChange={value => {
        if (!enabled || editor.sessionGeneration !== session || editor.state.tool !== 'vector') return
        editor.update([node.id], draft => {
          setEditablePointCorner(draft, corner, corner.kind === 'rectangle' ? value : value / corner.scale)
        }, '修改顶点圆角')
      }} />}
    <div className="vector-point-modes" role="group" aria-label={en ? 'Anchor handles' : '锚点手柄'}>
      {modes.map(item => {
        const label = en ? item.en : item.zh
        const active = points.length > 0 && points.every(point => {
          const explicit = explicitCurveMode(network, point.id)
          if (explicit) return explicit === item.mode
          const handles: { x: number; y: number }[] = []
          for (const edge of network.edges) {
            if (edge.from === point.id && edge.c1) handles.push({ x: edge.c1.x - point.x, y: edge.c1.y - point.y })
            if (edge.to === point.id && edge.c2) handles.push({ x: edge.c2.x - point.x, y: edge.c2.y - point.y })
          }
          let inferred: 'straight' | 'mirrored' | 'asymmetric' | 'independent' = 'straight'
          if (handles.length === 2) {
            const [a, b] = handles
            const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y)
            if (la > 1e-6 && lb > 1e-6) {
              const dot = (a.x * b.x + a.y * b.y) / (la * lb)
              if (dot < -0.999) inferred = Math.abs(la - lb) <= Math.max(1e-3, 1e-3 * Math.max(la, lb)) ? 'mirrored' : 'asymmetric'
              else inferred = 'independent'
            } else {
              inferred = 'independent'
            }
          } else if (handles.length > 0) {
            inferred = 'independent'
          }
          return inferred === item.mode
        })
        return <button type="button" key={item.mode} aria-label={label} title={en ? item.en : `${item.zh} · ${item.en}`}
          aria-pressed={active} disabled={!enabled || !points.length} data-testid={`vector-point-mode-${item.mode}`}
          onClick={() => {
            if (commitPendingEdits(editor)) edit('修改矢量锚点类型', net => changeCurveModes(net, ids, item.mode) ? net : undefined)
          }}>{label}</button>
      })}
    </div>
  </section>
}
