import { memo, useEffect, useRef, useState } from 'react'
import type { AllAssetTask } from './all-assets-plan'
import { layerExportTarget, rasterExportBounds } from './export'
import { layerPresetTarget, readLayerExportOptions } from './export-metadata'
import type { DesignDocument, DesignNode } from './model'

const MAX_THUMBNAIL_EDGE = 64
const nodeHashes = new WeakMap<DesignNode, string>()
const objectHashes = new WeakMap<object, string>()
const docContextHashes = new WeakMap<DesignDocument, Map<string, string>>()

function hashText(text: string): string {
  let a = 0x811c9dc5
  let b = 0x9e3779b9
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x85ebca6b)
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`
}

function cachedHash(value: object | undefined, serialize: () => string): string {
  if (!value) return '0'
  const cacheable = Object.isFrozen(value)
  const cached = cacheable ? objectHashes.get(value) : undefined
  if (cached) return cached
  const hash = hashText(serialize())
  if (cacheable) objectHashes.set(value, hash)
  return hash
}

function fontsHash(fonts: DesignDocument['fonts']): string {
  return cachedHash(fonts, () => {
    if (!fonts) return 'none'
    let text = ''
    for (const key of Object.keys(fonts).sort()) {
      const font = fonts[key]
      text += `${key}:${font.family}:${font.style ?? ''}:${font.postscript ?? ''}:${font.index ?? 0}:${font.data};`
    }
    return text
  })
}

function designSystemHash(doc: DesignDocument): string {
  return cachedHash(doc.designSystem, () => {
    try {
      return JSON.stringify(doc.designSystem ?? null)
    } catch {
      return String(doc.designSystem)
    }
  })
}

function nodeContentHash(doc: DesignDocument, id: string, visiting: Set<string>): string {
  if (visiting.has(id)) return `cycle:${id}`
  const node = doc.nodes[id]
  if (!node) return 'missing'
  const cacheable = Object.isFrozen(node)
  const cached = cacheable ? nodeHashes.get(node) : undefined
  if (cached) return cached
  visiting.add(id)
  const childHashes: string[] = []
  for (const child of node.children) childHashes.push(`${child}:${nodeContentHash(doc, child, visiting)}`)
  const references: string[] = []
  if (node.instanceOrigin?.source)
    references.push(`instance:${node.instanceOrigin.source}:${nodeContentHash(doc, node.instanceOrigin.source, visiting)}`)
  const paintSources = new Set<string>()
  for (const paint of node.fills ?? []) if (paint.sourceNodeId) paintSources.add(paint.sourceNodeId)
  for (const stroke of node.strokes ?? []) if (stroke.paint?.sourceNodeId) paintSources.add(stroke.paint.sourceNodeId)
  for (const source of [...paintSources].sort())
    references.push(`paint:${source}:${nodeContentHash(doc, source, visiting)}`)
  const raw = `${JSON.stringify(node)}|${childHashes.join('|')}|${references.join('|')}`
  const hash = hashText(raw)
  visiting.delete(id)
  if (cacheable) nodeHashes.set(node, hash)
  return hash
}

/** Content fingerprint for a layer subtree plus the document inputs that can
 * change its rendered pixels. Unrelated layer edits leave this hash unchanged. */
export function layerRevisionHash(doc: DesignDocument, nodeId: string, pageId: string): string {
  const page = doc.pages.find(item => item.id === pageId)
  const pageVisual = page
    ? `${page.background}|${JSON.stringify(page.variableModes ?? null)}`
    : 'no-page'
  const contextKey = `${pageId}|${doc.rasterProfile ?? ''}|${JSON.stringify(doc.colorManagement ?? null)}|${fontsHash(doc.fonts)}|${designSystemHash(doc)}|${pageVisual}`
  let contextHash = Object.isFrozen(doc)
    ? docContextHashes.get(doc)?.get(contextKey)
    : undefined
  if (!contextHash) {
    contextHash = hashText(`${doc.id}|${contextKey}`)
    if (Object.isFrozen(doc)) {
      const map = docContextHashes.get(doc) ?? new Map<string, string>()
      map.set(contextKey, contextHash)
      docContextHashes.set(doc, map)
    }
  }
  return `${contextHash}:${nodeContentHash(doc, nodeId, new Set())}`
}

export function allAssetsThumbnailKey(doc: DesignDocument, task: AllAssetTask): string {
  return `${task.nodeId}:${layerRevisionHash(doc, task.nodeId, task.pageId)}:${task.figmaMode === true ? 'figma' : 'sketch'}:${task.includeBoundingBox ? 'box' : 'ink'}`
}

type ThumbnailEntry = {
  key: string
  refs: number
  url?: string
  controller: AbortController
  listeners: Set<(url: string | undefined) => void>
}

const entries = new Map<string, ThumbnailEntry>()
// Render one visible thumbnail at a time, matching the sketch asset browser
// queue so opening a large preset list cannot start a burst of export workers.
let previewQueue = Promise.resolve()

function finishEntry(entry: ThumbnailEntry, url: string | undefined) {
  if (url && entry.url === undefined && entries.get(entry.key) === entry) entry.url = url
  for (const listener of [...entry.listeners]) listener(entry.url ?? url)
}

function failEntry(entry: ThumbnailEntry) {
  if (entries.get(entry.key) === entry) entries.delete(entry.key)
  for (const listener of [...entry.listeners]) listener(undefined)
}

function retainThumbnail(
  key: string,
  load: (signal: AbortSignal) => Promise<Blob | undefined>,
  listener: (url: string | undefined) => void,
): () => void {
  let entry = entries.get(key)
  if (!entry) {
    entry = { key, refs: 0, controller: new AbortController(), listeners: new Set() }
    entries.set(key, entry)
    const active = entry
    previewQueue = previewQueue.then(async () => {
      if (active.refs <= 0 || entries.get(key) !== active) return
      try {
        const blob = await load(active.controller.signal)
        if (!blob || active.controller.signal.aborted || active.refs <= 0 || entries.get(key) !== active) return
        if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
          failEntry(active)
          return
        }
        finishEntry(active, URL.createObjectURL(blob))
      } catch {
        if (active.refs > 0 && entries.get(key) === active) failEntry(active)
      }
    })
  }
  const active = entry
  active.refs++
  active.listeners.add(listener)
  if (active.url) listener(active.url)
  return () => {
    if (!active.listeners.delete(listener)) return
    active.refs--
    if (active.refs > 0) return
    active.controller.abort()
    if (entries.get(key) === active) entries.delete(key)
    if (active.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function')
      URL.revokeObjectURL(active.url)
    active.url = undefined
  }
}

/** Release every retained thumbnail object URL (session teardown/tests). */
export function clearAllAssetsThumbnailCache() {
  for (const entry of entries.values()) {
    entry.controller.abort()
    if (entry.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function')
      URL.revokeObjectURL(entry.url)
    entry.url = undefined
    entry.listeners.clear()
    entry.refs = 0
  }
  entries.clear()
}

async function renderThumbnail(doc: DesignDocument, task: AllAssetTask, signal: AbortSignal): Promise<Blob | undefined> {
  const node = doc.nodes[task.nodeId]
  if (!node) return undefined
  const { exportImage } = await import('./export')
  const settings = node.exportSettings
  const settingIndex = settings && settings.length ? 0 : -1
  const row = settingIndex >= 0 ? readLayerExportOptions(doc, node, settingIndex) : undefined
  const target = settingIndex >= 0 && row && (node.kind === 'slice' || !row.contentsOnly || row.useAbsoluteBounds)
    ? layerExportTarget(doc, task.pageId, node, settingIndex, task.figmaMode === true)
    : layerPresetTarget(doc, node, settings?.[settingIndex] ?? task, task.figmaMode === true)
  const bounds = rasterExportBounds(doc, task.pageId, target, 'png')
  const scale = Math.max(0.05, Math.min(2, MAX_THUMBNAIL_EDGE / Math.max(1, bounds.width, bounds.height)))
  const result = await exportImage(doc, task.pageId, 'png', scale, undefined, signal, target)
  if (signal.aborted) return undefined
  return result.blob
}

function AllAssetsThumbnailImpl({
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
  const docRef = useRef(doc)
  const taskRef = useRef(task)
  docRef.current = doc
  taskRef.current = task
  const key = allAssetsThumbnailKey(doc, task)
  const [preview, setPreview] = useState<{ key: string; src: string }>()
  useEffect(() => {
    if (exportedSrc || !host.current || typeof IntersectionObserver === 'undefined') return
    let observer: IntersectionObserver | undefined
    let release: (() => void) | undefined
    let started = false
    let cancelled = false
    const start = () => {
      if (started) return
      started = true
      observer?.disconnect()
      release = retainThumbnail(
        key,
        signal => renderThumbnail(docRef.current, taskRef.current, signal),
        src => {
          if (cancelled) return
          setPreview(src ? { key, src } : undefined)
        },
      )
    }
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting || entry.intersectionRatio > 0)) start()
    }, { rootMargin: '80px 0px' })
    observer.observe(host.current)
    return () => {
      cancelled = true
      observer?.disconnect()
      release?.()
    }
  }, [key, exportedSrc])
  const src = exportedSrc || (preview?.key === key ? preview.src : undefined)
  return (
    <span ref={host} className="all-assets-thumb export-checkerboard-thumb" aria-hidden="true">
      {src ? <img src={src} alt="" /> : <span className="all-assets-thumb-tag">{formatTag}</span>}
    </span>
  )
}

export const AllAssetsThumbnail = memo(AllAssetsThumbnailImpl, (previous, next) =>
  previous.src === next.src &&
  previous.formatTag === next.formatTag &&
  previous.task.nodeId === next.task.nodeId &&
  allAssetsThumbnailKey(previous.doc, previous.task) === allAssetsThumbnailKey(next.doc, next.task),
)
