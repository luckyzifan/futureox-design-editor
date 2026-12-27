import { SketchSelect } from './SketchSelect'
import { Menu, TriangleAlert } from 'lucide-react'
import { svgGradientOption } from './svg-perceptual'
import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import { desktopPet } from './desktop-pet'
import { resourceLimits } from './resource-budget'
import { ExportPresetsManager } from './ExportPresetsManager'
import { MenuSelect } from './MenuSelect'
import { AppSelect } from './AppSelect'
import { applyExportPresetToNode, useExportPresets } from './export-presets'
import {
  defaultLayerExportSetting,
  nextLayerExportSetting,
  formatLayerExportPath,
  fitSketchExport,
  readLayerExportOptions,
  readSketchExportSize,
  setLayerExportOptions,
  setSketchExportSize,
  sketchExportScale,
  type LayerExportColorProfile,
  type ExportPdfQuality,
  type SketchExportSize,
  exportPdfQualityScale,
  hasSubpixelExportBounds,
  sketchTrimsExport,
  setSketchExportTrim,
  isSketchFrameFillIncludedInExport,
  layerExportColorOutput,
  layerPresetTarget,
  pdfVectorIssues,
  readSketchExportAffixMode,
  readSliceBackgroundColor,
  readSliceExportGroupContentsOnly,
  removeSketchExportFormatIndex,
  clearSketchExportFormats,
  setSketchExportAffixMode,
  setSketchFrameFillIncludedInExport,
  setSliceBackgroundColor,
  setSliceExportGroupContentsOnly,
  sliceParentContainerId,
  supportsLayerRasterRegion,
  subtreeNeedsExplicitColorEncoding,
  type ExportTarget,
  type ExportAffixMode,
} from './export-metadata'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { apply, bounds, boxPoints, worldMatrix } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import {
  container,
  exportSuffixHasForbiddenCharacters,
  node as createNode,
  uid,
  type DesignNode,
  type ExportSetting,
} from './model'
import { propertyExpression } from './numeric-expression'
import {
  FIGMA_EXPORT_SCALE_PRESETS,
  exportScalePresetId,
  isFigmaVectorExportFormat,
  layerExportEncoder,
  layerExportFormatLabel,
  layerExportFormatOptions,
  layerExportNamingSetting,
  matchingExportScalePreset,
  nextFigmaExportSuffix,
} from './layer-export-choices'
import { NumberField } from './fields'
import { DraftInput } from './DraftInput'
import { validColor } from './color'
import { commitExportEdits, ExportOwner } from './export-ownership'
import { figReceipt } from './fig-document'
import { commitPendingEdits } from './pending-edits'
import { ColorSwatchPicker } from './ColorInput'
import { useSketchStyleOptions } from './StylePropertyRow'
import { desktopBridge } from './desktop'
import { exportLeafName } from './export-names'
import { exportPixelSize } from './export-pixel-size'
import { revealSavedExport, saveMultipleExports, saveSingleExport } from './export-delivery'
import {
  DEFAULT_JPEG_MATTE,
  needsCustomJpegTranscode,
  needsCustomPngTranscode,
  needsLossyWebpTranscode,
  normalizeMatteHex,
  transcodePngBlob,
} from './export-transcode'
import { buildLayerDragExportFiles, deliverExportDrag } from './export-drag'
import { presentExportError } from './export-error-text'
import { EXPORT_PREVIEW_DEBOUNCE_MS } from './export-preview-debounce'
import { usePropertyText } from './property-interface-messages'
import { useInterfacePreferences } from './interface-preference'
import { breakOpenPageMaskChain } from './shape-creation'
import { createSliceFromLayer, slicePlacementBlocked } from './slice-from-layer'
import {
  pageCandidateSliceLayers,
  readSliceIncludedLayerIds,
  readSliceLayerMode,
  setSliceLayerMode,
} from './slice-export-layers'

type Preview = { name: string; url: string; blob: Blob; pdf: boolean; pdfVector: boolean; tiff: boolean; heic: boolean }

/** The live preview caption reports the same logical layer size as the canvas
 * W × H chip (local geometry in world-basis units). Export bounds include the
 * ink of strokes and effects; a stroked 180 × 130 layer must not be labelled
 * 182 × 132 just because the SVG viewport carries its ink margin. Actual file
 * pixels still use the export bounds. */
export function layerPreviewPixelSize(
  doc: import('./model').DesignDocument,
  node: DesignNode,
  box: import('./model').Bounds,
  scale: number,
): { width: number; height: number } {
  let width = box.width, height = box.height
  if (node.kind !== 'slice' && doc.nodes[node.id]) {
    const local = selectionLocalBounds(doc, node.id)
    const basis = worldMatrix(doc, node.id)
    const localWidth = local.width * Math.hypot(basis[0], basis[1])
    const localHeight = local.height * Math.hypot(basis[2], basis[3])
    if (localWidth > 0 && localHeight > 0) { width = localWidth; height = localHeight }
  }
  return exportPixelSize({ x: 0, y: 0, width, height }, scale)
}

/** The live preview caption for one export target. A plain single-layer preset
 * (both Figma and Sketch) uses the mode-independent canvas W × H geometry; a
 * text-ink, slice or explicitly bounded target keeps the generated viewport's
 * own pixel dimensions. */
export function layerPreviewCaptionSize(
  doc: import('./model').DesignDocument,
  node: DesignNode,
  target: ExportTarget,
  box: import('./model').Bounds,
  scale: number,
): { width: number; height: number } {
  const plainLayer = target.kind === 'selection' && target.nodeIds.length === 1 &&
    target.nodeIds[0] === node.id && !target.bounds && !target.boundsMode && node.kind !== 'slice'
  if (plainLayer) return layerPreviewPixelSize(doc, node, box, scale)
  return exportPixelSize(box, scale)
}

export function NodeExportPanel({editor,node,figmaMode:figmaModeProp}:{editor:Editor;node:DesignNode;figmaMode?:boolean}) {
  const { uiMode } = useInterfacePreferences()
  const figmaMode = figmaModeProp ?? false
  const removeFormats = useSketchStyleOptions(!figmaMode)
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[previews,setPreviews]=useState<Preview[]>([])
  const [managePresets, setManagePresets] = useState(false)
  const exportPresets = useExportPresets()
  const [jpegQuality, setJpegQuality] = useState(100)
  const [jpegMatteColor, setJpegMatteColor] = useState(DEFAULT_JPEG_MATTE)
  const [figmaWebpLossless, setFigmaWebpLossless] = useState(true)
  const [figmaWebpQuality, setFigmaWebpQuality] = useState(90)
  const [revealToken, setRevealToken] = useState<string | null>(null)
  const [openOptionsId, setOpenOptionsId] = useState<string | null>(null)
  const [showLivePreview, setShowLivePreview] = useState(false)
  const [livePreview, setLivePreview] = useState<{ url: string; width?: number; height?: number; label?: string } | null>(null)
  const [livePreviewError, setLivePreviewError] = useState<string | null>(null)
  const livePreviewUrl = useRef<string | null>(null)
  const desktop = desktopBridge()
  const hasNativeSave = Boolean(desktop?.saveExportFile)
  const hasNativeFolder = Boolean(desktop?.saveExportFolder)
  const hasJpegSetting = !!node.exportSettings?.some(s => s.format === 'jpeg' || s.format === 'jpg')
  const webpNode = editor.state.doc.nodes[node.id] ?? node
  const webpSettingIndices = (webpNode.exportSettings ?? []).flatMap((setting, index) => setting.format === 'webp' ? [index] : [])
  const hasWebpSetting = webpSettingIndices.length > 0
  const sketchWebpOptions = !figmaMode
    ? webpSettingIndices.map(index => readLayerExportOptions(editor.state.doc, webpNode, index))
    : []
  const webpLossless = figmaMode
    ? figmaWebpLossless
    : sketchWebpOptions.length === 0 || sketchWebpOptions.every(option => option.webpLossless)
  const webpQuality = figmaMode ? figmaWebpQuality : (sketchWebpOptions[0]?.webpQuality ?? 90)
  const sliceGroupParent = node.kind === 'slice' ? sliceParentContainerId(editor.state.doc, node.id) : undefined
  const sliceLayerMode = node.kind === 'slice' ? readSliceLayerMode(editor.state.doc, node) : 0
  const sliceGroupOnly = node.kind === 'slice' && sliceLayerMode === 1
  const sliceSpecifiedOnly = node.kind === 'slice' && sliceLayerMode === 2
  const sliceIncludedIds = node.kind === 'slice' ? readSliceIncludedLayerIds(editor.state.doc, node) : []
  const sliceCandidateLayers = useMemo(
    () => (!figmaMode && node.kind === 'slice' && sliceSpecifiedOnly
      ? pageCandidateSliceLayers(editor.state.doc, editor.state.page, node.id)
      : []),
    [figmaMode, node.kind, node.id, sliceSpecifiedOnly, editor.state.doc, editor.state.page],
  )
  const sliceBgColor = node.kind === 'slice' ? readSliceBackgroundColor(editor.state.doc, node) : undefined
  const managed=!!editor.state.doc.colorManagement
  const explicit=managed && subtreeNeedsExplicitColorEncoding(editor.state.doc, node.id)
  const [encoding,setEncoding]=useState<'srgb' | 'display-p3' | ''>('')
  const [pngSampling,setPngSampling]=useState<'figma' | 'document' | null>(null)
  const supportsNativePng = supportsFigmaRoundedPng(editor.state.doc, node, figmaMode) ||
    !managed && !!node.vectorGeometry?.cornerSource
  const savedProfile = editor.state.doc.rasterProfile
  const selectedSampling = pngSampling ?? (savedProfile && savedProfile !== 'analytic' ? 'document' : 'figma')
  const selected=encoding==='srgb'||encoding==='display-p3'?encoding:(explicit?'':'srgb')
  const owner=useRef(new ExportOwner()),urls=useRef<string[]>([]),mounted=useRef(true)
  const qualityScrub = useRef<{ kind: 'jpeg' | 'webp'; settingId?: string; pointerId: number; session: number; base: number; element: HTMLInputElement; editor: Editor } | null>(null)
  const hasSettings = !!node.exportSettings?.length
  const vectorCheck=useMemo<{issues:string[];error:string|null}>(()=>{
    if(!hasSettings)return {issues:[],error:null}
    try {
      return {issues:pdfVectorIssues(editor.state.doc,editor.state.page,{kind:'selection',nodeIds:[node.id]},figmaMode),error:null}
    } catch(error) {
      return {issues:[],error:error instanceof Error&&error.message?error.message:'VECTOR_PREFLIGHT_FAILED'}
    }
  },[editor.state.doc,editor.state.page,node.id,hasSettings,figmaMode])
  const vectorIssues=vectorCheck.issues
  const vectorCheckError=vectorCheck.error
  const hasVectorPreset = !!node.exportSettings?.some(s => layerExportEncoder(s.format, figmaMode) === 'pdf-vector')
  const hasSvg=node.exportSettings?.some(s=>s.format==='svg')
  const svgMode=useMemo(()=>!figmaMode && hasSvg && node.kind!=='slice'
    ? svgGradientOption(editor.state.doc,node.id) : 'none', [editor.state.doc,node.id,node.kind,hasSvg,figmaMode])
  const [allowApproximation,setAllowApproximation]=useState(false)
  const [elapsed,setElapsed]=useState(0)
  const approximate=svgMode==='available' && allowApproximation
  useEffect(()=>{setAllowApproximation(false)},[node.id,editor.sessionGeneration,svgMode,figmaMode])
  useEffect(()=>{
    if(!busy){setElapsed(0);return}
    const started=Date.now()
    setElapsed(0)
    const timer=setInterval(()=>setElapsed(Math.floor((Date.now()-started)/1000)),1000)
    return ()=>clearInterval(timer)
  },[busy])
  const p3Svg = !figmaMode && editor.state.doc.colorManagement?.compositingSpace === 'display-p3' &&
    node.exportSettings?.some(s=>s.format==='svg')
  const extendedPreview = vectorIssues.includes('扩展 sRGB 预览')
  const colorNotice = (!figmaMode || hasVectorPreset) && hasSettings && (
    extendedPreview
      ? (en ? 'Sketch keeps the original extended sRGB values. Raster exports clip to the SDR preview.'
        : 'Sketch 文件保留原始扩展 sRGB 分量。位图导出会裁切为 SDR 预览值。')
      : vectorIssues.includes('线性光广色域/HDR 合成')
      ? (en ? 'For HDR or linear-light compositing, choose an output encoding and export PNG or bitmap PDF.'
        : 'HDR 或线性光合成需要选择输出编码，再导出 PNG 或位图 PDF。')
      : editor.state.doc.colorManagement?.compositingSpace === 'display-p3' && selected === 'srgb'
        ? (p3Svg ? (en ? 'Select Display P3 for SVG.' : '导出 SVG 请选择 Display P3。')
          : en ? 'Select Display P3 to export a vector PDF in the document profile.'
          : '矢量 PDF 保留文档色彩配置，请选择 Display P3。')
        : undefined
  )
  const vector = hasVectorPreset || !!p3Svg || extendedPreview && node.exportSettings?.some(s=>s.format==='svg')
  const blocked = busy || (explicit && !selected) || (!!vector && !!colorNotice) || (hasVectorPreset && vectorCheckError !== null) || (svgMode!=='none' && !approximate)
  const release=()=>{for(const url of urls.current)URL.revokeObjectURL(url);urls.current=[]}
  const revokeLive=()=>{
    if(livePreviewUrl.current){URL.revokeObjectURL(livePreviewUrl.current);livePreviewUrl.current=null}
  }
  useEffect(()=>{mounted.current=true;const manager=owner.current;manager.activate(editor);return()=>{mounted.current=false;manager.dispose();release();revokeLive()}},[editor,node.id])
  useEffect(()=>{setEncoding(explicit?'':'srgb')},[node.id,explicit])
  useEffect(()=>{release();setPreviews([]);setMessage('')},[node,editor.state.doc,editor.state.page,approximate,selectedSampling,selected,figmaMode])
  useEffect(()=>{setOpenOptionsId(null)},[node.id,figmaMode])
  useEffect(() => {
    if (!showLivePreview || !hasSettings) {
      revokeLive()
      setLivePreview(null)
      setLivePreviewError(null)
      return
    }
    const settings = node.exportSettings || []
    const firstIndex = 0
    const setting = settings[firstIndex]
    if (!setting) {
      revokeLive()
      setLivePreview(null)
      setLivePreviewError(null)
      return
    }
    const size = readSketchExportSize(editor.state.doc, node, firstIndex)
    if (size.value === 0) {
      revokeLive()
      setLivePreview(null)
      setLivePreviewError('包含仅用于 Sketch 往返的格式或零倍率设置；请改用可执行格式和正倍率')
      return
    }
    setLivePreviewError(null)
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    timer = setTimeout(() => {
      if (!active) return
      controller = new AbortController()
      const { signal } = controller
      void (async () => {
        try {
          const { exportImage, layerExportTarget, rasterExportBounds } = await import('./export')
          if (!active || signal.aborted) return
          const format = layerExportEncoder(setting.format, figmaMode)
          const row = readLayerExportOptions(editor.state.doc, node, firstIndex)
          const target = (node.kind === 'slice' || !row.contentsOnly || row.useAbsoluteBounds)
            ? layerExportTarget(editor.state.doc, editor.state.page, node, firstIndex, figmaMode)
            : layerPresetTarget(editor.state.doc, node, setting, figmaMode)
          const baseBox = rasterExportBounds(editor.state.doc, editor.state.page, target, format)
          const scale = sketchExportScale(size, baseBox)
          const box = scale === 1 ? baseBox : rasterExportBounds(editor.state.doc, editor.state.page, target, format, undefined, scale)
          const out = layerPreviewCaptionSize(editor.state.doc, node, target, box, scale)
          const outW = out.width, outH = out.height
          const previewScale = Math.max(0.05, Math.min(scale, 240 / Math.max(1, Math.max(box.width, box.height))))
          const previewMode: 'png' | 'jpeg' | 'webp' | 'svg' =
            format === 'svg' || format === 'eps' ? 'svg' : format === 'jpeg' ? 'jpeg' : format === 'webp' ? 'webp' : 'png'
          const rowEnc = row.colorProfile === 'SRGB' ? 'srgb' : row.colorProfile === 'DISPLAY_P3' ? 'display-p3' : selected
          const colorOutput = layerExportColorOutput(editor.state.doc, node.id, rowEnc)
          const effectiveJpegQuality = figmaMode ? jpegQuality : row.jpegQuality
          const rasterOpts = {
            jpegQuality: effectiveJpegQuality,
            jpegMatteColor,
            webpLossless: figmaMode ? figmaWebpLossless : row.webpLossless,
            webpQuality: figmaMode ? figmaWebpQuality : row.webpQuality,
            saveForWeb: row.saveForWeb,
            interlacePng: row.interlacePng,
            progressiveJpeg: row.progressiveJpeg,
          }
          const customJpeg = previewMode === 'jpeg' && needsCustomJpegTranscode(rasterOpts)
          const customWebp = previewMode === 'webp' && needsLossyWebpTranscode(rasterOpts)
          const renderFormat = customJpeg || customWebp ? 'png' : previewMode
          const runOptions = {
            jpegQuality: previewMode === 'jpeg' ? effectiveJpegQuality : undefined,
            svgIncludeId: previewMode === 'svg' ? row.svgIncludeId : undefined,
            svgOutlineText: previewMode === 'svg' ? row.svgOutlineText : undefined,
            svgSimplifyStroke: previewMode === 'svg' ? row.svgSimplifyStroke : undefined,
          }
          const rawAsset = await exportImage(editor.state.doc, editor.state.page, renderFormat, previewScale, colorOutput, signal, target, runOptions)
          if (!active || signal.aborted) return
          let blob = rawAsset.blob
          if (customJpeg || customWebp) {
            const transcoded = await transcodePngBlob(rawAsset.blob, previewMode === 'jpeg' ? 'jpeg' : 'webp', previewScale, {
              ...rasterOpts,
              ...(colorOutput?.space === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
            })
            blob = transcoded.blob
          }
          if (!active || signal.aborted) return
          revokeLive()
          const url = URL.createObjectURL(blob)
          livePreviewUrl.current = url
          setLivePreviewError(null)
          setLivePreview({ url, width: outW, height: outH, label: `${outW} × ${outH}` })
        } catch (error) {
          if (active && !signal.aborted) {
            revokeLive()
            setLivePreview(null)
            setLivePreviewError(error instanceof Error ? error.message : String(error))
          }
        }
      })()
    }, EXPORT_PREVIEW_DEBOUNCE_MS)
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
      controller?.abort()
      if (!mounted.current) revokeLive()
    }
  }, [showLivePreview, hasSettings, node, editor.state.doc, editor.state.page, selected, figmaMode, jpegQuality, jpegMatteColor, figmaWebpLossless, figmaWebpQuality])
  const readOnly = useEditorReadOnly(editor)
  const exportParents = editor.parentMap(editor.state.doc)
  const exportProtected = isProtectedPage(editor.state.doc, editor.state.page) ||
    protectedNodeReason(editor.state.doc, node.id, createProtectedNodeScope(editor.state.doc, exportParents)) !== null
  const exportLocked = readOnly || exportProtected || isEffectivelyLocked(editor.state.doc, node.id, exportParents)
  const canMutateExport = () => {
    if (busy || editor.readOnly) return false
    const liveDoc = editor.state.doc
    if (isProtectedPage(liveDoc, editor.state.page)) return false
    const liveParents = editor.parentMap(liveDoc)
    if (isEffectivelyLocked(liveDoc, node.id, liveParents)) return false
    return protectedNodeReason(liveDoc, node.id, createProtectedNodeScope(liveDoc, liveParents)) === null
  }
  const update=(fn:(settings:ExportSetting[], target:DesignNode, doc:import('./model').DesignDocument)=>void)=>{
    if(!canMutateExport())return
    editor.updateProperties([node.id],(n,doc)=>{n.exportSettings??=[];fn(n.exportSettings,n,doc)},'修改图层导出设置')
  }
  const finishQualityScrub = (cancel: boolean, restore = true) => {
    const active = qualityScrub.current
    if (!active) return
    qualityScrub.current = null
    if (active.element.hasPointerCapture?.(active.pointerId)) active.element.releasePointerCapture(active.pointerId)
    if (active.editor.sessionGeneration !== active.session) return
    if (!active.editor.interactionActive) {
      if (cancel && restore) active.element.value = String(active.base)
      return
    }
    if (cancel) {
      active.editor.cancel()
      if (restore) active.element.value = String(active.base)
    } else active.editor.commit()
  }
  const finishQualityScrubRef = useRef(finishQualityScrub)
  finishQualityScrubRef.current = finishQualityScrub
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !qualityScrub.current) return
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.()
      finishQualityScrubRef.current(true)
    }
    const onBlur = () => { if (qualityScrub.current) finishQualityScrubRef.current(true) }
    const onPointerUp = (event: PointerEvent) => {
      if (qualityScrub.current?.pointerId === event.pointerId) finishQualityScrubRef.current(false)
    }
    const onPointerCancel = (event: PointerEvent) => {
      if (qualityScrub.current?.pointerId === event.pointerId) finishQualityScrubRef.current(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      finishQualityScrubRef.current(true, false)
    }
  }, [])
  const patchSketchWebp = (patch: { webpLossless?: boolean; webpQuality?: number }) => {
    if (!canMutateExport() || !commitPendingEdits(editor)) return
    update((settings, target, doc) => {
      settings.forEach((setting, index) => {
        if (setting.format === 'webp') setLayerExportOptions(doc, target, index, patch)
      })
    })
  }
  const indexed = (zh: string, enLabel: string, index: number) => en ? `${enLabel} ${index + 1}` : `${zh} ${index + 1}`
  const present = (value: string) => {
    const shown = presentExportError(value, (zh, enText) => en ? enText : zh)
    const generated = /^已生成 (\d+) 个文件$/.exec(shown)
    if (locale === 'en' && generated) {
      const count = Number(generated[1])
      return `Generated ${count} ${count === 1 ? 'file' : 'files'}`
    }
    const saved = /^已保存 (\d+) 个文件$/.exec(shown)
    if (locale === 'en' && saved) {
      const count = Number(saved[1])
      return `Saved ${count} ${count === 1 ? 'file' : 'files'}`
    }
    if (locale !== 'en') return shown
    const wrapped = /^Error: ([\s\S]*)$/.exec(shown)
    if (!wrapped) return tr(shown)
    const inner = tr(wrapped[1])
    return inner === wrapped[1] ? shown : inner
  }
  const slicePlacementBlockedNow = useMemo(
    () => slicePlacementBlocked(editor.state.doc, node.id, editor.parentMap(editor.state.doc)),
    [editor, node.id, editor.state.doc],
  )
  const createSlice = () => {
    if (busy || exportLocked || slicePlacementBlockedNow || !canMutateExport()) return
    createSliceFromLayer(editor, node.id)
  }
  async function generate(save: false | 'single' | 'folder' = false) {
    if(busy || !commitExportEdits(editor))return
    const request=owner.current.begin(editor,'layer-export');if(!request)return
    const layer = request.document.nodes[node.id]
    const settings=layer.exportSettings || []
    if(!settings.length || (save === 'single' && settings.length !== 1)){owner.current.cancel(request);return}
    setBusy(true);setRevealToken(null);setMessage(en?'Preparing export…':'正在准备导出…');release();setPreviews([])
    try {
      // Ordinary sRGB uses the same explicit clip encoding as the top bar.
      // Wide-gamut, HDR and negative channels stay blocked until that choice
      // is made; the working space is not an implicit uint16 conversion.
      const {exportImage,compatibleSketchSvg,layerExportTarget,rasterExportBounds}=await import('./export')
      const batch = settings.map((setting, i) => {
        const format = layerExportEncoder(setting.format, figmaMode)
        const rowOpts = readLayerExportOptions(request.document, layer, i)
        const target = (layer.kind === 'slice' || !rowOpts.contentsOnly || rowOpts.useAbsoluteBounds)
          ? layerExportTarget(request.document, request.page, layer, i, figmaMode)
          : layerPresetTarget(request.document, layer, setting, figmaMode)
        const baseBox = rasterExportBounds(request.document, request.page, target, format)
        const size = readSketchExportSize(request.document, layer, i)
        if (size.value === 0)
          throw new Error('包含仅用于 Sketch 往返的格式或零倍率设置；请改用可执行格式和正倍率')
        const isVector = format === 'svg' || format === 'eps' || format === 'pdf-vector'
        const scale = sketchExportScale(size, baseBox)
        const box = isVector || scale === 1 ? baseBox : rasterExportBounds(request.document, request.page, target, format, undefined, scale)
        const pixels = isVector
          ? 0 : Math.ceil(box.width * scale) * Math.ceil(box.height * scale)
        return { setting, format, target, box, size, scale, pixels }
      })
      let remaining = resourceLimits().maxRasterBatchPixels - batch.reduce((total, item) => total + item.pixels, 0)
      if (remaining < 0) throw new Error(`批量导出总尺寸超过 ${resourceLimits().maxRasterBatchPixels} 像素，请拆分设置`)
      const next:Preview[]=[]
      let webpFallback = false
      for (const [settingIndex, {setting, format, target, box, size, scale, pixels}] of batch.entries()) {
        setMessage(en?`Rendering ${settingIndex + 1} of ${batch.length}…`:`正在渲染第 ${settingIndex + 1}/${batch.length} 项…`)
        const { document: source } = request
        const rowOpts = readLayerExportOptions(source, layer, settingIndex)
        const rowEncoding: 'srgb' | 'display-p3' | '' = rowOpts.colorProfile === 'DISPLAY_P3'
          ? 'display-p3' : rowOpts.colorProfile === 'SRGB' ? 'srgb' : selected
        const colorOutput = layerExportColorOutput(source, node.id, rowEncoding)
        let document = source
        if (format === 'png' && target.kind === 'selection' && selectedSampling === 'figma' && !source.colorManagement) {
          if (layer.vectorGeometry?.cornerSource) document = { ...source, rasterProfile: 'figma' }
          else if (supportsFigmaRoundedPng(source, layer, figmaMode)) {
            const width = Math.ceil(box.width * scale)
            const height = Math.ceil(box.height * scale)
            // Larger exports retain the document's sampler and its full size range.
            if (scale <= 64 && width <= 8192 && height <= 8192 && width * height <= 8_388_608)
              document = { ...source, rasterProfile: 'figmaSoftware' }
          }
        } else if (format === 'png' && selectedSampling === 'document' && !source.colorManagement &&
            (!source.rasterProfile || source.rasterProfile === 'analytic') &&
            figReceipt(source)?.source === 'figma' && source.designSystem?.sketchContainers) {
          const { figDocument: _, ...rest } = source.designSystem.sketchContainers
          document = { ...source, designSystem: { ...source.designSystem, sketchContainers: rest } }
        }
        const fitted = format === 'svg' || format === 'eps' || format === 'pdf-vector' ? target : fitSketchExport(target, size, remaining + pixels)
        const effectiveJpegQuality = figmaMode ? jpegQuality : rowOpts.jpegQuality
        const rasterOpts = {
          jpegQuality: effectiveJpegQuality,
          jpegMatteColor,
          webpLossless: figmaMode ? figmaWebpLossless : rowOpts.webpLossless,
          webpQuality: figmaMode ? figmaWebpQuality : rowOpts.webpQuality,
          saveForWeb: rowOpts.saveForWeb,
          interlacePng: rowOpts.interlacePng,
          progressiveJpeg: rowOpts.progressiveJpeg,
        }
        const customPng = format === 'png' && needsCustomPngTranscode(rasterOpts)
        const customJpeg = format === 'jpeg' && needsCustomJpegTranscode(rasterOpts)
        const customWebp = format === 'webp' && needsLossyWebpTranscode(rasterOpts)
        const needsTranscode = customPng || customJpeg || customWebp
        const runOptions = {
          jpegQuality: format === 'jpeg' ? effectiveJpegQuality : undefined,
          svgIncludeId: format === 'svg' ? rowOpts.svgIncludeId : undefined,
          svgOutlineText: format === 'svg' ? rowOpts.svgOutlineText : undefined,
          svgSimplifyStroke: format === 'svg' ? rowOpts.svgSimplifyStroke : undefined,
          svgCompression: format === 'svg' ? rowOpts.svgCompression : undefined,
          pdfRasterScale: format === 'pdf-vector' ? exportPdfQualityScale(rowOpts.pdfQuality) : undefined,
        }
        const rawAsset = format==='svg' && approximate
          ? compatibleSketchSvg(document,request.page,fitted,scale,rowOpts.svgCompression,rowOpts.svgIncludeId)
          : await exportImage(document, request.page, (customJpeg || customWebp) ? 'png' : format, scale, colorOutput, request.signal, fitted, runOptions)
        let blob = rawAsset.blob
        const svgGzip = format === 'svg' && rowOpts.svgCompression === 'gzip'
        if (needsTranscode && (format === 'png' || format === 'jpeg' || format === 'webp')) {
          const transcoded = await transcodePngBlob(rawAsset.blob, format, scale, {
            ...rasterOpts,
            ...(colorOutput?.space === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
          })
          blob = transcoded.blob
          if (transcoded.usedLosslessFallback) webpFallback = true
        }
        if (pixels && rawAsset.width && rawAsset.height) remaining += pixels - rawAsset.width * rawAsset.height
        if(!request.isCurrent())throw new Error('导出已取消：图层或文档已变化')
        const affixMode = readSketchExportAffixMode(request.document, layer, settingIndex)
        const naming = layerExportNamingSetting(setting, size, figmaMode, format, affixMode)
        const name=formatLayerExportPath(layer.name,naming,affixMode,svgGzip?'svgz':undefined)
        const url=URL.createObjectURL(blob);urls.current.push(url)
        if(next.some(p=>p.name.normalize('NFC').toLowerCase()===name.normalize('NFC').toLowerCase()))throw new Error('导出设置生成了同名文件，请填写不同后缀')
        next.push({name,url,blob,pdf:format==='pdf'||format==='pdf-vector',pdfVector:format==='pdf-vector'&&!rawAsset.fallback,tiff:format==='tiff',heic:format==='heic'})
        if(save === 'single'){
          const saved = await saveSingleExport(exportLeafName(name), blob, { title: en ? 'Export layer' : '导出图层', objectUrl: url })
          if (saved.status === 'cancelled') {
            release()
            setMessage(en ? 'Export cancelled' : '导出已取消')
            return
          }
          if (saved.status !== 'ok') throw new Error(saved.message)
          if (request.isCurrent()) {
            setPreviews(next)
            setRevealToken(saved.revealToken ?? null)
            desktopPet.event('export')
            setMessage(format === 'pdf-vector' && rawAsset.fallback
              ? (en ? 'Saved as bitmap PDF to preserve this layer’s appearance.' : '已保存为位图 PDF，以保留图层外观。')
              : saved.usedNativeDialog
                ? (en ? `Saved ${saved.displayName}` : `已保存 ${saved.displayName}`)
                : '已保存 1 个文件')
          }
          return
        }
      }
      if(request.isCurrent()){
        desktopPet.event('export')
        setPreviews(next)
        if (save === 'folder') {
          const saved = await saveMultipleExports(
            next.map(item => ({ relativeName: item.name, blob: item.blob })),
            { title: en ? 'Choose export folder' : '选择导出文件夹' },
          )
          if (saved.status === 'cancelled') {
            setMessage(en ? 'Export cancelled' : '导出已取消')
          } else if (saved.status !== 'ok') {
            setMessage(saved.message)
          } else {
            setRevealToken(saved.revealToken ?? null)
            setMessage(saved.directoryName
              ? (en ? `Saved ${saved.savedCount} files to ${saved.directoryName}` : `已保存 ${saved.savedCount} 个文件到 ${saved.directoryName}`)
              : `已保存 ${saved.savedCount} 个文件`)
          }
        } else if (webpFallback) {
          setMessage(en ? `Generated ${next.length} files (lossy WebP unavailable; fell back to lossless)` : `已生成 ${next.length} 个文件（当前环境不支持有损 WebP，已回退为无损编码）`)
        } else {
          setMessage(`已生成 ${next.length} 个文件`)
        }
      }
    } catch(error){if(request.isCurrent())desktopPet.event('error');release();if(mounted.current)setMessage(request.signal.aborted?'导出已取消':String(error))}
    finally{owner.current.cancel(request);if(mounted.current)setBusy(false)}
  }
  const includeFrameFill = node.kind === 'frame' ? isSketchFrameFillIncludedInExport(editor.state.doc, node) : true
  return <section aria-label={tr('图层导出设置')} className="node-export-panel" data-ui-mode={figmaModeProp !== undefined ? (figmaModeProp ? 'figma' : 'sketch') : uiMode} data-property-section="export">
    <div className="section-title">
      <h3>{tr('导出')}</h3>
      <span className="node-export-title-actions">
        {!figmaMode ? (
          <MenuSelect
            label={tr('导出预设')}
            title={tr('导出预设')}
            className="sketch-export-presets-icon-trigger"
            testId="sketch-export-presets-trigger"
            triggerContent={<Menu size={14} aria-hidden="true" />}
            value=""
            disabled={busy || exportLocked}
            options={[
              ...exportPresets.map(preset => ({ value: preset.id, label: preset.name })),
              { value: '__manage_presets__', label: tr('管理预设…') },
              ...(node.kind !== 'slice' ? [{
                value: '__create_slice__',
                label: tr('创建切片'),
                disabled: slicePlacementBlockedNow,
              }] : []),
            ]}
            onChange={presetId => {
              if (!presetId) return
              if (presetId === '__manage_presets__') {
                setManagePresets(value => !value)
                return
              }
              if (presetId === '__create_slice__') {
                createSlice()
                return
              }
              if (!canMutateExport() || !commitPendingEdits(editor)) return
              const chosen = exportPresets.find(item => item.id === presetId)
              if (!chosen) return
              editor.updateProperties([node.id], (target, doc) => {
                applyExportPresetToNode(doc, target, chosen)
              }, '应用导出预设')
            }}
          />
        ) : <>
          <MenuSelect
            label={en ? 'Export presets' : '导出预设'}
            value=""
            disabled={busy || exportLocked}
            options={[
              { value: '', label: en ? 'Presets…' : '预设…' },
              ...exportPresets.map(preset => ({ value: preset.id, label: preset.name })),
            ]}
            onChange={presetId => {
              if (!canMutateExport() || !presetId || !commitPendingEdits(editor)) return
              const chosen = exportPresets.find(item => item.id === presetId)
              if (!chosen) return
              editor.updateProperties([node.id], (target, doc) => {
                applyExportPresetToNode(doc, target, chosen)
              }, '应用导出预设')
            }}
          />
          <button
            type="button"
            className="text-button"
            data-testid="toggle-export-presets-manager"
            aria-expanded={managePresets}
            disabled={busy || exportLocked}
            onClick={() => setManagePresets(value => !value)}
          >
            {en ? 'Manage' : '管理预设'}
          </button>
        </>}
        <button type="button" aria-label={removeFormats ? (en ? 'Remove all export settings' : '移除全部导出设置') : tr('添加图层导出设置')}
          disabled={busy || exportLocked || (removeFormats ? !hasSettings : (node.exportSettings?.length ?? 0) >= resourceLimits().maxNodeExportSettings)}
          onClick={() => {
            if (!canMutateExport() || !commitPendingEdits(editor)) return
            if (removeFormats) editor.updateProperties([node.id],
              (target, document) => clearSketchExportFormats(document, target), '移除全部导出设置')
            else update((settings, target, document) => settings.push(nextLayerExportSetting(document, target)))
          }}>{removeFormats ? '−' : '＋'}</button>
      </span>
    </div>
    {managePresets && (
      <div className="node-export-presets-popover" style={{ marginBottom: 8 }}>
        <ExportPresetsManager
          compact
          applyDisabled={busy || exportLocked}
          onApply={preset => {
            if (busy || exportLocked || !canMutateExport() || !commitPendingEdits(editor)) return false
            editor.updateProperties([node.id], (target, doc) => {
              applyExportPresetToNode(doc, target, preset)
            }, '应用导出预设')
            return true
          }}
        />
      </div>
    )}
    {!figmaMode && node.kind === 'frame' && (
      <label className="check-row sketch-export-frame-fill">
        <input
          type="checkbox"
          aria-label={en ? 'Include fills as content' : '导出中包含背景色'}
          checked={includeFrameFill}
          disabled={busy || exportLocked}
          onChange={event => {
            const checked = event.currentTarget.checked
            if (!canMutateExport() || !commitPendingEdits(editor)) return
            editor.updateProperties([node.id], (target, doc) => {
              setSketchFrameFillIncludedInExport(doc, target, checked)
            }, '修改画板背景导出')
          }}
        />
        {en ? 'Include fills as content' : '导出中包含背景色'}
      </label>
    )}
    {figmaMode && node.kind === 'frame' && !node.graphic && (
      <label className="check-row figma-export-transparent-bg">
        <input
          type="checkbox"
          aria-label={en ? 'Transparent background' : '透明背景'}
          checked={!includeFrameFill}
          disabled={busy || exportLocked}
          onChange={event => {
            const transparent = event.currentTarget.checked
            if (!canMutateExport() || !commitPendingEdits(editor)) return
            editor.updateProperties([node.id], (target, doc) => {
              setSketchFrameFillIncludedInExport(doc, target, !transparent)
            }, '修改画板背景导出')
          }}
        />
        {en ? 'Transparent background' : '透明背景'}
      </label>
    )}
    {!figmaMode && node.kind === 'slice' && (
      <div className="slice-export-options" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 6 }}>
        <label className="check-row">
          <input
            type="checkbox"
            aria-label={en ? 'Export group contents only' : '仅导出组内内容'}
            checked={sliceGroupOnly && Boolean(sliceGroupParent)}
            disabled={busy || exportLocked || !sliceGroupParent}
            onChange={event => {
              const checked = event.currentTarget.checked
              if (!canMutateExport() || !commitPendingEdits(editor)) return
              editor.updateProperties([node.id], (target, doc) => {
                setSliceExportGroupContentsOnly(doc, target, checked)
                if (checked) setSliceLayerMode(doc, target, 1)
              }, '修改切片组内容导出')
            }}
          />
          {en ? 'Export group contents only' : '仅导出组内内容'}
        </label>
        {!sliceGroupParent && (
          <p className="muted" style={{ margin: 0, fontSize: 11 }}>
            {en ? 'Place slice inside a group or frame to isolate group contents.' : '将切片放入编组或画框内即可启用「仅导出组内内容」。'}
          </p>
        )}
        <label className="check-row">
          <input
            type="checkbox"
            aria-label={en ? 'Export specified layers only' : '仅导出指定图层'}
            checked={sliceSpecifiedOnly}
            disabled={busy || exportLocked}
            onChange={event => {
              const checked = event.currentTarget.checked
              if (!canMutateExport() || !commitPendingEdits(editor)) return
              editor.updateProperties([node.id], (target, doc) => {
                setSliceLayerMode(doc, target, checked ? 2 : 0)
              }, '修改切片指定图层导出')
            }}
          />
          {en ? 'Export specified layers only' : '仅导出指定图层'}
        </label>
        {sliceSpecifiedOnly && (
          <div
            className="slice-included-layers"
            data-testid="slice-included-layers-list"
            role="group"
            aria-label={en ? 'Included layers' : '切片包含的图层'}
            style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingLeft: 16 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
              <span className="muted">
                {en ? `${sliceIncludedIds.length} selected` : `已选 ${sliceIncludedIds.length} 个图层`}
              </span>
              {sliceIncludedIds.length > 0 && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy || exportLocked}
                  onClick={() => {
                    if (!canMutateExport() || !commitPendingEdits(editor)) return
                    editor.updateProperties([node.id], (target, doc) => {
                      setSliceLayerMode(doc, target, 2, [])
                    }, '清空切片指定图层')
                  }}
                >
                  {en ? 'Clear' : '清空'}
                </button>
              )}
            </div>
            {sliceCandidateLayers.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 11 }}>
                {en ? 'No selectable layers on this page.' : '当前页面没有可指定的图层。'}
              </p>
            ) : (
              <div style={{ maxHeight: 140, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
                {sliceCandidateLayers.map(item => {
                  const included = sliceIncludedIds.includes(item.id)
                  return (
                    <label
                      key={item.id}
                      className="check-row"
                      style={{ paddingLeft: Math.min(item.depth, 5) * 10, fontSize: 11 }}
                    >
                      <input
                        type="checkbox"
                        aria-label={en ? `Include layer ${item.name}` : `包含图层 ${item.name}`}
                        checked={included}
                        disabled={busy || exportLocked}
                        onChange={event => {
                          const checked = event.currentTarget.checked
                          if (!canMutateExport() || !commitPendingEdits(editor)) return
                          const nextIds = checked
                            ? [...sliceIncludedIds, item.id]
                            : sliceIncludedIds.filter(id => id !== item.id)
                          editor.updateProperties([node.id], (target, doc) => {
                            setSliceLayerMode(doc, target, 2, nextIds)
                          }, '修改切片指定图层')
                        }}
                      />
                      <span>{item.name}</span>
                    </label>
                  )
                })}
              </div>
            )}
          </div>
        )}
        <label className="check-row" style={{ gap: 6 }}>
          <input
            type="checkbox"
            aria-label={en ? 'Background color' : '切片背景色'}
            checked={Boolean(sliceBgColor)}
            disabled={busy || exportLocked}
            onChange={event => {
              const checked = event.currentTarget.checked
              if (!canMutateExport() || !commitPendingEdits(editor)) return
              editor.updateProperties([node.id], (target, doc) => {
                setSliceBackgroundColor(doc, target, checked ? '#ffffff' : undefined)
              }, '修改切片背景色')
            }}
          />
          <span>{en ? 'Background color' : '切片背景色'}</span>
          {sliceBgColor && (
            <ColorSwatchPicker
              label={en ? 'Slice background color value' : '切片背景色值'}
              value={normalizeMatteHex(sliceBgColor)}
              disabled={busy || exportLocked}
              onChange={raw => {
                const value = normalizeMatteHex(raw)
                if (!canMutateExport() || !commitPendingEdits(editor)) return
                editor.updateProperties([node.id], (target, doc) => {
                  setSliceBackgroundColor(doc, target, value)
                }, '修改切片背景色')
              }}
            />
          )}
        </label>
      </div>
    )}
    {(node.exportSettings||[]).map((setting,i)=>{
      const affixMode = readSketchExportAffixMode(editor.state.doc, node, i)
      const size = readSketchExportSize(editor.state.doc, node, i)
      const scaleLocked = figmaMode && isFigmaVectorExportFormat(setting.format)
      const displaySize: SketchExportSize = scaleLocked ? { unit: 'x', value: 1 } : size
      const changeSize = (next: SketchExportSize) => update((settings, target, doc) => {
        const index = settings.findIndex(item => item.id === setting.id)
        if (index >= 0) setSketchExportSize(doc, target, index, next)
      })
      const presetId = matchingExportScalePreset(displaySize)
      const scalePresetControl = <MenuSelect
        className="node-export-scale-preset"
        label={indexed('导出倍率预设', 'Export scale preset', i)}
        value={presetId}
        disabled={busy || scaleLocked || exportLocked}
        options={[
          ...(presetId === '' ? [{ value: '', label: en ? 'Custom' : '自定义' }] : []),
          ...FIGMA_EXPORT_SCALE_PRESETS.map(preset => {
            const id = exportScalePresetId(preset)
            return { value: id, label: id }
          }),
        ]}
        onChange={value => {
          if (scaleLocked) return
          const preset = FIGMA_EXPORT_SCALE_PRESETS.find(item => exportScalePresetId(item) === value)
          if (!preset || !commitPendingEdits(editor)) return
          update((settings, target, doc) => {
            const index = settings.findIndex(item => item.id === setting.id)
            if (index < 0) return
            const previous = readSketchExportSize(doc, target, index)
            setSketchExportSize(doc, target, index, preset)
            const item = settings[index]
            if (item) item.suffix = nextFigmaExportSuffix(item.suffix, previous, preset, affixMode)
          })
        }}
      />
      const scaleFieldControl = <NumberField key={displaySize.unit} label={indexed('导出倍率', 'Export scale', i)}
        caption={en ? 'Size' : '尺寸'} unitDescription="2x, 100w, 300h"
        disabled={busy || scaleLocked || exportLocked}
        value={displaySize.value} min={.001} max={resourceLimits().maxExportSide} formatValue={value => value + displaySize.unit}
        onChange={value => { if (!scaleLocked) changeSize({ ...displaySize, value: displaySize.unit === 'x' ? Math.min(value, 128) : Math.max(1, Math.round(value)) }) }}
        resolveInput={(text, original) => {
          const normalized = text.trim().toLowerCase()
          const suffix = normalized.match(/(width|height|px|x|×|w|h)$/)?.[0]
          const unit = !suffix ? displaySize.unit : suffix === 'x' || suffix === '×' ? 'x'
            : suffix.startsWith('h') ? 'h' : 'w'
          const value = propertyExpression(suffix ? normalized.slice(0, -suffix.length) : normalized, original)
          if (unit === 'x' ? value > 128 : !Number.isInteger(value)) return { value: NaN }
          return { value, unitChanged: unit !== displaySize.unit, commit: value => { if (!scaleLocked) changeSize({unit, value}) } }
        }}/>
      return <div key={setting.id}>
        {!figmaMode && scalePresetControl}
        <fieldset className="node-export-setting sketch-locked-fieldset" disabled={busy || exportLocked}>
        {figmaMode ? <span className="figma-export-scale-combo">{scaleFieldControl}{scalePresetControl}</span> : scaleFieldControl}
        {(!figmaMode || affixMode === 'prefix') && <AppSelect<ExportAffixMode>
          className="node-export-affix-mode"
          ariaLabel={indexed('前后缀模式', 'Affix mode', i)}
          value={affixMode}
          disabled={busy || exportLocked}
          options={[
            { value: 'suffix', label: en ? 'Suffix' : '后缀' },
            { value: 'prefix', label: en ? 'Prefix' : '前缀' },
          ]}
          onChange={nextMode => {
            if (!commitPendingEdits(editor)) return
            update((settings, target, doc) => {
              const idx = settings.findIndex(item => item.id === setting.id)
              if (idx >= 0) setSketchExportAffixMode(doc, target, idx, nextMode)
            })
          }}
        />}
        <DraftInput
          className={figmaMode ? 'node-export-span node-export-affix-input' : 'node-export-affix-input'}
          aria-label={affixMode === 'prefix' ? indexed('导出前缀', 'Export prefix', i) : indexed('导出后缀', 'Export suffix', i)}
          placeholder={figmaMode
            ? (affixMode === 'prefix' ? (en ? 'Prefix' : '前缀') : tr('后缀'))
            : (affixMode === 'prefix' ? (en ? 'Prefix content' : '前缀内容') : (en ? 'Suffix content' : '后缀内容'))}
          value={setting.suffix}
          disabled={busy || exportLocked}
          validate={v=>v.length<=80&&!exportSuffixHasForbiddenCharacters(v)}
          onCommit={value=>update(s=>{const item=s.find(s=>s.id===setting.id);if(item)item.suffix=value})}
        />
        <MenuSelect
          label={indexed('导出格式', 'Export format', i)}
          value={setting.format}
          disabled={busy || exportLocked}
          options={layerExportFormatOptions(figmaMode, setting.format).map(format => ({
            value: format,
            label: layerExportFormatLabel(format, figmaMode, tr),
            disabled: format === 'pdf-vector' && (vectorIssues.length > 0 || !!colorNotice || vectorCheckError !== null),
          }))}
          onChange={nextFormat => {
            update((settings, target, doc) => {
              const index = settings.findIndex(item => item.id === setting.id)
              if (index < 0) return
              const item = settings[index]
              const previousFormat = item.format
              item.format = nextFormat
              const nextEncoder = layerExportEncoder(nextFormat, figmaMode)
              const previousEncoder = layerExportEncoder(previousFormat, figmaMode)
              const nextVector = nextEncoder === 'svg' || nextEncoder === 'eps' || nextEncoder === 'pdf-vector'
              const resetVector = figmaMode ? isFigmaVectorExportFormat(nextFormat)
                : nextVector && previousEncoder !== 'svg' && previousEncoder !== 'eps' && previousEncoder !== 'pdf-vector'
              if (resetVector) {
                const previous = readSketchExportSize(doc, target, index)
                const fixed: SketchExportSize = { unit: 'x', value: 1 }
                setSketchExportSize(doc, target, index, fixed)
                item.suffix = nextFigmaExportSuffix(item.suffix, previous, fixed, affixMode)
              }
            })
          }}
        />
        {(figmaMode || ['png', 'jpeg', 'jpg', 'webp', 'svg'].includes(setting.format)) && <button
          type="button"
          className="node-export-options-trigger"
          aria-label={indexed('导出选项', 'Export options', i)}
          aria-expanded={openOptionsId === setting.id}
          title={en ? 'Export settings' : '导出选项'}
          disabled={busy || exportLocked}
          onClick={() => setOpenOptionsId(current => current === setting.id ? null : setting.id)}
        >⋯</button>}
        <button type="button" disabled={busy || exportLocked} aria-label={indexed('删除导出设置', 'Remove export setting', i)} onClick={()=>{
          if(commitPendingEdits(editor))update((s,target,doc)=>{
            const idx=s.findIndex(item=>item.id===setting.id)
            if(idx>=0){
              s.splice(idx,1)
              removeSketchExportFormatIndex(doc,target,idx)
            }
          })
        }}>−</button>
        </fieldset>
        {!figmaMode && openOptionsId === setting.id && ['png', 'jpeg', 'jpg', 'webp', 'svg'].includes(setting.format) && (() => {
          const rowOptions = readLayerExportOptions(editor.state.doc, node, i)
          const patchRow = (patch: Parameters<typeof setLayerExportOptions>[3]) => {
            if (!commitPendingEdits(editor)) return
            update((settings, target, doc) => {
              const idx = settings.findIndex(item => item.id === setting.id)
              if (idx >= 0) setLayerExportOptions(doc, target, idx, patch)
            })
          }
          const isPng = setting.format === 'png'
          const isJpeg = setting.format === 'jpeg' || setting.format === 'jpg'
          const isSvg = setting.format === 'svg'
          return <div className="node-export-options-popover sketch-export-format-options" data-testid={`sketch-export-options-${i}`} role="group" aria-label={indexed('格式导出选项', 'Format export options', i)}>
            {!isSvg && <label className="check-row">
              <input
                type="checkbox"
                aria-label={en ? 'Save for the web' : '存储为 Web 所用格式'}
                checked={rowOptions.saveForWeb}
                disabled={busy || exportLocked}
                onChange={e => patchRow({ saveForWeb: e.currentTarget.checked })}
              />
              {en ? 'Save for the web' : '存储为 Web 所用格式'}
            </label>}
            {isPng && (
              <label className="check-row">
                <input
                  type="checkbox"
                  aria-label={en ? 'Interlace PNG' : '交错 PNG'}
                  checked={rowOptions.interlacePng}
                  disabled={busy || exportLocked}
                  onChange={e => patchRow({ interlacePng: e.currentTarget.checked })}
                />
                {en ? 'Interlace PNG' : '交错 PNG'}
              </label>
            )}
            {isJpeg && (
              <label className="check-row">
                <input
                  type="checkbox"
                  aria-label={en ? 'Progressive JPG' : '渐进式 JPG'}
                  checked={rowOptions.progressiveJpeg}
                  disabled={busy || exportLocked}
                  onChange={e => patchRow({ progressiveJpeg: e.currentTarget.checked })}
                />
                {en ? 'Progressive JPG' : '渐进式 JPG'}
              </label>
            )}
            {isSvg && <>
              <label className="check-row">
                <input type="checkbox" aria-label={en ? 'Include "id" attribute' : '包含 "id" 属性'}
                  checked={rowOptions.svgIncludeId} disabled={busy || exportLocked}
                  onChange={e => patchRow({ svgIncludeId: e.currentTarget.checked })} />
                {en ? 'Include "id" attribute' : '包含 "id" 属性'}
              </label>
              <label className="check-row">
                <input type="checkbox" aria-label={en ? 'Outline text' : '文字转轮廓'}
                  checked={rowOptions.svgOutlineText} disabled={busy || exportLocked}
                  onChange={e => patchRow({ svgOutlineText: e.currentTarget.checked })} />
                {en ? 'Outline text' : '文字转轮廓'}
              </label>
              <label className="check-row">
                <input type="checkbox" aria-label={en ? 'Simplify stroke' : '简化描边'}
                  checked={rowOptions.svgSimplifyStroke} disabled={busy || exportLocked}
                  onChange={e => patchRow({ svgSimplifyStroke: e.currentTarget.checked })} />
                {en ? 'Simplify stroke' : '简化描边'}
              </label>
              <label className="node-export-encoding">
                {en ? 'Compression' : '压缩'}
                <AppSelect<'none' | 'gzip'>
                  ariaLabel={indexed('SVG 压缩', 'SVG compression', i)}
                  value={rowOptions.svgCompression}
                  disabled={busy || exportLocked}
                  options={[
                    { value: 'none', label: en ? 'None (.svg)' : '无（.svg）' },
                    { value: 'gzip', label: en ? 'Lossless gzip (.svgz)' : '无损 gzip（.svgz）' },
                  ]}
                  onChange={svgCompression => patchRow({ svgCompression })}
                />
              </label>
            </>}
          </div>
        })()}
        {figmaMode && openOptionsId === setting.id && (() => {
          const rowOptions = readLayerExportOptions(editor.state.doc, node, i)
          const patchRow = (patch: Parameters<typeof setLayerExportOptions>[3]) => {
            if (!commitPendingEdits(editor)) return
            update((settings, target, doc) => {
              const idx = settings.findIndex(item => item.id === setting.id)
              if (idx >= 0) {
                setLayerExportOptions(doc, target, idx, patch)
                if (patch.useAbsoluteBounds !== undefined) {
                  if (patch.useAbsoluteBounds) settings[idx].includeBoundingBox = true
                  else delete settings[idx].includeBoundingBox
                }
              }
            })
          }
          return <div className="node-export-options-popover" role="group" aria-label={indexed('导出选项面板', 'Export options panel', i)}>
            {node.kind === 'slice' && <label className="check-row">
              <input type="checkbox" checked={rowOptions.includePageBackground} disabled={busy || exportLocked}
                onChange={e => patchRow({ includePageBackground: e.currentTarget.checked })} />
              {tr('包含背景色')}
            </label>}
            {node.kind !== 'slice' && supportsLayerRasterRegion(setting.format) && <label className="check-row">
              <input type="checkbox" checked={rowOptions.contentsOnly} disabled={busy || exportLocked}
                onChange={e => patchRow({ contentsOnly: e.currentTarget.checked })} />
              {en ? 'Ignore overlapping layers' : '忽略重叠图层'}
            </label>}
            {node.kind !== 'slice' && supportsLayerRasterRegion(setting.format) && <label className="check-row">
              <input type="checkbox" checked={rowOptions.useAbsoluteBounds} disabled={busy || exportLocked}
                onChange={e => patchRow({ useAbsoluteBounds: e.currentTarget.checked })} />
              {en ? 'Include bounding box' : '包含边界框'}
            </label>}
            <label className="node-export-encoding">
              {en ? 'Color profile' : '色彩配置'}
              <AppSelect<LayerExportColorProfile>
                ariaLabel={indexed('色彩配置', 'Color profile', i)}
                value={rowOptions.colorProfile}
                disabled={busy || exportLocked}
                options={[
                  { value: 'DOCUMENT', label: en ? 'Same as current (Document)' : '与文档一致' },
                  { value: 'SRGB', label: 'sRGB' },
                  { value: 'DISPLAY_P3', label: 'Display P3' },
                ]}
                onChange={colorProfile => patchRow({ colorProfile })}
              />
            </label>
            {setting.format === 'svg' && <>
              <label className="check-row">
                <input type="checkbox" checked={rowOptions.svgIncludeId} disabled={busy || exportLocked}
                  onChange={e => patchRow({ svgIncludeId: e.currentTarget.checked })} />
                {en ? 'Include "id" attribute' : '包含 "id" 属性'}
              </label>
              <label className="check-row">
                <input type="checkbox" checked={rowOptions.svgOutlineText} disabled={busy || exportLocked}
                  onChange={e => patchRow({ svgOutlineText: e.currentTarget.checked })} />
                {en ? 'Outline text' : '文字转轮廓'}
              </label>
              <label className="check-row">
                <input type="checkbox" checked={rowOptions.svgSimplifyStroke} disabled={busy || exportLocked}
                  onChange={e => patchRow({ svgSimplifyStroke: e.currentTarget.checked })} />
                {en ? 'Simplify stroke' : '简化描边'}
              </label>
            </>}
            {(setting.format === 'pdf' || setting.format === 'pdf-vector') && (
              <label className="node-export-encoding">
                {en ? 'PDF quality' : 'PDF 质量'}
                <AppSelect<ExportPdfQuality>
                  ariaLabel={indexed('PDF 质量', 'PDF quality', i)}
                  value={rowOptions.pdfQuality}
                  disabled={busy || exportLocked}
                  options={[
                    { value: 'low', label: en ? 'Standard (1×)' : '标准（1×）' },
                    { value: 'medium', label: en ? 'High (1.5×)' : '高（1.5×）' },
                    { value: 'high', label: en ? 'Highest (2×)' : '超高（2×）' },
                  ]}
                  onChange={pdfQuality => patchRow({ pdfQuality })}
                />
              </label>
            )}
            {supportsNativePng && setting.format === 'png' && (
              <label className="node-export-encoding">
                {tr('PNG 采样')}
                <AppSelect<'figma' | 'document'>
                  ariaLabel={tr('PNG 采样')}
                  value={selectedSampling}
                  disabled={busy}
                  options={[
                    { value: 'figma', label: tr('Figma 兼容') },
                    { value: 'document', label: tr('文档采样') },
                  ]}
                  onChange={value => setPngSampling(value)}
                />
              </label>
            )}
          </div>
        })()}
        {!figmaMode && (setting.format === 'jpeg' || setting.format === 'jpg') && (() => {
          const rowOptions = readLayerExportOptions(editor.state.doc, node, i)
          return <label className="node-export-quality-row" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, marginTop: 4 }}>
            <span style={{ flex: 'none', whiteSpace: 'nowrap' }}>{en ? 'Quality' : 'JPG 质量'}</span>
            <input
              type="range"
              aria-label={indexed('JPG 质量', 'JPG quality', i)}
              min={1}
              max={100}
              step={1}
              value={rowOptions.jpegQuality}
              disabled={busy || exportLocked}
              onPointerDown={event => {
                if (event.button !== 0 || !event.isPrimary || busy || exportLocked || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
                  event.preventDefault()
                  return
                }
                editor.begin('修改图层导出设置')
                if (!editor.interactionActive) {
                  event.preventDefault()
                  return
                }
                qualityScrub.current = {
                  kind: 'jpeg',
                  settingId: setting.id,
                  pointerId: event.pointerId,
                  session: editor.sessionGeneration,
                  base: rowOptions.jpegQuality,
                  element: event.currentTarget,
                  editor,
                }
                event.currentTarget.setPointerCapture?.(event.pointerId)
              }}
              onPointerUp={event => {
                if (qualityScrub.current?.kind === 'jpeg' && qualityScrub.current.pointerId === event.pointerId && qualityScrub.current.settingId === setting.id)
                  finishQualityScrub(false)
              }}
              onPointerCancel={event => {
                if (qualityScrub.current?.kind === 'jpeg' && qualityScrub.current.pointerId === event.pointerId && qualityScrub.current.settingId === setting.id)
                  finishQualityScrub(true)
              }}
              onLostPointerCapture={event => {
                if (qualityScrub.current?.kind === 'jpeg' && qualityScrub.current.pointerId === event.pointerId && qualityScrub.current.settingId === setting.id)
                  finishQualityScrub(true)
              }}
              onKeyDown={event => {
                if (event.key === 'Escape' && qualityScrub.current?.kind === 'jpeg') {
                  event.preventDefault()
                  event.stopPropagation()
                  finishQualityScrub(true)
                }
              }}
              onChange={e => {
                if (editor.interactionActive && qualityScrub.current?.session !== editor.sessionGeneration) return
                const quality = Number(e.currentTarget.value)
                update((settings, target, doc) => {
                  const idx = settings.findIndex(item => item.id === setting.id)
                  if (idx >= 0) setLayerExportOptions(doc, target, idx, { jpegQuality: quality })
                })
              }}
            />
            <span>{rowOptions.jpegQuality}%</span>
          </label>
        })()}
      </div>
    })}
    {!figmaMode && hasSettings && (
      <label className="check-row sketch-export-trim">
        <input
          type="checkbox"
          aria-label={en ? 'Trim transparent pixels' : '修剪透明像素'}
          checked={sketchTrimsExport(editor.state.doc, node)}
          disabled={busy || exportLocked}
          onChange={event => {
            const trim = event.currentTarget.checked
            if (canMutateExport() && commitPendingEdits(editor)) editor.updateProperties([node.id], (target, doc) => {
              setSketchExportTrim(doc, target, trim)
            }, '修剪透明像素')
          }}
        />
        {en ? 'Trim transparent pixels' : '修剪透明像素'}
      </label>
    )}
    {!figmaMode && hasSettings && hasSubpixelExportBounds(editor.state.doc, node) && (
      <p className="sketch-export-warning muted" role="note" style={{ display: 'flex', alignItems: 'start', gap: 6 }}>
        <TriangleAlert size={14} aria-hidden style={{ flexShrink: 0, color: '#bf7800' }} />
        {en ? 'Set size or position to whole pixels for exact-size, sharp exports'
            : '将尺寸或位置设为全像素，以获得尺寸准确、清晰的导出项'}
      </p>
    )}
    {!figmaMode && supportsNativePng && node.exportSettings?.some(setting => setting.format === 'png') &&
      <label className="node-export-encoding">{tr('PNG 采样')} <SketchSelect aria-label={tr('PNG 采样')}
        value={selectedSampling} disabled={busy}
        onChange={event=>setPngSampling(event.currentTarget.value as 'figma' | 'document')}>
        <option value="figma">{tr('Figma 兼容')}</option>
        <option value="document">{tr('文档采样')}</option>
      </SketchSelect></label>}
    {(explicit || (uiMode === 'figma' ? !figmaMode : managed && hasSettings)) && <label className="node-export-encoding">{tr('输出编码')} <SketchSelect aria-label={tr('图层导出输出编码')} value={selected} disabled={busy} onChange={event=>setEncoding(event.target.value as 'srgb' | 'display-p3' | '')}>{explicit && <option value="">{tr('请选择')}</option>}<option value="srgb">sRGB</option><option value="display-p3">Display P3</option></SketchSelect></label>}
    {explicit && !selected && <p className="muted">{tr('此图层含广色域、HDR 或负值分量。请先选择与顶部导出相同的输出编码；未选择时不会导出，也不会把高光静默压成 8 位。')}</p>}
    {!figmaMode && managed && !explicit && <p className="muted">{tr('输出编码为 sRGB，与顶部导出的 sRGB 使用同一显式编码。')}</p>}
    {svgMode==='available' && <>
      <label className="check-row"><input type="checkbox" checked={approximate} disabled={busy}
        onChange={event=>{setAllowApproximation(event.currentTarget.checked);setMessage('')}}/>
        {en?'Approximate with sRGB SVG stops':'用 sRGB 色标近似渐变'}</label>
      <p role="note" className="muted">{en
        ? 'Adds vector stops. RGB interpolation error is at most 0.5/255 per channel before rendering. Other viewers may round colors. Futureox restores the original stops if unchanged.'
        : '导出为矢量色标。渲染前每个 RGB 分量的插值误差不超过 0.5/255。查看器可能舍入颜色。未改动色标时，Futureox 可恢复原始渐变。'}</p>
    </>}
    {svgMode==='blocked' && <p role="note" className="muted">{en
      ? 'Use bounded sRGB linear or radial gradients. Supported layers include simple fills and unfilled rectangles with one centered border. Keep this layer in Sketch.'
      : '兼容 SVG 支持有界 sRGB 的线性或径向渐变，可用于简单填充或无填充矩形的单条居中描边。请保留此图层的 Sketch 文件。'}</p>}
    {hasJpegSetting && (
      <div className="node-export-quality" style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '8px 0' }}>
        {figmaMode && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <span>{en ? 'JPEG quality' : 'JPEG 质量'}</span>
            <input
              aria-label={en ? 'Layer JPEG quality' : '图层 JPEG 质量'}
              type="range"
              min={1}
              max={100}
              step={1}
              value={jpegQuality}
              disabled={busy}
              style={{ flex: 1 }}
              onChange={event => setJpegQuality(Math.max(1, Math.min(100, Number(event.target.value) || 100)))}
            />
            <span style={{ minWidth: 32, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{jpegQuality}%</span>
          </label>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          <span>{en ? 'Matte color' : '透明底色'}</span>
          <ColorSwatchPicker
            label={en ? 'Layer JPEG matte color' : '图层 JPEG 底色'}
            value={normalizeMatteHex(jpegMatteColor)}
            disabled={busy}
            onChange={value => setJpegMatteColor(normalizeMatteHex(value))}
          />
          <span style={{ fontFamily: 'monospace', fontSize: 11 }}>{normalizeMatteHex(jpegMatteColor)}</span>
        </label>
      </div>
    )}
    {hasWebpSetting && (
      <div className="node-export-webp" style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '8px 0' }}>
        <label className="check-row">
          <input
            type="checkbox"
            aria-label={en ? 'Lossless WebP' : 'WebP 无损编码'}
            checked={webpLossless}
            disabled={busy || (!figmaMode && exportLocked)}
            onChange={event => {
              const next = event.currentTarget.checked
              if (figmaMode) setFigmaWebpLossless(next)
              else patchSketchWebp({ webpLossless: next })
            }}
          />
          {en ? 'Lossless WebP' : 'WebP 无损编码'}
        </label>
        {!webpLossless && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <span>{en ? 'WebP quality' : 'WebP 质量'}</span>
            <input
              aria-label={en ? 'Layer WebP quality' : '图层 WebP 质量'}
              type="range"
              min={1}
              max={99}
              step={1}
              value={webpQuality}
              disabled={busy || (!figmaMode && exportLocked)}
              style={{ flex: 1 }}
              onPointerDown={event => {
                if (figmaMode) return
                if (event.button !== 0 || !event.isPrimary || busy || exportLocked || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
                  event.preventDefault()
                  return
                }
                editor.begin('修改图层导出设置')
                if (!editor.interactionActive) {
                  event.preventDefault()
                  return
                }
                qualityScrub.current = {
                  kind: 'webp',
                  pointerId: event.pointerId,
                  session: editor.sessionGeneration,
                  base: webpQuality,
                  element: event.currentTarget,
                  editor,
                }
                event.currentTarget.setPointerCapture?.(event.pointerId)
              }}
              onPointerUp={event => {
                if (qualityScrub.current?.kind === 'webp' && qualityScrub.current.pointerId === event.pointerId)
                  finishQualityScrub(false)
              }}
              onPointerCancel={event => {
                if (qualityScrub.current?.kind === 'webp' && qualityScrub.current.pointerId === event.pointerId)
                  finishQualityScrub(true)
              }}
              onLostPointerCapture={event => {
                if (qualityScrub.current?.kind === 'webp' && qualityScrub.current.pointerId === event.pointerId)
                  finishQualityScrub(true)
              }}
              onKeyDown={event => {
                if (event.key === 'Escape' && qualityScrub.current?.kind === 'webp') {
                  event.preventDefault()
                  event.stopPropagation()
                  finishQualityScrub(true)
                }
              }}
              onChange={event => {
                const next = Math.max(1, Math.min(99, Number(event.target.value) || 90))
                if (figmaMode) {
                  setFigmaWebpQuality(next)
                  return
                }
                if (editor.interactionActive && qualityScrub.current?.session !== editor.sessionGeneration) return
                if (qualityScrub.current?.kind === 'webp' && editor.interactionActive) {
                  update((settings, target, doc) => {
                    settings.forEach((setting, index) => {
                      if (setting.format === 'webp') setLayerExportOptions(doc, target, index, { webpQuality: next })
                    })
                  })
                } else {
                  patchSketchWebp({ webpQuality: next })
                }
              }}
            />
            <span style={{ minWidth: 32, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{webpQuality}%</span>
          </label>
        )}
      </div>
    )}
    {figmaMode && !!node.exportSettings?.length && (
      <button type="button" className="wide-button" disabled={blocked} onClick={() => void generate((node.exportSettings?.length ?? 0) > 1 ? 'folder' : 'single')}>
        {busy ? tr('生成中…') : (en ? `Export ${node.name}` : `导出 ${node.name}`)}
      </button>
    )}
    {!figmaMode && node.exportSettings?.length === 1 && <button type="button" className="wide-button" disabled={blocked} onClick={()=>void generate('single')}>{tr('导出此图层…')}</button>}
    {!figmaMode && (node.exportSettings?.length ?? 0) > 1 && hasNativeFolder && <button type="button" className="wide-button" disabled={blocked} onClick={()=>void generate('folder')}>{en ? 'Export to folder…' : '导出到文件夹…'}</button>}
    {!figmaMode && !!node.exportSettings?.length && <button type="button" className="wide-button" disabled={blocked} onClick={()=>void generate(false)}>{busy?tr('生成中…'):tr('预览并导出此图层')}</button>}
    {busy && <button type="button" className="wide-button" onClick={()=>owner.current.close()}>{tr('取消导出')}</button>}
    {revealToken && <button type="button" className="wide-button" onClick={()=>void revealSavedExport(revealToken)}>{en ? 'Reveal in folder' : '在文件夹中显示'}</button>}
    {hasSettings && (
      <details className="node-export-live-preview" open={showLivePreview} onToggle={e => setShowLivePreview(e.currentTarget.open)}>
        <summary>{en ? 'Preview' : '预览'}</summary>
        {showLivePreview && (
          <div className="node-export-live-preview-box">
            {livePreview ? (
              <>
                <div className="export-checkerboard-thumb">
                  <img
                    src={livePreview.url}
                    alt={en ? `Preview of ${node.name}` : `${node.name} 导出预览`}
                    draggable
                    data-testid="node-export-live-preview-img"
                    title={en ? 'Drag to desktop or another app to export' : '拖到桌面或其他应用以快速导出'}
                    onDragStart={event => {
                      event.preventDefault()
                      const pdf = event.altKey
                      void buildLayerDragExportFiles(editor.state.doc, editor.state.page, [node.id], { pdf, figmaMode })
                        .then(({ files, iconPng }) => deliverExportDrag(files, { iconPng, dataTransfer: event.dataTransfer }))
                        .catch(error => { if (mounted.current) setMessage(String(error)) })
                    }}
                  />
                </div>
                {livePreview.label && <span className="muted">{livePreview.label}</span>}
              </>
            ) : livePreviewError ? (
              <p className="muted node-export-live-preview-error" role="alert" data-testid="node-export-live-preview-error">
                {present(livePreviewError)}
              </p>
            ) : <span className="muted">{en ? 'Rendering preview…' : '正在生成预览…'}</span>}
          </div>
        )}
      </details>
    )}
    {colorNotice && <p role="note" className="muted">{colorNotice}</p>}
    {p3Svg && svgMode==='none' && !colorNotice && <p role="note" className="muted">{en
      ? 'SVG preserves Display P3 values. Use a viewer that supports CSS Color 4.'
      : 'SVG 保留 Display P3 分量。请使用支持 CSS Color 4 的查看器。'}</p>}
    {vectorCheckError && <p className="muted" role="alert" data-testid="node-export-vector-preflight-error">{en
      ? `Vector PDF preflight failed (${vectorCheckError}); vector PDF is disabled fail-closed. Exact bitmap PDF remains available.`
      : `矢量 PDF 预检异常（${vectorCheckError}），为确保输出安全已禁用矢量 PDF 选项；可导出 PDF（精确位图）。`}</p>}
    {hasVectorPreset && !colorNotice && vectorCheckError === null && <p className="muted">{locale === 'en'
      ? `Vector PDF writes paths, gradients and text outlines as native PDF objects, independent of scale${vectorIssues.length ? `; this layer includes ${vectorIssues.map(issue => tr(issue)).join(', ')}, and falls back to a bitmap PDF` : ''}.`
      : `矢量 PDF 把路径、渐变与文字轮廓写为原生 PDF 对象，与倍率无关${vectorIssues.length?`；当前图层包含${vectorIssues.join('、')}，将回退为位图 PDF`:''}。`}</p>}
    {message&&<p role="status" className="node-export-status">{present(message)}{busy&&elapsed>0?(en?` · waiting ${elapsed}s`:` · 已等待 ${elapsed} 秒`):''}</p>}
    {node.exportSettings?.some(s=>s.format==='tiff')&&<p className="muted">{locale === 'en' ? 'TIFF exports uncompressed 8-bit RGBA with transparency and the sRGB or Display P3 profile. 16-bit samples are quantized to 8-bit.' : 'TIFF 导出未压缩的 8 位 RGBA，保留透明度以及 sRGB 或 Display P3 配置。16 位样本会量化为 8 位。'}</p>}
    {node.exportSettings?.some(s=>s.format==='heic')&&<p className="muted">{locale === 'en' ? 'HEIC is lossless HEVC (I_PCM, 4:4:4) with straight transparency and the sRGB or Display P3 profile. 16-bit samples are quantized to 8-bit.' : 'HEIC 是无损 HEVC（I_PCM，4:4:4），保留直线透明度以及 sRGB 或 Display P3 配置。16 位样本会量化为 8 位。'}</p>}
    {previews.map((p,i)=><div key={p.url} className="node-export-preview">{p.pdf?<span>{p.pdfVector?tr('PDF · 矢量'):tr('PDF · 精确位图')}</span>:p.tiff?<span>{locale === 'en' ? 'TIFF · 8-bit uncompressed' : 'TIFF · 8 位未压缩'}</span>:p.heic?<span>{locale === 'en' ? 'HEIC · lossless 4:4:4' : 'HEIC · 无损 4:4:4'}</span>:<div className="export-preview-checkerboard" data-checkerboard="true"><img src={p.url} alt={indexed('图层导出预览', 'Layer export preview', i)} draggable data-testid={`node-export-preview-img-${i}`} onDragStart={event => {
      event.preventDefault()
      void (async () => {
        const bytes = new Uint8Array(await p.blob.arrayBuffer())
        const mime = p.blob.type || 'image/png'
        await deliverExportDrag([{ filename: exportLeafName(p.name), bytes, mime }], {
          iconPng: mime === 'image/png' ? bytes : undefined,
          dataTransfer: event.dataTransfer,
        })
      })().catch(error => { if (mounted.current) setMessage(String(error)) })
    }}/></div>}{hasNativeSave ? <button type="button" className="wide-button" onClick={()=>void (async()=>{const saved=await saveSingleExport(exportLeafName(p.name),p.blob,{title:en?'Save exported file':'保存导出文件'});if(saved.status==='ok'){setRevealToken(saved.revealToken??null);setMessage(en?`Saved ${saved.displayName}`:`已保存 ${saved.displayName}`)}else if(saved.status==='error')setMessage(saved.message)})()}>{en ? `Save ${p.name}…` : `保存 ${p.name}…`}</button> : <a href={p.url} download={p.name}>{p.name}</a>}</div>)}
    {(() => {
      const handoffButtons = <div className="node-export-html-handoff" style={{ display: 'flex', gap: 6, marginTop: figmaMode ? 4 : 8 }}>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          style={{ flex: 1 }}
          onClick={() => void (async () => {
            try {
              const { copyDesignHtml } = await import('./html-handoff')
              await copyDesignHtml(editor.state.doc, { pageId: editor.state.page, nodeIds: [node.id] })
              setMessage(en ? 'Copied HTML + CSS (approximate layout)' : '已复制 HTML + CSS（近似语义布局）')
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
          })()}
        >
          {en ? 'Copy as HTML' : '复制为 HTML'}
        </button>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          style={{ flex: 1 }}
          onClick={() => void (async () => {
            try {
              const { exportDesignHtmlZip } = await import('./html-handoff')
              const out = await exportDesignHtmlZip(editor.state.doc, node.name || 'layer', { pageId: editor.state.page, nodeIds: [node.id] })
              if (out.status === 'cancelled') setMessage(en ? 'Export cancelled' : '已取消导出')
              else {
                if (out.revealToken) setRevealToken(out.revealToken)
                setMessage(en ? `Exported ${out.displayName ?? 'layer-html.zip'}` : `已导出 ${out.displayName ?? 'layer-html.zip'}`)
              }
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
          })()}
        >
          {en ? 'HTML ZIP' : '导出 HTML 包'}
        </button>
      </div>
      if (uiMode === 'sketch') return null
      return figmaMode
        ? <details className="node-export-handoff-disclosure"><summary>{en ? 'HTML handoff' : 'HTML 交付'}</summary>{handoffButtons}</details>
        : handoffButtons
    })()}
  </section>
}

function supportsFigmaRoundedPng(document: import('./model').DesignDocument, node: DesignNode, figmaMode: boolean) {
  if (!figmaMode || document.colorManagement ||
      node.kind !== 'rectangle' || node.spatial || node.repeat || node.mask || node.maskChain ||
      node.children.length || node.opacity !== 1 || node.blend !== 'normal' ||
      node.smoothing !== 0 || !node.radii.some(radius => radius > 0) ||
      node.strokes.some(stroke => stroke.visible && stroke.width > 0) ||
      node.effects.some(effect => effect.visible)) return false
  // The compatibility container also holds FIG receipts. Keep Sketch layers
  // on their own sampler even after they are appended to a FIG document.
  const containers = document.designSystem?.sketchContainers
  if (containers && figReceipt(document)?.source !== 'figma') return false
  const metadata = containers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined
  if ([...Object.keys(metadata?.[node.id]?.bindings ?? {}), ...Object.keys(node.bindings ?? {})]
    .some(key => key.startsWith('sketch'))) return false
  const fills = node.fills.filter(fill => fill.visible && fill.opacity > 0)
  const [fill] = fills
  if (fills.length !== 1 || fill.kind !== 'solid' || fill.opacity !== 1 ||
      (fill.blend ?? 'normal') !== 'normal' || !validColor(fill.color)) return false
  const alpha = fill.color.slice(0, -1).split('/')[1]
  return alpha === undefined || Number(alpha) === 1
}
