import { serializeDocumentJson } from './document-compact-json'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { initializeKernelModule } from './kernel/module'
import type { DesignDocument } from './model'
import type { HomeEntry } from './local-home-source'

const MAX_EDGE = 480
const CACHE_LIMIT = 48
const cache = new Map<string, string>()
const cacheOrder: string[] = []

function previewKey(id: string, revision: number) {
  return `${id}:${revision}`
}

function touchHomePreview(key: string) {
  const at = cacheOrder.indexOf(key)
  if (at >= 0) cacheOrder.splice(at, 1)
  cacheOrder.push(key)
}

export function cachedHomePreview(id: string, revision: number) {
  const key = previewKey(id, revision)
  const url = cache.get(key)
  if (url) touchHomePreview(key)
  return url
}

export function rememberHomePreview(id: string, revision: number, blob: Blob) {
  const key = previewKey(id, revision)
  const existing = cache.get(key)
  if (existing) {
    touchHomePreview(key)
    return existing
  }
  const url = URL.createObjectURL(blob)
  cache.set(key, url)
  cacheOrder.push(key)
  while (cacheOrder.length > CACHE_LIMIT) {
    const stale = cacheOrder.shift()
    const revoked = stale ? cache.get(stale) : undefined
    if (stale) cache.delete(stale)
    if (revoked) URL.revokeObjectURL(revoked)
  }
  return url
}

/** Release all retained Home preview object URLs (session teardown/tests). */
export function clearHomePreviewCache() {
  for (const url of cache.values()) URL.revokeObjectURL(url)
  cache.clear()
  cacheOrder.length = 0
}

/** First visible frame on the first page, otherwise that page. */
export function homeArtboardTarget(document: DesignDocument): { pageId: string; nodeId?: string; width: number; height: number } | undefined {
  const page = document.pages[0]
  if (!page) return
  for (const id of page.children) {
    const child = document.nodes[id]
    if (child?.visible && child.kind === 'frame' && child.width > 0 && child.height > 0)
      return { pageId: page.id, nodeId: id, width: child.width, height: child.height }
  }
  return { pageId: page.id, width: 1, height: 1 }
}

function previewScale(width: number, height: number) {
  const edge = Math.max(width, height)
  if (!Number.isFinite(edge) || edge <= 0) return 1
  return Math.max(0.05, Math.min(1, Math.round((MAX_EDGE / edge) * 100) / 100))
}

/** One CPU PNG of the first artboard. This uses the software engine directly so a
 * closed native-preparation process cannot block the home grid. Callers must
 * not do this while listing. */
export async function renderHomeArtboardPreview(document: DesignDocument, signal?: AbortSignal): Promise<Blob | undefined> {
  const target = homeArtboardTarget(document)
  if (!target || signal?.aborted) return
  await initializeKernelModule()
  if (signal?.aborted) return
  const exportTarget = target.nodeId ? { kind: 'selection' as const, nodeIds: [target.nodeId] } : { kind: 'page' as const }
  const { targetBounds } = await import('./export')
  if (signal?.aborted) return
  const bounds = targetBounds(document, target.pageId, exportTarget)
  if (!(bounds.width > 0) || !(bounds.height > 0)) return
  const scale = previewScale(bounds.width, bounds.height)
  const engine = new VectorEngine()
  try {
    engine.load_document(serializeDocumentJson(document))
    const rendered = engine.render_region_png(JSON.stringify({
      pageId: target.pageId,
      bounds,
      scale,
      rasterProfile: document.rasterProfile ?? 'analytic',
      ...(target.nodeId ? { nodeIds: [target.nodeId] } : {}),
    }))
    const bytes = rendered instanceof Uint8Array ? rendered : new Uint8Array(rendered)
    if (signal?.aborted || bytes.byteLength < 32 || bytes.byteLength > 1_048_576) return
    return new Blob([new Uint8Array(bytes).buffer], { type: 'image/png' })
  } finally {
    engine.free()
  }
}

export async function loadHomeArtboardPreview(entry: Pick<HomeEntry, 'id' | 'revision'>, read: () => Promise<DesignDocument | undefined>, signal?: AbortSignal) {
  const cached = cachedHomePreview(entry.id, entry.revision)
  if (cached) return cached
  const document = await read()
  if (signal?.aborted || !document || document.id !== entry.id) return
  const blob = await renderHomeArtboardPreview(document, signal)
  if (signal?.aborted || !blob) return
  return rememberHomePreview(entry.id, entry.revision, blob)
}
