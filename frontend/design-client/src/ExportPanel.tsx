import { ExportLivePreview } from './ExportLivePreview'
import { dismissModalBackdrop, modalKeyDown, modalPopoverOwnsNode, useModalEscape, useModalOwnership, wrapModalTabFocus } from './modal-keyboard'
import { ExportRegionPicker } from './ExportRegionPicker'
import { defaultExportRegion, exportPixelSize, sketchExportArtboards } from './export-pixel-size'
import { beginEditorAction } from './editor-action-route'
import { CanvasAction, ActionSource, ActionOutcome, ActionReason } from './canvas-action-diagnostics'
import { desktopPet } from './desktop-pet'
import { validateSvgOptions, svgFileBytes } from './export-options'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { useInterfacePreferences } from './interface-preference'
import type { Editor } from './engine'
import { immutableDocument } from './immutable-document'
import type { DesignDocument, Matrix } from './model'
import {
  figmaSliceIncludesPageBackground,
  fitSketchExport,
  pdfVectorIssues,
  readSliceBackgroundColor,
  readSliceIncludedLayerIds,
  readSliceLayerMode,
  selectionExportTarget,
  setSketchExportTrim,
  sketchExportScale,
  sketchTrimsExport,
  sliceExportTarget,
  sliceParentContainerId,
  sliceRegionTarget,
  type ExportTarget,
} from './export-metadata'
import { pageCandidateSliceLayers } from './slice-export-layers'
import {
  artboardBatchFormatLabel,
  parseExportScaleInput,
  renameDimensionScaleAsset,
  supportsArtboardBatchFormat,
  type ExportDimensionScale,
} from './export-panel-scale'
import { translateProperty } from './property-interface-messages'
import { resourceLimits } from './resource-budget'
import { scene, unionBounds } from './geometry'
import { fitBounds } from './canvas-camera'
import { commitExportEdits } from './export-ownership'
import { useFigExportReview } from './FigExportReview'
import { DEFAULT_SKETCH_MESH_RASTER_SIZE, sketchExportMeshPresent, useSketchExportReview } from './SketchExportReview'
import { figPresetOmissionMessage } from './file-menu-messages'
import { sketchCompatibilityFailure, sketchExportBlockedLayers, sketchExportFailureNotice, sketchExportFailureText, sketchExportFallbackKind, sketchExportNoticeText } from './sketch-export-failure-text'
import { sketchSelectionDedupedFontsReadyText } from './sketch-compat-messages'
import { kernelBudgetFailureText } from './canvas-status-label'
import { figCompatibilityFailure, figExportDiscardableRefusal, figExportFailureNotice, figExportFailureText } from './fig-export-failure-text'
import { presentExportError } from './export-error-text'
import { supportsAvifEncode } from './export'
import { isSketchImageAppearanceRefusal, type SketchImageAppearancePrompt } from './sketch-image-appearance-refusal'
import { ExportRefusalChoiceDialog, type ExportRefusalChoicePrompt } from './ExportRefusalChoiceDialog'
import { desktopBridge } from './desktop'
import { createSvgArtifact } from './svg-artifact'
import { reportDesktopProgress } from './desktop-progress'
import { ExportPresetsManager } from './ExportPresetsManager'
import { AppSelect } from './AppSelect'
import { applyExportPresetToNode, useExportPresets, type ExportPreset } from './export-presets'
import { svgExportFileName, uniqueExportPath } from './export-names'
import { commitPendingEdits } from './pending-edits'
import { ColorSwatchPicker } from './ColorInput'
import { revealSavedExport, saveMultipleExports, saveSingleExport } from './export-delivery'
import {
  DEFAULT_JPEG_MATTE,
  needsCustomJpegTranscode,
  needsCustomPngTranscode,
  needsLossyWebpTranscode,
  normalizeMatteHex,
  transcodePngBlob,
} from './export-transcode'
import {
  APPROXIMATE_HTML_NOTICE_EN,
  APPROXIMATE_HTML_NOTICE_ZH,
  fitHtmlPreview,
  HTML_PREVIEW_FALLBACK_WIDTH,
  sandboxedCodePreview,
} from './html-handoff-utils'
import { copyDesignTailwindHtml, exportDesignTailwindZip } from './tailwind-handoff'
import { exportDesignCode, type CodeExportOptions } from './automation/export'
import { InteractiveCodePreview } from './InteractiveCodePreview'
import { codePreviewSourceFromDesignCode } from './code-preview-source'
import { KernelClient } from './kernel/client'
import {
  defaultMotionFps,
  encodeDesktopFrames,
  motionClipExportDurationMs,
  motionClipExportPlan,
  motionFileName,
  MOTION_PREVIEW_HEIGHT,
  MOTION_PREVIEW_WIDTH,
  MOTION_VIDEO_FPS_OPTIONS,
  resolveMotionFpsForClip,
  useVideoEncodeAvailable,
} from './motion-video'
import { mixMotionAudio } from './motion-audio'

const AllAssetsExport = lazy(() => import('./AllAssetsExport').then(module => ({ default: module.AllAssetsExport })))
type Asset = { name: string; url: string; blob: Blob; width: number; height: number; scale: number; pdf: boolean; pdfVector: boolean }

/** Everything that changes the bytes or range of the current preview. The
 * panel clears its download links when this key differs from the request the
 * links were generated for, instead of leaving last-run files downloadable. */
export function exportRequestKey(input: {
  kind: ExportTarget['kind'] | 'assets'
  selection: readonly string[]
  page: string
  documentId: string
  version: number
  format: string
  scales: readonly number[]
  dimensionScales?: readonly ExportDimensionScale[]
  padding: string
  region: { x: string; y: string; width: string; height: string }
  sliceTransform?: readonly number[]
  gamut: string
  jpegQuality: number
  jpegMatteColor?: string
  webpLossless?: boolean
  webpQuality?: number
  saveForWeb?: boolean
  interlacePng?: boolean
  progressiveJpeg?: boolean
  sliceGroupOnly?: boolean
  sliceSpecifiedOnly?: boolean
  sliceIncludedLayerIds?: readonly string[]
  sliceUseBg?: boolean
  sliceBgColor?: string
  selectedSliceId?: string
  trimTransparentPixels?: boolean
  figmaTarget: string
  pngDepth?: 8 | 16
  exportArtboards?: boolean
  chosenArtboards?: readonly string[] | null
  svgScale?: string
  svgPrecision?: string
  svgCompression?: string
  svgTextMode?: string
  svgEmbedFonts?: boolean
  svgIncludeId?: boolean
  svgSimplifyStroke?: boolean
  transparentBackground?: boolean
}): string {
  return JSON.stringify({
    kind: input.kind,
    selection: input.kind === 'selection' ? [...input.selection] : [],
    page: input.page,
    documentId: input.documentId,
    version: input.version,
    format: input.format,
    scales: [...input.scales].sort((a, b) => a - b),
    ...(input.dimensionScales?.length
      ? { dimensionScales: input.dimensionScales.map(item => `${item.value}${item.unit}`).sort() }
      : {}),
    padding: input.kind === 'page' ? input.padding : '',
    region: input.kind === 'slice' ? input.region : '',
    sliceTransform: input.kind === 'slice' ? input.sliceTransform ?? [] : [],
    gamut: input.gamut,
    jpegQuality: input.jpegQuality,
    jpegMatteColor: input.jpegMatteColor ?? null,
    webpLossless: input.webpLossless ?? null,
    webpQuality: input.webpQuality ?? null,
    ...(input.saveForWeb ? { saveForWeb: true } : {}),
    ...(input.format === 'png' && input.interlacePng ? { interlacePng: true } : {}),
    ...(input.format === 'jpeg' && input.progressiveJpeg ? { progressiveJpeg: true } : {}),
    sliceGroupOnly: input.sliceGroupOnly ?? null,
    ...(input.sliceSpecifiedOnly ? { sliceSpecifiedOnly: true, sliceIncludedLayerIds: [...(input.sliceIncludedLayerIds ?? [])] } : {}),
    sliceUseBg: input.sliceUseBg ?? null,
    sliceBgColor: input.sliceBgColor ?? null,
    selectedSliceId: input.selectedSliceId ?? null,
    trimTransparentPixels: input.trimTransparentPixels === true,
    figmaTarget: input.figmaTarget,
    pngDepth: input.format === 'png' ? (input.pngDepth ?? 8) : '',
    exportArtboards: supportsArtboardBatchFormat(input.format) ? Boolean(input.exportArtboards) : false,
    chosenArtboards: supportsArtboardBatchFormat(input.format) && input.exportArtboards
      ? [...(input.chosenArtboards ?? [])]
      : [],
    svg: input.format === 'svg'
      ? [
          input.svgScale,
          input.svgPrecision,
          input.svgCompression,
          input.svgTextMode,
          input.svgEmbedFonts,
          input.svgIncludeId === true,
          input.svgSimplifyStroke !== false,
        ]
      : '',
    ...(input.transparentBackground ? { transparentBackground: true } : {}),
  })
}

/** Invalidation key for MP4/WebM motion exports, decoupled from still-image
 * format selection so video downloads stay intact until the document, page,
 * selected clip, or frame rate changes. */
export function motionExportRequestKey(input: {
  documentId: string
  page: string
  version: number
  clipId: string
  fps: number
}): string {
  return JSON.stringify({
    mode: 'motion',
    documentId: input.documentId,
    page: input.page,
    version: input.version,
    clipId: input.clipId,
    fps: input.fps,
  })
}

function snapshotExportDocument(doc: DesignDocument): DesignDocument {
  return immutableDocument(doc) ? Object.freeze({ ...doc }) : structuredClone(doc)
}

/** Fit a generated HTML scene into the export dialog preview: the iframe keeps
 * the authored scene width so its document has no horizontal scroll, then the
 * frame is scaled down to the available card width. */
function HtmlPreviewFrame({ title, srcDoc, width, height }: { title: string; srcDoc: string; width: number; height: number }) {
  const host = useRef<HTMLDivElement>(null)
  const [hostWidth, setHostWidth] = useState(HTML_PREVIEW_FALLBACK_WIDTH)
  useEffect(() => {
    const element = host.current
    if (!element) return
    const measure = () => {
      const next = element.clientWidth
      if (next > 0) setHostWidth(next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const fit = fitHtmlPreview(width, height, hostWidth)
  return (
    <div
      ref={host}
      className="html-preview-frame"
      data-testid="export-html-preview"
      data-preview-scale={fit.scale}
      data-preview-width={fit.width}
      data-preview-height={fit.height}
      style={{
        position: 'relative',
        width: '100%',
        height: fit.viewportHeight,
        marginTop: 8,
        border: '1px solid var(--workspace-border)',
        borderRadius: 6,
        background: '#fff',
        overflow: 'hidden',
      }}
    >
      <iframe
        title={title}
        sandbox=""
        srcDoc={srcDoc}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: fit.frameWidth,
          height: Math.ceil(fit.frameHeight),
          border: 0,
          display: 'block',
          background: '#fff',
          transform: fit.scale < 1 ? `scale(${fit.scale})` : undefined,
          transformOrigin: 'top left',
        }}
      />
    </div>
  )
}

export function ExportPanel({ editor, onClose, exportSelectedSketch, initialTarget, onOpenFramesPdf, onSketchImageAppearanceRefusal }: {
  editor: Editor; onClose: () => void; exportSelectedSketch?:()=>Promise<string|undefined>
  initialTarget?: 'assets' | 'selection-presets' | 'page'
  onOpenFramesPdf?: () => void
  /** Selection export parity with the File menu: offer the appearance-baking choice. */
  onSketchImageAppearanceRefusal?: (prompt: SketchImageAppearancePrompt) => void
}) {
  const s = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, selection: panel.selection, version: panel.version }),
  )
  const { locale, uiMode } = useInterfacePreferences()
  const tx = (zh: string, en: string) => locale === 'en' ? en : zh
  const selectionPresets = initialTarget === 'selection-presets'
  const [expandedFullExport, setExpandedFullExport] = useState(false)
  const compactFigmaAssets = uiMode === 'figma' && (initialTarget === 'assets' || initialTarget === 'selection-presets') && !expandedFullExport
  const [kind, setKind] = useState<ExportTarget['kind'] | 'assets'>(initialTarget === 'page' ? 'page' : initialTarget ? 'assets' : s.selection.length ? 'selection' : 'page')
  const [pickCanvas,setPickCanvas]=useState<HTMLElement|null>(null)
  const picking=useRef(false)
  const stopPicking=useCallback(()=>{picking.current=false;setPickCanvas(null)},[])
  const [padding, setPadding] = useState('40')
  const [region, setRegion] = useState(() => {
    const b = defaultExportRegion(s.doc, s.page, s.selection)
    return { x: String(b.x), y: String(b.y), width: String(b.width), height: String(b.height) }
  })
  const [format, setFormat] = useState<'png'|'jpeg'|'webp'|'avif'|'tiff'|'heic'|'pdf'|'pdf-vector'|'svg'|'sketch'|'fig'|'fd'>('png')
  const [pngDepth, setPngDepth] = useState<8 | 16>(() => editor.state.doc.colorManagement ? 16 : 8)
  const [exportArtboards, setExportArtboards] = useState(false)
  const [chosenArtboards, setChosenArtboards] = useState<string[] | null>(null)
  const [jpegQuality, setJpegQuality] = useState(100)
  const [jpegQualityDraft, setJpegQualityDraft] = useState('100')
  const [jpegMatteColor, setJpegMatteColor] = useState(DEFAULT_JPEG_MATTE)
  const [webpLossless, setWebpLossless] = useState(true)
  const [webpQuality, setWebpQuality] = useState(90)
  const [webpQualityDraft, setWebpQualityDraft] = useState('90')
  const [saveForWeb, setSaveForWeb] = useState(false)
  const [interlacePng, setInterlacePng] = useState(false)
  const [progressiveJpeg, setProgressiveJpeg] = useState(false)
  const [transparentBackground, setTransparentBackground] = useState(false)
  const [selectedSliceId, setSelectedSliceId] = useState('')
  const [sliceGroupOnly, setSliceGroupOnly] = useState(false)
  const [sliceSpecifiedOnly, setSliceSpecifiedOnly] = useState(false)
  const [sliceIncludedIds, setSliceIncludedIds] = useState<string[]>([])
  const [sliceUseBg, setSliceUseBg] = useState(false)
  const [sliceBgColor, setSliceBgColor] = useState('#ffffff')
  const [customSliceTrim, setCustomSliceTrim] = useState(false)
  const [revealToken, setRevealToken] = useState<string | null>(null)
  const [htmlPreviewOpen, setHtmlPreviewOpen] = useState(false)
  const [interactivePreviewOpen, setInteractivePreviewOpen] = useState(false)
  const [figmaTarget, setFigmaTarget] = useState<'document' | import('./export').FigmaPngTarget>('document')
  const desktop = desktopBridge()
  const hasNativeSave = Boolean(desktop?.saveExportFile)
  const hasNativeFolder = Boolean(desktop?.saveExportFolder)
  const canvasSlices = useMemo(() => {
    const pageObj = s.doc.pages.find(p => p.id === s.page)
    if (!pageObj) return []
    const out: { id: string; name: string; hasGroup: boolean }[] = []
    const queue = [...pageObj.children]
    while (queue.length) {
      const id = queue.shift()!
      const n = s.doc.nodes[id]
      if (!n) continue
      if (n.kind === 'slice') out.push({ id: n.id, name: n.name || 'Slice', hasGroup: Boolean(sliceParentContainerId(s.doc, n.id)) })
      for (const child of n.children) queue.push(child)
    }
    return out
  }, [s.doc, s.page])
  const selectedSliceInfo = canvasSlices.find(item => item.id === selectedSliceId)
  const selectedSliceNode = selectedSliceId ? s.doc.nodes[selectedSliceId] : undefined
  const selectedSliceTransform = useMemo<Matrix | undefined>(() => {
    if (!selectedSliceId || !selectedSliceInfo) return undefined
    try { return sliceExportTarget(s.doc, selectedSliceId).transform } catch { return undefined }
  }, [s.doc, selectedSliceId, selectedSliceInfo])
  const sliceCandidateLayers = useMemo(
    () => (kind === 'slice' && selectedSliceInfo && sliceSpecifiedOnly
      ? pageCandidateSliceLayers(s.doc, s.page, selectedSliceId)
      : []),
    [kind, selectedSliceInfo, sliceSpecifiedOnly, s.doc, s.page, selectedSliceId],
  )
  const selectionTrimNodes = kind === 'selection'
    ? s.selection.flatMap(id => { const node = s.doc.nodes[id]; return node ? [node] : [] })
    : []
  const selectionTrimStates = selectionTrimNodes.map(node => sketchTrimsExport(s.doc, node))
  const selectionTrimChecked = selectionTrimStates.length > 0 && selectionTrimStates.every(Boolean)
  const selectionTrimMixed = selectionTrimStates.some(Boolean) && !selectionTrimChecked
  const trimTransparentPixels = kind === 'selection' ? selectionTrimChecked
    : kind === 'slice' ? (selectedSliceNode ? sketchTrimsExport(s.doc, selectedSliceNode) : customSliceTrim)
      : false
  const trimTransparentMixed = kind === 'selection' && selectionTrimMixed
  const showTrimTransparentPixels = uiMode === 'sketch' &&
    ((kind === 'selection' && selectionTrimNodes.length > 0) || kind === 'slice') &&
    format !== 'sketch' && format !== 'fig' && format !== 'fd' && format !== 'pdf-vector'
  const withExportTrim = (target: ExportTarget): ExportTarget =>
    showTrimTransparentPixels && trimTransparentPixels && (target.kind === 'selection' || target.kind === 'slice')
      ? { ...target, trimTransparentPixels: true }
      : target
  const [gamut, setGamut] = useState<'srgb' | 'display-p3'>('srgb')
  const [svgScale, setSvgScale] = useState('1')
  const [embedFonts, setEmbedFonts] = useState(false)
  const [textMode, setTextMode] = useState<'outlines' | 'editable'>('outlines')
  const [precision, setPrecision] = useState('')
  const [compression, setCompression] = useState<'none' | 'gzip'>('none')
  const [svgIncludeId, setSvgIncludeId] = useState(false)
  const [svgSimplifyStroke, setSvgSimplifyStroke] = useState(true)
  const [scales, setScales] = useState(() => {
    if(!exportSelectedSketch || !s.selection.length)return [1,2,3]
    const w=Number(region.width),h=Number(region.height)
    let scale=1
    while(scale>0.001 && (w*scale>resourceLimits().maxExportSide || h*scale>resourceLimits().maxExportSide || w*h*scale*scale>resourceLimits().maxPreviewPixels))scale/=2
    return [scale]
  })
  const [dimensionScales, setDimensionScales] = useState<ExportDimensionScale[]>([])
  const [customScale, setCustomScale] = useState('')
  const hasSelectedScale = scales.length > 0 || dimensionScales.length > 0
  const [assets, setAssets] = useState<Asset[]>([])
  const [busy, setBusy] = useState(false)
  const figReview = useFigExportReview(locale, editor)
  const sketchReview = useSketchExportReview(locale)
  const [status, setStatus] = useState('')
  const [showPresetManager, setShowPresetManager] = useState(false)
  const exportPresets = useExportPresets()
  const applyPresetInDialog = (preset: ExportPreset) => {
    if (kind === 'selection' && s.selection.length && commitPendingEdits(editor)) {
      editor.updateProperties(s.selection, (target, doc) => {
        applyExportPresetToNode(doc, target, preset)
      }, '应用导出预设')
    }
    const nextScales = [...new Set(preset.items.map(item => item.scale).filter(v => Number.isFinite(v) && v >= 0.001 && v <= 128))]
    if (nextScales.length) setScales(nextScales)
    const firstFmt = preset.items[0]?.format
    const dialogPresetFormats = ['png', 'jpeg', 'webp', 'avif', 'tiff', 'heic', 'pdf', 'pdf-vector', 'svg'] as const
    const isDialogPresetFormat = (value: string): value is (typeof dialogPresetFormats)[number] =>
      (dialogPresetFormats as readonly string[]).includes(value)
    if (firstFmt && isDialogPresetFormat(firstFmt)) {
      setFormat(firstFmt)
    }
    setStatus(tx(`已应用导出预设「${preset.name}」`, `Applied export preset "${preset.name}".`))
  }
  const request = useRef<AbortController | null>(null)
  const sketchAppearancePrompt = useRef<SketchImageAppearancePrompt | null>(null)
  const [refusalChoice, setRefusalChoice] = useState<ExportRefusalChoicePrompt | null>(null)
  const [refusalChoiceBusy, setRefusalChoiceBusy] = useState(false)
  const urls = useRef<string[]>([])
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const capturedReturnFocus = useRef(false)
  const backdropPointerDismissed = useRef(false)
  useLayoutEffect(() => {
    if (capturedReturnFocus.current) return
    capturedReturnFocus.current = true
    // Capture after the placeholder/opener handoff commits so a loading
    // placeholder's close button is never mistaken for the real opener.
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (active instanceof HTMLElement && active !== document.body) returnFocusRef.current = active
  }, [])
  useModalOwnership(dialog, closeButton, returnFocusRef.current, !pickCanvas && !compactFigmaAssets)
  useLayoutEffect(() => {
    if (!compactFigmaAssets || pickCanvas) return
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      const opener = returnFocusRef.current
      if (opener?.isConnected && opener !== document.body && !opener.closest('[inert]')) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [compactFigmaAssets, pickCanvas])
  useModalEscape(!pickCanvas, onClose)
  const videoReady = useVideoEncodeAvailable()
  const pageClips = (s.doc.animations || []).filter(clip => clip.pageId === s.page)
  const [selectedClipId, setSelectedClipId] = useState('')
  const pageClip = pageClips.find(clip => clip.id === selectedClipId) || pageClips[0]
  const pageClipExportMs = pageClip ? motionClipExportDurationMs(pageClip) : 1000
  const [motionFps, setMotionFps] = useState(() => defaultMotionFps(pageClipExportMs))
  const fpsChosenByUser = useRef(false)
  useEffect(() => {
    setMotionFps(current => resolveMotionFpsForClip(current, pageClipExportMs, fpsChosenByUser.current))
  }, [pageClip?.id, pageClipExportMs])
  const release = useCallback(() => {
    for (const url of urls.current) URL.revokeObjectURL(url)
    urls.current = []
  }, [])
  const commitQualityDraft = (field: 'jpeg' | 'webp', raw: string) => {
    const trimmed = raw.trim()
    const value = trimmed === '' ? NaN : Number(trimmed)
    const current = field === 'jpeg' ? jpegQuality : webpQuality
    const min = 1
    const max = field === 'jpeg' ? 100 : 99
    if (!Number.isFinite(value)) {
      if (field === 'jpeg') setJpegQualityDraft(String(current))
      else setWebpQualityDraft(String(current))
      return
    }
    const next = Math.max(min, Math.min(max, Math.round(value)))
    if (next === current) {
      if (field === 'jpeg') setJpegQualityDraft(String(next))
      else setWebpQualityDraft(String(next))
      return
    }
    if (field === 'jpeg') {
      setJpegQuality(next)
      setJpegQualityDraft(String(next))
    } else {
      setWebpQuality(next)
      setWebpQualityDraft(String(next))
    }
    release()
    setAssets([])
    setStatus('')
  }
  const artboards = useMemo(
    () => (uiMode === 'sketch' ? sketchExportArtboards(s.doc, s.page) : []),
    [uiMode, s.doc, s.page],
  )
  const checkedArtboards = useMemo(
    () => (chosenArtboards ?? artboards.map(board => board.id)).filter(id => Boolean(s.doc.nodes[id])),
    [chosenArtboards, artboards, s.doc],
  )
  const artboardFormatSupported = supportsArtboardBatchFormat(format)
  const separateArtboardsActive = exportArtboards && uiMode === 'sketch' && artboardFormatSupported && kind === 'page'
  const effectiveJpegMatteColor = format === 'jpeg' && kind === 'slice' && sliceUseBg
    ? normalizeMatteHex(sliceBgColor)
    : normalizeMatteHex(jpegMatteColor)
  const producedKey = useRef('')
  const requestKey = exportRequestKey({
    kind,
    selection: s.selection,
    page: s.page,
    documentId: s.doc.id,
    version: s.version,
    format,
    scales,
    dimensionScales,
    padding,
    region,
    sliceTransform: selectedSliceTransform,
    gamut,
    jpegQuality,
    jpegMatteColor: effectiveJpegMatteColor,
    webpLossless,
    webpQuality,
    saveForWeb: (format === 'png' || format === 'jpeg' || format === 'webp') ? saveForWeb : false,
    interlacePng: format === 'png' ? interlacePng : false,
    progressiveJpeg: format === 'jpeg' ? progressiveJpeg : false,
    sliceGroupOnly,
    sliceSpecifiedOnly: Boolean(selectedSliceInfo && sliceSpecifiedOnly),
    sliceIncludedLayerIds: selectedSliceInfo && sliceSpecifiedOnly ? sliceIncludedIds : [],
    sliceUseBg,
    sliceBgColor: normalizeMatteHex(sliceBgColor),
    selectedSliceId,
    trimTransparentPixels: showTrimTransparentPixels ? trimTransparentPixels : false,
    figmaTarget,
    pngDepth,
    exportArtboards: separateArtboardsActive,
    chosenArtboards: separateArtboardsActive ? checkedArtboards : [],
    svgScale,
    svgPrecision: precision,
    svgCompression: compression,
    svgTextMode: textMode,
    svgEmbedFonts: embedFonts,
    svgIncludeId,
    svgSimplifyStroke,
    transparentBackground: transparentBackground && format !== 'jpeg',
  })
  const motionKey = motionExportRequestKey({
    documentId: s.doc.id,
    page: s.page,
    version: s.version,
    clipId: pageClip?.id ?? '',
    fps: motionFps,
  })
  useEffect(() => {
    if (!assets.length || producedKey.current === requestKey || producedKey.current === motionKey) return
    // Target, scale, range, color, motion settings and document edits all
    // invalidate old downloads. A link must describe the settings currently on screen.
    release()
    setAssets([])
    setStatus('')
  }, [assets.length, motionKey, release, requestKey])
  // The vector option is gated on what the true-vector writer can preserve
  // for the currently chosen target; preflight exceptions fail closed instead
  // of silently unlocking vector PDF export.
  const vectorCheck = useMemo<{ issues: string[]; error: string | null }>(() => {
    try {
      if (kind === 'assets') return { issues: [], error: null }
      const target: ExportTarget = withExportTrim(
        separateArtboardsActive
          ? { kind: 'selection', nodeIds: checkedArtboards }
          : kind === 'page'
          ? { kind }
          : kind === 'selection'
            ? selectionExportTarget(s.doc, s.selection, uiMode === 'figma')
            : sliceRegionTarget(s.doc, {
                x: Number(region.x),
                y: Number(region.y),
                width: Number(region.width),
                height: Number(region.height),
              }, {
                transform: selectedSliceTransform,
                selectedSliceId,
                hasGroup: Boolean(selectedSliceInfo?.hasGroup),
                groupOnly: sliceGroupOnly,
                includedLayerIds: selectedSliceInfo && sliceSpecifiedOnly ? sliceIncludedIds : undefined,
                backgroundColor: sliceUseBg ? normalizeMatteHex(sliceBgColor) : undefined,
                figmaMode: uiMode === 'figma',
              }))
      return { issues: pdfVectorIssues(s.doc, s.page, target), error: null }
    } catch (error) {
      return {
        issues: [],
        error: error instanceof Error && error.message ? error.message : 'VECTOR_PREFLIGHT_FAILED',
      }
    }
  }, [s.doc, s.page, kind, s.selection, uiMode, region, selectedSliceTransform, selectedSliceId, selectedSliceInfo, sliceGroupOnly, sliceSpecifiedOnly, sliceIncludedIds, sliceUseBg, sliceBgColor, showTrimTransparentPixels, trimTransparentPixels, separateArtboardsActive, checkedArtboards])
  const vectorIssues = vectorCheck.issues
  const vectorCheckError = vectorCheck.error
  const vectorPdfBlocked = vectorIssues.length > 0 || vectorCheckError !== null
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (picking.current) return
      if (event.isComposing || event.keyCode === 229) return
      const root = dialog.current
      if (!root) return
      if (event.key === 'Tab') {
        if (modalPopoverOwnsNode(event.target) || modalPopoverOwnsNode(document.activeElement)) return
        wrapModalTabFocus(event, root)
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => {
      request.current?.abort()
      request.current = null
      release()
      window.removeEventListener('keydown', keydown, true)
    }
  }, [release])
  async function saveGeneratedAssets(list: readonly Asset[]) {
    if (!list.length) return
    if (list.length === 1) {
      const item = list[0]
      const saved = await saveSingleExport(item.name, item.blob, { title: tx('保存导出文件', 'Save exported file') })
      if (saved.status === 'cancelled') {
        setStatus(tx('已取消保存', 'Save cancelled'))
        return
      }
      if (saved.status !== 'ok') {
        setStatus(saved.message)
        return
      }
      setRevealToken(saved.revealToken ?? null)
      setStatus(tx(`已保存 ${saved.displayName}`, `Saved ${saved.displayName}`))
      return
    }
    const saved = await saveMultipleExports(
      list.map(item => ({ relativeName: item.name, blob: item.blob })),
      { title: tx('选择导出文件夹', 'Choose export folder') },
    )
    if (saved.status === 'cancelled') {
      setStatus(tx('已取消保存', 'Save cancelled'))
      return
    }
    if (saved.status !== 'ok') {
      setStatus(saved.message)
      return
    }
    setRevealToken(saved.revealToken ?? null)
    setStatus(
      tx(
        `已保存 ${saved.savedCount} 个文件到 ${saved.directoryName}`,
        `Saved ${saved.savedCount} files to ${saved.directoryName}`,
      ),
    )
  }

  async function generate(saveImmediately = false) {
    const trace = beginEditorAction(editor, CanvasAction.export, ActionSource.menu, 350 + ['png','jpeg','webp','avif','pdf','pdf-vector','svg','tiff','heic'].indexOf(format))
    try {
    const trimActive = typeof trimTransparentPixels !== 'undefined' && trimTransparentPixels
    if (kind === 'assets') { trace.result(ActionOutcome.blocked, ActionReason.validation); return }
    if (format === 'pdf-vector' && vectorPdfBlocked) {
      setStatus(vectorCheckError
        ? tx(`矢量 PDF 预检失败（${vectorCheckError}），已阻止矢量 PDF 导出；可改用精确位图 PDF。`, `Vector PDF preflight failed (${vectorCheckError}); vector PDF is blocked. Exact bitmap PDF remains available.`)
        : tx('当前导出内容不支持矢量 PDF，请改用精确位图 PDF。', 'Vector PDF is unavailable for this target; use exact bitmap PDF instead.'))
      trace.result(ActionOutcome.blocked, ActionReason.validation)
      return
    }
    if (request.current) { trace.result(ActionOutcome.blocked, ActionReason.busy); return }
    if (!commitExportEdits(editor)) { trace.result(ActionOutcome.blocked, ActionReason.validation); return }
    const committed = editor.state
    const committedSession = editor.sessionGeneration
    const controller = new AbortController()
    request.current = controller
    const committedArtboards = separateArtboardsActive
      ? (chosenArtboards ?? sketchExportArtboards(committed.doc, committed.page).map(board => board.id))
          .filter(id => Boolean(committed.doc.nodes[id]))
      : []
    producedKey.current = exportRequestKey({
      kind,
      selection: committed.selection,
      page: committed.page,
      documentId: committed.doc.id,
      version: committed.version,
      format,
      scales,
      dimensionScales,
      padding,
      region,
      sliceTransform: selectedSliceTransform,
      gamut,
      jpegQuality,
      jpegMatteColor: effectiveJpegMatteColor,
      webpLossless,
      webpQuality,
      saveForWeb: (format === 'png' || format === 'jpeg' || format === 'webp') ? saveForWeb : false,
      interlacePng: format === 'png' ? interlacePng : false,
      progressiveJpeg: format === 'jpeg' ? progressiveJpeg : false,
      sliceGroupOnly,
      sliceSpecifiedOnly: Boolean(selectedSliceInfo && sliceSpecifiedOnly),
      sliceIncludedLayerIds: selectedSliceInfo && sliceSpecifiedOnly ? sliceIncludedIds : [],
      sliceUseBg,
      sliceBgColor: normalizeMatteHex(sliceBgColor),
      selectedSliceId,
      trimTransparentPixels: trimActive,
      figmaTarget,
      pngDepth,
      exportArtboards: separateArtboardsActive,
      chosenArtboards: committedArtboards,
      svgScale,
      svgPrecision: precision,
      svgCompression: compression,
      svgTextMode: textMode,
      svgEmbedFonts: embedFonts,
      svgIncludeId,
      svgSimplifyStroke,
      transparentBackground: transparentBackground && format !== 'jpeg',
    })
    setBusy(true)
    reportDesktopProgress(0.15)
    setRevealToken(null)
    setStatus(tx(`正在生成 ${format.toUpperCase()}…`, `Generating ${format.toUpperCase()}…`))
    release()
    setAssets([])
    let refusalChoiceSource: Omit<ExportRefusalChoicePrompt, 'reason' | 'session' | 'version'> | undefined
    try {
      if(format==='fd'){
        const [{selectedFdDocument,pageFdDocument},{exportFdInWorker},{filename}]=await Promise.all([
          import('./sketch-selection-export'),import('./import-file-worker'),import('./export')
        ])
        let exportDoc: DesignDocument
        let label: string
        if(kind==='selection'){
          const selection=[...committed.selection]
          if(!selection.length)throw Error(tx('请选择图层或画板','Select a layer or frame'))
          label=selection.length===1?(committed.doc.nodes[selection[0]]?.name||tx('选区','Selection')):tx('选区','Selection')
          exportDoc=selectedFdDocument(committed.doc,selection,label,committed.page)
        }else{
          const page = committed.doc.pages.find(candidate => candidate.id === committed.page)
          if (!page) throw Error(tx('页面已不存在', 'Page no longer exists'))
          label = page.name || committed.doc.name || tx('页面', 'Page')
          exportDoc=pageFdDocument(committed.doc, page.id, label)
        }
        const bytes = await exportFdInWorker(exportDoc, controller.signal)
        if(controller.signal.aborted||request.current!==controller)return
        const name=filename(label)+'.fd'
        const publish = desktop?.exportProductFile
        if (publish) {
          const saved = await publish({kind:'fd',filename:name,bytes})
          if (saved.status === 'cancelled') {
            setStatus(tx('已取消导出', 'Export cancelled'))
            trace.result(ActionOutcome.cancelled)
            return
          }
          if (saved.status !== 'ok') throw new Error(saved.message)
          setStatus(tx(`已导出 ${saved.displayName}`, `Exported ${saved.displayName}`))
        } else {
          const { download } = await import('./persistence')
          download(name, new Blob([new Uint8Array(bytes).buffer], { type: 'application/vnd.futureox-desgin' }))
          setStatus(tx(`已导出 ${name}`, `Exported ${name}`))
        }
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        return
      }
      if(format==='fig'){
        const [{selectedFigDocument},{exportFigInWorker},{filename}]=await Promise.all([
          import('./sketch-selection-export'),import('./import-file-worker'),import('./export')
        ])
        let exportDoc: DesignDocument
        let label: string
        if(kind==='selection'){
          const selection=[...committed.selection]
          if(!selection.length)throw Error(tx('请选择图层或画板','Select a layer or frame'))
          label=selection.length===1?(committed.doc.nodes[selection[0]]?.name||tx('选区','Selection')):tx('选区','Selection')
          exportDoc=selectedFigDocument(committed.doc,selection,label,committed.page)
        }else{
          const page = committed.doc.pages.find(candidate => candidate.id === committed.page)
          if (!page) throw Error(tx('页面已不存在', 'Page no longer exists'))
          label = page.name
          exportDoc=typeof snapshotExportDocument==='function'?snapshotExportDocument(committed.doc):structuredClone(committed.doc)
        }
        const chosen = await figReview.chooseFonts(exportDoc, controller.signal, kind === 'page' ? committed.page : undefined)
        if (controller.signal.aborted || request.current !== controller) return
        if (!chosen) {
          setStatus(tx('已取消导出', 'Export cancelled'))
          trace.result(ActionOutcome.cancelled)
          return
        }
        exportDoc = chosen
        refusalChoiceSource = {
          kind: 'fig',
          document: exportDoc,
          ...(kind === 'page' ? { pageId: committed.page } : {}),
          label,
        }
        const { bytes, omittedPresetFormats, fidelityNotes, affectedLayers } = await exportFigInWorker(exportDoc, controller.signal, kind === 'page' ? committed.page : undefined)
        if(controller.signal.aborted||request.current!==controller)return
        if (fidelityNotes?.length) {
          const approved = await figReview.approve(fidelityNotes, controller.signal, affectedLayers)
          if (controller.signal.aborted || request.current !== controller) return
          if (!approved) {
            setStatus(tx('已取消导出', 'Export cancelled'))
            trace.result(ActionOutcome.cancelled)
            return
          }
        }
        const name=filename(label)+'.fig'
        const saved = await saveSingleExport(name, new Blob([new Uint8Array(bytes).buffer], { type: 'application/zip' }), {
          title: tx('导出为原生 .fig', 'Export native .fig'),
        })
        if (saved.status === 'cancelled') {
          setStatus(tx('已取消导出', 'Export cancelled'))
          trace.result(ActionOutcome.cancelled)
          return
        }
        if (saved.status !== 'ok') throw new Error(saved.message)
        setRevealToken(saved.revealToken ?? null)
        setStatus(omittedPresetFormats.length
          ? figPresetOmissionMessage(omittedPresetFormats, locale)
          : tx(`已导出 ${saved.displayName}`, `Exported ${saved.displayName}`))
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        return
      }
      if(format==='sketch'){
        const selection=[...committed.selection]
        const page = kind==='page' ? committed.doc.pages.find(candidate => candidate.id === committed.page) : undefined
        if(kind==='page' && !page) throw Error(tx('页面已不存在', 'Page no longer exists'))
        if(kind!=='page' && !selection.length)throw Error(tx('请选择图层或画板','Select a layer or frame'))
        let name:string|undefined
        let exportNotices:string[]=[]
        if(exportSelectedSketch && kind!=='page'){
          name=await exportSelectedSketch()
        }else{
          const [{selectedSketchDocument,pageSketchDocument},{exportSketchReportInWorker},{filename}]=await Promise.all([
            import('./sketch-selection-export'),import('./import-file-worker'),import('./export')
          ])
          const label = kind==='page'
            ? ((page && page.name) || committed.doc.name || tx('页面','Page'))
            : selection.length===1?(committed.doc.nodes[selection[0]]?.name||tx('选区','Selection')):tx('选区','Selection')
          const document = kind==='page'
            ? (page ? pageSketchDocument(committed.doc, page.id, label) : selectedSketchDocument(committed.doc, selection, label, committed.page))
            : selectedSketchDocument(committed.doc,selection,label,committed.page)
          sketchAppearancePrompt.current = onSketchImageAppearanceRefusal
            ? { document, session: editor.sessionGeneration, version: committed.version }
            : null
          refusalChoiceSource = { kind: 'sketch', document, label, pageId: committed.page }
          const hasMesh = sketchExportMeshPresent(document)
          let meshRasterSize = DEFAULT_SKETCH_MESH_RASTER_SIZE
          let exported=await exportSketchReportInWorker(document,controller.signal,{meshRasterSize})
          if(controller.signal.aborted||request.current!==controller)return
          if (exported.notices.length || hasMesh) {
            const choice = await sketchReview.approve(exported.notices, controller.signal, { hasMesh })
            if(controller.signal.aborted||request.current!==controller)return
            if (!choice.approved) {
              setStatus(tx('已取消导出', 'Export cancelled'))
              trace.result(ActionOutcome.cancelled)
              return
            }
            if (hasMesh && choice.meshRasterSize !== meshRasterSize) {
              meshRasterSize = choice.meshRasterSize
              exported = await exportSketchReportInWorker(document,controller.signal,{meshRasterSize})
              if(controller.signal.aborted||request.current!==controller)return
            }
          }
          const bytes=exported.bytes
          exportNotices=exported.notices
          name=filename(label)+'.sketch'
          const saved = await saveSingleExport(name, new Blob([new Uint8Array(bytes).buffer], { type: 'application/zip' }), {
            title: kind==='page'
              ? tx('导出页面为 Sketch', 'Export page as Sketch')
              : tx('导出选区为 Sketch', 'Export selection as Sketch'),
          })
          if (saved.status === 'cancelled') name = undefined
          else if (saved.status !== 'ok') throw new Error(saved.message)
          else {
            name = saved.displayName
            setRevealToken(saved.revealToken ?? null)
          }
        }
        if(controller.signal.aborted||request.current!==controller)return
        setStatus(name?tx(`已导出 ${name}`,`Exported ${name}`):tx('已取消导出','Export cancelled'))
        if (name && exportNotices.length) {
          setStatus(tx(`已导出 ${name}。`, `Exported ${name}. `) +
            exportNotices.map(notice => sketchExportNoticeText(notice, locale)).join(' '))
        }
        trace.result(name?ActionOutcome.observed:ActionOutcome.cancelled)
        return
      }
      let document = typeof snapshotExportDocument === 'function' ? snapshotExportDocument(committed.doc) : structuredClone(committed.doc)
      const page = committed.page
      const selection = [...committed.selection]
      let target: ExportTarget =
        kind === 'page'
          ? { kind, padding: Number(padding) }
          : kind === 'selection'
            ? selectionExportTarget(document, selection, uiMode === 'figma')
            : sliceRegionTarget(document, {
                x: Number(region.x),
                y: Number(region.y),
                width: Number(region.width),
                height: Number(region.height),
              }, {
                transform: selectedSliceTransform,
                selectedSliceId,
                hasGroup: Boolean(selectedSliceInfo?.hasGroup),
                groupOnly: sliceGroupOnly,
                includedLayerIds: selectedSliceInfo && sliceSpecifiedOnly ? sliceIncludedIds : undefined,
                backgroundColor: sliceUseBg ? normalizeMatteHex(sliceBgColor) : undefined,
                format,
                figmaMode: uiMode === 'figma',
              })
      if (trimActive && (target.kind === 'selection' || target.kind === 'slice')) {
        target = { ...target, trimTransparentPixels: true }
      }
      if (kind === 'slice' && Object.values(region).some((value) => !value.trim()))
        throw new Error(tx('请填写完整的切片坐标和尺寸', 'Enter the full slice position and size.'))
      if (kind === 'page' && !padding.trim()) throw new Error(tx('请填写页面留白', 'Enter the page padding.'))
      if (transparentBackground && format !== 'jpeg') target = { ...target, transparentBackground: true }
      const exportModule = await import('./export')
      const separateArtboards = separateArtboardsActive
      const artboardIds = separateArtboards
        ? (chosenArtboards ?? sketchExportArtboards(document, page).map(board => board.id)).filter(id => Boolean(document.nodes[id]))
        : []
      if (separateArtboards && !artboardIds.length) throw new Error(tx('请勾选至少一个画板', 'Choose at least one artboard'))
      if (format === 'svg') {
        if (!svgScale.trim()) throw new Error(tx('请填写 SVG 视口倍率', 'Enter the SVG viewport scale.'))
        const options = validateSvgOptions({ scale: Number(svgScale), precision: precision === '' ? undefined : Number(precision), compression, textMode, fontMode: textMode === 'editable' && embedFonts ? 'embed' : 'references', ...(embedFonts && textMode === 'editable' ? {fontEmbeddingAllowed: true} : {}) })
        if ('bindExportSource' in exportModule) exportModule.bindExportSource?.(document, committed.doc)
        const { svgSource } = exportModule
        const svgExtra = { includeIds: svgIncludeId, simplifyStroke: svgSimplifyStroke }
        if (artboardIds.length) {
          const usedArtboardNames = new Set<string>()
          const next: Asset[] = []
          for (const id of artboardIds) {
            const artboardTarget: ExportTarget = {
              kind: 'selection',
              nodeIds: [id],
              ...(transparentBackground ? { transparentBackground: true } : {}),
            }
            const boardName = document.nodes[id]?.name || id
            const fileName = uniqueExportPath(svgExportFileName(boardName, options.compression === 'gzip'), usedArtboardNames)
            if (options.fontMode === 'embed') {
              const artifact = await createSvgArtifact(document, page, artboardTarget, options, controller.signal, undefined, svgExtra)
              if (controller.signal.aborted || request.current !== controller) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
              const url = URL.createObjectURL(artifact.blob)
              urls.current.push(url)
              next.push({ name: fileName, url, blob: artifact.blob, width: artifact.bounds.width * options.scale, height: artifact.bounds.height * options.scale, scale: options.scale, pdf: false, pdfVector: false })
            } else {
              const result = svgSource(document, page, artboardTarget, options.scale, options.precision, options.textMode, options.fontMode, options.fontEmbeddingAllowed, 4 * 1024 * 1024, undefined, svgIncludeId, svgSimplifyStroke)
              if (result.issues.length) throw new Error(`SVG 无法保留这些效果：${result.issues.join('、')}；请选择原生文件或位图导出`)
              const bytes = svgFileBytes(result.source, options.compression)
              const blob = new Blob([new Uint8Array(bytes).buffer], { type: 'image/svg+xml' })
              const url = URL.createObjectURL(blob)
              urls.current.push(url)
              next.push({ name: fileName, url, blob, width: result.box.width * options.scale, height: result.box.height * options.scale, scale: options.scale, pdf: false, pdfVector: false })
            }
          }
          trace.result(ActionOutcome.observed)
          desktopPet.event('export')
          setAssets(next)
          if (saveImmediately) {
            await saveGeneratedAssets(next)
          } else {
            const label = artboardBatchFormatLabel('svg', options.compression)
            setStatus(tx(`已生成 ${next.length} 个画板 ${label}`, `Generated ${next.length} artboard ${label} file${next.length === 1 ? '' : 's'}.`))
          }
          return
        }
        if (options.fontMode === 'embed') {
          const artifact = await createSvgArtifact(document, page, target, options, controller.signal, undefined, svgExtra)
          if (controller.signal.aborted || request.current !== controller) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
          const url=URL.createObjectURL(artifact.blob); urls.current.push(url)
          trace.result(ActionOutcome.observed)
          desktopPet.event('export')
          const next: Asset[] = [{name:svgExportFileName(document.name, options.compression === 'gzip'),url,blob:artifact.blob,width:artifact.bounds.width*options.scale,height:artifact.bounds.height*options.scale,scale:options.scale,pdf:false,pdfVector:false}]
          setAssets(next)
          if (saveImmediately) {
            await saveGeneratedAssets(next)
          } else {
            setStatus(tx('已生成含完整字体的 SVG；宿主可能忽略字体，外部显示仍可能不同。大型文件通过受限 SVG 字体文件通道导入。', 'Generated an SVG with the full fonts. The host may ignore them, and external display can still differ. Large files import through the restricted SVG font channel.'))
          }
          return
        }
        const result = svgSource(document, page, target, options.scale, options.precision, options.textMode, options.fontMode, options.fontEmbeddingAllowed, 4 * 1024 * 1024, undefined, svgIncludeId, svgSimplifyStroke)
        if (result.issues.length) throw new Error(`SVG 无法保留这些效果：${result.issues.join('、')}；请选择原生文件或位图导出`)
        const bytes = svgFileBytes(result.source, options.compression)
        const blob = new Blob([new Uint8Array(bytes).buffer], { type: 'image/svg+xml' })
        const url = URL.createObjectURL(blob)
        urls.current.push(url)
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        const next: Asset[] = [{ name: svgExportFileName(document.name, options.compression === 'gzip'), url, blob, width: result.box.width * options.scale, height: result.box.height * options.scale, scale: options.scale, pdf: false, pdfVector: false }]
        setAssets(next)
        if (saveImmediately) {
          await saveGeneratedAssets(next)
        } else {
          setStatus(tx(`已生成 SVG${options.compression === 'gzip' ? 'Z（无损 gzip 压缩）' : ''}${options.precision === undefined ? '' : '；坐标已按所选精度进行有损舍入'}`, `Generated SVG${options.compression === 'gzip' ? 'Z (lossless gzip)' : ''}${options.precision === undefined ? '' : '; coordinates were lossily rounded to the selected precision'}`))
        }
        return
      }
      if (format === 'pdf-vector') {
        // Vector PDF is resolution-independent; one file covers every scale.
        if ('bindExportSource' in exportModule) exportModule.bindExportSource?.(document, committed.doc)
        const { exportPdfVector } = exportModule
        const pdfColorOutput = { space: gamut, toneMap: 'clip' as const }
        if (artboardIds.length) {
          const usedArtboardNames = new Set<string>()
          const next: Asset[] = []
          for (const id of artboardIds) {
            const artboardTarget: ExportTarget = {
              kind: 'selection',
              nodeIds: [id],
              ...(transparentBackground ? { transparentBackground: true } : {}),
            }
            const asset = await exportPdfVector(document, page, artboardTarget, controller.signal, pdfColorOutput)
            if (controller.signal.aborted || request.current !== controller) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
            const url = URL.createObjectURL(asset.blob)
            urls.current.push(url)
            next.push({
              name: uniqueExportPath(asset.name, usedArtboardNames),
              url,
              blob: asset.blob,
              width: asset.width,
              height: asset.height,
              scale: asset.scale,
              pdf: true,
              pdfVector: !asset.fallback,
            })
          }
          trace.result(ActionOutcome.observed)
          desktopPet.event('export')
          setAssets(next)
          if (saveImmediately) {
            await saveGeneratedAssets(next)
          } else {
            setStatus(tx(`已生成 ${next.length} 个画板 PDF`, `Generated ${next.length} artboard PDF file${next.length === 1 ? '' : 's'}.`))
          }
          return
        }
        const asset = await exportPdfVector(document, page, target, controller.signal, pdfColorOutput)
        if (controller.signal.aborted || request.current !== controller) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
        const url = URL.createObjectURL(asset.blob)
        urls.current.push(url)
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        const next: Asset[] = [
          {
            name: asset.name,
            url,
            blob: asset.blob,
            width: asset.width,
            height: asset.height,
            scale: asset.scale,
            pdf: true,
            pdfVector: !asset.fallback,
          },
        ]
        setAssets(next)
        if (saveImmediately) {
          await saveGeneratedAssets(next)
        } else {
          setStatus(
            asset.fallback
              ? tx('内容包含矢量 PDF 暂不支持的效果，已生成位图 PDF', 'The content has effects vector PDF cannot keep yet, so a bitmap PDF was generated.')
              : tx('已生成 1 个矢量 PDF 文件', 'Generated 1 vector PDF file.'),
          )
        }
        return
      }
      if ('bindExportSource' in exportModule) exportModule.bindExportSource?.(document, committed.doc)
      const { exportRasterBatch } = exportModule
      const colorOutput = { space: gamut, toneMap: 'clip' as const }
      const reference = format === 'png' && !document.colorManagement && figmaTarget !== 'document' ? figmaTarget : undefined
      const depth = format === 'png' && !reference && typeof pngDepth === 'number' ? pngDepth : undefined
      const sortedScales = [...scales].sort((a, b) => a - b)
      const rasterOpts = {
        jpegQuality,
        jpegMatteColor: effectiveJpegMatteColor,
        webpLossless,
        webpQuality,
        saveForWeb: (format === 'png' || format === 'jpeg' || format === 'webp') ? saveForWeb : false,
        interlacePng: format === 'png' ? interlacePng : false,
        progressiveJpeg: format === 'jpeg' ? progressiveJpeg : false,
      }
      const customPng = format === 'png' && needsCustomPngTranscode(rasterOpts)
      const customJpeg = format === 'jpeg' && needsCustomJpegTranscode(rasterOpts)
      const customWebp = format === 'webp' && needsLossyWebpTranscode(rasterOpts)
      const needsPngIntermediary = customJpeg || customWebp
      const needsPostTranscode = customPng || customJpeg || customWebp
      let webpFallback = false

      const runTargetRaster = async (targetForExport: ExportTarget, multiplierScales: readonly number[], dims: readonly ExportDimensionScale[]) => {
        const collected: Awaited<ReturnType<typeof exportRasterBatch>> = []
        const renderScales = async (batchScales: number[], batchTarget: ExportTarget, dimTag?: ExportDimensionScale) => {
          const batchArgs: Parameters<typeof exportRasterBatch> = [
            document,
            page,
            batchScales,
            batchTarget,
            colorOutput,
            controller.signal,
            needsPngIntermediary ? 'png' : format,
          ]
          if (reference !== undefined || (!needsPngIntermediary && depth !== undefined) || (!needsPngIntermediary && format === 'jpeg')) {
            batchArgs.push(
              undefined,
              reference,
              needsPngIntermediary ? undefined : depth,
              !needsPngIntermediary && format === 'jpeg' ? jpegQuality : undefined,
            )
          }
          let part = await exportRasterBatch(...batchArgs)
          if (needsPostTranscode && (format === 'png' || format === 'jpeg' || format === 'webp')) {
            part = await Promise.all(part.map(async (asset) => {
              const transcoded = await transcodePngBlob(asset.blob, format, asset.scale, {
                ...rasterOpts,
                ...(gamut === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
              })
              if (transcoded.usedLosslessFallback) webpFallback = true
              return {
                ...asset,
                name: format === 'png' ? asset.name : asset.name.replace(/\.png$/i, format === 'jpeg' ? '.jpg' : '.webp'),
                blob: transcoded.blob,
              }
            }))
          }
          if (dimTag) {
            part = part.map(asset => ({ ...asset, name: renameDimensionScaleAsset(asset.name, dimTag) }))
          }
          collected.push(...part)
        }
        if (multiplierScales.length) {
          await renderScales([...multiplierScales], targetForExport)
        }
        if (dims.length) {
          const baseBounds = exportModule.rasterExportBounds(document, page, targetForExport, format)
          for (const dim of dims) {
            const resolvedScale = sketchExportScale(dim, baseBounds)
            if (!Number.isFinite(resolvedScale) || resolvedScale < 0.001 || resolvedScale > 128) {
              throw new Error(tx(`尺寸约束 ${dim.value}${dim.unit} 换算倍率超出 0.001–128 范围`, `Size constraint ${dim.value}${dim.unit} resolves outside the 0.001–128 scale range.`))
            }
            const fittedTarget = fitSketchExport(targetForExport, dim, exportModule.MAX_RASTER_BATCH_PIXELS)
            await renderScales([resolvedScale], fittedTarget, dim)
          }
        }
        return collected
      }

      if (artboardIds.length) {
        const { rasterExportBounds, MAX_RASTER_BATCH_PIXELS } = exportModule
        let totalPixels = 0
        for (const id of artboardIds) {
          const boardTarget: ExportTarget = { kind: 'selection', nodeIds: [id] }
          const bounds = rasterExportBounds(document, page, boardTarget, format)
          for (const scale of sortedScales) {
            const { width, height } = exportPixelSize(bounds, scale)
            totalPixels += width * height
            if (totalPixels > MAX_RASTER_BATCH_PIXELS)
              throw new Error(tx('画板合计超出导出像素预算', 'The selected artboards exceed the export pixel budget'))
          }
          for (const dim of dimensionScales) {
            const resolvedScale = sketchExportScale(dim, bounds)
            if (!Number.isFinite(resolvedScale) || resolvedScale < 0.001 || resolvedScale > 128) {
              throw new Error(tx(`尺寸约束 ${dim.value}${dim.unit} 换算倍率超出 0.001–128 范围`, `Size constraint ${dim.value}${dim.unit} resolves outside the 0.001–128 scale range.`))
            }
            const { width, height } = exportPixelSize(bounds, resolvedScale)
            totalPixels += width * height
            if (totalPixels > MAX_RASTER_BATCH_PIXELS)
              throw new Error(tx('画板合计超出导出像素预算', 'The selected artboards exceed the export pixel budget'))
          }
        }
        const artboardResults = []
        for (const id of artboardIds) {
          const artboardTarget: ExportTarget = {
            kind: 'selection',
            nodeIds: [id],
            ...(transparentBackground && format !== 'jpeg' ? { transparentBackground: true } : {}),
          }
          const part = await runTargetRaster(artboardTarget, sortedScales, dimensionScales)
          if (controller.signal.aborted || request.current !== controller) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
          artboardResults.push(...part)
        }
        const usedArtboardNames = new Set<string>()
        const next: Asset[] = artboardResults.map(asset => {
          const url = URL.createObjectURL(asset.blob)
          urls.current.push(url)
          return {
            name: uniqueExportPath(asset.name, usedArtboardNames),
            url, blob: asset.blob, width: asset.width, height: asset.height, scale: asset.scale, pdf: format === 'pdf', pdfVector: false,
          }
        })
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        setAssets(next)
        if (saveImmediately) {
          await saveGeneratedAssets(next)
        } else {
          const label = artboardBatchFormatLabel(format)
          setStatus(webpFallback
            ? tx(`已生成 ${next.length} 个画板 WebP（当前环境不支持有损 WebP 编码，已回退为无损 WebP）`, `Generated ${next.length} artboard WebP file${next.length === 1 ? '' : 's'} (lossy WebP unavailable; fell back to lossless).`)
            : tx(`已生成 ${next.length} 个画板 ${label}`, `Generated ${next.length} artboard ${label} file${next.length === 1 ? '' : 's'}.`))
        }
        return
      }
      const results = await runTargetRaster(target, sortedScales, dimensionScales)
      if (controller.signal.aborted || request.current !== controller) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
      const usedNames = new Set<string>()
      const next: Asset[] = results.map((asset) => {
        const url = URL.createObjectURL(asset.blob)
        urls.current.push(url)
        return {
          name: uniqueExportPath(asset.name, usedNames),
          url,
          blob: asset.blob,
          width: asset.width,
          height: asset.height,
          scale: asset.scale,
          pdf: format === 'pdf',
          pdfVector: false,
        }
      })
      trace.result(ActionOutcome.observed)
      desktopPet.event('export')
      setAssets(next)
      if (saveImmediately) {
        await saveGeneratedAssets(next)
      } else if (webpFallback) {
        setStatus(tx(`已生成 ${next.length} 个 WebP 文件（当前环境不支持有损 WebP 编码，已回退为无损 WebP）`, `Generated ${next.length} WebP file${next.length === 1 ? '' : 's'} (lossy WebP unavailable in this runtime; fell back to lossless WebP).`))
      } else {
        setStatus(tx(`已生成 ${next.length} 个 ${format.toUpperCase()} 文件`, `Generated ${next.length} ${format.toUpperCase()} file${next.length === 1 ? '' : 's'}.`))
      }
    } catch (error) {
      trace.result(controller.signal.aborted || request.current !== controller ? ActionOutcome.cancelled : ActionOutcome.rejected, controller.signal.aborted || request.current !== controller ? ActionReason.superseded : ActionReason.validation)
      if (!controller.signal.aborted && request.current === controller) {
        desktopPet.event('error')
        release()
        if (sketchAppearancePrompt.current && isSketchImageAppearanceRefusal(error) && onSketchImageAppearanceRefusal) {
          const prompt = sketchAppearancePrompt.current
          sketchAppearancePrompt.current = null
          setStatus(tx('Sketch 无法无损保留图片调整，请选择处理方式。', 'Sketch cannot keep the image adjustments losslessly. Choose how to continue.'))
          onSketchImageAppearanceRefusal(prompt)
          return
        }
        const source = refusalChoiceSource
        const sketchFallback = source?.kind === 'sketch' ? sketchExportFallbackKind(error) : undefined
        if (source && (source.kind === 'fig'
          ? figExportDiscardableRefusal(error)
          : !!sketchFallback)) {
          setRefusalChoice({
            ...source,
            ...(source.kind === 'sketch' ? { fallback: sketchFallback, pageId: committed.page } : {}),
            session: committedSession,
            version: committed.version,
            reason: (source.kind === 'fig'
              ? figExportFailureText(error, locale)
              : sketchExportFailureText(error, locale, id => source.document.nodes[id]?.name) ?? sketchExportFailureNotice(error, locale)) ?? String(error),
            ...(source.kind === 'sketch' ? { blockedLayers: sketchExportBlockedLayers(error, source.document, locale) } : {}),
          })
          setStatus(tx('导出已被拒绝，请选择处理方式。', 'The export was refused. Choose how to continue.'))
          return
        }
        const rawMessage = error instanceof Error ? error.message : String(error)
        const kernelLikeSketch = source?.kind === 'sketch' &&
          /unsupported lossless conversion|sketch-refusal|shared Sketch codec|(?:^|[^a-z])Sketch(?:[^a-z]|$)/i.test(rawMessage)
        const presented = presentExportError(rawMessage, tx)
        setStatus(sketchExportFailureText(error, locale, id => s.doc.nodes[id]?.name) ??
          figExportFailureText(error, locale) ??
          (presented !== rawMessage ? presented : undefined) ??
          kernelBudgetFailureText(rawMessage, locale) ??
          (kernelLikeSketch ? sketchExportFailureNotice(error, locale) : rawMessage))
      }
    } finally {
      reportDesktopProgress(-1)
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
    } finally { trace.finish() }
  }
  async function runRefusalChoiceExport(prompt: ExportRefusalChoicePrompt) {
    if (refusalChoiceBusy || request.current) return
    if (editor.sessionGeneration !== prompt.session || editor.state.version !== prompt.version) {
      setRefusalChoice(null)
      setStatus(tx('文档在导出拒绝后已修改，请检查当前图层并重新导出。',
        'The document changed after the export refusal. Review the current layers and export again.'))
      return
    }
    const controller = new AbortController()
    request.current = controller
    setRefusalChoiceBusy(true)
    const current = () => {
      if (controller.signal.aborted || request.current !== controller) return false
      if (editor.sessionGeneration === prompt.session && editor.state.version === prompt.version) return true
      setRefusalChoice(null)
      setStatus(tx('文档已更改，请重新导出。', 'The document changed. Export again.'))
      return false
    }
    try {
      const { filename, exportImage } = await import('./export')
      const workers = await import('./import-file-worker')
      if (prompt.kind === 'fig') {
        const { bytes, discardedFeatures, fidelityNotes, omittedPresetFormats, affectedLayers } = await workers.exportFigRelaxedInWorker(prompt.document, controller.signal, prompt.pageId)
        if (!current()) return
        setRefusalChoice(null)
        const approved = await figReview.approve([...discardedFeatures, ...(fidelityNotes ?? [])], controller.signal, affectedLayers)
        if (!current()) return
        if (!approved) { setStatus(tx('已取消导出', 'Export cancelled')); return }
        const saved = await saveSingleExport(filename(prompt.label) + '.fig',
          new Blob([new Uint8Array(bytes).buffer], { type: 'application/zip' }),
          { title: tx('导出为原生 .fig', 'Export native .fig') })
        if (controller.signal.aborted || request.current !== controller) return
        if (saved.status === 'cancelled') { setStatus(tx('已取消导出', 'Export cancelled')); return }
        if (saved.status !== 'ok') throw new Error(saved.message)
        setRevealToken(saved.revealToken ?? null)
        setStatus(omittedPresetFormats.length
          ? figPresetOmissionMessage(omittedPresetFormats, locale)
          : tx(`已导出兼容副本 ${saved.displayName}`, `Exported compatibility copy ${saved.displayName}`))
      } else if (prompt.fallback === 'rasterize-png') {
        const pageId = prompt.pageId && prompt.document.pages.some(page => page.id === prompt.pageId)
          ? prompt.pageId : prompt.document.pages[0]?.id
        if (!pageId) throw new Error(tx('文档没有可栅格化的页面。', 'The document has no page to rasterize.'))
        const asset = await exportImage(prompt.document, pageId, 'png', 1, undefined, controller.signal)
        if (!current()) return
        const saved = await saveSingleExport(filename(prompt.label) + '.png', asset.blob,
          { title: tx('栅格化并导出 PNG', 'Rasterize and export PNG') })
        if (controller.signal.aborted || request.current !== controller) return
        if (saved.status === 'cancelled') { setStatus(tx('已取消导出', 'Export cancelled')); return }
        if (saved.status !== 'ok') throw new Error(saved.message)
        setRevealToken(saved.revealToken ?? null)
        setRefusalChoice(null)
        setStatus(tx(`已将当前页面栅格化并导出为 ${saved.displayName}；可编辑源文档保持不变。`,
          `Rasterized the current page to ${saved.displayName}; the editable source document is unchanged.`))
      } else if (prompt.fallback === 'discard') {
        const hasMesh = sketchExportMeshPresent(prompt.document)
        let meshRasterSize = DEFAULT_SKETCH_MESH_RASTER_SIZE
        let report = await workers.exportSketchReportInWorker(prompt.document, controller.signal, { meshRasterSize, discardProprietary: true })
        if (!current()) return
        setRefusalChoice(null)
        if (report.notices.length || hasMesh) {
          const choice = await sketchReview.approve(report.notices, controller.signal, { hasMesh })
          if (!current()) return
          if (!choice.approved) { setStatus(tx('已取消导出', 'Export cancelled')); return }
          if (hasMesh && choice.meshRasterSize !== meshRasterSize) {
            meshRasterSize = choice.meshRasterSize
            report = await workers.exportSketchReportInWorker(prompt.document, controller.signal, { meshRasterSize, discardProprietary: true })
            if (!current()) return
          }
        }
        const { bytes, notices } = report
        const saved = await saveSingleExport(filename(prompt.label) + '.sketch',
          new Blob([new Uint8Array(bytes).buffer], { type: 'application/zip' }),
          { title: tx('导出选区为 Sketch', 'Export selection as Sketch') })
        if (controller.signal.aborted || request.current !== controller) return
        if (saved.status === 'cancelled') { setStatus(tx('已取消导出', 'Export cancelled')); return }
        if (saved.status !== 'ok') throw new Error(saved.message)
        setRevealToken(saved.revealToken ?? null)
        setStatus(tx(`已导出 Sketch 兼容副本 ${saved.displayName}（丢弃专有属性）。可编辑源文档保持不变。`,
          `Exported Sketch compatibility copy ${saved.displayName} (proprietary attributes discarded). The editable source document is unchanged.`) +
          (notices.length ? ' ' + notices.map(notice => sketchExportNoticeText(notice, locale)).join(' ') : ''))
      } else {
        const hasMesh = sketchExportMeshPresent(prompt.document)
        let meshRasterSize = DEFAULT_SKETCH_MESH_RASTER_SIZE
        let report = await workers.exportSketchBakedInWorker(prompt.document, controller.signal, { meshRasterSize })
        if (!current()) return
        setRefusalChoice(null)
        if (report.notices.length || hasMesh) {
          const choice = await sketchReview.approve(report.notices, controller.signal, { hasMesh })
          if (!current()) return
          if (!choice.approved) { setStatus(tx('已取消导出', 'Export cancelled')); return }
          if (hasMesh && choice.meshRasterSize !== meshRasterSize) {
            meshRasterSize = choice.meshRasterSize
            report = await workers.exportSketchBakedInWorker(prompt.document, controller.signal, { meshRasterSize })
            if (!current()) return
          }
        }
        const { bytes, baked, notices } = report
        const saved = await saveSingleExport(filename(prompt.label) + '.sketch',
          new Blob([new Uint8Array(bytes).buffer], { type: 'application/zip' }),
          { title: tx('导出选区为 Sketch', 'Export selection as Sketch') })
        if (controller.signal.aborted || request.current !== controller) return
        if (saved.status === 'cancelled') { setStatus(tx('已取消导出', 'Export cancelled')); return }
        if (saved.status !== 'ok') throw new Error(saved.message)
        setRevealToken(saved.revealToken ?? null)
        const base = prompt.fallback === 'dedupe-fonts'
          ? sketchSelectionDedupedFontsReadyText(saved.displayName, baked, locale)
          : tx(`已导出 ${saved.displayName}，并把 ${baked} 处几何烘焙为可编辑矢量；可编辑源文档保持不变。`,
            `Exported ${saved.displayName} with ${baked} geometry item(s) baked into editable vectors; the editable source document is unchanged.`)
        setStatus(base + (notices.length ? ' ' + notices.map(notice => sketchExportNoticeText(notice, locale)).join(' ') : ''))
      }
    } catch (error) {
      if (!current()) return
      setRefusalChoice(null)
      if (prompt.kind === 'fig') setStatus(figCompatibilityFailure(error, locale))
      else if (prompt.fallback === 'rasterize-png') setStatus(sketchExportFailureNotice(error, locale))
      else setStatus(sketchCompatibilityFailure(error, locale, prompt.document))
    } finally {
      if (request.current === controller) request.current = null
      setRefusalChoiceBusy(false)
    }
  }
  async function exportPageMotion(videoFormat: 'mp4' | 'webm') {
    const bridge = desktopBridge()?.videoEncode
    const clipsOnPage = (editor.state.doc.animations || []).filter(item => item.pageId === editor.state.page)
    const clip = clipsOnPage.find(item => item.id === (pageClip?.id ?? selectedClipId)) || clipsOnPage[0]
    if (!bridge || !clip) {
      setStatus(tx('当前页没有可编码的动画，或桌面未安装 FFmpeg。', 'This page has no animation to encode, or the desktop FFmpeg is not installed.'))
      return
    }
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setStatus(tx('正在烘焙动画帧，并由 Rust 调用打包的 FFmpeg 编码…', 'Baking frames. Rust will encode them with the bundled FFmpeg…'))
    release()
    setAssets([])
    const client = new KernelClient()
    try {
      const { doc, version } = editor.state
      const bounds = unionBounds(scene(doc, clip.pageId).map(entry => entry.bounds))
      const size = { width: MOTION_PREVIEW_WIDTH, height: MOTION_PREVIEW_HEIGHT }
      const view = fitBounds(bounds, size, { padding: 24, maxZoom: 2 })
      const plan = motionClipExportPlan(clip, motionFps)
      const frames: Uint8Array[] = []
      for (const timeMs of plan.times) {
        if (controller.signal.aborted || request.current !== controller) return
        const frame = await client.render(doc, {
          ...size,
          pageId: clip.pageId,
          view,
          grid: false,
          transparent: false,
          rasterProfile: doc.rasterProfile || 'analytic',
          animation: { clipId: clip.id, timeMs },
        }, true)
        frames.push(frame.bytes)
      }
      if (controller.signal.aborted || request.current !== controller) return
      const audio = await mixMotionAudio(clip, plan.durationMs)
      if (controller.signal.aborted || request.current !== controller) return
      const encoded = await encodeDesktopFrames(bridge, { format: videoFormat, fps: plan.fps, frames, ...(audio ? { audio } : {}) })
      if (controller.signal.aborted || request.current !== controller) return
      const motionBlob = new Blob([encoded.bytes], { type: encoded.mime })
      const url = URL.createObjectURL(motionBlob)
      urls.current.push(url)
      producedKey.current = motionExportRequestKey({
        documentId: doc.id,
        page: clip.pageId,
        version,
        clipId: clip.id,
        fps: plan.fps,
      })
      setAssets([{
        name: motionFileName(clip.name, videoFormat),
        url,
        blob: motionBlob,
        width: size.width,
        height: size.height,
        scale: 1,
        pdf: false,
        pdfVector: false,
      }])
      setStatus(tx(`已生成 ${videoFormat.toUpperCase()} 动效预览。`, `Generated a ${videoFormat.toUpperCase()} motion preview.`))
    } catch (error) {
      if (!controller.signal.aborted && request.current === controller) {
        setStatus(error instanceof Error ? error.message : String(error))
      }
    } finally {
      client.dispose()
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }
  const previewTarget = useMemo((): ExportTarget | null => {
    if (kind === 'assets') return null
    let target: ExportTarget | null = null
    if (separateArtboardsActive) {
      target = checkedArtboards.length ? { kind: 'selection', nodeIds: checkedArtboards } : null
    } else if (kind === 'page') {
      const pad = Number(padding)
      target = { kind: 'page', padding: Number.isFinite(pad) ? pad : 0 }
    } else if (kind === 'selection') {
      target = s.selection.length ? selectionExportTarget(s.doc, s.selection, uiMode === 'figma') : null
    } else {
      const bounds = { x: Number(region.x), y: Number(region.y), width: Number(region.width), height: Number(region.height) }
      if ([bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) && bounds.width > 0 && bounds.height > 0) {
        target = sliceRegionTarget(s.doc, bounds, {
          transform: selectedSliceTransform,
          selectedSliceId,
          hasGroup: Boolean(selectedSliceInfo?.hasGroup),
          groupOnly: sliceGroupOnly,
          includedLayerIds: selectedSliceInfo && sliceSpecifiedOnly ? sliceIncludedIds : undefined,
          backgroundColor: sliceUseBg ? normalizeMatteHex(sliceBgColor) : undefined,
          format,
          figmaMode: uiMode === 'figma',
        })
      }
    }
    const withTransparency = target && transparentBackground && format !== 'jpeg'
      ? { ...target, transparentBackground: true }
      : target
    return withTransparency ? withExportTrim(withTransparency) : null
  }, [kind, separateArtboardsActive, checkedArtboards, padding, region, s.doc, s.selection, uiMode, selectedSliceTransform, selectedSliceId, selectedSliceInfo, sliceGroupOnly, sliceSpecifiedOnly, sliceIncludedIds, sliceUseBg, sliceBgColor, transparentBackground, format, showTrimTransparentPixels, trimTransparentPixels])
  const previewColorOutput = useMemo(
    () => ({ space: gamut, toneMap: 'clip' as const }),
    [gamut],
  )
  const previewScale = scales.find(value => value > 0) ?? 1
  /** One scope for Copy as HTML, HTML ZIP and the live HTML preview so the
   * three outputs can never silently drift back to the whole page. */
  function htmlScopeOptions(): CodeExportOptions {
    if (kind === 'selection') {
      if (!s.selection.length) throw new Error(tx('请选择图层或画板', 'Select a layer or frame'))
      return { pageId: s.page, nodeIds: [...s.selection], localOrigin: true }
    }
    if (kind === 'slice') {
      const bounds = {
        x: Number(region.x),
        y: Number(region.y),
        width: Number(region.width),
        height: Number(region.height),
      }
      if (([region.x, region.y, region.width, region.height] as const).some(value => !value.trim()) ||
          !Object.values(bounds).every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0)
        throw new Error(tx('请填写有效且大于 0 的切片坐标和尺寸', 'Enter a valid slice position and size greater than 0.'))
      const sliceNode = selectedSliceId ? s.doc.nodes[selectedSliceId] : undefined
      const selectedSlice = sliceNode?.kind === 'slice' ? sliceNode : undefined
      return {
        pageId: s.page,
        region: {
          bounds,
          ...(selectedSlice ? { sliceId: selectedSlice.id } : {}),
          ...(selectedSlice && selectedSliceTransform ? { transform: selectedSliceTransform } : {}),
          ...(selectedSlice && sliceGroupOnly && selectedSliceInfo?.hasGroup
            ? { groupNodeId: sliceParentContainerId(s.doc, selectedSlice.id) }
            : {}),
          ...(sliceUseBg ? { backgroundColor: normalizeMatteHex(sliceBgColor) } : {}),
          ...(selectedSlice && figmaSliceIncludesPageBackground(s.doc, selectedSlice) ? { includesPageBackground: true } : {}),
        },
      }
    }
    if (kind === 'page') return { pageId: s.page }
    throw new Error(tx('当前导出目标不支持 HTML 交付', 'HTML handoff is unavailable for this export target.'))
  }
  function htmlZipBaseName(options: CodeExportOptions): string {
    const single = options.nodeIds?.length === 1 ? options.nodeIds[0] : options.region?.sliceId
    return single ? (s.doc.nodes[single]?.name || s.doc.name) : s.doc.name
  }
  const htmlPreviewKey = JSON.stringify({
    kind,
    selection: s.selection,
    page: s.page,
    documentId: s.doc.id,
    version: s.version,
    region,
    sliceTransform: selectedSliceTransform,
    selectedSliceId,
    sliceGroupOnly,
    sliceUseBg,
    sliceBgColor,
    locale,
  })
  // Regenerated from the current scope/selection/document on every relevant
  // change, so an open preview can never display a stale scope next to fresh ZIPs.
  const htmlPreview = useMemo(() => {
    if (!htmlPreviewOpen) return null
    try {
      const options = htmlScopeOptions()
      const code = exportDesignCode(s.doc, { maxNodes: resourceLimits().maxHtmlExportNodes, ...options })
      return { srcDoc: sandboxedCodePreview(code), width: Math.max(1, code.bounds.width), height: Math.max(1, code.bounds.height), error: null as string | null }
    } catch (error) {
      return { srcDoc: null, width: 0, height: 0, error: error instanceof Error ? error.message : String(error) }
    }
  }, [htmlPreviewOpen, htmlPreviewKey])
  const interactivePreview = useMemo(() => {
    if (!interactivePreviewOpen) return null
    try {
      const options = htmlScopeOptions()
      const code = exportDesignCode(s.doc, { maxNodes: resourceLimits().maxHtmlExportNodes, ...options })
      return { source: codePreviewSourceFromDesignCode(code), name: htmlZipBaseName(options), error: null as string | null }
    } catch (error) {
      return { source: null, name: '', error: error instanceof Error ? error.message : String(error) }
    }
  }, [interactivePreviewOpen, htmlPreviewKey])
  if (compactFigmaAssets) {
    return (
      <div className="figma-export-floating-host" data-testid="figma-export-floating-card">
        <section
          className="design-tools export-panel export-panel-figma-compact"
          data-ui-mode="figma"
          role="dialog"
          aria-modal="false"
          aria-label={tx('导出', 'Export')}
          tabIndex={-1}
          ref={dialog}
          onKeyDown={(event) => modalKeyDown(event, onClose)}
        >
          <header className="figma-export-compact-header">
            <strong>{tx('导出', 'Export')}</strong>
            <button
              ref={closeButton}
              type="button"
              className="dialog-close-btn"
              onClick={onClose}
              aria-label={tx('关闭切图', 'Close export')}
            >
              ×
            </button>
          </header>
          <div className="export-panel-body figma-export-compact-body">
            <Suspense fallback={<p role="status">{tx('正在读取导出预设…', 'Loading export presets…')}</p>}>
              <AllAssetsExport
                editor={editor}
                selectionOnly={selectionPresets}
                compactFigma
                onOpenFullExport={() => setExpandedFullExport(true)}
                onClose={onClose}
              />
            </Suspense>
          </div>
        </section>
      </div>
    )
  }
  return (
    <>
    {pickCanvas && <ExportRegionPicker editor={editor} canvas={pickCanvas} english={locale==='en'} onCancel={stopPicking} onPick={box=>{
      setRegion({x:String(box.x),y:String(box.y),width:String(box.width),height:String(box.height)})
      setSelectedSliceId('');setSliceGroupOnly(false);setSliceSpecifiedOnly(false);setSliceIncludedIds([]);setSliceUseBg(false)
      setKind('slice');stopPicking();release();setAssets([]);setStatus('')
    }}/>}
    <div className="feature-backdrop" style={pickCanvas ? { visibility: 'hidden' } : undefined}
      onPointerDown={event => dismissModalBackdrop(event, onClose, backdropPointerDismissed, busy)}
      onClick={event => dismissModalBackdrop(event, onClose, backdropPointerDismissed, busy)}>
      {figReview.dialog}
      {sketchReview.dialog}
      {refusalChoice && <ExportRefusalChoiceDialog prompt={refusalChoice} busy={refusalChoiceBusy}
        onCancel={() => setRefusalChoice(null)} onConfirm={() => void runRefusalChoiceExport(refusalChoice)} />}
      <section
        className="design-tools export-panel"
        role="dialog"
        aria-modal="true"
        aria-label={tx('导出图像', 'Export')}
        tabIndex={-1}
        ref={dialog}
        onKeyDown={(event) => modalKeyDown(event, onClose)}
      >
        <header>
          <strong>{tx('导出图像', 'Export')}</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {onOpenFramesPdf && (
              <button
                type="button"
                className="dialog-btn"
                disabled={busy}
                onClick={() => {
                  onClose()
                  onOpenFramesPdf()
                }}
              >
                {tx('将画框导出为 PDF…', 'Export frames to PDF…')}
              </button>
            )}
            <button ref={closeButton} type="button" className="dialog-close-btn" onClick={onClose} aria-label={tx('关闭切图', 'Close export')}>
              {tx('关闭', 'Close')}
            </button>
          </div>
        </header>

        <div className="export-panel-body">
          <fieldset className="dialog-card" style={{ padding: 8 }} disabled={busy}>
            <legend className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{tx('导出目标', 'Export target')}</legend>
            <div className="dialog-segmented">
              <label>
                <input
                  type="radio"
                  name="export-target"
                  checked={kind === 'page'}
                  onChange={() => setKind('page')}
                />
                {tx('整页', 'Page')}
              </label>
              <label>
                <input
                  type="radio"
                  name="export-target"
                  checked={kind === 'selection'}
                  disabled={!s.selection.length}
                  onChange={() => setKind('selection')}
                />
                {tx('选中图层 / 画框', 'Selection')}
              </label>
              <label>
                <input
                  type="radio"
                  name="export-target"
                  disabled={format==='sketch' || format==='fig' || format==='fd'} checked={kind === 'slice'}
                  onChange={() => setKind('slice')}
                />
                {tx('自定义区域', 'Custom region')}
              </label>
              <label>
                <input
                  type="radio"
                  name="export-target"
                  disabled={format==='sketch' || format==='fig' || format==='fd'}
                  checked={kind === 'assets'}
                  onChange={() => { setKind('assets'); setHtmlPreviewOpen(false); release(); setAssets([]); setStatus('') }}
                />
                {selectionPresets ? tx('选区预设', 'Selection presets') : tx('全部图层预设', 'All layer presets')}
              </label>
            </div>
            {kind === 'page' && format !== 'fig' && format !== 'sketch' && format !== 'fd' && (
              <div className="dialog-row" style={{ marginTop: 4 }}>
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 12 }}>
                  <span>{tx('页面留白', 'Page padding')}</span>
                  <input
                    style={{ width: 96, textAlign: 'right' }}
                    aria-label={tx('页面留白', 'Page padding')}
                    type="number"
                    min="0"
                    value={padding}
                    onChange={(event) => setPadding(event.target.value)}
                  />
                </label>
              </div>
            )}
            {kind === 'slice' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                {canvasSlices.length > 0 && (
                  <div className="dialog-field">
                    <span>{tx('画布切片', 'Canvas slice')}</span>
                    <AppSelect
                      ariaLabel={tx('选择画布切片', 'Select canvas slice')}
                      value={selectedSliceId}
                      disabled={busy}
                      minMenuWidth={180}
                      options={[
                        { value: '', label: tx('自定义坐标区域', 'Custom coordinate region') },
                        ...canvasSlices.map(item => ({ value: item.id, label: item.name })),
                      ]}
                      onChange={id => {
                        setSelectedSliceId(id)
                        if (!id) {
                          setSliceGroupOnly(false)
                          setSliceSpecifiedOnly(false)
                          setSliceIncludedIds([])
                          setSliceUseBg(false)
                          return
                        }
                        const sliceNode = s.doc.nodes[id]
                        if (!sliceNode) return
                        const target = sliceExportTarget(s.doc, id)
                        setRegion({
                          x: String(target.bounds.x),
                          y: String(target.bounds.y),
                          width: String(target.bounds.width),
                          height: String(target.bounds.height),
                        })
                        const sliceMode = readSliceLayerMode(s.doc, sliceNode)
                        setSliceGroupOnly(sliceMode === 1)
                        setSliceSpecifiedOnly(sliceMode === 2)
                        setSliceIncludedIds(readSliceIncludedLayerIds(s.doc, sliceNode))
                        const bg = readSliceBackgroundColor(s.doc, sliceNode)
                        setSliceUseBg(Boolean(bg))
                        if (bg) setSliceBgColor(normalizeMatteHex(bg))
                      }}
                    />
                  </div>
                )}
                <div className="dialog-grid-4">
                  {(['x', 'y', 'width', 'height'] as const).map((key) => (
                    <label className="dialog-field" key={key}>
                      <span>{{ x: 'X', y: 'Y', width: tx('宽', 'W'), height: tx('高', 'H') }[key]}</span>
                      <input
                        aria-label={tx(`切片 ${key}`, `Slice ${key}`)}
                        type="number"
                        step="any"
                        value={region[key]}
                        onChange={(event) => {
                          setRegion({ ...region, [key]: event.target.value })
                          if (selectedSliceId) {
                            setSelectedSliceId('')
                            setSliceGroupOnly(false)
                            setSliceSpecifiedOnly(false)
                            setSliceIncludedIds([])
                            setSliceUseBg(false)
                          }
                        }}
                      />
                    </label>
                  ))}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                  <button type="button" className="dialog-btn" disabled={busy} onClick={()=>{
                    const canvas=document.querySelector<HTMLElement>('[data-testid="canvas"]')
                    if(canvas){picking.current=true;setPickCanvas(canvas)}
                  }}>{tx('在画布上框选…','Draw on canvas…')}</button>
                  {selectedSliceInfo && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        aria-label={tx('仅导出组内内容', 'Export group contents only')}
                        disabled={busy || !selectedSliceInfo.hasGroup}
                        checked={sliceGroupOnly && selectedSliceInfo.hasGroup}
                        onChange={(event) => {
                          const checked = event.target.checked
                          setSliceGroupOnly(checked)
                          if (checked) setSliceSpecifiedOnly(false)
                          release(); setAssets([]); setStatus('')
                        }}
                      />
                      <span>{tx('仅导出组内内容', 'Export group contents only')}</span>
                    </label>
                  )}
                  {selectedSliceInfo && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        aria-label={tx('仅导出指定图层', 'Export specified layers only')}
                        disabled={busy}
                        checked={sliceSpecifiedOnly}
                        onChange={(event) => {
                          const checked = event.target.checked
                          setSliceSpecifiedOnly(checked)
                          if (checked) setSliceGroupOnly(false)
                          release(); setAssets([]); setStatus('')
                        }}
                      />
                      <span>{tx('仅导出指定图层', 'Export specified layers only')}</span>
                    </label>
                  )}
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      aria-label={tx('使用切片背景色', 'Use slice background color')}
                      disabled={busy}
                      checked={sliceUseBg}
                      onChange={(event) => {
                        setSliceUseBg(event.target.checked)
                        release(); setAssets([]); setStatus('')
                      }}
                    />
                    <span>{tx('切片背景色', 'Slice background')}</span>
                    {sliceUseBg && (
                      <ColorSwatchPicker
                        label={tx('切片背景色选择器', 'Slice background color')}
                        value={normalizeMatteHex(sliceBgColor)}
                        disabled={busy}
                        onChange={(value) => {
                          setSliceBgColor(normalizeMatteHex(value))
                          release(); setAssets([]); setStatus('')
                        }}
                      />
                    )}
                  </label>
                </div>
                {selectedSliceInfo && sliceSpecifiedOnly && (
                  <div
                    role="group"
                    data-testid="export-panel-slice-included-layers"
                    aria-label={tx('切片包含的图层', 'Included slice layers')}
                    style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', border: '1px solid var(--workspace-border)', borderRadius: 6, maxHeight: 132, overflowY: 'auto' }}
                  >
                    <span style={{ fontSize: 11, color: 'var(--workspace-muted)' }}>
                      {tx(`已选 ${sliceIncludedIds.length} 个图层`, `${sliceIncludedIds.length} layer(s) selected`)}
                    </span>
                    {sliceCandidateLayers.map(item => (
                      <label key={item.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, paddingLeft: Math.min(item.depth, 5) * 10 }}>
                        <input
                          type="checkbox"
                          aria-label={tx(`切片包含图层 ${item.name}`, `Include slice layer ${item.name}`)}
                          disabled={busy}
                          checked={sliceIncludedIds.includes(item.id)}
                          onChange={(event) => {
                            const checked = event.target.checked
                            setSliceIncludedIds(prev => checked ? [...prev, item.id] : prev.filter(id => id !== item.id))
                            release(); setAssets([]); setStatus('')
                          }}
                        />
                        <span>{item.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </fieldset>

          {(() => {
            const showLivePreviewCard = (previewTarget || separateArtboardsActive) &&
              format !== 'sketch' && format !== 'fig' && format !== 'fd' && format !== 'svg' && format !== 'pdf-vector'
            const showArtboardChecklist = uiMode === 'sketch' && artboardFormatSupported && kind === 'page' && artboards.length > 0
            if (!showLivePreviewCard && !showArtboardChecklist) return null
            return (
            <div className="dialog-card export-preview-card">
              {showLivePreviewCard && (previewTarget ? (
                <ExportLivePreview
                  doc={s.doc}
                  pageId={s.page}
                  target={previewTarget}
                  scale={previewScale}
                  format={format}
                  colorOutput={previewColorOutput}
                  quality={format === 'jpeg' ? jpegQuality : format === 'webp' ? webpQuality : undefined}
                  jpegMatteColor={effectiveJpegMatteColor}
                  webpLossless={webpLossless}
                  webpQuality={webpQuality}
                  sliceGroupOnly={sliceGroupOnly}
                  sliceUseBg={sliceUseBg}
                  sliceBgColor={normalizeMatteHex(sliceBgColor)}
                  selectedSliceId={selectedSliceId}
                  label={tx}
                />
              ) : (
                <figure className="export-live-preview">
                  <span className="export-live-preview-empty" aria-hidden="true" />
                  <figcaption>{tx('请勾选至少一个画板', 'Choose at least one artboard')}</figcaption>
                </figure>
              ))}
              {showArtboardChecklist && (
                <fieldset className="export-artboard-grid" disabled={busy}>
                  <legend>{tx('画板', 'Artboards')}</legend>
                  <label className="check-row">
                    <input type="checkbox" checked={exportArtboards} onChange={event => setExportArtboards(event.target.checked)} />
                    {tx('分别导出勾选的画板', 'Export each checked artboard')}
                  </label>
                  <ul>
                    {artboards.map(board => (
                      <li key={board.id}>
                        <label>
                          <input type="checkbox" checked={checkedArtboards.includes(board.id)} onChange={event => {
                            const next = new Set(checkedArtboards)
                            if (event.target.checked) next.add(board.id)
                            else next.delete(board.id)
                            setChosenArtboards([...next])
                          }} />
                          <span>{board.name}</span>
                          <small>{Math.round(board.width)} × {Math.round(board.height)}</small>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )}
            </div>
            )
          })()}

          {kind === 'assets' && <Suspense fallback={<p role="status">{tx('正在读取导出预设…', 'Loading export presets…')}</p>}><AllAssetsExport editor={editor} selectionOnly={selectionPresets} onClose={onClose} /></Suspense>}

          {kind !== 'assets' && <div className="dialog-card" data-testid="export-panel-presets-card">
            <div className="dialog-row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div className="dialog-field" style={{ flex: 1 }}>
                <span>{tx('快速应用导出预设', 'Apply export preset')}</span>
                <AppSelect
                  ariaLabel={tx('快速应用导出预设', 'Apply export preset')}
                  value=""
                  disabled={busy}
                  minMenuWidth={200}
                  options={[
                    { value: '', label: tx('选择预设…', 'Choose preset…') },
                    ...exportPresets.map(preset => ({ value: preset.id, label: preset.name })),
                  ]}
                  onChange={value => {
                    const chosen = exportPresets.find(item => item.id === value)
                    if (chosen) applyPresetInDialog(chosen)
                  }}
                />
              </div>
              <button
                type="button"
                className="dialog-btn"
                data-testid="export-panel-manage-presets"
                aria-expanded={showPresetManager}
                disabled={busy}
                onClick={() => setShowPresetManager(value => !value)}
              >
                {showPresetManager ? tx('收起预设管理', 'Hide presets') : tx('管理预设…', 'Manage presets…')}
              </button>
            </div>
            {showPresetManager && (
              <div style={{ marginTop: 10 }}>
                <ExportPresetsManager compact onApply={applyPresetInDialog} />
              </div>
            )}
          </div>}

          {kind !== 'assets' && (
            <div className="dialog-card">
              <div className="dialog-grid-2">
                <label className="dialog-field">
                  <span>{tx('格式', 'Format')}</span>
                  <AppSelect
                    ariaLabel={tx('导出图像格式', 'Export image format')}
                    value={format}
                    disabled={busy}
                    minMenuWidth={220}
                    options={[
                      { value: 'png', label: 'PNG' },
                      { value: 'jpeg', label: 'JPEG' },
                      { value: 'webp', label: tx('WebP（无损 / 有损）', 'WebP (lossless / lossy)') },
                      ...((supportsAvifEncode() || format === 'avif') ? [{ value: 'avif' as const, label: 'AVIF' }] : []),
                      { value: 'svg', label: tx('SVG / SVGZ（矢量）', 'SVG / SVGZ (vector)') },
                      { value: 'pdf-vector', label: tx('PDF（矢量）', 'PDF (vector)'), disabled: vectorPdfBlocked },
                      { value: 'pdf', label: tx('PDF（精确位图）', 'PDF (exact bitmap)') },
                      { value: 'tiff', label: 'TIFF' },
                      { value: 'heic', label: 'HEIC' },
                      { value: 'fig', label: tx('Figma（原生 .fig）','Figma (native .fig)') },
                      { value: 'sketch', label: tx('Sketch（可编辑）','Sketch (editable)') },
                      { value: 'fd', label: tx('Futureox Design（无损 .fd）','Futureox Design (lossless .fd)') },
                    ]}
                    onChange={next => {
                      setFormat(next)
                      if (next === 'sketch') {
                        if (kind === 'slice' || kind === 'selection' && !s.selection.length) setKind('page')
                      } else if ((next === 'fig' || next === 'fd') && (kind === 'slice' || kind === 'selection' && !s.selection.length)) setKind('page')
                      setStatus('')
                      release()
                      setAssets([])
                    }}
                  />
                </label>
                {format === 'png' && !s.doc.colorManagement && (
                  <label className="dialog-field">
                    <span>{tx('渲染参考', 'Rendering reference')}</span>
                    <AppSelect
                      ariaLabel={tx('PNG 渲染参考', 'PNG rendering reference')}
                      value={figmaTarget}
                      disabled={busy}
                      minMenuWidth={200}
                      options={[
                        { value: 'document', label: tx('跟随文档', 'Document setting') },
                        { value: 'browser', label: tx('Figma 浏览器导出', 'Figma browser export') },
                      ]}
                      onChange={next => { setFigmaTarget(next); release(); setAssets([]); setStatus('') }}
                    />
                  </label>
                )}
                {(format === 'png' || format === 'jpeg' || format === 'webp' || format === 'avif' || format === 'tiff' || format === 'heic' || format === 'pdf' || format === 'pdf-vector') && (
                  <label className="dialog-field">
                    <span>{tx('色彩空间', 'Color space')}</span>
                    <AppSelect
                      ariaLabel={tx('导出色彩空间', 'Export color space')}
                      value={gamut}
                      disabled={busy}
                      minMenuWidth={140}
                      options={[
                        { value: 'srgb', label: 'sRGB' },
                        { value: 'display-p3', label: 'Display P3' },
                      ]}
                      onChange={next => setGamut(next)}
                    />
                  </label>
                )}
                {format === 'png' && (s.doc.colorManagement || figmaTarget === 'document') && (
                  <label className="dialog-field">
                    <span>{tx('色深', 'Color depth')}</span>
                    <AppSelect
                      ariaLabel={tx('导出色深', 'Export color depth')}
                      value={String(pngDepth)}
                      disabled={busy}
                      minMenuWidth={120}
                      options={[
                        { value: '8', label: '8-bit' },
                        { value: '16', label: '16-bit' },
                      ]}
                      onChange={next => { setPngDepth(next === '16' ? 16 : 8); release(); setAssets([]); setStatus('') }}
                    />
                  </label>
                )}
              </div>
              {format === 'jpeg' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  <div className="dialog-row" style={{ gap: 10, alignItems: 'center' }}>
                    <span style={{ fontSize: 12 }}>{tx('JPEG 质量', 'JPEG quality')}</span>
                    <input
                      aria-label={tx('JPEG 质量滑块', 'JPEG quality slider')}
                      type="range"
                      min={1}
                      max={100}
                      step={1}
                      value={jpegQuality}
                      disabled={busy}
                      style={{ flex: 1 }}
                      onChange={event => {
                        const next = Math.max(1, Math.min(100, Number(event.target.value) || 100))
                        setJpegQuality(next)
                        setJpegQualityDraft(String(next))
                        release(); setAssets([]); setStatus('')
                      }}
                    />
                    <input
                      aria-label={tx('JPEG 质量', 'JPEG quality')}
                      type="number"
                      min={1}
                      max={100}
                      step={1}
                      value={jpegQualityDraft}
                      disabled={busy}
                      style={{ width: 64, textAlign: 'right' }}
                      onChange={event => setJpegQualityDraft(event.target.value)}
                      onInput={event => setJpegQualityDraft(event.currentTarget.value)}
                      onBlur={event => commitQualityDraft('jpeg', event.currentTarget.value)}
                      onKeyDown={event => {
                        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                        if (event.key !== 'Enter') return
                        event.preventDefault()
                        commitQualityDraft('jpeg', event.currentTarget.value)
                      }}
                    />
                    <span style={{ fontSize: 11, color: 'var(--workspace-muted)' }}>%</span>
                  </div>
                  <div className="dialog-row" style={{ gap: 10, alignItems: 'center' }}>
                    <span style={{ fontSize: 12 }}>{tx('透明区域底色 (Matte)', 'Matte background color')}</span>
                    <ColorSwatchPicker
                      label={tx('JPEG 底色选择器', 'JPEG matte color')}
                      value={normalizeMatteHex(jpegMatteColor)}
                      disabled={busy}
                      onChange={value => {
                        setJpegMatteColor(normalizeMatteHex(value))
                        release(); setAssets([]); setStatus('')
                      }}
                    />
                    <input
                      aria-label={tx('JPEG 底色十六进制', 'JPEG matte hex')}
                      type="text"
                      value={jpegMatteColor}
                      disabled={busy}
                      style={{ width: 88, fontFamily: 'monospace', fontSize: 12 }}
                      onChange={event => {
                        setJpegMatteColor(event.target.value)
                        release(); setAssets([]); setStatus('')
                      }}
                      onInput={event => {
                        setJpegMatteColor(event.currentTarget.value)
                        release(); setAssets([]); setStatus('')
                      }}
                      onBlur={() => setJpegMatteColor(normalizeMatteHex(jpegMatteColor))}
                    />
                  </div>
                  <div className="dialog-row" style={{ gap: 12, flexWrap: 'wrap' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        aria-label={tx('渐进式 JPG', 'Progressive JPG')}
                        checked={progressiveJpeg}
                        disabled={busy}
                        onChange={event => {
                          setProgressiveJpeg(event.target.checked)
                          release(); setAssets([]); setStatus('')
                        }}
                      />
                      <span>{tx('渐进式 JPG', 'Progressive JPG')}</span>
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        aria-label={tx('存储为 Web 所用格式', 'Save for the web')}
                        checked={saveForWeb}
                        disabled={busy}
                        onChange={event => {
                          setSaveForWeb(event.target.checked)
                          release(); setAssets([]); setStatus('')
                        }}
                      />
                      <span>{tx('存储为 Web 所用格式', 'Save for the web')}</span>
                    </label>
                  </div>
                </div>
              )}
              {format === 'png' && (
                <div className="dialog-row" style={{ gap: 12, flexWrap: 'wrap', marginTop: 8 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      aria-label={tx('交错 PNG', 'Interlace PNG')}
                      checked={interlacePng}
                      disabled={busy}
                      onChange={event => {
                        setInterlacePng(event.target.checked)
                        release(); setAssets([]); setStatus('')
                      }}
                    />
                    <span>{tx('交错 PNG', 'Interlace PNG')}</span>
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      aria-label={tx('存储为 Web 所用格式', 'Save for the web')}
                      checked={saveForWeb}
                      disabled={busy}
                      onChange={event => {
                        setSaveForWeb(event.target.checked)
                        release(); setAssets([]); setStatus('')
                      }}
                    />
                    <span>{tx('存储为 Web 所用格式', 'Save for the web')}</span>
                  </label>
                </div>
              )}
              {format === 'webp' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      aria-label={tx('WebP 无损编码', 'Lossless WebP')}
                      checked={webpLossless}
                      disabled={busy}
                      onChange={event => {
                        setWebpLossless(event.target.checked)
                        release(); setAssets([]); setStatus('')
                      }}
                    />
                    <span>{tx('无损编码（默认精确 Rust VP8L）', 'Lossless encoding (default exact Rust VP8L)')}</span>
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      aria-label={tx('存储为 Web 所用格式', 'Save for the web')}
                      checked={saveForWeb}
                      disabled={busy}
                      onChange={event => {
                        setSaveForWeb(event.target.checked)
                        release(); setAssets([]); setStatus('')
                      }}
                    />
                    <span>{tx('存储为 Web 所用格式', 'Save for the web')}</span>
                  </label>
                  {!webpLossless && (
                    <div className="dialog-row" style={{ gap: 10, alignItems: 'center' }}>
                      <span style={{ fontSize: 12 }}>{tx('WebP 有损质量', 'WebP lossy quality')}</span>
                      <input
                        aria-label={tx('WebP 质量滑块', 'WebP quality slider')}
                        type="range"
                        min={1}
                        max={99}
                        step={1}
                        value={webpQuality}
                        disabled={busy}
                        style={{ flex: 1 }}
                        onChange={event => {
                          const next = Math.max(1, Math.min(99, Number(event.target.value) || 90))
                          setWebpQuality(next)
                          setWebpQualityDraft(String(next))
                          release(); setAssets([]); setStatus('')
                        }}
                      />
                      <input
                        aria-label={tx('WebP 质量', 'WebP quality')}
                        type="number"
                        min={1}
                        max={99}
                        step={1}
                        value={webpQualityDraft}
                        disabled={busy}
                        style={{ width: 64, textAlign: 'right' }}
                        onChange={event => setWebpQualityDraft(event.target.value)}
                        onInput={event => setWebpQualityDraft(event.currentTarget.value)}
                        onBlur={event => commitQualityDraft('webp', event.currentTarget.value)}
                        onKeyDown={event => {
                          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                          if (event.key !== 'Enter') return
                          event.preventDefault()
                          commitQualityDraft('webp', event.currentTarget.value)
                        }}
                      />
                      <span style={{ fontSize: 11, color: 'var(--workspace-muted)' }}>%</span>
                    </div>
                  )}
                </div>
              )}
              {(format === 'png' || format === 'webp' || format === 'avif' || format === 'svg' || format === 'tiff' || format === 'heic' || format === 'pdf' || format === 'pdf-vector') && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    aria-label={tx('透明背景', 'Transparent background')}
                    checked={transparentBackground}
                    disabled={busy}
                    onChange={event => {
                      setTransparentBackground(event.target.checked)
                      release(); setAssets([]); setStatus('')
                    }}
                  />
                  <span>{tx('透明背景（导出时隐藏页面/画框底色，缩略图以棋盘格显示透明区域）', 'Transparent background (omit page/frame fill; checkerboard previews alpha)')}</span>
                </label>
              )}
              {showTrimTransparentPixels && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    aria-label={tx('修剪透明像素', 'Trim transparent pixels')}
                    aria-checked={trimTransparentMixed ? 'mixed' : trimTransparentPixels}
                    ref={input => { if (input) input.indeterminate = trimTransparentMixed }}
                    checked={trimTransparentPixels}
                    disabled={busy}
                    onChange={event => {
                      const trim = event.currentTarget.checked
                      if (!commitPendingEdits(editor)) return
                      const targets = kind === 'selection'
                        ? s.selection.filter(id => !!s.doc.nodes[id])
                        : selectedSliceId && s.doc.nodes[selectedSliceId] ? [selectedSliceId] : []
                      if (targets.length) {
                        editor.updateProperties(targets, (target, doc) => {
                          setSketchExportTrim(doc, target, trim)
                        }, '修剪透明像素')
                      } else if (kind === 'slice') {
                        setCustomSliceTrim(trim)
                      }
                      release(); setAssets([]); setStatus('')
                    }}
                  />
                  <span>{tx('修剪透明像素', 'Trim transparent pixels')}</span>
                </label>
              )}
              {format === 'pdf-vector' && s.doc.colorManagement?.compositingSpace === 'display-p3' && gamut !== 'display-p3' && (
                <p className="dialog-status-note" role="note">{tx('文档使用 Display P3 合成；矢量 PDF 需选择 Display P3（或改用精确位图 PDF）。', 'This document uses Display P3 compositing; vector PDF requires Display P3 (or use exact bitmap PDF).')}</p>
              )}
              {vectorCheckError && <p className="dialog-status-note" role="alert">{tx(`矢量 PDF 预检异常（${vectorCheckError}），为确保输出安全已禁用矢量 PDF 选项；可导出 PDF（精确位图）。`, `Vector PDF preflight failed (${vectorCheckError}); vector PDF is disabled fail-closed. Exact bitmap PDF remains available.`)}</p>}
              {!vectorCheckError && vectorIssues.length>0 && <p className="dialog-status-note" role="note">{tx(`当前导出内容包含${vectorIssues.join('、')}，矢量 PDF 暂不支持，该项已禁用；可导出 PDF（精确位图）。`, `This export includes ${vectorIssues.map(issue => translateProperty(issue, 'en')).join(', ')}. Vector PDF cannot keep that yet, so the option is disabled. Exact bitmap PDF is available.`)}</p>}
            </div>
          )}

          {kind !== 'assets' && format === 'svg' && <fieldset className="dialog-card" disabled={busy}>
            <legend>{tx('SVG 矢量选项', 'SVG vector options')}</legend>
            <div className="dialog-grid-2">
              <label className="dialog-field"><span>{tx('视口倍率', 'Viewport scale')}</span><input aria-label={tx('SVG 视口倍率', 'SVG viewport scale')} type="number" min="0.001" max="128" step="any" value={svgScale} onChange={e => setSvgScale(e.target.value)} /></label>
              <label className="dialog-field"><span>{tx('文字模式', 'Text mode')}</span>
                <AppSelect
                  ariaLabel={tx('SVG 文字模式', 'SVG text mode')}
                  value={textMode}
                  disabled={busy}
                  minMenuWidth={240}
                  options={[
                    { value: 'outlines', label: tx('轮廓（保持外观）', 'Outlines (keep appearance)') },
                    { value: 'editable', label: tx('可编辑文字（需要对应字体）', 'Editable text (needs the font)') },
                  ]}
                  onChange={next => setTextMode(next)}
                />
              </label>
              <label className="dialog-field"><span>{tx('坐标精度', 'Coordinate precision')}</span>
                <AppSelect
                  ariaLabel={tx('SVG 坐标精度', 'SVG coordinate precision')}
                  value={precision}
                  disabled={busy}
                  minMenuWidth={220}
                  options={[
                    { value: '', label: tx('保留原始精度', 'Keep original precision') },
                    ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ value: String(n), label: tx(`${n} 位小数（有损）`, `${n} decimal places (lossy)`) })),
                  ]}
                  onChange={next => setPrecision(next)}
                />
              </label>
              <label className="dialog-field"><span>{tx('压缩', 'Compression')}</span>
                <AppSelect
                  ariaLabel={tx('SVG 压缩', 'SVG compression')}
                  value={compression}
                  disabled={busy}
                  minMenuWidth={200}
                  options={[
                    { value: 'none', label: tx('无（.svg）', 'None (.svg)') },
                    { value: 'gzip', label: tx('无损 gzip（.svgz）', 'Lossless gzip (.svgz)') },
                  ]}
                  onChange={next => setCompression(next)}
                />
              </label>
            </div>
            <div className="dialog-row" style={{ gap: 12, flexWrap: 'wrap', marginTop: 8 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  aria-label={tx('包含 "id" 属性', 'Include "id" attribute')}
                  checked={svgIncludeId}
                  disabled={busy}
                  onChange={e => setSvgIncludeId(e.target.checked)}
                />
                <span>{tx('包含 "id" 属性', 'Include "id" attribute')}</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  aria-label={tx('简化描边', 'Simplify stroke')}
                  checked={svgSimplifyStroke}
                  disabled={busy}
                  onChange={e => setSvgSimplifyStroke(e.target.checked)}
                />
                <span>{tx('简化描边', 'Simplify stroke')}</span>
              </label>
            </div>
            {textMode === 'editable' && <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11 }}><input type="checkbox" checked={embedFonts} onChange={e => setEmbedFonts(e.target.checked)} /><span>{tx(`嵌入本地字体（我确认拥有可编辑再分发授权；TTF/OTF 含内置字体总计不超过 ${Math.round(resourceLimits().maxDocumentFontTotalBytes / 1024 / 1024)} MiB；宿主可能忽略嵌入字体）`, `Embed local fonts (I confirm an editable redistribution license; TTF/OTF plus built-in fonts stay within ${Math.round(resourceLimits().maxDocumentFontTotalBytes / 1024 / 1024)} MiB; the host may ignore embedded fonts)`)}</span></label>}
            {textMode === 'editable' && !embedFonts && <p className="dialog-status-note">{tx('字体不会嵌入；缺失字体、回退和浏览器排版可能改变外观。高级文字样式需使用轮廓模式。', 'Fonts are not embedded. Missing fonts, fallback and browser layout can change the appearance. Advanced text styles need outline mode.')}</p>}
          </fieldset>}

          {kind !== 'assets' && format!=='sketch' && format !== 'fig' && format !== 'fd' && format !== 'pdf-vector' && format !== 'svg' && <fieldset className="dialog-card" disabled={busy}>
            <legend>{tx('倍率', 'Scale')}</legend>
            <div className="dialog-pill-group">
              {[...new Set([1, 2, 3, ...scales])].sort((a, b) => a - b).map((scale) => (
                <label className="dialog-pill-check" key={scale}>
                  <input
                    type="checkbox"
                    checked={scales.includes(scale)}
                    onChange={(event) =>
                      setScales(
                        event.target.checked
                          ? [...scales, scale]
                          : scales.filter((value) => value !== scale),
                      )
                    }
                  />
                  {scale}x
                </label>
              ))}
              {dimensionScales.map(dim => (
                <label className="dialog-pill-check" key={`${dim.unit}:${dim.value}`}>
                  <input
                    type="checkbox"
                    checked
                    onChange={() =>
                      setDimensionScales(prev => prev.filter(item => !(item.unit === dim.unit && item.value === dim.value)))
                    }
                  />
                  {dim.value}{dim.unit}
                </label>
              ))}
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                <input
                  style={{ width: 132 }}
                  placeholder={tx('如 2x、100w、200h', 'e.g. 2x, 100w, 200h')}
                  aria-label={tx('自定义导出倍率', 'Custom export scale')}
                  type="text"
                  inputMode="decimal"
                  value={customScale}
                  onChange={e => setCustomScale(e.target.value)}
                />
                <button type="button" className="dialog-btn" onClick={() => {
                  const maxSide = resourceLimits().maxExportSide
                  const parsed = parseExportScaleInput(customScale, maxSide)
                  if (!parsed.ok) {
                    setStatus(parsed.reason === 'invalid_dimension'
                      ? tx(`宽/高约束必须为 1–${maxSide} 的整数（如 100w、200h）`, `Width/height constraints must be integers from 1 to ${maxSide} (e.g. 100w, 200h).`)
                      : tx('自定义倍率必须在 0.001–128 之间，或输入 100w / 200h', 'Custom scale must be from 0.001 to 128, or enter 100w / 200h.'))
                    return
                  }
                  const limit = resourceLimits().maxExportScales
                  if (parsed.size.unit === 'x') {
                    const value = parsed.size.value
                    if (!scales.includes(value) && scales.length + dimensionScales.length >= limit) {
                      setStatus(tx(`最多选择 ${limit} 个导出倍率`, `Choose at most ${limit} export scales.`))
                      return
                    }
                    setScales([...new Set([...scales, value])])
                  } else {
                    const nextDim: ExportDimensionScale = { unit: parsed.size.unit, value: parsed.size.value }
                    const exists = dimensionScales.some(item => item.unit === nextDim.unit && item.value === nextDim.value)
                    if (!exists && scales.length + dimensionScales.length >= limit) {
                      setStatus(tx(`最多选择 ${limit} 个导出倍率`, `Choose at most ${limit} export scales.`))
                      return
                    }
                    if (!exists) setDimensionScales([...dimensionScales, nextDim])
                  }
                  setCustomScale('')
                  setStatus('')
                }}>{tx('添加倍率', 'Add scale')}</button>
              </div>
            </div>
          </fieldset>}

          {kind !== 'assets' && videoReady && pageClip && <fieldset className="dialog-card" disabled={busy}>
            <legend>{tx('动效预览', 'Motion preview')}</legend>
            <div className="dialog-grid-2" style={{ marginBottom: 8 }}>
              <div className="dialog-field">
                <span>{tx('动画片段', 'Animation clip')}</span>
                <AppSelect
                  ariaLabel={tx('导出动画片段', 'Animation clip')}
                  value={pageClip.id}
                  disabled={busy}
                  minMenuWidth={180}
                  options={pageClips.map(item => ({ value: item.id, label: item.name }))}
                  onChange={setSelectedClipId}
                />
              </div>
              <div className="dialog-field">
                <span>{tx('帧率', 'Frame rate')}</span>
                <AppSelect
                  ariaLabel={tx('视频帧率', 'Video frame rate')}
                  value={String(motionFps)}
                  disabled={busy}
                  minMenuWidth={120}
                  options={MOTION_VIDEO_FPS_OPTIONS.map(fps => ({ value: String(fps), label: `${fps} fps` }))}
                  onChange={value => {
                    fpsChosenByUser.current = true
                    setMotionFps(Number(value))
                  }}
                />
              </div>
            </div>
            <div className="dialog-row">
              <span className="dialog-status-note">{tx(`把「${pageClip.name}」按 ${motionFps} 帧/秒烘焙完整一轮${pageClip.repeat === 'alternate' ? '（含往返）' : ''}（最多 300 帧），再交给打包的 FFmpeg。`, `Bakes one full cycle of “${pageClip.name}”${pageClip.repeat === 'alternate' ? ' (including return)' : ''} at ${motionFps} fps (up to 300 frames), then the bundled FFmpeg encodes it.`)}</span>
              <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                <button type="button" className="dialog-btn" onClick={() => void exportPageMotion('mp4')}>MP4</button>
                <button type="button" className="dialog-btn" onClick={() => void exportPageMotion('webm')}>WebM</button>
              </div>
            </div>
          </fieldset>}

          {kind !== 'assets' && <fieldset className="dialog-card" disabled={busy}>
            <legend>{tx('HTML / CSS / Tailwind 代码转化 (Flex / Grid)', 'HTML / CSS / Tailwind Handoff (Flex / Grid)')}</legend>
            <div className="dialog-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="dialog-btn"
                onClick={() => void (async () => {
                  try {
                    const options = htmlScopeOptions()
                    const { copyDesignHtml } = await import('./html-handoff')
                    await copyDesignHtml(s.doc, options)
                    setStatus(tx('已复制 HTML + CSS 代码到剪贴板（近似语义交付）', 'Copied approximate HTML + CSS to clipboard.'))
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : String(error))
                  }
                })()}
              >
                {tx('复制为 HTML', 'Copy as HTML')}
              </button>
              <button
                type="button"
                className="dialog-btn"
                onClick={() => void (async () => {
                  try {
                    const options = htmlScopeOptions()
                    const base = htmlZipBaseName(options)
                    const { exportDesignHtmlZip } = await import('./html-handoff')
                    const out = await exportDesignHtmlZip(s.doc, base, options)
                    if (out.status === 'cancelled') {
                      setStatus(tx('已取消导出 HTML 包', 'HTML bundle export cancelled.'))
                    } else {
                      if (out.revealToken) setRevealToken(out.revealToken)
                      setStatus(tx(`已导出 ${out.displayName ?? 'design-html.zip'}`, `Exported ${out.displayName ?? 'design-html.zip'}`))
                    }
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : String(error))
                  }
                })()}
              >
                {tx('导出 HTML 组件包 (.zip)', 'Export HTML bundle (.zip)')}
              </button>
              <button
                type="button"
                className="dialog-btn"
                onClick={() => void (async () => {
                  try {
                    const options = htmlScopeOptions()
                    await copyDesignTailwindHtml(s.doc, options)
                    setStatus(tx('已复制 Tailwind CSS HTML 代码到剪贴板（近似语义交付）', 'Copied approximate Tailwind CSS HTML to clipboard.'))
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : String(error))
                  }
                })()}
              >
                {tx('复制 Tailwind HTML', 'Copy Tailwind HTML')}
              </button>
              <button
                type="button"
                className="dialog-btn"
                onClick={() => void (async () => {
                  try {
                    const options = htmlScopeOptions()
                    const base = htmlZipBaseName(options)
                    const out = await exportDesignTailwindZip(s.doc, base, options)
                    if (out.status === 'cancelled') {
                      setStatus(tx('已取消导出 Tailwind HTML 包', 'Tailwind HTML bundle export cancelled.'))
                    } else {
                      if (out.revealToken) setRevealToken(out.revealToken)
                      setStatus(tx(`已导出 ${out.displayName ?? 'design-tailwind.zip'}`, `Exported ${out.displayName ?? 'design-tailwind.zip'}`))
                    }
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : String(error))
                  }
                })()}
              >
                {tx('导出 Tailwind 包 (.zip)', 'Export Tailwind (.zip)')}
              </button>
              <button
                type="button"
                className="dialog-btn"
                aria-expanded={htmlPreviewOpen}
                onClick={() => setHtmlPreviewOpen(open => !open)}
              >
                {htmlPreviewOpen ? tx('收起 HTML 预览', 'Hide HTML preview') : tx('预览 HTML', 'Preview HTML')}
              </button>
              <button
                type="button"
                className="dialog-btn"
                aria-expanded={interactivePreviewOpen}
                data-testid="export-interactive-preview-toggle"
                onClick={() => setInteractivePreviewOpen(open => !open)}
              >
                {interactivePreviewOpen ? tx('收起点选即改', 'Hide Point and edit') : tx('点选即改', 'Point and edit')}
              </button>
            </div>
            <p className="dialog-status-note html-preview-note" style={{ marginTop: 6 }}>
              {locale === 'en' ? APPROXIMATE_HTML_NOTICE_EN : APPROXIMATE_HTML_NOTICE_ZH}
            </p>
            {htmlPreview?.error && (
              <p className="dialog-status-note" role="alert" style={{ marginTop: 6 }}>{htmlPreview.error}</p>
            )}
            {htmlPreview?.srcDoc && (
              <HtmlPreviewFrame
                title={tx('HTML 近似交付预览', 'HTML approximate handoff preview')}
                srcDoc={htmlPreview.srcDoc}
                width={htmlPreview.width}
                height={htmlPreview.height}
              />
            )}
            {interactivePreview?.error && (
              <p className="dialog-status-note" role="alert" style={{ marginTop: 6 }}>{interactivePreview.error}</p>
            )}
            {interactivePreview?.source && (
              <InteractiveCodePreview
                key={htmlPreviewKey}
                editor={editor}
                initialSource={interactivePreview.source}
                initialName={interactivePreview.name}
                locale={locale}
                embedded
                onClose={() => setInteractivePreviewOpen(false)}
              />
            )}
          </fieldset>}

          {kind !== 'assets' && !!assets.length && <div className="export-assets-grid export-assets">
            {assets.map((asset) => (
              <figure key={`${asset.name}-${asset.scale}`}>
                {asset.name.endsWith('.mp4') || asset.name.endsWith('.webm') ? <span className="dialog-badge">{asset.name.endsWith('.mp4') ? 'MP4' : 'WebM'}</span> : asset.name.endsWith('.svgz') ? <span className="dialog-badge">{tx('SVGZ · 矢量', 'SVGZ · vector')}</span> : asset.name.endsWith('.tiff') ? <span className="dialog-badge">{tx('TIFF · 8 位未压缩', 'TIFF · 8-bit uncompressed')}</span> : asset.name.endsWith('.heic') ? <span className="dialog-badge">{tx('HEIC · 无损 4:4:4', 'HEIC · lossless 4:4:4')}</span> : asset.pdf ? <span className="dialog-badge">{asset.pdfVector ? tx('PDF · 矢量', 'PDF · vector') : tx('PDF · 精确位图', 'PDF · exact bitmap')}</span> : <div className="export-preview-checkerboard" data-checkerboard="true"><img src={asset.url} alt={tx(`${asset.scale}x 切图预览`, `${asset.scale}x export preview`)} /></div>}
                <figcaption>
                  {asset.width} × {asset.height} {asset.pdfVector ? 'pt' : 'px'}
                </figcaption>
                {hasNativeSave ? (
                  <button
                    type="button"
                    className="dialog-btn"
                    title={`${tx('保存', 'Save')} ${asset.name}`}
                    onClick={() => void saveGeneratedAssets([asset])}
                  >
                    <span className="export-asset-name">{tx('保存…', 'Save…')} {asset.name}</span>
                  </button>
                ) : (
                  <a href={asset.url} download={asset.name} title={`${tx('下载', 'Download')} ${asset.name}`}>
                    {tx('下载', 'Download')} {asset.name}
                  </a>
                )}
              </figure>
            ))}
          </div>}
          {kind !== 'assets' && assets.length > 1 && hasNativeFolder && (
            <div className="dialog-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="dialog-btn" disabled={busy} onClick={() => void saveGeneratedAssets(assets)}>
                {tx(`全部保存到文件夹…（${assets.length} 个文件）`, `Save all to folder… (${assets.length} files)`)}
              </button>
            </div>
          )}

          {kind !== 'assets' && <details className="dialog-details">
            <summary>{tx('色彩与格式说明', 'Color and format details')}</summary>
            <div className="dialog-details-body">
              <p>{kind === 'selection'
                ? tx('按选中图层的几何边界裁切，保留内部效果与蒙版；不包含其他图层或祖先效果。合并为一个文件。', 'Crops to the selection bounds and keeps effects and masks inside it. Other layers and ancestor effects are excluded. The selection is one file.')
                : kind === 'slice'
                  ? tx('按页面坐标裁切，保留该区域的整页合成效果。', 'Crops in page coordinates and keeps the composited page in that region.')
                  : tx('包含可见内容和效果，页面留白可设为 0。', 'Includes visible content and effects. Page padding can be 0.')}</p>
              {format !== 'sketch' && format !== 'fig' && format !== 'fd' && <p className="export-color-note">{tx(
                '默认是 sRGB：8 位 PNG 写入 sRGB 色彩块和 sRGB ICC。选择 Display P3 时，同一套 sRGB 像素会换算成 Display P3 并写入 ICC 与 cICP；JPEG、无损 WebP、TIFF、HEIC 和位图 PDF 带上同一份描述文件。这不改画布合成，也不是默认 PNG。有损 WebP 与 AVIF 使用浏览器 Canvas 编码，无法保留 Display P3 的色域与 ICC；选择 Display P3 时会明确拒绝导出而不会静默回退到 sRGB。其他色彩空间仍用 PNG。SVG 的 gzip 导出是 .svgz。桌面版在安装了打包的 FFmpeg 时，可以把当前页的动画烘焙成帧，再由 Rust 调用该二进制编成 MP4 或 WebM，不走系统 PATH。没有这个二进制时（含网页版）仍只导出静帧。',
                'The default is sRGB: 8-bit PNG writes an sRGB chunk and an sRGB ICC profile. Display P3 converts those sRGB samples and writes an ICC profile plus cICP. JPEG, lossless WebP, TIFF, HEIC and bitmap PDF carry the same profile. This does not change canvas compositing, and it is not the default PNG. Lossy WebP and AVIF use browser Canvas encoding and cannot retain Display P3 gamut or ICC; choosing Display P3 fails closed instead of silently falling back to sRGB. Other color spaces still use PNG. Gzip SVG export is .svgz. On the desktop, when the bundled FFmpeg is installed, the current page animation can be baked to frames and encoded to MP4 or WebM by Rust invoking that binary, not a PATH lookup. Without that binary, including on the web, export stays a still image.',
              )}</p>}
              {format === 'svg' && <p>{tx('倍率仅改变矢量视口尺寸，不是像素分辨率。精度舍入会改变几何形状；无损 gzip 不改变解压后的 SVG。FD 和 Sketch 原生文件不使用这些矢量选项。', 'Scale changes the vector viewport, not pixel resolution. Precision rounding changes geometry; lossless gzip does not change the decompressed SVG. FD and Sketch files do not use these vector options.')}</p>}
              {format === 'jpeg' && <p>{tx(`JPEG 为有损格式，当前质量 ${jpegQuality}%，透明区域填充底色 ${effectiveJpegMatteColor}，并写入 ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICC 描述文件。`, `JPEG is lossy, uses quality ${jpegQuality}%, composites transparent areas over matte ${effectiveJpegMatteColor}, and embeds a ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICC profile.`)}</p>}
              {format === 'webp' && <p>{webpLossless
                ? tx(`WebP 当前为无损 VP8L 编码，保留完整透明度与 ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICC。`, `WebP is using lossless VP8L encoding with full transparency and a ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICC profile.`)
                : tx(`WebP 当前为有损编码（质量 ${webpQuality}%，由浏览器 Canvas 编码；若运行环境不支持有损 WebP 将自动回退至 Rust 无损 VP8L）。有损 WebP 仅支持 sRGB；选择 Display P3 时会明确拒绝导出。`, `WebP is using lossy encoding (quality ${webpQuality}%, via browser canvas; automatically falls back to lossless Rust VP8L if unavailable). Lossy WebP supports sRGB only; Display P3 is rejected explicitly.`)}</p>}
              {format === 'tiff' && <p>{tx(`TIFF 导出未压缩的 8 位图像，保留透明度以及 ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} 配置。16 位样本会量化为 8 位；文档里的 HDR 数值保持不变。`, `TIFF exports an uncompressed 8-bit image with transparency and a ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} profile. 16-bit samples are quantized to 8-bit; authored HDR values stay in the document.`)}</p>}
              {format === 'heic' && <p>{tx(`HEIC 是无损 HEVC（I_PCM，4:4:4，不抽样、不量化），保留直线透明度，并写入 ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICC。16 位样本会量化为 8 位；文档里的 HDR 数值保持不变。在 Windows 上使用系统照片查看器打开 HEIC 需安装 Microsoft HEVC 视频扩展。`, `HEIC is lossless HEVC (I_PCM, 4:4:4, no subsampling or quantisation), keeps straight transparency, and writes a ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICC profile. 16-bit samples are quantized to 8-bit; authored HDR values stay in the document. Viewing HEIC in Windows Photos requires Microsoft HEVC Video Extensions.`)}</p>}
              {format === 'pdf' && <p>{tx(`PDF 保留当前导出倍率的像素与透明度，页面按设计尺寸保存，并用 ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICCBased 标记颜色。使用 Futureox Design 文件继续编辑图层。`, `PDF keeps the pixels and transparency of the chosen scale, stores the page at the design size, and tags colors with a ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICCBased space. Keep the Futureox Design file to edit layers.`)}</p>}
              {format === 'pdf-vector' && <p>{tx(`矢量 PDF 把路径、渐变与文字轮廓写为原生 PDF 对象，按设计尺寸保存（1 设计单位 = 1 pt），并用 ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICCBased 标记颜色。`, `Vector PDF writes paths, gradients and text outlines as native PDF objects at the design size (1 design unit = 1 pt) and tags colors with a ${gamut === 'display-p3' ? 'Display P3' : 'sRGB'} ICCBased space.`)}</p>}
              {format === 'png' && <p>{tx(gamut === 'display-p3' ? 'PNG 使用 CPU 导出。未启用色彩管理时，8 位样本从 sRGB 换算到 Display P3，并写入 ICC 与 cICP，不写 sRGB 色彩块。已启用色彩管理的文档仍走 16 位色彩输出。' : 'PNG 使用 CPU 导出。8 位 sRGB 写入 sRGB 色彩块和 sRGB ICC。已启用色彩管理时，显式色彩输出再写入 16 位 ICC 与 cICP。画布上的 HDR / 广色域数值仍留在文档里。', gamut === 'display-p3' ? 'PNG is exported on the CPU. Without color management, 8-bit samples are converted from sRGB to Display P3 and tagged with ICC and cICP, and no sRGB chunk is written. A color-managed document still uses the 16-bit color output.' : 'PNG is exported on the CPU. 8-bit sRGB writes an sRGB chunk and an sRGB ICC profile. A color-managed document still writes 16-bit ICC and cICP when a color output is explicit. HDR and wide-gamut values stay in the document.')}</p>}
              <p>{format === 'svg' ? tx('SVG 是分辨率无关的矢量输出；SVGZ 可下载后使用支持 gzip 的查看器打开。', 'SVG is resolution-independent. SVGZ opens in a viewer that supports gzip.') : format === 'pdf-vector'
                ? tx('矢量输出与倍率无关，文件按设计尺寸保存。', 'Vector output ignores scale and is stored at the design size.')
                : tx('像素尺寸向上取整，不拉伸内容；不受画布缩放或设备 DPR 影响。小数尾像素覆盖范围会向右、向下扩展。', 'Pixel size rounds up without stretching. Canvas zoom and device DPR do not apply. A fractional edge extends right and down.')}</p>
            </div>
          </details>}
        </div>

        {kind === 'assets' && status && <footer className="dialog-footer">
          <p className="dialog-status-note" role="status" aria-live="polite" style={{ flex: 1 }}>
            {status}
          </p>
        </footer>}

        {kind !== 'assets' && <footer className="dialog-footer">
          <p className="dialog-status-note" role="status" aria-live="polite" style={{ flex: 1 }}>
            {status}
          </p>
          <div className="dialog-footer-end feature-row" style={{ margin: 0 }}>
            {busy && (
              <button
                type="button"
                className="dialog-btn"
                onClick={() => {
                  request.current?.abort()
                  request.current = null
                  setBusy(false)
                  setStatus(tx('已取消导出', 'Export cancelled'))
                }}
              >
                {tx('取消导出', 'Cancel export')}
              </button>
            )}
            {revealToken && (
              <button
                type="button"
                className="dialog-btn"
                onClick={() => void revealSavedExport(revealToken)}
              >
                {tx('在文件夹中显示', 'Reveal in folder')}
              </button>
            )}
            {hasNativeSave && format !== 'sketch' && format !== 'fig' && format !== 'fd' && (
              <button
                type="button"
                className="dialog-btn"
                disabled={busy || (format === 'pdf-vector' && vectorPdfBlocked) || (format !== 'pdf-vector' && format !== 'svg' && !hasSelectedScale)}
                onClick={() => void generate(false)}
              >
                {tx(`生成 ${format === 'pdf-vector' ? 'PDF（矢量）' : format.toUpperCase()}`, `Preview ${format === 'pdf-vector' ? 'vector PDF' : format.toUpperCase()}`)}
              </button>
            )}
            <button type="button" className="dialog-btn primary" disabled={busy || (format === 'pdf-vector' && vectorPdfBlocked) || (format==='sketch' ? kind==='selection' && !s.selection.length : format==='fig' || format==='fd' ? kind==='selection' && !s.selection.length : format !== 'pdf-vector' && format !== 'svg' && !hasSelectedScale)} onClick={() => void generate(hasNativeSave && format !== 'sketch' && format !== 'fig' && format !== 'fd')}>
              {format==='sketch'
                ? kind==='page' ? tx('导出页面为 Sketch…','Export page as Sketch…') : tx('导出选区为 Sketch…','Export selection as Sketch…')
                : format==='fig'
                  ? tx('导出为原生 .fig…','Export as native .fig…')
                  : format==='fd'
                    ? tx('导出为 .fd…','Export as .fd…')
                    : hasNativeSave
                    ? (((format !== 'pdf-vector' && format !== 'svg' && scales.length + dimensionScales.length > 1) || (separateArtboardsActive && checkedArtboards.length > 1)) && hasNativeFolder
                        ? tx(`导出 ${format.toUpperCase()} 到文件夹…`, `Export ${format.toUpperCase()} to folder…`)
                        : tx(`导出并保存 ${format === 'pdf-vector' ? 'PDF（矢量）' : format.toUpperCase()}…`, `Export & Save ${format === 'pdf-vector' ? 'vector PDF' : format.toUpperCase()}…`))
                    : tx(`生成 ${format === 'pdf-vector' ? 'PDF（矢量）' : format.toUpperCase()}`, `Export ${format === 'pdf-vector' ? 'vector PDF' : format.toUpperCase()}`)}
            </button>
          </div>
        </footer>}
      </section>
    </div>
    </>
  )
}
