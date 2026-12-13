import { useEffect, useState } from 'react'
import type { ColorOutput } from './color'
import type { ExportTarget } from './export-metadata'
import { exportPixelSize, previewRasterScale } from './export-pixel-size'
import type { DesignDocument } from './model'

export function ExportLivePreview({
  doc,
  pageId,
  target,
  scale,
  format = 'png',
  colorOutput,
  quality,
  label,
}: {
  doc: DesignDocument
  pageId: string
  target: ExportTarget
  scale: number
  format?: 'png' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'tiff' | 'heic'
  colorOutput?: ColorOutput
  quality?: number
  label: (zh: string, en: string) => string
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [src, setSrc] = useState('')
  const [note, setNote] = useState('')
  const previewFormat: 'png' | 'jpeg' | 'webp' =
    format === 'jpeg' ? 'jpeg' : format === 'webp' ? 'webp' : 'png'
  const colorSpace = colorOutput?.space
  const colorToneMap = colorOutput?.toneMap
  const previewQuality = previewFormat === 'jpeg' || previewFormat === 'webp' ? quality : undefined
  useEffect(() => {
    const abort = new AbortController()
    let reader: FileReader | undefined
    setSize(null)
    setSrc('')
    setNote('')
    void (async () => {
      try {
        const exportModule = await import('./export')
        if (abort.signal.aborted || !('rasterExportBounds' in exportModule)) return
        const { rasterExportBounds } = exportModule
        if (typeof rasterExportBounds !== 'function') return
        const bounds = rasterExportBounds(doc, pageId, target, format)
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
          previewFormat,
          previewScale,
          output,
          abort.signal,
          target,
          previewQuality,
        )
        if (abort.signal.aborted) return
        reader = new FileReader()
        reader.onload = () => {
          if (!abort.signal.aborted && typeof reader?.result === 'string') setSrc(reader.result)
        }
        reader.readAsDataURL(image.blob)
      } catch (error) {
        if (!abort.signal.aborted) setNote(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => {
      abort.abort()
      reader?.abort()
    }
  }, [doc, pageId, target, scale, format, previewFormat, colorSpace, colorToneMap, previewQuality])
  return <figure className="export-live-preview">
    {src ? <img src={src} alt={label('导出目标预览', 'Export target preview')} /> : <span className="export-live-preview-empty" aria-hidden="true" />}
    <figcaption>
      {size ? <span data-export-pixel-size="">{size.width} × {size.height} px</span>
        : note ? <span>{label('无法计算输出尺寸', 'Output size unavailable')}</span>
        : <span>{label('正在计算输出尺寸…', 'Calculating output size…')}</span>}
      <span>{label(`按 ${scale}x`, `at ${scale}x`)}</span>
    </figcaption>
    {note && <p className="dialog-status-note">{note}</p>}
  </figure>
}
