import { useMemo } from 'react'
import type { Editor } from './engine'
import type { CurveMode, DesignNode, Network } from './model'
import { apply, inverse, multiply, worldMatrix } from './geometry'
import { editableNetwork, applyEditableNetwork } from './editable-network'
import { changeCurveModes, explicitCurveMode, SKETCH_CURVE_MODES, anchorModeLabels } from './pen-geometry'
import { NumberField } from './fields'
import { UnitNumberField } from './UnitNumberField'
import { translateVertices } from './utility-tools'
import { commitPendingEdits } from './pending-edits'
import { sketchFrameDistance } from './sketch-frame-distance'
import { usePropertyText } from './property-interface-messages'
import { vectorNetworkStats, vertexDegree } from './vector-editing-depth'
import { edit_vector_corners_json } from './generated/design-kernel/design_kernel'

function PointGlyph({ mode }: { mode: CurveMode }) {
  return <svg width="21" height="19" viewBox="0 0 22 20" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden>
    {mode === 'straight' ? <path d="M2 16 11 6l9 10"/> : <>
      <path d={mode === 'independent' ? 'M2 16Q6 5 11 6Q18 10 20 16' : 'M2 16Q3 6 11 6Q19 6 20 16'} />
      <path d={mode === 'independent' ? 'M3 4 11 6l8 5' : mode === 'asymmetric' ? 'M6 6h14' : 'M2 6h18'} />
    </>}
    <rect x="9" y="4" width="4" height="4" fill="currentColor"/>
  </svg>
}

export function SketchPointControls({editor,node}: {editor:Editor; node:DesignNode}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const { doc, editingVertex, editingVertices, sketchPointSnap, snapPixels } = editor.state
  const network = useMemo(() => {
    try { return editableNetwork(node,true) } catch { return undefined }
  }, [node])
  if (!network) return null
  const ids = new Set(editingVertices?.length ? editingVertices : editingVertex ? [editingVertex] : [])
  const points = network.vertices.filter(point => ids.has(point.id))
  const frame = sketchFrameDistance(doc,node.id,editor.parentMap())?.frameId
  const world = worldMatrix(doc,node.id)
  const basis = frame ? multiply(inverse(worldMatrix(doc,frame)),world) : world
  const position = points.length === 1 ? apply(basis,points[0]) : null
  const enabled = editor.topSelection()[0] === node.id && !editor.state.busy && !editor.interactionActive
  const snap = sketchPointSnap ?? (snapPixels ? 1 : 0)
  const session = editor.sessionGeneration
  function edit(label:string, applyEdit:(net:Network) => Network | undefined) {
    if (!enabled || editor.state.doc !== doc || editor.sessionGeneration !== session ||
        editor.state.tool !== 'vector' || editor.topSelection()[0] !== node.id) return
    const next = applyEdit(structuredClone(network!))
    if (next) editor.update([node.id], n => applyEditableNetwork(n,next), label)
  }
  const stats = vectorNetworkStats(network)
  const singleDegree = points.length === 1 ? vertexDegree(network, points[0].id) : 0
  const cornerSource = node.vectorGeometry?.cornerSource
  const cornerIndex = points.length === 1 && cornerSource
    ? cornerSource.network.vertices.findIndex(vertex => vertex.id === points[0].id) : -1
  const cornerScale = cornerIndex >= 0 && cornerSource ? Math.min(...cornerSource.scale) : 1
  return <section className="sketch-point-controls" data-testid="sketch-point-controls">
    <div className="vector-network-summary" data-testid="vector-network-summary">
      <span>{en ? `${stats.vertexCount} vertices · ${stats.edgeCount} edges` : `${stats.vertexCount} 顶点 · ${stats.edgeCount} 边`}</span>
      {stats.hubVertexIds.length > 0 && <span className="vector-hub-badge" data-testid="vector-hub-badge">{en ? `${stats.hubVertexIds.length} branch hubs` : `${stats.hubVertexIds.length} 处分叉`}</span>}
      {stats.filledFaceCount > 0 && <span>{en ? `${stats.filledFaceCount} filled faces` : `${stats.filledFaceCount} 个填色面`}</span>}
    </div>
    {position && <><h4>{en ? 'Position' : '位置'}{singleDegree >= 3 && <span className="vector-degree-chip" data-testid="vector-degree-chip">{en ? `${singleDegree} edges` : `${singleDegree} 条边`}</span>}</h4>
      <div className="field-grid">
        {(['x','y'] as const).map(axis => <NumberField key={axis} historyLabel="微移矢量节点" unit="length"
          label={axis.toUpperCase()} value={position[axis]} onChange={value => {
            const local = apply(inverse(basis),{...position,[axis]:value})
            edit('微移矢量节点', net => translateVertices(net,[points[0].id],{x:local.x-points[0].x,y:local.y-points[0].y}))
          }}/>)}
      </div></>}
    <h4>{en ? 'Snapping' : '吸附'}</h4>
    <div className="sketch-point-options" role="group" aria-label={en ? 'Snap points' : '点吸附'}>
      {([0, 1, 0.5, 0.25] as const).map((value, i) => {
        const label = (en ? ['No snapping','Full pixel','Half pixel','Quarter pixel']
          : ['没有像素对齐','对齐全像素','对齐半像素','对齐四分之一像素'])[i]
        return <button type="button" key={value} aria-label={label} title={label} aria-pressed={snap === value}
          onClick={() => { if (commitPendingEdits(editor)) editor.set({sketchPointSnap:value}) }}>{['–','1','½','¼'][i]}</button>
      })}
    </div>
    <h4>{en ? 'Point type' : '点类型'}</h4>
    <div className="sketch-point-options" role="group" aria-label={en ? 'Point type' : '点类型'}>
      {SKETCH_CURVE_MODES.map((mode,i) => {
        const label = anchorModeLabels[mode][en ? 1 : 0]
        const active = points.length > 0 && points.every(p => {
          const inferred = network.edges.some(edge => edge.from === p.id && edge.c1 || edge.to === p.id && edge.c2)
            ? 'independent' : 'straight'
          return (explicitCurveMode(network,p.id) ?? inferred) === mode
        })
        return <button type="button" key={mode} aria-label={label} title={label+' · '+(i+1)}
          aria-pressed={active} disabled={!enabled || !points.length}
          onClick={() => { if (commitPendingEdits(editor)) edit('修改矢量锚点类型',
            net => changeCurveModes(net,Array.from(ids),mode) ? net : undefined) }}>
          <PointGlyph mode={mode}/>
        </button>
      })}
    </div>
    {cornerIndex >= 0 && cornerSource && cornerScale > 0 && (
      <UnitNumberField label={en ? 'Corner radius' : '顶点圆角'} historyLabel="顶点圆角" diagnosticFamily={2}
        unit="length" unitScale={cornerScale} value={cornerSource.radii[cornerIndex]} min={0} max={1e7}
        onChange={value => {
          if (!enabled) return
          editor.update([node.id], target => {
            const geometry = target.vectorGeometry
            const current = geometry?.cornerSource
            if (!geometry || !current || cornerIndex >= current.radii.length) return
            const radii = current.radii.map((old, index) => index === cornerIndex ? value : old)
            target.vectorGeometry = JSON.parse(edit_vector_corners_json(
              JSON.stringify(geometry), Float64Array.from(radii), current.smoothing,
            ))
          }, '修改矢量圆角')
        }} />
    )}
    <div className="vector-quick-tools">
      <button type="button" data-testid="vector-tool-paint" disabled={!enabled} onClick={() => { if (commitPendingEdits(editor)) editor.set({ tool: 'paint-bucket' }) }}>
        {en ? 'Paint Bucket' : '油漆桶填面'}
      </button>
      <button type="button" data-testid="vector-tool-scissors" disabled={!enabled} onClick={() => { if (commitPendingEdits(editor)) editor.set({ tool: 'cut' }) }}>
        {en ? 'Scissors' : '剪刀剪断'}
      </button>
    </div>
  </section>
}
