import { useEffect, useRef, useState, type ReactNode } from 'react'
import { allParents } from './geometry'
import type { DesignDocument, Paint, TextStyle } from './model'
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
  const [preview, setPreview] = useState<{ snapshot: DesignDocument; src: string }>()
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return
    const abort = new AbortController()
    let url: string | undefined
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
          if (!abort.signal.aborted) {
            url = URL.createObjectURL(result.blob)
            setPreview({ snapshot: doc, src: url })
          }
        })
        .catch(() => {
          /* Unsupported selections retain the category glyph. */
        })
    })
    observer.observe(host.current)
    return () => {
      observer.disconnect()
      abort.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [doc, id])
  return (
    <span className="asset-source" ref={host}>
      {preview?.snapshot === doc ? <img src={preview.src} alt="" draggable={false} /> : fallback}
    </span>
  )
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
  const style = doc.designSystem?.styles[item.id]
  if (style?.kind === 'text') {
    const text = style.value as TextStyle
    return <b style={{ fontWeight: text.weight, fontFamily: text.fontId }}>Aa</b>
  }
  if (style?.kind === 'paint' && Array.isArray(style.value)) {
    const fill = (style.value as Paint[]).find(v => v.visible && v.kind === 'solid')
    if (fill)
      return <span className="asset-paint" style={{ backgroundColor: fill.color, opacity: fill.opacity }} />
  }
  return icon
}
