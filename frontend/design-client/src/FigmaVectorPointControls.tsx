import { useMemo } from 'react'
import { AlignmentControls } from './AlignmentControls'
import { useEditorReadOnly } from './editor-selectors'
import './figma-vector-edit.css'
import type { Editor } from './engine'
import type { CurveMode, DesignNode, Network, Stroke, StrokeMarker } from './model'
import { AppSelect } from './AppSelect'
import { applyEditableNetwork, editablePointNetwork } from './editable-network'
import { editablePointCorners, pointNetworkPatch, setEditablePointCorners } from './vector-point-corners'
import { changeCurveModes, explicitCurveMode } from './pen-geometry'
import { MixedNumberField } from './MixedNumberField'
import { UnitNumberField } from './UnitNumberField'
import { commitPendingEdits } from './pending-edits'
import { usePropertyText } from './property-interface-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { selectedVectorVertexEntries, vertexIdsForNode } from './vector-vertex-key'

const CAPS: readonly { value: Stroke['cap']; zh: string; en: string }[] = [
  { value: 'butt', zh: '平头', en: 'Flat' },
  { value: 'square', zh: '方头', en: 'Square' },
  { value: 'round', zh: '圆头', en: 'Round' },
]
const MARKERS: readonly { value: StrokeMarker; zh: string; en: string }[] = [
  { value: 'none', zh: '无', en: 'None' },
  { value: 'arrow', zh: '箭头', en: 'Arrow' },
  { value: 'triangle', zh: '三角', en: 'Triangle' },
  { value: 'reversed-triangle', zh: '反向三角', en: 'Reversed triangle' },
  { value: 'circle', zh: '圆形', en: 'Circle' },
  { value: 'open-circle', zh: '空心圆', en: 'Open circle' },
  { value: 'diamond', zh: '菱形', en: 'Diamond' },
  { value: 'square', zh: '方形', en: 'Square' },
  { value: 'open-square', zh: '空心方形', en: 'Open square' },
  { value: 'bar', zh: '横线', en: 'Bar' },
]

const modes: { mode: CurveMode; zh: string; en: string }[] = [
  { mode: 'straight', zh: '拐角', en: 'Corner' },
  { mode: 'independent', zh: '断开', en: 'No mirroring' },
  { mode: 'asymmetric', zh: '镜像角度', en: 'Mirror angle' },
  { mode: 'mirrored', zh: '平滑', en: 'Mirror angle and length' },
]

function VectorMirrorGlyph({ mode }: { mode: CurveMode }) {
  return (
    <svg width="20" height="16" viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {mode === 'straight' ? (
        <>
          <path d="M2.5 13.5 10 4.5l7.5 9" />
          <rect x="8.25" y="2.75" width="3.5" height="3.5" rx="0.6" fill="currentColor" stroke="none" />
        </>
      ) : mode === 'independent' ? (
        <>
          <path d="M2.5 13.5Q5.5 6 10 6Q15.5 8.5 17.5 13.5" />
          <path d="M3.5 3.5 10 6l6.5 3" strokeWidth="1.15" />
          <circle cx="3.5" cy="3.5" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="16.5" cy="9" r="1.4" fill="currentColor" stroke="none" />
          <rect x="8.25" y="4.25" width="3.5" height="3.5" rx="0.6" fill="currentColor" stroke="none" />
        </>
      ) : mode === 'asymmetric' ? (
        <>
          <path d="M2.5 13.5Q4.5 6 10 6Q16.5 6 17.5 13.5" />
          <path d="M5.5 6h12" strokeWidth="1.15" />
          <circle cx="5.5" cy="6" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="17.5" cy="6" r="1.4" fill="currentColor" stroke="none" />
          <rect x="8.25" y="4.25" width="3.5" height="3.5" rx="0.6" fill="currentColor" stroke="none" />
        </>
      ) : (
        <>
          <path d="M2.5 13.5Q4 6 10 6Q16 6 17.5 13.5" />
          <path d="M2.5 6h15" strokeWidth="1.15" />
          <circle cx="2.5" cy="6" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="17.5" cy="6" r="1.4" fill="currentColor" stroke="none" />
          <rect x="8.25" y="4.25" width="3.5" height="3.5" rx="0.6" fill="currentColor" stroke="none" />
        </>
      )}
    </svg>
  )
}

/** Anchor alignment, position, handle mirroring, and corner radius for Figma vector edit. Sketch keeps its own point card. */
export function FigmaVectorPointControls({ editor, node, styleScale, showAlignment = false }: {
  editor: Editor
  node: DesignNode
  styleScale: number
  showAlignment?: boolean
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const network = useMemo(() => {
    try { return editablePointNetwork(node, false) } catch { return undefined }
  }, [node])
  if (!network) return null
  const { editingVertex, editingVertices } = editor.state
  const ids = vertexIdsForNode(selectedVectorVertexEntries(editingVertices, editingVertex), node.id)
  const points = network.vertices.filter(point => ids.includes(point.id))
  const isActiveVectorTool = () =>
    editor.state.tool === 'vector' ||
    editor.state.tool === 'pen' ||
    editor.state.tool === 'bend' ||
    (!!editor.state.vectorEditLatched && ['paint-bucket', 'cut', 'vector-lasso', 'eraser'].includes(editor.state.tool))
  const activeVectorTool = isActiveVectorTool()
  const doc = editor.state.doc
  const protectedTarget = isProtectedPage(doc, editor.state.page) ||
    protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, editor.parentMap(doc))) !== null
  const enabled = editor.topSelection()[0] === node.id &&
    !readOnly &&
    !protectedTarget &&
    !editor.state.busy &&
    !editor.interactionActive &&
    activeVectorTool
  const canEditTarget = () => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive || !isActiveVectorTool()) return false
    const liveDoc = editor.state.doc
    if (isProtectedPage(liveDoc, editor.state.page)) return false
    return protectedNodeReason(liveDoc, node.id, createProtectedNodeScope(liveDoc, editor.parentMap(liveDoc))) === null
  }
  // Sharp rectangle anchors and closed straight contour anchors expose
  // per-vertex corner radii for both single and bulk multi-anchor edits.
  const corners = points.length > 0 ? editablePointCorners(node, network, points.map(point => point.id)) : undefined
  const firstCorner = corners?.[0]
  const cornerScale = firstCorner ? (firstCorner.kind === 'rectangle' ? 1 : firstCorner.scale) : 1
  const cornerValues = corners ? corners.map(item => (item.kind === 'rectangle' ? item.radius : item.radius * item.scale)) : []
  const sharedCornerValue = cornerValues.length > 0 && cornerValues.every(value => Math.abs(value - cornerValues[0]) <= 1e-6)
    ? cornerValues[0]
    : undefined
  const session = editor.sessionGeneration
  const radiusLabel = en ? 'Corner radius' : '顶点圆角'
  const applyCornerRadius = (value: number) => {
    if (!corners?.length || !firstCorner || !enabled || !canEditTarget() || editor.sessionGeneration !== session) return
    editor.update([node.id], draft => {
      setEditablePointCorners(draft, corners, firstCorner.kind === 'rectangle' ? value : value / cornerScale)
    }, '修改顶点圆角')
  }
  function edit(label: string, applyEdit: (net: Network) => Network | undefined) {
    if (!enabled || !network || !canEditTarget() || editor.state.doc.nodes[node.id] !== node ||
        editor.sessionGeneration !== session || editor.topSelection()[0] !== node.id) return
    const next = applyEdit(structuredClone(network))
    // Keep existing per-point corner radii when the anchor mode changes.
    // applyEditableNetwork deletes vectorGeometry, taking every radius with it.
    if (next) editor.update([node.id], draft => {
      const patch = pointNetworkPatch(draft, next)
      if (patch.kind === 'vector' && patch.vectorGeometry === undefined && patch.network) applyEditableNetwork(draft, next)
      else Object.assign(draft, patch)
    }, label)
  }
  const xValues = points.map(point => point.x * styleScale)
  const yValues = points.map(point => point.y * styleScale)
  const sharedAxis = (values: number[]) => values.length > 0 && values.every(value => Math.abs(value - values[0]) <= 1e-6) ? values[0] : undefined
  const sharedX = sharedAxis(xValues)
  const sharedY = sharedAxis(yValues)
  const movePoints = (axis: 'x' | 'y', displayValue: number) => {
    const nextValue = displayValue / styleScale
    if (!Number.isFinite(nextValue)) return
    edit('移动矢量锚点', net => {
      let changed = false
      for (const vertex of net.vertices) {
        if (!ids.includes(vertex.id)) continue
        const delta = nextValue - vertex[axis]
        if (Math.abs(delta) <= 1e-9) continue
        vertex[axis] = nextValue
        changed = true
        for (const edge of net.edges) {
          if (edge.from === vertex.id && edge.c1) edge.c1[axis] += delta
          if (edge.to === vertex.id && edge.c2) edge.c2[axis] += delta
        }
      }
      return changed ? net : undefined
    })
  }
  const endpointRoles = new Set<'start' | 'end'>()
  for (const point of points) {
    const incident = network.edges.filter(edge => edge.from === point.id || edge.to === point.id)
    if (incident.length !== 1) continue
    const edge = incident[0]
    if (edge.from === edge.to) continue
    endpointRoles.add(edge.from === point.id ? 'start' : 'end')
  }
  const primaryStrokeIndex = Math.max(0, node.strokes.findIndex(stroke => stroke.visible))
  const primaryStroke = node.strokes[primaryStrokeIndex]
  const restoreCanvasFocus = () => {
    if (typeof document === 'undefined') return
    document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
  }
  const updateStroke = (label: string, fn: (stroke: Stroke) => void) => {
    if (!enabled || !primaryStroke || !canEditTarget() || editor.sessionGeneration !== session ||
        editor.topSelection()[0] !== node.id) return
    if (!commitPendingEdits(editor)) return
    if (!canEditTarget() || editor.sessionGeneration !== session || editor.topSelection()[0] !== node.id) return
    const liveNode = editor.state.doc.nodes[node.id]
    if (!liveNode || !liveNode.strokes[primaryStrokeIndex]) return
    editor.update([node.id], draft => {
      const stroke = draft.strokes[primaryStrokeIndex]
      if (stroke) fn(stroke)
    }, label)
  }
  return <section className="vector-point-controls" data-testid="vector-point-controls" data-property-section="vector-anchors">
    {showAlignment && (
      <div className="vector-point-alignment" data-testid="figma-vector-alignment">
        <AlignmentControls editor={editor} compact vectorOnly />
      </div>
    )}
    <h4 className="vector-point-group-title">{en ? 'Position' : '位置'}</h4>
    {points.length > 0 ? <div className="vector-point-coordinates">
      {sharedX !== undefined ? <UnitNumberField historyLabel="锚点 X" diagnosticFamily={2} unit="length" unitScale={styleScale}
        label={en ? 'Anchor X' : '锚点 X'} caption="X" value={sharedX / styleScale} min={-1e6} max={1e6} disabled={!enabled}
        onChange={value => movePoints('x', value * styleScale)} /> : <MixedNumberField historyLabel="锚点 X" diagnosticFamily={2} unit="length"
        label={en ? 'Anchor X' : '锚点 X'} caption="X" value={undefined} min={-1e6 * styleScale} max={1e6 * styleScale} disabled={!enabled}
        bases={xValues} onChange={value => movePoints('x', value)} />}
      {sharedY !== undefined ? <UnitNumberField historyLabel="锚点 Y" diagnosticFamily={2} unit="length" unitScale={styleScale}
        label={en ? 'Anchor Y' : '锚点 Y'} caption="Y" value={sharedY / styleScale} min={-1e6} max={1e6} disabled={!enabled}
        onChange={value => movePoints('y', value * styleScale)} /> : <MixedNumberField historyLabel="锚点 Y" diagnosticFamily={2} unit="length"
        label={en ? 'Anchor Y' : '锚点 Y'} caption="Y" value={undefined} min={-1e6 * styleScale} max={1e6 * styleScale} disabled={!enabled}
        bases={yValues} onChange={value => movePoints('y', value)} />}
    </div> : <div className="vector-point-coordinates">
      <label className="number-field">
        <span>X</span>
        <input aria-label={en ? 'Anchor X' : '锚点 X'} disabled value="" placeholder="—" />
      </label>
      <label className="number-field">
        <span>Y</span>
        <input aria-label={en ? 'Anchor Y' : '锚点 Y'} disabled value="" placeholder="—" />
      </label>
    </div>}
    {points.length === 0 ? <p className="vector-point-empty">{en ? 'Select an anchor' : '选择一个锚点'}</p>
      : points.length > 1 ? <p className="vector-point-empty">{en ? `${points.length} anchors selected` : `已选择 ${points.length} 个锚点`}</p>
      : null}
    <h4 className="vector-point-group-title">{en ? 'Mirroring' : '镜像'}</h4>
    <div className="vector-point-modes" role="group" aria-label={en ? 'Mirroring' : '镜像'}>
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
          }}><VectorMirrorGlyph mode={item.mode} /></button>
      })}
    </div>
    {!corners?.length ? <label className="number-field">
      <span>{radiusLabel}</span>
      <input aria-label={radiusLabel} disabled value="" placeholder={points.length > 0 ? (en ? 'No corner' : '无圆角') : (en ? 'Select an anchor' : '选择锚点')} />
    </label> : sharedCornerValue !== undefined ? <UnitNumberField historyLabel="顶点圆角" diagnosticFamily={2} unit="length" unitScale={styleScale}
      label={radiusLabel} value={sharedCornerValue} min={0} max={1e7} disabled={!enabled}
      onChange={applyCornerRadius} />
      : <MixedNumberField historyLabel="顶点圆角" diagnosticFamily={2} unit="length"
        label={radiusLabel} value={undefined} min={0} max={1e7 * styleScale} disabled={!enabled}
        bases={cornerValues.map(value => value * styleScale)}
        onChange={value => applyCornerRadius(value / styleScale)} />}
    {primaryStroke && endpointRoles.size > 0 && <div className="vector-point-endpoints" data-testid="vector-point-endpoints">
      {(['start', 'end'] as const).filter(role => endpointRoles.has(role)).map(role => {
        const marker = (role === 'start' ? primaryStroke.startMarker : primaryStroke.endMarker) ?? 'none'
        const initialCap = role === 'start' ? primaryStroke.startCap : primaryStroke.endCap
        const activeCap = initialCap ?? primaryStroke.cap
        const roleLabel = role === 'start' ? (en ? 'Start point' : '起点') : (en ? 'End point' : '终点')
        return <div key={role} className="vector-point-endpoint" data-testid={`vector-point-endpoint-${role}`}>
          <h4>{roleLabel}</h4>
          <div className="vector-point-caps" role="group" aria-label={`${roleLabel} ${en ? 'cap' : '端点样式'}`}>
            {CAPS.map(cap => <button key={cap.value} type="button"
              aria-label={`${roleLabel} ${en ? cap.en : cap.zh}`}
              aria-pressed={activeCap === cap.value}
              data-testid={`vector-point-cap-${role}-${cap.value}`}
              disabled={!enabled} onClick={() => {
                updateStroke('修改矢量端点样式', stroke => {
                  if (role === 'start') stroke.startCap = cap.value
                  else stroke.endCap = cap.value
                })
                restoreCanvasFocus()
              }}>
              {en ? cap.en : cap.zh}
            </button>)}
          </div>
          <label className="labeled-select">{en ? 'Marker' : '箭头'}
            <AppSelect<StrokeMarker>
              ariaLabel={`${roleLabel} ${en ? 'marker' : '箭头'}`}
              triggerTestId={`vector-point-marker-${role}`}
              value={marker}
              disabled={!enabled}
              minMenuWidth={120}
              options={MARKERS.map(item => ({ value: item.value, label: en ? item.en : item.zh }))}
              onChange={next => {
                updateStroke('修改矢量端点箭头', stroke => {
                  if (role === 'start') {
                    if (next === 'none') delete stroke.startMarker
                    else stroke.startMarker = next
                  } else {
                    if (next === 'none') delete stroke.endMarker
                    else stroke.endMarker = next
                  }
                })
                restoreCanvasFocus()
              }}
            />
          </label>
        </div>
      })}
    </div>}
  </section>
}
