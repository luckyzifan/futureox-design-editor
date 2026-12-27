import { projectedNode } from './immutable-document'
import { clearStyleStack, type StyleField } from './style-stack'
import { StylePropertyRow, useSketchStyleOptions, useSketchStyleReorder } from './StylePropertyRow'
import { useSketchInspectorSectionOpen } from './sketch-inspector-collapse'
import { PaintRowShell } from './PaintRowShell'
import { MenuSelect } from './MenuSelect'
import { AppSelect } from './AppSelect'
import { appendCopiedPaintRow, copyPaintRow, duplicateEffectRow, duplicatePaintRow, hasCopiedPaintRow, moveEffectRow, movePaintRow, pruneInvalidIndexedBindings, reconcilePaintRowBindings, removeEffectRow, removeEffectRowById, removePaintRow, removePaintRowById, type PaintRowField } from './paint-row-clipboard'
import { clearNodeBindings } from './node-binding-cleanup'
import { usePropertyText, propertyOwnerLabel, blendModeLabel, booleanOperationLabel } from './property-interface-messages'
import { InspectorBooleanOperandBanner } from './BooleanOperandControls'
import { setContainerBooleanOperation } from './boolean-subpath-ops'
import { RepeatPanel } from './RepeatPanel'
import {BoardPanel} from './BoardPanel'
import { AlignmentControls, FlipControls } from './AlignmentControls'
import { canChangeSketchContainer } from './sketch-sections'
import { Settings as DocumentSettings, Frame as FrameGlyph, Maximize, LockKeyhole, UnlockKeyhole, RectangleHorizontal, Variable, Grid2X2 } from 'lucide-react'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchOffsetPathPanel } from './SketchOffsetPathPanel'
import { isOffsetPathSupportedNode } from './offset-path-support'
import { SketchStyleSections } from './SketchStyleSections'
import { SketchFadeSection, canUseSketchFade, defaultSketchFade } from './SketchFadeSection'
import { isProtectedPage } from './fig-document'
import { EffectsAddMenu } from './EffectsAddMenu'
import { applyBlurEffectEdit, canAddSketchEffect, isMotionZoomBlur, isSketchProgressiveBlur, setProgressiveMode } from './blur-settings'
import { GlassEffectPanel, createGlassEffect, prepareGlassFill } from './GlassEffectPanel'
import { SketchFrameTemplates } from './SketchTemplateBrowser'
import { GraphicTemplatePanel } from './GraphicTemplatePanel'
import { CanvasContextMenu } from './CanvasContextMenu'
import { ActionContextMenu } from './ActionContextMenu'
import { pageShowsBackgroundInExports, removeSketchExportFormatIndex, setPageShowsBackgroundInExports } from './export-metadata'
import { propertyUnits, styleUnitDescription } from './property-units'
import { UnitNumberField } from './UnitNumberField'
import { ScaleInspector } from './ScaleInspector'
import { NodeExportPanel } from './NodeExportPanel'
import { ErrorBoundary } from './ErrorBoundary'
import { resourceLimits } from './resource-budget'
import { nodeRelaunchActions, pageRelaunchActions } from './plugins/rich-host/plugin-data'
import { maskGroupMaskChild, setMaskMode } from './mask-mode'
import { DesignStatusToggle } from './DesignStatusToggle'
import { MultiEditVariantsButton } from './MultiEditVariantsButton'
import { requestCheckDesigns } from './check-designs-request'
import { sketchSelectivePasteSpecs, type SketchSelectivePasteCommand } from './sketch-selective-paste'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { commitPendingEdits } from './pending-edits'
import { DraftInput } from './DraftInput'
import { ColorInput } from './ColorInput'
import { sketchPageColor, setSketchPageColor } from './sketch-page-color'
import { SketchStartPoints } from './SketchStartPoints'
import { FloatingColorPanelHost, SolidFillColorInput } from './ColorPickerPopover'
import { PaintEditor, PAINT_BLENDS as blends, PencilCapSection } from './PaintEditor'
import { colorSpaceName, defaultColorSettings, withDocumentSpace } from './color'
import { documentFitsUnmanagedSrgb, rewriteDocumentColorsForSpace, type PickerSpace } from './color-field'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { beginSharedStyleEdit, detachEditedSharedStyles } from './inspector-style-edit'
import { editableFillRows, isPlainSketchGroupTintHost, isSketchInstanceTintPaint } from './sketch-tint-fills'
import { SketchBorderControls, setSketchBorderWidth } from './SketchBorderControls'
import { SketchDashGapControls } from './SketchDashGapControls'
import { StrokeProfilePanel, syncIndividualStrokeWidth } from './StrokeProfilePanel'
import { TextInput } from './TextEditor'
import { detachTextPath } from './text-path-link'
import { SketchDataDialog } from './SketchDataDialog'
import { TextStylePanel } from './TextStylePanel'
import { TextSizingControls } from './TextSizingControls'
import { clearWholeTextRunColor, setWholeTextFontSize, wholeTextRunValues } from './text'
import { colorCopyValueFormats, formatColorCopyValue, readLastColorCopyFormat, rememberColorCopyFormat, writeClipboardText, type ColorCopyValueFormat } from './color-copy-value'
import { applyActiveTextRangeStyle } from './active-text-edit'
import { supportsStrokeAlignment } from './stroke-profile'
import { selectionParentBounds } from './canvas-view'
import { canAutoPinChild, figmaGroupConstraintMembers, nextConstraint } from './layout-constraints'
import { isEffectivelyLocked } from './layer-lock'
import { SketchPinControls } from './SketchPinControls'
import { ComponentPanel } from './ComponentPanel'
import { definitionOwner, instanceHasChanges, instanceOwner } from './components'
import { dormantVariantSet } from './sketch-variants'
import { CornerRadiusFields } from './corner-radius-fields'
import { SketchCornerControls } from './SketchCornerControls'
import { VectorCornerFields } from './VectorCornerFields'
import { MixedNumberField } from './MixedNumberField'
import { NumberField } from './fields'
import { LayerVariableModes } from './LayerVariableModes'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { setPageVariableMode } from './design-system'
import { propertyExpression } from './numeric-expression'
import { sketchAnchorPosition, sketchNumericAnchor } from './sketch-numeric-anchor'
import { LayoutPanel } from './LayoutPanel'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { hasClosedVectorPath, readVectorFillRule, setSelectionFillRule, type VectorFillRule } from './vector-fill-rule'
import { convertFigmaContainerType, dispatchEditorCommand } from './editor-commands'
import { desktopBridge } from './desktop'
import { formatShortcutCombo, shortcutLabel, shortcutPlatform } from './shortcut-profiles'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { useInterfacePreferences } from './interface-preference'
import { FramePresetPanel } from './FramePresetPanel'
import { addSpatialEffect, PreserveDepthControl, SpatialEffectRow, type SpatialKind } from './SpatialEffectsPanel'
import { frameSizePresetGate } from './frame-presets'
import { canFitFrameContents, editableFrameCrop, figmaPositionOffset, frameCropPatches, resizeNodeDimension, selectionMetric, setNodePosition } from './selection-properties'
import { setSketchFrameAdjustsContent, sketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { canSizeToFill } from './sketch-sizing-commands'
import {
  canReduceImageSize,
  canRemoveImageBackground,
  canReplaceImageLayer,
  canReplaceImageWithFill,
  canTrimImageTransparency,
  isImageLayer,
} from './sketch-image-commands'
import { SketchPointControls } from './SketchPointControls'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { frameEdgeDisplayLocal, sketchFrameDistance, sketchNestedFramePins } from './sketch-frame-distance'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import {
  LiveBlurEffectPanel,
  LiveDimensionField,
  LiveFrameEdgeFields,
  LiveGradientBlurFields,
  LivePositionFields,
  LiveZoomBlurCenterFields,
  RotationAngleField,
  RotationOriginButton,
} from './inspector-live-controls'
import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Plus, Minus, Trash2, ChevronUp, ChevronDown, ChevronRight, Eye, EyeOff, Link2, Unlink2, Minimize2, RotateCw, RotateCcw, Palette, Crosshair, Component as ComponentGlyph, Contrast, Ellipsis, Database } from 'lucide-react'
import type { Editor } from './engine'
import { VectorBrushPanel } from './VectorBrushPanel'
import { ShaderControls } from './ShaderControls'
import { CodeLayerSection } from './CodeLayerPanel'
import {
  MAX_SHAPE_POINTS,
  figmaDefaultStroke,
  supportsIndividualStrokes,
  type DesignDocument,
  type DesignNode,
  type Paint,
  type Stroke,
  type Effect,
  type Blend,
  type NodeBlend,
  paint,
  stroke,
  sketchDefaultStroke,
  effect,
  container,
  uid,
} from './model'
import { backdropEffect } from './kernel/render-dependency'
const effects: Record<Effect['kind'], string> = {
  shadow: '投影',
  'inner-shadow': '内阴影',
  blur: '图层模糊',
  'background-blur': '背景模糊',
  glass: '玻璃',
  noise: '噪声',
  texture: '纹理',
  'color-controls': '颜色调整',
  'gaussian-blur': '高斯模糊', 'motion-blur': '运动模糊', 'zoom-blur':'缩放模糊',
  shader: '着色器',
}
const effectKinds = Object.keys(effects) as Effect['kind'][]
const figmaEffectKinds: Effect['kind'][] = ['shadow', 'inner-shadow', 'blur', 'background-blur', 'glass', 'noise', 'texture', 'shader']
const sketchEffectKinds = effectKinds.filter(kind => kind !== 'blur' && kind !== 'zoom-blur')
const vectorPointKinds = ['vector','rectangle','line','ellipse','star','polygon']
const stackNames = { fills: '填充', strokes: '描边', effects: '效果' } as const

// Sweep is an extent. Normalizing a complete turn to zero hides a full ellipse.
function formatArcDegrees(value: number) {
  return String(Number((Math.round(value * 100) / 100).toFixed(2)))
}

type UnmanagedColorProfileOrigin = {
  session: number
  documentId: string
  rasterProfile: import('./model').DesignDocument['rasterProfile']
}
const unmanagedColorProfileOrigin = new WeakMap<Editor, UnmanagedColorProfileOrigin>()

// Camera presentation updates re-render the parent shell. The controls consume
// the editor's independent panel snapshot and must not rebuild for those frames.
type InspectorProps = {
  editor: Editor
  blurEffectIndex?: number
  blurStopIndex?: number
  onSelectBlurStop?: (index: number) => void
  onEditBlur?: (index: number | null) => void
  allowSpatial?: boolean
  allowSourceCanvasColor?: boolean
  onOpenDocumentColors?: () => void
  onOpenDocumentFonts?: () => void
  onPreviewSketchStart?: (id: string) => void
  onOpenPageVariables?: () => void
  onOpenPageStyles?: () => void
  onOpenPageExport?: () => void
  onEditSpecification?: (id: string) => void
  onRelaunchPlugin?: (request: { pluginId: string; command: string }) => void
}
const InspectorContent = memo(function InspectorContent({ editor, blurEffectIndex, blurStopIndex, onSelectBlurStop, onEditBlur, allowSpatial = true, allowSourceCanvasColor = false, onOpenDocumentColors, onOpenDocumentFonts, onPreviewSketchStart, onOpenPageVariables, onOpenPageStyles, onOpenPageExport, onEditSpecification, onRelaunchPlugin }: InspectorProps) {
  const { uiMode, figmaPropertyLabels } = useInterfacePreferences()
  const sketchStyles = uiMode === 'sketch'
  const spatialAllowed = allowSpatial && uiMode === 'figma'
  const removeStacks = useSketchStyleOptions(sketchStyles)
  const reorderSketchStyle = useSketchStyleReorder(editor)
  const [sketchFillOpen, toggleSketchFillOpen] = useSketchInspectorSectionOpen('fill', true)
  const [sketchStrokeOpen, toggleSketchStrokeOpen] = useSketchInspectorSectionOpen('stroke', true)
  const shortcutProfile = useShortcutProfile()
  const shortcutProfileMode = useShortcutProfileMode()
  const { locale, tr } = usePropertyText()
  const [context, setContext] = useState<{ x: number; y: number } | null>(null)
  const [rowContext, setRowContext] = useState<
    | { kind: 'paint'; field: StyleField; index: number; itemId: string; x: number; y: number }
    | { kind: 'export'; index: number; x: number; y: number }
    | { kind: 'section'; section: string; x: number; y: number }
    | null
  >(null)
  const [presetFrameId, setPresetFrameId] = useState<string | null>(null)
  const [blurToOpen, setBlurToOpen] = useState<string | null>(null)
  const [spatialOpen, setSpatialOpen] = useState<SpatialKind | null>(null)
  const [profileSwitch, setProfileSwitch] = useState<{
    from: PickerSpace
    to: PickerSpace
    error?: string
  } | null>(null)
  const [textDataOpen, setTextDataOpen] = useState(false)
  const readOnly = useEditorReadOnly(editor)
  const s = useEditorPanelSlice(editor, panel => ({
    doc: panel.doc,
    selection: panel.selection,
    page: panel.page,
    tool: panel.tool,
    busy: panel.busy,
    grid: panel.grid,
    snap: panel.snap,
    pencil: panel.pencil,
    frameCrop: panel.frameCrop,
    editingVertex: panel.editingVertex,
    editingVertices: panel.editingVertices,
    sketchPointSnap: panel.sketchPointSnap,
    snapPixels: panel.snapPixels,
  }))
  const ids = s.selection
  const n = projectedNode(s.doc, ids[0])
  const activeNodeId = ids.length === 1 ? ids[0] : undefined
  const editTargets = (targets: string[], fn: Parameters<Editor['updateProperties']>[1], label: string) =>
    editor.updateProperties(targets, (node, doc) => {
      const styleEdit = sketchStyles ? undefined : beginSharedStyleEdit(node)
      if (typeof fn === 'function') fn(node, doc)
      else Object.assign(node, fn)
      if (styleEdit) detachEditedSharedStyles(node, styleEdit)
      pruneInvalidIndexedBindings(node)
    }, label)
  const update = (fn: Parameters<Editor['updateProperties']>[1], label = '修改属性') => editTargets(ids, fn, label)
  const bindEffect = (nodeId: string, path: string, label: string, child: ReactNode) => (
    <PropertyVariableSlot editor={editor} nodeId={nodeId} path={path} kinds={['number']}
      applyLabel={`应用${label}变量`} boundPrefix={{ zh: `${label}变量`, en: 'Effect variable' }}
      unbindLabel={`解除${label}变量`} searchLabel="搜索效果变量" filterLabel="效果变量集合"
      listLabel="效果变量" emptyLabel="没有匹配的数值变量">{child}</PropertyVariableSlot>
  )
  const [glassToOpen, setGlassToOpen] = useState<string | null>(null)
  const [paintRow, setPaintRow] = useState<{ field: StyleField; id: string } | null>(null)
  const selectionKey = ids.join(',')
  useEffect(() => {
    setPaintRow(null)
    setContext(null)
    setRowContext(null)
    setPresetFrameId(null)
    setBlurToOpen(null)
    setSpatialOpen(null)
    setGlassToOpen(null)
    setProfileSwitch(null)
    setTextDataOpen(false)
  }, [selectionKey, editor.sessionGeneration, uiMode])
  useEffect(() => {
    if (spatialOpen && !n?.spatial?.[spatialOpen]) setSpatialOpen(null)
  }, [spatialOpen, n?.spatial])
  const applyProfileSwitch = (mode: 'assign' | 'convert') => {
    const pending = profileSwitch
    if (!pending) return
    const outcome = editor.change(mode === 'convert' ? '转换文档色彩配置文件' : '指定文档色彩配置文件', doc => {
      const current = (doc.colorManagement || defaultColorSettings()).documentSpace
      if ((current === 'srgb' || current === 'display-p3') && (pending.to === 'srgb' || pending.to === 'display-p3')) {
        rewriteDocumentColorsForSpace(doc, current, pending.to, mode)
      }
      if (!doc.colorManagement && doc.rasterProfile === 'analytic') doc.rasterProfile = 'figma'
      doc.colorManagement = withDocumentSpace(doc.colorManagement, pending.to)
      doc.schemaVersion = Math.max(doc.schemaVersion, 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
    })
    if (outcome.status === 'rejected') setProfileSwitch({ ...pending, error: outcome.message })
    else setProfileSwitch(null)
  }
  const blendMenuLabel = tr('混合模式')
  const previewingMenuBlend = useRef(false)
  const clearBlendPreview = () => {
    if (!previewingMenuBlend.current) return
    previewingMenuBlend.current = false
    editor.clearTransientPreview()
  }
  const onBlendMenuMouseOver = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null
    const option = target?.closest<HTMLElement>('.menu-select-menu[role="listbox"] [role="option"][data-value]')
    if (!option || event.currentTarget.getAttribute('aria-label') !== blendMenuLabel) return
    const value = option.dataset.value as NodeBlend | undefined
    if (!value || !editor.state.selection.length) return
    const validBlend = value === 'pass-through' || blends.includes(value as Blend)
    if (!validBlend) return
    previewingMenuBlend.current = true
    editor.setTransientPreview(draft => {
      for (const id of editor.state.selection) {
        const nodeTarget = draft.nodes[id]
        if (nodeTarget) nodeTarget.blend = value
      }
    })
  }
  const onBlendMenuMouseOut = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!previewingMenuBlend.current) return
    const related = event.relatedTarget as Node | null
    if (related instanceof Node && event.currentTarget.contains(related)) return
    clearBlendPreview()
  }
  useEffect(() => () => clearBlendPreview(), [editor])
  const relaunchActions = useMemo(
    () => (n ? nodeRelaunchActions(s.doc, n.id) : pageRelaunchActions(s.doc, s.page)),
    [s.doc, n, s.page],
  )
  const selectedNodes = useMemo(() => {
    if (ids.length <= 1) return []
    const top = new Set(editor.topSelection(true))
    const scoped = ids.filter((id) => top.has(id))
    return (scoped.length ? scoped : ids).map((id) => projectedNode(s.doc, id)).filter(Boolean)
  }, [ids, s.doc, s.selection, editor])
  if (s.tool === 'frame') return <SketchFrameTemplates editor={editor}/>
  if (sketchStyles && s.tool === 'graphic') return <GraphicTemplatePanel editor={editor} />
  if (s.tool === 'scale' && uiMode === 'sketch') return <ScaleInspector key={`${editor.sessionGeneration}:${s.page}:${s.selection.join(',')}`} editor={editor} />
  if (ids.length > 1) return <MultiSelectionInspector editor={editor} nodes={selectedNodes} />
  if (!n) {
    const space = s.doc.colorManagement?.documentSpace
    const defaultProfile = s.doc.designSystem?.sketchContainers?.sketchDocumentColorSpace === 1 ? 'sRGB' : tr('sRGB（默认）')
    const profile = space ? colorSpaceName(space) : defaultProfile
    const sketchColor = (sketchStyles && !!onOpenDocumentColors) || (allowSourceCanvasColor && uiMode === 'sketch' && s.page === s.doc.pages[0].id)
    const PageColorRow = sketchColor ? 'div' : 'label'
    const page = s.doc.pages.find(p => p.id === s.page)!
    const canvasColor = sketchColor ? sketchPageColor(s.doc, page) : undefined
    // Figma UI3 shows one Variables block on the page inspector that carries the
    // page-level mode pickers; Sketch keeps its existing read-only mode list.
    const collections = Object.entries(s.doc.designSystem?.collections || {})
    const variableModeFields = collections.map(([collectionId, collection]) => {
      const currentMode = page.variableModes?.[collectionId]
      return (
        <label key={collectionId} className="labeled-select">
          <span title={collection.name}>{collection.name}</span>
          <AppSelect
            ariaLabel={locale === 'en' ? `Page variable mode ${collection.name}` : `页面变量模式 ${collection.name}`}
            value={currentMode ? `mode:${currentMode}` : 'inherit'}
            options={[
              { value: 'inherit', label: locale === 'en' ? 'Auto' : '自动（跟随文档）' },
              ...collection.modes.map(mode => ({ value: `mode:${mode}`, label: mode })),
            ]}
            onChange={next => {
              const mode = next === 'inherit' ? undefined : next.slice(5)
              editor.change('设置页面变量模式', draft => setPageVariableMode(draft, s.page, collectionId, mode))
            }}
          />
        </label>
      )
    })
    const viewOptions = <>
      <label className="check-row">
        <input type="checkbox" checked={s.grid} onChange={event => editor.set({ grid: event.target.checked })} />
        {tr('显示网格')}
      </label>
      <label className="check-row">
        <input type="checkbox" checked={s.snap} onChange={event => editor.set({ snap: event.target.checked })} />
        {tr('智能吸附')}
      </label>
    </>
    return (
      <aside className={uiMode === 'figma' ? 'inspector page-inspector' : 'inspector'} data-geometry-mode={uiMode} aria-label={tr('页面')}>
        <div className={uiMode === 'figma' ? 'inspector-scroll' : 'sketch-page-properties'}>
        {sketchStyles && onOpenDocumentColors && <section data-property-section="document">
          <h3>{tr('文档')}
            <button type="button" title={`${locale === 'en' ? 'Document Settings' : '文档设置'} · ${formatShortcutCombo('Mod+Shift+,', shortcutPlatform())}`}
              aria-label={locale === 'en' ? 'Document settings' : '文档设置'} onClick={onOpenDocumentFonts ?? onOpenDocumentColors}><DocumentSettings size={16}/></button>
          </h3>
          <div className="sketch-document-field">
            <span>{tr('色彩配置文件')}</span>
            <button type="button" aria-label={tr('色彩配置文件')} aria-haspopup="dialog" onClick={onOpenDocumentColors}>
              {profile}
            </button>
            <button type="button" className="sketch-color-profile-switch"
              data-testid="sketch-document-color-profile-switch"
              aria-label={tr('切换色彩配置文件')}
              title={tr('在 sRGB 与 Display P3 之间切换')}
              disabled={s.busy || editor.interactionActive}
              onClick={() => {
                const current = (s.doc.colorManagement || defaultColorSettings()).documentSpace
                const from: PickerSpace = current === 'display-p3' ? 'display-p3' : 'srgb'
                const next: PickerSpace = from === 'display-p3' ? 'srgb' : 'display-p3'
                setProfileSwitch({ from, to: next })
              }}>⇄</button>
          </div>
        </section>}
        <section data-property-section="page">
          <h3>{tr("页面")}</h3>
          <PageColorRow className={sketchColor ? 'sketch-document-field' : 'paint-row'}>
            {canvasColor && <label className="sketch-canvas-switch">
              <input type="checkbox" role="switch" checked={canvasColor.enabled} disabled={s.busy || editor.interactionActive}
                onChange={event => {
                  const enabled = event.target.checked
                  editor.change('页面背景', doc => setSketchPageColor(doc, s.page, { ...canvasColor, enabled }))
                }} />
              {locale === 'en' ? 'Canvas color' : '添加画布颜色'}
            </label>}
            <ColorInput
              label={tr(sketchColor ? "画布颜色" : "页面背景")}
              value={canvasColor?.color ?? (page.background === 'transparent' ? '#f5f5f5' : page.background)}
              editableHex={uiMode === 'figma' || !!canvasColor}
              onChange={(color) =>
                editor.change('页面背景', (d) => {
                  if (canvasColor) setSketchPageColor(d, s.page, { enabled: true, color })
                  else {
                    const targetPage = d.pages.find(p => p.id === s.page)
                    if (targetPage) targetPage.background = color
                  }
                })
              }
            />
            {uiMode === 'figma' && (() => {
              const hiddenBg = page.background === 'transparent' || page.background === '#00000000'
              const hexMatch = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(page.background)
              const bgAlpha = hiddenBg ? 0 : hexMatch?.[2] ? Math.round((parseInt(hexMatch[2], 16) / 255) * 100) : 100
              const bgBase = hexMatch ? `#${hexMatch[1]}` : '#f5f5f5'
              const pageBgLabels = { en: { opacity: 'Background opacity %', toggle: hiddenBg ? 'Show page background' : 'Hide page background' }, 'zh-CN': { opacity: '页面背景不透明度 %', toggle: hiddenBg ? '显示画布背景' : '隐藏画布背景' } }[locale]
              return <div className="figma-page-bg-controls">
                <NumberField historyLabel="页面背景不透明度" diagnosticFamily={10} unit="percent" label={pageBgLabels.opacity} value={bgAlpha} min={0} max={100}
                  onChange={v => editor.change('页面背景', d => {
                    const targetPage = d.pages.find(p => p.id === s.page)
                    if (!targetPage) return
                    const clamped = Math.max(0, Math.min(100, Math.round(v)))
                    targetPage.background = clamped >= 100 ? bgBase : `${bgBase}${Math.round((clamped / 100) * 255).toString(16).padStart(2, '0')}`
                  })} />
                <button type="button" className="icon-btn" aria-label={pageBgLabels.toggle} title={pageBgLabels.toggle} aria-pressed={hiddenBg}
                  onClick={() => editor.change('页面背景', d => {
                    const targetPage = d.pages.find(p => p.id === s.page)
                    if (targetPage) targetPage.background = hiddenBg ? '#f5f5f5' : '#00000000'
                  })}>
                  {hiddenBg ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                </button>
              </div>
            })()}
            {!sketchColor && uiMode !== 'figma' && <span className="page-background-label">{tr("画布背景")}</span>}
          </PageColorRow>
          {uiMode === 'figma' && (() => {
            const label = { en: 'Show in exports', 'zh-CN': '在导出中显示' }[locale]
            return <label className="check-row" data-testid="page-show-in-exports">
              <input
                type="checkbox"
                checked={pageShowsBackgroundInExports(s.doc, s.page)}
                aria-label={label}
                onChange={event => {
                  const checked = event.currentTarget.checked
                  editor.change('导出中显示页面背景', d => {
                    setPageShowsBackgroundInExports(d, s.page, checked)
                  })
                }}
              />
              <span>{label}</span>
            </label>
          })()}
          {uiMode === 'figma' && page.children.length > 0 && <div className="selection-actions">
            <button type="button" data-testid="page-check-designs" disabled={s.busy || editor.interactionActive}
              onClick={() => requestCheckDesigns(editor, [])}>
              {{ en: 'Check designs', 'zh-CN': '检查设计' }[locale]}
            </button>
          </div>}
          {sketchStyles && onOpenDocumentColors ? <details className="sketch-document-view-options">
            <summary>{tr('视图选项')}</summary>{viewOptions}
          </details> : uiMode !== 'figma' ? viewOptions : null}
        </section>
        {!sketchStyles && onOpenDocumentColors && <section data-property-section="color-profile" className="page-inspector-action">
          <h3>{tr('色彩配置文件')}
            <button type="button" aria-label={tr('色彩配置文件')} aria-haspopup="dialog" onClick={onOpenDocumentColors}>
              {profile}
            </button>
            <button type="button" className="sketch-color-profile-switch"
              data-testid="document-color-profile-switch"
              aria-label={tr('切换色彩配置文件')}
              title={tr('在 sRGB 与 Display P3 之间切换')}
              disabled={s.busy || editor.interactionActive}
              onClick={() => {
                const wasUnmanaged = !s.doc.colorManagement
                const priorRasterProfile = s.doc.rasterProfile
                const current = (s.doc.colorManagement || defaultColorSettings()).documentSpace
                const next = current === 'display-p3' ? 'srgb' : 'display-p3'
                const savedOrigin = unmanagedColorProfileOrigin.get(editor)
                const canRestoreUnmanaged =
                  next === 'srgb' &&
                  !!savedOrigin &&
                  savedOrigin.session === editor.sessionGeneration &&
                  savedOrigin.documentId === s.doc.id &&
                  !!s.doc.colorManagement &&
                  s.doc.colorManagement.referenceWhiteNits === defaultColorSettings().referenceWhiteNits &&
                  s.doc.colorManagement.peakLuminanceNits === defaultColorSettings().peakLuminanceNits
                let restoredUnmanaged = false
                const outcome = editor.change('切换文档色彩配置文件', doc => {
                  if ((current === 'srgb' || current === 'display-p3') && (next === 'srgb' || next === 'display-p3'))
                    rewriteDocumentColorsForSpace(doc, current as PickerSpace, next, 'convert')
                  if (canRestoreUnmanaged && documentFitsUnmanagedSrgb(doc)) {
                    delete doc.colorManagement
                    if (savedOrigin.rasterProfile === undefined) delete doc.rasterProfile
                    else doc.rasterProfile = savedOrigin.rasterProfile
                    restoredUnmanaged = true
                    return
                  }
                  if (!doc.colorManagement && doc.rasterProfile === 'analytic') doc.rasterProfile = 'figma'
                  doc.colorManagement = withDocumentSpace(doc.colorManagement, next)
                  doc.schemaVersion = Math.max(doc.schemaVersion, 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
                })
                if (outcome.status === 'committed') {
                  if (wasUnmanaged && next === 'display-p3') {
                    unmanagedColorProfileOrigin.set(editor, {
                      session: editor.sessionGeneration,
                      documentId: s.doc.id,
                      rasterProfile: priorRasterProfile,
                    })
                  } else if (restoredUnmanaged || next === 'srgb') {
                    unmanagedColorProfileOrigin.delete(editor)
                  }
                }
              }}>⇄</button>
          </h3>
        </section>}
        {(sketchStyles || !onOpenPageVariables) && collections.length > 0 && (
          <section data-property-section="page-variable-modes" className="page-variable-modes">
            <h3>{locale === 'en' ? 'Variable modes' : '页面变量模式'}</h3>
            {variableModeFields}
          </section>
        )}
        {!sketchStyles && onOpenPageVariables && (
          <section data-property-section="variables" className="page-variables"
            data-variable-collections={collections.length}>
            <h3>{locale === 'en' ? 'Local variables' : '本地变量'}
              <button type="button" aria-label={locale === 'en' ? 'Open local variables' : '打开本地变量'}
                aria-haspopup="dialog"
                title={locale === 'en' ? 'Open local variables' : '打开本地变量'}
                disabled={s.busy || editor.interactionActive} onClick={onOpenPageVariables}>
                <Variable size={16} aria-hidden="true" />
              </button>
            </h3>
            {collections.length > 0
              ? <div className="page-variable-fields">{variableModeFields}</div>
              : <p className="page-variables-empty">{locale === 'en' ? 'No variables yet' : '暂无本地变量'}</p>}
          </section>
        )}
        {sketchStyles && onPreviewSketchStart && <SketchStartPoints editor={editor} english={locale === 'en'} play={onPreviewSketchStart} />}
        {uiMode === 'figma' && s.tool === 'pencil' && <PencilCapSection editor={editor} cap={s.pencil.cap ?? 'round'} />}
        {onOpenPageStyles && <section data-property-section="styles" className="page-inspector-action">
          <h3>{locale === 'en' ? 'Styles' : '样式'}
            <button type="button" aria-label={locale === 'en' ? 'Manage local styles' : '管理本地样式'} onClick={onOpenPageStyles}>
              <Palette size={16} aria-hidden="true" />
            </button>
          </h3>
          {uiMode === 'figma' && (() => {
            const localStyles = Object.entries(s.doc.designSystem?.styles ?? {})
            if (!localStyles.length) return null
            return <div className="figma-local-styles-preview" data-testid="page-local-styles-list">
              {localStyles.slice(0, 12).map(([styleId, item]) => {
                const swatch = item.kind === 'paint' && Array.isArray(item.value) ? (item.value[0] as Paint | undefined)?.color : undefined
                return <div key={styleId} className="figma-local-style-row" onClick={onOpenPageStyles}>
                  {swatch && <span className="figma-local-style-swatch" style={{ background: swatch }} />}
                  <span>{item.name}</span>
                </div>
              })}
            </div>
          })()}
        </section>}
        {onOpenPageExport && <section data-property-section="export" className="page-inspector-action">
          <h3>{tr('导出')}
            <button type="button" aria-label={locale === 'en' ? 'Export page' : '导出页面'} onClick={onOpenPageExport}>
              <Plus size={16} aria-hidden="true" />
            </button>
          </h3>
        </section>}
        {uiMode === 'figma' && relaunchActions.length > 0 && (
          <section data-property-section="relaunch" data-testid="inspector-relaunch-section">
            <h3>{locale === 'en' ? 'Plugin relaunch' : '插件快捷操作'}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {relaunchActions.map(action => (
                <button
                  key={`${action.pluginId}:${action.command}`}
                  type="button"
                  data-testid={`relaunch-btn-${action.pluginId}-${action.command}`}
                  title={action.description || `${action.pluginId}: ${action.command}`}
                  onClick={() => onRelaunchPlugin?.({ pluginId: action.pluginId, command: action.command })}
                  style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 2 }}
                >
                  <span>{action.command}</span>
                  {action.description && <span className="muted" style={{ fontSize: 11 }}>{action.description}</span>}
                </button>
              ))}
            </div>
          </section>
        )}
        </div>
        {uiMode === 'sketch' && profileSwitch && (
          <div
            className="modal-backdrop"
            role="presentation"
            onPointerDown={event => {
              if (event.target === event.currentTarget) setProfileSwitch(null)
            }}
          >
            <div
              className="modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={tr('更改文档色彩空间')}
              data-testid="sketch-color-profile-switch-dialog"
              tabIndex={-1}
              onKeyDown={event => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.stopPropagation()
                  setProfileSwitch(null)
                }
              }}
            >
              <h3>{tr('更改文档色彩空间')}</h3>
              <p>{tr('指定保留颜色数值，外观可能改变。转换会把未标记的 Hex 换算到新的色彩空间，以尽量保持外观。')}</p>
              <p>{colorSpaceName(profileSwitch.from)} → {colorSpaceName(profileSwitch.to)}</p>
              {profileSwitch.error && <p role="alert">{profileSwitch.error}</p>}
              <div className="modal-actions">
                <button type="button" onClick={() => setProfileSwitch(null)}>{tr('取消')}</button>
                <button
                  type="button"
                  data-testid="sketch-color-profile-convert"
                  disabled={profileSwitch.from !== 'srgb' && profileSwitch.from !== 'display-p3' ||
                    profileSwitch.to !== 'srgb' && profileSwitch.to !== 'display-p3'}
                  onClick={() => applyProfileSwitch('convert')}
                >{tr('转换')}</button>
                <button
                  type="button"
                  className="primary"
                  data-testid="sketch-color-profile-assign"
                  onClick={() => applyProfileSwitch('assign')}
                >{tr('指定')}</button>
              </div>
            </div>
          </div>
        )}
      </aside>
    )
  }
  const layerKind = uiMode === 'figma' && n.booleanOperation
    ? booleanOperationLabel(n.booleanOperation, locale, uiMode)
    : tr(n.connector ? '连接器' : n.graphic ? '图形容器' : uiMode === 'figma' && n.instance ? '实例' : uiMode === 'figma' && n.componentSet ? '组件集' : uiMode === 'figma' && n.component ? '组件' : {
      slice: '切片', frame: uiMode === 'sketch' ? '画框' : '画板', section: '分区', group: '编组', rectangle: '矩形', ellipse: '椭圆',
      polygon: '多边形', star: '星形', line: '直线', vector: '矢量', text: '文字',
    }[n.kind])
  const hasAutoLayout = n.layout !== undefined && n.layout.mode !== 'none'
  const autoLayoutLabel = tr(uiMode === 'sketch'
    ? (hasAutoLayout ? '移除层叠布局' : '添加层叠布局')
    : (hasAutoLayout ? '移除自动布局' : '添加自动布局'))
  const parents = editor.parentMap(s.doc)
  const maskGroupTarget = uiMode === 'figma' ? maskGroupMaskChild(s.doc, n) : undefined
  const maskFieldNode = n.mask ? n : maskGroupTarget
  const layerLocked = isEffectivelyLocked(s.doc, n.id, parents)
  const propertyEditBlocked = readOnly || !!s.busy || isProtectedPage(s.doc, s.page)
  const en = locale === 'en'
  const sketchPropertyLock = uiMode === 'sketch' && layerLocked
  const sketchLocked = sketchPropertyLock
  const presetGate = frameSizePresetGate(s.doc, s.page, ids, parents)
  const showFramePreset = presetGate === 'ready' || presetGate === 'locked' || presetGate === 'instance'
  const framePresetButton = showFramePreset ? <button type="button" className="frame-size-preset"
    title={uiMode === 'sketch' ? tr('选择模板') : undefined}
    disabled={presetGate !== 'ready' || s.busy || editor.interactionActive}
    onClick={() => { if (commitPendingEdits(editor) && frameSizePresetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap()) === 'ready') setPresetFrameId(n.id) }}>
    <FrameGlyph size={16} aria-hidden/>{uiMode === 'sketch' ? <span className="sr-only">{tr('选择模板')}</span> : tr('画框尺寸预设')}
  </button> : null
  const units = propertyUnits(s.doc, n.id, parents)
  const authoredFills = projectedNode(editor.authoredDocument, n.id)?.fills ?? n.fills
  const visibleFills = authoredFills.filter(paint => paint.visible && paint.opacity > 0)
  const opaqueFill = visibleFills.length === 1 && visibleFills[0].kind === 'solid'
    && visibleFills[0].blend === 'normal' && visibleFills[0].opacity === 1
    && /^#[0-9a-f]{6}$/i.test(visibleFills[0].color) ? visibleFills[0] : undefined
  // #5838: Frame/Symbol container Tints live in `n.fills` as an explicit
  // `sketch-instance-tint` placeholder; the Fills list edits only real fills.
  const fillRows = editableFillRows(n.fills)
  const tintRows = uiMode === 'figma'
    ? n.fills.map((paint, index) => ({ paint, index })).filter(row => isSketchInstanceTintPaint(row.paint))
    : []
  const activeBackdrop = opaqueFill && backdropEffect(n.effects)
  const styleDescription = styleUnitDescription(s.doc, [n.id], parents)
  const constraintParent = projectedNode(s.doc, parents.get(n.id) || '')
  const frameDistance = uiMode === 'sketch' ? sketchFrameDistance(s.doc, n.id, parents) : undefined
  const frameNode = frameDistance ? projectedNode(s.doc, frameDistance.frameId) : undefined
  const positionOffset = uiMode === 'figma'
    ? figmaPositionOffset(s.doc, n.id, parents)
    : frameDistance ? { x: frameDistance.offsetX, y: frameDistance.offsetY } : { x: 0, y: 0 }
  let figmaConstraintAnchor: DesignNode = n
  let enclosingParent = constraintParent
  let insideTransparentGroup = false
  while (
    enclosingParent?.kind === 'group' &&
    !enclosingParent.graphic &&
    !enclosingParent.instance &&
    !enclosingParent.booleanOperation &&
    Math.abs(enclosingParent.transform[0] - 1) < 1e-6 &&
    Math.abs(enclosingParent.transform[1]) < 1e-6 &&
    Math.abs(enclosingParent.transform[2]) < 1e-6 &&
    Math.abs(enclosingParent.transform[3] - 1) < 1e-6
  ) {
    insideTransparentGroup = true
    figmaConstraintAnchor = enclosingParent
    enclosingParent = projectedNode(s.doc, parents.get(enclosingParent.id) || '')
  }
  const constraintFlow = !!enclosingParent?.layout && enclosingParent.layout.mode !== 'none'
  const figmaConstraintFrame = uiMode === 'figma' && enclosingParent?.kind === 'frame' && !enclosingParent.graphic && (!constraintFlow || !!figmaConstraintAnchor.sizing?.absolute || n.kind === 'slice')
    ? enclosingParent
    : undefined
  const figmaGroupMembers = uiMode === 'figma' && n.kind === 'group' && !n.graphic && !n.instance && !n.booleanOperation
    ? figmaGroupConstraintMembers(s.doc, n)
    : null
  // #3167: Section children have no constraints (kernel constrain() early-returns on section).
  // #3169: Figma groups inside a frame propagate constraints to their member layers, and
  // individual members inside transparent groups expose frame-scoped constraints directly.
  const directFrameConstraints = !!enclosingParent && !enclosingParent.graphic
    && enclosingParent.kind === 'frame'
    && (!constraintFlow || !!figmaConstraintAnchor.sizing?.absolute || n.kind === 'slice')
    && (uiMode === 'figma' || !insideTransparentGroup)
    && (uiMode !== 'figma' || n.kind !== 'group' || !figmaGroupMembers || figmaGroupMembers.length > 0)
  const showConstraints = directFrameConstraints || (uiMode === 'sketch' && (sketchNestedFramePins(s.doc, n.id, parents) ||
    (constraintParent?.kind === 'group' && canAutoPinChild(constraintParent, n))))
  const updateBounds = (edit: (node: DesignNode) => void, label?: string) => {
    const source = editor.state.doc
    const adjustingSketchFrame = sketchStyles && n.kind === 'frame' && !n.graphic && !sketchFrameAdjustsContent(s.doc, n)
    if (s.frameCrop !== n.id || editableFrameCrop(editor) !== n.id) {
      if (!adjustingSketchFrame) { update(edit, label); return }
      editor.updateProperties(ids, (node, draft) => {
        edit(node)
        const patches = sketchFrameContentPatches(source, node.id, { transform: node.transform, width: node.width, height: node.height, sizing: node.sizing })
        if (!patches) return
        for (const [patchId, patch] of Object.entries(patches)) {
          if (patchId !== node.id && draft.nodes[patchId]) Object.assign(draft.nodes[patchId], patch)
        }
      }, label ?? '调整画框尺寸')
      return
    }
    editor.updateProperties(ids, (node, draft) => {
      edit(node)
      const { transform, width, height, sizing } = node
      const patches = frameCropPatches(source, node.id, { transform, width, height, sizing })
      for (const [patchId, patch] of Object.entries(patches)) {
        if (patchId !== node.id && draft.nodes[patchId]) Object.assign(draft.nodes[patchId], patch)
      }
    }, '裁切画框')
  }
  const resolvePositionInput = (axis: 'x' | 'y') => (text: string, original: number) => {
    const suffix = sketchNumericAnchor(text, axis)
    if (!suffix) return
    const doc = editor.state.doc, layer = projectedNode(doc, n.id), parents = editor.parentMap(doc)
    if (!layer) return
    const parent = projectedNode(doc, parents.get(n.id) || '')
    if (parent?.layout && parent.layout.mode !== 'none' && !layer.sizing?.absolute)
      throw new Error('层叠布局控制该图层的位置')
    const distance = sketchFrameDistance(doc, n.id, parents)
    const frame = distance && projectedNode(doc, distance.frameId)
    if (!distance || !frame) throw new Error('该图层没有可换算的画框坐标')
    const units = propertyUnits(doc, n.id, parents), box = selectionParentBounds(doc, n.id)
    const variables = {
      w: selectionMetric(layer, 'width', doc, units), h: selectionMetric(layer, 'height', doc, units),
      x: (box.x + positionOffset.x) * units.parentX, y: (box.y + positionOffset.y) * units.parentY,
    }
    const scale = axis === 'x' ? units.parentX : units.parentY
    const shift = (axis === 'x' ? distance.offsetX : distance.offsetY) * scale
    const local = sketchAnchorPosition(suffix.expression, suffix.anchor, original,
      (axis === 'x' ? frame.width : frame.height) * scale, (axis === 'x' ? box.width : box.height) * scale, variables) - shift
    return { value: local + shift, commit: () => updateBounds(node => setNodePosition(node, axis, local, doc, units)) }
  }
  const positionFields = <LivePositionFields
    editor={editor} node={n} doc={s.doc} page={s.page} activeNodeId={activeNodeId}
    parents={parents} positionOffset={positionOffset} sketch={sketchStyles}
    resolveX={sketchStyles ? resolvePositionInput('x') : undefined}
    resolveY={sketchStyles ? resolvePositionInput('y') : undefined}
    updateBounds={updateBounds} />
  const writeFrameEdge = (edge: 'right' | 'bottom', value: number) => updateBounds(node => {
    const doc = editor.state.doc
    const distance = sketchFrameDistance(doc, node.id, parents)
    const frame = distance && projectedNode(doc, distance.frameId)
    if (!distance || !frame) throw new Error('当前图层没有可写的画框距离')
    const box = selectionParentBounds(doc, node.id, node.transform)
    const freshUnits = propertyUnits(doc, node.id, parents)
    const { axis, displayLocal } = frameEdgeDisplayLocal(edge, value, box, distance, frame, freshUnits.parentX, freshUnits.parentY)
    setNodePosition(node, axis, displayLocal, doc, freshUnits)
  })
  const sketchPoints = sketchStyles && (s.tool === 'vector' || s.tool === 'paint-bucket' || s.tool === 'cut') && ids.length === 1 && vectorPointKinds.includes(n.kind)
  const figmaVectorPoints = !sketchStyles && ['vector', 'pen', 'bend'].includes(s.tool) && ids.length === 1 && vectorPointKinds.includes(n.kind)
  const booleanParentId = parents.get(n.id)
  const booleanParent = booleanParentId ? projectedNode(s.doc, booleanParentId) : undefined
  const insideBooleanParent = booleanParent?.booleanOperation ? booleanParent : undefined
  const positionFixedByStack = n.kind !== 'slice' && constraintFlow && !n.sizing?.absolute
  const frameEdgeFields = frameDistance && frameNode ? <LiveFrameEdgeFields
    editor={editor} node={n} doc={s.doc} page={s.page} activeNodeId={activeNodeId} parents={parents}
    frameDistance={frameDistance} frameNode={frameNode} disabled={positionFixedByStack} writeFrameEdge={writeFrameEdge} /> : null
  const angleField = <RotationAngleField editor={editor} node={n} activeNodeId={activeNodeId} page={s.page}
    documentId={s.doc.id} parents={parents} uiMode={uiMode} label={tr("旋转 °")} update={update} />
  const dimensionField = (field: 'width' | 'height') => <LiveDimensionField
    editor={editor} node={n} doc={s.doc} page={s.page} activeNodeId={activeNodeId} parents={parents}
    field={field} uiMode={uiMode} constraintParent={constraintParent} constraintFlow={constraintFlow} updateBounds={updateBounds}
    positionOffset={positionOffset} />
  const changeOrientation = locale === 'en' ? 'Change Orientation' : '更改方向'
  const orientationWidth = selectionMetric(n, 'width', s.doc, units)
  const orientationHeight = selectionMetric(n, 'height', s.doc, units)
  const orientationButton = <button type="button" className="geometry-proportion geometry-orientation"
    data-testid="geometry-change-orientation" aria-label={changeOrientation} title={changeOrientation}
    disabled={layerLocked || !Number.isFinite(orientationWidth + orientationHeight) ||
      orientationWidth <= 0 || orientationHeight <= 0 || orientationWidth === orientationHeight}
    onClick={() => {
      if (!commitPendingEdits(editor)) return
      const document = editor.state.doc
      updateBounds(node => {
        const width = selectionMetric(node, 'width', document)
        const height = selectionMetric(node, 'height', document)
        if (!Number.isFinite(width + height) || width <= 0 || height <= 0 || width === height) return
        const constrained = node.constrainProportions === true
        if (constrained) node.constrainProportions = false
        resizeNodeDimension(node, 'width', height, document)
        resizeNodeDimension(node, 'height', width, document)
        if (constrained) node.constrainProportions = true
      }, '更改方向')
    }}><RectangleHorizontal size={14} aria-hidden /></button>
  const proportion = sketchStyles && removeStacks && n.kind !== 'frame'
    ? orientationButton
    : <div className="geometry-proportion-pair">
      <label className="geometry-proportion" title={tr("锁定宽高比")}>
        <input type="checkbox" aria-label={tr("锁定宽高比")} checked={!!n.constrainProportions}
          onChange={event => update(node => { node.constrainProportions = event.target.checked }, '锁定宽高比')} />
        {sketchStyles ? (n.constrainProportions ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />) : n.constrainProportions ? <Link2 size={14} aria-hidden /> : <Unlink2 size={14} aria-hidden />}
      </label>
      {n.kind === 'frame' && orientationButton}
    </div>
  const primitiveShape = n.kind === 'polygon' || n.kind === 'star'
  const primitiveCount = primitiveShape && <NumberField historyLabel="顶点数量" diagnosticFamily={2} unit="number"
    label={uiMode === 'figma' && locale === 'en' ? 'Count' : tr('顶点数量')}
    value={n.points} min={3} max={MAX_SHAPE_POINTS}
    sliderLabel={uiMode === 'sketch' ? tr('顶点数量滑块') : undefined}
    sliderResetValue={n.kind === 'star' ? 5 : 3}
    onChange={value => update(node => { node.points = Math.round(value) })} />
  const primitiveRatio = n.kind === 'star' && <NumberField historyLabel="内半径 %" diagnosticFamily={2} unit="percent"
    label={uiMode === 'figma' && locale === 'en' ? 'Ratio' : tr('内半径 %')}
    value={n.innerRadius * 100} min={0} max={100}
    sliderLabel={uiMode === 'sketch' ? tr('内半径滑块') : undefined}
    sliderResetValue={(n.kind === 'star' ? (3 - Math.sqrt(5)) / 2 : 0.45) * 100}
    onChange={value => update(node => { node.innerRadius = value / 100 })} />
  const primitiveCorner = primitiveShape && !n.network && <div className="geometry-primitive-corner"><UnitNumberField unitDescription={styleDescription}
    historyLabel="顶点圆角" diagnosticFamily={2} unit="length" unitScale={units.style}
    label={uiMode === 'figma' && locale === 'en' ? 'Corner radius' : tr('顶点圆角')} min={0} value={n.cornerRadius ?? 0}
    onChange={value => update(node => { node.cornerRadius = value })} /></div>
  // Polygon/star rounding reads the same authored `smoothing` field as the
  // rectangle corner controls; the kernel feeds it to
  // `rounded_polygon_radii_smoothed` for these kinds.
  const primitiveSmoothing = primitiveShape && !n.network && <div className="geometry-primitive-smoothing"><NumberField historyLabel="圆角平滑 %" diagnosticFamily={2}
    unit="percent" label={tr("圆角平滑 %")} caption={locale === 'en' ? 'Smooth' : '平滑'}
    sliderLabel={uiMode === 'sketch' ? (locale === 'en' ? 'Smoothing' : '平滑度') : undefined}
    value={n.smoothing * 100} min={0} max={100}
    sliderResetValue={0}
    onChange={value => update(node => { node.smoothing = value / 100 }, '圆角平滑 %')} /></div>
  const figmaDimension = (axis: 'width' | 'height') =>
    <PropertyVariableSlot editor={editor} nodeId={n.id} path={axis === 'width' ? 'width' : 'height'} kinds={['number']}
      applyLabel={axis === 'width' ? '应用宽度变量' : '应用高度变量'}
      boundPrefix={axis === 'width' ? { zh: '宽度变量', en: 'Width variable' } : { zh: '高度变量', en: 'Height variable' }}
      unbindLabel={axis === 'width' ? '解除宽度变量' : '解除高度变量'}
      searchLabel={axis === 'width' ? '搜索宽度变量' : '搜索高度变量'}
      filterLabel={axis === 'width' ? '宽度变量集合' : '高度变量集合'}
      listLabel={axis === 'width' ? '宽度变量' : '高度变量'} emptyLabel="没有匹配的数值变量">
      {dimensionField(axis)}
    </PropertyVariableSlot>
  const dimensionsRow = <div className="geometry-dimensions">
    {uiMode === 'figma' ? figmaDimension('width') : dimensionField('width')}
    {uiMode === 'figma' ? figmaDimension('height') : dimensionField('height')}
    {proportion}
    {sketchStyles && <button type="button" title={locale === 'en' ? 'Scale · K' : '缩放 · K'}
      aria-label={locale === 'en' ? 'Scale' : '缩放'}
      disabled={layerLocked || s.busy || editor.interactionActive}
      onClick={() => void dispatchEditorCommand(editor, 'set-tool-scale')}><Maximize size={14}/></button>}
  </div>
  const dimensionsExtras = <>
    {primitiveShape && <div className="geometry-primitive-fields" role="group"
      aria-label={locale === 'en' ? 'Shape' : '形状'}>{primitiveCount}{primitiveRatio}{primitiveCorner}{primitiveSmoothing}</div>}
    {container(n) && n.kind === 'frame' && !(uiMode === 'sketch' && (n.layout?.mode === 'horizontal' || n.layout?.mode === 'vertical')) &&
      <label className="check-row geometry-clip">
      <input type="checkbox" checked={n.clip} onChange={event => update(node => { node.clip = event.target.checked })} />
      {tr("裁剪超出内容")}
    </label>}
    {sketchStyles && n.kind === 'frame' && !n.graphic &&
      <label className="check-row geometry-adjust-content">
        <input type="checkbox" aria-label={tr('调整大小时调整内容')} checked={sketchFrameAdjustsContent(s.doc, n)}
          disabled={layerLocked || !!n.instance || !!n.instanceOrigin}
          onChange={event => update((node, doc) => setSketchFrameAdjustsContent(doc, node, event.target.checked), '调整大小时调整内容')} />
        {tr('调整大小时调整内容')}
      </label>}
  </>
  const dimensions = <>
    {dimensionsRow}
    {dimensionsExtras}
  </>
  const fieldName = (field: StyleField) => uiMode === 'sketch' && field === 'strokes' ? '边框' : stackNames[field]
  const clearStack = (field: StyleField) => {
    if (field === 'effects') onEditBlur?.(null)
    update(node => clearStyleStack(node, field), `移除全部${fieldName(field)}`)
  }
  const stackButton = (field: StyleField, add?: () => void) => {
    const label = tr(`${removeStacks ? '移除全部' : '添加'}${fieldName(field)}`)
    return <button type="button" title={label} aria-label={label}
      disabled={removeStacks && !n[field].length && !n.styleRefs?.[field]}
      onClick={() => removeStacks ? clearStack(field) : add?.()}>
      {removeStacks ? <Minus size={16} /> : <Plus size={16} />}
    </button>
  }
  const cleanupDisabledButton = (field: StyleField) => {
    if (!sketchStyles || !n[field].some(row => row.visible === false)) return null
    const label = locale.startsWith('en') ? 'Remove Disabled Items' : '清除未启用项'
    return <button type="button" className="sketch-cleanup-disabled" aria-label={label} title={label}
      disabled={layerLocked || s.busy || editor.interactionActive}
      onClick={() => {
        if (!commitPendingEdits(editor)) return
        update((node, doc) => {
          if (field === 'effects') {
            for (let index = node.effects.length - 1; index >= 0; index--) if (node.effects[index].visible === false) removeEffectRow(node, index)
          } else {
            for (let index = node[field].length - 1; index >= 0; index--) if (node[field][index].visible === false) removePaintRow(node, field, index, doc)
          }
        }, label)
      }}><Trash2 size={14} /></button>
  }
  const rowEdit = (fn: Parameters<Editor['updateProperties']>[1], label: string) => editTargets([n.id], fn, label)
  const paintRowProps = (field: StyleField, index: number, id: string) => ({
    field,
    index,
    count: field === 'fills' ? fillRows.length : n[field].length,
    itemId: id,
    selected: paintRow?.field === field && paintRow.id === id,
    disabled: propertyEditBlocked || layerLocked,
    onSelect: (next: string) => setPaintRow({ field, id: next }),
    onReorder: (from: number, to: number) => rowEdit((node, doc) => {
      if (field === 'effects') moveEffectRow(node, from, to)
      else movePaintRow(node, field as PaintRowField, from, to, doc)
    }, `调整${fieldName(field)}顺序`),
    onCopy: () => { const item = n[field][index]; if (item) copyPaintRow(field, item, { node: n, index, document: s.doc }) },
    onPaste: () => { rowEdit((node, doc) => { appendCopiedPaintRow(node, field, !!doc.colorManagement, doc) }, `粘贴${fieldName(field)}`) },
    onDuplicate: () => { rowEdit((node, doc) => { if (field === 'effects') duplicateEffectRow(node, index); else duplicatePaintRow(node, field as PaintRowField, index, doc) }, `复制${fieldName(field)}`) },
    onDelete: () => rowEdit((node, doc) => {
      if (field === 'effects') removeEffectRowById(node, id)
      else removePaintRowById(node, field as PaintRowField, id, doc)
    }, `删除${fieldName(field)}`),
    onUndo: () => void dispatchEditorCommand(editor, 'undo'),
    onRedo: () => void dispatchEditorCommand(editor, 'redo'),
  })
  const visibilityCheckbox = (field: StyleField, i: number) => {
    const property = n[field][i]
    const label = `${tr('启用')} ${tr(fieldName(field))} ${i + 1}`
    return <input type="checkbox" role="switch" className="sketch-style-check" aria-label={label} title={`${label} · ${tr('按住 Option 点击可快速删除')}`}
      checked={property.visible}
      onClick={event => {
        if (!event.altKey) return
        event.preventDefault()
        if (field === 'effects') onEditBlur?.(null)
        update((node, doc) => {
          if (field === 'effects') removeEffectRow(node, i)
          else removePaintRow(node, field, i, doc)
        }, `删除${fieldName(field)}`)
      }}
      onChange={event => {
        const visible = event.currentTarget.checked
        if (field === 'effects' && !visible) onEditBlur?.(null)
        update(node => {
          const current = node[field].find(item => item.id === property.id)
          if (!current) return
          current.visible = visible
        }, '切换可见性')
      }} />
  }
  const listControls = (field: StyleField, i: number, inRow = false) => {
    const editableIndices = field === 'fills' && n.fills[i] && !isSketchInstanceTintPaint(n.fills[i])
      ? fillRows.map(row => row.index) : null
    const editablePos = editableIndices ? editableIndices.indexOf(i) : -1
    const canMoveUp = editableIndices ? editablePos > 0 : i > 0
    const canMoveDown = editableIndices
      ? editablePos >= 0 && editablePos < editableIndices.length - 1
      : i < n[field].length - 1
    const upTarget = editableIndices ? editableIndices[editablePos - 1] : i - 1
    const downTarget = editableIndices ? editableIndices[editablePos + 1] : i + 1
    const itemId = n[field][i]?.id
    const showReorder = sketchStyles || (editableIndices ? editableIndices.length > 1 : n[field].length > 1)
    const moveRow = (direction: -1 | 1) => {
      if (!commitPendingEdits(editor) || !editor.settleOwnedPropertyPreview('edit')) return
      update((target, doc) => {
        const list = target[field]
        const current = itemId ? list.findIndex(item => item.id === itemId) : i
        if (current < 0 || current >= list.length) return
        let destination: number
        if (field === 'fills' && !isSketchInstanceTintPaint(target.fills[current])) {
          const slots = editableFillRows(target.fills).map(row => row.index)
          const pos = slots.indexOf(current)
          const nextPos = pos + direction
          if (pos < 0 || nextPos < 0 || nextPos >= slots.length) return
          destination = slots[nextPos]
        } else {
          destination = current + direction
          if (destination < 0 || destination >= list.length) return
        }
        if (field === 'effects') moveEffectRow(target, current, destination)
        else movePaintRow(target, field, current, destination, doc)
      }, `调整${fieldName(field)}顺序`)
    }
    return (
    <div className="mini-actions" onClickCapture={field === 'effects' ? () => onEditBlur?.(null) : undefined}>
      {sketchStyles && !inRow && visibilityCheckbox(field, i)}
      {showReorder && <><button
        type="button"
        title={tr("上移")}
        disabled={!canMoveUp}
        onClick={() => { if (canMoveUp) moveRow(-1) }}
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        title={tr("下移")}
        disabled={!canMoveDown}
        onClick={() => { if (canMoveDown) moveRow(1) }}
      >
        <ChevronDown size={14} />
      </button>
      </>}
      {!sketchStyles && <button
        type="button"
        title={tr("切换可见性")}
        onClick={() =>
          update((target) => {
            const idx = itemId ? target[field].findIndex(item => item.id === itemId) : i
            if (idx >= 0 && target[field][idx]) {
              target[field][idx].visible = !target[field][idx].visible
            }
          })
        }
      >
        {n[field][i].visible ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>}
      <button
        title={tr("删除")}
        onClick={() =>
          update((n, doc) => {
            if (field === 'effects') removeEffectRow(n, i)
            else removePaintRow(n, field, i, doc)
          })
        }
      >
        {!sketchStyles && uiMode === 'figma' ? <Minus size={14} /> : <Trash2 size={14} />}
      </button>
    </div>
    )
  }
  const backdropFillNotice = (effect: Effect) => effect === activeBackdrop && opaqueFill && <div className="effect-fill-notice">
    <p>{tr('不透明填充遮住了此效果')}</p>
    <SolidFillColorInput
      target={{ kind: 'solid-fill', nodeId: n.id, fillId: opaqueFill.id, fillIndex: authoredFills.indexOf(opaqueFill) }}
      value="100" opacity label={tr('调整填充不透明度')} buttonText={tr('调整填充不透明度')}
    />
  </div>
  const usesSketchRamp = (effect: Effect) => !!(effect.gradientBlur?.sketch || effect.inactiveGradientBlur?.parameters.sketch)
  const nativeBlurSettings = (kind: Effect['kind']) =>
    uiMode === 'figma'
      ? kind === 'blur' || kind === 'background-blur' || kind === 'gaussian-blur' || kind === 'motion-blur' || kind === 'zoom-blur'
      : isMotionZoomBlur(kind) || isSketchProgressiveBlur(kind)
  const dormant = uiMode === 'sketch' && dormantVariantSet(s.doc,n)
  const inDefinition = definitionOwner(s.doc, n.id, parents)
  const activeComponent = Boolean(n.component || n.componentSet || n.instance || dormant || inDefinition || instanceOwner(s.doc, n.id))
  const canRepeat = !n.mask && n.kind !== 'slice'
  const extraLayerControls = <>
    <VectorBrushPanel editor={editor} node={n} />
    {n.pathOffset !== undefined && isOffsetPathSupportedNode(n) && s.tool !== 'offset-path' &&
      <SketchOffsetPathPanel key={`offset-${n.id}`} editor={editor} node={n} />}
    <BoardPanel editor={editor} node={n} onEditSpecification={onEditSpecification} />
    <CodeLayerSection key={`${editor.sessionGeneration}:${n.id}`} editor={editor} node={n} />
    {uiMode === 'figma' && (canRepeat || !!n.repeat) && <details className="figma-extra-layer-controls" open={!!n.repeat || undefined}>
      <summary>{locale === 'en' ? 'Repeat' : '重复变换'}</summary>
      <RepeatPanel editor={editor} node={n} />
    </details>}
  </>
  const addEffectChoice = (choice: string) => {
    if (propertyEditBlocked || editor.readOnly) return
    if (choice === 'fade') {
      if (uiMode === 'sketch' && canUseSketchFade(n) && !n.sketchFade) {
        update(target => { if (canUseSketchFade(target) && !target.sketchFade) target.sketchFade = defaultSketchFade() }, '添加渐隐')
        editor.set({ sketchFadeEdit: { id: n.id, stop: 0 } })
      }
      return
    }
    if (choice === 'pose' || choice === 'perspective') {
      if (spatialAllowed && addSpatialEffect(editor, n.id, choice)) setSpatialOpen(choice)
      return
    }
    const kind = choice as Effect['kind'] | ''
    if (!kind || n.effects.length >= resourceLimits().maxEffectsPerLayer) return
    if (uiMode === 'sketch' && !canAddSketchEffect(kind, n.effects, n)) return
    const added = kind === 'glass' ? createGlassEffect(uiMode) : effect(kind)
    if (uiMode === 'figma' && kind === 'shadow') added.showShadowBehindNode = false
    if (uiMode === 'sketch' && kind === 'background-blur') added.sketchBackdrop = true
    if (uiMode === 'sketch' && kind === 'shadow') {
      added.shadowKnockout = true
      added.sketchShadowOffset = true
    }
    if (nativeBlurSettings(kind) && kind !== 'zoom-blur') added.radius = uiMode === 'figma' ? 4 : 10
    update(target => {
      if (target.effects.length >= resourceLimits().maxEffectsPerLayer || uiMode === 'sketch' && !canAddSketchEffect(kind, target.effects, target)) return
      if (added.glass) prepareGlassFill(target, uiMode)
      target.effects.push(added)
    }, '添加效果')
    if (added.glass) setGlassToOpen(added.id)
    else if (nativeBlurSettings(kind)) setBlurToOpen(added.id)
  }
  const effectAddItems = [
    ...(uiMode === 'sketch' ? sketchEffectKinds : figmaEffectKinds).map(kind => ({
      value: kind,
      label: tr(uiMode === 'sketch' && kind === 'motion-blur' ? '运动和缩放模糊' :
        uiMode === 'sketch' && kind === 'gaussian-blur' ? effects.blur : effects[kind]),
      disabled: uiMode === 'sketch' && !canAddSketchEffect(kind, n.effects, n),
    })),
    ...(uiMode === 'sketch' && canUseSketchFade(n) ? [{
      value: 'fade', label: locale === 'en' ? 'Fade' : '渐隐', disabled: !!n.sketchFade,
    }] : []),
    ...(spatialAllowed ? [
      { value: 'pose', label: locale === 'en' ? '3D transform' : '3D 变换', disabled: !!n.spatial?.pose || ['slice', 'section'].includes(n.kind) },
      { value: 'perspective', label: locale === 'en' ? 'Perspective' : '透视', disabled: !!n.spatial?.perspective || n.kind !== 'frame' || !!n.graphic },
    ] : []),
  ]
  const canQuick3D = spatialAllowed && !['slice', 'section'].includes(n.kind)
  const quick3DButton = canQuick3D ? (
    <button
      type="button"
      className="inspector-3d-quick-btn"
      data-testid="inspector-3d-quick-entry"
      aria-pressed={!!n.spatial?.pose}
      aria-label={locale === 'en' ? '2.5D / 3D Transform' : '2.5D / 3D 变换'}
      title={locale === 'en' ? '2.5D / 3D Transform' : '2.5D / 3D 变换'}
      disabled={layerLocked || s.busy || editor.interactionActive}
      onClick={() => {
        if (n.spatial?.pose) {
          setSpatialOpen(current => current === 'pose' ? null : 'pose')
        } else if (addSpatialEffect(editor, n.id, 'pose')) {
          setSpatialOpen('pose')
        }
      }}
    >
      3D
    </button>
  ) : null
  const sectionPasteCommands = (section: string | undefined): (SketchSelectivePasteCommand | 'swap-fills-and-strokes' | 'paste-properties' | 'paste-properties-no-corners')[] => {
    switch (section) {
      case 'fill': return ['paste-fills', 'paste-replace-fills', 'paste-image-as-fill', 'swap-fills-and-strokes']
      case 'stroke': return ['paste-borders', 'paste-replace-borders', 'swap-fills-and-strokes']
      case 'appearance': return ['paste-properties', 'paste-properties-no-corners', 'paste-fills', 'paste-borders', 'paste-shadows', 'paste-effects', 'swap-fills-and-strokes']
      case 'tints': return ['paste-fills', 'paste-replace-fills']
      case 'shadows': return ['paste-shadows', 'paste-replace-shadows', 'paste-inner-shadows', 'paste-replace-inner-shadows']
      case 'inner-shadows': return ['paste-inner-shadows', 'paste-replace-inner-shadows', 'paste-shadows', 'paste-replace-shadows']
      case 'blur':
      case 'noise-texture':
      case 'color-adjust': return ['paste-effects', 'paste-shadows', 'paste-inner-shadows']
      case 'effects': return ['paste-effects', 'paste-shadows', 'paste-replace-shadows', 'paste-inner-shadows']
      default: return []
    }
  }
  const handleInspectorRowContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (sketchPropertyLock || sketchLocked || s.busy || editor.interactionActive) return
    const target = event.target as HTMLElement | null
    if (!target || target.closest('input, textarea, select, [contenteditable="true"]')) return
    const heading = target.closest('h3')
    if (heading && event.currentTarget.contains(heading)) {
      const section = heading.closest<HTMLElement>('[data-property-section]')?.dataset.propertySection
      if (section && sectionPasteCommands(section).length) {
        event.preventDefault()
        event.stopPropagation()
        setContext(null)
        setRowContext({ kind: 'section', section, x: event.clientX, y: event.clientY })
        return
      }
    }
    const paintEl = target.closest<HTMLElement>('[data-paint-row][data-paint-field]')
    if (paintEl && event.currentTarget.contains(paintEl)) {
      const field = paintEl.dataset.paintField as StyleField | undefined
      const index = Number(paintEl.dataset.paintIndex)
      if ((field === 'fills' || field === 'strokes' || field === 'effects') &&
          Number.isInteger(index) && index >= 0 && index < n[field].length) {
        event.preventDefault()
        event.stopPropagation()
        const itemId = paintEl.dataset.paintId || n[field][index].id
        setPaintRow({ field, id: itemId })
        setContext(null)
        setRowContext({ kind: 'paint', field, index, itemId, x: event.clientX, y: event.clientY })
        return
      }
    }
    const exportEl = target.closest<HTMLElement>('.node-export-setting')
    if (exportEl && event.currentTarget.contains(exportEl)) {
      const allExports = [...event.currentTarget.querySelectorAll<HTMLElement>('.node-export-setting')]
      const index = allExports.indexOf(exportEl)
      if (index >= 0 && n.exportSettings && index < n.exportSettings.length) {
        event.preventDefault()
        event.stopPropagation()
        setContext(null)
        setRowContext({ kind: 'export', index, x: event.clientX, y: event.clientY })
      }
    }
  }
  return (
    <>
    <aside className="inspector" data-node-id={n.id} data-node-name={n.name} data-geometry-mode={uiMode} data-sketch-locked={sketchPropertyLock || undefined} aria-label={propertyOwnerLabel(n.name, locale)}>
      <div className={uiMode === 'figma' ? 'panel-tabs property-selection-context' : 'panel-tabs'}>
        {uiMode === 'figma' ? <div className="property-selection-title">
          {(n.kind === 'frame' || n.kind === 'group' || n.kind === 'section') &&
            !n.component && !n.componentSet && !n.instance && !n.instanceOrigin && !n.booleanOperation && !dormant && !n.graphic ? (
            <AppSelect<'frame' | 'group' | 'section'>
              className="figma-container-type"
              ariaLabel={locale === 'en' ? 'Container type' : '容器类型'}
              triggerTestId="figma-container-type-select"
              menuTestId="figma-container-type-menu"
              disabled={s.busy || editor.interactionActive || layerLocked}
              value={n.kind}
              options={([['frame', '画框', 'Frame'], ['group', '编组', 'Group'], ['section', '分区', 'Section']] as const)
                .map(([target, zh, en]) => ({
                  value: target,
                  label: locale === 'en' ? en : zh,
                  disabled: !canChangeSketchContainer(s.doc, n, constraintParent, target),
                }))}
              onChange={next => {
                if (next === n.kind) return
                convertFigmaContainerType(editor, next)
              }}
            />
          ) : (
            <h2 title={`${n.name} (${layerKind})`}>{layerKind}</h2>
          )}
        </div> : (n.kind === 'group' || n.kind === 'frame' || n.kind === 'section') &&
          !n.component && !n.componentSet && !n.instance && !n.booleanOperation && !dormant ? (
          <AppSelect<string>
            className="sketch-container-type"
            ariaLabel={locale === 'en' ? 'Layer type' : '图层类型'}
            disabled={s.busy || editor.interactionActive || sketchLocked || !editor.topSelection().length}
            value={n.graphic ? 'graphic' : n.kind}
            options={([['frame', '画框', 'Frame'], ['graphic', '图形', 'Graphic'], ['group', '编组', 'Group'], ['section', '分区', 'Section']] as const)
              .map(([target, zh, en]) => ({
                value: target as string,
                label: locale === 'en' ? en : zh,
                disabled: !canChangeSketchContainer(s.doc, n, constraintParent, target),
              }))}
            onChange={next => {
              if (next === 'section' || next === 'frame' || next === 'graphic' || next === 'group')
                void dispatchEditorCommand(editor, `sketch-container-${next}`)
            }}
          />
        ) : <span>{n.componentSet || dormant ? (locale === 'en' ? 'Variant Set' : '变体集') : n.component ? tr('组件') : n.instance ? tr('实例') : layerKind}</span>}
        <span className="inspector-layer-name" data-testid="inspector-layer-name" title={n.name}>{n.name}</span>
        <div className="property-context-actions">
          {sketchStyles && n.instance && !n.instanceOrigin && (
            <button
              type="button"
              data-testid="sketch-title-reset-overrides"
              aria-label={en ? 'Reset all overrides' : '重置全部覆盖'}
              title={en ? 'Reset all overrides' : '重置全部覆盖'}
              disabled={s.busy || editor.interactionActive || layerLocked || !instanceHasChanges(s.doc, n.id)}
              onClick={() => editor.resetInstance(n.id)}
            >
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
          {uiMode === 'figma' && <DesignStatusToggle editor={editor} nodes={[n]} />}
          {uiMode === 'figma' && <MultiEditVariantsButton editor={editor} locale={locale} showLabel />}
          {uiMode === 'figma' && n.kind === 'section' && !n.instanceOrigin && <button type="button"
            className="design-status-check" disabled={s.busy || editor.interactionActive}
            onClick={() => requestCheckDesigns(editor, [n.id])}>
            {locale === 'en' ? 'Check designs' : '检查设计'}
          </button>}
          {uiMode === 'figma' && n.kind !== 'section' && <>
            <button
              type="button"
              data-testid="figma-quick-create-component"
              disabled={s.busy || editor.interactionActive || !!n.component || !!n.componentSet || !!n.instanceOrigin || !!inDefinition || layerLocked}
              aria-label={tr('创建组件')}
              title={tr('创建组件')}
              onClick={() => void dispatchEditorCommand(editor, 'create-component')}
            >
              <ComponentGlyph size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="figma-quick-mask"
              aria-pressed={!!n.mask || !!maskGroupTarget}
              disabled={s.busy || editor.interactionActive || !!n.instanceOrigin || layerLocked || (!n.visible && !n.mask && !maskGroupTarget)}
              aria-label={tr(n.mask || maskGroupTarget ? '移除蒙版' : '用作蒙版')}
              title={tr(n.mask || maskGroupTarget ? '移除蒙版' : '用作蒙版')}
              onClick={() => void dispatchEditorCommand(editor, 'mask-selection')}
            >
              <Contrast size={14} aria-hidden="true" />
            </button>
          </>}
          <button
            type="button"
            data-testid="inspector-round-to-pixel"
            disabled={s.busy || editor.interactionActive || layerLocked}
            aria-label={tr('取整到像素')}
            title={tr('取整到像素')}
            onClick={() => void dispatchEditorCommand(editor, 'round-to-pixel')}
          >
            <Grid2X2 size={14} aria-hidden="true" />
          </button>
          {(() => {
            const visibilityButton = (
              <button type="button" disabled={s.busy || editor.interactionActive}
                aria-pressed={!n.visible}
                aria-label={tr(n.visible ? '隐藏所选图层' : '显示所选图层')} title={tr(n.visible ? '隐藏所选图层' : '显示所选图层')}
                onClick={() => void dispatchEditorCommand(editor, n.visible ? 'hide-selection' : 'show-selection')}>
                {n.visible ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
              </button>
            )
            return uiMode === 'figma' ? (
              <PropertyVariableSlot editor={editor} nodeId={n.id} path="visible" kinds={['boolean']} preserveField
                applyLabel="应用可见性变量" boundPrefix={{ zh: '可见性变量', en: 'Visibility variable' }} unbindLabel="解除可见性变量"
                searchLabel="搜索布尔变量" filterLabel="布尔变量集合" listLabel="布尔变量" emptyLabel="没有匹配的布尔变量">
                {visibilityButton}
              </PropertyVariableSlot>
            ) : visibilityButton
          })()}
          <button type="button" disabled={s.busy || editor.interactionActive}
            aria-pressed={!!n.locked}
            aria-label={tr(n.locked ? '解锁所选图层' : '锁定所选图层')} title={tr(n.locked ? '解锁所选图层' : '锁定所选图层')}
            onClick={() => void dispatchEditorCommand(editor, n.locked ? 'unlock-selection' : 'lock-selection')}>
            {n.locked ? <LockKeyhole size={14} aria-hidden="true" /> : <UnlockKeyhole size={14} aria-hidden="true" />}
          </button>
          <button type="button" aria-label={tr("更多图层操作")} onClick={event => {
            const box = event.currentTarget.getBoundingClientRect()
            setContext(event.detail ? { x: event.clientX, y: event.clientY } : { x: box.right, y: box.bottom })
          }}><Ellipsis size={14} aria-hidden="true" /></button>
        </div>
      </div>
      <fieldset className="inspector-edit-scope" disabled={sketchPropertyLock} data-testid="inspector-edit-scope">
      {sketchStyles && !sketchPoints && <div className="sketch-inspector-alignment"><AlignmentControls editor={editor} compact /></div>}
      <div className="inspector-scroll" onContextMenu={handleInspectorRowContextMenu}>
        {uiMode === 'figma' && s.tool === 'scale' &&
          <ScaleInspector embedded key={`${editor.sessionGeneration}:${s.page}:${s.selection.join(',')}`} editor={editor} />}
        <fieldset className="sketch-locked-fieldset" disabled={sketchLocked}>
        {isOffsetPathSupportedNode(n) && s.tool === 'offset-path' &&
          <SketchOffsetPathPanel key={`offset-${n.id}`} editor={editor} node={n} activeTool />}
        {activeComponent && <ComponentPanel editor={editor} node={n} ids={ids} />}
        {insideBooleanParent && (
          <InspectorBooleanOperandBanner
            editor={editor}
            doc={s.doc}
            node={n}
            parent={insideBooleanParent}
            parents={parents}
            busy={s.busy}
            interactionActive={editor.interactionActive}
          />
        )}
        {styleDescription && <p role="note" className="property-unit-notice">{tr('＊ 最大缩放系数换算。')}{tr(styleDescription)}</p>}
        {uiMode === 'figma' && figmaVectorPoints && <FigmaVectorPointControls editor={editor} node={n} styleScale={units.style} />}
        {sketchPoints ? <SketchPointControls editor={editor} node={n} /> : <>
        <section className="geometry-position-section" data-property-section="position">
          {sketchStyles ? <div className="sketch-position-fields">
            <fieldset className="geometry-position" disabled={positionFixedByStack}>{positionFields}</fieldset>
            {frameEdgeFields}
            {n.kind !== 'section' && <div className="geometry-rotation">{angleField}
              <div className="geometry-actions">
                <button type="button" aria-label={tr("顺时针旋转 90°")} title={tr("顺时针旋转 90°")}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => void dispatchEditorCommand(editor, 'rotate-90-right')}><RotateCw size={16} /></button>
                <button type="button" aria-label={tr("逆时针旋转 90°")} title={tr("逆时针旋转 90°")}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => void dispatchEditorCommand(editor, 'rotate-90-left')}><RotateCcw size={16} /></button>
                <FlipControls editor={editor} />
                <RotationOriginButton editor={editor} ariaLabel={tr("切换自定义旋转中心")} title={tr("切换自定义旋转中心")}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => void dispatchEditorCommand(editor, 'toggle-rotation-origin')}><Crosshair size={14} /></RotationOriginButton>
              </div>
            </div>}
          </div> : <>
            <h3>{tr("位置")}</h3>
            <AlignmentControls editor={editor} compact />
            <fieldset className="geometry-position" disabled={positionFixedByStack}>{positionFields}</fieldset>
            {n.kind !== 'section' && <div className="geometry-rotation">
              {angleField}
              <div className="geometry-actions">
                <button type="button" aria-label={tr("顺时针旋转 90°")} title={tr("顺时针旋转 90°")}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => void dispatchEditorCommand(editor, 'rotate-90-right')}><RotateCw size={16} />
                  {figmaPropertyLabels && <span className="property-control-caption" aria-hidden="true">{tr("顺时针旋转 90°")}</span>}
                </button>
                <button type="button" aria-label={tr("逆时针旋转 90°")} title={tr("逆时针旋转 90°")}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => void dispatchEditorCommand(editor, 'rotate-90-left')}><RotateCcw size={16} />
                  {figmaPropertyLabels && <span className="property-control-caption" aria-hidden="true">{tr("逆时针旋转 90°")}</span>}
                </button>
                <FlipControls editor={editor} />
                <RotationOriginButton editor={editor} ariaLabel={tr("切换自定义旋转中心")} title={tr("切换自定义旋转中心")}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => void dispatchEditorCommand(editor, 'toggle-rotation-origin')}><Crosshair size={14} />
                  {figmaPropertyLabels && <span className="property-control-caption" aria-hidden="true">{tr("切换自定义旋转中心")}</span>}
                </RotationOriginButton>
              </div>
            </div>}
          </>}
          {/* A layer with nothing to pin to has no pin box. Sketch used to keep a
              disabled one, which showed as a faint, overlapping W/H/A group (#2933). */}
          {showConstraints && (uiMode === 'sketch' ? <SketchPinControls key={`${editor.sessionGeneration}:${n.id}`}
            editor={editor} node={n}
            disabled={s.busy || editor.interactionActive || !constraintParent || !canAutoPinChild(constraintParent, n)} />
          : (() => {
            const constraintTargets = figmaGroupMembers && figmaGroupMembers.length > 0 ? figmaGroupMembers : [n]
            const refFrame = figmaConstraintFrame ?? constraintParent
            const readAxisAnchor = (axis: 'horizontal' | 'vertical') => {
              const first = constraintTargets[0]?.constraints?.[axis] || 'start'
              return constraintTargets.every(item => (item.constraints?.[axis] || 'start') === first) ? first : 'mixed' as const
            }
            const hAnchor = readAxisAnchor('horizontal')
            const vAnchor = readAxisAnchor('vertical')
            const anchorNames = { start: '左侧', center: '居中', end: '右侧', stretch: '左右拉伸', scale: '比例缩放', mixed: '混合' } as const
            const vAnchorNames = { start: '顶部', center: '居中', end: '底部', stretch: '上下拉伸', scale: '比例缩放', mixed: '混合' } as const
            const hText = tr(anchorNames[hAnchor])
            const vText = tr(vAnchorNames[vAnchor])
            const applyFigmaConstraint = (edit: (target: DesignNode) => void) => {
              if (figmaGroupMembers && figmaGroupMembers.length > 0) {
                const memberIds = figmaGroupMembers.map(item => item.id)
                editor.updateProperties([...memberIds, n.id], (target) => {
                  if (target.id === n.id) {
                    delete target.constraints
                    return
                  }
                  edit(target)
                  if (refFrame && target.constraints) {
                    target.constraints.referenceWidth = refFrame.width
                    target.constraints.referenceHeight = refFrame.height
                    target.constraints.frameScoped = true
                  }
                }, '修改约束')
              } else {
                update(node => {
                  edit(node)
                  if (refFrame && node.constraints) {
                    node.constraints.referenceWidth = refFrame.width
                    node.constraints.referenceHeight = refFrame.height
                    if (insideTransparentGroup) node.constraints.frameScoped = true
                  }
                }, '修改约束')
              }
            }
            return (
              <details className="figma-constraints-disclosure" open>
                <summary className="figma-constraints-summary">
                  <span>{tr('父画板尺寸约束')}</span>
                  <span className="figma-constraints-badge">{hText} · {vText}</span>
                </summary>
                <div className="figma-constraints-body">
                  <div className="constraint-box" role="group" aria-label={tr("父画板尺寸约束")}>
                    {([
                      ['top', 'vertical', 'start', tr('顶部')],
                      ['left', 'horizontal', 'start', tr('左侧')],
                      ['right', 'horizontal', 'end', tr('右侧')],
                      ['bottom', 'vertical', 'end', tr('底部')],
                    ] as const).map(([edge, axis, anchor, label]) => {
                      const current = axis === 'horizontal' ? hAnchor : vAnchor
                      return <button key={edge} type="button" className={`constraint-edge edge-${edge}`} aria-label={label}
                        aria-pressed={current === anchor || current === 'stretch'}
                        title={tr('按住 Shift 同时约束对边')}
                        onClick={event => applyFigmaConstraint(node => {
                          node.constraints = { horizontal: 'start', vertical: 'start', ...node.constraints, [axis]: nextConstraint(node.constraints?.[axis] || 'start', anchor, event.shiftKey) }
                        })} />
                    })}
                    <button type="button" className="constraint-center-axis edge-center-horizontal"
                      data-testid="constraint-center-horizontal" aria-label={tr('水平居中')}
                      aria-pressed={hAnchor === 'center'}
                      onClick={() => applyFigmaConstraint(node => {
                        node.constraints = { vertical: 'start', ...node.constraints, horizontal: 'center' }
                      })} />
                    <button type="button" className="constraint-center-axis edge-center-vertical"
                      data-testid="constraint-center-vertical" aria-label={tr('垂直居中')}
                      aria-pressed={vAnchor === 'center'}
                      onClick={() => applyFigmaConstraint(node => {
                        node.constraints = { horizontal: 'start', ...node.constraints, vertical: 'center' }
                      })} />
                    <button type="button" className="constraint-edge edge-center" aria-label={tr('居中')}
                      aria-pressed={hAnchor === 'center' && vAnchor === 'center' ? true : (hAnchor === 'center' || vAnchor === 'center' ? 'mixed' : false)}
                      data-center-horizontal={hAnchor === 'center' ? 'true' : undefined}
                      data-center-vertical={vAnchor === 'center' ? 'true' : undefined}
                      onClick={() => applyFigmaConstraint(node => {
                        node.constraints = { horizontal: 'center', vertical: 'center', ...node.constraints }
                        node.constraints.horizontal = 'center'
                        node.constraints.vertical = 'center'
                      })} />
                  </div>
                  <div className="figma-constraints-selects">
                    {(['horizontal', 'vertical'] as const).map((axis, idx) => {
                      const axisValue = axis === 'horizontal' ? hAnchor : vAnchor
                      return (
                        <MenuSelect
                          key={axis}
                          label={tr(idx ? '垂直约束' : '水平约束')}
                          value={axisValue}
                          options={[
                            ...(axisValue === 'mixed' ? [{ value: 'mixed', label: tr('混合'), disabled: true }] : []),
                            { value: 'start', label: idx ? tr("顶部") : tr("左侧") },
                            { value: 'center', label: tr("居中") },
                            { value: 'end', label: idx ? tr("底部") : tr("右侧") },
                            { value: 'stretch', label: idx ? tr("上下拉伸") : tr("左右拉伸") },
                            { value: 'scale', label: tr("比例缩放") },
                          ]}
                          onChange={(nextVal) => {
                            const constraint = nextVal as NonNullable<DesignNode['constraints']>['horizontal']
                            applyFigmaConstraint(node => {
                              node.constraints = {
                                horizontal: 'start',
                                vertical: 'start',
                                ...node.constraints,
                                [axis]: constraint,
                              }
                            })
                          }}
                        />
                      )
                    })}
                  </div>
                </div>
              </details>
            )
          })())}
        </section>
        <section data-property-section="layout">
          <h3 className="layout-section-heading">
            {tr(uiMode === 'figma' && hasAutoLayout ? '自动布局' : '布局')}
            <span className="layout-heading-actions">
              {sketchStyles && framePresetButton}
              {(n.kind === 'frame' || (sketchStyles && (n.kind === 'text' || n.kind === 'section'))) &&
                <button type="button" aria-label={tr('调整尺寸以适应内容')}
                title={tr('调整尺寸以适应内容') + (sketchStyles || desktopBridge()?.platform === 'win32' ? ' ' + shortcutLabel('fit-frame-content', { profile: shortcutProfile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, profileExplicit: shortcutProfileMode !== 'follow-layout' }) : '')}
                disabled={layerLocked || !canFitFrameContents(s.doc, n, sketchStyles)}
                onClick={() => void dispatchEditorCommand(editor, 'fit-frame-content')}><Minimize2 size={16} /></button>}
              {sketchStyles && <button type="button" data-testid="sketch-size-to-fill"
                aria-label={locale === 'en' ? 'Size to Fill' : '调整为填充'}
                title={locale === 'en' ? 'Size to Fill' : '调整为填充'}
                disabled={layerLocked || !canSizeToFill(s.doc, ids, parents)}
                onClick={() => void dispatchEditorCommand(editor, 'size-to-fill')}><Maximize size={16} /></button>}
              {n.kind !== 'slice' && !n.graphic && !(uiMode === 'figma' && n.kind === 'section' && !hasAutoLayout) && <button type="button" aria-label={autoLayoutLabel} title={autoLayoutLabel}
                disabled={layerLocked || s.busy || editor.interactionActive} onClick={() => void dispatchEditorCommand(editor,
                  hasAutoLayout ? 'remove-auto-layout' : 'auto-layout')}>
                {hasAutoLayout ? <Minus size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
              </button>}
            </span>
          </h3>
          {sketchStyles && dimensions}
          {sketchStyles && n.kind === 'text' && !constraintParent?.graphic && <TextSizingControls editor={editor} nodes={[n]} sketch disabled={layerLocked || s.busy || editor.interactionActive} />}
          {uiMode === 'figma' && framePresetButton}
          {n.kind==='slice' && uiMode === 'figma' && dimensions}
          {n.kind==='slice' && constraintFlow && (
            <label className="check-row" data-testid="slice-auto-layout-exempt">
              <input type="checkbox" checked disabled readOnly aria-label={tr('忽略自动布局')} />
              {tr('忽略自动布局（绝对定位）')}
            </label>
          )}
          {uiMode === 'figma' && n.kind === 'ellipse' && !n.network && (
            <div className="ellipse-arc-fields">
              <NumberField historyLabel="圆弧起始 °" caption="⌒" formatValue={formatArcDegrees} diagnosticFamily={2} unit="angle" label={tr("圆弧起始 °")} value={(n.arc?.startAngle ?? 0) * 180 / Math.PI}
                onChange={v => update(n => { n.arc = { sweepAngle: Math.PI * 2, innerRadius: 0, ...n.arc, startAngle: v * Math.PI / 180 } })} />
              <NumberField historyLabel="圆弧扫过 °" caption="◡" formatValue={formatArcDegrees} diagnosticFamily={2} unit="angle" label={tr("圆弧扫过 °")} value={(n.arc?.sweepAngle ?? Math.PI * 2) * 180 / Math.PI} min={-360} max={360}
                onChange={v => update(n => { n.arc = { startAngle: 0, innerRadius: 0, ...n.arc, sweepAngle: v * Math.PI / 180 } })} />
              <NumberField historyLabel="圆环内径 %" caption="◎" diagnosticFamily={2} unit="percent" label={tr("圆环内径 %")} value={(n.arc?.innerRadius ?? 0) * 100} min={0} max={100}
                onChange={v => update(n => { n.arc = { startAngle: 0, sweepAngle: Math.PI * 2, ...n.arc, innerRadius: v / 100 } })} />
              {n.arc && Math.abs(n.arc.sweepAngle) < Math.PI * 2 - 1e-6 && (
                <NumberField historyLabel="圆角" caption="⌜" diagnosticFamily={2} unit="length" label={tr("圆角")} min={0} value={n.cornerRadius ?? 0}
                  onChange={v => update(n => { n.cornerRadius = v })} />
              )}
            </div>
          )}
          {n.kind!=='slice' && <LayoutPanel editor={editor} node={n} ids={ids} uiMode={uiMode} embedded
            geometry={uiMode === 'figma' ? dimensionsRow : undefined}
            geometryExtras={uiMode === 'figma' ? <>
              {dimensionsExtras}
              {n.kind === 'text' && !constraintParent?.graphic && <TextSizingControls editor={editor} nodes={[n]} disabled={layerLocked || s.busy || editor.interactionActive} />}
            </> : undefined} />}
        </section>
        </>}
        {n.kind!=='slice' && <section data-property-section="appearance">
          <h3>
            {sketchStyles ? (locale === 'en' ? 'Style' : '样式') : tr("外观")}
            {uiMode === 'figma' && <span className="inspector-heading-actions">
              <button type="button" className="icon-btn" data-testid="appearance-visibility-toggle"
                aria-label={tr(n.visible ? '隐藏图层' : '显示图层')}
                title={tr(n.visible ? '隐藏图层' : '显示图层')}
                aria-pressed={!n.visible}
                onClick={() => update(target => { target.visible = !target.visible }, '切换可见性')}>
                {n.visible ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
              </button>
            </span>}
          </h3>
          {uiMode === 'figma' && <LayerVariableModes editor={editor} ids={ids} />}
          {uiMode === 'sketch' && ids.length === 1 && <SketchLayerStyle key={n.id} editor={editor} node={n} />}
          {(() => {
            const rawOpacityControl = (
              <NumberField historyLabel="透明度 %" diagnosticFamily={10} unit="percent"
                label={tr("透明度 %")}
                caption={uiMode === 'figma' ? '◐' : undefined}
                sliderLabel={uiMode === 'sketch' ? '图层不透明度滑块' : undefined}
                value={n.opacity * 100}
                min={0}
                max={100}
                sliderResetValue={100}
                onChange={(v) =>
                  update((n) => {
                    n.opacity = v / 100
                  })
                }
              />
            )
            const opacityControl = uiMode === 'figma' ? (
              <PropertyVariableSlot editor={editor} nodeId={n.id} path="opacity" kinds={['number']}
                applyLabel="应用不透明度变量" boundPrefix={{ zh: '不透明度变量', en: 'Opacity variable' }} unbindLabel="解除不透明度变量"
                searchLabel="搜索不透明度变量" filterLabel="不透明度变量集合" listLabel="不透明度变量" emptyLabel="没有匹配的数值变量">
                {rawOpacityControl}
              </PropertyVariableSlot>
            ) : rawOpacityControl
            const previewLayerBlend = (hovered: NodeBlend | null) => {
              if (!hovered) {
                editor.clearTransientPreview()
                return
              }
              editor.setTransientPreview(draft => {
                for (const id of ids) {
                  const target = draft.nodes[id]
                  if (target) target.blend = hovered
                }
              })
            }
            const blendControl = (
              <label className="labeled-select">{tr("混合模式")}<MenuSelect
                  label={tr("混合模式")}
                  value={n.blend}
                  options={[
                    { value: 'pass-through', label: blendModeLabel('pass-through', locale) },
                    ...blends.map((b) => ({ value: b, label: blendModeLabel(b, locale) })),
                  ]}
                  onChange={(value) => {
                    editor.clearTransientPreview()
                    update((n) => {
                      n.blend = value
                    })
                  }}
                  onOpenChange={(open) => { if (!open) clearBlendPreview() }}
                  onMenuMouseOver={onBlendMenuMouseOver}
                  onMenuMouseOut={onBlendMenuMouseOut}
                /></label>
            )
            const booleanCorners = !!n.booleanOperation
            const roundedCorners = ['rectangle', 'frame', 'section'].includes(n.kind)
            const hasCorners = roundedCorners || booleanCorners
            if (uiMode === 'figma' && hasCorners) {
              const showMore = roundedCorners && n.smoothing > 0
              return <>
                <CornerRadiusFields disabled={propertyEditBlocked} editor={editor} nodeId={n.id} radii={n.radii} tr={tr} update={update}
                  leadingField={opacityControl} unitDescription={styleDescription} unitScale={units.style}
                  uniformOnly={booleanCorners} autoCorners={!!n.autoCorners} />
                <div className="field-grid figma-appearance-pair">
                  <AppSelect<NodeBlend>
                    ariaLabel={tr("混合模式")}
                    value={n.blend}
                    options={[
                      { value: 'pass-through', label: blendModeLabel('pass-through', locale) },
                      ...blends.map((b) => ({ value: b, label: blendModeLabel(b, locale) })),
                    ]}
                    onOptionHover={previewLayerBlend}
                    onChange={(value) => update((node) => { node.blend = value })}
                  />
                </div>
                {roundedCorners && <details className="layout-options figma-appearance-more" open={showMore || undefined}>
                  <summary>{{ en: 'Corner smoothing', 'zh-CN': '圆角平滑' }[locale]}</summary>
                  <NumberField historyLabel="圆角平滑 %" diagnosticFamily={2} unit="percent"
                    label={tr("圆角平滑 %")}
                    caption={locale === 'en' ? 'Smooth' : '平滑'}
                    value={n.smoothing * 100}
                    min={0}
                    max={100}
                    onChange={(v) =>
                      update((n) => {
                        n.smoothing = v / 100
                      })
                    }
                  />
                </details>}
              </>
            }
            if (uiMode === 'figma') {
              return <>
                <div className="field-grid figma-appearance-pair">
                  {opacityControl}
                  <AppSelect<NodeBlend>
                    ariaLabel={tr("混合模式")}
                    value={n.blend}
                    options={[
                      { value: 'pass-through', label: blendModeLabel('pass-through', locale) },
                      ...blends.map((b) => ({ value: b, label: blendModeLabel(b, locale) })),
                    ]}
                    onOptionHover={previewLayerBlend}
                    onChange={(value) =>
                      update((n) => {
                        n.blend = value
                      })
                    }
                  />
                </div>
                {n.kind === 'vector' && n.vectorGeometry?.cornerSource &&
                  <VectorCornerFields disabled={propertyEditBlocked || sketchPropertyLock} key={n.id} geometry={n.vectorGeometry} styleScale={units.style}
                    styleDescription={styleDescription} update={update}/>}
              </>
            }
            return <>
              <div className="sketch-style-mix">{blendControl}
                <div className="sketch-appearance-opacity">{opacityControl}</div>
              </div>
              {hasCorners && <SketchCornerControls key={n.id} node={n} update={update}
                unitDescription={styleDescription} unitScale={units.style} uniformOnly={booleanCorners} />}
              {n.kind === 'vector' && n.vectorGeometry?.cornerSource &&
                <VectorCornerFields disabled={propertyEditBlocked || sketchPropertyLock} key={n.id} geometry={n.vectorGeometry} styleScale={units.style}
                  styleDescription={styleDescription} update={update}/>}
            </>
          })()}
        </section>}
        {sketchStyles && isImageLayer(n) && (
          <section data-property-section="image" data-testid="sketch-image-actions">
            <h3>{locale === 'en' ? 'Image' : '图像'}</h3>
            <div className="field-grid">
              <button type="button" data-testid="sketch-image-replace" disabled={layerLocked || !canReplaceImageLayer(editor)}
                onClick={() => void dispatchEditorCommand(editor, 'sketch-image-replace')}>
                {locale === 'en' ? 'Replace…' : '替换…'}
              </button>
              <button type="button" data-testid="sketch-image-trim" disabled={layerLocked || !canTrimImageTransparency(editor)}
                onClick={() => void dispatchEditorCommand(editor, 'sketch-image-trim-transparency')}>
                {locale === 'en' ? 'Trim Transparency' : '裁剪透明区域'}
              </button>
              <button type="button" data-testid="sketch-image-reduce" disabled={layerLocked || !canReduceImageSize(editor)}
                onClick={() => void dispatchEditorCommand(editor, 'sketch-image-reduce-size')}>
                {locale === 'en' ? 'Reduce Image Size…' : '减小图像大小…'}
              </button>
              <button type="button" data-testid="sketch-image-to-fill" disabled={layerLocked || !canReplaceImageWithFill(editor)}
                onClick={() => void dispatchEditorCommand(editor, 'sketch-image-replace-with-fill')}>
                {locale === 'en' ? 'Replace Image with Fill' : '将图像替换为填充'}
              </button>
              <button type="button" data-testid="sketch-image-bg-people" disabled={layerLocked || !canRemoveImageBackground(editor)}
                onClick={() => void dispatchEditorCommand(editor, 'sketch-image-remove-bg-people')}>
                {locale === 'en' ? 'Remove Background from People' : '从人物移除背景'}
              </button>
              <button type="button" data-testid="sketch-image-bg-object" disabled={layerLocked || !canRemoveImageBackground(editor)}
                onClick={() => void dispatchEditorCommand(editor, 'sketch-image-remove-bg-object')}>
                {locale === 'en' ? 'Remove Background from Object' : '从对象移除背景'}
              </button>
            </div>
          </section>
        )}
        {n.kind === 'text' && (
            <section data-property-section="typography">
              <h3>{tr(uiMode === 'sketch' ? '字符' : '排版')}{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="textStyle" />}</h3>
              {uiMode === 'figma' ? <>

                <PropertyVariableSlot editor={editor} nodeId={n.id} path="text" kinds={['string', 'number']} preserveField
                  applyLabel="应用文字变量" boundPrefix={{ zh: '文字变量', en: 'Text variable' }} unbindLabel="解除文字变量"
                  searchLabel="搜索文字变量" filterLabel="文字变量集合" listLabel="文字变量" emptyLabel="没有匹配的文字变量" />
              </> : <div className="sketch-text-input-row"><TextInput key={`${editor.sessionGeneration}:${n.id}`} node={n} editor={editor} /><button type="button" className="sketch-text-data-button" data-testid="sketch-text-data-button" aria-label={tr('数据')} title={tr('数据填充…')} onClick={() => setTextDataOpen(true)}><Database size={14} aria-hidden="true" /></button></div>}
              {n.textPath && (
                <div className="text-path-controls" data-testid="text-path-controls">
                  <NumberField
                    historyLabel="沿路径偏移"
                    diagnosticFamily={2}
                    unit="number"
                    label={tr("沿路径偏移")}
                    value={n.textPath.offset}
                    onChange={v => update(target => { if (target.textPath) target.textPath.offset = v })}
                  />
                  <NumberField
                    historyLabel="路径基线偏移"
                    diagnosticFamily={2}
                    unit="number"
                    label={tr("路径基线偏移")}
                    value={n.textPath.normal}
                    onChange={v => update(target => { if (target.textPath) target.textPath.normal = v })}
                  />
                  <label className="check-row text-path-reverse-row">
                    <input
                      type="checkbox"
                      checked={n.textPath.reverse}
                      onChange={e => update(target => { if (target.textPath) target.textPath.reverse = e.target.checked })}
                    />
                    <span>{tr("反向路径")}</span>
                  </label>
                  <button
                    type="button"
                    className="text-path-detach-btn"
                    data-testid="detach-text-path"
                    onClick={() => update(target => { detachTextPath(target) }, '解除路径文本')}
                  >
                    {tr("从路径移除")}
                  </button>
                </div>
              )}
              {(() => {
                // The size field reads the effective value across the runs
                // (#4729); mixed run sizes use the Mixed presentation.
                const runSizes = wholeTextRunValues(n, run => run?.fontSize ?? n.fontSize)
                const rawFontSizeControl = (
                  <MixedNumberField unitDescription={styleDescription} historyLabel="字号" diagnosticFamily={2} unit="length"
                    label={tr("字号")}
                    caption={uiMode === 'figma' ? (locale === 'en' ? 'Sz' : '字号') : undefined}
                    value={runSizes.length === 1 ? runSizes[0] * units.style : undefined}
                    bases={runSizes.length === 1 ? undefined : runSizes.map(size => size * units.style)}
                    min={units.style}
                    max={1024 * units.style}
                    onChange={(v) => {
                      if (applyActiveTextRangeStyle(editor, n.id, { fontSize: v / units.style }, '修改字号')) return
                      update((n) => {
                        setWholeTextFontSize(n, v / units.style)
                      })
                    }}
                  />
                )
                const fontSizeControl = uiMode === 'figma' ? (
                  <PropertyVariableSlot editor={editor} nodeId={n.id} path="fontSize" kinds={['number']}
                    applyLabel="应用字号变量" boundPrefix={{ zh: '字号变量', en: 'Font size variable' }} unbindLabel="解除字号变量"
                    searchLabel="搜索字号变量" filterLabel="字号变量集合" listLabel="字号变量" emptyLabel="没有匹配的数值变量">
                    {rawFontSizeControl}
                  </PropertyVariableSlot>
                ) : rawFontSizeControl
                return <TextStylePanel editor={editor} node={n} ids={ids} fontSizeField={fontSizeControl} />
              })()}
            </section>
        )}
        {maskFieldNode && (
          <label className="mask-type-field">{tr("蒙版类型")}<AppSelect<NonNullable<DesignNode['maskType']>>
              ariaLabel={tr("蒙版类型")}
              value={maskFieldNode.maskType || 'alpha'}
              minMenuWidth={120}
              options={[
                { value: 'alpha', label: tr("透明度") },
                { value: uiMode === 'sketch' ? (maskFieldNode.maskType === 'outline' ? 'outline' : 'shape') : (maskFieldNode.maskType === 'shape' ? 'shape' : 'outline'), label: tr("轮廓") },
                ...((uiMode !== 'sketch' || maskFieldNode.maskType === 'luminance') ? [{ value: 'luminance' as const, label: tr("亮度") }] : []),
              ]}
              onChange={mode => {
                update((target, doc) => {
                  const mask = target.mask ? target : uiMode === 'figma' ? maskGroupMaskChild(doc, target) : undefined
                  if (mask) setMaskMode(doc, mask, mode, uiMode === 'sketch')
                }, '修改蒙版模式')
              }}
            />
          </label>
        )}
        {n.booleanOperation && (() => {
          const compoundOption = uiMode !== 'sketch'
            ? n.booleanOperation === 'compoundNonzero' || n.booleanOperation === 'compoundEvenodd'
            : n.booleanOperation === 'compoundNonzero' || n.booleanOperation === 'compoundEvenodd' ||
              readSketchNodeBinding(s.doc, n, 'sketchCompoundPathCapable') === 'true'
          const keepCompoundOption = (target: DesignNode, doc: DesignDocument) => {
            if (uiMode === 'sketch' &&
                (target.booleanOperation === 'compoundNonzero' || target.booleanOperation === 'compoundEvenodd' ||
                 readSketchNodeBinding(doc, target, 'sketchCompoundPathCapable') === 'true')) {
              setSketchNodeBinding(doc, target, 'sketchCompoundPathCapable', 'true')
            }
          }
          return <section className="boolean-section" data-testid="boolean-inspector-section" data-boolean-operation={n.booleanOperation}>
            <h3>{tr("可编辑布尔组合")}</h3>
            <div className="boolean-op-strip" role="group" aria-label={locale === 'en' ? 'Boolean operation' : '布尔运算'}>
              {(['union', 'subtract', 'intersect', 'exclude'] as const).map(op => (
                <button
                  key={op}
                  type="button"
                  data-boolean-op={op}
                  aria-pressed={n.booleanOperation === op}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => {
                    if (layerLocked || n.booleanOperation === op) return
                    update((target, doc) => {
                      keepCompoundOption(target, doc)
                      setContainerBooleanOperation(doc, target, op)
                    }, '切换布尔运算')
                  }}
                >
                  {booleanOperationLabel(op, locale, uiMode)}
                </button>
              ))}
            </div>
            {compoundOption && (
              <AppSelect<NonNullable<DesignNode['booleanOperation']>>
                ariaLabel={tr("布尔运算")}
                minMenuWidth={180}
                value={n.booleanOperation}
                disabled={s.busy || editor.interactionActive || layerLocked}
                options={[
                  { value: 'compoundNonzero', label: tr("复合路径（非零绕组）") },
                  { value: 'compoundEvenodd', label: tr("复合路径（奇偶规则）") },
                  ...(['union', 'subtract', 'intersect', 'exclude'] as const).map((op) => ({
                    value: op,
                    label: booleanOperationLabel(op, locale, uiMode),
                  })),
                ]}
                onChange={(value) => {
                  if (layerLocked) return
                  update((target, doc) => {
                    keepCompoundOption(target, doc)
                    setContainerBooleanOperation(doc, target, value)
                  })
                }}
              />
            )}
            {n.children.length > 0 && (
              <div className="boolean-children-list" data-testid="boolean-children-list">
                <span className="boolean-children-label">{locale === 'en' ? `Operands (${n.children.length})` : `可逆子层 (${n.children.length})`}</span>
                <div className="boolean-children-chips">
                  {n.children.map((childId, index) => {
                    const child = projectedNode(s.doc, childId)
                    if (!child) return null
                    return (
                      <button key={childId} type="button" className="boolean-child-chip" data-testid="boolean-child" data-node-id={childId}
                        onClick={() => editor.select([childId])}>
                        {index + 1}. {child.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <p>{tr("在图层树选择原图形可继续修改；组合会重新计算。")}</p>
            <div className="boolean-actions-row">
              <button type="button" disabled={s.busy || editor.interactionActive || layerLocked} onClick={() => { if (!layerLocked) editor.ungroup() }}>{tr("释放原图形")}</button>
              <button type="button" data-testid="boolean-flatten" disabled={s.busy || editor.interactionActive || layerLocked}
                onClick={() => { if (!layerLocked) void dispatchEditorCommand(editor, 'flatten') }}>
                {locale === 'en' ? 'Flatten' : '展平为矢量'}
              </button>
            </div>
          </section>
          })()}
        {n.kind!=='slice' && <>
        {!n.spatial?.preserve3d && !(sketchStyles && isPlainSketchGroupTintHost(n)) && <section data-property-section="fill">
          <h3 className={sketchStyles ? 'sketch-style-section-heading' : undefined}>{sketchStyles ? (
            <button type="button" className="sketch-style-disclosure" aria-expanded={sketchFillOpen} onClick={toggleSketchFillOpen}>
              {sketchFillOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <span>{tr("填充")}</span>
            </button>
          ) : tr("填充")}<span className="inspector-heading-actions">{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="fills" />}{stackButton('fills', () => update(node => {
            if (node.fills.length < resourceLimits().maxFillsPerLayer) {
              node.fills.push(paint(sketchStyles && !node.fills.length &&
                (node.kind === 'frame' || node.kind === 'section') ? '#ffffff' : undefined))
              clearWholeTextRunColor(node)
            }
          }, '添加填充'))}{cleanupDisabledButton('fills')}</span></h3>
          {(!sketchStyles || sketchFillOpen) && <>
          {fillRows.map(({ paint: p, index: i }) => (
            <PaintRowShell key={p.id} {...paintRowProps('fills', i, p.id)}>
            <StylePropertyRow sketch={sketchStyles} figmaFlat={uiMode === 'figma'} label={`${tr('填充')}${i + 1}`}
              drag={sketchStyles && !sketchPropertyLock ? reorderSketchStyle(n, 'fills', p.id) : undefined}
              dragLabel={locale === 'en' ? 'Drag to reorder fill' : '拖动排列填充'}
              blendTooltip={p.blend !== 'normal' ? blendModeLabel(p.blend, locale) : undefined}
              check={sketchStyles && visibilityCheckbox('fills', i)} actions={listControls('fills', i, true)}>
              <PaintEditor
                editor={editor}
                nodeId={n.id}
                maxImagePixels={s.doc.colorManagement ? 8_388_608 : 16_777_216}
                value={p}
                target={p.kind === 'solid' ? { kind: 'solid-fill', nodeId: n.id, fillId: p.id, fillIndex: i } : undefined}
                onChange={(nextPaint) => {
                  const paintId = p.id
                  const previous = (paintId ? n.fills.find(item => item.id === paintId) : undefined) ?? n.fills[i]
                  if (nextPaint.kind === 'solid' && nextPaint.color !== previous?.color &&
                      applyActiveTextRangeStyle(editor, n.id, { color: nextPaint.color }, '修改填充')) return
                  update((target, document) => {
                    const slot = paintId ? target.fills.findIndex(item => item.id === paintId) : i
                    const idx = slot >= 0 ? slot : i
                    if (target.fills[idx]) {
                      const previousStops = target.fills[idx].stops
                      if (nextPaint.video && document.schemaVersion < 34) document.schemaVersion = 34
                      target.fills[idx] = { ...nextPaint, id: target.fills[idx].id }
                      clearWholeTextRunColor(target)
                      reconcilePaintRowBindings(target, 'fills', idx, previousStops, document)
                    }
                  }, '修改填充')
                }}
              />
            </StylePropertyRow>
            </PaintRowShell>
          ))}
          {tintRows.map(({ paint: p, index: i }) => (
            <StylePropertyRow key={`figma-tint-${p.id}`} sketch={false} figmaFlat label={tr('色调')}
              check={null} actions={listControls('fills', i, true)}>
              <div data-testid="figma-sketch-tint-row">
                <PaintEditor
                  editor={editor}
                  nodeId={n.id}
                  maxImagePixels={s.doc.colorManagement ? 8_388_608 : 16_777_216}
                  value={p}
                  onChange={(next) =>
                    update((node, document) => {
                      if (node.fills[i]) {
                        const previousStops = node.fills[i].stops
                        node.fills[i] = { ...next, id: node.fills[i].id, ...(isSketchInstanceTintPaint(p) ? { id: p.id } : {}) }
                        clearWholeTextRunColor(node)
                        reconcilePaintRowBindings(node, 'fills', i, previousStops, document)
                      }
                    }, '修改色调')
                  }
                />
              </div>
            </StylePropertyRow>
          ))}
          {!fillRows.length && !tintRows.length && uiMode !== 'figma' && <p className="muted">{tr("无填充")}</p>}
          {hasClosedVectorPath(n) && (
            <label className="labeled-select" data-testid="vector-fill-rule">
              {locale === 'en' ? 'Fill Rule' : '填充规则'}
              <AppSelect<VectorFillRule>
                ariaLabel={locale === 'en' ? 'Fill Rule' : '填充规则'}
                value={readVectorFillRule(n) ?? 'nonzero'}
                disabled={layerLocked || s.busy || editor.interactionActive}
                triggerTestId="vector-fill-rule-select"
                menuTestId="vector-fill-rule-menu"
                options={[
                  { value: 'nonzero', label: locale === 'en' ? 'Non-Zero' : '非零' },
                  { value: 'evenodd', label: locale === 'en' ? 'Even-Odd' : '奇偶' },
                ]}
                onChange={rule => setSelectionFillRule(editor, rule)}
              />
            </label>
          )}
          </>}
        </section>}
        <section data-property-section="stroke">
          <h3 className={sketchStyles ? 'sketch-style-section-heading' : undefined}>{sketchStyles ? (
            <button type="button" className="sketch-style-disclosure" aria-expanded={sketchStrokeOpen} onClick={toggleSketchStrokeOpen}>
              {sketchStrokeOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <span>{tr('边框')}</span>
            </button>
          ) : tr('描边')}<span className="inspector-heading-actions">{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="strokes" />}{stackButton('strokes', () => update(node => {
            if (node.strokes.length < resourceLimits().maxStrokesPerLayer) node.strokes.push(uiMode === 'figma' ? figmaDefaultStroke() : sketchDefaultStroke())
          }, '添加描边'))}{cleanupDisabledButton('strokes')}</span></h3>

          {(!sketchStyles || sketchStrokeOpen) && n.strokes.map((st, i) => {
            const rawWeightField = (
              <UnitNumberField unitDescription={styleDescription} historyLabel="粗细" diagnosticFamily={2} unit="length" unitScale={units.style}
                label={tr("粗细")}
                caption={uiMode === 'figma' ? '≡' : undefined}
                value={st.width}
                min={0}
                max={10000}
                onChange={(v) =>
                  update((n) => {
                    if (uiMode === 'sketch') setSketchBorderWidth(n, i, v)
                    else if (n.strokes[i]) syncIndividualStrokeWidth(n, n.strokes[i], v, i === 0)
                  })
                }
              />
            )
            const weightField = uiMode === 'figma' ? (
              <PropertyVariableSlot editor={editor} nodeId={n.id} path={`strokes.${i}.width`} kinds={['number']}
                applyLabel="应用描边粗细变量" boundPrefix={{ zh: '描边粗细变量', en: 'Stroke width variable' }} unbindLabel="解除描边粗细变量"
                searchLabel="搜索描边变量" filterLabel="描边变量集合" listLabel="描边变量" emptyLabel="没有匹配的数值变量">
                {rawWeightField}
              </PropertyVariableSlot>
            ) : rawWeightField
            const alignmentSupported = supportsStrokeAlignment(n)
            const alignSelect = (
              <AppSelect<Stroke['align']>
                ariaLabel={tr(uiMode === 'sketch' ? "边框位置" : "描边位置")}
                value={alignmentSupported ? st.align : 'center'}
                options={[
                  { value: 'center', label: tr("居中") },
                  { value: 'inside', label: tr("内部"), disabled: !alignmentSupported },
                  { value: 'outside', label: tr("外部"), disabled: !alignmentSupported },
                ]}
                onChange={(align) => update((n) => {
                  if (n.strokes[i]) n.strokes[i].align = supportsStrokeAlignment(n) ? align : 'center'
                })}
              />
            )
            const advancedStrokeBody = <>
              <div className="field-grid stroke-advanced-fields">
                {/* Visible captions: the two bare dropdowns read as duplicated
                    "Round ▾" without their Cap/Join roles (#4718). */}
                <label>{tr("端点")}<AppSelect<Stroke['cap']>
                  ariaLabel={tr("端点")}
                  value={st.cap}
                  options={[
                    { value: 'butt', label: tr("平头") },
                    { value: 'round', label: tr("圆头") },
                    { value: 'square', label: tr("方头") },
                  ]}
                  onChange={(cap) => update((n) => {
                    if (n.strokes[i]) n.strokes[i].cap = cap
                  })}
                /></label>
                <label>{tr("连接")}<AppSelect<Stroke['join']>
                  ariaLabel={tr("连接")}
                  value={st.join}
                  options={[
                    { value: 'round', label: tr("圆角连接") },
                    { value: 'miter', label: tr("尖角") },
                    { value: 'bevel', label: tr("斜角") },
                  ]}
                  onChange={(join) => update((n) => {
                    if (n.strokes[i]) n.strokes[i].join = join
                  })}
                /></label>
                {st.join === 'miter' && (() => {
                  const rawLimit = st.miterLimit ?? 4
                  const miterAngleDeg = Number((2 * Math.asin(Math.min(1, 1 / Math.max(1, rawLimit))) * (180 / Math.PI)).toFixed(2))
                  return (
                    <label className="number-field" title={uiMode === 'figma' ? `${miterAngleDeg}°` : undefined}>
                      <span className="number-scrub static" aria-hidden="true">
                        {locale === 'en' ? 'Miter' : '尖角'}{uiMode === 'figma' ? ` (${miterAngleDeg}°)` : ''}
                      </span>
                      <DraftInput
                        aria-label={locale === 'en' ? 'Miter limit' : '尖角限制'}
                        placeholder={locale === 'en' ? 'Miter limit' : '尖角限制'}
                        inputMode="decimal"
                        value={String(rawLimit)}
                        validate={raw => {
                          const trimmed = raw.trim()
                          const num = Number(trimmed)
                          return trimmed !== '' && Number.isFinite(num) && num >= 1 && num <= 1000
                        }}
                        onCommit={raw => update(node => {
                          const num = Number(raw.trim())
                          if (node.strokes[i] && Number.isFinite(num) && num >= 1 && num <= 1000) {
                            if (num === 4) delete node.strokes[i].miterLimit
                            else node.strokes[i].miterLimit = num
                          }
                        }, '修改尖角限制')}
                      />
                    </label>
                  )
                })()}
              </div>
              {['line', 'vector'].includes(n.kind) && <div className="field-grid stroke-marker-fields">
                {(['startMarker', 'endMarker'] as const).map(field => <label key={field}>
                  {field === 'startMarker' ? tr("起点") : tr("终点")}
                  <AppSelect<NonNullable<Stroke[typeof field]>>
                    ariaLabel={tr(field === 'startMarker' ? '起点箭头' : '终点箭头')}
                    value={st[field] ?? 'none'}
                    options={([['none','无'],['arrow','线条箭头'],['triangle','实心三角'],['reversed-triangle','反向三角'],['circle','实心圆'],['open-circle','空心圆'],['diamond','实心菱形'],['square','实心方形'],['open-square','空心方形'],['bar','垂线']] as const).map(([value, label]) => ({ value, label: tr(label) }))}
                    onChange={marker => update(n => { if (n.strokes[i]) n.strokes[i][field] = marker })}
                  />
                </label>)}
                <button type="button" className="stroke-marker-swap" aria-label={tr('交换起点终点箭头')}
                  title={tr('交换起点终点箭头')}
                  onClick={() => update(n => {
                    if (!n.strokes[i]) return
                    const start = n.strokes[i].startMarker, end = n.strokes[i].endMarker
                    if (end && end !== 'none') n.strokes[i].startMarker = end
                    else delete n.strokes[i].startMarker
                    if (start && start !== 'none') n.strokes[i].endMarker = start
                    else delete n.strokes[i].endMarker
                  }, '交换起点终点箭头')}>⇄</button>
              </div>}
              {styleDescription && <small title={tr(styleDescription)}>{tr('虚线：最大缩放系数换算')}</small>}
              <SketchDashGapControls disabled={readOnly || layerLocked} dash={st.dash} unitScale={units.style} description={styleDescription}
                onChange={value => { if (!editor.readOnly && !layerLocked) update(n => { if (n.strokes[i]) n.strokes[i].dash = value }, '修改虚线') }} />
              <label className="check-row">
                <input type="checkbox" aria-label={tr("在拐角居中")} checked={!!st.centerDashes}
                  onChange={event => update(n => { if (n.strokes[i]) n.strokes[i].centerDashes = event.target.checked }, '在拐角居中')} />
                {tr("在拐角居中")}
              </label>
              <StrokeProfilePanel n={n} index={i} editor={editor} update={update} />
              <UnitNumberField unitDescription={styleDescription} historyLabel="虚线偏移" diagnosticFamily={2} unit="length" unitScale={units.style}
                label={tr("虚线偏移")}
                caption={uiMode === 'figma' ? (locale === 'en' ? 'Offset' : '偏移') : undefined}
                value={st.dashOffset || 0}
                min={-1e7}
                max={1e7}
                onChange={(value) =>
                  update((n) => {
                    if (n.strokes[i]) n.strokes[i].dashOffset = value
                  })
                }
              />
            </>
            if (uiMode === 'figma') {
              const hasAdvancedStroke = st.join === 'bevel' || st.cap !== 'butt'
                || (!!st.startMarker && st.startMarker !== 'none')
                || (!!st.endMarker && st.endMarker !== 'none')
                || !!(st.dash && st.dash.length)
                || !!st.dashOffset
                || !!st.centerDashes
                || (st.miterLimit !== undefined && Math.abs(st.miterLimit - 4) > 1e-4)
                || !!(st.widthProfile && st.widthProfile.length)
                || !!n.strokeWeights
                || !!st.sideWeights
              const sidesLabel = { en: 'Individual stroke weights', 'zh-CN': '独立四边描边' }[locale]
              return (
                <PaintRowShell key={st.id} {...paintRowProps('strokes', i, st.id)}>
                <div className="property-card figma-stroke-block">
                  <div className="figma-paint-item">
                    <PaintEditor
                      editor={editor}
                      nodeId={n.id}
                      channel="stroke"
                      maxImagePixels={s.doc.colorManagement ? 8_388_608 : 16_777_216}
                      value={st.paint}
                      target={st.paint.kind === 'solid' ? { kind: 'solid-stroke', nodeId: n.id, strokeId: st.id, strokeIndex: i } : undefined}
                      onChange={(nextPaint) => {
                        const strokeId = st.id
                        update((target, document) => {
                          const slot = strokeId ? target.strokes.findIndex(item => item.id === strokeId) : i
                          const idx = slot >= 0 ? slot : i
                          if (target.strokes[idx]) {
                            const previousStops = target.strokes[idx].paint.stops
                            target.strokes[idx].paint = nextPaint
                            reconcilePaintRowBindings(target, 'strokes', idx, previousStops, document)
                          }
                        })
                      }}
                    />
                    <div className="figma-paint-row-actions">{listControls('strokes', i, true)}</div>
                  </div>
                  <div className="field-grid figma-stroke-primary-grid">
                    {alignSelect}
                    {weightField}
                    {i === 0 && supportsIndividualStrokes(n) && (
                      <button type="button" className="figma-stroke-sides-toggle" data-testid="figma-individual-strokes-toggle"
                        aria-label={sidesLabel} title={sidesLabel} aria-pressed={!!n.strokeWeights || !!st.sideWeights}
                        onClick={() => update(target => {
                          if (target.strokeWeights || target.strokes[0]?.sideWeights) {
                            delete target.strokeWeights
                            delete target.strokes[0]?.sideWeights
                            delete target.strokes[0]?.strokeSide
                          } else {
                            const w = target.strokes[0]?.width ?? 1
                            target.strokeWeights = [w, w, w, w]
                          }
                        }, '独立四边描边')}>⊞</button>
                    )}
                  </div>
                  <details className="layout-options figma-stroke-advanced" open={hasAdvancedStroke || undefined}>
                    <summary>{locale === 'en' ? 'Advanced stroke' : '高级描边选项'}</summary>
                    <div className="figma-stroke-advanced-body">{advancedStrokeBody}</div>
                  </details>
                </div>
                </PaintRowShell>
              )
            }
            return (
              <PaintRowShell key={st.id} {...paintRowProps('strokes', i, st.id)}>
              <StylePropertyRow sketch={sketchStyles} label={`${tr(uiMode === 'sketch' ? '边框' : '描边')}${i + 1}`}
                drag={sketchStyles && !sketchPropertyLock ? reorderSketchStyle(n, 'strokes', st.id) : undefined}
                dragLabel={locale === 'en' ? 'Drag to reorder border' : '拖动排列边框'}
                blendTooltip={st.paint.blend !== 'normal' ? blendModeLabel(st.paint.blend, locale) : undefined}
                check={sketchStyles && visibilityCheckbox('strokes', i)} actions={listControls('strokes', i, true)}>
                <PaintEditor
                  editor={editor}
                  nodeId={n.id}
                  channel="stroke"
                  maxImagePixels={s.doc.colorManagement ? 8_388_608 : 16_777_216}
                  value={st.paint}
                  target={st.paint.kind === 'solid' ? { kind: 'solid-stroke', nodeId: n.id, strokeId: st.id, strokeIndex: i } : undefined}
                  onChange={(nextPaint) => {
                    const strokeId = st.id
                    update((target, document) => {
                      const slot = strokeId ? target.strokes.findIndex(item => item.id === strokeId) : i
                      const idx = slot >= 0 ? slot : i
                      if (target.strokes[idx]) {
                        const previousStops = target.strokes[idx].paint.stops
                        target.strokes[idx].paint = nextPaint
                        reconcilePaintRowBindings(target, 'strokes', idx, previousStops, document)
                      }
                    })
                  }}
                />
                <SketchBorderControls key={n.id} nodes={[n]} index={i} update={update} scale={() => units.style}
                  widthField={weightField} positionField={alignSelect} description={styleDescription} />
                {advancedStrokeBody}
              </StylePropertyRow>
              </PaintRowShell>
            )
          })}
        </section>
        {uiMode === 'figma' && n.sketchFade && <SketchFadeSection editor={editor} key={n.id} doc={s.doc} node={n} update={update} />}
        {(sketchStyles as boolean) ? <SketchStyleSections editor={editor} node={n} doc={s.doc} pageId={s.page} update={update}
          removeStacks={removeStacks} units={units} styleDescription={styleDescription}
          blurEffectIndex={blurEffectIndex} blurStopIndex={blurStopIndex} onSelectBlurStop={onSelectBlurStop}
          onEditBlur={onEditBlur} backdropFillNotice={backdropFillNotice}
          glassToOpen={glassToOpen} setGlassToOpen={setGlassToOpen}
          blurToOpen={blurToOpen} setBlurToOpen={setBlurToOpen} /> : <section data-property-section="effects">
          <h3>{tr("效果")}<span className="inspector-heading-actions">{quick3DButton}{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="effects" />}{removeStacks ? stackButton('effects') : uiMode === 'figma'
            ? <EffectsAddMenu disabled={propertyEditBlocked} items={effectAddItems} onChoose={addEffectChoice} label={tr("添加效果")} />
            : <AppSelect
              ariaLabel={tr("添加效果")}
              value=""
              placeholder={tr("＋ 添加")}
              options={[
                { value: '', label: tr("＋ 添加"), disabled: true },
                ...effectAddItems.map(item => ({ value: item.value, label: item.label, disabled: item.disabled })),
              ]}
              onChange={next => { if (next) addEffectChoice(next) }}
            />}</span>
          </h3>

          {n.effects.map((fx, i) => <PaintRowShell key={`${uiMode}:${fx.id}`} {...paintRowProps('effects', i, fx.id)}>
          {nativeBlurSettings(fx.kind) || usesSketchRamp(fx) ?
            <LiveBlurEffectPanel editor={editor} activeNodeId={activeNodeId} page={s.page} documentId={s.doc.id} effectId={fx.id}
              effect={fx} layer={n} disabled={propertyEditBlocked}
              label={uiMode === 'sketch' && isMotionZoomBlur(fx.kind) ? '运动和缩放模糊' :
                uiMode === 'sketch' && fx.kind === 'gaussian-blur' ? effects.blur : effects[fx.kind]}
              sketchModes={usesSketchRamp(fx) || fx.kind === 'gaussian-blur' || (uiMode === 'sketch' && isSketchProgressiveBlur(fx.kind))}
              blurStopIndex={blurEffectIndex === i ? blurStopIndex : undefined}
              onSelectBlurStop={blurEffectIndex === i ? onSelectBlurStop : undefined}
              styleScale={units.style} coordinateScale={[units.x, units.y]} styleDescription={styleDescription}
              openOnCreate={fx.id === blurToOpen} onOpened={() => setBlurToOpen(null)}
              editing={blurEffectIndex === i}
              onEdit={onEditBlur && (enable => onEditBlur(enable ? i : null))}
              onChange={(label, apply) => update((node, document) => {
                const current = applyBlurEffectEdit(node, fx.id, apply)
                if (!current) return
                if ((current.gradientBlur || current.inactiveGradientBlur) && document.schemaVersion < 9) document.schemaVersion = 9
                if (current.colorControls && document.schemaVersion < 17) document.schemaVersion = 17
                if ((current.kind === 'gaussian-blur' || current.kind === 'motion-blur') && document.schemaVersion < 18) document.schemaVersion = 18
                if (current.kind === 'zoom-blur' && document.schemaVersion < 19) document.schemaVersion = 19
              }, label)}
              actions={listControls('effects', i)} fillNotice={backdropFillNotice(fx)} /> :
            <StylePropertyRow key={fx.id} sketch={sketchStyles} label={tr(effects[fx.kind])} effect
              check={sketchStyles && visibilityCheckbox('effects', i)} actions={listControls('effects', i, true)}
              extra={fx.glass && <GlassEffectPanel effect={fx} editor={editor} nodeId={n.id} effectIndex={i} mode={uiMode} styleScale={units.style}
                  styleDescription={styleDescription}
                  documentSpace={s.doc.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb'}
                  openOnCreate={fx.id === glassToOpen} onOpened={() => setGlassToOpen(null)}
                  onChange={apply => update(node => {
                    const current = node.effects.find(effect => effect.id === fx.id)
                    if (current?.glass) apply(current)
                  }, '修改玻璃效果')}/>}>
              {!fx.glass && <div className="field-grid effect-fields">
                {(['radius', 'x', 'y', 'spread', 'opacity', 'amount'] as const)
                  .filter((k) =>
                    ['color-controls','zoom-blur'].includes(fx.kind) || fx.kind === 'shader' ? false : fx.glass
                      ? k === 'radius'
                      : fx.texture
                        ? k === 'radius' || k === 'opacity'
                        : ['shadow', 'inner-shadow'].includes(fx.kind)
                          ? k !== 'amount'
                          : ['blur', 'gaussian-blur', 'motion-blur', 'background-blur'].includes(fx.kind)
                            ? k === 'radius'
                            : fx.kind === 'noise'
                              ? k === 'opacity'
                              : ['radius', 'amount', 'opacity'].includes(k),
                  )
                  .map((key) => {
                    const label = tr({
                      radius: fx.glass ? '磨砂' : fx.texture ? '位移半径' : '模糊',
                      x: '偏移 X',
                      y: '偏移 Y',
                      spread: '扩展',
                      opacity: ['shadow', 'inner-shadow'].includes(fx.kind) ? '不透明度 %' : '强度 %',
                      amount:
                        fx.kind === 'glass'
                          ? '折射'
                          : fx.kind === 'noise'
                            ? '颗粒密度'
                            : '纹理幅度',
                    }[key])
                    const field = <UnitNumberField unitDescription={['radius', 'x', 'y', 'spread'].includes(key) || (key === 'amount' && fx.kind !== 'noise') ? styleDescription : undefined} historyLabel={
                        {
                          radius: fx.glass ? '磨砂' : fx.texture ? '位移半径' : '模糊',
                          x: '偏移 X',
                          y: '偏移 Y',
                          spread: '扩展',
                          opacity: ['shadow', 'inner-shadow'].includes(fx.kind) ? '不透明度 %' : '强度 %',
                          amount:
                            fx.kind === 'glass'
                              ? '折射'
                              : fx.kind === 'noise'
                                ? '颗粒密度'
                                : '纹理幅度',
                        }[key]
                      } unit={key === 'opacity' ? 'percent' : ['radius', 'x', 'y', 'spread'].includes(key) ? 'length' : 'number'} diagnosticFamily={2} unitScale={['radius', 'x', 'y', 'spread'].includes(key) || (key === 'amount' && fx.kind !== 'noise') ? units.style : 1}
                      key={key}
                      label={label}
                      caption={uiMode === 'figma' ? ({
                        radius: locale === 'en' ? 'Blur' : '模糊',
                        x: 'X',
                        y: 'Y',
                        spread: locale === 'en' ? 'Spread' : '扩展',
                        opacity: '◐',
                        amount: locale === 'en' ? 'Amount' : '强度',
                      }[key]) : undefined}
                      value={key === 'opacity' ? fx[key] * 100 : fx[key]}
                      min={key === 'x' || key === 'y' || key === 'spread' ? -1000 : 0}
                      max={key === 'opacity' ? 100 : 1000}
                      step={key === 'amount' ? 0.05 : 1}
                      onChange={(v) =>
                        update((n) => {
                          if (n.effects[i]) n.effects[i][key] = key === 'opacity' ? v / 100 : v
                        })
                      }
                    />
                    return <Fragment key={key}>{bindEffect(n.id, `effects.${i}.${key}`, label, field)}</Fragment>
                  })}
              </div>}
              {fx.kind === 'noise' && (() => {
                const noise = fx.noise ?? { mode: 'monotone' as const, density: fx.amount || 0.5, noiseSize: [4, 4] as [number, number], seed: 1 }
                const patchNoise = (mutate: (target: NonNullable<Effect['noise']>) => void, label: string) =>
                  update(node => {
                    const current = node.effects[i]
                    if (!current) return
                    current.noise = { ...noise, ...(current.noise ?? {}), noiseSize: [...(current.noise?.noiseSize ?? noise.noiseSize)] as [number, number] }
                    mutate(current.noise)
                    // `amount` is the shader/CPU density field; keep both authored
                    // representations in lockstep when editing the dedicated control.
                    current.amount = current.noise.density
                  }, label)
                return (
                  <div className="noise-effect-controls" data-testid="noise-effect-controls">
                    <label className="labeled-select">
                      <span>{locale === 'en' ? 'Noise type' : '噪点模式'}</span>
                      <AppSelect<'monotone' | 'duotone' | 'multitone'>
                        ariaLabel={locale === 'en' ? 'Noise type' : '噪点模式'}
                        value={noise.mode}
                        options={[
                          { value: 'monotone', label: locale === 'en' ? 'Mono' : '单色' },
                          { value: 'duotone', label: locale === 'en' ? 'Duo' : '双色' },
                          { value: 'multitone', label: locale === 'en' ? 'Multi' : '多色' },
                        ]}
                        onChange={mode => {
                          patchNoise(t => {
                            t.mode = mode
                            if (mode === 'duotone' && !t.secondaryColor) t.secondaryColor = '#ffffff'
                            else if (mode !== 'duotone') delete t.secondaryColor
                          }, '修改噪点模式')
                        }}
                      />
                    </label>
                    <div className="field-grid effect-fields">
                      {bindEffect(n.id, `effects.${i}.noise.density`, '颗粒密度', <NumberField
                        historyLabel="颗粒密度"
                        unit="number"
                        diagnosticFamily={2}
                        label={tr('颗粒密度')}
                        value={noise.density}
                        min={0}
                        max={1}
                        step={0.05}
                        onChange={value => patchNoise(t => { t.density = Math.max(0, Math.min(1, value)) }, '修改噪点密度')}
                      />)}
                      <NumberField
                        historyLabel="噪点种子"
                        unit="number"
                        diagnosticFamily={2}
                        label={locale === 'en' ? 'Seed' : '随机种子'}
                        value={noise.seed ?? 1}
                        min={0}
                        max={1_000_000}
                        step={1}
                        onChange={value => patchNoise(t => { t.seed = Math.max(0, Math.round(value)) }, '修改噪点种子')}
                      />
                      {bindEffect(n.id, `effects.${i}.noise.noiseSize`, '噪点尺寸', <UnitNumberField
                        historyLabel="噪点尺寸 X"
                        unit="length"
                        diagnosticFamily={2}
                        unitScale={units.x}
                        label={locale === 'en' ? 'Noise size X' : '噪点尺寸 X'}
                        value={noise.noiseSize[0]}
                        min={0.1}
                        max={1000}
                        step={0.5}
                        onChange={value => patchNoise(t => { t.noiseSize[0] = value }, '修改噪点尺寸 X')}
                      />)}
                      {bindEffect(n.id, `effects.${i}.noise.noiseSize`, '噪点尺寸', <UnitNumberField
                        historyLabel="噪点尺寸 Y"
                        unit="length"
                        diagnosticFamily={2}
                        unitScale={units.y}
                        label={locale === 'en' ? 'Noise size Y' : '噪点尺寸 Y'}
                        value={noise.noiseSize[1]}
                        min={0.1}
                        max={1000}
                        step={0.5}
                        onChange={value => patchNoise(t => { t.noiseSize[1] = value }, '修改噪点尺寸 Y')}
                      />)}
                    </div>
                    {noise.mode !== 'multitone' && (
                      <ColorInput
                        editor={editor}
                        nodeId={n.id}
                        variablePath={`effects.${i}.color`}
                        label={locale === 'en' ? 'Noise color' : '噪点主色'}
                        value={fx.color}
                        onChange={color => update(node => {
                          if (!node.effects[i]) return
                          if (color !== node.effects[i].color) clearNodeBindings(node, [`effects.${i}.color`])
                          node.effects[i].color = color
                        }, '修改噪点颜色')}
                      />
                    )}
                    {noise.mode === 'duotone' && (
                      <ColorInput
                        label={locale === 'en' ? 'Secondary noise color' : '噪点辅色'}
                        value={noise.secondaryColor ?? '#ffffff'}
                        onChange={color => patchNoise(t => { t.secondaryColor = color }, '修改噪点辅色')}
                      />
                    )}
                  </div>
                )
              })()}
              {['shadow', 'inner-shadow', 'noise', 'texture'].includes(fx.kind) && (
                <label className="labeled-select" data-testid="effect-blend-select">
                  <span>{locale === 'en' ? 'Blend' : '效果混合模式'}</span>
                  <AppSelect
                    ariaLabel={locale === 'en' ? 'Effect blend mode' : '效果混合模式'}
                    value={fx.blend ?? 'normal'}
                    options={blends.map(mode => ({ value: mode, label: blendModeLabel(mode, locale) }))}
                    onChange={blend => {
                      update(node => {
                        if (node.effects[i]) node.effects[i].blend = blend as import('./model').Blend
                      }, '修改效果混合模式')
                    }}
                  />
                </label>
              )}
              {backdropFillNotice(fx)}
              {(fx.kind === 'background-blur' || (fx.colorControls && !(fx.glass && uiMode === 'sketch'))) && <div className="field-grid effect-fields">
                {(['brightness','contrast','saturation','hue'] as const).filter(key => fx.kind !== 'background-blur' || key === 'saturation').map(key => {
                  const controls = fx.colorControls || { space:'srgb' as const, brightness:0, contrast:1, saturation:1, hue:0 }
                  const isHue = key === 'hue'
                  const label = {brightness:'亮度',contrast:'对比度',saturation:'饱和度',hue:'色相'}[key]
                  const sliderLabel = {brightness:'亮度滑块',contrast:'对比度滑块',saturation:'饱和度滑块',hue:'色相滑块'}[key]
                  const reset = key === 'brightness' || isHue ? 0 : 1
                  return <NumberField key={key} label={tr(label)} historyLabel={label} unit={isHue ? 'angle' : 'number'} diagnosticFamily={2}
                    min={key === 'brightness' ? -1 : isHue ? -180 : 0} max={key === 'brightness' ? 1 : isHue ? 180 : 4}
                    step={isHue ? 1 : 0.05} value={isHue ? controls.hue * 180 / Math.PI : controls[key]}
                    sliderLabel={tr(sliderLabel)} sliderResetValue={reset}
                    onChange={v => update(n => {
                      const target = n.effects[i]
                      target.colorControls = {...(target.colorControls || {space:'srgb' as const,brightness:0,contrast:1,saturation:1,hue:0}), [key]: isHue ? v * Math.PI / 180 : v}
                    },label)}/>
                })}
              </div>}
              {fx.kind === 'shader' && fx.shader && <ShaderControls editor={editor} disabled={propertyEditBlocked || layerLocked || editor.interactionActive} shader={fx.shader} width={Math.min(n.width, 240)} height={Math.min(n.height, 140)}
                onChange={next => update(node => { const current = node.effects[i]; if (current) current.shader = next }, '修改着色器效果')} />}
              {fx.zoomBlur && <div className="field-grid effect-fields">
                <NumberField label={tr('缩放模糊强度')} historyLabel="缩放模糊强度" unit="number" diagnosticFamily={2} min={0} max={1000} value={fx.zoomBlur.amount} onChange={v=>update(n=>{n.effects[i].zoomBlur!.amount=v})}/>
                <LiveZoomBlurCenterFields editor={editor} activeNodeId={activeNodeId} page={s.page} documentId={s.doc.id} effectId={fx.id}
                  center={fx.zoomBlur.center} onChange={(axis, value) => update(n => { n.effects[i].zoomBlur!.center[axis] = value / 100 })} />
              </div>}
              {fx.kind === 'motion-blur' && <NumberField label={tr('方向 °')} historyLabel="运动模糊方向" unit="angle" diagnosticFamily={2} min={-1e7} max={1e7} value={fx.motionAngle??0} onChange={v=>update(n=>{n.effects[i].motionAngle=v})}/>}
              {(fx.kind === 'blur' || fx.kind === 'background-blur') && <>
                <label className="check-row"><input aria-label={tr("渐变模糊")} type="checkbox" checked={!!fx.gradientBlur} onChange={e=>update(n=>{
                  applyBlurEffectEdit(n, fx.id, current => setProgressiveMode(current, e.target.checked, n.width, n.height))
                })}/>{tr("渐变模糊")}</label>
                {fx.gradientBlur && <div className="field-grid effect-fields">
                  <LiveGradientBlurFields editor={editor} activeNodeId={activeNodeId} page={s.page} documentId={s.doc.id} effectId={fx.id}
                    gradient={fx.gradientBlur} units={units}
                    onChange={(anchor, axis, value) => update(n => { n.effects[i].gradientBlur![anchor][axis] = value })} />
                  {(['startCount','endCount'] as const).map(key=><NumberField historyLabel={key==='startCount'?'起点强度':'终点强度'} unit="number" diagnosticFamily={2} key={key} label={tr(key==='startCount'?'起点强度':'终点强度')} min={0} max={64} step={.1} value={fx.gradientBlur![key]} onChange={v=>update(n=>{n.effects[i].gradientBlur![key]=v})}/>)}
                  <label><input aria-label={tr("平滑渐变模糊")} type="checkbox" checked={fx.gradientBlur.smooth} onChange={e=>update(n=>{n.effects[i].gradientBlur!.smooth=e.target.checked})}/>{tr("平滑权重")}</label>
                </div>}
              </>}
              {(fx.zoomBlur || fx.gradientBlur) && fx.visible && onEditBlur &&
                <button type="button" className="wide-button" aria-pressed={blurEffectIndex === i}
                  onClick={() => onEditBlur(blurEffectIndex === i ? null : i)}>
                  {tr(blurEffectIndex === i ? '完成画布编辑' : '在画布上编辑模糊')}
                </button>}
              {fx.texture && (
                <>
                  <label className="labeled-select">
                    <span>{tr("纹理样式")}</span>
                    <AppSelect<'figma' | 'gabor' | 'perlin'>
                      ariaLabel={tr("纹理样式")}
                      value={fx.texture.noise ?? 'figma'}
                      options={[
                        { value: 'figma', label: tr("颗粒") },
                        { value: 'gabor', label: 'Gabor' },
                        { value: 'perlin', label: 'Perlin' },
                      ]}
                      onChange={noise => update(n => { const t = n.effects[i]?.texture; if (t) t.noise = noise })}
                    />
                  </label>
                  <div className="field-grid effect-fields">
                    {([0, 1] as const).map((axis) => (
                      <Fragment key={axis}>{bindEffect(n.id, `effects.${i}.texture.noiseSize`, '纹理尺寸', <UnitNumberField historyLabel={axis === 0 ? '纹理尺寸 X' : '纹理尺寸 Y'} unit="length" diagnosticFamily={2} unitScale={axis === 0 ? units.x : units.y}
                        label={tr(axis === 0 ? '纹理尺寸 X' : '纹理尺寸 Y')}
                        value={fx.texture?.noiseSize[axis] ?? 8}
                        min={0.001}
                        max={10000}
                        step={0.5}
                        onChange={(value) =>
                          update((n) => {
                            const t = n.effects[i]?.texture
                            if (t) t.noiseSize[axis] = value
                          })
                        }
                      />)}</Fragment>
                    ))}
                  </div>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={fx.texture.clipToShape}
                      onChange={(event) => {
                        const checked = event.target.checked
                        update((n) => {
                          const t = n.effects[i]?.texture
                          if (t) t.clipToShape = checked
                        })
                      }}
                    />{tr("裁剪到形状")}
                  </label>
                </>
              )}
              {['shadow', 'inner-shadow'].includes(fx.kind) && (
                <>
                  <ColorInput
                    editor={editor}
                    nodeId={n.id}
                    variablePath={`effects.${i}.color`}
                    label={tr("阴影颜色")}
                    value={fx.color}
                    opacity={fx.opacity}
                    onChange={(color, nextOpacity) =>
                      update((n) => {
                        if (n.effects[i]) {
                          if (color !== n.effects[i].color) clearNodeBindings(n, [`effects.${i}.color`])
                          n.effects[i].color = color
                          if (nextOpacity !== undefined && Number.isFinite(nextOpacity)) {
                            n.effects[i].opacity = Math.max(0, Math.min(1, nextOpacity))
                          }
                        }
                      })
                    }
                  />
                  {fx.kind === 'shadow' && (
                    <label className="check-row" data-testid="shadow-behind-node-toggle">
                      <input
                        type="checkbox"
                        aria-label={tr('透明区域后显示')}
                        checked={!fx.shadowKnockout && fx.showShadowBehindNode !== false}
                        onChange={(e) => {
                          const showBehind = e.target.checked
                          update((n) => {
                            const target = n.effects[i]
                            if (!target) return
                            if (uiMode === 'figma' || target.showShadowBehindNode !== undefined) {
                              target.showShadowBehindNode = showBehind
                              delete target.shadowKnockout
                            } else {
                              target.shadowKnockout = !showBehind
                            }
                          }, '修改阴影透背')
                        }}
                      />
                      {tr('透明区域后显示')}
                    </label>
                  )}
                </>
              )}
            </StylePropertyRow>
          }
          </PaintRowShell>)}
          {uiMode === 'sketch' && !n.effects.length && !n.spatial && <p className="muted">{tr("用光影和质感表达层次")}</p>}
        </section>}
        {spatialAllowed && (sketchStyles || n.spatial || n.kind === 'frame' && !n.graphic &&
          n.children.some(id => projectedNode(s.doc, id)?.spatial)) && <section data-property-section="spatial-effects">
          <h3>{locale === 'en' ? 'Transform effects' : '变换效果'}{sketchStyles && <span className="inspector-heading-actions">{quick3DButton}</span>}</h3>
          {sketchStyles && <AppSelect
            ariaLabel={tr("添加 3D 效果")}
            className="sketch-effects-add-select"
            value=""
            options={[
              { value: '', label: tr('＋ 添加') },
              { value: 'pose', label: locale === 'en' ? '3D transform' : '3D 变换', disabled: !!n.spatial?.pose || ['slice', 'section'].includes(n.kind) },
              { value: 'perspective', label: locale === 'en' ? 'Perspective' : '透视', disabled: !!n.spatial?.perspective || n.kind !== 'frame' || !!n.graphic },
            ]}
            onChange={choice => {
              if ((choice === 'pose' || choice === 'perspective') && addSpatialEffect(editor, n.id, choice)) setSpatialOpen(choice)
            }}
          />}
          {(['pose', 'perspective'] as const).map(kind => n.spatial?.[kind] &&
            <SpatialEffectRow key={kind} editor={editor} layer={n} kind={kind} open={spatialOpen === kind}
              onOpen={open => setSpatialOpen(open ? kind : null)} />)}
          {n.kind === 'frame' && !n.graphic && <PreserveDepthControl editor={editor} layer={n} />}
        </section>}
        <SelectionColorsPanel editor={editor} />
        {uiMode === 'figma' && n.kind === 'frame' &&
          <LayoutGuidePanel key={`${editor.sessionGeneration}:${n.id}`} editor={editor} frame={n} ids={ids} compact />}
        </>}
        {uiMode === 'figma' && relaunchActions.length > 0 && (
          <section data-property-section="relaunch" data-testid="inspector-relaunch-section">
            <h3>{locale === 'en' ? 'Plugin relaunch' : '插件快捷操作'}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {relaunchActions.map(action => (
                <button
                  key={`${action.pluginId}:${action.command}`}
                  type="button"
                  data-testid={`relaunch-btn-${action.pluginId}-${action.command}`}
                  title={action.description || `${action.pluginId}: ${action.command}`}
                  onClick={() => onRelaunchPlugin?.({ pluginId: action.pluginId, command: action.command })}
                  style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 2 }}
                >
                  <span>{action.command}</span>
                  {action.description && <span className="muted" style={{ fontSize: 11 }}>{action.description}</span>}
                </button>
              ))}
            </div>
          </section>
        )}
        <ErrorBoundary variant="panel" label="图层导出">
          <NodeExportPanel key={n.id} editor={editor} node={n} figmaMode={uiMode === 'figma'} />
        </ErrorBoundary>
        {n.kind !== 'slice' && extraLayerControls}
        </fieldset>
      </div>
      </fieldset>
      {context && <CanvasContextMenu editor={editor} x={context.x} y={context.y} origin="inspector" worldPoint={editor.selectionBounds()} onClose={() => setContext(null)} />}
      {rowContext && (() => {
        const en = locale === 'en'
        if (rowContext.kind === 'paint') {
          const { field, index } = rowContext
          const item = n[field][index]
          if (!item) return null
          const effectKind = field === 'effects' ? (item as Effect).kind : undefined
          return (
            <ActionContextMenu
              className="inspector-row-context-menu"
              point={{ x: rowContext.x, y: rowContext.y }}
              label={tr(fieldName(field))}
              onClose={() => setRowContext(null)}
            >
              <button type="button" role="menuitem" data-menu-command="copy-row" onClick={() => {
                setRowContext(null)
                copyPaintRow(field, item, { node: n, index, document: s.doc })
              }}>
                {en ? 'Copy' : uiMode === 'sketch' ? '拷贝' : '复制'}
              </button>
              <button type="button" role="menuitem" data-menu-command="paste-row"
                disabled={!hasCopiedPaintRow(field)} onClick={() => {
                  setRowContext(null)
                  rowEdit((node, doc) => { appendCopiedPaintRow(node, field, !!doc.colorManagement, doc) }, `粘贴${fieldName(field)}`)
                }}>
                {en ? 'Paste' : '粘贴'}
              </button>
              {field === 'fills' && <button type="button" role="menuitem" data-menu-command="paste-image-as-fill"
                onClick={() => { setRowContext(null); void dispatchEditorCommand(editor, 'paste-image-as-fill') }}>
                {en ? 'Paste Image as Fill' : '将图像粘贴为填充'}
              </button>}
              <button type="button" role="menuitem" data-menu-command="duplicate-row" disabled={n[field].length >= (field === 'effects' ? resourceLimits().maxEffectsPerLayer : field === 'strokes' ? resourceLimits().maxStrokesPerLayer : resourceLimits().maxFillsPerLayer)} onClick={() => {
                setRowContext(null)
                rowEdit((node, doc) => {
                  if (field === 'effects') duplicateEffectRow(node, index)
                  else duplicatePaintRow(node, field as PaintRowField, index, doc)
                }, `复制${fieldName(field)}`)
              }}>
                {en ? 'Duplicate' : uiMode === 'sketch' ? '复制' : '创建副本'}
              </button>
              {(() => {
                const color = field === 'effects' ? (item as Effect).color
                  : field === 'strokes' ? (item as Stroke).paint.color : (item as Paint).color
                const opacity = field === 'effects' ? (item as Effect).opacity
                  : field === 'strokes' ? (item as Stroke).paint.opacity : (item as Paint).opacity
                if (typeof color !== 'string') return null
                const documentSpace = s.doc.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb'
                const copyValue = (format: ColorCopyValueFormat) => {
                  rememberColorCopyFormat(format)
                  const text = formatColorCopyValue(color, Number.isFinite(opacity) ? opacity : 1, format, documentSpace)
                  void writeClipboardText(text).catch(reason => { if ((reason as Error)?.name !== 'AbortError') { /* clipboard failures stay silent */ } })
                }
                return <>
                  <button type="button" role="menuitem" data-menu-command="copy-value"
                    aria-label={en ? 'Copy Value' : '拷贝颜色值'} onClick={() => copyValue(readLastColorCopyFormat())}>
                    {en ? `Copy Value (${readLastColorCopyFormat().toUpperCase()})` : `拷贝颜色值（${readLastColorCopyFormat().toUpperCase()}）`}
                  </button>
                  {colorCopyValueFormats.map(option => <button type="button" role="menuitem" key={option.value}
                    data-menu-command={`copy-value-${option.value}`} aria-label={`${en ? 'Copy Value' : '拷贝颜色值'} ${option.label}`}
                    onClick={() => copyValue(option.value)}>
                    {option.label}
                  </button>)}
                </>
              })()}
              <button type="button" role="menuitem" data-menu-command="toggle-row-visibility" onClick={() => {
                setRowContext(null)
                if (field === 'effects' && item.visible) onEditBlur?.(null)
                update(node => {
                  const current = node[field][index]
                  if (!current) return
                  current.visible = !current.visible
                }, '切换可见性')
              }}>
                {item.visible ? (en ? 'Hide' : '隐藏') : (en ? 'Show' : '显示')}
              </button>
              {effectKind === 'shadow' || effectKind === 'inner-shadow' ? (
                <button type="button" role="menuitem" data-menu-command="change-shadow-kind" onClick={() => {
                  setRowContext(null)
                  update(target => {
                    const current = target.effects.find(entry => entry.id === item.id)
                    if (!current) return
                    const inner = current.kind === 'shadow'
                    current.kind = inner ? 'inner-shadow' : 'shadow'
                    if (inner) {
                      delete current.shadowKnockout
                      delete current.sketchShadowOffset
                    }
                  }, effectKind === 'shadow' ? '转换为内阴影' : '转换为投影')
                }}>
                  {effectKind === 'shadow' ? (en ? 'Change to Inner Shadow' : '转换为内阴影') : (en ? 'Change to Drop Shadow' : '转换为投影')}
                </button>
              ) : null}
              <div role="separator" />
              <button type="button" role="menuitem" data-menu-command="delete-row" onClick={() => {
                setRowContext(null)
                if (field === 'effects') onEditBlur?.(null)
                rowEdit((node, doc) => {
                  if (field === 'effects') removeEffectRow(node, index)
                  else removePaintRow(node, field as PaintRowField, index, doc)
                }, `删除${fieldName(field)}`)
              }}>
                {en ? 'Delete' : '删除'}
              </button>
            </ActionContextMenu>
          )
        }
        if (rowContext.kind === 'section') {
          const commands = sectionPasteCommands(rowContext.section)
          const labels: Record<string, string> = {
            'swap-fills-and-strokes': en ? 'Swap Fills and Borders' : '交换填充和边框',
            'paste-properties': en ? 'Paste Style' : '粘贴样式',
            'paste-properties-no-corners': en ? 'Paste Style without Corners' : '粘贴样式而不保留角',
          }
          const commandLabel = (command: string) => command in labels ? labels[command]
            : en ? sketchSelectivePasteSpecs[command as SketchSelectivePasteCommand].en
            : sketchSelectivePasteSpecs[command as SketchSelectivePasteCommand].zh
          return (
            <ActionContextMenu className="inspector-section-context-menu" point={{ x: rowContext.x, y: rowContext.y }}
              label={en ? 'Style properties' : '样式属性'} onClose={() => setRowContext(null)}>
              {commands.map(command => <button key={command} type="button" role="menuitem" data-menu-command={command}
                onClick={() => { setRowContext(null); void dispatchEditorCommand(editor, command) }}>
                {commandLabel(command)}
              </button>)}
            </ActionContextMenu>
          )
        }
        const setting = n.exportSettings?.[rowContext.index]
        if (!setting) return null
        const exportIndex = rowContext.index
        return (
          <ActionContextMenu
            className="inspector-row-context-menu"
            point={{ x: rowContext.x, y: rowContext.y }}
            label={en ? 'Export setting' : '导出设置'}
            onClose={() => setRowContext(null)}
          >
            <button type="button" role="menuitem" data-menu-command="copy-row" onClick={() => {
              setRowContext(null)
              try { void navigator.clipboard?.writeText?.(JSON.stringify(setting)) } catch {}
            }}>
              {en ? 'Copy' : uiMode === 'sketch' ? '拷贝' : '复制'}
            </button>
            <button type="button" role="menuitem" data-menu-command="duplicate-row" disabled={(n.exportSettings?.length ?? 0) >= resourceLimits().maxNodeExportSettings} onClick={() => {
              setRowContext(null)
              rowEdit(node => {
                const list = node.exportSettings
                if (list && list[exportIndex] && list.length < resourceLimits().maxNodeExportSettings) {
                  list.splice(exportIndex + 1, 0, { ...(JSON.parse(JSON.stringify(list[exportIndex])) as NonNullable<DesignNode['exportSettings']>[number]), id: uid() })
                }
              }, '复制导出设置')
            }}>
              {en ? 'Duplicate' : uiMode === 'sketch' ? '复制' : '创建副本'}
            </button>
            <div role="separator" />
            <button type="button" role="menuitem" data-menu-command="delete-row" onClick={() => {
              setRowContext(null)
              rowEdit((node, doc) => {
                if (node.exportSettings && node.exportSettings[exportIndex]) {
                  node.exportSettings.splice(exportIndex, 1)
                  removeSketchExportFormatIndex(doc, node, exportIndex)
                }
              }, '删除导出设置')
            }}>
              {en ? 'Delete' : '删除'}
            </button>
          </ActionContextMenu>
        )
      })()}
    </aside>
    {uiMode === 'sketch' && textDataOpen && <SketchDataDialog editor={editor} onClose={() => setTextDataOpen(false)} />}
    {presetFrameId === n.id && presetGate === 'ready' && <FramePresetPanel editor={editor} intent="apply" onClose={() => setPresetFrameId(null)} />}
    </>
  )
})

export const Inspector = memo(function Inspector(props: InspectorProps) {
  return <FloatingColorPanelHost editor={props.editor}><InspectorContent {...props} /></FloatingColorPanelHost>
})
