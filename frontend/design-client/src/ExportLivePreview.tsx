import { useEffect, useMemo, useRef, useState } from 'react'
import type { ColorOutput } from './color'
import { sliceParentContainerId, type ExportTarget } from './export-metadata'
import { buildPreviewDragExportFile, deliverExportDrag } from './export-drag'
import { presentExportError } from './export-error-text'
import { exportFileName } from './export-names'
import { exportPixelSize, previewRasterScale } from './export-pixel-size'
import { EXPORT_PREVIEW_DEBOUNCE_MS } from './export-preview-debounce'
import { DEFAULT_JPEG_MATTE, normalizeMatteHex, transcodePngBlob } from './export-transcode'
import type { DesignDocument } from './model'

type PreviewDragFormat = 'png' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'tiff' | 'heic'

const DRAG_MIME_BY_FORMAT: Readonly<Record<PreviewDragFormat, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  pdf: 'application/pdf',
  tiff: 'image/tiff',
  heic: 'image/heic',
}

export function ExportLivePreview({
  doc,
  pageId,
  target,
  scale,
  format = 'png',
  colorOutput,
  quality,
  jpegMatteColor = DEFAULT_JPEG_MATTE,
  webpLossless = true,
  webpQuality,
  sliceGroupOnly,
  sliceUseBg,
  sliceBgColor,
  selectedSliceId,
  label,
  dragName,
}: {
  doc: DesignDocument
  pageId: string
  target: ExportTarget
  scale: number
  format?: PreviewDragFormat
  colorOutput?: ColorOutput
  quality?: number
  jpegMatteColor?: string
  webpLossless?: boolean
  webpQuality?: number
  sliceGroupOnly?: boolean
  sliceUseBg?: boolean
  sliceBgColor?: string
  selectedSliceId?: string
  label: (zh: string, en: string) => string
  dragName?: string
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [src, setSrc] = useState('')
  const [note, setNote] = useState('')
  const mountedRef = useRef(true)
  const dragInFlightRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const previewFormat: 'png' | 'jpeg' | 'webp' | 'avif' =
    format === 'jpeg' ? 'jpeg' : format === 'webp' ? 'webp' : format === 'avif' ? 'avif' : 'png'
  const colorSpace = colorOutput?.space
  const colorToneMap = colorOutput?.toneMap
  const matteColor = normalizeMatteHex(
    target.kind === 'slice' && sliceUseBg && sliceBgColor && jpegMatteColor === DEFAULT_JPEG_MATTE
      ? sliceBgColor
      : jpegMatteColor,
  )
  const effectiveWebpQuality = webpQuality ?? quality
  const previewQuality = previewFormat === 'jpeg'
    ? quality
    : previewFormat === 'webp'
      ? effectiveWebpQuality
      : undefined
  const customJpeg = previewFormat === 'jpeg' && matteColor !== DEFAULT_JPEG_MATTE
  const roundedWebpQuality = typeof effectiveWebpQuality === 'number' && Number.isFinite(effectiveWebpQuality)
    ? Math.max(1, Math.min(100, Math.round(effectiveWebpQuality)))
    : 90
  const customWebp = previewFormat === 'webp' && webpLossless === false && roundedWebpQuality < 100
  const renderFormat = customJpeg || customWebp ? 'png' : previewFormat
  const effectiveTarget = useMemo((): ExportTarget => {
    if (target.kind !== 'slice') return target
    const next: Extract<ExportTarget, { kind: 'slice' }> = { ...target }
    if (sliceGroupOnly !== undefined) {
      if (sliceGroupOnly) {
        const groupNodeId = target.groupNodeId ?? (selectedSliceId ? sliceParentContainerId(doc, selectedSliceId) : undefined)
        if (groupNodeId) {
          next.exportGroupContentsOnly = true
          next.groupNodeId = groupNodeId
        } else {
          delete next.exportGroupContentsOnly
          delete next.groupNodeId
        }
      } else {
        delete next.exportGroupContentsOnly
        delete next.groupNodeId
      }
    }
    if (sliceUseBg !== undefined) {
      if (sliceUseBg) {
        next.backgroundColor = normalizeMatteHex(sliceBgColor ?? target.backgroundColor ?? '#ffffff')
      } else {
        delete next.backgroundColor
      }
    } else if (sliceBgColor !== undefined && target.backgroundColor !== undefined) {
      next.backgroundColor = normalizeMatteHex(sliceBgColor)
    }
    return next
  }, [doc, target, sliceGroupOnly, sliceUseBg, sliceBgColor, selectedSliceId])
  useEffect(() => {
    const abort = new AbortController()
    let reader: FileReader | undefined
    setSize(null)
    setSrc('')
    setNote('')
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const exportModule = await import('./export')
          if (abort.signal.aborted || !('rasterExportBounds' in exportModule)) return
          const { rasterExportBounds } = exportModule
          if (typeof rasterExportBounds !== 'function') return
          const bounds = rasterExportBounds(doc, pageId, effectiveTarget, format)
          const pixels = exportPixelSize(bounds, scale)
          if (abort.signal.aborted) return
          setSize(pixels)
          if (
            import.meta.env.MODE === 'test' &&
            (typeof Worker === 'undefined' || typeof FileReader === 'undefined')
          ) {
            return
          }
          if (!('exportImage' in exportModule)) return
          const { exportImage } = exportModule
          if (typeof exportImage !== 'function') return
          const fitted = previewRasterScale(bounds)
          if (fitted === undefined) {
            setNote(label('导出区域过大，已跳过实时缩略图预览。', 'Export area is too large for a live thumbnail preview.'))
            return
          }
          const previewScale = Math.min(scale, fitted)
          const output = colorSpace && colorToneMap
            ? { space: colorSpace, toneMap: colorToneMap }
            : undefined
          const image = await exportImage(
            doc,
            pageId,
            renderFormat,
            previewScale,
            output,
            abort.signal,
            effectiveTarget,
            previewQuality,
          )
          if (abort.signal.aborted) return
          let blob = image.blob
          if (customJpeg || customWebp) {
            const transcoded = await transcodePngBlob(
              image.blob,
              previewFormat === 'jpeg' ? 'jpeg' : 'webp',
              previewScale,
              {
                jpegQuality: previewFormat === 'jpeg' ? previewQuality : undefined,
                jpegMatteColor: matteColor,
                webpLossless,
                webpQuality: previewFormat === 'webp' ? effectiveWebpQuality : undefined,
                ...(colorSpace === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
              },
            )
            if (abort.signal.aborted) return
            blob = transcoded.blob
          }
          reader = new FileReader()
          reader.onload = () => {
            if (!abort.signal.aborted && typeof reader?.result === 'string') setSrc(reader.result)
          }
          reader.readAsDataURL(blob)
        } catch (error) {
          if (!abort.signal.aborted) setNote(error instanceof Error ? error.message : String(error))
        }
      })()
    }, EXPORT_PREVIEW_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      abort.abort()
      reader?.abort()
    }
  }, [doc, pageId, effectiveTarget, scale, format, previewFormat, renderFormat, colorSpace, colorToneMap, previewQuality, matteColor, webpLossless, effectiveWebpQuality, sliceGroupOnly, sliceUseBg, sliceBgColor, selectedSliceId])
  const resolvedDragName = dragName
    || (target.kind === 'selection' && target.nodeIds.length === 1 ? doc.nodes[target.nodeIds[0]]?.name : undefined)
    || doc.name
    || 'export'
  const dragFormat: PreviewDragFormat = format
  return <figure className="export-live-preview">
    {src ? <img
      src={src}
      alt={label('导出目标预览', 'Export target preview')}
      draggable
      data-testid="export-live-preview-img"
      title={label('拖到桌面或其他应用以快速导出', 'Drag onto your desktop or another app for a quick export')}
      onDragStart={event => {
        const dt = event.dataTransfer
        const targetDragFormat: PreviewDragFormat = event.altKey ? 'pdf' : dragFormat
        const ext = targetDragFormat === 'jpeg' ? 'jpg' : targetDragFormat
        const mime = DRAG_MIME_BY_FORMAT[targetDragFormat]
        const safeDownloadFile = exportFileName(resolvedDragName, ext).replace(/:/g, '_')
        if (dt && src.startsWith('data:')) {
          try {
            dt.setData('DownloadURL', `${mime}:${safeDownloadFile}:${src}`)
            dt.setData('text/uri-list', src)
            dt.effectAllowed = 'copy'
          } catch (error) {
            void error
          }
        }
        if (dragInFlightRef.current) return
        dragInFlightRef.current = true
        void buildPreviewDragExportFile(doc, pageId, effectiveTarget, {
          name: resolvedDragName,
          format: targetDragFormat,
          scale,
          colorOutput,
          quality: previewFormat === 'webp' ? effectiveWebpQuality : quality,
          jpegMatteColor: matteColor,
          webpLossless,
          webpQuality: effectiveWebpQuality,
        })
          .then(({ file, iconPng }) => {
            if (!mountedRef.current) return
            return deliverExportDrag([file], { iconPng, dataTransfer: dt })
          })
          .catch(error => {
            if (mountedRef.current) setNote(error instanceof Error ? error.message : String(error))
          })
          .finally(() => {
            dragInFlightRef.current = false
          })
      }}
    /> : <span className="export-live-preview-empty" aria-hidden="true" />}
    <figcaption>
      {size ? <span data-export-pixel-size="">{size.width} × {size.height} px</span>
        : note ? <span>{label('无法计算输出尺寸', 'Output size unavailable')}</span>
        : <span>{label('正在计算输出尺寸…', 'Calculating output size…')}</span>}
      <span>{label(`按 ${scale}x`, `at ${scale}x`)}</span>
      {size && !src && !note && <span className="export-live-preview-status" role="status">{label('正在生成预览…', 'Rendering preview…')}</span>}
    </figcaption>
    {note && <p className="dialog-status-note">{presentExportError(note, label)}</p>}
  </figure>
}
