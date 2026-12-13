import { useEffect, useState } from 'react'
import type { ExportTarget } from './export-metadata'
import { exportPixelSize, previewRasterScale } from './export-pixel-size'
import type { DesignDocument } from './model'

export function ExportLivePreview({
  doc, pageId, target, scale, label,
}: {
  doc: DesignDocument
  pageId: string
  target: ExportTarget
  scale: number
  label: (zh: string, en: string) => string
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [src, setSrc] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    let reader: FileReader | undefined
    setSize(null)
    setSrc('')
    setNote('')
    void (async () => {
      try {
        const { rasterExportBounds, exportImage } = await import('./export')
        if (abort.signal.aborted) return
        const bounds = rasterExportBounds(doc, pageId, target)
        const pixels = exportPixelSize(bounds, scale)
        if (abort.signal.aborted) return
        setSize(pixels)
        if (import.meta.env.MODE === 'test') return
        const fitted = previewRasterScale(bounds)
        if (fitted === undefined) return
        const previewScale = Math.min(scale, fitted)
        const image = await exportImage(doc, pageId, 'png', previewScale, undefined, abort.signal, target)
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
  }, [doc, pageId, target, scale])
  return <figure className="export-live-preview">
    {src ? <img src={src} alt={label('导出目标预览', 'Export target preview')} /> : <span className="export-live-preview-empty" aria-hidden="true" />}
    <figcaption>
      {size ? <span data-export-pixel-size="">{size.width} × {size.height} px</span> : <span>{label('正在计算输出尺寸…', 'Calculating output size…')}</span>}
      <span>{label(`按 ${scale}x`, `at ${scale}x`)}</span>
    </figcaption>
    {note && <p className="dialog-status-note">{note}</p>}
  </figure>
}
