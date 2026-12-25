import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { allParents } from './geometry'
import { useInterfacePreferences } from './interface-preference'
import type { DesignDocument, DesignNode } from './model'
import { styleSpecimen } from './sketch-shared-style'
import { colorFields, type Asset } from './sketch-assets'
import { variableValue } from './design-system'
import { sketchAssetVariants } from './sketch-variants'
import type { SketchComponentCategory } from './SketchComponentsView'

export function assetPage(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string> = allParents(doc)) {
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
 * unrelated document edit keeps the same node/ancestor/style/variable
 * references, so the mounted preview and its object URL survive instead of
 * re-exporting. */
export function assetPreviewKey(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string> = allParents(doc)): string {
  const node = doc.nodes[id]
  if (!node) return `missing:${doc.id}:${id}`
  let key = `${doc.id}:${id}:${objectId(node)}`
  let depth = 0
  for (let parent = parents.get(id); parent && depth < 128; parent = parents.get(parent), depth++)
    key += `:${parent}:${objectId(doc.nodes[parent])}`
  const system = doc.designSystem
  type ReferenceRecord = { styleRefs?: Record<string, string>; bindings?: Record<string, string>; variableModes?: Record<string, string> }
  const styleIds = new Set<string>(), variableIds = new Set<string>(), collectionIds = new Set<string>()
  const pageModes = new Set<object>()
  const seen = new Set<string>()
  const collectRecord = (record: ReferenceRecord | undefined) => {
    if (!record) return
    for (const styleId of Object.values(record.styleRefs ?? {})) styleIds.add(styleId)
    for (const variableId of Object.values(record.bindings ?? {})) variableIds.add(variableId)
    for (const collectionId of Object.keys(record.variableModes ?? {})) collectionIds.add(collectionId)
  }
  const visit = (current: DesignNode, descendants: boolean) => {
    if (seen.has(current.id)) return
    seen.add(current.id)
    collectRecord(current)
    if (current.instance) for (const override of Object.values(current.instance.overrides ?? {}))
      collectRecord(override as ReferenceRecord | undefined)
    if (descendants) for (const childId of current.children) {
      const child = doc.nodes[childId]
      if (child) visit(child, true)
    }
  }
  visit(node, true)
  for (let parent = parents.get(id), up = 0; parent && up < 128; parent = parents.get(parent), up++) {
    const ancestor = doc.nodes[parent]
    if (ancestor) { collectRecord(ancestor); continue }
    const page = doc.pages.find(entry => entry.id === parent)
    if (page?.variableModes) {
      collectRecord(page)
      pageModes.add(page.variableModes)
    }
    break
  }
  const styles: string[] = []
  for (const styleId of [...styleIds].sort()) {
    const style = system?.styles[styleId]
    styles.push(`${styleId}:${style ? objectId(style) : ''}`)
    if (style) for (const variableId of Object.values(style.bindings ?? {})) variableIds.add(variableId)
  }
  const variables: string[] = []
  const collections: string[] = []
  const seenVariables = new Set<string>(), seenCollections = new Set<string>()
  const pendingVariables = [...variableIds], pendingCollections = [...collectionIds]
  while (pendingVariables.length || pendingCollections.length) {
    while (pendingVariables.length) {
      const variableId = pendingVariables.pop()!
      if (seenVariables.has(variableId)) continue
      seenVariables.add(variableId)
      const variable = system?.variables[variableId]
      variables.push(`${variableId}:${variable ? objectId(variable) : ''}`)
      if (!variable) continue
      pendingCollections.push(variable.collection)
      for (const value of Object.values(variable.values ?? {})) {
        if (value && typeof value === 'object' && 'alias' in value) pendingVariables.push(String(value.alias))
      }
    }
    while (pendingCollections.length) {
      const collectionId = pendingCollections.pop()!
      if (seenCollections.has(collectionId)) continue
      seenCollections.add(collectionId)
      const collection = system?.collections[collectionId]
      collections.push(`${collectionId}:${collection ? objectId(collection) : ''}:${system?.activeModes?.[collectionId] ?? ''}`)
      if (!collection) continue
      if (collection.extendsCollectionId) pendingCollections.push(collection.extendsCollectionId)
      for (const overrides of Object.values(collection.overrides ?? {})) {
        for (const value of Object.values(overrides ?? {})) {
          if (value && typeof value === 'object' && 'alias' in value) pendingVariables.push(String(value.alias))
        }
      }
    }
  }
  variables.sort()
  collections.sort()
  const pageModesKey = [...pageModes].map(objectId).join(',')
  return `${key}:${objectId(doc.colorManagement)}:${objectId(doc.fonts)}:${doc.rasterProfile ?? ''}:${system?.sketchContainers?.sketchDocumentColorSpace ?? ''}:${styles.join(',')}:${variables.join(',')}:${collections.join(',')}:${pageModesKey}`
}

export function stylePreviewKey(doc: DesignDocument, id: string): string {
  const style = doc.designSystem?.styles[id]
  const fidelity = (doc.designSystem?.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined)?.[id]
  return `style:${id}:${objectId(style)}:${objectId(doc.fonts)}:${objectId(doc.colorManagement)}:${doc.rasterProfile ?? ''}:${objectId(fidelity)}`
}

export const ASSET_PREVIEW_CACHE_LIMIT = 64
const previewCache = new Map<string, string>()

export function cachedAssetPreview(key: string): string | undefined {
  const url = previewCache.get(key)
  if (url === undefined) return
  previewCache.delete(key)
  previewCache.set(key, url)
  return url
}

export function rememberAssetPreview(key: string, blob: Blob): string | undefined {
  const existing = cachedAssetPreview(key)
  if (existing !== undefined) return existing
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined
  const url = URL.createObjectURL(blob)
  previewCache.set(key, url)
  while (previewCache.size > ASSET_PREVIEW_CACHE_LIMIT) {
    const oldest = previewCache.keys().next().value
    if (oldest === undefined) break
    const stale = previewCache.get(oldest)
    previewCache.delete(oldest)
    if (stale && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(stale)
  }
  return url
}

export function clearAssetPreviewCache(): void {
  for (const url of previewCache.values())
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
  previewCache.clear()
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

function NodePreview({ doc, id, fallback, previewKey, parents, backdrop }: {
  doc: DesignDocument; id: string; fallback: ReactNode; previewKey?: string; parents?: ReadonlyMap<string, string>; backdrop?: 'checker' | 'light' | 'dark'
}) {
  const host = useRef<HTMLSpanElement>(null)
  const parentMap = useMemo(() => parents ?? allParents(doc), [parents, doc])
  const key = useMemo(() => previewKey ?? assetPreviewKey(doc, id, parentMap), [doc, id, previewKey, parentMap])
  const [preview, setPreview] = useState<{ key: string; src: string }>()
  useEffect(() => {
    if (!key || preview?.key === key || !host.current) return
    let alive = true
    let reader: FileReader | undefined
    const abort = new AbortController()
    const cached = cachedAssetPreview(key)
    if (cached) { setPreview({ key, src: cached }); return }
    const render = () => {
      previews = previews
        .then(async () => {
          if (!alive || abort.signal.aborted) return
          const cached = cachedAssetPreview(key)
          if (cached) { setPreview({ key, src: cached }); return }
          try {
            const { exportImage, rasterExportBounds } = await import('./export')
            const page = assetPage(doc, id, parentMap)
            const target = { kind: 'selection' as const, nodeIds: [id] }
            const bounds = rasterExportBounds(doc, page, target)
            const scale = Math.min(2, 480 / Math.max(1, bounds.width, bounds.height))
            const result = await exportImage(doc, page, 'png', scale, undefined, abort.signal, target)
            if (!alive || abort.signal.aborted) return
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
              try {
                const src = rememberAssetPreview(key, result.blob)
                if (src) { setPreview({ key, src }); return }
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
    }
  }, [key])
  return (
    <span className="asset-source" data-preview-backdrop={backdrop} ref={host}>
      {preview?.key === key ? <img src={preview.src} alt="" draggable={false} /> : fallback}
    </span>
  )
}

function StylePreview({ doc, id, fallback, backdrop }: { doc: DesignDocument; id: string; fallback: ReactNode; backdrop?: 'checker' | 'light' | 'dark' }) {
  const key = useMemo(() => stylePreviewKey(doc, id), [doc, id])
  const sample = useMemo(() => styleSpecimen(doc, id), [key])
  return <NodePreview {...sample} previewKey={key} fallback={fallback} backdrop={backdrop} />
}

function VariantPreview({
  doc,
  item,
  icon,
  parents,
  backdrop,
  variantId,
  english,
  onVariantHover,
}: {
  doc: DesignDocument
  item: Asset
  icon: ReactNode
  parents?: ReadonlyMap<string, string>
  backdrop?: 'checker' | 'light' | 'dark'
  variantId?: string
  english: boolean
  onVariantHover?: (variantId: string | undefined) => void
}) {
  const parentMap = useMemo(() => parents ?? allParents(doc), [parents, doc])
  const variants = useMemo(() => sketchAssetVariants(doc, item.id, parentMap), [doc, item.id, parentMap])
  const [hovered, setHovered] = useState<string>()
  const host = useRef<HTMLSpanElement>(null)
  const hoverNotify = useRef(onVariantHover)
  hoverNotify.current = onVariantHover
  const memberKey = variants && variants.members.length > 1 ? variants.members.join('\u0000') : ''
  useEffect(() => {
    const root = host.current
    const container = root?.parentElement
    if (!root || !container || !memberKey) return
    const members = memberKey.split('\u0000')
    const move = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const candidates = [root.getBoundingClientRect(), container.getBoundingClientRect(), target?.getBoundingClientRect()]
      const rect = candidates.find((box): box is DOMRect => !!box && box.width > 0 && box.height > 0)
      if (!rect) return
      const ratio = Math.max(0, Math.min(0.999999, (event.clientX - rect.left) / rect.width))
      const next = members[Math.min(members.length - 1, Math.floor(ratio * members.length))]
      setHovered(previous => (previous === next ? previous : next))
      hoverNotify.current?.(next)
    }
    const leave = (event: MouseEvent | PointerEvent) => {
      const related = event.relatedTarget as Node | null
      if (related && container.contains(related)) return
      setHovered(undefined)
      hoverNotify.current?.(undefined)
    }
    for (const node of [container, root]) {
      node.addEventListener('pointermove', move)
      node.addEventListener('mousemove', move)
      node.addEventListener('pointerover', move)
      node.addEventListener('mouseover', move)
      node.addEventListener('pointerenter', move as EventListener)
      node.addEventListener('mouseenter', move as EventListener)
      node.addEventListener('pointerleave', leave)
      node.addEventListener('mouseleave', leave)
      node.addEventListener('pointerout', leave)
      node.addEventListener('mouseout', leave)
    }
    return () => {
      for (const node of [container, root]) {
        node.removeEventListener('pointermove', move)
        node.removeEventListener('mousemove', move)
        node.removeEventListener('pointerover', move)
        node.removeEventListener('mouseover', move)
        node.removeEventListener('pointerenter', move as EventListener)
        node.removeEventListener('mouseenter', move as EventListener)
        node.removeEventListener('pointerleave', leave)
        node.removeEventListener('mouseleave', leave)
        node.removeEventListener('pointerout', leave)
        node.removeEventListener('mouseout', leave)
      }
    }
  }, [memberKey])
  if (!variants || variants.members.length < 2) {
    return <NodePreview id={item.id} doc={doc} fallback={icon} parents={parentMap} backdrop={backdrop} />
  }
  const members = variants.members
  const override = variantId && members.includes(variantId) ? variantId : undefined
  const base = override ?? (members.includes(item.id) ? item.id : variants.defaultId)
  const active = hovered && members.includes(hovered) ? hovered : base
  const activeIndex = Math.max(0, members.indexOf(active))
  const preview = (event: { clientX: number; currentTarget: HTMLSpanElement }) => {
    if (members.length < 2) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (!(rect.width > 0)) return
    const ratio = Math.max(0, Math.min(0.999999, (event.clientX - rect.left) / rect.width))
    const next = members[Math.min(members.length - 1, Math.floor(ratio * members.length))]
    setHovered(previous => (previous === next ? previous : next))
    hoverNotify.current?.(next)
  }
  const leaveReact = () => {
    setHovered(undefined)
    hoverNotify.current?.(undefined)
  }
  return (
    <span
      ref={host}
      className="asset-variant-preview"
      data-testid="asset-variant-preview"
      data-variant-id={active}
      data-variant-index={activeIndex}
      data-variant-count={members.length}
      onPointerMove={preview}
      onMouseMove={preview}
      onPointerEnter={preview}
      onMouseEnter={preview}
      onPointerLeave={leaveReact}
      onMouseLeave={leaveReact}
      onPointerOut={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leaveReact()
      }}
      onMouseOut={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leaveReact()
      }}
    >
      <NodePreview key={active} id={active} doc={doc} fallback={icon} parents={parentMap} backdrop={backdrop} />
      <span
        className="asset-variant-badge"
        data-testid="asset-variant-badge"
        data-variant-count={members.length}
        title={english ? 'Component with variants' : '包含变体的组件'}
        aria-label={english ? 'Component with variants' : '包含变体的组件'}
      >
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M2 1.5h5.5L10 4v6.5H4.5L2 8V1.5Z" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M4 4h4.5L10 5.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      </span>
    </span>
  )
}

export function SketchAssetPreview({
  doc,
  item,
  category,
  icon,
  parents,
  backdrop = 'checker',
  variantId,
  onVariantHover,
}: {
  doc: DesignDocument
  item: Asset
  category: SketchComponentCategory
  icon: ReactNode
  parents?: ReadonlyMap<string, string>
  backdrop?: 'checker' | 'light' | 'dark'
  variantId?: string
  onVariantHover?: (variantId: string | undefined) => void
}) {
  const { locale } = useInterfacePreferences()
  const english = locale === 'en'
  let resolvedColor = item.color
  if (!resolvedColor && category === 'color' && doc.designSystem &&
      doc.designSystem.variables[item.id]?.kind === 'color') {
    try {
      const value = variableValue(doc.designSystem, item.id)
      if (typeof value === 'string') resolvedColor = value
    } catch (error) {
      void error
    }
  }
  if (resolvedColor) {
    const fields = colorFields(resolvedColor, doc.colorManagement?.documentSpace)
    const color =
      fields?.space === 'display-p3'
        ? 'color(display-p3 ' + fields.channels.join(' ') + ' / ' + fields.alpha + ')'
        : resolvedColor
    return <span className="asset-color-chip" data-preview-backdrop={backdrop} style={{ backgroundColor: color }} />
  }
  if (category === 'symbols')
    return <VariantPreview doc={doc} item={item} icon={icon} parents={parents} backdrop={backdrop} variantId={variantId} english={english} onVariantHover={onVariantHover} />
  if (category === 'frames' || category === 'graphics')
    return <NodePreview id={item.id} doc={doc} fallback={icon} parents={parents} backdrop={backdrop} />
  return doc.designSystem?.styles[item.id] ? <StylePreview doc={doc} id={item.id} fallback={icon} backdrop={backdrop} /> : <span className="asset-source" data-preview-backdrop={backdrop}>{icon}</span>
}
