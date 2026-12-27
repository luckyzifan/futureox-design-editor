import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent as ReactDragEvent } from 'react'
import { createPortal } from 'react-dom'
import { HostFileInput } from './HostFileInput'
import { ImagePlus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { AnchoredMenu } from './anchored-menu'
import { isCompositionKey, menuOverlayOwnsEscape, modalPopoverOwnsNode } from './modal-keyboard'
import { usePropertyText, blendModeLabel } from './property-interface-messages'
import { PendingEditContext } from './pending-edit-context'
import { pendingOperationEpoch } from './pending-edits'
import { DraftInput } from './DraftInput'
import { ColorInput, ColorSwatchPicker } from './ColorInput'
import { GradientPaintDialog, LoosePaintColor, SolidFillColorInput, gradientKindText, gradientPreview, isEditableGradient, paintSummaryLabel } from './ColorPickerPopover'
import { GradientPresetStrip } from './GradientPresetStrip'
import { applyGradientPreset, rememberGradientInterpolation } from './gradient-presets'
import { AngleDial } from './AngleDial'
import { beginGradientCanvasEdit, endGradientCanvasEdit, gradientCanvasEdit, selectGradientCanvasMeshPoint, selectGradientCanvasStop, subscribeGradientCanvasEdit } from './gradient-canvas-edit'
import { MeshGradientEditor } from './MeshGradientEditor'
import { defaultMeshGradient } from './mesh-gradient'
import { LOCAL_VIDEO_ACCEPT, localVideoObjectUrl, readLocalVideoFill } from './local-video-fill'
import { commitPaintEntry, commitPaintReadout, nearestStopIndex, normalizePaintEntry, paintReadout, parseColorInput } from './color-field'
import { validColor } from './color'
import { InputFamily } from './input-diagnostics'
import { rememberGradientStop, rememberPaintChannel } from './eyedropper-target'
import type { PaintColorTarget } from './property-preview'
import {
  applyImageFillMode,
  releaseImageCropSession,
  IMAGE_ADJUST_FIELDS,
  IMAGE_FILL_MODES,
  imageCropSnapshot,
  imageFillMode,
  isPureRotatedImageTransform,
  replaceImageFill,
  requestImageCrop,
  subscribeImageCrop,
  updateImageAdjustField,
} from './image-editing'
import { NumberField } from './fields'
import { MenuSelect, type MenuSelectOption } from './MenuSelect'
import { AppSelect } from './AppSelect'
import { formatPercent } from './numeric-expression'
import { interfacePreference } from './interface-preference'
import { gradientStopColor, rotateGradientPaint, setGradientAngle, sketchGradientStopOffset } from './canvas-material-handles'
import { applyGradientInterpolation, applyGradientStops, flipGradientStops, gradientCssInterpolation, rememberNewGradientInterpolation } from './gradient-paint-editing'
import type { PencilCap } from './freehand'
import type { Editor } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { isProtectedPage } from './fig-document'
import { isEffectivelyLocked } from './layer-lock'
import {
  type Paint,
  type Blend,
  type Matrix,
  type PatternTile,
  defaultImageAdjust,
  defaultPatternTile,
  uid,
} from './model'
import { defaultShaderDefinition } from './shader-model'
import { ShaderControls } from './ShaderControls'
import { imageData, GIF_FIRST_FRAME_RULE, RASTER_MIME_ACCEPT } from './image-import'
import { dataUrlImageSize, materializedImageTransform, rotateImageTransform } from './image-crop'
import { kernelNoiseFillPreset } from './kernel/picking'
import { rasterUri } from './raster-assets'
import { executeDesignSystemOperation } from './automation/design-system'
import { rememberColorVariableForNode } from './last-color-variable'
import { requestImageAssistant } from './design-ai/image-assistant-session'
import { ImageAiQuickActions } from './design-ai/image-ai-actions'
import {
  cancelPatternSourcePick,
  patternSourceCandidates,
  patternSourcePickSession,
  requestPatternSourcePick,
  subscribePatternSourcePick,
} from './pattern-source-picker'
import { requestBitmapEdit, resizeSelectionToOriginalSize } from './bitmap-pixel-edit'
import { recentImagesStore, useRecentImages } from './recent-images'
import { textRunColorAtRange, useActiveTextEditRange } from './active-text-edit'
import { capturePointerIds } from './pointer-gestures'

export const PAINT_BLENDS: Blend[] = [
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
  'plus-darker',
  'plus-lighter',
]

function VideoFillPreview({ video, image }: { video: string; image: string | undefined }) {
  const { tr } = usePropertyText()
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
  if (!paint.video && !paint.videoSettings) return paint
  const { video: _video, videoSettings: _videoSettings, ...rest } = paint
  return rest
}

/** Strips kind-incompatible paint fields atomically when switching `paint.kind`
 * so image-only (`tile`, `adjust`, `video`, `image`) or mesh-only (`mesh`)
 * fields are never rejected by kernel document validation. */
export function preparePaintForKind(paint: Paint, next: Paint['kind']): Paint {
  const out: Paint = { ...stillPaint(paint), kind: next }
  if (next !== 'image' && next !== 'pattern') {
    delete out.tile
  }
  if (next !== 'image') {
    delete out.adjust
    delete out.image
    if (paint.kind === 'image' || next === 'solid' || next === 'mesh' || next === 'pattern') {
      delete out.transform
    }
  }
  if (next === 'pattern') {
    out.tile = out.tile && out.tile.mode !== 'none' ? out.tile : defaultPatternTile()
  } else {
    delete out.sourceNodeId
  }
  if (next === 'mesh') {
    out.mesh = out.mesh ?? defaultMeshGradient()
  } else {
    delete out.mesh
  }
  if (next === 'shader') out.shader = out.shader ?? defaultShaderDefinition(uid())
  else delete out.shader
  if (isEditableGradient(next)) {
    // A solid fill keeps a legacy default stop pair until it becomes a
    // gradient. Never carry that stale/hard-coded pair across the conversion:
    // seed both ends from the user's current fill color instead.
    if (!isEditableGradient(paint.kind) || !Array.isArray(out.stops) || out.stops.length < 2) {
      const baseColor = out.color || '#000000'
      out.stops = [
        { offset: 0, color: baseColor },
        { offset: 1, color: baseColor },
      ]
    }
  }
  if (isEditableGradient(next) && !isEditableGradient(paint.kind) && out.colorInterpolation === undefined) {
    return rememberNewGradientInterpolation(out)
  }
  return out
}

export function PaintEditor({
  value: p,
  onChange,
  maxImagePixels,
  target,
  channel = 'fill',
  nodeId,
  editor: editorProp,
  disabled = false,
  compactSwatchOnly = false,
}: {
  target?: PaintColorTarget
  value: Paint
  onChange: (p: Paint) => void
  maxImagePixels: number
  channel?: 'fill' | 'stroke'
  nodeId?: string
  editor?: Editor | null
  disabled?: boolean
  compactSwatchOnly?: boolean
}) {
  const { locale, uiMode, tr } = usePropertyText()
  const file = useRef<HTMLInputElement>(null), videoFile = useRef<HTMLInputElement>(null)
  const videoRead = useRef<AbortController | null>(null)
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const readOnly = useEditorReadOnly(editor)
  const activeTextRange = useActiveTextEditRange(editor, nodeId)
  const mounted = useRef(true), latestPaint = useRef(p), imageRequest = useRef(0)
  const [stopAt, setStopAtState] = useState(0)
  const [meshPointIndex, setMeshPointIndex] = useState(0)
  const canvasGradient = useSyncExternalStore(subscribeGradientCanvasEdit, gradientCanvasEdit)
  const setStopAt = (next: number | ((prev: number) => number)) => {
    setStopAtState(prev => {
      const value = typeof next === 'function' ? next(prev) : next
      const active = gradientCanvasEdit()
      if (active && latestPaint.current.id && active.paintId === latestPaint.current.id) selectGradientCanvasStop(value)
      return value
    })
  }
  const stopsLength = p.stops?.length ?? 0
  useEffect(() => {
    if (canvasGradient && p.id && canvasGradient.paintId === p.id && canvasGradient.selectedStop !== undefined &&
        canvasGradient.selectedStop >= 0 && canvasGradient.selectedStop < stopsLength) {
      setStopAtState(canvasGradient.selectedStop)
    }
  }, [canvasGradient, p.id, stopsLength])
  const meshPointsLength = p.mesh?.points.length ?? 0
  useEffect(() => {
    if (canvasGradient && p.id && canvasGradient.paintId === p.id && canvasGradient.selectedMeshPoint !== undefined &&
        canvasGradient.selectedMeshPoint >= 0 && canvasGradient.selectedMeshPoint < meshPointsLength) {
      setMeshPointIndex(canvasGradient.selectedMeshPoint)
    }
  }, [canvasGradient, p.id, meshPointsLength])
  const selectMeshPoint = (index: number) => {
    setMeshPointIndex(index)
    const active = gradientCanvasEdit()
    if (active && latestPaint.current.id && active.paintId === latestPaint.current.id) selectGradientCanvasMeshPoint(index)
  }
  const ownerNode = editor
    ? nodeId
      ? editor.state.doc.nodes[nodeId]
      : editor.state.selection.length === 1
        ? editor.state.doc.nodes[editor.state.selection[0]]
        : undefined
    : undefined
  const nodeSize = ownerNode ? { width: ownerNode.width, height: ownerNode.height } : undefined
  const activeTextFill = channel === 'fill' && p.kind === 'solid' && !!activeTextRange &&
    ownerNode?.kind === 'text' && !!editor?.state.doc.nodes[nodeId ?? '']
  const activeTextColor = activeTextFill ? textRunColorAtRange(ownerNode, activeTextRange, p.color) : p.color
  const recentImages = useRecentImages()
  const ownerPaintIndex = ownerNode
    ? channel === 'fill'
      ? ownerNode.fills.findIndex(entry => p.id ? entry.id === p.id : entry === p)
      : ownerNode.strokes.findIndex(stroke => p.id ? stroke.paint.id === p.id : stroke.paint === p)
    : -1
  const [videoError, setVideoError] = useState('')
  const [videoLoading, setVideoLoading] = useState(false)
  const [imageError, setImageError] = useState('')
  latestPaint.current = p
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; videoRead.current?.abort() } }, [])
  useEffect(() => { setStopAtState(index => Math.min(index, Math.max(0, stopsLength - 1))) }, [stopsLength])
  const hex = paintReadout(p.color)
  const [gradientPicker, setGradientPicker] = useState<null | { focusOpacity: boolean }>(null)
  const [optionsPopoverOpen, setOptionsPopoverOpen] = useState(false)
  const optionsTriggerRef = useRef<HTMLButtonElement>(null)
  const optionsPopoverRef = useRef<HTMLDivElement>(null)
  const [meshPopoverSignal, setMeshPopoverSignal] = useState(0)
  useEffect(() => { setMeshPopoverSignal(0); setOptionsPopoverOpen(false) }, [p.id, nodeId])
  useEffect(() => {
    if (p.kind !== 'solid') setOptionsPopoverOpen(false)
  }, [p.kind])
  useEffect(() => {
    if (!optionsPopoverOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const el = event.target as Node | null
      if (!el) return
      if (optionsTriggerRef.current?.contains(el) || optionsPopoverRef.current?.contains(el) || modalPopoverOwnsNode(el)) return
      setOptionsPopoverOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      if (menuOverlayOwnsEscape()) return
      event.preventDefault()
      event.stopPropagation()
      setOptionsPopoverOpen(false)
      optionsTriggerRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [optionsPopoverOpen])
  const gradientTrigger = useRef<HTMLButtonElement>(null)
  const gradientOpacityTrigger = useRef<HTMLButtonElement>(null)
  const { kind, angle, stops, transform, colorInterpolation } = p
  const gradientKind = isEditableGradient(kind) ? kind : undefined
  const swatch = useMemo(() => gradientKind && gradientPreview({ kind: gradientKind, angle, transform, stops, colorInterpolation }),
    [gradientKind, angle, transform, stops, colorInterpolation])
  const changeKind = (next: Paint['kind'] | 'none', patch?: { color?: string; opacity?: number; keepOpen?: boolean }) => {
    const base = { ...latestPaint.current }
    if (typeof patch?.color === 'string') base.color = patch.color
    if (typeof patch?.opacity === 'number') base.opacity = patch.opacity
    if (next === 'none') onChange({ ...base, visible: false })
    else onChange({ ...preparePaintForKind(base, next), visible: true })
    const keepGradientOpen = !!patch?.keepOpen && isEditableGradient(next)
    const activeNodeId = nodeId ?? (editor?.state.selection.length === 1 ? editor.state.selection[0] : undefined)
    if ((keepGradientOpen || next === 'mesh') && activeNodeId && editor) {
      beginGradientCanvasEdit(editor, activeNodeId, base.id)
    } else if ((next === 'none' || next === 'solid' || next === 'image' || next === 'pattern') && gradientCanvasEdit()?.paintId === base.id) {
      endGradientCanvasEdit()
    }
    if (next === 'mesh' && patch?.keepOpen && base.kind !== 'mesh') {
      setMeshPopoverSignal(value => value + 1)
    }
    setGradientPicker(keepGradientOpen ? { focusOpacity: false } : null)
  }
  const figma = interfacePreference.getSnapshot().uiMode === 'figma'
  const chooseVideo = channel === 'fill'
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
      // A video poster frame must not inherit an image crop matrix or tiling
      // from the previous fill.
      const { mesh: _mesh, tile: _tile, adjust: _adjust, transform: _transform, sourceNodeId: _sourceNodeId, shader: _shader, ...clean } = original
      if (current()) onChange({ ...clean, video: media.video, image: media.image, kind: 'image', visible: true })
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
  const bindingNodeId = nodeId ?? ownerNode?.id
  const stopVariablePath = (stopIndex: number) => ownerPaintIndex >= 0
    ? (channel === 'fill' ? `fills.${ownerPaintIndex}.stops.${stopIndex}.color` : `strokes.${ownerPaintIndex}.paint.stops.${stopIndex}.color`)
    : undefined
  const bindGradientStopVariable = (variableId: string, stopIndex: number) => {
    if (!editor || !bindingNodeId) return
    const paintId = latestPaint.current.id
    if (!latestPaint.current.stops[stopIndex]) return
    if (uiMode === 'sketch') rememberColorVariableForNode(editor.state.doc, bindingNodeId, variableId)
    const result = editor.change('绑定颜色变量', document => {
      const node = document.nodes[bindingNodeId]
      if (!node) throw new Error('图层已变化，请重新选择颜色变量')
      let path: string
      if (channel === 'fill') {
        let paintIndex = paintId ? node.fills.findIndex(entry => entry.id === paintId) : -1
        if (paintIndex < 0) paintIndex = ownerPaintIndex
        if (paintIndex < 0 || !node.fills[paintIndex]?.stops[stopIndex]) {
          throw new Error('填充已变化，请重新选择颜色变量')
        }
        path = `fills.${paintIndex}.stops.${stopIndex}.color`
      } else {
        let strokeIndex = paintId ? node.strokes.findIndex(stroke => stroke.paint.id === paintId) : -1
        if (strokeIndex < 0) strokeIndex = ownerPaintIndex
        if (strokeIndex < 0 || !node.strokes[strokeIndex]?.paint.stops[stopIndex]) {
          throw new Error('描边已变化，请重新选择颜色变量')
        }
        path = `strokes.${strokeIndex}.paint.stops.${stopIndex}.color`
      }
      executeDesignSystemOperation(document, 'variable.bind', { nodeId: bindingNodeId, path, variableId }, {
        pageId: editor.state.page,
        selection: editor.state.selection,
      })
    })
    if (result.status === 'rejected') {
      editor.notify(result.message, { key: 'operationFailedCanvasRetained', error: result.message })
    }
  }
  const paintKindOptions: MenuSelectOption[] = [
    { value: 'solid', label: tr("纯色") },
    { value: 'linear', label: tr("线性渐变") },
    { value: 'radial', label: tr("径向渐变") },
    { value: 'angular', label: tr("角度渐变") },
    { value: 'diamond', label: tr("菱形渐变") },
    { value: 'mesh', label: tr("网格渐变") },
    { value: 'image', label: tr("图片") },
    { value: 'pattern', label: tr("图案") },
    { value: 'shader', label: tr("着色器") },
    ...(chooseVideo || p.video ? [{ value: 'video', label: tr('视频'), disabled: !chooseVideo }] : []),
    { value: 'noise-image', label: tr("噪声图片预设") },
  ]
  const paintOptions = <div className="field-grid">
        <label className="labeled-select">{tr("填充类型")}<MenuSelect
          label={tr("填充类型")}
          value={p.video ? 'video' : p.kind}
          options={paintKindOptions}
          onChange={kind => {
            if (kind === 'video') chooseVideo?.()
            else if (kind === 'noise-image') {
              onChange({ ...kernelNoiseFillPreset(), id: p.id, visible: p.visible })
            } else {
              onChange(preparePaintForKind(p, kind as Paint['kind']))
              if (kind === 'mesh' && editor) {
                const activeNodeId = nodeId ?? (editor.state.selection.length === 1 ? editor.state.selection[0] : undefined)
                if (activeNodeId) beginGradientCanvasEdit(editor, activeNodeId, p.id)
              }
            }
          }}
        /></label>
        {target ? null : <NumberField historyLabel="不透明度 %" diagnosticFamily={11} unit="percent"
          label={tr("不透明度 %")}
          value={p.opacity * 100}
          min={0}
          max={100}
          onChange={(v) => onChange({ ...p, opacity: v / 100 })}
        />}
        <label className="labeled-select">{tr("混合模式")}<AppSelect<Blend>
          ariaLabel={tr("填充混合模式")}
          value={p.blend}
          triggerTestId="paint-blend-select"
          menuTestId="paint-blend-menu"
          options={PAINT_BLENDS.map((b) => ({ value: b, label: blendModeLabel(b, locale) }))}
          onChange={(blend) => onChange({ ...p, blend })}
        /></label>
      </div>
  const paintOptionsLabel = tr(channel === 'fill' ? '填充选项' : uiMode === 'sketch' ? '边框选项' : '描边选项')
  const inline = !!target && !!editor?.canEditSolidFill(target)
  const inlineOpacity = !!target && (inline || !!editor?.canEditSolidPaintOpacity(target))
  const normalizeInlineColor = (value: string) => {
    if (parseColorInput(value)?.opacity !== undefined) return normalizePaintEntry(value)
    return commitPaintReadout(value, latestPaint.current.color, editor?.state.doc.colorManagement?.documentSpace)
  }
  const commitInlineColor = (value: string) => {
    const entry = commitPaintEntry(value, latestPaint.current.color, editor?.state.doc.colorManagement?.documentSpace)
    updateInline(entry ?? { color: value })
  }
  const validInlineColor = (value: string) => !!parseColorInput(value.trim()) || validColor(value, !!editor?.authoredDocument.colorManagement)
  const decimalOpacity = /^(?:\d+(?:\.\d*)?|\.\d+)$/
  const updateInline = (patch: Pick<Partial<Paint>, 'color' | 'opacity'>) => {
    if (!target) return
    if (patch.color !== undefined ? editor?.canEditSolidFill(target) : editor?.canEditSolidPaintOpacity(target) || editor?.canEditSolidFill(target))
      onChange({ ...latestPaint.current, ...patch })
  }
  // Short numeric/hex readouts fit beside the swatch, alpha and row actions in
  // the default inspector width; long sRGB triples keep the wrapping layout.
  const compactInlineReadout = inline && !/\s/.test(hex) && hex.length <= 8
  const dropImage = async (event: ReactDragEvent<HTMLDivElement>) => {
    const list = event.dataTransfer?.files
    const dropped = list ? [...list].find(file =>
      /^image\//i.test(file.type) || /\.(png|jpe?g|gif|webp|avif|bmp|tiff?)$/i.test(file.name)) : undefined
    if (!dropped) return
    event.preventDefault()
    event.stopPropagation()
    setImageError('')
    try {
      const image = await imageData(dropped, maxImagePixels, editor?.state.doc.colorManagement)
      if (!mounted.current) return
      const base = preparePaintForKind(latestPaint.current, 'image')
      recentImagesStore.record(image.data, dropped.name)
      onChange(replaceImageFill(base, image.data))
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      setImageError(detail)
      editor?.notify(detail)
    }
  }
  return (
    <div className={compactSwatchOnly ? 'paint-editor paint-editor-swatch-only' : 'paint-editor'} data-swatch-only={compactSwatchOnly ? 'true' : undefined} data-non-solid={p.kind !== 'solid' ? 'true' : undefined} onPointerDownCapture={() => {
      if (!nodeId || !editor) return
      if (p.kind === 'linear' || p.kind === 'radial' || p.kind === 'angular' || p.kind === 'diamond' || p.kind === 'mesh')
        beginGradientCanvasEdit(editor, nodeId, p.id)
    }}>
      {chooseVideo && <HostFileInput ref={videoFile} hidden accept={LOCAL_VIDEO_ACCEPT}
        aria-label={tr('选择视频')} onFiles={files => {
          const selected = files[0]
          if (selected) void importVideo(selected)
        }} />}
      {!compactSwatchOnly && videoError && <p role="alert">{tr(videoError)}</p>}
      {!compactSwatchOnly && imageError && <p role="alert">{tr(imageError)}</p>}
      {!compactSwatchOnly && videoLoading && <p role="status">{tr('正在解码视频首帧')}</p>}
      <div className="paint-color-row" data-inline-solid={!compactSwatchOnly && !gradientKind && inlineOpacity || undefined} data-compact-readout={!compactSwatchOnly && compactInlineReadout ? '' : undefined} data-gradient={!!gradientKind || undefined}
        onPointerDownCapture={() => { rememberPaintChannel(editor, channel); rememberGradientStop(editor, null) }}
        onDragOver={event => { if ([...(event.dataTransfer?.types ?? [])].includes('Files')) event.preventDefault() }}
        onDrop={event => { void dropImage(event) }}>
        {gradientKind ? <>
          <button ref={gradientTrigger} type="button" className="color-swatch-trigger" aria-label={tr('颜色')} aria-haspopup="dialog"
            aria-expanded={!!gradientPicker && !gradientPicker.focusOpacity} style={{ background: swatch }}
            onClick={() => setGradientPicker(current => current && !current.focusOpacity ? null : { focusOpacity: false })} />
          {!compactSwatchOnly && <>
            <span className="paint-hex paint-gradient-name">{tr(gradientKindText[gradientKind])}</span>
            <button ref={gradientOpacityTrigger} type="button" className="paint-opacity-trigger" aria-label={tr('填充不透明度')} aria-haspopup="dialog"
              aria-expanded={!!gradientPicker?.focusOpacity}
              onClick={() => setGradientPicker(current => current?.focusOpacity ? null : { focusOpacity: true })}>{Math.round(p.opacity * 100)}%</button>
          </>}
        </> : target ? activeTextFill ? <>
          <ColorSwatchPicker label={tr('颜色')} value={activeTextColor} commitPending={false}
            onChange={color => onChange({ ...p, color })} />
          {!compactSwatchOnly && inline && <>
            <DraftInput className="paint-inline-color"
              aria-label={tr('填充颜色')}
              diagnosticFamily={InputFamily.color}
              value={paintReadout(activeTextColor)} normalize={normalizeInlineColor}
              validate={validInlineColor}
              onFocus={event => event.currentTarget.select()} spellCheck={false}
              onCommit={commitInlineColor} />
            <span className="paint-inline-alpha">
              <DraftInput
                aria-label={tr('填充不透明度')}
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
          </>}
        </> : <>
          <SolidFillColorInput target={target} label={tr('颜色')} value={p.color} kind={p.kind} onKind={changeKind} onVideo={chooseVideo} channel={channel}
            blend={p.blend} onBlend={blend => onChange({ ...p, blend })} />
          {compactSwatchOnly ? null : inline ? <>
            <DraftInput className="paint-inline-color"
              aria-label={channel === 'stroke' ? tr(uiMode === 'sketch' ? '边框颜色' : '描边颜色') : tr('填充颜色')}
              diagnosticFamily={InputFamily.color}
              value={paintReadout(p.color)} normalize={normalizeInlineColor}
              validate={validInlineColor}
              onFocus={event => event.currentTarget.select()} spellCheck={false}
              onCommit={commitInlineColor} />
            <span className="paint-inline-alpha">
              <DraftInput
                aria-label={channel === 'stroke' ? tr(uiMode === 'sketch' ? '边框不透明度' : '描边不透明度') : tr('填充不透明度')}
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
            {p.kind === 'solid' && (
              <button
                ref={optionsTriggerRef}
                type="button"
                className="paint-options-icon-trigger"
                data-testid="paint-options-toggle"
                aria-label={paintOptionsLabel}
                title={paintOptionsLabel}
                aria-haspopup="dialog"
                aria-expanded={optionsPopoverOpen}
                disabled={disabled || readOnly}
                onClick={() => setOptionsPopoverOpen(open => !open)}
              >
                <SlidersHorizontal size={11} aria-hidden="true" />
              </button>
            )}
          </> : <>
            <span className="paint-hex" title={p.kind === 'solid' ? p.color : paintSummaryLabel(p.kind, !!p.video, hex, tr)}>{paintSummaryLabel(p.kind, !!p.video, hex, tr)}</span>
            {inlineOpacity ? <span className="paint-inline-alpha">
              <DraftInput
                aria-label={channel === 'stroke' ? tr(uiMode === 'sketch' ? '边框不透明度' : '描边不透明度') : tr('填充不透明度')}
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
            </span> : <SolidFillColorInput target={target} label={tr('填充不透明度')} value={formatPercent(p.opacity * 100)} opacity kind={p.kind} onKind={changeKind} onVideo={chooseVideo} channel={channel}
              blend={p.blend} onBlend={blend => onChange({ ...p, blend })} />}
          </>}
        </> : (() => {
          const mesh = p.kind === 'mesh' ? (p.mesh ?? defaultMeshGradient()) : undefined
          const selectedMeshIdx = mesh ? Math.min(meshPointIndex, Math.max(0, mesh.points.length - 1)) : 0
          const selectedMeshPoint = mesh?.points[selectedMeshIdx]
          const meshLeading = mesh ? (
            <div className="popover-mesh-points" role="group" aria-label={locale === 'en' ? 'Mesh points' : '网格控制点'}
              style={{ display: 'flex', flexWrap: 'wrap', gap: 4, gridColumn: '1 / -1' }}>
              {mesh.points.map((pt, idx) => (
                <button
                  key={idx}
                  type="button"
                  aria-label={`${locale === 'en' ? 'Mesh point' : '网格点'} ${idx + 1}`}
                  aria-pressed={idx === selectedMeshIdx}
                  style={{
                    width: 20, height: 20, padding: 0, borderRadius: '50%',
                    border: idx === selectedMeshIdx ? '2px solid var(--workspace-accent)' : '1px solid var(--workspace-border)',
                    background: pt.color, cursor: 'pointer',
                  }}
                  onClick={() => selectMeshPoint(idx)}
                />
              ))}
            </div>
          ) : undefined
          const popoverImageControls = p.kind === 'image' ? (closePopover: () => void) => (
            <div className="popover-image-controls" data-testid="popover-image-controls" style={{ gridColumn: '1 / -1', display: 'grid', gap: 6 }}>
              <button type="button" className="wide-button" title={GIF_FIRST_FRAME_RULE} onClick={() => file.current?.click()}>
                <ImagePlus size={14} />{p.image ? tr('替换图片') : tr('选择图片')}
              </button>
              {recentImages.length > 0 && <div className="recent-image-fills" data-testid="recent-image-fills" role="group" aria-label={tr('常用图片')}>
                {recentImages.map(item => <button type="button" key={item.uri.slice(-32)} title={item.name || tr('常用图片')}
                  aria-label={`${tr('常用图片')} ${item.name}`} onClick={() => onChange(replaceImageFill(p, item.uri))}
                  style={{ width: 28, height: 28, padding: 0, backgroundImage: `url("${item.uri}")`, backgroundSize: 'cover', borderRadius: 4 }} />)}
              </div>}
              {p.image && !p.video && editor && (
                <div className="image-bitmap-actions" style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="wide-button"
                    onClick={() => {
                      const id = editor.state.selection.length === 1 ? editor.state.selection[0] : undefined
                      void resizeSelectionToOriginalSize(editor, id ? { ids: [id] } : {}).catch(error =>
                        editor.notify(error instanceof Error ? error.message : String(error)),
                      )
                    }}
                  >
                    {tr('原始尺寸')}
                  </button>
                  <button
                    type="button"
                    className="wide-button"
                    onClick={() => {
                      const id = editor.state.selection.length === 1 ? editor.state.selection[0] : undefined
                      closePopover()
                      if (id && !requestBitmapEdit(editor, id, p.id)) {
                        editor.notify(tr('请选择可编辑的位图图层'), { key: 'bitmapEditLayerRequired' })
                      }
                    }}
                  >
                    {tr('编辑位图')}
                  </button>
                </div>
              )}
              <ImageModeControls p={p} onChange={onChange} editor={editor} />
              <ImageRotateButtons p={p} onChange={onChange} editor={editor} width={nodeSize?.width ?? 0} height={nodeSize?.height ?? 0} />
              {!p.video && editor && <ImageAiQuickActions editor={editor} />}
              {p.image && !p.video && <ImageAdjustControls paint={p} onChange={onChange} editor={editor} />}
            </div>
          ) : null
          return <LoosePaintColor label={tr('颜色')}
            color={selectedMeshPoint ? selectedMeshPoint.color : p.color}
            opacity={p.opacity}
            hex={selectedMeshPoint ? paintReadout(selectedMeshPoint.color) : hex}
            kind={p.kind} paint={p} channel={channel} onKind={changeKind}
            blend={p.blend} onBlend={blend => onChange({ ...p, blend })}
            onVideo={chooseVideo} isVideo={!!p.video}
            imageControls={popoverImageControls}
            leading={meshLeading}
            openSignal={p.kind === 'mesh' ? meshPopoverSignal : 0}
            onChange={patch => {
              if (p.kind === 'mesh' && mesh) {
                const points = mesh.points.map((pt, idx) => idx === selectedMeshIdx ? { ...pt, color: patch.color } : pt)
                onChange({ ...p, opacity: patch.opacity, mesh: { ...mesh, points } })
              } else {
                onChange({ ...p, ...patch })
              }
            }} />
        })()}
      </div>
      {gradientKind && gradientPicker && <GradientPaintDialog trigger={gradientPicker.focusOpacity ? gradientOpacityTrigger : gradientTrigger} paint={p} focusOpacity={gradientPicker.focusOpacity}
        nodeSize={nodeSize} channel={channel}
        targetNodeId={bindingNodeId}
        bindingPathAt={bindingNodeId && ownerPaintIndex >= 0 ? stopVariablePath : undefined}
        blend={p.blend} onBlend={blend => onChange({ ...p, blend })}
        onBindVariableAt={editor && bindingNodeId ? bindGradientStopVariable : undefined}
        onCreateStyle={editor ? name => {
          const { page, selection } = editor.state
          const snapshot = JSON.parse(JSON.stringify(latestPaint.current)) as Paint
          const targetId = bindingNodeId ?? selection[0]
          const targetNode = targetId ? editor.state.doc.nodes[targetId] : undefined
          const strokes = channel === 'stroke' && targetNode
            ? targetNode.strokes.map((entry, index) => {
                const clone = JSON.parse(JSON.stringify(entry)) as typeof entry
                if (index === (ownerPaintIndex >= 0 ? ownerPaintIndex : index === 0 ? 0 : -1)) clone.paint = JSON.parse(JSON.stringify(snapshot)) as Paint
                return clone
              })
            : undefined
          editor.change('新建本地颜色样式', document => {
            const created = executeDesignSystemOperation(document, 'style.create', {
              name,
              kind: 'paint',
              value: [snapshot],
              ...(strokes ? { strokes } : {}),
            }, { pageId: page, selection }).result as { id?: string }
            if (created?.id && targetId && interfacePreference.getSnapshot().uiMode === 'figma') {
              executeDesignSystemOperation(document, 'style.apply', {
                nodeId: targetId,
                field: channel === 'stroke' ? 'strokes' : 'fills',
                styleId: created.id,
              }, { pageId: page, selection })
            }
          })
        } : undefined}
        onChange={onChange} onKind={changeKind} onVideo={chooseVideo} onClose={() => { endGradientCanvasEdit(); setGradientPicker(null) }} />}
      {!compactSwatchOnly && p.kind !== 'solid' && (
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
                  ] as Matrix
                  transform[i] = v
                  onChange({ ...p, transform })
                }}
              />
            ))}
            <button onClick={() => onChange({ ...p, transform: undefined })}>{tr("重置变换")}</button>
          </div>
        </details>
      )}
      {compactSwatchOnly ? null : p.kind === 'solid' && inline ? (
        optionsPopoverOpen && typeof document !== 'undefined' && createPortal(
          <AnchoredMenu
            anchor={optionsTriggerRef.current}
            menuRef={optionsPopoverRef}
            className="paint-options paint-options-popover"
            prefer="below"
            role="dialog"
            label={paintOptionsLabel}
          >
            {paintOptions}
          </AnchoredMenu>,
          document.body,
        )
      ) : (
        figma || inline ? <details className="paint-options">
          <summary>{paintOptionsLabel}</summary>{paintOptions}
        </details> : <div className="paint-options">{paintOptions}</div>
      )}
      {!compactSwatchOnly && ['linear', 'radial', 'angular', 'diamond'].includes(p.kind) && !(figma && gradientPicker) && (
        <>
          {!figma && <label className="labeled-select">{locale === 'en' ? 'Interpolation' : '插值方法'}
            <AppSelect<'classic' | 'oklab' | 'oklch'>
              ariaLabel={locale === 'en' ? 'Gradient interpolation' : '渐变插值'}
              value={!p.colorInterpolation || p.colorInterpolation === 'rgb' ? 'classic' : p.colorInterpolation}
              triggerTestId={gradientPicker ? undefined : 'gradient-interpolation-select'}
              menuTestId={gradientPicker ? undefined : 'gradient-interpolation-menu'}
              options={[
                { value: 'classic', label: locale === 'en' ? 'Classic' : '经典' },
                { value: 'oklab', label: locale === 'en' ? 'Perceptual' : '感知' },
                { value: 'oklch', label: locale === 'en' ? 'Vibrant' : '鲜艳' },
              ]}
              onChange={mode => {
                rememberGradientInterpolation(mode)
                onChange(applyGradientInterpolation(p, mode, true))
              }}
            />
          </label>}
          <div className="angle-field-row">
            <AngleDial
              value={p.angle}
              label={tr('渐变角度旋钮')}
              editor={editor}
              historyLabel="渐变角度"
              onChange={v => onChange(setGradientAngle(p, v, nodeSize))}
            />
            <NumberField historyLabel="渐变角度" diagnosticFamily={2} unit="angle"
              label={tr("渐变角度")}
              value={p.angle}
              onChange={(v) => onChange(setGradientAngle(p, v, nodeSize))}
            />
            <button
              type="button"
              data-testid="gradient-flip"
              title={locale === 'en' ? 'Flip gradient' : '翻转渐变色标'}
              aria-label={locale === 'en' ? 'Flip gradient' : '翻转渐变色标'}
              onClick={() => {
                const flipped = flipGradientStops(p.stops, stopAt)
                const nextStop = flipped.selectedIndex ?? stopAt
                setStopAt(nextStop)
                rememberGradientStop(editor, { channel, stopIndex: nextStop })
                onChange(applyGradientStops(p, flipped.stops, !figma))
              }}
            >⇄</button>
            <button
              type="button"
              data-testid="gradient-rotate-90"
              title={locale === 'en' ? 'Rotate gradient 90°' : '顺时针旋转 90°'}
              aria-label={locale === 'en' ? 'Rotate gradient 90°' : '顺时针旋转 90°'}
              onClick={() => onChange(rotateGradientPaint(p, 90, nodeSize))}
            >↻90°</button>
          </div>
          <div
            className="gradient-preview gradient-stop-bar"
            role="listbox"
            aria-label={tr('色标')}
            style={{
              background: `linear-gradient(90deg${gradientCssInterpolation(p.colorInterpolation)},${p.stops.map((s) => `${s.color} ${s.offset * 100}%`).join(',')})`,
            }}
            onPointerDown={event => {
              if ((event.target as Element).closest('button')) return
              const rect = event.currentTarget.getBoundingClientRect()
              if (!rect.width) return
              const nextStop = nearestStopIndex(p.stops, Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)))
              setStopAt(nextStop)
              rememberGradientStop(editor, { channel, stopIndex: nextStop })
            }}
          >
            {p.stops.map((stop, index) => <button type="button" key={index} className="gradient-stop-thumb" aria-pressed={index === stopAt}
              aria-label={`${tr('选择色标')} ${index + 1}`} style={{ left: `${stop.offset * 100}%`, background: stop.color }}
              onClick={() => { setStopAt(index); rememberGradientStop(editor, { channel, stopIndex: index }) }}
              onKeyDown={event => {
                if (interfacePreference.getSnapshot().uiMode !== 'sketch' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !/^[0-9=]$/.test(event.key)) return
                event.preventDefault()
                event.stopPropagation()
                if (event.repeat) return
                const offset = sketchGradientStopOffset(p.stops, index, event.key)
                if (offset !== undefined && offset !== stop.offset) {
                  const moved = { ...stop, offset }
                  const stops = p.stops
                    .map((value, at) => at === index ? moved : value)
                    .sort((a, b) => a.offset - b.offset)
                  setStopAt(Math.max(0, stops.indexOf(moved)))
                  onChange({ ...p, stops })
                }
              }} />)}
          </div>
          {p.stops.map((s, i) => (
            <div className="stop-row" key={i} data-selected={i === stopAt ? 'true' : undefined}>
              <ColorInput
                editor={editor}
                nodeId={bindingNodeId}
                variablePath={stopVariablePath(i)}
                label={`${tr("色标")} ${i + 1}`}
                value={s.color}
                onChange={color => {
                  const stops = p.stops.map((s, k) => k === i ? { ...s, color } : s)
                  onChange(applyGradientStops(p, stops, !figma))
                }}
              />
              <NumberField historyLabel="位置 %" diagnosticFamily={2} unit="percent"
                label={tr("位置 %")} caption="位置"
                value={s.offset * 100}
                min={0}
                max={100}
                onChange={(v) => {
                  const moved = { ...s, offset: v / 100 }
                  const stops = p.stops
                    .map((entry, k) => (k === i ? moved : entry))
                    .sort((a, b) => a.offset - b.offset)
                  setStopAt(Math.max(0, stops.indexOf(moved)))
                  onChange(applyGradientStops(p, stops, !figma))
                }}
              />
              <button
                title={tr("删除色标")}
                disabled={p.stops.length <= 2}
                onClick={() => onChange(applyGradientStops(p, p.stops.filter((_, k) => k !== i), !figma))}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <GradientPresetStrip doc={editor?.state.doc} paint={p} onApply={preset => onChange(applyGradientPreset(p, preset))} />
          <button
            className="text-button"
            onClick={() => {
              const offset = 0.5
              const color = p.stops.length
                ? gradientStopColor(p.stops, offset, p.colorInterpolation, editor?.state.doc.colorManagement?.documentSpace)
                : '#808080'
              onChange(applyGradientStops(p, [...p.stops, { offset, color }].sort((x, y) => x.offset - y.offset), !figma))
            }}
          >{tr("＋ 添加色标")}</button>
        </>
      )}
      {p.kind === 'mesh' && (
        <MeshGradientEditor
          mesh={p.mesh}
          colorSettings={editor?.state.doc.colorManagement}
          editor={editor}
          nodeId={nodeId}
          channel={channel}
          paintId={p.id}
          onChange={mesh => onChange({ ...p, kind: 'mesh', mesh })}
        />
      )}
      {p.kind === 'image' && (
        <>
          {p.video && <VideoFillPreview video={p.video} image={p.image} />}
          {p.video && (
            <div className="video-playback-controls" data-testid="video-playback-controls">
              <label className="check-row">
                <input
                  type="checkbox"
                  data-testid="video-autoplay"
                  checked={!!p.videoSettings?.autoplay}
                  onChange={(e) => onChange({ ...p, videoSettings: { ...p.videoSettings, autoplay: e.target.checked } })}
                />
                {tr('自动播放')}
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  data-testid="video-loop"
                  checked={!!p.videoSettings?.loop}
                  onChange={(e) => onChange({ ...p, videoSettings: { ...p.videoSettings, loop: e.target.checked } })}
                />
                {tr('循环播放')}
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  data-testid="video-muted"
                  checked={!!p.videoSettings?.muted}
                  onChange={(e) => onChange({ ...p, videoSettings: { ...p.videoSettings, muted: e.target.checked } })}
                />
                {tr('静音')}
              </label>
              <div className="field-grid">
                <label>
                  <span>{tr('开始 (s)')}</span>
                  <VideoTrimNumberInput
                    testId="video-trim-start"
                    value={p.videoSettings?.trimStart ?? 0}
                    min={0}
                    max={86400}
                    allowEmpty={false}
                    onCommit={(val) => {
                      const nextStart = val ?? 0
                      const currentStart = p.videoSettings?.trimStart ?? 0
                      const currentEnd = p.videoSettings?.trimEnd
                      const nextEnd = currentEnd !== undefined && currentEnd < nextStart ? nextStart : currentEnd
                      if (nextStart === currentStart && nextEnd === currentEnd) return
                      onChange({ ...p, videoSettings: { ...p.videoSettings, trimStart: nextStart, ...(nextEnd !== undefined ? { trimEnd: nextEnd } : {}) } })
                    }}
                  />
                </label>
                <label>
                  <span>{tr('结束 (s)')}</span>
                  <VideoTrimNumberInput
                    testId="video-trim-end"
                    value={p.videoSettings?.trimEnd}
                    min={p.videoSettings?.trimStart ?? 0}
                    max={86400}
                    placeholder="auto"
                    allowEmpty
                    onCommit={(val) => {
                      if (val === undefined) {
                        if (p.videoSettings?.trimEnd === undefined) return
                        const next = { ...p.videoSettings }
                        delete next.trimEnd
                        onChange({ ...p, videoSettings: next })
                        return
                      }
                      if (val === p.videoSettings?.trimEnd) return
                      onChange({ ...p, videoSettings: { ...p.videoSettings, trimEnd: val } })
                    }}
                  />
                </label>
              </div>
            </div>
          )}
          <HostFileInput
            ref={file}
            accept={RASTER_MIME_ACCEPT}
            title={GIF_FIRST_FRAME_RULE}
            hidden
            onFiles={async (files) => {
              const f = files[0]
              if (f) {
                setImageError('')
                const request = ++imageRequest.current, generation = editor?.sessionGeneration, page = editor?.state.page
                const epoch = editor ? pendingOperationEpoch(editor) : 0
                let pageChanged = false
                const unsubscribe = editor?.subscribe(() => { if (editor.state.page !== page) pageChanged = true })
                const current = () => mounted.current && !pageChanged && request === imageRequest.current &&
                  latestPaint.current.id === p.id && latestPaint.current.kind === 'image' &&
                  (!editor || (editor.sessionGeneration === generation && editor.state.page === page && pendingOperationEpoch(editor) === epoch))
                try {
                  const image = await imageData(f, maxImagePixels, editor?.state?.doc?.colorManagement)
                  if (!current()) return
                  setImageError('')
                  recentImagesStore.record(image.data, f.name)
                  // Replacing the image payload keeps placement mode (Fit/Tile/
                  // Crop transform) and all seven authored adjustments.
                  onChange(replaceImageFill(latestPaint.current, image.data))
                } catch (error) {
                  if (current()) {
                    const detail = error instanceof Error ? error.message : String(error)
                    setImageError(detail)
                    editor?.notify(detail)
                  }
                } finally {
                  unsubscribe?.()
                }
              }
            }}
          />
          <button type="button" className="wide-button" title={GIF_FIRST_FRAME_RULE} onClick={() => file.current?.click()}>
            <ImagePlus size={14} />{p.image ? tr("替换图片") : tr("选择图片")}</button>
          {p.image && !p.video && editor && (
            <div className="image-bitmap-actions" data-testid="bitmap-inspector-actions" style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button
                type="button"
                className="wide-button"
                data-testid="resize-to-original-size"
                onClick={() => {
                  const id = editor.state.selection.length === 1 ? editor.state.selection[0] : undefined
                  void resizeSelectionToOriginalSize(editor, id ? { ids: [id] } : {}).catch(error =>
                    editor.notify(error instanceof Error ? error.message : String(error)),
                  )
                }}
              >
                {tr('原始尺寸')}
              </button>
              <button
                type="button"
                className="wide-button"
                data-testid="edit-bitmap-button"
                onClick={() => {
                  const id = editor.state.selection.length === 1 ? editor.state.selection[0] : undefined
                  if (id && !requestBitmapEdit(editor, id, p.id)) {
                    editor.notify(tr('请选择可编辑的位图图层'))
                  }
                }}
              >
                {tr('编辑位图')}
              </button>
            </div>
          )}
          {p.image && !p.video && editor && (
            <div className="design-ai-actions">
              <button type="button" onClick={() => requestImageAssistant(editor, 'expand')}>{tr("按比例扩图…")}</button>
              <button type="button" onClick={() => requestImageAssistant(editor, 'vectorize')}>{tr("位图转可编辑矢量…")}</button>
            </div>
          )}
          {!p.video && editor && <ImageAiQuickActions editor={editor} />}
          <AppSelect<'cover' | 'contain' | 'stretch'>
            ariaLabel={tr("图片适应方式")}
            value={p.fit === 'contain' || p.fit === 'stretch' ? p.fit : 'cover'}
            disabled={(!!p.transform && !isPureRotatedImageTransform(p.transform)) || (!!p.tile && p.tile.mode !== 'none')}
            options={[
              { value: 'cover', label: tr("填充") },
              { value: 'contain', label: tr("适应") },
              { value: 'stretch', label: tr("拉伸") },
            ]}
            onChange={(fit) => {
              if (editor) releaseImageCropSession(editor)
              if (fit === 'stretch') {
                const { tile: _tile, transform: _transform, ...rest } = p
                onChange({ ...rest, fit: 'stretch' })
              } else onChange(applyImageFillMode(p, fit === 'contain' ? 'fit' : 'fill'))
            }}
          />
          <ImageRotateButtons p={p} onChange={onChange} editor={editor} width={nodeSize?.width ?? 0} height={nodeSize?.height ?? 0} />
          {!!p.tile && p.tile.mode !== 'none' && <section className="pattern-tile" data-testid="pattern-tile-controls">
            <div className="image-adjust-heading">{tr("图案平铺")}</div>
            <div className="field-grid">
              <label aria-label={tr("平铺模式")}>
                <span>{tr("模式")}</span>
                <AppSelect<PatternTile['mode'] | 'none'>
                  ariaLabel={tr("平铺模式")}
                  value={p.tile?.mode ?? 'none'}
                  options={[
                    { value: 'none', label: tr("不平铺") },
                    { value: 'grid', label: tr("规则平铺") },
                    { value: 'stagger_horizontal', label: tr("横错列") },
                    { value: 'stagger_vertical', label: tr("竖错列") },
                  ]}
                  onChange={(mode) => {
                    // 'none' removes the field: documents stay on the legacy
                    // single-placement path (and pre-14 schemas valid).
                    onChange({
                      ...p,
                      tile: mode === 'none' ? undefined : { ...defaultPatternTile(), ...p.tile, mode },
                    })
                  }}
                />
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
                    <TileNumberInput
                      value={tile[field][axis]}
                      min={field === 'size' ? 0 : undefined}
                      placeholder={tr(hint) || '0'}
                      label={tr(label)}
                      hint={tr(hint)}
                      onCommit={raw => {
                        const next: PatternTile = {
                          ...tile,
                          mode: tile.mode === 'none' ? 'grid' : tile.mode,
                          [field]: tile[field].map((_, i) => i === axis ? raw : tile[field][i]) as [number, number],
                        }
                        onChange({ ...p, tile: next })
                      }}
                    />
                  </label>
                )
              })}
              <NumberField
                historyLabel="图案缩放 %"
                diagnosticFamily={11}
                unit="percent"
                label={tr('缩放 %')}
                value={Number((((p.tile?.scale ?? 1) * 100).toFixed(2)))}
                min={1}
                max={1000}
                onChange={v => onChange({
                  ...p,
                  tile: { ...defaultPatternTile(), ...p.tile, scale: Math.max(0.01, Math.min(100, v / 100)) },
                })}
              />
              <NumberField
                historyLabel="图案旋转 °"
                diagnosticFamily={11}
                unit="angle"
                label={tr('旋转 °')}
                value={p.tile?.rotation ?? 0}
                min={-360}
                max={360}
                onChange={v => onChange({
                  ...p,
                  tile: { ...defaultPatternTile(), ...p.tile, rotation: v },
                })}
              />
            </div>
          </section>}
          {p.image && !p.video && <section className="image-adjust">
            <div className="image-adjust-heading">{tr("图片调整")}</div>
            <ImageAdjustControls paint={p} onChange={onChange} editor={editor} />
          </section>}
        </>
      )}
      {p.kind === 'pattern' && (
        <PatternFillControls paint={p} onChange={onChange} editor={editor} nodeId={nodeId} />
      )}
      {p.kind === 'shader' && p.shader && (
        <ShaderControls
          editor={editor ?? undefined}
          disabled={Boolean(
            disabled
            || readOnly
            || editor?.state.busy
            || editor?.interactionActive
            || (editor && isProtectedPage(editor.state.doc, editor.state.page))
            || (editor && ownerNode && isEffectivelyLocked(editor.state.doc, ownerNode.id, editor.parentMap(editor.state.doc))),
          )}
          shader={p.shader}
          onChange={next => onChange({ ...p, shader: next })}
        />
      )}
    </div>
  )
}

function PatternFillControls({
  paint: p,
  onChange,
  editor,
  nodeId,
}: {
  paint: Paint
  onChange: (next: Paint) => void
  editor?: Editor | null
  nodeId?: string
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const pickSession = useSyncExternalStore(subscribePatternSourcePick, patternSourcePickSession)
  const isPicking = !!pickSession && pickSession.paintId === p.id && pickSession.ownerNodeId === nodeId && (!editor || pickSession.editor === editor)
  useEffect(() => {
    if (!isPicking) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelPatternSourcePick()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isPicking])
  useEffect(() => () => {
    const current = patternSourcePickSession()
    if (current && current.paintId === p.id && current.ownerNodeId === nodeId && (!editor || current.editor === editor)) {
      cancelPatternSourcePick()
    }
  }, [editor, nodeId, p.id])
  const tile: PatternTile = {
    ...defaultPatternTile(),
    ...(p.tile ?? {}),
    alignment: p.tile?.alignment ?? ['start', 'start'],
    spacing: p.tile?.spacing ?? [0, 0],
    scale: p.tile?.scale ?? 1,
    rotation: p.tile?.rotation ?? 0,
  }
  const patchTile = (patch: Partial<PatternTile>) => {
    onChange({ ...p, tile: { ...tile, ...patch, mode: (patch.mode ?? tile.mode) === 'none' ? 'grid' : (patch.mode ?? tile.mode) } })
  }
  const candidates = editor ? patternSourceCandidates(editor, nodeId).map(candidate => candidate.node) : []
  const sourceNode = p.sourceNodeId && editor ? editor.state.doc.nodes[p.sourceNodeId] : undefined
  return (
    <section className="pattern-paint-controls" data-testid="pattern-paint-editor">
      <div className="pattern-source-row" style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
        <button
          type="button"
          className="wide-button"
          data-testid="pattern-select-source"
          aria-pressed={isPicking}
          disabled={!editor}
          onClick={() => {
            if (!editor) return
            if (isPicking) {
              cancelPatternSourcePick()
              return
            }
            requestPatternSourcePick({
              editor,
              ownerNodeId: nodeId,
              paintId: p.id,
              onPick: sourceId => onChange({ ...p, sourceNodeId: sourceId, tile }),
            })
          }}
        >
          {isPicking
            ? (en ? 'Click a layer on canvas… (Esc)' : '点击画布上的源对象… (Esc)')
            : sourceNode
              ? (en ? `Source: ${sourceNode.name}` : `源对象：${sourceNode.name}`)
              : (en ? 'Select source' : '选择源对象')}
        </button>
      </div>
      {candidates.length > 0 && (
        <label className="labeled-select" style={{ marginBottom: 6 }}>
          <span>{en ? 'Pattern source' : '图案源图层'}</span>
          <AppSelect
            ariaLabel={en ? 'Pattern source' : '图案源图层'}
            value={p.sourceNodeId ?? ''}
            minMenuWidth={180}
            options={[
              { value: '', label: en ? 'None (select source)' : '未选择源对象' },
              ...candidates.map(c => ({ value: c.id, label: c.name || c.id })),
            ]}
            onChange={nextId => {
              if (!nextId) {
                const copy = { ...p }
                delete copy.sourceNodeId
                onChange(copy)
              } else {
                onChange({ ...p, sourceNodeId: nextId, tile })
              }
            }}
          />
        </label>
      )}
      <div className="field-grid">
        <label className="labeled-select">
          <span>{en ? 'Tile type' : '平铺类型'}</span>
          <AppSelect<PatternTile['mode']>
            ariaLabel={en ? 'Tile type' : '平铺类型'}
            value={tile.mode === 'none' ? 'grid' : tile.mode}
            options={[
              { value: 'grid', label: en ? 'Grid' : '网格 (Grid)' },
              { value: 'stagger_horizontal', label: en ? 'Hexagonal (Horizontal)' : '水平六边形' },
              { value: 'stagger_vertical', label: en ? 'Hexagonal (Vertical)' : '垂直六边形' },
            ]}
            onChange={mode => patchTile({ mode })}
          />
        </label>
        <NumberField
          historyLabel="图案缩放 %"
          diagnosticFamily={11}
          unit="percent"
          label={en ? 'Scale %' : '缩放 %'}
          value={Number(((tile.scale ?? 1) * 100).toFixed(2))}
          min={1}
          max={1000}
          onChange={v => patchTile({ scale: Math.max(0.01, Math.min(100, v / 100)) })}
        />
        <NumberField
          historyLabel="图案间距 X"
          diagnosticFamily={11}
          unit="length"
          label={en ? 'Spacing X' : '水平间距'}
          value={tile.spacing?.[0] ?? 0}
          min={0}
          max={10000}
          onChange={v => patchTile({ spacing: [Math.max(0, v), tile.spacing?.[1] ?? 0] })}
        />
        <NumberField
          historyLabel="图案间距 Y"
          diagnosticFamily={11}
          unit="length"
          label={en ? 'Spacing Y' : '垂直间距'}
          value={tile.spacing?.[1] ?? 0}
          min={0}
          max={10000}
          onChange={v => patchTile({ spacing: [tile.spacing?.[0] ?? 0, Math.max(0, v)] })}
        />
        <label className="labeled-select">
          <span>{en ? 'Horizontal align' : '水平对齐'}</span>
          <AppSelect<'start' | 'center' | 'end'>
            ariaLabel={en ? 'Horizontal alignment' : '图案水平对齐'}
            value={tile.alignment?.[0] ?? 'start'}
            options={[
              { value: 'start', label: en ? 'Start' : '起点' },
              { value: 'center', label: en ? 'Center' : '居中' },
              { value: 'end', label: en ? 'End' : '终点' },
            ]}
            onChange={value => patchTile({ alignment: [value, tile.alignment?.[1] ?? 'start'] })}
          />
        </label>
        <label className="labeled-select">
          <span>{en ? 'Vertical align' : '垂直对齐'}</span>
          <AppSelect<'start' | 'center' | 'end'>
            ariaLabel={en ? 'Vertical alignment' : '图案垂直对齐'}
            value={tile.alignment?.[1] ?? 'start'}
            options={[
              { value: 'start', label: en ? 'Start' : '起点' },
              { value: 'center', label: en ? 'Center' : '居中' },
              { value: 'end', label: en ? 'End' : '终点' },
            ]}
            onChange={value => patchTile({ alignment: [tile.alignment?.[0] ?? 'start', value] })}
          />
        </label>
        <NumberField
          historyLabel="图案旋转 °"
          diagnosticFamily={11}
          unit="angle"
          label={en ? 'Rotation °' : '旋转 °'}
          value={tile.rotation ?? 0}
          min={-360}
          max={360}
          onChange={v => patchTile({ rotation: v })}
        />
      </div>
    </section>
  )
}

const RANGE_ADJUST_KEYS = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
])

function ImageAdjustControls({ paint, onChange, editor }: { paint: Paint; onChange: (next: Paint) => void; editor?: Editor | null }) {
  const { tr } = usePropertyText()
  const adjust = { ...defaultImageAdjust(), ...paint.adjust }
  // One continuous drag is one undo step. Track transaction ownership so
  // pointer release outside, window blur, Escape or popover unmount never
  // leaves `editor.interactionActive` stuck or commits a cancelled slider.
  const activeSession = useRef<{ editor: Editor; session: number } | null>(null)
  const dragPointer = useRef<number | null>(null)
  const dragTarget = useRef<{ target: HTMLInputElement; baseValue: number } | null>(null)
  const cancelledPointer = useRef<{ pointerId: number; baseValue: number } | null>(null)
  const [livePreview, setLivePreview] = useState<{ key: (typeof IMAGE_ADJUST_FIELDS)[number]['key']; value: number } | null>(null)
  const editorRef = useRef(editor)
  editorRef.current = editor
  const begin = () => {
    const currentEditor = editorRef.current
    if (!currentEditor || currentEditor.interactionActive) return false
    currentEditor.begin('调整图片')
    if (!currentEditor.interactionActive) return false
    activeSession.current = { editor: currentEditor, session: currentEditor.sessionGeneration }
    return true
  }
  const finish = (cancel: boolean, suppressRemaining = false) => {
    const owner = activeSession.current
    const pointerId = dragPointer.current
    const targetInfo = dragTarget.current
    activeSession.current = null
    dragPointer.current = null
    dragTarget.current = null
    if (cancel && suppressRemaining && pointerId !== null && targetInfo) {
      cancelledPointer.current = { pointerId, baseValue: targetInfo.baseValue }
      try {
        if (targetInfo.target.hasPointerCapture?.(pointerId)) targetInfo.target.releasePointerCapture(pointerId)
      } catch (error) { void error }
      targetInfo.target.value = String(targetInfo.baseValue)
    } else if (pointerId !== null && cancelledPointer.current?.pointerId === pointerId) {
      cancelledPointer.current = null
    }
    setLivePreview(null)
    if (!owner || owner.editor.sessionGeneration !== owner.session || !owner.editor.interactionActive) return
    if (cancel) owner.editor.cancel()
    else owner.editor.commit()
  }
  const end = () => finish(false)
  const cancel = (suppressRemaining = false) => finish(true, suppressRemaining)
  useEffect(() => {
    const onPointerUp = (event: PointerEvent) => {
      if (cancelledPointer.current?.pointerId === event.pointerId) {
        cancelledPointer.current = null
        return
      }
      if (dragPointer.current !== null && dragPointer.current === event.pointerId) end()
    }
    const onPointerCancel = (event: PointerEvent) => {
      if (cancelledPointer.current?.pointerId === event.pointerId) {
        cancelledPointer.current = null
        return
      }
      if (dragPointer.current !== null && dragPointer.current === event.pointerId) cancel(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      if (!activeSession.current && dragPointer.current === null) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation?.()
      cancel(dragPointer.current !== null)
    }
    const onWindowBlur = () => cancel(dragPointer.current !== null)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onWindowBlur)
      cancelledPointer.current = null
      cancel(false)
    }
  }, [editor])
  return <div className="field-grid image-adjust-sliders" data-testid="image-adjust-controls">
    {IMAGE_ADJUST_FIELDS.map(({ key, zh }) => {
      const value = Math.round((adjust[key] ?? 0) * 100)
      const shownValue = livePreview?.key === key ? livePreview.value : value
      const set = (percent: number) => onChange({ ...paint, adjust: updateImageAdjustField(paint.adjust, key, percent) })
      return <label key={key} className="adjust-row" aria-label={tr(zh)} title={tr('双击复位')} onDoubleClick={() => { begin(); set(0); end() }}>
        <span>{tr(zh)}</span>
        <input type="range" min={-100} max={100} step={1} value={shownValue}
          onPointerDown={event => {
            if (event.button !== 0 || event.isPrimary === false) return
            cancelledPointer.current = null
            if (!begin()) return
            dragPointer.current = event.pointerId
            dragTarget.current = { target: event.currentTarget, baseValue: value }
            capturePointerIds(event.currentTarget, [event.pointerId])
          }}
          onPointerUp={event => {
            if (cancelledPointer.current?.pointerId === event.pointerId) {
              cancelledPointer.current = null
              return
            }
            if (dragPointer.current === event.pointerId) end()
          }}
          onPointerCancel={event => {
            if (cancelledPointer.current?.pointerId === event.pointerId) {
              cancelledPointer.current = null
              return
            }
            if (dragPointer.current === event.pointerId) cancel(false)
          }}
          onLostPointerCapture={event => {
            if (dragPointer.current === event.pointerId) cancel(true)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              if (!activeSession.current && dragPointer.current === null) return
              event.preventDefault()
              event.stopPropagation()
              cancel(dragPointer.current !== null)
              return
            }
            if (event.metaKey || event.ctrlKey || event.altKey || !RANGE_ADJUST_KEYS.has(event.key)) return
            cancelledPointer.current = null
            if (dragPointer.current !== null) return
            begin()
          }}
          onKeyUp={() => { if (dragPointer.current === null) end() }}
          onBlur={() => { if (activeSession.current || dragPointer.current !== null) cancel(dragPointer.current !== null) }}
          onChange={event => {
            if (cancelledPointer.current) {
              event.currentTarget.value = String(cancelledPointer.current.baseValue)
              return
            }
            const next = Number(event.target.value)
            if (activeSession.current || dragPointer.current !== null) setLivePreview({ key, value: next })
            set(next)
          }}
          onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); begin(); set(0); end() }} />
        <span className="adjust-value">{shownValue}</span>
      </label>
    })}
    <button type="button" onClick={() => onChange({ ...paint, adjust: undefined })}>{tr('重置调整')}</button>
  </div>
}

/** Video trim time fields keep a local draft while typing so multi-digit values
 * like "10" never clamp mid-entry into "50" or spam Undo (#5019). */
function VideoTrimNumberInput({
  testId,
  value,
  min,
  max,
  placeholder,
  allowEmpty,
  onCommit,
}: {
  testId: string
  value: number | undefined
  min: number
  max: number
  placeholder?: string
  allowEmpty: boolean
  onCommit: (next: number | undefined) => void
}) {
  const formatted = value !== undefined ? String(value) : ''
  const [draft, setDraft] = useState(formatted)
  const draftRef = useRef(formatted)
  useEffect(() => {
    draftRef.current = formatted
    setDraft(formatted)
  }, [formatted])
  const commit = () => {
    const raw = draftRef.current.trim()
    if (!raw) {
      if (allowEmpty) {
        draftRef.current = ''
        setDraft('')
        onCommit(undefined)
      } else {
        draftRef.current = formatted
        setDraft(formatted)
      }
      return
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
      draftRef.current = formatted
      setDraft(formatted)
      return
    }
    const clamped = Math.min(max, Math.max(min, parsed))
    const nextText = String(clamped)
    draftRef.current = nextText
    setDraft(nextText)
    onCommit(clamped)
  }
  return (
    <input
      type="number"
      data-testid={testId}
      min={min}
      max={max}
      step={0.1}
      placeholder={placeholder}
      value={draft}
      onChange={event => {
        draftRef.current = event.target.value
        setDraft(event.target.value)
      }}
      onBlur={commit}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
          event.currentTarget.blur()
        } else if (event.key === 'Escape' && draftRef.current !== formatted) {
          event.preventDefault()
          event.stopPropagation()
          draftRef.current = formatted
          setDraft(formatted)
          event.currentTarget.blur()
        }
      }}
    />
  )
}

/** Tile sliders commit once per edit, not once per keystroke. */
function TileNumberInput({ value, min, placeholder, label, hint, onCommit }: {
  value: number; min?: number; placeholder: string; label: string; hint: string; onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = () => {
    const next = Number(draft)
    if (!draft.trim() || !Number.isFinite(next) || (min !== undefined && next < min)) { setDraft(String(value)); return }
    onCommit(next)
  }
  return <input
    type="number"
    step={1}
    min={min}
    placeholder={placeholder}
    aria-label={label}
    title={hint}
    value={draft}
    onChange={event => setDraft(event.target.value)}
    onBlur={commit}
    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit() } }}
  />
}

function ImageRotateButtons({ p, onChange, editor, width, height }: {
  p: Paint
  onChange: (next: Paint) => void
  editor?: Editor | null
  width: number
  height: number
}) {
  const { tr } = usePropertyText()
  const disabled = !p.image || !!p.video || (!!p.tile && p.tile.mode !== 'none')
  const rotate = (clockwise: boolean) => {
    if (disabled || !p.image) return
    const imageSource = editor && p.image ? rasterUri(editor.state.doc, p.image) ?? p.image : p.image
    const natural = p.transform ? undefined : dataUrlImageSize(imageSource)
    const frameWidth = width > 0 ? width : natural?.width ?? 1
    const frameHeight = height > 0 ? height : natural?.height ?? 1
    const base = p.transform ?? (() => {
      try {
        return materializedImageTransform(p, frameWidth, frameHeight, natural)
      } catch {
        return [1, 0, 0, 1, 0, 0] as Matrix
      }
    })()
    const next = rotateImageTransform(base, frameWidth, frameHeight, clockwise, imageFillMode(p) === 'fit' ? 'contain' : 'cover')
    if (editor) releaseImageCropSession(editor)
    const rotated: Paint = { ...p, transform: next }
    if (rotated.tile) delete rotated.tile
    onChange(rotated)
  }
  return (
    <div className="image-rotate-actions" role="group" aria-label={tr('图片旋转')} data-testid="image-rotate-actions" style={{ display: 'flex', gap: 6 }}>
      <button type="button" data-testid="image-rotate-left" aria-label={tr('逆时针旋转图片 90°')}
        title={tr('逆时针旋转 90°')} disabled={disabled} onClick={() => rotate(false)}>⟲</button>
      <button type="button" data-testid="image-rotate-right" aria-label={tr('顺时针旋转图片 90°')}
        title={tr('顺时针旋转 90°')} disabled={disabled} onClick={() => rotate(true)}>⟳</button>
    </div>
  )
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
                if (!requestImageCrop(editor, selectedId, p.id)) editor.notify(tr('请选中可裁剪的图片图层'))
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

export function PencilCapSection({ editor, cap }: { editor: Editor; cap: PencilCap }) {
  const { tr } = usePropertyText()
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
