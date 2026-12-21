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
const objectIds = new WeakMap<object, number>()
let nextObjectId = 1

function objectId(value: unknown): string {
  if (!value || typeof value !== 'object') return String(value)
  let id = objectIds.get(value)
  if (id === undefined) {
    id = nextObjectId++
    objectIds.set(value, id)
  }
  return String(id)
}

/** Semantic identity of everything the exported node thumbnail reads. An
 * unrelated document edit keeps the same node/ancestor references, so the
 * mounted preview and its object URL survive instead of re-exporting. */
function nodePreviewKey(doc: DesignDocument, id: string): string {
  const node = doc.nodes[id]
  if (!node) return `missing:${doc.id}:${id}`
  const parents = allParents(doc)
  let key = `${doc.id}:${id}:${objectId(node)}`
  let depth = 0
  for (let parent = parents.get(id); parent && depth < 128; parent = parents.get(parent), depth++)
    key += `:${parent}:${objectId(doc.nodes[parent])}`
  return `${key}:${objectId(doc.colorManagement)}:${objectId(doc.fonts)}:${objectId(doc.designSystem)}:${doc.rasterProfile ?? ''}`
}

const previewWatchers = new Map<Element, () => void>()
let sharedPreviewObserver: IntersectionObserver | undefined

/** One shared IntersectionObserver for every mounted card instead of one
 * observer instance per asset preview. */
function observePreview(element: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {}
  if (!sharedPreviewObserver) {
    sharedPreviewObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const watcher = previewWatchers.get(entry.target)
        if (!watcher) continue
        previewWatchers.delete(entry.target)
        sharedPreviewObserver?.unobserve(entry.target)
        watcher()
      }
      if (previewWatchers.size === 0) {
        sharedPreviewObserver?.disconnect()
        sharedPreviewObserver = undefined
      }
    })
  }
  previewWatchers.set(element, onVisible)
  sharedPreviewObserver.observe(element)
  return () => {
    if (previewWatchers.get(element) !== onVisible) return
    previewWatchers.delete(element)
    sharedPreviewObserver?.unobserve(element)
    if (previewWatchers.size === 0) {
      sharedPreviewObserver?.disconnect()
      sharedPreviewObserver = undefined
    }
  }
}

function NodePreview({ doc, id, fallback, previewKey }: { doc: DesignDocument; id: string; fallback: ReactNode; previewKey?: string }) {
  const host = useRef<HTMLSpanElement>(null)
  const key = useMemo(() => previewKey ?? nodePreviewKey(doc, id), [doc, id, previewKey])
  const [preview, setPreview] = useState<{ key: string; src: string }>()
  useEffect(() => {
    if (!key || preview?.key === key || !host.current) return
    let alive = true
    let createdUrl: string | undefined
    let reader: FileReader | undefined
    const abort = new AbortController()
    const render = () => {
      previews = previews
        .then(async () => {
          if (!alive || abort.signal.aborted) return
          try {
            const { exportImage, rasterExportBounds } = await import('./export')
            const page = assetPage(doc, id)
            const target = { kind: 'selection' as const, nodeIds: [id] }
            const bounds = rasterExportBounds(doc, page, target)
            const scale = Math.min(2, 480 / Math.max(1, bounds.width, bounds.height))
            const result = await exportImage(doc, page, 'png', scale, undefined, abort.signal, target)
            if (!alive || abort.signal.aborted) return
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
              try {
                createdUrl = URL.createObjectURL(result.blob)
                setPreview({ key, src: createdUrl })
                return
              } catch (error) { void error }
            }
            await new Promise<void>((resolve, reject) => {
              reader = new FileReader()
              reader.onload = () => {
                if (!alive || abort.signal.aborted) { resolve(); return }
                if (typeof reader?.result === 'string') setPreview({ key, src: reader.result })
                resolve()
              }
              reader.onerror = () => reject(new Error('preview'))
              reader.readAsDataURL(result.blob)
            })
          } catch (error) {
            void error
            /* Unsupported selections retain the category glyph. */
          }
        })
        .catch(error => { void error })
    }
    const stop = observePreview(host.current, render)
    return () => {
      alive = false
      stop()
      abort.abort()
      reader?.abort()
      if (createdUrl && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(createdUrl)
    }
  }, [key])
  return (
    <span className="asset-source" ref={host}>
      {preview?.key === key ? <img src={preview.src} alt="" draggable={false} /> : fallback}
    </span>
  )
}

function StylePreview({ doc, id, fallback }: { doc: DesignDocument; id: string; fallback: ReactNode }) {
  const style = doc.designSystem?.styles[id]
  const key = useMemo(
    () => `style:${id}:${objectId(style)}:${objectId(doc.fonts)}:${objectId(doc.colorManagement)}:${objectId(doc.designSystem)}`,
    [doc.designSystem, doc.fonts, doc.colorManagement, id, style],
  )
  const sample = useMemo(() => styleSpecimen(doc, id), [key])
  return <NodePreview {...sample} previewKey={key} fallback={fallback} />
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
