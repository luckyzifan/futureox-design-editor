import { useEffect, useRef, useState } from 'react'
import type { AllAssetTask } from './all-assets-plan'
import { layerExportTarget, rasterExportBounds } from './export'
import { layerPresetTarget, readLayerExportOptions } from './export-metadata'
import type { DesignDocument } from './model'

// Render one visible thumbnail at a time, matching the sketch asset browser
// queue so opening a large preset list cannot start a burst of export workers.
let previewQueue = Promise.resolve()

export function AllAssetsThumbnail({
  doc,
  task,
  formatTag,
  src: exportedSrc,
}: {
  doc: DesignDocument
  task: AllAssetTask
  formatTag: string
  src?: string
}) {
  const host = useRef<HTMLSpanElement>(null)
  const [preview, setPreview] = useState<{ doc: DesignDocument; src: string }>()
  useEffect(() => {
    if (exportedSrc || !host.current || typeof IntersectionObserver === 'undefined') return
    const abort = new AbortController()
    let reader: FileReader | undefined
    let objectUrl: string | undefined
    let observer: IntersectionObserver | undefined
    let started = false
    const load = () => {
      previewQueue = previewQueue.then(async () => {
        if (abort.signal.aborted) return
        try {
          const { exportImage } = await import('./export')
          const node = doc.nodes[task.nodeId]
          if (!node) return
          const settingIndex = node.exportSettings?.findIndex(setting => setting.id === task.settingId) ?? -1
          const row = settingIndex >= 0 ? readLayerExportOptions(doc, node, settingIndex) : undefined
          const target = settingIndex >= 0 && row && (!row.contentsOnly || row.useAbsoluteBounds)
            ? layerExportTarget(doc, task.pageId, node, settingIndex)
            : layerPresetTarget(doc, node, task, task.figmaMode === true)
          const bounds = rasterExportBounds(doc, task.pageId, target, 'png')
          const scale = Math.max(0.05, Math.min(2, 480 / Math.max(1, bounds.width, bounds.height)))
          const result = await exportImage(doc, task.pageId, 'png', scale, undefined, abort.signal, target)
          if (abort.signal.aborted) return
          if (typeof FileReader !== 'undefined') {
            reader = new FileReader()
            reader.onload = () => {
              if (!abort.signal.aborted && typeof reader?.result === 'string')
                setPreview({ doc, src: reader.result })
            }
            reader.readAsDataURL(result.blob)
          } else if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            objectUrl = URL.createObjectURL(result.blob)
            setPreview({ doc, src: objectUrl })
          }
        } catch {
          if (!abort.signal.aborted) setPreview(undefined)
        }
      })
    }
    const start = () => {
      if (started) return
      started = true
      observer?.disconnect()
      load()
    }
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting || entry.intersectionRatio > 0)) start()
    }, { rootMargin: '80px 0px' })
    observer.observe(host.current)
    return () => {
      abort.abort()
      observer?.disconnect()
      reader?.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [doc, task.pageId, task.nodeId, task.settingId, task.format, task.figmaMode, task.executable, exportedSrc])
  const src = exportedSrc || (preview?.doc === doc ? preview.src : undefined)
  return (
    <span ref={host} className="all-assets-thumb export-checkerboard-thumb" aria-hidden="true">
      {src ? <img src={src} alt="" /> : <span className="all-assets-thumb-tag">{formatTag}</span>}
    </span>
  )
}
