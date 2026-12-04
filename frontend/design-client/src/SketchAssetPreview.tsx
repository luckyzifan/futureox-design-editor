import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { allParents } from './geometry'
import type { DesignDocument } from './model'
import { styleSpecimen } from './sketch-shared-style'
import { colorFields, type Asset } from './sketch-assets'
import type { SketchComponentCategory } from './SketchComponentsView'

export function assetPage(doc: DesignDocument, id: string) {
  const parents = allParents(doc)
  while (parents.has(id)) id = parents.get(id)!
  return id
}

// Use the editor's selection renderer, one visible preview at a time. Never
// transfer document ownership or persist a thumbnail in a library.
let previews = Promise.resolve()
function NodePreview({ doc, id, fallback }: { doc: DesignDocument; id: string; fallback: ReactNode }) {
  const host = useRef<HTMLSpanElement>(null)
  const [preview, setPreview] = useState<{ snapshot: DesignDocument; id: string; src: string }>()
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return
    const abort = new AbortController()
    let reader: FileReader | undefined
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return
      observer.disconnect()
      previews = previews
        .then(async () => {
          if (abort.signal.aborted) return
          const { exportImage, rasterExportBounds } = await import('./export')
          const page = assetPage(doc, id)
          const target = { kind: 'selection' as const, nodeIds: [id] }
          const bounds = rasterExportBounds(doc, page, target)
          const scale = Math.min(2, 480 / Math.max(1, bounds.width, bounds.height))
          const result = await exportImage(doc, page, 'png', scale, undefined, abort.signal, target)
          if (abort.signal.aborted) return
          // Undo can restore the very same document object. A cached image
          // for that snapshot must not point at an already revoked URL.
          reader = new FileReader()
          reader.onload = () => {
            if (!abort.signal.aborted && typeof reader?.result === 'string')
              setPreview({ snapshot: doc, id, src: reader.result })
          }
          reader.readAsDataURL(result.blob)
        })
        .catch(() => {
          /* Unsupported selections retain the category glyph. */
        })
    })
    observer.observe(host.current)
    return () => {
      observer.disconnect()
      abort.abort()
      reader?.abort()
    }
  }, [doc, id])
  return (
    <span className="asset-source" ref={host}>
      {preview?.snapshot === doc && preview.id === id ? <img src={preview.src} alt="" draggable={false} /> : fallback}
    </span>
  )
}

function StylePreview({ doc, id, fallback }: { doc: DesignDocument; id: string; fallback: ReactNode }) {
  const sample = useMemo(() => styleSpecimen(doc, id), [doc, id])
  return <NodePreview {...sample} fallback={fallback} />
}

export function SketchAssetPreview({
  doc,
  item,
  category,
  icon,
}: {
  doc: DesignDocument
  item: Asset
  category: SketchComponentCategory
  icon: ReactNode
}) {
  if (item.color) {
    const fields = colorFields(item.color, doc.colorManagement?.documentSpace)
    const color =
      fields?.space === 'display-p3'
        ? 'color(display-p3 ' + fields.channels.join(' ') + ' / ' + fields.alpha + ')'
        : item.color
    return <span className="asset-color-chip" style={{ backgroundColor: color }} />
  }
  if (category === 'symbols' || category === 'frames' || category === 'graphics')
    return <NodePreview id={item.id} doc={doc} fallback={icon} />
  return doc.designSystem?.styles[item.id] ? <StylePreview doc={doc} id={item.id} fallback={icon} /> : icon
}
