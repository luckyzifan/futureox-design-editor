import { SketchSelect } from './SketchSelect'
import { useEffect, useMemo, useState } from 'react'
import { isProtectedPage } from './protected-node'
import type { Editor } from './engine'
import type { CurveMode, DesignNode, Network } from './model'
import { apply, inverse, multiply, worldMatrix } from './geometry'
import { editablePointNetwork } from './editable-network'
import { changeCurveModes, explicitCurveMode, SKETCH_CURVE_MODES, anchorModeLabels } from './pen-geometry'
import { Settings, SquareRoundCorner } from 'lucide-react'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'
import { MixedNumberField } from './MixedNumberField'
import { NumberField } from './fields'
import { UnitNumberField } from './UnitNumberField'
import { translateVertices } from './utility-tools'
import { commitPendingEdits } from './pending-edits'
import { SKETCH_POINT_SNAP_STEPS } from './canvas-view'
import { sketchFrameDistance } from './sketch-frame-distance'
import { usePropertyText } from './property-interface-messages'
import { vectorNetworkStats, vertexDegree } from './vector-editing-depth'
import {
  editablePointCorners, pointCornerSmoothing, pointNetworkPatch,
  setEditablePointCorners, setEditablePointSmoothings, toggleEditablePointMaxCorners,
} from './vector-point-corners'
import { hasClosedVectorPath, readVectorFillRule, setSelectionFillRule, type VectorFillRule } from './vector-fill-rule'
import { selectedVectorVertexEntries, vertexIdsForNode } from './vector-vertex-key'
import './sketch-corner-controls.css'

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
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const [cornerSettings, setCornerSettings] = useState(false)
  const { doc, editingVertex, editingVertices, sketchPointSnap, snapPixels } = editor.state
  const network = useMemo(() => {
    try { return editablePointNetwork(node, true) } catch { return undefined }
  }, [node])
  const selectedIds = useMemo(
    () => vertexIdsForNode(selectedVectorVertexEntries(editingVertices, editingVertex), node.id),
    [editingVertex, editingVertices, node.id],
  )
  const corners = useMemo(() => network ? editablePointCorners(node, network, selectedIds) : undefined,
    [node, network, selectedIds])
  if (!network) return null
  const ids = new Set(selectedIds)
  const points = network.vertices.filter(point => ids.has(point.id))
  const cornerScale = corners?.[0]?.scale ?? 0
  const sharedRadius = corners?.every(corner => corner.radius === corners[0].radius) ? corners[0].radius : undefined
  const cornerSmoothings = corners?.map(corner => pointCornerSmoothing(node, corner))
  const sharedSmoothing = cornerSmoothings?.every(value => value === cornerSmoothings[0]) ? cornerSmoothings[0] : undefined
  const maxCorner = !!corners?.length && corners.every(corner => corner.radius === MAX_SKETCH_RADIUS)
  const frame = sketchFrameDistance(doc,node.id,editor.parentMap())?.frameId
  const world = worldMatrix(doc,node.id)
  const basis = frame ? multiply(inverse(worldMatrix(doc,frame)),world) : world
  const position = points.length === 1 ? apply(basis,points[0]) : null
  const readOnly = editor.readOnly || isProtectedPage(doc, editor.state.page)
  const enabled = !readOnly && editor.topSelection().includes(node.id) && !editor.state.busy && !editor.interactionActive
  const snap = sketchPointSnap ?? (snapPixels ? 1 : 0)
  const session = editor.sessionGeneration
  useEffect(() => {
    if (!enabled && cornerSettings) setCornerSettings(false)
  }, [enabled, cornerSettings])
  const ownsPoints = () => enabled && editor.state.doc === doc && editor.sessionGeneration === session &&
    (editor.state.tool === 'vector' || editor.state.tool === 'paint-bucket' || editor.state.tool === 'cut') && editor.topSelection().includes(node.id)
  function edit(label:string, applyEdit:(net:Network) => Network | undefined) {
    if (!ownsPoints() || !network) return
    const next = applyEdit(structuredClone(network))
    if (next) editor.update([node.id], n => Object.assign(n, pointNetworkPatch(n, next)), label)
  }
  const stats = vectorNetworkStats(network)
  const singleDegree = points.length === 1 ? vertexDegree(network, points[0].id) : 0
  return <section className="sketch-point-controls" data-testid="sketch-point-controls">
    <div className="vector-network-summary" data-testid="vector-network-summary">
      <span>{en ? `${stats.vertexCount} vertices · ${stats.edgeCount} edges` : `${stats.vertexCount} 顶点 · ${stats.edgeCount} 边`}</span>
      {stats.hubVertexIds.length > 0 && <span className="vector-hub-badge" data-testid="vector-hub-badge">{en ? `${stats.hubVertexIds.length} branch hubs` : `${stats.hubVertexIds.length} 处分叉`}</span>}
      {stats.filledFaceCount > 0 && <span>{en ? `${stats.filledFaceCount} filled faces` : `${stats.filledFaceCount} 个填色面`}</span>}
    </div>
    {position && <><h4>{en ? 'Position' : '位置'}{singleDegree >= 3 && <span className="vector-degree-chip" data-testid="vector-degree-chip">{en ? `${singleDegree} edges` : `${singleDegree} 条边`}</span>}</h4>
      <div className="field-grid">
        {(['x','y'] as const).map(axis => <NumberField key={axis} historyLabel="微移矢量节点" unit="length"
          label={axis.toUpperCase()} disabled={!enabled} value={position[axis]} onChange={value => {
            const local = apply(inverse(basis),{...position,[axis]:value})
            edit('微移矢量节点', net => translateVertices(net,[points[0].id],{x:local.x-points[0].x,y:local.y-points[0].y}))
          }}/>)}
      </div></>}
    <h4>{en ? 'Snapping' : '吸附'}</h4>
    <div className="sketch-point-options" role="group" aria-label={en ? 'Snap points' : '点吸附'}>
      {SKETCH_POINT_SNAP_STEPS.map((value, i) => {
        const label = (en ? ['No snapping','Full pixel','Half pixel','Quarter pixel']
          : ['没有像素对齐','对齐全像素','对齐半像素','对齐四分之一像素'])[i]
        return <button type="button" key={value} aria-label={label} title={label} aria-pressed={snap === value} disabled={!enabled}
          onClick={() => { if (enabled && commitPendingEdits(editor)) editor.set({sketchPointSnap:value}) }}>{['–','1','½','¼'][i]}</button>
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
    {corners && corners.length > 0 && cornerScale > 0 && (
      <div className="sketch-corner-controls sketch-point-corners"
        onKeyDown={event => {
          if (cornerSettings && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            setCornerSettings(false)
            event.stopPropagation()
          }
        }}>
        <div className="sketch-corner-heading">
          <h4>{en ? 'Corners' : '角'}<span> · {en ? 'Selected Point' : '选中点'}</span></h4>
          <button type="button" title={en ? 'Corner settings' : '圆角设置'}
            aria-label={en ? 'Corner settings' : '圆角设置'} aria-expanded={cornerSettings} disabled={!enabled}
            onClick={() => { if (enabled) setCornerSettings(!cornerSettings) }}><Settings size={14} /></button>
          <button type="button" title={en ? 'Toggle maximum corner radius' : '切换最大圆角'}
            aria-label={en ? 'Toggle maximum corner radius' : '切换最大圆角'}
            aria-pressed={maxCorner} disabled={!enabled}
            onPointerDown={event => event.preventDefault()}
            onClick={() => {
              if (!ownsPoints() || !commitPendingEdits(editor)) return
              editor.update([node.id], target => toggleEditablePointMaxCorners(target, corners), '最大圆角')
            }}><SquareRoundCorner size={15} /></button>
        </div>
        <div className="sketch-corner-main">
          {sharedRadius !== undefined
            ? <UnitNumberField label={en ? 'Corner radius' : '顶点圆角'} historyLabel="顶点圆角" diagnosticFamily={2}
              unit="length" unitScale={cornerScale} disabled={!enabled} value={sharedRadius} min={0} max={1e7}
              formatValue={value => value === MAX_SKETCH_RADIUS * cornerScale
                ? (en ? 'Max' : '最大') : String(+value.toFixed(2))}
              onChange={value => {
                if (!ownsPoints() || value === sharedRadius) return
                editor.update([node.id], target => setEditablePointCorners(target, corners, value), '修改矢量圆角')
              }} />
            : <MixedNumberField label={en ? 'Corner radius' : '顶点圆角'} historyLabel="顶点圆角" diagnosticFamily={2}
              unit="length" disabled={!enabled} min={0} max={1e7 * cornerScale} value={undefined} bases={corners.map(corner => corner.radius * cornerScale)}
              formatValue={value => value === MAX_SKETCH_RADIUS * cornerScale
                ? (en ? 'Max' : '最大') : String(+value.toFixed(2))}
              onChange={value => {
                if (!ownsPoints()) return
                editor.update([node.id], target => setEditablePointCorners(target, corners, value / cornerScale), '修改矢量圆角')
              }} />}
        </div>
        {cornerSettings && (sharedSmoothing !== undefined
          ? <NumberField historyLabel="圆角平滑 %" diagnosticFamily={2}
            unit="percent" label={tr('圆角平滑 %')} caption="%" disabled={!enabled} min={0} max={100}
            sliderLabel={en ? 'Smoothing' : '平滑度'} sliderResetValue={0} value={sharedSmoothing * 100}
            onChange={value => {
              if (!ownsPoints()) return
              editor.update([node.id], target => setEditablePointSmoothings(target, corners, value / 100), '圆角平滑 %')
            }} />
          : <MixedNumberField historyLabel="圆角平滑 %" diagnosticFamily={2}
            unit="percent" label={tr('圆角平滑 %')} caption="%" disabled={!enabled} min={0} max={100}
            bases={(cornerSmoothings ?? []).map(value => value * 100)} value={undefined}
            onChange={value => {
              if (!ownsPoints()) return
              editor.update([node.id], target => setEditablePointSmoothings(target, corners, value / 100), '圆角平滑 %')
            }} />)}
      </div>
    )}
    {hasClosedVectorPath(node) && (
      <label className="labeled-select" data-testid="vector-fill-rule">
        {en ? 'Fill Rule' : '填充规则'}
        <SketchSelect
          aria-label={en ? 'Fill Rule' : '填充规则'}
          value={readVectorFillRule(node) ?? 'nonzero'}
          disabled={!enabled || node.locked}
          onChange={event => {
            if (!ownsPoints()) return
            const rule = event.currentTarget.value as VectorFillRule
            setSelectionFillRule(editor, rule)
          }}
        >
          <option value="nonzero">{en ? 'Non-Zero' : '非零'}</option>
          <option value="evenodd">{en ? 'Even-Odd' : '奇偶'}</option>
        </SketchSelect>
      </label>
    )}
    <div className="vector-quick-tools">
      <button type="button" data-testid="vector-tool-paint" aria-pressed={editor.state.tool === 'paint-bucket'} disabled={!enabled} onClick={() => { if (enabled && commitPendingEdits(editor)) editor.set({ tool: editor.state.tool === 'paint-bucket' ? 'vector' : 'paint-bucket' }) }}>
        {en ? 'Paint Bucket' : '油漆桶填面'}
      </button>
      <button type="button" data-testid="vector-tool-scissors" aria-pressed={editor.state.tool === 'cut'} disabled={!enabled} onClick={() => { if (enabled && commitPendingEdits(editor)) editor.set({ tool: editor.state.tool === 'cut' ? 'vector' : 'cut' }) }}>
        {en ? 'Scissors' : '剪刀剪断'}
      </button>
    </div>
  </section>
}
