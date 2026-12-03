import { useEffect, useState } from 'react'
import { KernelClient } from './kernel/client'
import type { Bounds, DesignDocument } from './model'
import { useProfessionalDialogText } from './professional-dialog-messages'

/** The live editor surface composites against an opaque page. For overlays
 * with transparent regions use the existing transparent frame export in the
 * kernel, so the underlying screen shows through holes and rounded corners. */
export function TransparentOverlay({ doc, pageId, id, box, zoom }: {
  doc: DesignDocument; pageId: string; id: string; box: Bounds; zoom: number
}) {
  const [image, setImage] = useState<string>()
  const [error, setError] = useState('')
  const { tr } = useProfessionalDialogText()
  useEffect(() => {
    let cancelled = false, url: string | undefined
    const client = new KernelClient()
    const scale = Math.min(zoom * devicePixelRatio, 4096 / Math.max(1, box.width, box.height))
    const width = Math.max(1, Math.ceil(box.width * scale)), height = Math.max(1, Math.ceil(box.height * scale))
    void client.render(doc, {
      pageId, width, height, view: { x: -box.x * scale, y: -box.y * scale, zoom: scale },
      transparent: true, grid: false, exportRegion: { bounds: box, scale, nodeIds: [id] },
      rasterProfile: doc.rasterProfile,
    }, true).then(({ bytes }) => {
      if (cancelled) return
      url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'image/png' }))
      setImage(url)
      setError('')
    }).catch(reason => { if (!cancelled) setError(String(reason)) })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
      client.dispose()
    }
  }, [doc, pageId, id, box.x, box.y, box.width, box.height, zoom])
  return error ? <span role="alert">{tr(error)}</span> : image ?
    <img alt="" draggable={false} src={image} style={{ width: '100%', height: '100%' }} /> : null
}
