import { layoutSuggestionText, layoutSuggestionError } from './layout-suggestion-messages'
import { bindLayoutSuggestionRequest } from './layout-suggestion-request'
import { usePropertyText } from './property-interface-messages'
import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import type { LayoutSuggestionPreview } from './layout-suggestions'
import { SketchStackControls } from './SketchStackControls'
import { sketchConstrainSizeText } from './sketch-constrain-size-text'
import { UnitNumberField } from './UnitNumberField'
import { propertyUnits } from './property-units'
import { layoutGapMinimum } from './interface-layout'
import { computeGridOccupancy } from './canvas-layout-handles'
import { sketchReservesSpace, setSketchReservesSpace } from './sketch-container-sizing'
import { stackOrder } from './layer-order'
import { applyStackingOrderChange } from './sketch-stack-order'
import type { UiMode } from './interface-preference'
import { useInterfacePreferences } from './interface-preference'
import { DraftInput } from './DraftInput'
import { MenuSelect, type MenuSelectOption } from './MenuSelect'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import {
  type DesignDocument,
  type DesignNode,
  type AutoLayout,
  type Sizing,
  type StackingOrder,
  type Constraints,
  type ConstraintAnchor,
  defaultLayout,
  defaultSizing,
  formatGridTrackTemplate,
  parseGridTrackTemplate,
  LAYOUT_GAP_LIMIT,
  container,
} from './model'
import { clearNodeBindings } from './node-binding-cleanup'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { NumberField } from './fields'
import { propertyExpression } from './numeric-expression'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { SketchSmartLayoutEditor } from './SketchSmartLayoutEditor'
import { clampGridChildrenToTrackCount, safeAlignment, setAbsolutePositioning, setLayoutProperties } from './layout-properties'
import { applyLayoutWrap, applyNodeSizing, notifySizingFixed, sketchRelativeRatio, type SizingNotice } from './layout-sizing'
import { Maximize, LayoutDashboard, Rows3, Columns3, Grid2X2, WrapText } from 'lucide-react'
const packed = ['start', 'center', 'end'] as const
type PackedAlignment = typeof packed[number]
const alignmentKeys: Record<string, readonly [number, number]> = {
  arrowup: [-1, 0], arrowdown: [1, 0], arrowleft: [0, -1], arrowright: [0, 1],
  w: [-2, 0], s: [2, 0], a: [0, -2], d: [0, 2],
}
const alignments = [
  ['start', '起点'],
  ['center', '居中'],
  ['end', '终点'],
  ['stretch', '拉伸'],
] as const
const figmaPackedAlignment = (value: PackedAlignment) =>
  value === 'center' ? 'unsafe-center' : value === 'end' ? 'unsafe-end' : 'start'
function isUnstackedFrame(node: DesignNode | undefined): node is DesignNode {
  return node?.kind === 'frame' && !node.graphic && (node.layout?.mode ?? 'none') === 'none'
}

/** Space-between alignment controls show three alignment lines instead of
 * the 3×3 dot grid. Horizontal flow chooses vertical alignment (top/middle/
 * bottom bars); vertical flow chooses horizontal alignment (left/middle/
 * right bars). Kept as inline SVG so the icon inherits the button state. */
function AlignmentLineIcon({ axis, align }: { axis: 'horizontal' | 'vertical'; align: PackedAlignment }) {
  const shift = align === 'start' ? -3 : align === 'end' ? 3 : 0
  if (axis === 'horizontal') {
    return <svg className="align-line-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      {[11, 8, 10].map((width, index) => {
        const centerY = 8 + shift + (index - 1) * 3
        return <rect key={index} x={8 - width / 2} y={centerY - 0.8} width={width} height="1.6" rx="0.8" fill="currentColor" />
      })}
    </svg>
  }
  return <svg className="align-line-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
    {[11, 8, 10].map((height, index) => {
      const centerX = 8 + shift + (index - 1) * 3
      return <rect key={index} x={centerX - 0.8} y={8 - height / 2} width="1.6" height={height} rx="0.8" fill="currentColor" />
    })}
  </svg>
}

function BaselineAlignmentIcon() {
  return <svg className="align-baseline-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
    <rect x="3" y="3" width="2.8" height="8.5" rx="1" fill="currentColor" />
    <rect x="7.4" y="6" width="2.8" height="5.5" rx="1" fill="currentColor" />
    <path d="M2 13h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" fill="none" />
  </svg>
}

function readSketchSmartLayout(document: DesignDocument, node: DesignNode) {
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  const raw = node.bindings?.sketchInferredGroupLayout ?? metadata?.[node.id]?.bindings?.sketchInferredGroupLayout
  if (typeof raw !== 'string') return
  try {
    const fields: { _class?: unknown; axis?: unknown; layoutAnchor?: unknown } | null = JSON.parse(raw)
    const layoutAnchor = fields?.layoutAnchor === undefined ? 0 : fields.layoutAnchor
    if ((fields?._class !== 'MSImmutableInferredGroupLayout' && fields?._class !== 'MSInferredGroupLayout') ||
        (fields.axis !== 0 && fields.axis !== 1) ||
        (layoutAnchor !== 0 && layoutAnchor !== 1 && layoutAnchor !== 2)) return
    const horizontal = fields.axis === 0
    const anchors = horizontal ? ['左侧', '居中', '右侧'] : ['顶部', '居中', '底部']
    return {
      direction: horizontal ? '横向' : '纵向',
      axis: horizontal ? 'horizontal' as const : 'vertical' as const,
      anchor: anchors[layoutAnchor],
    }
  } catch {
    return undefined
  }
}

export function LayoutPanel({
  editor,
  node: n,
  ids,
  uiMode = 'figma',
  embedded = false,
  geometryLeading,
  geometry,
  geometryExtras,
  sketchAdjustContent,
}: {
  editor: Editor
  node: DesignNode
  ids: string[]
  uiMode?: UiMode
  embedded?: boolean
  geometryLeading?: ReactNode
  geometry?: ReactNode
  geometryExtras?: ReactNode
  sketchAdjustContent?: ReactNode
}) {
  const { tr, locale } = usePropertyText()
  const figmaPropertyLabels = useInterfacePreferences().figmaPropertyLabels
  const showPropertyLabels = uiMode === 'figma' && figmaPropertyLabels
  const [suggestion, setSuggestion] = useState<LayoutSuggestionPreview | null>(null)
  const [suggestionError, setSuggestionError] = useState('')
  const selectionKey = ids.join(',')
  useEffect(() => {
    setSuggestion(null)
    setSuggestionError('')
  }, [editor.sessionGeneration, n.id, selectionKey])
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const protectedScope = createProtectedNodeScope(doc, parents)
  const targetIds = ids.length ? ids : [n.id]
  const effectivelyLocked = targetIds.some(id => isEffectivelyLocked(doc, id, parents))
  const protectedTarget = isProtectedPage(doc, editor.state.page) ||
    targetIds.some(id => protectedNodeReason(doc, id, protectedScope) !== null)
  const blocked = editor.readOnly || protectedTarget || effectivelyLocked || editor.state.busy || editor.interactionActive
  const draftBlocked = (draft: DesignDocument) => {
    if (isProtectedPage(draft, editor.state.page)) return true
    const draftParents = allParents(draft)
    const draftScope = createProtectedNodeScope(draft, draftParents)
    return targetIds.some(id =>
      isEffectivelyLocked(draft, id, draftParents) || protectedNodeReason(draft, id, draftScope) !== null,
    )
  }
  useEffect(() => bindLayoutSuggestionRequest((requestEditor, frameId) => {
    if (requestEditor !== editor || frameId !== n.id || blocked) return
    try { setSuggestion(editor.previewSuggestedLayout(n.id)); setSuggestionError('') }
    catch (error) { setSuggestion(null); setSuggestionError(String(error)) }
  }), [editor, n.id, blocked])
  const allowsGrid = uiMode !== 'sketch'
  const visibleSuggestions = suggestion?.suggestions.filter(candidate =>
    allowsGrid || candidate.changes.every(change => change.layout.mode !== 'grid')) ?? []
  const units = propertyUnits(doc, n.id, parents)
  const parent = doc.nodes[parents.get(n.id) || ''],
    flow = !!parent?.layout && parent.layout.mode !== 'none',
    layout = n.layout || defaultLayout(),
    active = !!n.layout && n.layout.mode !== 'none',
    sizing = { ...defaultSizing(), ...n.sizing }
  const gridRowCount = layout.mode === 'grid' ? computeGridOccupancy(editor.state.doc, n.id).rows : 1
  const legacySmartLayout = uiMode === 'sketch' && ids.length === 1 && !active && !n.graphic
    ? readSketchSmartLayout(editor.state.doc, n) : undefined
  const existingGridInSketch = !allowsGrid && layout.mode === 'grid'
  const unstackedFrameParent = isUnstackedFrame(parent)
  const frameRelativeItem = uiMode === 'sketch' && unstackedFrameParent
  const relativeItem = frameRelativeItem || (!sizing.absolute &&
    (parent?.layout?.mode === 'horizontal' || parent?.layout?.mode === 'vertical'))
  const sketchMode = uiMode === 'sketch'
  const nativeStack = sketchMode && embedded && (layout.mode === 'horizontal' || layout.mode === 'vertical') && active
  const sketchPlainFrame = sketchMode && embedded && n.kind === 'frame' && !n.graphic && !active && !legacySmartLayout
  const hasLayoutGrids = !!(n.layoutGrids?.length || n.layoutGrid)
  const sketchFrameOptionsRef = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (sketchPlainFrame && (suggestion?.frameId === n.id || !!suggestionError) && sketchFrameOptionsRef.current) {
      sketchFrameOptionsRef.current.open = true
    }
  }, [sketchPlainFrame, suggestion?.frameId, n.id, suggestionError])
  const stackItem = sketchMode && flow && parent.layout!.mode !== 'grid'
  const justifyValue = (sketchMode ? safeAlignment(layout.justify) : layout.justify) as AutoLayout['justify']
  const alignValue = (sketchMode ? safeAlignment(layout.align) : layout.align) as AutoLayout['align']
  const gapMin = layoutGapMinimum(layout.mode, 'gap', uiMode)
  const lineGapMin = layoutGapMinimum(layout.mode, 'lineGap', uiMode)
  const updateLayout = (patch: Partial<AutoLayout>, clearBindings?: readonly string[]) => {
    if (blocked) return
    editor.updateProperties(ids, (target, draftDoc) => {
      if (draftBlocked(draftDoc)) return
      const prevCols = target.layout?.mode === 'grid' ? target.layout.columns : undefined
      const prevRows = target.layout?.mode === 'grid' ? target.layout.gridRows?.length : undefined
      if (clearBindings?.length) clearNodeBindings(target, clearBindings)
      setLayoutProperties(target, patch, sketchMode)
      if (target.layout?.mode === 'grid') {
        const colsShrank = prevCols !== undefined && target.layout.columns < prevCols
        const rowsShrank =
          patch.gridRows !== undefined &&
          !!target.layout.gridRows?.length &&
          (prevRows === undefined || target.layout.gridRows.length < prevRows)
        if (colsShrank || rowsShrank) {
          clampGridChildrenToTrackCount(draftDoc, target.id, { clampCols: colsShrank, clampRows: rowsShrank })
        }
      }
    }, '修改自动布局')
  }
  const verticalFlow = layout.mode === 'vertical'
  const autoGap = uiMode === 'figma' && layout.mode !== 'grid' && justifyValue.startsWith('space-')
  const setAlignment = (row: PackedAlignment, column: PackedAlignment) => {
    if (blocked) return
    const justify = verticalFlow ? row : column, align = verticalFlow ? column : row
    if (uiMode !== 'figma') return updateLayout({ justify, align })
    updateLayout(autoGap ? { align: figmaPackedAlignment(align) }
      : { justify: figmaPackedAlignment(justify), align: figmaPackedAlignment(align) })
  }
  const handleAlignmentKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (blocked || uiMode !== 'figma' || event.defaultPrevented || event.nativeEvent.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const key = event.key.toLowerCase()
    const step = alignmentKeys[key]
    if (key !== 'x' && !step) return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'x') {
      updateLayout({ justify: autoGap ? 'start' : 'space-between' })
      return
    }
    const move = (value: string, delta: number) => {
      const index = packed.findIndex(position => position === safeAlignment(value))
      return packed[Math.max(0, Math.min(2, Math.max(0, index) + delta))]
    }
    setAlignment(move(verticalFlow ? justifyValue : alignValue, step[0]),
      move(verticalFlow ? alignValue : justifyValue, step[1]))
  }
  const updateSize = (patch: Partial<Sizing>) => {
    if (blocked) return
    const boundSizingPaths = (['minWidth', 'minHeight', 'maxWidth', 'maxHeight'] as const)
      .filter(key => key in patch)
      .map(key => `sizing.${key}`)
    const notices: SizingNotice[] = []
    editor.updateProperties(ids, (target, draftDoc) => {
      if (draftBlocked(draftDoc)) return
      if (boundSizingPaths.length) clearNodeBindings(target, boundSizingPaths)
      const notice = applyNodeSizing(draftDoc, target, patch, { figma: uiMode === 'figma', parentId: parents.get(target.id) })
      if (notice) notices.push(notice)
    }, '修改响应式尺寸')
    notifySizingFixed(editor, notices[0])
  }
  const setRelativeSize = (axis: 'width' | 'height') => {
    if (blocked) return
    editor.updateProperties(ids, (target, draftDoc) => {
      if (draftBlocked(draftDoc)) return
      const parent = draftDoc.nodes[parents.get(target.id) || '']
      if (!parent || (parent.layout?.mode === 'grid')) return
      const ratio = sketchRelativeRatio(draftDoc, target, axis, parent.id)
      if (ratio === undefined) return
      const ratioKey = axis === 'width' ? 'widthRatio' : 'heightRatio'
      // The shared sizing contract syncs text wrap: a width that is no longer
      // auto-width turns an auto-width text into a wrapped text box (#5840).
      applyNodeSizing(draftDoc, target, { [axis]: 'relative', [ratioKey]: ratio }, { parentId: parent.id })
    }, '修改响应式尺寸')
  }
  const updateStackOrder = (order: StackingOrder) => {
    if (blocked) return
    editor.updateProperties(ids, (target, draftDoc) => {
      if (draftBlocked(draftDoc)) return
      applyStackingOrderChange(draftDoc, target, order)
    }, '修改重叠顺序')
  }
  const updateConstraint = (patch: Partial<Constraints>) => {
    if (blocked) return
    editor.updateProperties(
      ids,
      (target, draftDoc) => {
        if (draftBlocked(draftDoc)) return
        target.constraints = { horizontal: 'start', vertical: 'start', ...target.constraints, ...patch }
      },
      '修改约束',
    )
  }
  const setLayoutMode = (mode?: AutoLayout['mode']) => {
    if (blocked) return
    if (mode === 'grid' && !allowsGrid) return
    try {
      const axis = mode === 'vertical' ? 'height' : 'width'
      const hug = uiMode === 'figma' && (mode === 'horizontal' || mode === 'vertical') && layout.wrap && n.sizing?.[axis] === 'hug'
      editor.autoLayout(mode, ids); setSuggestionError('')
      if (hug && editor.state.doc.nodes[n.id]?.sizing?.[axis] === 'fixed') notifySizingFixed(editor, { axis, layerId: n.id, layerName: n.name })
    }
    catch (error) { setSuggestionError(error instanceof Error ? error.message : String(error)) }
  }
  const toggleWrap = (wrap: boolean) => {
    if (blocked) return
    if (uiMode !== 'figma') {
      updateLayout(wrap ? { wrap: true } : { wrap: false, alignContent: undefined, sketchWrapAlignment: undefined })
      return
    }
    const notices: SizingNotice[] = []
    editor.updateProperties(ids, (target, draftDoc) => {
      if (draftBlocked(draftDoc)) return
      const notice = applyLayoutWrap(target, wrap, true)
      if (notice) notices.push(notice)
    }, '修改自动布局')
    notifySizingFixed(editor, notices[0])
  }
  const figmaSection = uiMode === 'figma' && n.kind === 'section'
  const compact = uiMode === 'figma' && embedded && (n.kind === 'frame' || n.kind === 'group') && !n.graphic && !active && !flow
  const sizingDisclosure = compact || (uiMode === 'figma' && embedded && !active && !flow && !container(n))
  const suggestions = container(n) && !figmaSection && ids.length === 1 && <div className="layout-suggestions">
        <button type="button" disabled={blocked} onClick={() => {
          if (blocked) return
          try { setSuggestion(editor.previewSuggestedLayout(n.id)); setSuggestionError('') }
          catch (error) { setSuggestion(null); setSuggestionError(String(error)) }
        }}>{tr(uiMode === 'sketch' ? "建议层叠…" : "建议自动布局…")}</button>
        {suggestion && suggestion.frameId === n.id && <div role="region" aria-label={tr("建议布局预览")}>
          <p>{tr("预览不会改变设计。请选择方案后应用。")}</p>
          {visibleSuggestions.map(candidate => <div key={candidate.id}>
            <strong>{layoutSuggestionText(candidate.display?.label, candidate.label, locale)} · {Math.round(candidate.confidence * 100)}%</strong>
            {candidate.explanation.map((line, index) => {
              const display = candidate.display?.explanation[index]
              return !allowsGrid && display?.key === 'grid-versus-wrap'
                ? null : <p key={index}>{layoutSuggestionText(display, line, locale)}</p>
            })}
            <button type="button" disabled={blocked} onClick={() => {
              if (blocked) return
              try { editor.applySuggestedLayout(suggestion, candidate.id); setSuggestion(null); setSuggestionError('') }
              catch (error) { setSuggestionError(String(error)) }
            }}>{tr("应用此方案")}</button>
          </div>)}
          {!visibleSuggestions.length && <p>{tr("没有可安全应用的规则布局。")}</p>}
          {suggestion.warnings.map((warning, index) => <p key={index}>{layoutSuggestionText(suggestion.warningDisplay?.[index], warning, locale)}</p>)}
          <button type="button" onClick={() => { setSuggestion(null); setSuggestionError('') }}>{tr("取消")}</button>
        </div>}
      </div>
  const hasCustomMinMax = sizing.minWidth > 0.01 || sizing.minHeight > 0.01 ||
    sizing.maxWidth < 1e7 || sizing.maxHeight < 1e7
  const [constrainWanted, setConstrainWanted] = useState(hasCustomMinMax)
  useEffect(() => { setConstrainWanted(hasCustomMinMax) }, [n.id])
  const constrainAvailable = sizing.width !== 'fixed' || sizing.height !== 'fixed'
  const constrainOpen = sketchMode && constrainWanted && constrainAvailable
  const constrainSizeText = sketchConstrainSizeText[locale]
  const minMaxFields = (['minWidth', 'minHeight'] as const)
    .map((key, i) => [key, i] as const)
    .filter(([, i]) => !sketchMode || (i === 0 ? sizing.width !== 'fixed' : sizing.height !== 'fixed'))
  const maxMaxFields = (['maxWidth', 'maxHeight'] as const)
    .map((key, i) => [key, i] as const)
    .filter(([, i]) => !sketchMode || (i === 0 ? sizing.width !== 'fixed' : sizing.height !== 'fixed'))
  const hasExistingRelative = sizing.width === 'relative' || sizing.height === 'relative'
  const sketchHasSizingContext = !sketchMode || !embedded || active || flow || frameRelativeItem || constrainAvailable || hasCustomMinMax
  const sketchPlainFrameDisclosesSizing = sketchPlainFrame && !flow && !constrainAvailable && !hasCustomMinMax
  const showSizingModeFields = !parent?.graphic && sketchHasSizingContext &&
    (n.kind !== 'text' || (!!geometry && (flow || (sketchMode && frameRelativeItem) || (unstackedFrameParent && hasExistingRelative))))
  const sizingModeFields = showSizingModeFields && <>
      {sketchMode && !embedded && <h4>{tr("响应式尺寸")}</h4>}
      <div className={uiMode === 'figma' ? 'field-grid figma-sizing-modes' : 'sketch-sizing-modes'}>
      {(['width', 'height'] as const).map(axis => {
        const ratioKey = axis === 'width' ? 'widthRatio' : 'heightRatio'
        const modeLabel = axis === 'width' ? '宽度模式' : '高度模式'
        const ratioLabel = axis === 'width' ? '相对宽度 %' : '相对高度 %'
        const existingRelative = sizing[axis] === 'relative'
        // Keep an already-relative unstacked-frame child editable in Figma mode
        // without adding a Sketch-only Relative option to plain Figma frames (#4621).
        const axisRelativeEditable = relativeItem || (existingRelative && unstackedFrameParent)
        const frameRatio = n[axis] / (parent?.[axis] ?? 0)
        const relativeDisabled = !axisRelativeEditable || (frameRelativeItem && !existingRelative
          && !(frameRatio > 0 && frameRatio <= 100))
        const modeOptions: MenuSelectOption<Sizing['width']>[] = [
          { value: 'fixed', label: tr('固定') },
          { value: 'hug', label: sketchMode ? tr('适应') : tr('内容自适应'), disabled: !active && n.kind !== 'text' },
          { value: 'fill', label: sketchMode ? tr('填充') : tr('填满容器'), disabled: !flow || sizing.absolute },
        ]
        if (uiMode === 'sketch' && relativeItem || existingRelative) {
          modeOptions.push({ value: 'relative', label: tr('相对尺寸 (%)'), disabled: relativeDisabled })
        }
        return <Fragment key={axis}>
          <label className={uiMode === 'figma' ? 'labeled-select figma-sizing-mode-field' : 'labeled-select'} data-axis={axis}><span>{uiMode === 'figma' ? (axis === 'width' ? 'W' : 'H') : tr(modeLabel)}</span>
            <MenuSelect<Sizing['width']> label={tr(modeLabel)} disabled={blocked} value={sizing[axis]} options={modeOptions} onChange={mode => {
              if (mode === 'relative' && (frameRelativeItem || relativeItem)) setRelativeSize(axis)
              else updateSize(mode === 'relative' ? { [axis]: mode, [ratioKey]: sizing[ratioKey] ?? 1 } : { [axis]: mode })
            }} />
          </label>
          {axisRelativeEditable && existingRelative &&
            <NumberField historyLabel={ratioLabel} unit="percent" diagnosticFamily={axis === 'width' ? 3 : 4}
              label={tr(ratioLabel)} caption={axis === 'width' ? 'W' : 'H'}
              disabled={blocked} value={(sizing[ratioKey] ?? 1) * 100} min={0} max={10000}
              onChange={value => updateSize({ [ratioKey]: value / 100 })} />}
        </Fragment>
      })}
      </div>
      </>
  // Keep W/H numeric inputs full width on row 1 and place active Figma sizing
  // modes on their own 2-column row directly below (#6491).
  const topFigmaSizingModes = uiMode === 'figma' && embedded && geometry != null && showSizingModeFields &&
    (active || flow || hasExistingRelative)
  const sizingControls = !parent?.graphic && (!sketchMode || sketchHasSizingContext) && <>
      {!topFigmaSizingModes && sizingModeFields}
      {sketchMode ? <>
        <button type="button" className="sketch-constrain-size-toggle" data-testid="sketch-constrain-size-toggle"
          aria-label={constrainSizeText.label}
          aria-pressed={constrainOpen} disabled={blocked || !constrainAvailable}
          title={!constrainAvailable ? constrainSizeText.unavailable : constrainSizeText.label}
          onClick={() => {
            if (blocked || !constrainAvailable) return
            if (constrainOpen) {
              updateSize({ minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7 })
              setConstrainWanted(false)
            } else setConstrainWanted(true)
          }}>
          <Maximize size={14} aria-hidden="true" />
          <span>{constrainSizeText.label}</span>
        </button>
        {constrainOpen && <div className="field-grid sketch-constrain-size-fields">
          {minMaxFields.map(([key, i]) => {
            const scale = i ? units.y : units.x
            const maxVal = i ? sizing.maxHeight : sizing.maxWidth
            const labelText = tr(i ? '最小高度' : '最小宽度')
            const baseVal = sizing[key] <= 0.01 ? 0 : sizing[key] * scale
            const parseMin = (text: string) => {
              try { return propertyExpression(text, baseVal, 'length') } catch { return NaN }
            }
            return (
              <label className="number-field" key={key}>
                <span title={labelText}>{labelText}</span>
                <DraftInput aria-label={labelText} type="text" inputMode="decimal" disabled={blocked}
                  value={sizing[key] <= 0.01 ? '' : String(Number((sizing[key] * scale).toFixed(2)))}
                  placeholder="—"
                  validate={(text) => {
                    const trimmed = text.trim()
                    if (trimmed === '') return true
                    const parsed = parseMin(trimmed)
                    return Number.isFinite(parsed) && parsed / scale >= 0.01 && parsed / scale <= maxVal
                  }}
                  onCommit={(text) => {
                    const trimmed = text.trim()
                    updateSize({ [key]: trimmed === '' ? 0.01 : parseMin(trimmed) / scale })
                  }} />
              </label>
            )
          })}
          {maxMaxFields.map(([key, i]) => {
            const scale = i ? units.y : units.x
            const minVal = i ? sizing.minHeight : sizing.minWidth
            const baseVal = sizing[key] >= 1e7 ? (i ? n.height : n.width) * scale : sizing[key] * scale
            const parseMax = (text: string) => {
              try { return propertyExpression(text, baseVal, 'length') } catch { return NaN }
            }
            const labelText = tr(i ? '最大高度' : '最大宽度')
            return (
              <label className="number-field" key={key}>
                <span title={labelText}>{labelText}</span>
                <DraftInput aria-label={labelText} type="text" inputMode="decimal" disabled={blocked}
                  value={sizing[key] >= 1e7 ? '' : String(Number((sizing[key] * scale).toFixed(2)))} placeholder="—"
                  validate={(text) => {
                    const trimmed = text.trim()
                    if (trimmed === '') return true
                    const parsed = parseMax(trimmed)
                    return Number.isFinite(parsed) && parsed / scale >= minVal && parsed / scale <= 1e7
                  }}
                  onCommit={(text) => {
                    const trimmed = text.trim()
                    updateSize({ [key]: trimmed === '' ? 1e7 : parseMax(trimmed) / scale })
                  }} />
              </label>
            )
          })}
        </div>}
      </> : <details className="figma-minmax-disclosure" key="bounds">
        <summary>{tr("最小 / 最大尺寸")}</summary>
        <div className="field-grid">
          {minMaxFields.map(([key, i]) => {
            const scale = i ? units.y : units.x
            const maxVal = i ? sizing.maxHeight : sizing.maxWidth
            const labelText = tr(i ? '最小高度' : '最小宽度')
            const baseVal = sizing[key] <= 0.01 ? 0 : sizing[key] * scale
            const parseMin = (text: string) => {
              try { return propertyExpression(text, baseVal, 'length') } catch { return NaN }
            }
            const field = (
              <label className="number-field" key={key}>
                <span title={labelText}>{uiMode === 'figma' ? (locale === 'en' ? (i ? 'Min H' : 'Min W') : (i ? '最小高' : '最小宽')) : labelText}</span>
                <DraftInput aria-label={labelText} type="text" inputMode="decimal" disabled={blocked}
                  value={sizing[key] <= 0.01 ? '' : String(Number((sizing[key] * scale).toFixed(2)))}
                  placeholder="—"
                  validate={(text) => {
                    const trimmed = text.trim()
                    if (trimmed === '') return true
                    const parsed = parseMin(trimmed)
                    return Number.isFinite(parsed) && parsed / scale >= 0.01 && parsed / scale <= maxVal
                  }}
                  onCommit={(text) => {
                    const trimmed = text.trim()
                    updateSize({ [key]: trimmed === '' ? 0.01 : parseMin(trimmed) / scale })
                  }} />
              </label>
            )
            return uiMode === 'figma' ? (
              <PropertyVariableSlot key={key} editor={editor} nodeId={n.id} path={`sizing.${key}`} kinds={['number']}
                applyLabel={i ? '应用最小高度变量' : '应用最小宽度变量'}
                boundPrefix={i ? { zh: '最小高度变量', en: 'Min height variable' } : { zh: '最小宽度变量', en: 'Min width variable' }}
                unbindLabel={i ? '解除最小高度变量' : '解除最小宽度变量'}
                searchLabel="搜索尺寸变量" filterLabel="尺寸变量集合" listLabel="尺寸变量" emptyLabel="没有匹配的数值变量">
                {field}
              </PropertyVariableSlot>
            ) : field
          })}
          {maxMaxFields.map(([key, i]) => {
            const scale = i ? units.y : units.x
            const minVal = i ? sizing.minHeight : sizing.minWidth
            const baseVal = sizing[key] >= 1e7 ? (i ? n.height : n.width) * scale : sizing[key] * scale
            const parseMax = (text: string) => {
              try { return propertyExpression(text, baseVal, 'length') } catch { return NaN }
            }
            const field = (
              <label className="number-field" key={key}>
                <span title={tr(i ? '最大高度' : '最大宽度')}>{uiMode === 'figma' ? (locale === 'en' ? (i ? 'Max H' : 'Max W') : (i ? '最大高' : '最大宽')) : tr(i ? '最大高度' : '最大宽度')}</span>
                <DraftInput aria-label={tr(i ? '最大高度' : '最大宽度')} type="text" inputMode="decimal" disabled={blocked}
                  value={sizing[key] >= 1e7 ? '' : String(Number((sizing[key] * scale).toFixed(2)))} placeholder="—"
                  validate={(text) => {
                    const trimmed = text.trim()
                    if (trimmed === '') return true
                    const parsed = parseMax(trimmed)
                    return Number.isFinite(parsed) && parsed / scale >= minVal && parsed / scale <= 1e7
                  }}
                  onCommit={(text) => {
                    const trimmed = text.trim()
                    updateSize({ [key]: trimmed === '' ? 1e7 : parseMax(trimmed) / scale })
                  }} />
              </label>
            )
            return uiMode === 'figma' ? (
              <PropertyVariableSlot key={key} editor={editor} nodeId={n.id} path={`sizing.${key}`} kinds={['number']}
                applyLabel={i ? '应用最大高度变量' : '应用最大宽度变量'}
                boundPrefix={i ? { zh: '最大高度变量', en: 'Max height variable' } : { zh: '最大宽度变量', en: 'Max width variable' }}
                unbindLabel={i ? '解除最大高度变量' : '解除最大宽度变量'}
                searchLabel="搜索尺寸变量" filterLabel="尺寸变量集合" listLabel="尺寸变量" emptyLabel="没有匹配的数值变量">
                {field}
              </PropertyVariableSlot>
            ) : field
          })}
        </div>
      </details>}
      </>
  const Tag = embedded ? 'div' : 'section'
  const Heading = embedded ? 'h4' : 'h3'
  return (
    <Tag className="layout-panel">
      {!embedded && !compact && !n.graphic && !figmaSection && <Heading>{tr(legacySmartLayout ? "智能布局（旧版）" : "自动布局")}{' '}
        {!active && (
          <button title={tr("添加自动布局 Shift+A")} disabled={blocked} onClick={() => setLayoutMode()}>
            ＋
          </button>
        )}
        {active && (
          <button title={tr("移除自动布局")} disabled={blocked} onClick={() => setLayoutMode('none')}>
            −
          </button>
        )}
      </Heading>}
      {!compact && uiMode !== 'figma' && !nativeStack && !sketchPlainFrame && suggestions}
      {suggestionError && <p role="alert">{layoutSuggestionError(suggestionError, locale)}</p>}
      {compact && <div className="layout-field-label">{tr('流向')}</div>}
      {legacySmartLayout && <div className="layout-field-label" data-testid="sketch-legacy-smart-layout">
        {tr(legacySmartLayout.direction)} · {tr("布局锚点")} {tr(legacySmartLayout.anchor)}
      </div>}
      {uiMode === 'sketch' && ids.length === 1 && !active && !n.graphic && !sketchPlainFrame &&
        <SketchSmartLayoutEditor editor={editor} doc={editor.state.doc} node={n} ids={ids} />}
      {!nativeStack && !sketchPlainFrame && container(n) && !figmaSection && <div className="layout-flow" role="radiogroup" aria-label={tr("布局方向")}>
        {([['none','自由布局',LayoutDashboard],['vertical','纵向布局',Rows3],['horizontal','横向布局',Columns3],['grid','网格布局',Grid2X2]] as const)
          .filter(([mode]) => (allowsGrid || mode !== 'grid') && (!legacySmartLayout || mode !== 'none')).map(([mode,label,Icon]) => {
          const flowMode = active ? layout.mode : legacySmartLayout?.axis ?? 'none'
          return <button key={mode} type="button" role="radio" aria-label={tr(label)} title={tr(label)} aria-checked={flowMode === mode}
            disabled={blocked} onClick={() => { if (!blocked && flowMode !== mode) setLayoutMode(mode) }}><Icon size={16} />
            {showPropertyLabels && <span className="property-control-caption" aria-hidden="true">{tr(label)}</span>}
          </button>
        })}
        {uiMode === 'figma' && active && (layout.mode === 'horizontal' || layout.mode === 'vertical') &&
          <button type="button" className="layout-flow-wrap" aria-label={tr('自动换行')} title={tr('自动换行')}
            disabled={blocked} aria-pressed={layout.wrap} onClick={() => toggleWrap(!layout.wrap)}><WrapText size={16} /></button>}
      </div>}
      {compact && <div className="layout-field-label">{tr('尺寸')}</div>}
      {geometryLeading}
      {geometry}
      {topFigmaSizingModes && sizingModeFields}
      {geometryExtras}
      {active && !nativeStack && (
        <>
          {existingGridInSketch && <p>{tr("Sketch 兼容导出时，网格以当前位置导出。")}</p>}
          <div className={uiMode === 'figma' && (layout.mode === 'horizontal' || layout.mode === 'vertical' || layout.mode === 'grid') ? 'figma-autolayout-align-gap' : undefined}>
            {(layout.mode === 'horizontal' || layout.mode === 'vertical' || layout.mode === 'grid') && <div className="align-pad-controls">
              <div className="align-pad" role="group" aria-label={tr("对齐")}
                data-auto-flow={autoGap ? layout.mode : undefined} tabIndex={uiMode === 'figma' && !blocked ? 0 : undefined}
                onKeyDown={handleAlignmentKey}>
                {packed.flatMap(row => packed.map(col => {
                  const justify = verticalFlow ? row : col, align = verticalFlow ? col : row
                  if (autoGap && justify !== 'center') return null
                  const horizontal = tr(col === 'start' ? '左侧' : col === 'end' ? '右侧' : '居中')
                  const vertical = tr(row === 'start' ? '顶部' : row === 'end' ? '底部' : '居中')
                  return <button key={`${row}-${col}`} type="button"
                    tabIndex={uiMode === 'figma' ? -1 : undefined}
                    disabled={blocked}
                    aria-pressed={(autoGap || safeAlignment(justifyValue) === justify) && safeAlignment(alignValue) === align}
                    aria-label={autoGap ? (verticalFlow ? horizontal : vertical) : `${horizontal} ${vertical}`}
                    onClick={event => {
                      if (blocked) return
                      if (uiMode === 'figma') event.currentTarget.parentElement?.focus()
                      setAlignment(row, col)
                    }}
                    onDoubleClick={event => {
                      if (blocked || uiMode !== 'figma' || layout.mode === 'grid') return
                      event.stopPropagation()
                      updateLayout({ justify: autoGap ? 'start' : 'space-between' })
                    }}>
                    {autoGap && <AlignmentLineIcon axis={verticalFlow ? 'vertical' : 'horizontal'} align={verticalFlow ? col : row} />}
                  </button>
                }))}
              </div>
              {layout.mode === 'horizontal' && <button type="button" className="align-baseline"
                disabled={blocked} aria-pressed={layout.align === 'baseline'} aria-label={tr("文字基线")} title={tr("文字基线")}
                onClick={() => updateLayout({ align: layout.align === 'baseline' ? 'start' : 'baseline' })}>
                <BaselineAlignmentIcon />
              </button>}
            </div>}
            <div className={uiMode === 'figma' && (layout.mode === 'horizontal' || layout.mode === 'vertical') ? 'figma-autolayout-gaps' : 'field-grid'}>
              {(() => {
                const figmaAutoGap = uiMode === 'figma' && layout.mode !== 'grid'
                const gapAuto = figmaAutoGap && justifyValue.startsWith('space-')
                const gapInput = (
                  <UnitNumberField historyLabel={layout.mode === 'grid' ? '列间距' : '项目间距'} unit="length" diagnosticFamily={2} unitScale={layout.mode === 'vertical' ? units.y : units.x}
                    label={tr(layout.mode === 'grid' ? '列间距' : '项目间距')}
                    caption={uiMode === 'figma' ? (layout.mode === 'grid' ? (locale === 'en' ? 'Col' : '列距') : '⇳') : undefined}
                    disabled={blocked}
                    value={layout.gap}
                    displayText={gapAuto ? 'Auto' : undefined}
                    resolveInput={figmaAutoGap ? (text, original) => /^(?:auto|自动)$/i.test(text.trim())
                      ? { value: original, unitChanged: true, commit: () => updateLayout({ justify: 'space-between' }) }
                      : undefined : undefined}
                    min={gapMin}
                    max={LAYOUT_GAP_LIMIT}
                    clampMinimum={gapMin === 0}
                    commitEqualValue={gapAuto}
                    onChange={(gap) => updateLayout(gapAuto ? { gap, justify: 'start' } : { gap }, ['layout.gap'])}
                  />
                )
                return uiMode === 'figma' ? (
                  <PropertyVariableSlot editor={editor} nodeId={n.id} path="layout.gap" kinds={['number']}
                    applyLabel="应用间距变量" boundPrefix={{ zh: '间距变量', en: 'Gap variable' }} unbindLabel="解除间距变量"
                    searchLabel="搜索间距变量" filterLabel="间距变量集合" listLabel="间距变量" emptyLabel="没有匹配的数值变量">
                    {gapInput}
                  </PropertyVariableSlot>
                ) : gapInput
              })()}
              {(uiMode !== 'figma' || layout.mode === 'grid' || (layout.wrap && !layout.alignContent)) && (() => {
                const lineGapInput = (
                  <UnitNumberField historyLabel={layout.mode === 'grid' ? '行间距' : '换行间距'} unit="length" diagnosticFamily={2} unitScale={layout.mode === 'vertical' ? units.x : units.y}
                    label={tr(layout.mode === 'grid' ? '行间距' : '换行间距')}
                    caption={uiMode === 'figma' ? (layout.mode === 'grid' ? (locale === 'en' ? 'Row' : '行距') : '↵') : undefined}
                    disabled={blocked}
                    value={layout.lineGap}
                    min={lineGapMin}
                    max={LAYOUT_GAP_LIMIT}
                    clampMinimum={lineGapMin === 0}
                    onChange={(lineGap) => updateLayout({ lineGap }, ['layout.lineGap'])}
                  />
                )
                return uiMode === 'figma' ? (
                  <PropertyVariableSlot editor={editor} nodeId={n.id} path="layout.lineGap" kinds={['number']}
                    applyLabel="应用换行间距变量" boundPrefix={{ zh: '换行间距变量', en: 'Line gap variable' }} unbindLabel="解除换行间距变量"
                    searchLabel="搜索间距变量" filterLabel="间距变量集合" listLabel="间距变量" emptyLabel="没有匹配的数值变量">
                    {lineGapInput}
                  </PropertyVariableSlot>
                ) : lineGapInput
              })()}
            </div>
          </div>
          {uiMode === 'figma' && layout.mode !== 'grid' && layout.wrap && (
            <label className="labeled-select figma-wrap-gap-mode">{tr('换行间距模式')}
              <MenuSelect
                label={tr('换行间距模式')}
                disabled={blocked}
                value={layout.alignContent === 'space-between' ? 'space-between' : 'fixed'}
                options={[
                  { value: 'fixed', label: tr('固定') },
                  { value: 'space-between', label: tr('自动') },
                ]}
                onChange={value => updateLayout({ alignContent: value === 'space-between' ? 'space-between' : undefined })}
              />
            </label>
          )}
          {layout.mode === 'grid' ? (
            <>
              <NumberField historyLabel="列数" diagnosticFamily={2} unit="number"
                label={tr("列数")}
                caption={uiMode === 'figma' ? (locale === 'en' ? 'Cols' : '列数') : undefined}
                disabled={blocked}
                value={layout.columns}
                min={1}
                max={64}
                onChange={(columns) => {
                  const nextCols = Math.round(columns)
                  const existing = layout.gridColumns
                  const resized = existing?.length
                    ? Array.from({ length: nextCols }, (_, idx) => existing[idx] ?? { mode: 'flex' as const, value: 1 })
                    : undefined
                  updateLayout({ columns: nextCols, ...(resized ? { gridColumns: resized } : {}) })
                }}
              />
              <NumberField historyLabel="行数" diagnosticFamily={2} unit="number"
                label={tr("行数")}
                caption={uiMode === 'figma' ? (locale !== 'en' ? '行数' : 'Rows') : undefined}
                disabled={blocked}
                value={gridRowCount}
                min={1}
                max={64}
                onChange={(rows) => {
                  const nextRows = Math.round(rows)
                  const existing = layout.gridRows
                  const defaultTrack = () => layout.fillRows
                    ? { mode: 'flex' as const, value: 1 }
                    : { mode: 'hug' as const }
                  const resized = Array.from({ length: nextRows }, (_, idx) =>
                    existing?.[idx] ? { ...existing[idx] } : defaultTrack())
                  updateLayout({ gridRows: resized })
                }}
              />
              <div className="field-grid grid-track-template-fields">
                <label className="number-field">
                  <span title={locale === 'en' ? 'Column tracks (e.g. repeat(3, 1fr), minmax(100px, 1fr))' : '列轨道模板（如 repeat(3, 1fr)、minmax(100px, 1fr)）'}>
                    {locale === 'en' ? 'Col tracks' : '列轨道模板'}
                  </span>
                  <DraftInput
                    aria-label={locale === 'en' ? 'Column tracks' : '列轨道模板'}
                    disabled={blocked}
                    placeholder={Math.max(1, Math.round(layout.columns || 1)) === 1 ? '1fr' : `repeat(${Math.max(1, Math.round(layout.columns || 1))}, 1fr)`}
                    value={formatGridTrackTemplate(layout.gridColumns)}
                    validate={(text) => text.trim() === '' || parseGridTrackTemplate(text) !== null}
                    onCommit={(text) => {
                      const trimmed = text.trim()
                      if (!trimmed) {
                        updateLayout({ gridColumns: undefined })
                        return
                      }
                      const parsed = parseGridTrackTemplate(trimmed)
                      if (parsed) updateLayout({ columns: parsed.length, gridColumns: parsed })
                    }}
                  />
                </label>
                <label className="number-field">
                  <span title={locale === 'en' ? 'Row tracks (e.g. 60px minmax(80px, 240px) 1fr)' : '行轨道模板（如 60px minmax(80px, 240px) 1fr）'}>
                    {locale === 'en' ? 'Row tracks' : '行轨道模板'}
                  </span>
                  <DraftInput
                    aria-label={locale === 'en' ? 'Row tracks' : '行轨道模板'}
                    disabled={blocked}
                    placeholder={gridRowCount <= 1 ? (layout.fillRows ? '1fr' : 'hug') : `repeat(${gridRowCount}, ${layout.fillRows ? '1fr' : 'hug'})`}
                    value={formatGridTrackTemplate(layout.gridRows)}
                    validate={(text) => text.trim() === '' || parseGridTrackTemplate(text) !== null}
                    onCommit={(text) => {
                      const trimmed = text.trim()
                      if (!trimmed) {
                        updateLayout({ gridRows: undefined })
                        return
                      }
                      const parsed = parseGridTrackTemplate(trimmed)
                      if (parsed) updateLayout({ gridRows: parsed })
                    }}
                  />
                </label>
              </div>
              <label className="check-row">
                <input
                  type="checkbox"
                  disabled={blocked}
                  checked={layout.fillRows}
                  onChange={(e) => updateLayout({ fillRows: e.target.checked })}
                />{tr("行均分剩余高度")}</label>
            </>
          ) : (
            <label className={uiMode === 'figma' ? 'check-row figma-legacy-wrap-check' : 'check-row'}>
              <input
                type="checkbox"
                disabled={blocked}
                checked={layout.wrap}
                onChange={(e) => toggleWrap(e.target.checked)}
              />{tr("自动换行")}</label>
          )}
          <AutoLayoutPaddingFields
            key={n.id}
            editor={editor}
            nodeId={n.id}
            layout={layout}
            units={units}
            uiMode={uiMode}
            locale={locale}
            tr={tr}
            disabled={blocked}
            updateLayout={updateLayout}
          />
          {(() => {
            const advancedControls = <>
              {!existingGridInSketch && <label className="labeled-select">{tr("排列方式")}<MenuSelect
                  label={tr("排列方式")}
                  disabled={blocked}
                  value={layout.mode}
                  options={[
                    { value: 'horizontal', label: tr("横向") },
                    { value: 'vertical', label: tr("纵向") },
                    ...(allowsGrid ? [{ value: 'grid', label: tr("网格") }] : []),
                  ]}
                  onChange={mode => setLayoutMode(mode as AutoLayout['mode'])}
                />
              </label>}

              {(layout.mode === 'horizontal' || layout.mode === 'vertical') &&
                (uiMode === 'sketch' || layout.bordersAffectLayout || uiMode === 'figma') && <label className="check-row">
                  <input type="checkbox" disabled={blocked} checked={!!layout.bordersAffectLayout}
                    onChange={e => updateLayout({ bordersAffectLayout: e.currentTarget.checked || undefined })} />
                  {tr('边框计入布局')}
                </label>}
              {(layout.mode === 'horizontal' || layout.mode === 'vertical') &&
                <label className="labeled-select">{tr('重叠顺序')}
                  <MenuSelect
                    label={tr('重叠顺序')}
                    disabled={blocked}
                    value={stackOrder(layout)}
                    options={[
                      { value: 'first-on-top', label: tr('首项在上') },
                      { value: 'last-on-top', label: tr('末项在上') },
                    ]}
                    onChange={order => updateStackOrder(order as StackingOrder)}
                  />
                </label>}
              {(
                <label className="labeled-select">{tr("主轴分布")}<MenuSelect
                    label={tr("主轴分布")}
                    disabled={blocked}
                    value={justifyValue}
                    options={[
                      { value: 'start', label: tr("起点") },
                      { value: 'center', label: tr("居中") },
                      { value: 'end', label: tr("终点") },
                      ...(!sketchMode ? [
                        { value: 'unsafe-center', label: tr("居中（允许溢出）") },
                        { value: 'unsafe-end', label: tr("终点（允许溢出）") },
                      ] : []),
                      { value: 'space-between', label: tr("两端对齐") },
                      { value: 'space-around', label: tr("环绕等距") },
                      { value: 'space-evenly', label: tr("全部等距") },
                    ]}
                    onChange={justify => updateLayout({ justify: justify as AutoLayout['justify'] })}
                  />
                </label>
              )}
              <label className="labeled-select">{tr("交叉轴对齐")}<MenuSelect
                  label={tr("交叉轴对齐")}
                  disabled={blocked}
                  value={alignValue}
                  options={[
                    ...(!sketchMode ? [
                      { value: 'unsafe-center', label: tr("居中（允许溢出）") },
                      { value: 'unsafe-end', label: tr("终点（允许溢出）") },
                    ] : []),
                    ...(layout.mode === 'horizontal' && (!sketchMode || layout.align === 'baseline')
                      ? [{ value: 'baseline', label: tr('文字基线') }] : []),
                    ...alignments.map(([value, label]) => ({ value, label: tr(label) })),
                  ]}
                  onChange={align => updateLayout({ align: align as AutoLayout['align'] })}
                />
              </label>
            </>
            return uiMode === 'figma' ? (
              <details className="layout-options figma-autolayout-advanced">
                <summary>{locale === 'en' ? 'Advanced layout' : '高级布局选项'}</summary>
                {advancedControls}
                {suggestions}
              </details>
            ) : advancedControls
          })()}
        </>
      )}
      {sizingDisclosure ? <details className="layout-options" key={n.id}>
        <summary>{tr('布局选项')}</summary>
        {sizingControls}
        {(compact || uiMode === 'figma') && suggestions}
      </details> : sketchPlainFrame ? <>
        {!sketchPlainFrameDisclosesSizing && sizingControls}
        <details ref={sketchFrameOptionsRef} className="layout-options" data-testid="sketch-frame-layout-options" key={n.id}>
          <summary>{tr('布局选项')}</summary>
          {sketchAdjustContent}
          {sketchPlainFrameDisclosesSizing && sizingControls}
          {suggestions}
          {ids.length === 1 && <SketchSmartLayoutEditor editor={editor} doc={editor.state.doc} node={n} ids={ids} />}
          {!hasLayoutGrids && <LayoutGuidePanel editor={editor} frame={n} ids={ids} />}
        </details>
      </> : <>
        {!nativeStack && sketchAdjustContent}
        {sizingControls}
        {uiMode === 'figma' && !active && suggestions && (
          <details className="layout-options figma-suggest-disclosure">
            <summary>{locale === 'en' ? 'Auto layout suggestions' : '智能布局建议'}</summary>
            {suggestions}
          </details>
        )}
      </>}
      {nativeStack && <>
        <label className="check-row geometry-clip sketch-stack-switch">
          <input type="checkbox" role="switch" aria-label={tr('裁剪超出内容')} disabled={blocked} checked={n.clip}
            onChange={e=>{
              if (blocked) return
              const clip=e.currentTarget.checked
              editor.updateProperties(ids,(node, draftDoc)=>{if (draftBlocked(draftDoc)) return; node.clip=clip},'裁剪超出内容')
            }}/>
          {locale === 'en' ? 'Clip content' : '裁剪内容'}
        </label>
        <SketchStackControls key={n.id} layout={layout} units={units} disabled={blocked} suggestions={<>
            {sketchAdjustContent}
            {suggestions}
            {n.kind === 'frame' && <LayoutGuidePanel editor={editor} frame={n} ids={ids} />}
          </>}
          editor={editor} nodeId={n.id}
          update={updateLayout} setOrder={updateStackOrder} remove={()=>setLayoutMode('none')}/>
      </>}
      {flow && (
        <>
          {stackItem && <h4>{locale === 'en' ? 'Stack item' : 'Stack 项目'}</h4>}
          <label className={stackItem ? 'check-row sketch-stack-switch' : 'check-row'}>
            <input
              type="checkbox"
              role={stackItem ? 'switch' : undefined}
              aria-label={tr("忽略自动布局")}
              disabled={blocked}
              checked={sizing.absolute}
              onChange={e => {
                if (blocked) return
                const absolute = e.currentTarget.checked
                editor.updateProperties(ids, (target, draftDoc) => {
                  if (draftBlocked(draftDoc)) return
                  setAbsolutePositioning(target, absolute)
                }, '修改响应式尺寸')
              }}
            />{stackItem ? (locale === 'en' ? 'Ignore stack' : '忽略层叠') : tr("忽略自动布局（绝对定位）")}</label>
          {stackItem && <label className="check-row sketch-stack-switch">
            <input type="checkbox" role="switch" disabled={blocked || sizing.absolute || !!n.instanceOrigin}
              checked={sketchReservesSpace(editor.state.doc, n)}
              onChange={event => {
                if (blocked) return
                const enabled = event.currentTarget.checked
                editor.change('隐藏时保留空间', draft => {
                  if (draftBlocked(draft)) return
                  for (const id of ids) setSketchReservesSpace(draft, draft.nodes[id], enabled)
                })
              }} />
            {locale === 'en' ? 'Preserve space when hidden' : '隐藏时保留空间'}
          </label>}
          {!sizing.absolute && (
            <>
              {parent.layout?.mode === 'grid' ? (
                <div className="field-grid" data-testid="grid-cell-alignment">
                  <label className="labeled-select">
                    {locale === 'en' ? 'Horizontal align' : '水平对齐'}
                    <MenuSelect
                      label={locale === 'en' ? 'Horizontal cell align' : '水平单元格对齐'}
                      disabled={blocked}
                      value={sizing.justifySelf ? (sketchMode ? safeAlignment(sizing.justifySelf) : sizing.justifySelf) : 'auto'}
                      options={[
                        { value: 'auto', label: tr('跟随容器') },
                        ...alignments.map(([value, label]) => ({ value, label: tr(label) })),
                      ]}
                      onChange={justifySelf =>
                        updateSize({
                          justifySelf:
                            justifySelf === 'auto'
                              ? undefined
                              : ((sketchMode ? safeAlignment(justifySelf) : justifySelf) as Sizing['justifySelf']),
                        })
                      }
                    />
                  </label>
                  <label className="labeled-select">
                    {locale === 'en' ? 'Vertical align' : '垂直对齐'}
                    <MenuSelect
                      label={locale === 'en' ? 'Vertical cell align' : '垂直单元格对齐'}
                      disabled={blocked}
                      value={sizing.alignSelf ? (sketchMode ? safeAlignment(sizing.alignSelf) : sizing.alignSelf) : 'auto'}
                      options={[
                        { value: 'auto', label: tr('跟随容器') },
                        ...alignments.map(([value, label]) => ({ value, label: tr(label) })),
                      ]}
                      onChange={alignSelf =>
                        updateSize({
                          alignSelf:
                            alignSelf === 'auto'
                              ? undefined
                              : ((sketchMode ? safeAlignment(alignSelf) : alignSelf) as Sizing['alignSelf']),
                        })
                      }
                    />
                  </label>
                </div>
              ) : (
                <label className="labeled-select">{tr("自身对齐")}<MenuSelect
                    label={tr("自身对齐")}
                    disabled={blocked}
                    value={sizing.alignSelf ? (sketchMode ? safeAlignment(sizing.alignSelf) : sizing.alignSelf) : 'auto'}
                    options={[
                      { value: 'auto', label: tr("跟随容器") },
                      ...alignments.map(([value, label]) => ({ value, label: tr(label) })),
                    ]}
                    onChange={alignSelf =>
                      updateSize({
                        alignSelf:
                          alignSelf === 'auto'
                            ? undefined
                            : ((sketchMode ? safeAlignment(alignSelf) : alignSelf) as Sizing['alignSelf']),
                      })
                    }
                  />
                </label>
              )}
              {parent.layout?.mode === 'grid' && (
                <div className="field-grid">
                  <label className="number-field">
                    <span>{locale === 'en' ? 'Col start' : '起始列'}</span>
                    <DraftInput
                      aria-label={locale === 'en' ? 'Column start' : '起始列'}
                      disabled={blocked}
                      type="number"
                      min={1}
                      max={64}
                      placeholder={locale === 'en' ? 'Auto' : '自动'}
                      value={sizing.columnStart !== undefined ? String(sizing.columnStart) : ''}
                      validate={(text) => text.trim() === '' || (Number.isInteger(Number(text)) && Number(text) >= 1 && Number(text) <= 64)}
                      onCommit={(text) => updateSize({ columnStart: text.trim() === '' ? undefined : Number(text) })}
                    />
                  </label>
                  <label className="number-field">
                    <span>{locale === 'en' ? 'Row start' : '起始行'}</span>
                    <DraftInput
                      aria-label={locale === 'en' ? 'Row start' : '起始行'}
                      disabled={blocked}
                      type="number"
                      min={1}
                      max={256}
                      placeholder={locale === 'en' ? 'Auto' : '自动'}
                      value={sizing.rowStart !== undefined ? String(sizing.rowStart) : ''}
                      validate={(text) => text.trim() === '' || (Number.isInteger(Number(text)) && Number(text) >= 1 && Number(text) <= 256)}
                      onCommit={(text) => updateSize({ rowStart: text.trim() === '' ? undefined : Number(text) })}
                    />
                  </label>
                  <NumberField historyLabel="跨列" diagnosticFamily={2} unit="number"
                    label={tr("跨列")}
                    disabled={blocked}
                    value={sizing.columnSpan}
                    min={1}
                    max={64}
                    onChange={(columnSpan) => updateSize({ columnSpan: Math.round(columnSpan) })}
                  />
                  <NumberField historyLabel="跨行" diagnosticFamily={2} unit="number"
                    label={tr("跨行")}
                    disabled={blocked}
                    value={sizing.rowSpan}
                    min={1}
                    max={64}
                    onChange={(rowSpan) => updateSize({ rowSpan: Math.round(rowSpan) })}
                  />
                </div>
              )}
            </>
          )}
        </>
      )}
      {uiMode !== 'sketch' && !(uiMode === 'figma' && embedded) && parent && !parent.graphic && parent.kind === 'frame' && (!flow || sizing.absolute) && (
        (() => {
          const controls = <>
          {(['horizontal', 'vertical'] as const).map((axis, i) => {
            const constraintOptions: MenuSelectOption<ConstraintAnchor>[] = [
              { value: 'start', label: i ? tr("顶部") : tr("左侧") },
              { value: 'center', label: tr("居中") },
              { value: 'end', label: i ? tr("底部") : tr("右侧") },
              { value: 'stretch', label: i ? tr("上下拉伸") : tr("左右拉伸") },
              { value: 'scale', label: tr("比例缩放") },
            ]
            return (
              <label className="labeled-select" key={axis}>
                {i ? tr("垂直约束") : tr("水平约束")}
                <MenuSelect<ConstraintAnchor>
                  label={tr(i ? '垂直约束' : '水平约束')}
                  disabled={blocked}
                  value={n.constraints?.[axis] || 'start'}
                  options={constraintOptions}
                  onChange={constraint => updateConstraint({ [axis]: constraint })}
                />
              </label>
            )
          })}
          </>
          return <><h4>{tr("父画板尺寸约束")}</h4>{controls}</>
        })()
      )}
      {n.kind === 'frame' && !nativeStack && !(sketchPlainFrame && !hasLayoutGrids) && !(uiMode === 'figma' && embedded) &&
        <LayoutGuidePanel editor={editor} frame={n} ids={ids} />}
    </Tag>
  )
}

function AutoLayoutPaddingFields({ editor, nodeId, layout, units, uiMode, locale, tr, disabled, updateLayout }: {
  editor: Editor
  nodeId: string
  layout: AutoLayout
  units: ReturnType<typeof propertyUnits>
  uiMode: UiMode
  locale: 'zh-CN' | 'en'
  tr: (label: string) => string
  disabled: boolean
  updateLayout: (patch: Partial<AutoLayout>, clearBindings?: readonly string[]) => void
}) {
  const hSymmetric = Math.abs(layout.padding[1] - layout.padding[3]) < 1e-6
  const vSymmetric = Math.abs(layout.padding[0] - layout.padding[2]) < 1e-6
  const symmetric = hSymmetric && vSymmetric
  const [individual, setIndividual] = useState(() => !symmetric)
  useEffect(() => {
    setIndividual(!symmetric)
  }, [nodeId])
  const showIndividual = uiMode !== 'figma' || individual
  const toggleLabel = locale === 'en' ? 'Individual padding' : '独立内边距'
  const horizLabel = locale === 'en' ? 'Horizontal padding' : '水平内边距'
  const vertLabel = locale === 'en' ? 'Vertical padding' : '垂直内边距'
  const sideShort = locale === 'en' ? ['T', 'R', 'B', 'L'] : ['上', '右', '下', '左']
  const sideNames = ['上内边距', '右内边距', '下内边距', '左内边距'] as const
  const sideNamesEn = ['Top padding', 'Right padding', 'Bottom padding', 'Left padding'] as const
  return (
    <>
      <div className="layout-padding-heading">
        <h4>{tr('内边距')}</h4>
        {uiMode === 'figma' && (
          <button
            type="button"
            className="layout-padding-toggle"
            data-testid="toggle-individual-padding"
            aria-label={toggleLabel}
            title={toggleLabel}
            aria-pressed={showIndividual}
            disabled={disabled}
            onClick={() => setIndividual(current => !current)}
          >
            <span aria-hidden="true">⊞</span>
          </button>
        )}
      </div>
      {showIndividual ? (
        <div className="field-grid">
          {layout.padding.map((v, i) => {
            const field = (
              <UnitNumberField
                historyLabel={sideNames[i]}
                unit="length"
                diagnosticFamily={2}
                unitScale={i % 2 ? units.x : units.y}
                key={i}
                label={tr(sideNames[i])}
                caption={uiMode === 'figma' ? sideShort[i] : undefined}
                disabled={disabled}
                value={v}
                min={0}
                max={1e5}
                onChange={(value) => {
                  const padding = [...layout.padding] as AutoLayout['padding']
                  padding[i] = value
                  updateLayout({ padding }, [`layout.padding.${i}`])
                }}
              />
            )
            return uiMode === 'figma' ? (
              <PropertyVariableSlot key={i} editor={editor} nodeId={nodeId} path={`layout.padding.${i}`} kinds={['number']}
                applyLabel={`应用${sideNames[i]}变量`} boundPrefix={{ zh: `${sideNames[i]}变量`, en: `${sideNamesEn[i]} variable` }}
                unbindLabel={`解除${sideNames[i]}变量`} searchLabel="搜索内边距变量" filterLabel="内边距变量集合"
                listLabel="内边距变量" emptyLabel="没有匹配的数值变量">
                {field}
              </PropertyVariableSlot>
            ) : field
          })}
        </div>
      ) : (
        <div className="field-grid">
          <PropertyVariableSlot editor={editor} nodeId={nodeId} path="layout.padding.1" additionalPaths={['layout.padding.3']} kinds={['number']}
            applyLabel="应用水平内边距变量" boundPrefix={{ zh: '水平内边距变量', en: 'Horizontal padding variable' }}
            unbindLabel="解除水平内边距变量" searchLabel="搜索内边距变量" filterLabel="内边距变量集合"
            listLabel="内边距变量" emptyLabel="没有匹配的数值变量">
            <UnitNumberField
              historyLabel="水平内边距"
              unit="length"
              diagnosticFamily={2}
              unitScale={units.x}
              label={horizLabel}
              caption="⇄"
              disabled={disabled}
              value={layout.padding[1]}
              displayText={hSymmetric ? undefined : tr('混合')}
              commitEqualValue={!hSymmetric}
              min={0}
              max={1e5}
              clampMinimum
              onChange={(value) => {
                updateLayout({ padding: [layout.padding[0], value, layout.padding[2], value] }, ['layout.padding.1', 'layout.padding.3'])
              }}
            />
          </PropertyVariableSlot>
          <PropertyVariableSlot editor={editor} nodeId={nodeId} path="layout.padding.0" additionalPaths={['layout.padding.2']} kinds={['number']}
            applyLabel="应用垂直内边距变量" boundPrefix={{ zh: '垂直内边距变量', en: 'Vertical padding variable' }}
            unbindLabel="解除垂直内边距变量" searchLabel="搜索内边距变量" filterLabel="内边距变量集合"
            listLabel="内边距变量" emptyLabel="没有匹配的数值变量">
            <UnitNumberField
              historyLabel="垂直内边距"
              unit="length"
              diagnosticFamily={2}
              unitScale={units.y}
              label={vertLabel}
              caption="⇅"
              disabled={disabled}
              value={layout.padding[0]}
              displayText={vSymmetric ? undefined : tr('混合')}
              commitEqualValue={!vSymmetric}
              min={0}
              max={1e5}
              clampMinimum
              onChange={(value) => {
                updateLayout({ padding: [value, layout.padding[1], value, layout.padding[3]] }, ['layout.padding.0', 'layout.padding.2'])
              }}
            />
          </PropertyVariableSlot>
        </div>
      )}
    </>
  )
}
