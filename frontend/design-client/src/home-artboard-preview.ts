import { documentCapacity } from './document-capacity'
import { serializeDocumentJson } from './document-compact-json'
import { initializeKernelModule, kernelModuleShareDescriptor } from './kernel/module'
import { renderRegionPngSync } from './kernel/bitmap-codecs'
import { readKernelAsset } from './kernel/initialization'
import { injectedKernelFont } from './kernel/kernel-resources'
import { postKernelModuleShare } from './kernel/module-sharing'
import type { DesignDocument } from './model'
import type { HomeEntry } from './local-home-source'
import type { HomeArtboardPreviewReply, HomeArtboardPreviewRequest } from './home-artboard-preview-worker'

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

function pageContainingNode(document: DesignDocument, nodeId: string): string | undefined {
  for (const page of document.pages) {
    const stack = [...page.children]
    const seen = new Set<string>()
    while (stack.length) {
      const id = stack.pop()
      if (!id) continue
      if (id === nodeId) return page.id
      if (seen.has(id)) continue
      seen.add(id)
      const node = document.nodes[id]
      if (node) stack.push(...node.children)
    }
  }
}

/** Explicit Set as Thumbnail frame first, otherwise the first visible frame on
 * the first page, otherwise that page. */
export function homeArtboardTarget(document: DesignDocument): { pageId: string; nodeId?: string; width: number; height: number } | undefined {
  const thumbnailId = document.designSystem?.sketchContainers?.thumbnailNodeId
  if (typeof thumbnailId === 'string' && thumbnailId) {
    const thumb = document.nodes[thumbnailId]
    if (thumb?.visible && thumb.kind === 'frame' && !thumb.instanceOrigin && thumb.width > 0 && thumb.height > 0) {
      const pageId = pageContainingNode(document, thumbnailId)
      if (pageId) return { pageId, nodeId: thumbnailId, width: thumb.width, height: thumb.height }
    }
  }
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

let previewWorkerSequence = 0
function renderInWorker(documentJson: string, requestJson: string, needsDefaultFont: boolean, signal?: AbortSignal): Promise<Uint8Array | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined)
  return new Promise(resolve => {
    const id = `home-preview-${++previewWorkerSequence}-${Date.now()}`
    let worker: Worker | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (bytes?: Uint8Array) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (worker) {
        worker.onmessage = null
        worker.onerror = null
        worker.onmessageerror = null
        worker.terminate()
      }
      resolve(bytes)
    }
    const abort = () => finish(undefined)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      worker = new Worker(new URL('./home-artboard-preview-worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = event => {
        const reply = event.data as HomeArtboardPreviewReply
        if (!reply || reply.protocol !== 1 || reply.id !== id) return
        if (reply.error !== undefined || !reply.bytes) { finish(undefined); return }
        finish(new Uint8Array(reply.bytes))
      }
      worker.onerror = event => { event.preventDefault(); finish(undefined) }
      worker.onmessageerror = () => finish(undefined)
      timer = setTimeout(() => finish(undefined), 120_000)
      postKernelModuleShare(worker, kernelModuleShareDescriptor())
      const request: HomeArtboardPreviewRequest = {
        protocol: 1, id, documentJson, requestJson, memoryBytes: documentCapacity().memoryBytes, needsDefaultFont,
      }
      worker.postMessage(request)
    } catch (error) {
      void error
      finish(undefined)
    }
  })
}

async function renderWithKernel(documentJson: string, requestJson: string, needsDefaultFont: boolean, signal?: AbortSignal): Promise<Uint8Array | undefined> {
  if (signal?.aborted) return
  const timeout = AbortSignal.timeout(30_000)
  try {
    const injected = needsDefaultFont ? injectedKernelFont() : undefined
    const [, font] = await Promise.all([
      initializeKernelModule(),
      !needsDefaultFont
        ? undefined
        : injected ?? readKernelAsset('/fonts/NotoSansSC.ttf', 32 * 1024 * 1024, signal ? AbortSignal.any([signal, timeout]) : timeout),
    ])
    if (signal?.aborted) return
    return renderRegionPngSync(documentJson, requestJson, font)
  } catch (error) {
    if (signal?.aborted) return
    throw error
  }
}

/** One CPU PNG of the first artboard. The Electron renderer runs the software
 * engine in a one-shot worker so workspace thumbnails cannot block the main
 * thread; hosts without Worker retain the direct software fallback. */
/** Render an explicit page region with the same CPU reference engine as Home
 * previews. Used by opt-in visual history comparisons; callers validate bounds
 * and keep dimensions bounded. */
let regionFontInFlight: Promise<Uint8Array> | undefined
/** The owned bitmap realm has no layout font. Share only an in-flight load
 * of the fixed bundled font; do not retain its bytes after the renders. */
function regionDefaultFont(): Promise<Uint8Array> {
  const injected = injectedKernelFont()
  if (injected) return Promise.resolve(injected)
  if (regionFontInFlight) return regionFontInFlight
  const attempt = readKernelAsset('/fonts/NotoSansSC.ttf', 32 * 1024 * 1024, AbortSignal.timeout(30_000))
  regionFontInFlight = attempt
  void attempt.finally(() => {
    if (regionFontInFlight === attempt) regionFontInFlight = undefined
  }).catch(() => {})
  return attempt
}

export async function renderDocumentRegionPng(
  document: DesignDocument,
  pageId: string,
  bounds: { x: number; y: number; width: number; height: number },
  scale: number,
  signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
  if (signal?.aborted || ![bounds.x, bounds.y, bounds.width, bounds.height, scale].every(Number.isFinite) ||
      bounds.width <= 0 || bounds.height <= 0 || scale <= 0 || scale > 4) return
  const needsDefaultFont = Object.values(document.nodes).some(node => node.kind === 'text')
  const documentJson = serializeDocumentJson(document)
  const requestJson = JSON.stringify({
    pageId,
    bounds,
    scale,
    rasterProfile: document.rasterProfile ?? 'analytic',
    bitDepth: 8,
  })
  let bytes: Uint8Array | undefined
  if (typeof Worker === 'function') {
    await initializeKernelModule()
    if (signal?.aborted) return
    bytes = await renderInWorker(documentJson, requestJson, needsDefaultFont, signal)
  }
  if (!bytes && !signal?.aborted) {
    const [, font] = await Promise.all([
      initializeKernelModule(),
      needsDefaultFont ? regionDefaultFont() : undefined,
    ])
    if (signal?.aborted) return
    bytes = renderRegionPngSync(documentJson, requestJson, font)
  }
  if (!bytes || signal?.aborted || bytes.byteLength < 32 || bytes.byteLength > 4_194_304) return
  return bytes
}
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
  const documentJson = serializeDocumentJson(document)
  const requestJson = JSON.stringify({
    pageId: target.pageId,
    bounds,
    scale,
    rasterProfile: document.rasterProfile ?? 'analytic',
    ...(target.nodeId ? { nodeIds: [target.nodeId] } : {}),
  })
  const needsDefaultFont = Object.values(document.nodes).some(node => node.kind === 'text')
  const bytes = typeof Worker === 'function'
    ? await renderInWorker(documentJson, requestJson, needsDefaultFont, signal)
    : await renderWithKernel(documentJson, requestJson, needsDefaultFont, signal)
  if (!bytes || signal?.aborted || bytes.byteLength < 32 || bytes.byteLength > 1_048_576) return
  return new Blob([new Uint8Array(bytes).buffer], { type: 'image/png' })
}

const pendingPreviews = new Map<string, Promise<string | undefined>>()

async function renderMissingHomePreview(entry: Pick<HomeEntry, 'id' | 'revision'>, read: () => Promise<DesignDocument | undefined>) {
  const document = await read()
  if (!document || document.id !== entry.id) return
  const blob = await renderHomeArtboardPreview(document)
  if (!blob) return
  return rememberHomePreview(entry.id, entry.revision, blob)
}

export async function loadHomeArtboardPreview(entry: Pick<HomeEntry, 'id' | 'revision'>, read: () => Promise<DesignDocument | undefined>, signal?: AbortSignal) {
  const cached = cachedHomePreview(entry.id, entry.revision)
  if (cached) return cached
  if (signal) {
    const document = await read()
    if (signal.aborted || !document || document.id !== entry.id) return
    const blob = await renderHomeArtboardPreview(document, signal)
    if (signal.aborted || !blob) return
    return rememberHomePreview(entry.id, entry.revision, blob)
  }
  // A quick Home filter/section/card switch can re-request the same revision
  // while its worker is still rendering; share that one read/render pass.
  const key = previewKey(entry.id, entry.revision)
  const pending = pendingPreviews.get(key)
  if (pending) return pending
  const work = renderMissingHomePreview(entry, read)
  pendingPreviews.set(key, work)
  try {
    return await work
  } finally {
    if (pendingPreviews.get(key) === work) pendingPreviews.delete(key)
  }
}
