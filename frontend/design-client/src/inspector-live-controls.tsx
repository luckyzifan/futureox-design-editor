import { useCallback, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import type { Editor } from './engine'
import type { ParentMap } from './geometry'
import type { DesignDocument, DesignNode, GradientBlur, Matrix } from './model'
import { CalculatedDimension, NumberField } from './fields'
import { UnitNumberField } from './UnitNumberField'
import { propertyUnits, type PropertyUnits } from './property-units'
import { canAutoPinChild } from './layout-constraints'
import { isRelativeNumericExpression, type NumericVariables } from './numeric-expression'
import { sketchAnchorSize, sketchNumericAnchor } from './sketch-numeric-anchor'
import { resizeNodeDimension, selectionMetric, setNodePosition } from './selection-properties'
import { rotateNode, rotateNodeAroundWorld, selectionLocalBounds, selectionParentBounds } from './canvas-view'
import { getLiveTextGeometry, subscribeLiveTextGeometry } from './live-text-geometry'
import { nodeDegreesForPanelAngle, panelRotationDegrees, nodeFlipVertical } from './rotation-field'
import { formatAngleDegrees } from './selection-handles'
import { repinSelectionPivot, selectionPivotWorld } from './selection-pivot'
import { sketchFrameEdges, type SketchFrameDistance } from './sketch-frame-distance'
import { usePropertyText } from './property-interface-messages'
import { BlurEffectPanel } from './BlurEffectPanel'

type ResolveInput = ComponentProps<typeof NumberField>['resolveInput']
type PositionOffset = { x: number; y: number }
type UpdateBounds = (edit: (node: DesignNode) => void, label?: string) => void
type LiveOverlay = { transform?: Matrix; width?: number; height?: number }

function overlayLiveNode(node: DesignNode, live: LiveOverlay | undefined): DesignNode {
  if (!live) return node
  return {
    ...node,
    ...(live.transform ? { transform: live.transform } : {}),
    ...(live.width !== undefined ? { width: live.width } : {}),
    ...(live.height !== undefined ? { height: live.height } : {}),
  }
}

function sketchGeometryVariables(
  doc: DesignDocument,
  nodeId: string,
  liveNode: DesignNode,
  units: PropertyUnits,
  positionOffset: PositionOffset,
): NumericVariables {
  const bounds = selectionParentBounds(doc, nodeId)
  return {
    w: selectionMetric(liveNode, 'width', doc, units),
    h: selectionMetric(liveNode, 'height', doc, units),
    x: (bounds.x + positionOffset.x) * units.parentX,
    y: (bounds.y + positionOffset.y) * units.parentY,
  }
}

function useLiveOverlay(
  editor: Editor,
  activeNodeId: string | undefined,
  page: string,
  documentId: string,
  doc: DesignDocument,
  node: DesignNode,
  parents: ParentMap,
) {
  const subscribeText = useCallback((listener: () => void) => subscribeLiveTextGeometry(editor, listener), [editor])
  const patch = useSyncExternalStore(editor.subscribeLiveGeometry, () => {
    const liveGeometry = editor.liveGeometry
    return activeNodeId && liveGeometry && editor.interactionActive
      && liveGeometry.session === editor.sessionGeneration && liveGeometry.page === page
      && liveGeometry.documentId === documentId
      ? liveGeometry.patches[activeNodeId] : undefined
  })
  const liveTextGeometry = useSyncExternalStore(subscribeText, () => {
    const live = getLiveTextGeometry(editor)
    return activeNodeId && live && !editor.interactionActive
      && live.session === editor.sessionGeneration && live.page === page
      && live.documentId === documentId && live.nodeId === activeNodeId
      ? live : undefined
  })
  const liveNode = overlayLiveNode(node, patch ?? liveTextGeometry)
  let geometryDocument = doc
  if (liveNode !== node) {
    const nodes = Object.create(doc.nodes) as DesignDocument['nodes']
    Object.defineProperty(nodes, node.id, { value: liveNode, enumerable: true, configurable: true, writable: true })
    geometryDocument = { ...doc, nodes }
  }
  return { liveNode, geometryDocument, units: propertyUnits(geometryDocument, node.id, parents) }
}

export function LivePositionFields({
  editor, node, doc, page, activeNodeId, parents, positionOffset, sketch, resolveX, resolveY, updateBounds,
}: {
  editor: Editor
  node: DesignNode
  doc: DesignDocument
  page: string
  activeNodeId?: string
  parents: ParentMap
  positionOffset: { x: number; y: number }
  sketch: boolean
  resolveX?: ResolveInput
  resolveY?: ResolveInput
  updateBounds: UpdateBounds
}) {
  const live = useLiveOverlay(editor, activeNodeId, page, doc.id, doc, node, parents)
  const bounds = selectionParentBounds(live.geometryDocument, node.id)
  const variables = sketchGeometryVariables(live.geometryDocument, node.id, live.liveNode, live.units, positionOffset)
  return <>
    <NumberField historyLabel="X" diagnosticFamily={2} unit="length" label="X" value={(bounds.x + positionOffset.x) * live.units.parentX}
      resolveInput={sketch ? resolveX : undefined} variables={sketch ? variables : undefined}
      onChange={v => updateBounds(target => setNodePosition(target, 'x', v - positionOffset.x * live.units.parentX, editor.state.doc, live.units))} />
    <NumberField historyLabel="Y" diagnosticFamily={2} unit="length" label="Y" value={(bounds.y + positionOffset.y) * live.units.parentY}
      resolveInput={sketch ? resolveY : undefined} variables={sketch ? variables : undefined}
      onChange={v => updateBounds(target => setNodePosition(target, 'y', v - positionOffset.y * live.units.parentY, editor.state.doc, live.units))} />
  </>
}

export function LiveFrameEdgeFields({
  editor, node, doc, page, activeNodeId, parents, frameDistance, frameNode, disabled, writeFrameEdge,
}: {
  editor: Editor
  node: DesignNode
  doc: DesignDocument
  page: string
  activeNodeId?: string
  parents: ParentMap
  frameDistance?: SketchFrameDistance
  frameNode?: DesignNode
  disabled: boolean
  writeFrameEdge: (edge: 'right' | 'bottom', value: number) => void
}) {
  const { locale, tr } = usePropertyText()
  const live = useLiveOverlay(editor, activeNodeId, page, doc.id, doc, node, parents)
  if (!frameDistance || !frameNode) return null
  const position = selectionParentBounds(live.geometryDocument, node.id)
  const edges = sketchFrameEdges(position, frameDistance, frameNode)
  return <fieldset className="geometry-frame-edges" disabled={disabled}>
    <NumberField historyLabel="距画框右边" diagnosticFamily={2} unit="length" label={tr("距画框右边")} caption={locale === 'en' ? 'R' : '右'}
      value={edges.right * live.units.parentX} onChange={value => writeFrameEdge('right', value)} />
    <NumberField historyLabel="距画框下边" diagnosticFamily={2} unit="length" label={tr("距画框下边")} caption={locale === 'en' ? 'B' : '下'}
      value={edges.bottom * live.units.parentY} onChange={value => writeFrameEdge('bottom', value)} />
  </fieldset>
}

export function LiveDimensionField({
  editor, node, doc, page, activeNodeId, parents, field, uiMode, constraintParent, constraintFlow, updateBounds, positionOffset = { x: 0, y: 0 },
}: {
  editor: Editor
  node: DesignNode
  doc: DesignDocument
  page: string
  activeNodeId?: string
  parents: ParentMap
  field: 'width' | 'height'
  uiMode: 'figma' | 'sketch'
  constraintParent?: DesignNode
  constraintFlow: boolean
  updateBounds: UpdateBounds
  positionOffset?: PositionOffset
}) {
  const live = useLiveOverlay(editor, activeNodeId, page, doc.id, doc, node, parents)
  const label = field === 'width' ? 'W' : 'H'
  const value = selectionMetric(live.liveNode, field, live.geometryDocument, live.units)
  const variables = sketchGeometryVariables(live.geometryDocument, node.id, live.liveNode, live.units, positionOffset)
  if (field === 'height' && node.board?.kind === 'code-block') return <CalculatedDimension label={label} value={value} />
  if (node.sizing?.[field] === 'relative' && !node.sizing.absolute &&
      (constraintParent?.layout?.mode === 'horizontal' || constraintParent?.layout?.mode === 'vertical' || constraintParent?.layout?.mode === 'grid'))
    return <CalculatedDimension label={label} value={value} />
  const scale = field === 'width' ? live.units.parentX : live.units.parentY
  const parentNode = constraintParent ? live.geometryDocument.nodes[constraintParent.id] ?? constraintParent : undefined
  const parentSize = parentNode && (!constraintFlow || node.sizing?.absolute) && (parentNode.kind === 'frame' || parentNode.kind === 'group')
    ? Math.max(parentNode[field], parentNode.kind === 'group' ? selectionLocalBounds(live.geometryDocument, parentNode.id)[field] : 0) * scale : undefined
  return <NumberField historyLabel={label} diagnosticFamily={field === 'width' ? 3 : 4} unit="length" label={label}
    value={value} min={0.01} liveDimensionSteps={uiMode === 'sketch'} variables={uiMode === 'sketch' ? variables : undefined}
    resolveInput={uiMode === 'sketch' ? (text, original) => {
      const suffix = sketchNumericAnchor(text, field)
      if (!suffix) {
        if (parentSize !== undefined && text.includes('%') && !isRelativeNumericExpression(text)) {
          return { value: sketchAnchorSize(text, original, parentSize, variables) }
        }
        return
      }
      if (suffix.anchor && constraintFlow && !node.sizing?.absolute)
        throw new Error('层叠布局控制该图层的位置')
      return { value: sketchAnchorSize(suffix.expression, original, parentSize, variables),
        commit: v => updateBounds(target => resizeNodeDimension(target, field, v, editor.state.doc, undefined, suffix.anchor)) }
    } : undefined}
    onChange={v => updateBounds(target => {
      const pins = uiMode === 'sketch' && constraintParent && canAutoPinChild(constraintParent, target) ? target.constraints : undefined
      resizeNodeDimension(target, field, v, editor.state.doc, undefined, pins)
    })} />
}

export function RotationAngleField({
  editor, node, activeNodeId, page, documentId, parents, uiMode, label, update,
}: {
  editor: Editor
  node: DesignNode
  activeNodeId?: string
  page: string
  documentId: string
  parents: ParentMap
  uiMode: 'figma' | 'sketch'
  label: string
  update: (fn: (node: DesignNode) => void) => void
}) {
  const liveText = useSyncExternalStore(editor.subscribeLiveRotation, () => {
    const live = editor.liveRotation
    return activeNodeId && live && editor.interactionActive
      && live.session === editor.sessionGeneration && live.page === page && live.documentId === documentId
      ? live.textById[activeNodeId] : undefined
  })
  const selectionPivot = useSyncExternalStore(editor.subscribeSelectionPivot, () => editor.selectionPivot)
  const trimmedLiveText = liveText?.trim()
  const parsedLiveAngle = trimmedLiveText ? Number(trimmedLiveText) : Number.NaN
  const angle = Number.isFinite(parsedLiveAngle) ? parsedLiveAngle : panelRotationDegrees(node.transform, uiMode, node.id)
  const anglePivot = selectionPivot?.visible ? selectionPivotWorld(editor) : null
  const flipV = nodeFlipVertical(node.transform, node.id)
  return <NumberField historyLabel="旋转 °" diagnosticFamily={2} unit="angle" label={label}
    caption="∠" formatValue={formatAngleDegrees} value={angle}
    onChange={v => {
      const beforeVersion = editor.state.version
      update(target => anglePivot
        ? rotateNodeAroundWorld(editor.state.doc, target, nodeDegreesForPanelAngle(v, uiMode, flipV), anglePivot, parents)
        : rotateNode(target, nodeDegreesForPanelAngle(v, uiMode, flipV), selectionLocalBounds(editor.state.doc, target.id)))
      if (selectionPivot?.visible && anglePivot) repinSelectionPivot(editor, anglePivot, editor.state.version !== beforeVersion)
    }} />
}

export function RotationOriginButton({
  editor, disabled, title, ariaLabel, onClick, children,
}: {
  editor: Editor
  disabled?: boolean
  title: string
  ariaLabel: string
  onClick: () => void
  children: ReactNode
}) {
  const selectionPivot = useSyncExternalStore(editor.subscribeSelectionPivot, () => editor.selectionPivot)
  return <button type="button" aria-label={ariaLabel} title={title}
    aria-pressed={!!selectionPivot?.visible} disabled={disabled} onClick={onClick}>{children}</button>
}

function useLiveBlur(
  editor: Editor,
  activeNodeId: string | undefined,
  page: string,
  documentId: string,
  effectId: string,
) {
  return useSyncExternalStore(editor.subscribeLiveBlur, () => {
    const live = editor.liveBlur
    return activeNodeId && live && editor.interactionActive
      && live.session === editor.sessionGeneration && live.page === page
      && live.documentId === documentId && live.nodeId === activeNodeId && live.effectId === effectId
      ? live : undefined
  })
}

export function LiveBlurEffectPanel({
  editor, activeNodeId, page, documentId, effectId, readout, ...props
}: ComponentProps<typeof BlurEffectPanel> & {
  editor: Editor
  activeNodeId?: string
  page: string
  documentId: string
  effectId: string
}) {
  const liveReadout = useLiveBlur(editor, activeNodeId, page, documentId, effectId)
  return <BlurEffectPanel {...props} editor={editor} nodeId={activeNodeId} readout={readout ?? liveReadout} />
}

export function LiveZoomBlurCenterFields({
  editor, activeNodeId, page, documentId, effectId, center, onChange,
}: {
  editor: Editor
  activeNodeId?: string
  page: string
  documentId: string
  effectId: string
  center: [number, number]
  onChange: (axis: 0 | 1, value: number) => void
}) {
  const { tr } = usePropertyText()
  const live = useLiveBlur(editor, activeNodeId, page, documentId, effectId)
  const values = live?.zoomCenter ?? center
  return <>
    {([0, 1] as const).map(axis => <NumberField key={axis}
      label={tr(axis === 0 ? '焦点 X %' : '焦点 Y %')} historyLabel="缩放模糊焦点" unit="number"
      diagnosticFamily={2} min={-1e8} max={1e8} value={values[axis] * 100}
      onChange={v => onChange(axis, v)} />)}
  </>
}

export function LiveGradientBlurFields({
  editor, activeNodeId, page, documentId, effectId, gradient, units, onChange,
}: {
  editor: Editor
  activeNodeId?: string
  page: string
  documentId: string
  effectId: string
  gradient: GradientBlur
  units: PropertyUnits
  onChange: (anchor: 'start' | 'end', axis: 0 | 1, value: number) => void
}) {
  const { tr } = usePropertyText()
  const live = useLiveBlur(editor, activeNodeId, page, documentId, effectId)
  const values = live?.gradient ?? gradient
  return <>
    {(['start', 'end'] as const).flatMap(anchor => ([0, 1] as const).map(axis => (
      <UnitNumberField historyLabel={`${anchor === 'start' ? '起点' : '终点'} ${axis ? 'Y' : 'X'}`}
        unit="length" diagnosticFamily={2} key={`${anchor}:${axis}`}
        unitScale={axis ? units.y : units.x}
        label={`${tr(anchor === 'start' ? '起点' : '终点')} ${axis ? 'Y' : 'X'}`}
        value={values[anchor][axis]} onChange={v => onChange(anchor, axis, v)} />
    )))}
  </>
}
