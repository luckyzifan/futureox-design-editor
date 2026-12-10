import { clearStyleStack, type StyleField } from './style-stack'
import { StylePropertyRow, useSketchStyleOptions } from './StylePropertyRow'
import { usePropertyText, propertyOwnerLabel, blendModeLabel, booleanOperationLabel } from './property-interface-messages'
import { RepeatPanel } from './RepeatPanel'
import {BoardPanel} from './BoardPanel'
import { AlignmentControls, FlipControls } from './AlignmentControls'
import { canChangeSketchContainer } from './sketch-sections'
import { Settings as DocumentSettings, Frame as FrameGlyph, Maximize, LockKeyhole, UnlockKeyhole } from 'lucide-react'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchStyleSections } from './SketchStyleSections'
import { BlurEffectPanel } from './BlurEffectPanel'
import { canAddSketchEffect, isMotionZoomBlur, isSketchProgressiveBlur, setProgressiveMode } from './blur-settings'
import { GlassEffectPanel, createGlassEffect, prepareGlassFill } from './GlassEffectPanel'
import { SketchFrameTemplates } from './SketchTemplateBrowser'
import { GraphicTemplatePanel } from './GraphicTemplatePanel'
import { CanvasContextMenu } from './CanvasContextMenu'
import { propertyUnits, dashInUnits, styleUnitDescription } from './property-units'
import { UnitNumberField } from './UnitNumberField'
import { ScaleInspector } from './ScaleInspector'
import { NodeExportPanel } from './NodeExportPanel'
import { setMaskMode } from './mask-mode'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, pendingOperationEpoch } from './pending-edits'
import { DraftInput } from './DraftInput'
import { ColorInput } from './ColorInput'
import { sketchPageColor, setSketchPageColor } from './sketch-page-color'
import { SketchStartPoints } from './SketchStartPoints'
import { GradientPaintDialog, LoosePaintColor, SolidFillColorInput, gradientKindText, gradientPreview, isEditableGradient } from './ColorPickerPopover'
import { beginGradientCanvasEdit } from './gradient-canvas-edit'
import { MeshGradientEditor } from './MeshGradientEditor'
import { defaultMeshGradient } from './mesh-gradient'
import { LOCAL_VIDEO_ACCEPT, localVideoObjectUrl, readLocalVideoFill } from './local-video-fill'
import { commitPaintReadout, nearestStopIndex, paintReadout } from './color-field'
import { colorSpaceName, validColor } from './color'
import { InputFamily } from './input-diagnostics'
import { rememberPaintChannel } from './eyedropper-target'
import type { PaintColorTarget } from './property-preview'
import { FigmaLinkedStyleBadge, FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { SketchBorderControls, setSketchBorderWidth } from './SketchBorderControls'
import { StrokeProfilePanel, syncSingleSideStrokeWeight } from './StrokeProfilePanel'
import { TextInput } from './TextEditor'
import { TextStylePanel } from './TextStylePanel'
import { TextSizingControls } from './TextSizingControls'
import { clearWholeTextRunColor, setWholeTextFontSize } from './text'
import { selectionParentBounds, rotateNode, selectionLocalBounds } from './canvas-view'
import { formatAngleDegrees } from './selection-handles'
import { figmaRotationDegrees, nodeDegreesForFigmaAngle, type LiveRotation } from './rotation-field'
import { canAutoPinChild, nextConstraint } from './layout-constraints'
import { isEffectivelyLocked } from './layer-lock'
import { SketchPinControls } from './SketchPinControls'
import {
  applyImageFillMode,
  releaseImageCropSession,
  IMAGE_ADJUST_FIELDS,
  IMAGE_FILL_MODES,
  imageCropSnapshot,
  imageFillMode,
  requestImageCrop,
  subscribeImageCrop,
  updateImageAdjustField,
} from './image-editing'
import { ComponentPanel } from './ComponentPanel'
import { dormantVariantSet } from './sketch-variants'
import { CornerRadiusFields } from './corner-radius-fields'
import { SketchCornerControls } from './SketchCornerControls'
import { VectorCornerFields } from './VectorCornerFields'
import { CalculatedDimension, NumberField } from './fields'
import { LayerVariableModes } from './LayerVariableModes'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { setPageVariableMode } from './design-system'
import { formatPercent, propertyExpression } from './numeric-expression'
import { sketchNumericAnchor } from './sketch-numeric-anchor'
import { LayoutPanel } from './LayoutPanel'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { dispatchEditorCommand } from './editor-commands'
import { desktopBridge } from './desktop'
import { shortcutLabel, shortcutPlatform } from './shortcut-profiles'
import { useShortcutProfile } from './shortcut-preference'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { sketchGradientStopOffset } from './canvas-material-handles'
import { FramePresetPanel } from './FramePresetPanel'
import { addSpatialEffect, PreserveDepthControl, SpatialEffectRow, type SpatialKind } from './SpatialEffectsPanel'
import { frameSizePresetGate } from './frame-presets'
import type { PencilCap } from './freehand'
import { canFitFrameContents, editableFrameCrop, figmaPositionOffset, frameCropPatches, resizeNodeDimension, selectionMetric, setNodePosition } from './selection-properties'
import { SketchPointControls } from './SketchPointControls'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { frameEdgeDisplayLocal, sketchFrameDistance, sketchFrameEdges, sketchNestedFramePins } from './sketch-frame-distance'
import React, { memo, useContext, useEffect, useMemo, useSyncExternalStore, useRef, useState } from 'react'
import { Plus, Minus, Trash2, ChevronUp, ChevronDown, Eye, EyeOff, ImagePlus, Link2, Unlink2, Minimize2, RotateCw, Palette } from 'lucide-react'
import type { Editor } from './engine'
import { VectorBrushPanel } from './VectorBrushPanel'
import {
  MAX_SHAPE_POINTS,
  type DesignNode,
  type Paint,
  type Stroke,
  type Effect,
  type Blend,
  type NodeBlend,
  type ImageAdjust,
  type PatternTile,
  paint,
  stroke,
  effect,
  container,
  defaultImageAdjust,
  isIdentityImageAdjust,
  defaultPatternTile,
} from './model'
import { imageData, GIF_FIRST_FRAME_RULE, RASTER_MIME_ACCEPT } from './image-import'
import { kernelNoiseFillPreset } from './kernel/picking'
import { backdropEffect } from './kernel/render-dependency'
const blends: Blend[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
  'linear-burn',
  'linear-dodge',
]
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
}

function VideoFillPreview({ video, image }: { video: string; image: string | undefined }) {
  const { locale, tr } = usePropertyText()
  const [open, setOpen] = useState(false), [source, setSource] = useState<string>(), [failed, setFailed] = useState(false)
  useEffect(() => {
    setSource(undefined)
    setFailed(false)
    if (!open) return
    try {
      const url = localVideoObjectUrl(video)
      setSource(url)
      return () => URL.revokeObjectURL(url)
    } catch { setFailed(true) }
  }, [open, video])
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{tr('预览视频填充')}</summary>
    {open && source && <video controls playsInline preload="metadata" src={source} poster={image}
      aria-label={tr('预览视频填充')} onError={() => setFailed(true)} style={{ width: '100%' }} />}
    {open && failed && <p role="alert">{tr('无法播放此视频填充')}</p>}
  </details>
}

function stillPaint(paint: Paint): Paint {
  if (!paint.video) return paint
  const { video: _video, ...rest } = paint
  return rest
}

function sketchClassicInterpolation(stops: Paint['stops']): 'rgb' | undefined {
  const alpha = (value: string) => Number(value.match(/\/\s*([^)]*)\)$/)?.[1] ?? 1)
  return stops.some(s => alpha(s.color) !== alpha(stops[0].color)) ? 'rgb' : undefined
}

function PaintEditor({
  value: p,
  onChange,
  maxImagePixels,
  target,
  channel = 'fill',
  nodeId,
}: {
  target?: PaintColorTarget
  value: Paint
  onChange: (p: Paint) => void
  maxImagePixels: number
  channel?: 'fill' | 'stroke'
  nodeId?: string
}) {
  const { locale, tr } = usePropertyText()
  const file = useRef<HTMLInputElement>(null), videoFile = useRef<HTMLInputElement>(null)
  const videoRead = useRef<AbortController | null>(null)
  const editor = useContext(PendingEditContext), mounted = useRef(true), latestPaint = useRef(p), imageRequest = useRef(0)
  const [stopAt, setStopAt] = useState(0)
  const [videoError, setVideoError] = useState('')
  const [videoLoading, setVideoLoading] = useState(false)
  latestPaint.current = p
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; videoRead.current?.abort() } }, [])
  useEffect(() => { setStopAt(index => Math.min(index, Math.max(0, p.stops.length - 1))) }, [p.stops.length])
  const hex = paintReadout(p.color)
  const [gradientPicker, setGradientPicker] = useState<null | { focusOpacity: boolean }>(null)
  const gradientTrigger = useRef<HTMLButtonElement>(null)
  const { kind, angle, stops } = p
  const gradientKind = isEditableGradient(kind) ? kind : undefined
  const swatch = useMemo(() => gradientKind && gradientPreview({ kind: gradientKind, angle, stops }),
    [gradientKind, angle, stops])
  const changeKind = (next: Paint['kind'] | 'none', patch?: { color?: string; opacity?: number; keepOpen?: boolean }) => {
    const base = { ...latestPaint.current }
    if (typeof patch?.color === 'string') base.color = patch.color
    if (typeof patch?.opacity === 'number') base.opacity = patch.opacity
    if (next === 'none') onChange({ ...base, visible: false })
    else if (next === 'mesh') onChange({ ...stillPaint(base), kind: 'mesh', mesh: base.mesh ?? defaultMeshGradient(), visible: true })
    else {
      const { mesh: _mesh, ...withoutMesh } = stillPaint(base)
      onChange({ ...withoutMesh, kind: next, visible: true })
    }
    const keepOpen = patch?.keepOpen && isEditableGradient(next)
    if (keepOpen && nodeId && editor) beginGradientCanvasEdit(editor, nodeId, base.id)
    setGradientPicker(keepOpen ? { focusOpacity: false } : null)
  }
  const figma = interfacePreference.getSnapshot().uiMode === 'figma'
  const chooseVideo = channel === 'fill' && figma
    ? () => videoFile.current?.click() : undefined
  const importVideo = async (file: File) => {
    videoRead.current?.abort()
    const request = new AbortController()
    videoRead.current = request
    ++imageRequest.current
    setVideoError('')
    setVideoLoading(true)
    const original = latestPaint.current, session = editor?.sessionGeneration, page = editor?.state.page
    const revision = editor?.state.version, selection = editor?.state.selection.join('\n')
    const epoch = editor && pendingOperationEpoch(editor)
    const current = () => mounted.current && videoRead.current === request && !request.signal.aborted &&
      latestPaint.current === original && (!editor || editor.sessionGeneration === session && editor.state.page === page &&
        editor.state.version === revision && editor.state.selection.join('\n') === selection &&
        pendingOperationEpoch(editor) === epoch && !editor.interactionActive && !editor.state.busy)
    const stop = editor?.subscribe(() => { if (!current()) request.abort() })
    try {
      const media = await readLocalVideoFill(file, maxImagePixels, request.signal)
      if (current()) onChange({ ...original, video: media.video, image: media.image, kind: 'image', visible: true })
    } catch (error) {
      if (current()) setVideoError(error instanceof Error ? error.message : String(error))
    } finally {
      stop?.()
      if (videoRead.current === request) {
        videoRead.current = null
        if (mounted.current) setVideoLoading(false)
      }
    }
  }
  const paintOptions = <div className="field-grid">
        <label className="labeled-select">{tr("填充类型")}<select
          aria-label={tr("填充类型")}
          value={p.video ? 'video' : p.kind}
          onChange={event => {
            const kind = event.target.value
            if (kind === 'video') chooseVideo?.()
            else if (kind === 'noise-image') {
              onChange({ ...kernelNoiseFillPreset(), id: p.id, visible: p.visible })
            } else if (kind === 'mesh') {
              onChange({ ...stillPaint(p), kind: 'mesh', mesh: p.mesh ?? defaultMeshGradient() })
            } else {
              const { mesh: _mesh, ...withoutMesh } = stillPaint(p)
              onChange({ ...withoutMesh, kind: kind as Paint['kind'] })
            }
          }}
        >
          <option value="solid">{tr("纯色")}</option>
          <option value="linear">{tr("线性渐变")}</option>
          <option value="radial">{tr("径向渐变")}</option>
          <option value="angular">{tr("角度渐变")}</option>
          <option value="diamond">{tr("菱形渐变")}</option>
          <option value="mesh">{tr("网格渐变")}</option>
          <option value="image">{tr("图片")}</option>
          {(chooseVideo || p.video) && <option value="video" disabled={!chooseVideo}>{tr('视频')}</option>}
          <option value="noise-image">{tr("噪声图片预设")}</option>
        </select></label>
        {target ? null : <NumberField historyLabel="不透明度 %" diagnosticFamily={11} unit="percent"
          label={tr("不透明度 %")}
          value={p.opacity * 100}
          min={0}
          max={100}
          onChange={(v) => onChange({ ...p, opacity: v / 100 })}
        />}
        <label className="labeled-select">{tr("混合模式")}<select
          aria-label={tr("填充混合模式")}
          value={p.blend}
          onChange={(e) => onChange({ ...p, blend: e.target.value as Blend })}
        >
          {blends.map((b) => (
            <option key={b} value={b}>{blendModeLabel(b, locale)}</option>
          ))}
        </select></label>
      </div>
  const paintOptionsLabel = tr(channel === 'fill' ? '填充选项' : '描边选项')
  const inline = !!target && !!editor?.canEditSolidFill(target)
  const displayInlineColor = (value: string) => commitPaintReadout(value, latestPaint.current.color, editor?.state.doc.colorManagement?.documentSpace)
  const decimalOpacity = /^(?:\d+(?:\.\d*)?|\.\d+)$/
  const updateInline = (patch: Pick<Partial<Paint>, 'color' | 'opacity'>) => {
    if (target && editor?.canEditSolidFill(target)) onChange({ ...latestPaint.current, ...patch })
  }
  return (
    <div className="paint-editor" onPointerDownCapture={() => {
      if (!nodeId || !editor) return
      if (p.kind === 'linear' || p.kind === 'radial' || p.kind === 'angular' || p.kind === 'diamond' || p.kind === 'mesh')
        beginGradientCanvasEdit(editor, nodeId, p.id)
    }}>
      {chooseVideo && <input ref={videoFile} type="file" hidden accept={LOCAL_VIDEO_ACCEPT}
        aria-label={tr('选择视频')} onChange={event => {
          const selected = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (selected) void importVideo(selected)
        }} />}
      {videoError && <p role="alert">{tr(videoError)}</p>}
      {videoLoading && <p role="status">{tr('正在解码视频首帧')}</p>}
      <div className="paint-color-row" data-inline-solid={!gradientKind && inline || undefined} data-gradient={!!gradientKind || undefined} onPointerDownCapture={() => rememberPaintChannel(editor, channel)}>
        {gradientKind ? <>
          <button ref={gradientTrigger} type="button" className="color-swatch-trigger" aria-label={tr('颜色')} aria-haspopup="dialog"
            aria-expanded={!!gradientPicker && !gradientPicker.focusOpacity} style={{ background: swatch }}
            onClick={() => setGradientPicker(current => current && !current.focusOpacity ? null : { focusOpacity: false })} />
          <span className="paint-hex paint-gradient-name">{tr(gradientKindText[gradientKind])}</span>
          <button type="button" className="paint-opacity-trigger" aria-label={tr('填充不透明度')} aria-haspopup="dialog"
            aria-expanded={!!gradientPicker?.focusOpacity}
            onClick={() => setGradientPicker(current => current?.focusOpacity ? null : { focusOpacity: true })}>{Math.round(p.opacity * 100)}%</button>
        </> : target ? <>
          <SolidFillColorInput target={target} label={tr('颜色')} value={p.color} kind={p.kind} onKind={changeKind} onVideo={chooseVideo} channel={channel}
            blend={p.blend} onBlend={blend => onChange({ ...p, blend })} />
          {inline ? <>
            <DraftInput className="paint-inline-color"
              aria-label={channel === 'stroke' ? (locale === 'en' ? 'Stroke color' : '描边颜色') : tr('填充颜色')}
              diagnosticFamily={InputFamily.color}
              value={paintReadout(p.color)} normalize={displayInlineColor}
              validate={value => validColor(value, !!editor?.authoredDocument.colorManagement)}
              onFocus={event => event.currentTarget.select()} spellCheck={false}
              onCommit={value => updateInline({ color: value })} />
            <span className="paint-inline-alpha">
              <DraftInput
                aria-label={channel === 'stroke' ? (locale === 'en' ? 'Stroke opacity' : '描边不透明度') : tr('填充不透明度')}
                diagnosticFamily={11}
                value={formatPercent(p.opacity * 100)} inputMode="decimal"
                onFocus={event => event.currentTarget.select()}
                normalize={value => {
                  const raw = value.trim().replace(/%$/, '').trim()
                  return decimalOpacity.test(raw) ? String(Number(raw)) : raw
                }}
                validate={value => decimalOpacity.test(value) && Number(value) >= 0 && Number(value) <= 100}
                onCommit={value => updateInline({ opacity: Number(value) / 100 })} />
              <span aria-hidden="true">%</span>
            </span>
          </> : <>
            <span className="paint-hex" title={p.color}>{hex}</span>
            <SolidFillColorInput target={target} label={tr('填充不透明度')} value={formatPercent(p.opacity * 100)} opacity kind={p.kind} onKind={changeKind} onVideo={chooseVideo} channel={channel}
              blend={p.blend} onBlend={blend => onChange({ ...p, blend })} />
          </>}
        </> : <LoosePaintColor label={tr('颜色')} color={p.color} opacity={p.opacity} hex={hex} kind={p.kind} channel={channel} onKind={changeKind}
          blend={p.blend} onBlend={blend => onChange({ ...p, blend })}
          onVideo={chooseVideo} isVideo={!!p.video}
          imageControls={p.kind === 'image' && p.image && !p.video ? <ImageAdjustControls paint={p} onChange={onChange} /> : null}
          onChange={patch => onChange({ ...p, ...patch })} />}
      </div>
      {gradientKind && gradientPicker && <GradientPaintDialog trigger={gradientTrigger} paint={p} focusOpacity={gradientPicker.focusOpacity}
        onChange={onChange} onKind={changeKind} onVideo={chooseVideo} onClose={() => setGradientPicker(null)} />}
      {p.kind !== 'solid' && (
        <details>
          <summary>{tr("填充变换 / 图片裁切")}</summary>
          <div className="field-grid">
            {['缩放 X', '倾斜 Y', '倾斜 X', '缩放 Y', '平移 X', '平移 Y'].map((label, i) => (
              <NumberField historyLabel={label} unit="number" diagnosticFamily={2}
                key={label}
                label={tr(label)}
                value={(p.transform || [1, 0, 0, 1, 0, 0])[i]}
                onChange={(v) => {
                  const transform = [
                    ...(p.transform || [1, 0, 0, 1, 0, 0]),
                  ] as import('./model').Matrix
                  transform[i] = v
                  onChange({ ...p, transform })
                }}
              />
            ))}
            <button onClick={() => onChange({ ...p, transform: undefined })}>{tr("重置变换")}</button>
          </div>
        </details>
      )}
      {figma || inline ? <details className="paint-options">
        <summary>{paintOptionsLabel}</summary>{paintOptions}
      </details> : paintOptions}
      {['linear', 'radial', 'angular', 'diamond'].includes(p.kind) && (
        <>
          {!figma && <label className="labeled-select">{locale === 'en' ? 'Interpolation' : '插值方法'}
            <select aria-label={locale === 'en' ? 'Gradient interpolation' : '渐变插值'}
              value={!p.colorInterpolation || p.colorInterpolation === 'rgb' ? 'classic' : p.colorInterpolation}
              onChange={({currentTarget}) => {
                const mode = currentTarget.value
                onChange({ ...p, colorInterpolation: mode === 'oklab' || mode === 'oklch' ? mode : sketchClassicInterpolation(p.stops) })
              }}>
              <option value="classic">{locale === 'en' ? 'Classic' : '经典'}</option>
              <option value="oklab">{locale === 'en' ? 'Perceptual' : '感知'}</option>
              <option value="oklch">{locale === 'en' ? 'Vibrant' : '鲜艳'}</option>
            </select>
          </label>}
          <div className="gradient-angle-actions" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <NumberField historyLabel="渐变角度" diagnosticFamily={2} unit="angle"
              label={tr("渐变角度")}
              value={p.angle}
              onChange={(v) => onChange({ ...p, angle: v })}
            />
            <button
              type="button"
              data-testid="gradient-flip"
              title={locale === 'en' ? 'Flip gradient' : '翻转渐变色标'}
              aria-label={locale === 'en' ? 'Flip gradient' : '翻转渐变色标'}
              onClick={() => {
                const stops = p.stops
                  .map(s => ({ ...s, offset: Number((1 - s.offset).toFixed(4)) }))
                  .sort((a, b) => a.offset - b.offset)
                onChange({ ...p, stops })
              }}
            >⇄</button>
            <button
              type="button"
              data-testid="gradient-rotate-90"
              title={locale === 'en' ? 'Rotate gradient 90°' : '顺时针旋转 90°'}
              aria-label={locale === 'en' ? 'Rotate gradient 90°' : '顺时针旋转 90°'}
              onClick={() => {
                const nextAngle = (((p.angle ?? 0) + 90) % 360 + 360) % 360
                onChange({ ...p, angle: nextAngle })
              }}
            >↻90°</button>
          </div>
          <div
            className="gradient-preview gradient-stop-bar"
            role="listbox"
            aria-label={tr('色标')}
            style={{
              background: `linear-gradient(90deg${p.colorInterpolation && p.colorInterpolation !== 'rgb' ? ` in ${p.colorInterpolation}` : ""},${p.stops.map((s) => `${s.color} ${s.offset * 100}%`).join(',')})`,
            }}
            onPointerDown={event => {
              if ((event.target as Element).closest('button')) return
              const rect = event.currentTarget.getBoundingClientRect()
              if (!rect.width) return
              setStopAt(nearestStopIndex(p.stops, Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))))
            }}
          >
            {p.stops.map((stop, index) => <button type="button" key={index} className="gradient-stop-thumb" aria-pressed={index === stopAt}
              aria-label={`${tr('选择色标')} ${index + 1}`} style={{ left: `${stop.offset * 100}%`, background: stop.color }}
              onClick={() => setStopAt(index)}
              onKeyDown={event => {
                if (interfacePreference.getSnapshot().uiMode !== 'sketch' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !/^[0-9=]$/.test(event.key)) return
                event.preventDefault()
                event.stopPropagation()
                if (event.repeat) return
                const offset = sketchGradientStopOffset(p.stops, index, event.key)
                if (offset !== undefined && offset !== stop.offset) {
                  setStopAt(index)
                  onChange({ ...p, stops: p.stops.map((value, at) => at === index ? { ...value, offset } : value) })
                }
              }} />)}
          </div>
          {p.stops.map((s, i) => (
            <div className="stop-row" key={i} data-selected={i === stopAt ? 'true' : undefined}>
              <ColorInput
                label={`${tr("色标")} ${i + 1}`}
                value={s.color}
                onChange={color => {
                  const stops = p.stops.map((s, k) => k === i ? { ...s, color } : s)
                  const colorInterpolation = !figma && (!p.colorInterpolation || p.colorInterpolation === 'rgb')
                    ? sketchClassicInterpolation(stops) : p.colorInterpolation
                  onChange({ ...p, stops, colorInterpolation })
                }}
              />
              <NumberField historyLabel="位置 %" diagnosticFamily={2} unit="percent"
                label={tr("位置 %")} caption="位置"
                value={s.offset * 100}
                min={0}
                max={100}
                onChange={(v) =>
                  onChange({
                    ...p,
                    stops: p.stops
                      .map((s, k) => (k === i ? { ...s, offset: v / 100 } : s))
                      .sort((a, b) => a.offset - b.offset),
                  })
                }
              />
              <button
                title={tr("删除色标")}
                disabled={p.stops.length <= 2}
                onClick={() => onChange({ ...p, stops: p.stops.filter((_, k) => k !== i) })}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button
            className="text-button"
            onClick={() =>
              onChange({
                ...p,
                stops: [...p.stops, { offset: 0.5, color: '#ffffff' }].sort(
                  (a, b) => a.offset - b.offset,
                ),
              })
            }
          >{tr("＋ 添加色标")}</button>
        </>
      )}
      {p.kind === 'mesh' && (
        <MeshGradientEditor
          mesh={p.mesh}
          colorSettings={editor?.state.doc.colorManagement}
          onChange={mesh => onChange({ ...p, kind: 'mesh', mesh })}
        />
      )}
      {p.kind === 'image' && (
        <>
          {p.video && <VideoFillPreview video={p.video} image={p.image} />}
          <input
            ref={file}
            type="file"
            accept={RASTER_MIME_ACCEPT}
            title={GIF_FIRST_FRAME_RULE}
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) {
                const request = ++imageRequest.current, generation = editor?.sessionGeneration, page = editor?.state.page
                const epoch = editor ? pendingOperationEpoch(editor) : 0
                let pageChanged = false
                const unsubscribe = editor?.subscribe(() => { if (editor.state.page !== page) pageChanged = true })
                const current = () => mounted.current && !pageChanged && request === imageRequest.current && latestPaint.current === p &&
                  (!editor || (editor.sessionGeneration === generation && editor.state.page === page && pendingOperationEpoch(editor) === epoch))
                try {
                  const image = await imageData(f, maxImagePixels)
                  if (!current()) return
                  onChange({ ...stillPaint(p), image: image.data })
                } catch (error) {
                  if (current()) alert(String(error))
                } finally {
                  unsubscribe?.()
                }
              }
            }}
          />
          <button className="wide-button" title={GIF_FIRST_FRAME_RULE} onClick={() => file.current?.click()}>
            <ImagePlus size={14} />{tr("选择图片")}</button>
          <ImageModeControls p={p} onChange={onChange} editor={editor} />
          <select
            aria-label={tr("图片适应方式")}
            value={p.fit === 'contain' || p.fit === 'stretch' ? p.fit : 'cover'}
            disabled={!!p.transform || (!!p.tile && p.tile.mode !== 'none')}
            onChange={(e) => {
              const fit = e.target.value as Paint['fit']
              if (editor) releaseImageCropSession(editor)
              if (fit === 'stretch') {
                const { tile: _tile, transform: _transform, ...rest } = p
                onChange({ ...rest, fit: 'stretch' })
              } else onChange(applyImageFillMode(p, fit === 'contain' ? 'fit' : 'fill'))
            }}
          >
            <option value="cover">{tr("填充")}</option>
            <option value="contain">{tr("适应")}</option>
            <option value="stretch">{tr("拉伸")}</option>
          </select>
          {!!p.tile && p.tile.mode !== 'none' && <section className="pattern-tile" data-testid="pattern-tile-controls">
            <div className="image-adjust-heading">{tr("图案平铺")}</div>
            <div className="field-grid">
              <label aria-label={tr("平铺模式")}>
                <span>{tr("模式")}</span>
                <select
                  value={p.tile?.mode ?? 'none'}
                  onChange={(e) => {
                    const mode = e.target.value as PatternTile['mode']
                    // 'none' removes the field: documents stay on the legacy
                    // single-placement path (and pre-14 schemas valid).
                    onChange({
                      ...p,
                      tile: mode === 'none' ? undefined : { ...defaultPatternTile(), mode },
                    })
                  }}
                >
                  <option value="none">{tr("不平铺")}</option>
                  <option value="grid">{tr("规则平铺")}</option>
                  <option value="stagger_horizontal">{tr("横错列")}</option>
                  <option value="stagger_vertical">{tr("竖错列")}</option>
                </select>
              </label>
              {(
                [
                  ['size', 0, '宽', '0 = 原始尺寸'],
                  ['size', 1, '高', '0 = 原始尺寸'],
                  ['offset', 0, '偏移 X', ''],
                  ['offset', 1, '偏移 Y', ''],
                ] as [keyof Pick<PatternTile, 'size' | 'offset'>, 0 | 1, string, string][]
              ).map(([field, axis, label, hint]) => {
                const tile = { ...defaultPatternTile(), ...p.tile }
                return (
                  <label key={`${field}${axis}`} aria-label={tr(label)}>
                    <span>{tr(label)}</span>
                    <input
                      type="number"
                      step={1}
                      min={field === 'size' ? 0 : undefined}
                      placeholder={tr(hint) || '0'}
                      value={tile[field][axis]}
                      onChange={(e) => {
                        const raw = Number(e.target.value)
                        const next: PatternTile = {
                          ...tile,
                          mode: tile.mode === 'none' ? 'grid' : tile.mode,
                          [field]: tile[field].map((_, i) =>
                            i === axis && Number.isFinite(raw) ? raw : tile[field][i],
                          ) as [number, number],
                        }
                        onChange({ ...p, tile: next })
                      }}
                    />
                  </label>
                )
              })}
            </div>
          </section>}
          {p.image && <section className="image-adjust">
            <div className="image-adjust-heading">{tr("图片调整")}</div>
            <ImageAdjustControls paint={p} onChange={onChange} />
          </section>}
        </>
      )}
    </div>
  )
}
function ImageAdjustControls({ paint, onChange }: { paint: Paint; onChange: (next: Paint) => void }) {
  const { tr } = usePropertyText()
  const adjust = { ...defaultImageAdjust(), ...paint.adjust }
  return <div className="field-grid image-adjust-sliders" data-testid="image-adjust-controls">
    {IMAGE_ADJUST_FIELDS.map(({ key, zh }) => {
      const value = Math.round((adjust[key] ?? 0) * 100)
      const set = (percent: number) => onChange({ ...paint, adjust: updateImageAdjustField(paint.adjust, key, percent) })
      return <label key={key} className="adjust-row" aria-label={tr(zh)} title={tr('双击复位')} onDoubleClick={() => set(0)}>
        <span>{tr(zh)}</span>
        <input type="range" min={-100} max={100} step={1} value={value}
          onChange={event => set(Number(event.target.value))}
          onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); set(0) }} />
        <span className="adjust-value">{value}</span>
      </label>
    })}
    <button type="button" onClick={() => onChange({ ...paint, adjust: undefined })}>{tr('重置调整')}</button>
  </div>
}
function ImageModeControls({ p, onChange, editor }: { p: Paint; onChange: (next: Paint) => void; editor?: Editor | null }) {
  const { tr } = usePropertyText()
  const cropTarget = useSyncExternalStore(subscribeImageCrop, imageCropSnapshot)
  const selectedId = editor?.state.selection.length === 1 ? editor.state.selection[0] : undefined
  const cropping = !!selectedId && cropTarget?.nodeId === selectedId && cropTarget.paintId === p.id
  const mode = imageFillMode(p, cropping)
  return (
    <div className="image-fill-mode-bar" role="group" aria-label={tr('图片填充模式')} data-testid="image-fill-mode">
      {IMAGE_FILL_MODES.map(({ id, zh }) => (
        <button
          key={id}
          type="button"
          aria-pressed={mode === id}
          onClick={() => {
            if (id === 'crop') {
              if (editor && selectedId && p.image) {
                if (!requestImageCrop(editor, selectedId, p.id)) editor.notify('请选中可裁剪的图片图层')
              }
            } else {
              if (editor) releaseImageCropSession(editor)
              onChange(applyImageFillMode(p, id))
            }
          }}
        >
          {tr(zh)}
        </button>
      ))}
    </div>
  )
}
const pencilCapChoices = [
  ['butt', '无端点'],
  ['square', '端点方形'],
  ['round', '端点圆形'],
] as const
function PencilCapSection({ editor, cap }: { editor: Editor; cap: PencilCap }) {
  const { locale, tr } = usePropertyText()
  return (
    <section className="pencil-cap-section">
      <h3>{tr('描边')}</h3>
      <div className="pencil-cap-choices" role="radiogroup" aria-label={tr('描边')}>
        {pencilCapChoices.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={cap === value}
            aria-label={tr(label)}
            onClick={() => {
              const pencil = editor.state.pencil
              if ((pencil.cap ?? 'round') === value) return
              editor.set({ pencil: { ...pencil, cap: value } })
            }}
          >
            {tr(label)}
          </button>
        ))}
      </div>
    </section>
  )
}
// Camera presentation updates re-render the parent shell. The controls consume
// the editor's independent panel snapshot and must not rebuild for those frames.
export const Inspector = memo(function Inspector({ editor, blurEffectIndex, blurStopIndex, onSelectBlurStop, onEditBlur, allowSpatial = true, allowSourceCanvasColor = false, onOpenDocumentColors, onPreviewSketchStart, onOpenPageStyles, onOpenPageExport }: {
  editor: Editor
  blurEffectIndex?: number
  blurStopIndex?: number
  onSelectBlurStop?: (index: number) => void
  onEditBlur?: (index: number | null) => void
  allowSpatial?: boolean
  allowSourceCanvasColor?: boolean
  onOpenDocumentColors?: () => void
  onPreviewSketchStart?: (id: string) => void
  onOpenPageStyles?: () => void
  onOpenPageExport?: () => void
}) {
  const { uiMode, figmaPropertyLabels } = useInterfacePreferences()
  const sketchStyles = uiMode === 'sketch'
  const removeStacks = useSketchStyleOptions(sketchStyles)
  const shortcutProfile = useShortcutProfile()
  const { locale, tr } = usePropertyText()
  const [context, setContext] = useState<{ x: number; y: number } | null>(null)
  const [presetFrameId, setPresetFrameId] = useState<string | null>(null)
  const [blurToOpen, setBlurToOpen] = useState<string | null>(null)
  const [spatialOpen, setSpatialOpen] = useState<SpatialKind | null>(null)
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot),
    ids = s.selection,
    n = s.doc.nodes[ids[0]]
  const activeNodeId = ids.length === 1 ? ids[0] : undefined
  const liveText = useSyncExternalStore(editor.subscribeLiveRotation, () => {
    const live = editor.liveRotation as LiveRotation | null
    return activeNodeId && live && editor.interactionActive
      && live.session === editor.sessionGeneration && live.page === s.page && live.documentId === s.doc.id
      ? live.textById[activeNodeId] : undefined
  })
  const blurReadout = useSyncExternalStore(editor.subscribeLiveBlur, () => {
    const liveBlur = editor.liveBlur
    return activeNodeId && liveBlur && editor.interactionActive
      && liveBlur.session === editor.sessionGeneration && liveBlur.page === s.page
      && liveBlur.documentId === s.doc.id && liveBlur.nodeId === activeNodeId
      ? liveBlur : undefined
  })
  const update = (fn: Parameters<Editor['updateProperties']>[1], label = '修改属性') => editor.updateProperties(ids, fn, label)
  const [glassToOpen, setGlassToOpen] = useState<string | null>(null)
  if (sketchStyles && s.tool === 'frame') return <SketchFrameTemplates editor={editor}/>
  if (sketchStyles && s.tool === 'graphic') return <GraphicTemplatePanel editor={editor} />
  if (s.tool === 'scale') return <ScaleInspector key={`${editor.sessionGeneration}:${s.page}:${s.selection.join(',')}`} editor={editor} />
  if (ids.length > 1) return <MultiSelectionInspector editor={editor} nodes={ids.map((id) => s.doc.nodes[id]).filter(Boolean)} />
  if (!n) {
    const space = s.doc.colorManagement?.documentSpace
    const defaultProfile = s.doc.designSystem?.sketchContainers?.sketchDocumentColorSpace === 1 ? 'sRGB' : tr('sRGB（默认）')
    const profile = space ? colorSpaceName(space) : defaultProfile
    const sketchColor = !!onOpenDocumentColors || (allowSourceCanvasColor && uiMode === 'sketch' && s.page === s.doc.pages[0].id)
    const PageColorRow = sketchColor ? 'div' : 'label'
    const page = s.doc.pages.find(p => p.id === s.page)!
    const canvasColor = sketchColor ? sketchPageColor(s.doc, page) : undefined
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
        {onOpenDocumentColors && <section data-property-section="document">
          <h3>{tr('文档')}
            <button type="button" title={locale === 'en' ? 'Document Settings · ⇧⌘,' : '文档设置 · ⇧⌘,'}
              aria-label={locale === 'en' ? 'Document settings' : '文档设置'} onClick={onOpenDocumentColors}><DocumentSettings size={15}/></button>
          </h3>
          <div className="sketch-document-field">
            <span>{tr('色彩配置文件')}</span>
            <button type="button" aria-label={tr('色彩配置文件')} aria-haspopup="dialog" onClick={onOpenDocumentColors}>
              {profile}
            </button>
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
              value={canvasColor?.color ?? page.background}
              editableHex={!!canvasColor}
              onChange={(color) =>
                editor.change('页面背景', (d) => {
                  if (canvasColor) setSketchPageColor(d, s.page, { enabled: true, color })
                  else d.pages.find(p => p.id === s.page)!.background = color
                })
              }
            />
            {!sketchColor && <span>{tr("画布背景")}</span>}
          </PageColorRow>
          {onOpenDocumentColors ? <details className="sketch-document-view-options">
            <summary>{tr('视图选项')}</summary>{viewOptions}
          </details> : viewOptions}
        </section>
        {Object.keys(s.doc.designSystem?.collections || {}).length > 0 && (
          <section data-property-section="page-variable-modes" className="page-variable-modes">
            <h3>{locale === 'en' ? 'Variable modes' : '页面变量模式'}</h3>
            {Object.entries(s.doc.designSystem!.collections).map(([collectionId, collection]) => {
              const currentMode = page.variableModes?.[collectionId]
              return (
                <label key={collectionId} className="labeled-select">
                  <span>{collection.name}</span>
                  <select
                    aria-label={locale === 'en' ? `Page variable mode ${collection.name}` : `页面变量模式 ${collection.name}`}
                    value={currentMode ? `mode:${currentMode}` : 'inherit'}
                    onChange={event => {
                      const mode = event.currentTarget.value === 'inherit' ? undefined : event.currentTarget.value.slice(5)
                      editor.change('设置页面变量模式', draft => setPageVariableMode(draft, s.page, collectionId, mode))
                    }}
                  >
                    <option value="inherit">{locale === 'en' ? 'Auto' : '自动（跟随文档）'}</option>
                    {collection.modes.map(mode => (
                      <option key={mode} value={`mode:${mode}`}>{mode}</option>
                    ))}
                  </select>
                </label>
              )
            })}
          </section>
        )}
        {sketchStyles && onPreviewSketchStart && <SketchStartPoints editor={editor} english={locale === 'en'} play={onPreviewSketchStart} />}
        {uiMode === 'figma' && s.tool === 'pencil' && <PencilCapSection editor={editor} cap={s.pencil.cap ?? 'round'} />}
        {onOpenPageStyles && <section data-property-section="styles" className="page-inspector-action">
          <h3>{locale === 'en' ? 'Styles' : '样式'}
            <button type="button" aria-label={locale === 'en' ? 'Manage local styles' : '管理本地样式'} onClick={onOpenPageStyles}>
              <Palette size={15} aria-hidden="true" />
            </button>
          </h3>
        </section>}
        {onOpenPageExport && <section data-property-section="export" className="page-inspector-action">
          <h3>{tr('导出')}
            <button type="button" aria-label={locale === 'en' ? 'Export page' : '导出页面'} onClick={onOpenPageExport}>
              <Plus size={15} aria-hidden="true" />
            </button>
          </h3>
        </section>}
        {uiMode === 'sketch' && !onOpenDocumentColors && <section className="empty-inspector"><p>{tr("选中图层后，在这里编辑颜色、形状与约束。")}</p></section>}
        </div>
        {uiMode === 'sketch' && !onOpenDocumentColors && <div className="local-badge">{tr("独立工作空间 · 本地优先")}</div>}
      </aside>
    )
  }
  const layerKind = tr(n.graphic ? '图形容器' : uiMode === 'figma' && n.instance ? '实例' : uiMode === 'figma' && n.componentSet ? '组件集' : uiMode === 'figma' && n.component ? '组件' : {
    slice: '切片', frame: '画板', section: '分区', group: '编组', rectangle: '矩形', ellipse: '椭圆',
    polygon: '多边形', star: '星形', line: '直线', vector: '矢量', text: '文字',
  }[n.kind])
  const hasAutoLayout = n.layout !== undefined && n.layout.mode !== 'none'
  const autoLayoutLabel = tr(hasAutoLayout ? '移除自动布局' : '添加自动布局')
  const parents = editor.parentMap(s.doc)
  const layerLocked = isEffectivelyLocked(s.doc, n.id, parents)
  const sketchPropertyLock = uiMode === 'sketch' && layerLocked
  const presetGate = frameSizePresetGate(s.doc, s.page, ids, parents)
  const showFramePreset = presetGate === 'ready' || presetGate === 'locked' || presetGate === 'instance'
  const framePresetButton = showFramePreset ? <button type="button" className="frame-size-preset"
    title={uiMode === 'sketch' ? tr('选择模板') : undefined}
    disabled={presetGate !== 'ready' || s.busy || editor.interactionActive}
    onClick={() => { if (commitPendingEdits(editor) && frameSizePresetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap()) === 'ready') setPresetFrameId(n.id) }}>
    {uiMode === 'sketch' ? <><FrameGlyph size={15} aria-hidden/><span className="sr-only">{tr('选择模板')}</span></> : tr('画框尺寸预设')}
  </button> : null
  const units = propertyUnits(s.doc, n.id, parents)
  const authoredFills = editor.authoredDocument.nodes[n.id]?.fills ?? n.fills
  const visibleFills = authoredFills.filter(paint => paint.visible && paint.opacity > 0)
  const opaqueFill = visibleFills.length === 1 && visibleFills[0].kind === 'solid'
    && visibleFills[0].blend === 'normal' && visibleFills[0].opacity === 1
    && /^#[0-9a-f]{6}$/i.test(visibleFills[0].color) ? visibleFills[0] : undefined
  const activeBackdrop = opaqueFill && backdropEffect(n.effects)
  const styleDescription = styleUnitDescription(s.doc, [n.id], parents)
  const angle = liveText !== undefined ? Number(liveText) : figmaRotationDegrees(n.transform),
    position = selectionParentBounds(s.doc, n.id)
  const constraintParent = s.doc.nodes[parents.get(n.id) || '']
  const frameDistance = uiMode === 'sketch' ? sketchFrameDistance(s.doc, n.id, parents) : undefined
  const frameNode = frameDistance ? s.doc.nodes[frameDistance.frameId] : undefined
  const positionOffset = uiMode === 'figma'
    ? figmaPositionOffset(s.doc, n.id, parents)
    : frameDistance ? { x: frameDistance.offsetX, y: frameDistance.offsetY } : { x: 0, y: 0 }
  const constraintFlow = !!constraintParent?.layout && constraintParent.layout.mode !== 'none'
  const directFrameConstraints = !!constraintParent && !constraintParent.graphic
    && (constraintParent.kind === 'frame' || constraintParent.kind === 'section')
    && (!constraintFlow || !!n.sizing?.absolute)
  const showConstraints = directFrameConstraints || (uiMode === 'sketch' && (sketchNestedFramePins(s.doc, n.id, parents) ||
    (constraintParent?.kind === 'group' && canAutoPinChild(constraintParent, n))))
  const updateBounds = (edit: (node: DesignNode) => void) => {
    const source = editor.state.doc
    if (s.frameCrop !== n.id || editableFrameCrop(editor) !== n.id) { update(edit); return }
    editor.updateProperties(ids, (node, draft) => {
      edit(node)
      const { transform, width, height, sizing } = node
      const patches = frameCropPatches(source, node.id, { transform, width, height, sizing })
      for (const id of node.children) if (patches[id]) Object.assign(draft.nodes[id], patches[id])
    }, '裁切画框')
  }
  const resolvePositionInput = (axis: 'x' | 'y') => (text: string, original: number) => {
    const suffix = sketchNumericAnchor(text, axis)
    if (!suffix) return
    const doc = editor.state.doc, layer = doc.nodes[n.id], parents = editor.parentMap(doc)
    const parent = doc.nodes[parents.get(n.id) || '']
    if (parent?.layout && parent.layout.mode !== 'none' && !layer?.sizing?.absolute)
      throw new Error('层叠布局控制该图层的位置')
    const distance = layer && sketchFrameDistance(doc, n.id, parents)
    const frame = distance && doc.nodes[distance.frameId]
    if (!distance || !frame) throw new Error('该图层没有可换算的画框坐标')
    const units = propertyUnits(doc, n.id, parents), box = selectionParentBounds(doc, n.id)
    const scale = axis === 'x' ? units.parentX : units.parentY
    const shift = (axis === 'x' ? distance.offsetX : distance.offsetY) * scale
    const amount = propertyExpression(suffix.expression, original, 'length')
    const edges = axis === 'x' ? ['left', 'right'] as const : ['top', 'bottom'] as const
    const local = suffix.anchor === 0.5
      ? ((axis === 'x' ? frame.width - box.width : frame.height - box.height) * scale) / 2 + amount - shift
      : frameEdgeDisplayLocal(edges[suffix.anchor], amount, box, distance, frame, units.parentX, units.parentY).displayLocal
    return { value: local + shift, commit: () => updateBounds(node => setNodePosition(node, axis, local, doc, units)) }
  }
  const positionFields = <>
    <NumberField historyLabel="X" diagnosticFamily={2} unit="length" label="X" value={(position.x + positionOffset.x) * units.parentX}
      resolveInput={uiMode === 'sketch' ? resolvePositionInput('x') : undefined}
      onChange={v => updateBounds(node => setNodePosition(node, 'x', v - positionOffset.x * units.parentX, editor.state.doc, units))} />
    <NumberField historyLabel="Y" diagnosticFamily={2} unit="length" label="Y" value={(position.y + positionOffset.y) * units.parentY}
      resolveInput={uiMode === 'sketch' ? resolvePositionInput('y') : undefined}
      onChange={v => updateBounds(node => setNodePosition(node, 'y', v - positionOffset.y * units.parentY, editor.state.doc, units))} />
  </>
  const writeFrameEdge = (edge: 'right' | 'bottom', value: number) => updateBounds(node => {
    const doc = editor.state.doc
    const distance = sketchFrameDistance(doc, node.id, parents)
    const frame = distance && doc.nodes[distance.frameId]
    if (!distance || !frame) throw new Error('当前图层没有可写的画框距离')
    const box = selectionParentBounds(doc, node.id, node.transform)
    const { axis, displayLocal } = frameEdgeDisplayLocal(edge, value, box, distance, frame, units.parentX, units.parentY)
    setNodePosition(node, axis, displayLocal, doc, units)
  })
  const frameEdges = frameDistance && frameNode ? sketchFrameEdges(position, frameDistance, frameNode) : undefined
  const vectorPointKinds = ['vector','rectangle','line','ellipse','star','polygon']
  const sketchPoints = sketchStyles && s.tool === 'vector' && ids.length === 1 && vectorPointKinds.includes(n.kind)
  const figmaVectorPoints = !sketchStyles && s.tool === 'vector' && ids.length === 1 && vectorPointKinds.includes(n.kind)
  const booleanParentId = parents.get(n.id)
  const booleanParent = booleanParentId ? s.doc.nodes[booleanParentId] : undefined
  const insideBooleanParent = booleanParent?.booleanOperation ? booleanParent : undefined
  const positionFixedByStack = constraintFlow && !n.sizing?.absolute
  const frameEdgeFields = frameEdges ? <fieldset className="geometry-frame-edges" disabled={positionFixedByStack}>
    <NumberField historyLabel="距画框右边" diagnosticFamily={2} unit="length" label="距画框右边" caption="右"
      value={frameEdges.right * units.parentX} onChange={value => writeFrameEdge('right', value)} />
    <NumberField historyLabel="距画框下边" diagnosticFamily={2} unit="length" label="距画框下边" caption="下"
      value={frameEdges.bottom * units.parentY} onChange={value => writeFrameEdge('bottom', value)} />
  </fieldset> : null
  const angleField = <NumberField historyLabel="旋转 °" diagnosticFamily={2} unit="angle" label={tr("旋转 °")}
    caption="∠" formatValue={formatAngleDegrees} value={angle}
    onChange={v => update(node => rotateNode(node, nodeDegreesForFigmaAngle(v), selectionLocalBounds(editor.state.doc, node.id)))} />
  const dimensionField = (field: 'width' | 'height') => {
    const label = field === 'width' ? 'W' : 'H', value = selectionMetric(n, field, s.doc, units)
    if (uiMode === 'figma' && n.kind === 'text' && n.sizing?.[field] === 'hug') return <CalculatedDimension label={label} value={value} />
    if (n.sizing?.[field] === 'relative' && !n.sizing.absolute &&
        (constraintParent?.layout?.mode === 'horizontal' || constraintParent?.layout?.mode === 'vertical'))
      return <CalculatedDimension label={label} value={value} />
    return <NumberField historyLabel={label} diagnosticFamily={field === 'width' ? 3 : 4} unit="length" label={label}
      value={value} min={0.01}
      resolveInput={uiMode === 'sketch' ? (text, original) => {
        const suffix = sketchNumericAnchor(text, field)
        if (!suffix) return
        if (suffix.anchor && constraintFlow && !n.sizing?.absolute)
          throw new Error('层叠布局控制该图层的位置')
        return { value: propertyExpression(suffix.expression, original, 'length'),
          commit: v => updateBounds(node => resizeNodeDimension(node, field, v, editor.state.doc, undefined, suffix.anchor)) }
      } : undefined}
      onChange={v => updateBounds(node => {
        const pins = uiMode === 'sketch' && constraintParent && canAutoPinChild(constraintParent, node) ? node.constraints : undefined
        resizeNodeDimension(node, field, v, editor.state.doc, undefined, pins)
      })} />
  }
  const proportion = <label className="geometry-proportion" title={tr("锁定宽高比")}>
    <input type="checkbox" aria-label={tr("锁定宽高比")} checked={!!n.constrainProportions}
      onChange={event => update(node => { node.constrainProportions = event.target.checked }, '锁定宽高比')} />
    {sketchStyles ? (n.constrainProportions ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />) : n.constrainProportions ? <Link2 size={14} aria-hidden /> : <Unlink2 size={14} aria-hidden />}
  </label>
  const primitiveShape = n.kind === 'polygon' || n.kind === 'star'
  const primitiveCount = primitiveShape && <NumberField historyLabel="顶点数量" diagnosticFamily={2} unit="number"
    label={uiMode === 'figma' && locale === 'en' ? 'Count' : tr('顶点数量')}
    value={n.points} min={3} max={MAX_SHAPE_POINTS}
    onChange={value => update(node => { node.points = Math.round(value) })} />
  const primitiveRatio = n.kind === 'star' && <NumberField historyLabel="内半径 %" diagnosticFamily={2} unit="percent"
    label={uiMode === 'figma' && locale === 'en' ? 'Ratio' : tr('内半径 %')}
    value={n.innerRadius * 100} min={0} max={100}
    onChange={value => update(node => { node.innerRadius = value / 100 })} />
  const primitiveCorner = primitiveShape && !n.network && <UnitNumberField unitDescription={styleDescription}
    historyLabel="顶点圆角" diagnosticFamily={2} unit="length" unitScale={units.style}
    label={uiMode === 'figma' && locale === 'en' ? 'Corner radius' : tr('顶点圆角')} min={0} value={n.cornerRadius ?? 0}
    onChange={value => update(node => { node.cornerRadius = value })} />
  const dimensions = <>
    <div className="geometry-dimensions">
      {uiMode === 'figma' ? <PropertyVariableSlot editor={editor} nodeId={n.id} path="width" kinds={['number']}
        applyLabel="应用宽度变量" boundPrefix={{ zh: '宽度变量', en: 'Width variable' }} unbindLabel="解除宽度变量"
        searchLabel="搜索宽度变量" filterLabel="宽度变量集合" listLabel="宽度变量" emptyLabel="没有匹配的数值变量">
        {dimensionField('width')}
      </PropertyVariableSlot> : dimensionField('width')}
      {uiMode === 'figma' ? <PropertyVariableSlot editor={editor} nodeId={n.id} path="height" kinds={['number']}
        applyLabel="应用高度变量" boundPrefix={{ zh: '高度变量', en: 'Height variable' }} unbindLabel="解除高度变量"
        searchLabel="搜索高度变量" filterLabel="高度变量集合" listLabel="高度变量" emptyLabel="没有匹配的数值变量">
        {dimensionField('height')}
      </PropertyVariableSlot> : dimensionField('height')}
      {proportion}
      {sketchStyles && <button type="button" title={locale === 'en' ? 'Scale · K' : '缩放 · K'}
        aria-label={locale === 'en' ? 'Scale' : '缩放'}
        disabled={layerLocked || s.busy || editor.interactionActive}
        onClick={() => void dispatchEditorCommand(editor, 'set-tool-scale')}><Maximize size={14}/></button>}
    </div>
    {uiMode === 'figma' && primitiveShape && <div className="geometry-primitive-fields" role="group"
      aria-label={locale === 'en' ? 'Shape' : '形状'}>{primitiveCount}{primitiveRatio}{primitiveCorner}</div>}
    {container(n) && (uiMode !== 'figma' || n.kind === 'frame') && !(uiMode === 'sketch' && (n.layout?.mode === 'horizontal' || n.layout?.mode === 'vertical')) &&
      <label className="check-row geometry-clip">
      <input type="checkbox" checked={n.clip} onChange={event => update(node => { node.clip = event.target.checked })} />
      {tr("裁剪超出内容")}
    </label>}
  </>
  const stackNames = { fills: '填充', strokes: '描边', effects: '效果' }
  const clearStack = (field: StyleField) => {
    if (field === 'effects') onEditBlur?.(null)
    update(node => clearStyleStack(node, field), `移除全部${stackNames[field]}`)
  }
  const stackButton = (field: StyleField, add?: () => void) => {
    const label = tr(`${removeStacks ? '移除全部' : '添加'}${stackNames[field]}`)
    return <button type="button" title={label} aria-label={label}
      disabled={removeStacks && !n[field].length && !n.styleRefs?.[field]}
      onClick={() => removeStacks ? clearStack(field) : add?.()}>
      {removeStacks ? <Minus size={15} /> : <Plus size={15} />}
    </button>
  }
  const visibilityCheckbox = (field: StyleField, i: number) => {
    const property = n[field][i]
    const label = `${tr('启用')} ${tr(stackNames[field])} ${i + 1}`
    return <input type="checkbox" className="sketch-style-check" aria-label={label} title={label}
      checked={property.visible} onChange={event => {
        const visible = event.currentTarget.checked
        if (field === 'effects' && !visible) onEditBlur?.(null)
        update(node => {
          const current = node[field].find(item => item.id === property.id)
          if (!current) return
          current.visible = visible
          if (field === 'fills') clearWholeTextRunColor(node)
        }, '切换可见性')
      }} />
  }
  const listControls = (field: StyleField, i: number, inRow = false) => (
    <div className="mini-actions" onClickCapture={field === 'effects' ? () => onEditBlur?.(null) : undefined}>
      {sketchStyles && !inRow && visibilityCheckbox(field, i)}
      {(sketchStyles || n[field].length > 1) && <><button
        title={tr("上移")}
        disabled={!i}
        onClick={() =>
          update((n) => {
            const a = n[field]
            if (a[i] && a[i - 1]) {
              [a[i - 1], a[i]] = [a[i], a[i - 1]]
              if (field === 'fills') clearWholeTextRunColor(n)
            }
          })
        }
      >
        <ChevronUp size={13} />
      </button>
      <button
        title={tr("下移")}
        disabled={i === n[field].length - 1}
        onClick={() =>
          update((n) => {
            const a = n[field]
            if (a[i + 1]) {
              [a[i + 1], a[i]] = [a[i], a[i + 1]]
              if (field === 'fills') clearWholeTextRunColor(n)
            }
          })
        }
      >
        <ChevronDown size={13} />
      </button>
      </>}
      {!sketchStyles && <button
        title={tr("切换可见性")}
        onClick={() =>
          update((n) => {
            if (n[field][i]) {
              n[field][i].visible = !n[field][i].visible
              if (field === 'fills') clearWholeTextRunColor(n)
            }
          })
        }
      >
        {n[field][i].visible ? <Eye size={13} /> : <EyeOff size={13} />}
      </button>}
      <button
        title={tr("删除")}
        onClick={() =>
          update((n) => {
            if (n[field][i]) {
              n[field].splice(i, 1)
              if (field === 'fills') clearWholeTextRunColor(n)
            }
          })
        }
      >
        {!sketchStyles && uiMode === 'figma' ? <Minus size={14} /> : <Trash2 size={13} />}
      </button>
    </div>
  )
  const backdropFillNotice = (effect: Effect) => effect === activeBackdrop && opaqueFill && <div className="effect-fill-notice">
    <p>{tr('不透明填充遮住了此效果')}</p>
    <SolidFillColorInput
      target={{ kind: 'solid-fill', nodeId: n.id, fillId: opaqueFill.id, fillIndex: authoredFills.indexOf(opaqueFill) }}
      value="100" opacity label={tr('调整填充不透明度')} buttonText={tr('调整填充不透明度')}
    />
  </div>
  const usesSketchRamp = (effect: Effect) => !!(effect.gradientBlur?.sketch || effect.inactiveGradientBlur?.parameters.sketch)
  const nativeBlurSettings = (kind: Effect['kind']) =>
    uiMode === 'figma' ? kind === 'blur' || kind === 'background-blur' : isMotionZoomBlur(kind) || isSketchProgressiveBlur(kind)
  const dormant = uiMode === 'sketch' && dormantVariantSet(s.doc,n)
  const activeComponent = n.component || n.componentSet || n.instance || dormant
  const extraLayerControls = uiMode === 'figma' ? <>
    <VectorBrushPanel editor={editor} node={n} />
    {(n.pathOffset !== undefined || s.tool === 'offset-path') &&
      <NumberField historyLabel="路径偏移距离" diagnosticFamily={2} unit="number" label={tr('路径偏移距离')}
        value={n.pathOffset || 0} min={-10000} max={10000} onChange={value => update(node => { node.pathOffset = value })} />}
    <BoardPanel editor={editor} node={n} />
    <details className="figma-extra-layer-controls" open={!!n.repeat || undefined}>
      <summary>{locale === 'en' ? 'Repeat' : '重复变换'}</summary>
      <RepeatPanel editor={editor} node={n} />
    </details>
  </> : <>
    <VectorBrushPanel editor={editor} node={n} />
    {(n.pathOffset !== undefined || s.tool === 'offset-path') &&
      <NumberField historyLabel="路径偏移距离" diagnosticFamily={2} unit="number" label={tr('路径偏移距离')}
        value={n.pathOffset || 0} min={-10000} max={10000} onChange={value => update(node => { node.pathOffset = value })} />}
    <BoardPanel editor={editor} node={n} />
    <RepeatPanel editor={editor} node={n} />
  </>
  return (
    <>
    <aside className="inspector" data-node-id={n.id} data-node-name={n.name} data-geometry-mode={uiMode} data-sketch-locked={sketchPropertyLock || undefined} aria-label={propertyOwnerLabel(n.name, locale)}>
      <div className={uiMode === 'figma' ? 'panel-tabs property-selection-context' : 'panel-tabs'}>
        {uiMode === 'figma' ? <div className="property-selection-title">
          <h2 title={`${n.name} (${layerKind})`}>{layerKind}</h2>
        </div> : (n.kind === 'group' || n.kind === 'frame' || n.kind === 'section') &&
          !n.component && !n.componentSet && !n.instance && !n.booleanOperation && !dormant ? (
          <select className="sketch-container-type" aria-label={locale === 'en' ? 'Layer type' : '图层类型'}
            disabled={s.busy || editor.interactionActive || !editor.topSelection().length}
            value={n.graphic ? 'graphic' : n.kind}
            onChange={event => {
              const next = event.currentTarget.value
              if (next === 'section' || next === 'frame' || next === 'graphic' || next === 'group')
                void dispatchEditorCommand(editor, `sketch-container-${next}`)
            }}>
            {([['frame', '画框', 'Frame'], ['graphic', '图形', 'Graphic'], ['group', '编组', 'Group'], ['section', '分区', 'Section']] as const)
              .map(([target, zh, en]) => <option key={target} value={target}
                disabled={!canChangeSketchContainer(s.doc, n, constraintParent, target)}>{locale === 'en' ? en : zh}</option>)}
          </select>
        ) : <span>{n.componentSet || dormant ? (locale === 'en' ? 'Variant Set' : '变体集') : n.component ? tr('组件') : n.instance ? tr('实例') : layerKind}</span>}
        <div className="property-context-actions">
          {uiMode === 'figma' && <>
            <button
              type="button"
              data-testid="figma-quick-create-component"
              disabled={s.busy || editor.interactionActive || !!n.component || !!n.componentSet || !!n.instanceOrigin || layerLocked}
              aria-label={tr('创建组件')}
              title={tr('创建组件')}
              onClick={() => void dispatchEditorCommand(editor, 'create-component')}
            >
              <span aria-hidden="true">◇</span>
            </button>
            <button
              type="button"
              data-testid="figma-quick-mask"
              aria-pressed={!!n.mask}
              disabled={s.busy || editor.interactionActive || !!n.instanceOrigin || layerLocked || (!n.visible && !n.mask)}
              aria-label={tr(n.mask ? '移除蒙版' : '用作蒙版')}
              title={tr(n.mask ? '移除蒙版' : '用作蒙版')}
              onClick={() => void dispatchEditorCommand(editor, 'mask-selection')}
            >
              <span aria-hidden="true">◐</span>
            </button>
            <PropertyVariableSlot editor={editor} nodeId={n.id} path="visible" kinds={['boolean']} preserveField
              applyLabel="应用可见性变量" boundPrefix={{ zh: '可见性变量', en: 'Visibility variable' }} unbindLabel="解除可见性变量"
              searchLabel="搜索布尔变量" filterLabel="布尔变量集合" listLabel="布尔变量" emptyLabel="没有匹配的布尔变量">
              <button type="button" disabled={s.busy || editor.interactionActive}
                aria-label={tr(n.visible ? '隐藏所选图层' : '显示所选图层')} title={tr(n.visible ? '隐藏所选图层' : '显示所选图层')}
                onClick={() => void dispatchEditorCommand(editor, n.visible ? 'hide-selection' : 'show-selection')}>
                {n.visible ? <Eye size={15} /> : <EyeOff size={15} />}
              </button>
            </PropertyVariableSlot>
          </>}
          <button type="button" aria-label={tr("更多图层操作")} onClick={event => {
            const box = event.currentTarget.getBoundingClientRect()
            setContext(event.detail ? { x: event.clientX, y: event.clientY } : { x: box.right, y: box.bottom })
          }}>⋯</button>
        </div>
      </div>
      <fieldset className="inspector-edit-scope" disabled={sketchPropertyLock} data-testid="inspector-edit-scope">
      {sketchStyles && !sketchPoints && <div className="sketch-inspector-alignment"><AlignmentControls editor={editor} compact /></div>}
      <div className="inspector-scroll">
        {activeComponent && <ComponentPanel editor={editor} node={n} ids={ids} />}
        {insideBooleanParent && (
          <div className="boolean-parent-banner" data-testid="boolean-parent-banner" data-parent-id={insideBooleanParent.id}>
            <span>{locale === 'en' ? `Operand of ${insideBooleanParent.name}` : `布尔组合「${insideBooleanParent.name}」的子层`}</span>
            <button type="button" onClick={() => editor.select([insideBooleanParent.id])}>
              {locale === 'en' ? 'Select Boolean' : '返回布尔组'}
            </button>
          </div>
        )}
        {styleDescription && <p role="note" className="property-unit-notice">{tr('＊ 最大缩放系数换算。')}{tr(styleDescription)}</p>}
        {uiMode === 'figma' && s.tool === 'vector' && <FigmaVectorPointControls editor={editor} node={n} styleScale={units.style} />}
        {sketchPoints ? <SketchPointControls editor={editor} node={n} /> : <>
        <section className="geometry-position-section" data-property-section="position">
          {sketchStyles ? <div className="sketch-position-fields">
            <fieldset className="geometry-position" disabled={positionFixedByStack}>{positionFields}</fieldset>
            {frameEdgeFields}
            {n.kind !== 'section' && <div className="geometry-rotation">{angleField}
              <div className="geometry-actions"><FlipControls editor={editor} /></div>
            </div>}
          </div> : <>
            <h3>{tr("位置")}</h3>
            <AlignmentControls editor={editor} compact />
            <fieldset className="geometry-position" disabled={positionFixedByStack}>{positionFields}</fieldset>
            <div className="geometry-rotation">
              {angleField}
              <div className="geometry-actions">
                <button type="button" aria-label={tr("顺时针旋转 90°")} title={tr("顺时针旋转 90°")}
                  disabled={s.busy || editor.interactionActive || layerLocked}
                  onClick={() => update(node => rotateNode(node, figmaRotationDegrees(node.transform) + 90,
                    selectionLocalBounds(editor.state.doc, node.id)), '旋转 90°')}><RotateCw size={15} />
                    {figmaPropertyLabels && <span className="property-control-caption" aria-hidden="true">{tr("顺时针旋转 90°")}</span>}
                  </button>
                <FlipControls editor={editor} />
              </div>
            </div>
          </>}
          {(showConstraints || (sketchStyles && n.kind !== 'section')) && (uiMode === 'sketch' ? <SketchPinControls key={`${editor.sessionGeneration}:${n.id}`}
            editor={editor} node={n}
            disabled={!showConstraints || s.busy || editor.interactionActive || !constraintParent || !canAutoPinChild(constraintParent, n)} />
          : (() => {
            const hAnchor = n.constraints?.horizontal || 'start'
            const vAnchor = n.constraints?.vertical || 'start'
            const hText = tr({ start: '左侧', center: '居中', end: '右侧', stretch: '左右拉伸', scale: '比例缩放' }[hAnchor])
            const vText = tr({ start: '顶部', center: '居中', end: '底部', stretch: '上下拉伸', scale: '比例缩放' }[vAnchor])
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
                      const current = n.constraints?.[axis] || 'start'
                      return <button key={edge} type="button" className={`constraint-edge edge-${edge}`} aria-label={label}
                        aria-pressed={current === anchor || current === 'stretch'}
                        title={tr('按住 Shift 同时约束对边')}
                        onClick={event => update(node => {
                          node.constraints = { horizontal: 'start', vertical: 'start', ...node.constraints, [axis]: nextConstraint(node.constraints?.[axis] || 'start', anchor, event.shiftKey) }
                        }, '修改约束')} />
                    })}
                    <button type="button" className="constraint-edge edge-center" aria-label={tr('居中')}
                      aria-pressed={(n.constraints?.horizontal || 'start') === 'center' && (n.constraints?.vertical || 'start') === 'center'}
                      onClick={() => update(node => {
                        node.constraints = { horizontal: 'center', vertical: 'center', ...node.constraints }
                        node.constraints.horizontal = 'center'
                        node.constraints.vertical = 'center'
                      }, '修改约束')} />
                  </div>
                  <div className="figma-constraints-selects">
                    {(['horizontal', 'vertical'] as const).map((axis, idx) => (
                      <select
                        key={axis}
                        aria-label={tr(idx ? '垂直约束' : '水平约束')}
                        value={n.constraints?.[axis] || 'start'}
                        onChange={(e) => update(node => {
                          node.constraints = {
                            horizontal: 'start',
                            vertical: 'start',
                            ...node.constraints,
                            [axis]: e.target.value as NonNullable<DesignNode['constraints']>['horizontal'],
                          }
                        }, '修改约束')}
                      >
                        <option value="start">{idx ? tr("顶部") : tr("左侧")}</option>
                        <option value="center">{tr("居中")}</option>
                        <option value="end">{idx ? tr("底部") : tr("右侧")}</option>
                        <option value="stretch">{idx ? tr("上下拉伸") : tr("左右拉伸")}</option>
                        <option value="scale">{tr("比例缩放")}</option>
                      </select>
                    ))}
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
                title={tr('调整尺寸以适应内容') + (sketchStyles ? ' ' + shortcutLabel('fit-frame-content', { profile: shortcutProfile, platform: shortcutPlatform(), desktop: !!desktopBridge() }) : '')}
                disabled={layerLocked || !canFitFrameContents(s.doc, n, sketchStyles)}
                onClick={() => void dispatchEditorCommand(editor, 'fit-frame-content')}><Minimize2 size={15} /></button>}
              {n.kind !== 'slice' && !n.graphic && <button type="button" aria-label={autoLayoutLabel} title={autoLayoutLabel}
                disabled={layerLocked || s.busy || editor.interactionActive} onClick={() => void dispatchEditorCommand(editor,
                  hasAutoLayout ? 'remove-auto-layout' : 'auto-layout')}>
                {hasAutoLayout ? <Minus size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
              </button>}
            </span>
          </h3>
          {sketchStyles && dimensions}
          {sketchStyles && n.kind === 'text' && !constraintParent?.graphic && <TextSizingControls editor={editor} nodes={[n]} sketch />}
          {uiMode === 'figma' && framePresetButton}
          {n.kind==='slice' && uiMode === 'figma' && dimensions}
          {n.kind === 'ellipse' && !n.network && (
            <div className="field-grid">
              <NumberField historyLabel="圆弧起始 °" diagnosticFamily={2} unit="angle" label={tr("圆弧起始 °")} value={(n.arc?.startAngle ?? 0) * 180 / Math.PI}
                onChange={v => update(n => { n.arc = { sweepAngle: Math.PI * 2, innerRadius: 0, ...n.arc, startAngle: v * Math.PI / 180 } })} />
              <NumberField historyLabel="圆弧扫过 °" diagnosticFamily={2} unit="angle" label={tr("圆弧扫过 °")} value={(n.arc?.sweepAngle ?? Math.PI * 2) * 180 / Math.PI} min={-360} max={360}
                onChange={v => update(n => { n.arc = { startAngle: 0, innerRadius: 0, ...n.arc, sweepAngle: v * Math.PI / 180 } })} />
              <NumberField historyLabel="圆环内径 %" diagnosticFamily={2} unit="percent" label={tr("圆环内径 %")} value={(n.arc?.innerRadius ?? 0) * 100} min={0} max={100}
                onChange={v => update(n => { n.arc = { startAngle: 0, sweepAngle: Math.PI * 2, ...n.arc, innerRadius: v / 100 } })} />
            </div>
          )}
          {uiMode === 'sketch' && primitiveCorner}
          {n.kind!=='slice' && <LayoutPanel editor={editor} node={n} ids={ids} uiMode={uiMode} embedded geometry={uiMode === 'figma' ? <>
            {dimensions}
            {n.kind === 'text' && !constraintParent?.graphic && <TextSizingControls editor={editor} nodes={[n]} />}
          </> : undefined} />}
        </section>
        </>}
        {n.kind!=='slice' && <section data-property-section="appearance">
          <h3>{sketchStyles ? (locale === 'en' ? 'Style' : '样式') : tr("外观")}</h3>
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
            const blendControl = (
              <label className="labeled-select">{tr("混合模式")}<select
                  aria-label={tr("混合模式")}
                  value={n.blend}
                  onChange={(e) =>
                    update((n) => {
                      n.blend = e.target.value as NodeBlend
                    })
                  }
                >
                  <option value="pass-through">{blendModeLabel('pass-through', locale)}</option>
                  {blends.map((b) => (
                    <option key={b} value={b}>{blendModeLabel(b, locale)}</option>
                  ))}
                </select>
              </label>
            )
            const hasCorners = ['rectangle', 'frame', 'section'].includes(n.kind)
            if (uiMode === 'figma' && hasCorners) {
              const showMore = (n.blend !== 'pass-through' && n.blend !== 'normal') || n.smoothing > 0
              return <>
                <CornerRadiusFields editor={editor} nodeId={n.id} radii={n.radii} tr={tr} update={update} unitDescription={styleDescription} unitScale={units.style} leadingField={opacityControl} />
                <details className="layout-options figma-appearance-more" open={showMore || undefined}>
                  <summary>{locale === 'en' ? 'Blend & corner smoothing' : '混合模式与圆角平滑'}</summary>
                  {blendControl}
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
                </details>
              </>
            }
            if (uiMode === 'figma') {
              return <>
                <div className="field-grid figma-appearance-pair">
                  {opacityControl}
                  <select
                    aria-label={tr("混合模式")}
                    value={n.blend}
                    onChange={(e) =>
                      update((n) => {
                        n.blend = e.target.value as NodeBlend
                      })
                    }
                  >
                    <option value="pass-through">{blendModeLabel('pass-through', locale)}</option>
                    {blends.map((b) => (
                      <option key={b} value={b}>{blendModeLabel(b, locale)}</option>
                    ))}
                  </select>
                </div>
                {n.kind === 'vector' && n.vectorGeometry?.cornerSource &&
                  <VectorCornerFields key={n.id} geometry={n.vectorGeometry} styleScale={units.style}
                    styleDescription={styleDescription} update={update}/>}
              </>
            }
            return <>
              <div className="sketch-style-mix">{blendControl}
                <div className="sketch-appearance-opacity">{opacityControl}</div>
              </div>
              {hasCorners && <SketchCornerControls key={n.id} node={n} update={update}
                unitDescription={styleDescription} unitScale={units.style} />}
              {n.kind === 'vector' && n.vectorGeometry?.cornerSource &&
                <VectorCornerFields key={n.id} geometry={n.vectorGeometry} styleScale={units.style}
                  styleDescription={styleDescription} update={update}/>}
              {primitiveCount}{primitiveRatio}
            </>
          })()}
        </section>}
        {n.kind === 'text' && (
            <section data-property-section="typography">
              <h3>{tr(uiMode === 'sketch' ? '字符' : '排版')}{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="textStyle" />}</h3>
              {uiMode === 'figma' ? <>
                <FigmaLinkedStyleBadge editor={editor} node={n} field="textStyle" />
                <PropertyVariableSlot editor={editor} nodeId={n.id} path="text" kinds={['string', 'number']} preserveField
                  applyLabel="应用文字变量" boundPrefix={{ zh: '文字变量', en: 'Text variable' }} unbindLabel="解除文字变量"
                  searchLabel="搜索文字变量" filterLabel="文字变量集合" listLabel="文字变量" emptyLabel="没有匹配的文字变量" />
              </> : <TextInput key={`${editor.sessionGeneration}:${n.id}`} node={n} editor={editor} />}
              {n.textPath&&<><NumberField historyLabel="沿路径偏移" diagnosticFamily={2} unit="number" label={tr("沿路径偏移")} value={n.textPath.offset} onChange={v=>update(n=>{n.textPath!.offset=v})}/><NumberField historyLabel="路径基线偏移" diagnosticFamily={2} unit="number" label={tr("路径基线偏移")} value={n.textPath.normal} onChange={v=>update(n=>{n.textPath!.normal=v})}/><label><input type="checkbox" checked={n.textPath.reverse} onChange={e=>update(n=>{n.textPath!.reverse=e.target.checked})}/>{tr("反向路径")}</label></>}
              {(() => {
                const rawFontSizeControl = (
                  <UnitNumberField unitDescription={styleDescription} historyLabel="字号" diagnosticFamily={2} unit="length" unitScale={units.style}
                    label={tr("字号")}
                    caption={uiMode === 'figma' ? (locale === 'en' ? 'Sz' : '字号') : undefined}
                    value={n.fontSize}
                    min={1}
                    max={1024}
                    onChange={(v) =>
                      update((n) => {
                        setWholeTextFontSize(n, v)
                      })
                    }
                  />
                )
                const fontSizeControl = uiMode === 'figma' ? (
                  <PropertyVariableSlot editor={editor} nodeId={n.id} path="fontSize" kinds={['number']}
                    applyLabel="应用字号变量" boundPrefix={{ zh: '字号变量', en: 'Font size variable' }} unbindLabel="解除字号变量"
                    searchLabel="搜索字号变量" filterLabel="字号变量集合" listLabel="字号变量" emptyLabel="没有匹配的数值变量">
                    {rawFontSizeControl}
                  </PropertyVariableSlot>
                ) : rawFontSizeControl
                return uiMode === 'figma' ? (
                  <TextStylePanel editor={editor} node={n} ids={ids} fontSizeField={fontSizeControl} />
                ) : (
                  <>
                    <TextStylePanel editor={editor} node={n} ids={ids} />
                    {fontSizeControl}
                  </>
                )
              })()}
            </section>
        )}
        {n.mask && (
          <label>{tr("蒙版类型")}<select
              aria-label={tr("蒙版类型")}
              value={n.maskType || 'alpha'}
              onChange={e => {
                const mode = e.currentTarget.value as NonNullable<DesignNode['maskType']>
                update((target, doc) => setMaskMode(doc, target, mode, uiMode === 'sketch'))
              }}
            >
              <option value="alpha">Alpha</option>
              <option value={uiMode === 'sketch' ? (n.maskType === 'outline' ? 'outline' : 'shape') : (n.maskType === 'shape' ? 'shape' : 'outline')}>{tr("轮廓")}</option>
              {(uiMode !== 'sketch' || n.maskType === 'luminance') && (
                <option value="luminance">{tr("亮度")}</option>
              )}
            </select>
          </label>
        )}
        {n.booleanOperation && (
          <section className="boolean-section" data-testid="boolean-inspector-section" data-boolean-operation={n.booleanOperation}>
            <h3>{tr("可编辑布尔组合")}</h3>
            <div className="boolean-op-strip" role="group" aria-label={locale === 'en' ? 'Boolean operation' : '布尔运算'}>
              {(['union', 'subtract', 'intersect', 'exclude'] as const).map(op => (
                <button
                  key={op}
                  type="button"
                  data-boolean-op={op}
                  aria-pressed={n.booleanOperation === op}
                  disabled={s.busy || editor.interactionActive || n.locked}
                  onClick={() => {
                    if (n.booleanOperation === op) return
                    update(target => { target.booleanOperation = op }, '切换布尔运算')
                  }}
                >
                  {booleanOperationLabel(op, locale)}
                </button>
              ))}
            </div>
            <select
              aria-label={tr("布尔运算")}
              value={n.booleanOperation}
              onChange={(e) =>
                update((n) => {
                  n.booleanOperation = e.target.value as typeof n.booleanOperation
                })
              }
            >
              <option value="compoundNonzero">{tr("复合路径（非零绕组）")}</option>
              <option value="compoundEvenodd">{tr("复合路径（奇偶规则）")}</option>
              {['union', 'subtract', 'intersect', 'exclude'].map((op) => (
                <option key={op} value={op}>{booleanOperationLabel(op, locale)}</option>
              ))}
            </select>
            {n.children.length > 0 && (
              <div className="boolean-children-list" data-testid="boolean-children-list">
                <span className="boolean-children-label">{locale === 'en' ? `Operands (${n.children.length})` : `可逆子层 (${n.children.length})`}</span>
                <div className="boolean-children-chips">
                  {n.children.map((childId, index) => {
                    const child = s.doc.nodes[childId]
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
              <button type="button" onClick={() => editor.ungroup()}>{tr("释放原图形")}</button>
              <button type="button" data-testid="boolean-flatten" disabled={s.busy || editor.interactionActive || n.locked}
                onClick={() => void dispatchEditorCommand(editor, 'flatten')}>
                {locale === 'en' ? 'Flatten' : '展平为矢量'}
              </button>
            </div>
          </section>
        )}
        {n.kind!=='slice' && <>
        {!n.spatial?.preserve3d && <section data-property-section="fill">
          <h3>{tr("填充")}<span className="inspector-heading-actions">{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="fills" />}{stackButton('fills', () => update(node => {
            if (node.fills.length < 16) {
              node.fills.push(paint(sketchStyles && !node.fills.length &&
                (node.kind === 'frame' || node.kind === 'section') ? '#ffffff' : undefined))
              clearWholeTextRunColor(node)
            }
          }, '添加填充'))}</span></h3>
          {uiMode === 'figma' && <FigmaLinkedStyleBadge editor={editor} node={n} field="fills" />}
          {n.fills.map((p, i) => (
            <StylePropertyRow key={p.id} sketch={sketchStyles} figmaFlat={uiMode === 'figma'} label={`${tr('填充')}${i + 1}`}
              check={sketchStyles && visibilityCheckbox('fills', i)} actions={listControls('fills', i, true)}>
              <PaintEditor
                nodeId={n.id}
                maxImagePixels={s.doc.colorManagement ? 8_388_608 : 16_777_216}
                value={p}
                target={p.kind === 'solid' ? { kind: 'solid-fill', nodeId: n.id, fillId: p.id, fillIndex: i } : undefined}
                onChange={(p) =>
                  update((n, document) => {
                    if (n.fills[i]) {
                      if (p.video && document.schemaVersion < 34) document.schemaVersion = 34
                      n.fills[i] = { ...p, id: n.fills[i].id }
                      clearWholeTextRunColor(n)
                    }
                  }, '修改填充')
                }
              />
            </StylePropertyRow>
          ))}
          {!n.fills.length && uiMode !== 'figma' && <p className="muted">{tr("无填充")}</p>}
        </section>}
        <section data-property-section="stroke">
          <h3>{tr(uiMode === 'sketch' ? '边框' : '描边')}<span className="inspector-heading-actions">{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="strokes" />}{stackButton('strokes', () => update(node => {
            if (node.strokes.length < 16) node.strokes.push(stroke())
          }, '添加描边'))}</span></h3>
          {uiMode === 'figma' && <FigmaLinkedStyleBadge editor={editor} node={n} field="strokes" />}
          {n.strokes.map((st, i) => {
            const rawWeightField = (
              <UnitNumberField unitDescription={styleDescription} historyLabel="粗细" diagnosticFamily={2} unit="number" unitScale={units.style}
                label={tr("粗细")}
                caption={uiMode === 'figma' ? '≡' : undefined}
                value={st.width}
                min={0}
                max={10000}
                onChange={(v) =>
                  update((n) => {
                    if (uiMode === 'sketch') setSketchBorderWidth(n, i, v)
                    else if (n.strokes[i]) {
                      n.strokes[i].width = v
                      if (i === 0) syncSingleSideStrokeWeight(n, v)
                    }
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
            const alignSelect = (
              <select
                aria-label={tr("描边位置")}
                value={st.align}
                onChange={(e) =>
                  update((n) => {
                    if (n.strokes[i]) n.strokes[i].align = e.target.value as Stroke['align']
                  })
                }
              >
                <option value="center">{tr("居中")}</option>
                <option value="inside">{tr("内部")}</option>
                <option value="outside">{tr("外部")}</option>
              </select>
            )
            const advancedStrokeBody = <>
              <div className="field-grid">
                <select
                  aria-label={tr("端点")}
                  value={st.cap}
                  onChange={(e) =>
                    update((n) => {
                      if (n.strokes[i]) n.strokes[i].cap = e.target.value as Stroke['cap']
                    })
                  }
                >
                  <option value="butt">{tr("平头")}</option>
                  <option value="round">{tr("圆头")}</option>
                  <option value="square">{tr("方头")}</option>
                </select>
                <select
                  aria-label={tr("连接")}
                  value={st.join}
                  onChange={(e) =>
                    update((n) => {
                      if (n.strokes[i]) n.strokes[i].join = e.target.value as Stroke['join']
                    })
                  }
                >
                  <option value="round">{locale === 'en' ? 'Round' : '圆角'}</option>
                  <option value="miter">{tr("尖角")}</option>
                  <option value="bevel">{tr("斜角")}</option>
                </select>
                {st.join === 'miter' && (
                  <label className="number-field">
                    <span className="number-scrub" aria-hidden="true">{locale === 'en' ? 'Miter' : '尖角'}</span>
                    <DraftInput
                      aria-label={locale === 'en' ? 'Miter limit' : '尖角限制'}
                      placeholder={locale === 'en' ? 'Miter limit' : '尖角限制'}
                      inputMode="decimal"
                      value={String(st.miterLimit ?? 4)}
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
                )}
              </div>
              {['line', 'vector'].includes(n.kind) && <div className="field-grid">
                {(['startMarker', 'endMarker'] as const).map(field => <label key={field}>
                  {field === 'startMarker' ? tr("起点") : tr("终点")}
                  <select aria-label={tr(field === 'startMarker' ? '起点箭头' : '终点箭头')} value={st[field] ?? 'none'}
                    onChange={event => update(n => { if (n.strokes[i]) n.strokes[i][field] = event.target.value as NonNullable<Stroke[typeof field]> })}>
                    {([['none','无'],['arrow','线条箭头'],['triangle','实心三角'],['circle','实心圆'],['diamond','实心菱形'],['square','实心方形'],['bar','垂线']] as const).map(([value,label]) => <option key={value} value={value}>{tr(label)}</option>)}
                  </select>
                </label>)}
              </div>}
              {styleDescription && <small title={tr(styleDescription)}>{tr('虚线：最大缩放系数换算')}</small>}
              <DraftInput aria-description={styleDescription} title={styleDescription} aria-label={tr("虚线")} placeholder={tr("虚线，如 8 4")} value={dashInUnits(st.dash, units.style)}
                validate={value => { try { dashInUnits(value, 1 / units.style); return true } catch { return false } }}
                onCommit={(value) => update((n) => { if (n.strokes[i]) n.strokes[i].dash = dashInUnits(value, 1 / units.style) })} />
              <label className="check-row">
                <input type="checkbox" aria-label={tr("在拐角居中")} checked={!!st.centerDashes}
                  onChange={event => update(n => { if (n.strokes[i]) n.strokes[i].centerDashes = event.target.checked }, '在拐角居中')} />
                {tr("在拐角居中")}
              </label>
              <StrokeProfilePanel n={n} index={i} editor={editor} update={update} />
              <UnitNumberField unitDescription={styleDescription} historyLabel="虚线偏移" diagnosticFamily={2} unit="number" unitScale={units.style}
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
              const hasAdvancedStroke = st.join === 'miter' || !!(st.dash && st.dash.length) || !!(st.widthProfile && st.widthProfile.length) || !!n.strokeWeights
              return (
                <div key={st.id} className="property-card figma-stroke-block">
                  <div className="figma-paint-item">
                    <PaintEditor
                      channel="stroke"
                      maxImagePixels={s.doc.colorManagement ? 8_388_608 : 16_777_216}
                      value={st.paint}
                      target={st.paint.kind === 'solid' ? { kind: 'solid-stroke', nodeId: n.id, strokeId: st.id, strokeIndex: i } : undefined}
                      onChange={(p) =>
                        update((n) => {
                          if (n.strokes[i]) n.strokes[i].paint = p
                        })
                      }
                    />
                    <div className="figma-paint-row-actions">{listControls('strokes', i, true)}</div>
                  </div>
                  <div className="field-grid figma-stroke-primary-grid">
                    {alignSelect}
                    {weightField}
                  </div>
                  <details className="layout-options figma-stroke-advanced" open={hasAdvancedStroke || undefined}>
                    <summary>{locale === 'en' ? 'Advanced stroke' : '高级描边选项'}</summary>
                    <div className="figma-stroke-advanced-body">{advancedStrokeBody}</div>
                  </details>
                </div>
              )
            }
            return (
              <StylePropertyRow key={st.id} sketch={sketchStyles} label={`${tr('描边')}${i + 1}`}
                check={sketchStyles && visibilityCheckbox('strokes', i)} actions={listControls('strokes', i, true)}>
                <PaintEditor
                  channel="stroke"
                  maxImagePixels={s.doc.colorManagement ? 8_388_608 : 16_777_216}
                  value={st.paint}
                  target={st.paint.kind === 'solid' ? { kind: 'solid-stroke', nodeId: n.id, strokeId: st.id, strokeIndex: i } : undefined}
                  onChange={(p) =>
                    update((n) => {
                      if (n.strokes[i]) n.strokes[i].paint = p
                    })
                  }
                />
                <SketchBorderControls key={n.id} nodes={[n]} index={i} update={update} scale={() => units.style}
                  widthField={weightField} positionField={alignSelect} description={styleDescription} />
                {advancedStrokeBody}
              </StylePropertyRow>
            )
          })}
        </section>
        {(sketchStyles as boolean) ? <SketchStyleSections editor={editor} node={n} doc={s.doc} update={update}
          removeStacks={removeStacks} units={units} styleDescription={styleDescription}
          blurEffectIndex={blurEffectIndex} blurStopIndex={blurStopIndex} onSelectBlurStop={onSelectBlurStop}
          onEditBlur={onEditBlur} blurReadout={blurReadout} backdropFillNotice={backdropFillNotice}
          glassToOpen={glassToOpen} setGlassToOpen={setGlassToOpen}
          blurToOpen={blurToOpen} setBlurToOpen={setBlurToOpen} /> : <section data-property-section="effects">
          <h3>{tr("效果")}<span className="inspector-heading-actions">{uiMode === 'figma' && <FigmaSharedStylePicker editor={editor} node={n} field="effects" />}{removeStacks ? stackButton('effects') : <select
              className={uiMode === 'figma' ? 'figma-effects-add-select' : undefined}
              aria-label={tr("添加效果")}
              title={tr("添加效果")}
              value=""
              onChange={(e) => {
                const choice = e.currentTarget.value
                if (choice === 'pose' || choice === 'perspective') {
                  if (allowSpatial && addSpatialEffect(editor, n.id, choice)) setSpatialOpen(choice)
                  return
                }
                const kind = choice as Effect['kind'] | ''
                if (!kind || n.effects.length >= 16) return
                if (uiMode === 'sketch' && !canAddSketchEffect(kind, n.effects)) return
                const added = kind === 'glass' ? createGlassEffect(uiMode) : effect(kind)
                if (uiMode === 'sketch' && kind === 'background-blur') added.sketchBackdrop = true
                if (nativeBlurSettings(kind)) added.radius = uiMode === 'figma' ? 4 : 10
                update(target => {
                  if (target.effects.length >= 16 || uiMode === 'sketch' && !canAddSketchEffect(kind, target.effects)) return
                  if (added.glass) prepareGlassFill(target, uiMode)
                  target.effects.push(added)
                }, '添加效果')
                if (added.glass) setGlassToOpen(added.id)
                else if (nativeBlurSettings(kind)) setBlurToOpen(added.id)
              }}
            >
              <option value="">{uiMode === 'figma' ? '＋' : tr("＋ 添加")}</option>
              {(Object.keys(effects) as Effect['kind'][]).filter(kind =>
                uiMode !== 'sketch' || kind !== 'blur' && kind !== 'zoom-blur').map(kind => (
                <option key={kind} value={kind} disabled={uiMode === 'sketch' && !canAddSketchEffect(kind, n.effects)}>
                  {tr(uiMode === 'sketch' && kind === 'motion-blur' ? '运动和缩放模糊' :
                    uiMode === 'sketch' && kind === 'gaussian-blur' ? effects.blur : effects[kind])}
                </option>
              ))}
              {allowSpatial && <>
                <option value="pose" disabled={!!n.spatial?.pose || ['slice', 'section'].includes(n.kind)}>{locale === 'en' ? '3D transform' : '3D 变换'}</option>
                <option value="perspective" disabled={!!n.spatial?.perspective || n.kind !== 'frame' || !!n.graphic}>{locale === 'en' ? 'Perspective' : '透视'}</option>
              </>}
            </select>}</span>
          </h3>
          {uiMode === 'figma' && <FigmaLinkedStyleBadge editor={editor} node={n} field="effects" />}
          {n.effects.map((fx, i) => nativeBlurSettings(fx.kind) || usesSketchRamp(fx) ?
            <BlurEffectPanel key={`${uiMode}:${fx.id}`} effect={fx} layer={n}
              label={uiMode === 'sketch' && isMotionZoomBlur(fx.kind) ? '运动和缩放模糊' :
                uiMode === 'sketch' && fx.kind === 'gaussian-blur' ? effects.blur : effects[fx.kind]}
              sketchModes={usesSketchRamp(fx) || uiMode === 'sketch' && isSketchProgressiveBlur(fx.kind)}
              blurStopIndex={blurEffectIndex === i ? blurStopIndex : undefined}
              onSelectBlurStop={blurEffectIndex === i ? onSelectBlurStop : undefined}
              styleScale={units.style} coordinateScale={[units.x, units.y]} styleDescription={styleDescription}
              openOnCreate={fx.id === blurToOpen} onOpened={() => setBlurToOpen(null)}
              readout={blurReadout?.effectId === fx.id ? blurReadout : undefined}
              onEdit={onEditBlur && (enable => onEditBlur(enable ? i : null))}
              onChange={(label, apply) => update((node, document) => {
                const current = node.effects.find(effect => effect.id === fx.id)
                if (!current) return
                apply(current)
                if ((current.gradientBlur || current.inactiveGradientBlur) && document.schemaVersion < 9) document.schemaVersion = 9
                if (current.colorControls && document.schemaVersion < 17) document.schemaVersion = 17
                if ((current.kind === 'gaussian-blur' || current.kind === 'motion-blur') && document.schemaVersion < 18) document.schemaVersion = 18
                if (current.kind === 'zoom-blur' && document.schemaVersion < 19) document.schemaVersion = 19
              }, label)}
              actions={listControls('effects', i)} fillNotice={backdropFillNotice(fx)} /> :
            <StylePropertyRow key={fx.id} sketch={sketchStyles} label={tr(effects[fx.kind])} effect
              check={sketchStyles && visibilityCheckbox('effects', i)} actions={listControls('effects', i, true)}
              extra={fx.glass && <GlassEffectPanel effect={fx} mode={uiMode} styleScale={units.style}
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
                    ['color-controls','zoom-blur'].includes(fx.kind) ? false : fx.glass || fx.texture
                      ? k === 'radius'
                      : ['shadow', 'inner-shadow'].includes(fx.kind)
                        ? k !== 'amount'
                        : ['blur', 'gaussian-blur', 'motion-blur', 'background-blur'].includes(fx.kind)
                          ? k === 'radius'
                          : ['noise', 'texture'].includes(fx.kind)
                            ? ['amount', 'opacity'].includes(k)
                            : ['radius', 'amount', 'opacity'].includes(k),
                  )
                  .map((key) => (
                    <UnitNumberField unitDescription={['radius', 'x', 'y', 'spread'].includes(key) || (key === 'amount' && fx.kind !== 'noise') ? styleDescription : undefined} historyLabel={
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
                      } unit={key === 'opacity' ? 'percent' : key === 'radius' && fx.texture ? 'length' : 'number'} diagnosticFamily={2} unitScale={['radius', 'x', 'y', 'spread'].includes(key) || (key === 'amount' && fx.kind !== 'noise') ? units.style : 1}
                      key={key}
                      label={
                        tr({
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
                      }
                      caption={uiMode === 'figma' ? ({
                        radius: locale === 'en' ? 'Blur' : '模糊',
                        x: 'X',
                        y: 'Y',
                        spread: locale === 'en' ? 'Sprd' : '扩展',
                        opacity: '◐',
                        amount: locale === 'en' ? 'Amt' : '强度',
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
                  ))}
              </div>}
              {fx.kind === 'noise' && (() => {
                const noise = fx.noise ?? { mode: 'monotone' as const, density: fx.amount || 0.5, noiseSize: [4, 4] as [number, number], seed: 1 }
                const patchNoise = (mutate: (target: NonNullable<Effect['noise']>) => void, label: string) =>
                  update(node => {
                    const current = node.effects[i]
                    if (!current) return
                    current.noise = { ...noise, ...(current.noise ?? {}), noiseSize: [...(current.noise?.noiseSize ?? noise.noiseSize)] as [number, number] }
                    mutate(current.noise)
                  }, label)
                return (
                  <div className="noise-effect-controls" data-testid="noise-effect-controls">
                    <label className="labeled-select">
                      <span>{locale === 'en' ? 'Noise type' : '噪点模式'}</span>
                      <select
                        aria-label={locale === 'en' ? 'Noise type' : '噪点模式'}
                        value={noise.mode}
                        onChange={event => {
                          const mode = event.currentTarget.value as 'monotone' | 'duotone' | 'multitone'
                          patchNoise(t => {
                            t.mode = mode
                            if (mode === 'duotone' && !t.secondaryColor) t.secondaryColor = '#ffffff'
                          }, '修改噪点模式')
                        }}
                      >
                        <option value="monotone">{locale === 'en' ? 'Mono' : '单色 (Mono)'}</option>
                        <option value="duotone">{locale === 'en' ? 'Duo' : '双色 (Duo)'}</option>
                        <option value="multitone">{locale === 'en' ? 'Multi' : '多色 (Multi)'}</option>
                      </select>
                    </label>
                    <div className="field-grid effect-fields">
                      <NumberField
                        historyLabel="噪点密度"
                        unit="percent"
                        diagnosticFamily={2}
                        label={locale === 'en' ? 'Density %' : '密度 %'}
                        value={noise.density * 100}
                        min={0}
                        max={100}
                        step={1}
                        onChange={value => patchNoise(t => { t.density = Math.max(0, Math.min(1, value / 100)) }, '修改噪点密度')}
                      />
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
                      <UnitNumberField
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
                      />
                      <UnitNumberField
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
                      />
                    </div>
                    <ColorInput
                      label={locale === 'en' ? 'Noise color' : '噪点主色'}
                      value={fx.color}
                      onChange={color => update(node => { if (node.effects[i]) node.effects[i].color = color }, '修改噪点颜色')}
                    />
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
              {fx.kind === 'shadow' && (
                <label className="check-row" data-testid="shadow-behind-node-toggle">
                  <input
                    type="checkbox"
                    aria-label={locale === 'en' ? 'Show behind transparent areas' : '在透明区域后显示阴影'}
                    checked={fx.showShadowBehindNode !== false}
                    onChange={event => {
                      const checked = event.currentTarget.checked
                      update(node => {
                        if (node.effects[i]) node.effects[i].showShadowBehindNode = checked
                      }, '修改阴影透背显示')
                    }}
                  />
                  {locale === 'en' ? 'Show behind transparent areas' : '在透明区域后显示阴影'}
                </label>
              )}
              {['shadow', 'inner-shadow', 'noise', 'texture'].includes(fx.kind) && (
                <label className="labeled-select" data-testid="effect-blend-select">
                  <span>{locale === 'en' ? 'Blend' : '效果混合模式'}</span>
                  <select
                    aria-label={locale === 'en' ? 'Effect blend mode' : '效果混合模式'}
                    value={fx.blend ?? 'normal'}
                    onChange={event => {
                      const blend = event.currentTarget.value as import('./model').Blend
                      update(node => {
                        if (node.effects[i]) node.effects[i].blend = blend
                      }, '修改效果混合模式')
                    }}
                  >
                    {blends.map(mode => (
                      <option key={mode} value={mode}>{blendModeLabel(mode, locale)}</option>
                    ))}
                  </select>
                </label>
              )}
              {backdropFillNotice(fx)}
              {(fx.kind === 'background-blur' || (fx.colorControls && !(fx.glass && uiMode === 'sketch'))) && <div className="field-grid effect-fields">
                {(['brightness','contrast','saturation','hue'] as const).filter(key => fx.kind !== 'background-blur' || key === 'saturation').map(key => {
                  const controls = fx.colorControls || { space:'srgb' as const, brightness:0, contrast:1, saturation:1, hue:0 }
                  const label = {brightness:'亮度',contrast:'对比度',saturation:'饱和度',hue:'色相（弧度）'}[key]
                  return <NumberField key={key} label={tr(label)} historyLabel={label} unit="number" diagnosticFamily={2}
                    min={key === 'brightness' ? -1 : key === 'hue' ? -Math.PI : 0} max={key === 'brightness' ? 1 : key === 'hue' ? Math.PI : 4}
                    step={0.05} value={controls[key]} onChange={v => update(n => {
                      const target = n.effects[i]
                      target.colorControls = {...(target.colorControls || {space:'srgb' as const,brightness:0,contrast:1,saturation:1,hue:0}), [key]:v}
                    },label)}/>
                })}
              </div>}
              {fx.zoomBlur && <div className="field-grid effect-fields">
                <NumberField label={tr('缩放模糊强度')} historyLabel="缩放模糊强度" unit="number" diagnosticFamily={2} min={0} max={1000} value={fx.zoomBlur.amount} onChange={v=>update(n=>{n.effects[i].zoomBlur!.amount=v})}/>
                {([0,1] as const).map(axis=><NumberField key={axis} label={tr(axis===0?'焦点 X %':'焦点 Y %')} historyLabel="缩放模糊焦点" unit="number" diagnosticFamily={2} min={-1e8} max={1e8} value={(blurReadout?.effectId === fx.id && blurReadout.zoomCenter ? blurReadout.zoomCenter : fx.zoomBlur!.center)[axis]*100} onChange={v=>update(n=>{n.effects[i].zoomBlur!.center[axis]=v/100})}/>)}
              </div>}
              {fx.kind === 'motion-blur' && <NumberField label={tr('方向 °')} historyLabel="运动模糊方向" unit="number" diagnosticFamily={2} min={-1e7} max={1e7} value={fx.motionAngle??0} onChange={v=>update(n=>{n.effects[i].motionAngle=v})}/>}
              {(fx.kind === 'blur' || fx.kind === 'background-blur') && <>
                <label className="check-row"><input aria-label={tr("渐变模糊")} type="checkbox" checked={!!fx.gradientBlur} onChange={e=>update(n=>{
                  setProgressiveMode(n.effects[i], e.target.checked, n.width, n.height)
                })}/>{tr("渐变模糊")}</label>
                {fx.gradientBlur && <div className="field-grid effect-fields">
                  {(['start','end'] as const).flatMap(anchor=>([0,1] as const).map(axis=>{
                    const gradient = blurReadout?.effectId === fx.id && blurReadout.gradient ? blurReadout.gradient : fx.gradientBlur!
                    return <UnitNumberField historyLabel={`${anchor==='start'?'起点':'终点'} ${axis?'Y':'X'}`} unit="number" diagnosticFamily={2} key={`${anchor}:${axis}`} unitScale={axis?units.y:units.x} label={`${tr(anchor==='start'?'起点':'终点')} ${axis?'Y':'X'}`} value={gradient[anchor][axis]} onChange={v=>update(n=>{n.effects[i].gradientBlur![anchor][axis]=v})}/>
                  }))}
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
                  <label>{tr("纹理样式")}<select aria-label={tr("纹理样式")} value={fx.texture.noise ?? 'figma'} onChange={event => {
                      const noise = event.target.value as 'figma' | 'gabor' | 'perlin'
                      update(n => { const t = n.effects[i]?.texture; if (t) t.noise = noise })
                    }}>
                      <option value="figma">{tr("颗粒")}</option>
                      <option value="gabor">Gabor</option>
                      <option value="perlin">Perlin</option>
                    </select>
                  </label>
                  <div className="field-grid">
                    {([0, 1] as const).map((axis) => (
                      <UnitNumberField historyLabel={axis === 0 ? '纹理尺寸 X' : '纹理尺寸 Y'} unit="length" diagnosticFamily={2} unitScale={axis === 0 ? units.x : units.y}
                        key={axis}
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
                      />
                    ))}
                  </div>
                  <label>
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
                    />{tr("裁剪到形状")}</label>
                </>
              )}
              {['shadow', 'inner-shadow'].includes(fx.kind) && (
                <>
                  <ColorInput
                    label={tr("阴影颜色")}
                    value={fx.color}
                    onChange={(color) =>
                      update((n) => {
                        if (n.effects[i]) n.effects[i].color = color
                      })
                    }
                  />
                  <label className="labeled-select">{tr('混合模式')}<select
                    aria-label={tr('效果混合模式')}
                    value={fx.blend ?? 'normal'}
                    onChange={(e) =>
                      update((n) => {
                        if (n.effects[i]) n.effects[i].blend = e.target.value as Blend
                      }, '修改效果混合模式')
                    }
                  >
                    {blends.map((b) => (
                      <option key={b} value={b}>{tr(b)}</option>
                    ))}
                  </select></label>
                  {fx.kind === 'shadow' && (
                    <label className="check-row">
                      <input
                        type="checkbox"
                        aria-label={tr('透明区域后显示')}
                        checked={!fx.shadowKnockout}
                        onChange={(e) =>
                          update((n) => {
                            if (n.effects[i]) n.effects[i].shadowKnockout = !e.target.checked
                          }, '修改阴影透背')
                        }
                      />
                      {tr('透明区域后显示')}
                    </label>
                  )}
                </>
              )}
            </StylePropertyRow>
          )}
          {uiMode === 'sketch' && !n.effects.length && !n.spatial && <p className="muted">{tr("用光影和质感表达层次")}</p>}
        </section>}
        {allowSpatial && (n.spatial || n.kind === 'frame' && !n.graphic &&
          n.children.some(id => s.doc.nodes[id]?.spatial)) && <section>
          <h3>{locale === 'en' ? 'Transform effects' : '变换效果'}</h3>
          {(['pose', 'perspective'] as const).map(kind => n.spatial?.[kind] &&
            <SpatialEffectRow key={kind} editor={editor} layer={n} kind={kind} open={spatialOpen === kind}
              onOpen={open => setSpatialOpen(open ? kind : null)} />)}
          {n.kind === 'frame' && !n.graphic && <PreserveDepthControl editor={editor} layer={n} />}
        </section>}
        {uiMode === 'figma' && <SelectionColorsPanel editor={editor} />}
        {uiMode === 'figma' && n.kind === 'frame' &&
          <LayoutGuidePanel key={`${editor.sessionGeneration}:${n.id}`} editor={editor} frame={n} ids={ids} compact />}
        </>}
        <NodeExportPanel key={n.id} editor={editor} node={n} figmaMode={uiMode === 'figma'} />
        {n.kind !== 'slice' && extraLayerControls}
      </div>
      </fieldset>
      {context && <CanvasContextMenu editor={editor} x={context.x} y={context.y} origin="inspector" worldPoint={editor.selectionBounds()} onClose={() => setContext(null)} />}
    </aside>
    {presetFrameId === n.id && presetGate === 'ready' && <FramePresetPanel editor={editor} intent="apply" onClose={() => setPresetFrameId(null)} />}
    </>
  )
})
