import { cloneValue } from './draft'
import { isProtectedPage } from './fig-document'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { compiledKernelModule } from './kernel/module'
import { allParents, apply, bounds, inverse, multiply, tryInverse, worldMatrix } from './geometry'
import { imageUvTransform } from './image-crop'
import { interfacePreference } from './interface-preference'
import { defaultSizing, identity, localizedGeneratedName, node, type DesignDocument, type DesignNode, type Matrix, type Network, type Paint, type Point } from './model'
import { commitShapeBuilderReplacements } from './shape-builder-cleanup'
import { registerMainThreadPickCache, shapeBuilderSegmentRegions } from './shape-builder-picking'
import { resourceLimits } from './resource-budget'
import { hasOpenSiblingMaskChain } from './shape-creation'
import { isSketchHotspot } from './sketch-hotspot'
import { isInheritedInstanceSublayer, owningPageIdForNode } from './slot-content-ancestry'
import { individualStrokeWeights } from './stroke-profile'

export const MAX_SHAPE_BUILDER_INPUTS = resourceLimits().maxShapeBuilderSources

export type ShapeBuilderMode = 'merge' | 'erase'

export interface ShapeBuilderStyleSource {
  node: number
  stroke?: number
  order: number
}

export interface ShapeBuilderRegion {
  id: string
  sources: number[]
  styleSource?: ShapeBuilderStyleSource
  bounds?: [number, number, number, number]
  network: Network
}

export interface ShapeBuilderResponse {
  regions: ShapeBuilderRegion[]
  networks: Network[]
  warnings?: string[]
  imageSizes?: Record<string, [number, number]>
  cacheId?: number
  hitRegionIds?: string[]
}

export interface ShapeBuilderPreview {
  ids: string[]
  parent: string
  position: number
  nodes: DesignNode[]
  regions: ShapeBuilderRegion[]
  warnings: string[]
  imageSizes: Record<string, [number, number]>
  /** Main-thread WASM PICK_CACHE ID only (never a Worker-realm ID). */
  cacheId?: number
  /** Resident Worker / custom-transport PICK_CACHE ID for transport-routed picks. */
  workerCacheId?: number
  cacheRealm?: 'main' | 'worker' | 'custom'
  /** Revision-independent content fence also used inside atomic MCP batches. */
  fingerprint: string
}

export class ShapeBuilderCancelledError extends Error {
  constructor() {
    super('Shape Builder session cancelled')
    this.name = 'ShapeBuilderCancelledError'
  }
}

export type ShapeBuilderTransport = (
  payload: unknown,
  signal: AbortSignal,
) => Promise<ShapeBuilderResponse>

function fail(message: string): never {
  throw new Error(message)
}

function inputs(doc: DesignDocument, ids: string[]) {
  if (!ids.length || ids.length > MAX_SHAPE_BUILDER_INPUTS || new Set(ids).size !== ids.length) {
    fail(`请选择 1–${MAX_SHAPE_BUILDER_INPUTS} 个不重复的形状`)
  }
  const parents = allParents(doc)
  const parent = parents.get(ids[0])
  if (!parent || ids.some((id) => !doc.nodes[id] || parents.get(id) !== parent)) {
    fail('形状构建需要同一容器中的图层')
  }
  const parentId: string = parent
  const pageId = owningPageIdForNode(doc, parentId, parents)
  if (!pageId) {
    fail('形状构建需要同一容器中的图层')
  }
  if (isProtectedPage(doc, pageId)) {
    fail('只读外部库页、内部隐藏页或辅助页上的图层无法执行形状构建')
  }
  const siblings: string[] =
    doc.nodes[parentId]?.children || doc.pages.find((p) => p.id === parentId)!.children
  const ordered = [...ids].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
  const firstIndex = siblings.indexOf(ordered[0])
  const lastIndex = siblings.indexOf(ordered[ordered.length - 1])
  const activeMaskInRange = siblings.slice(firstIndex, lastIndex + 1).some((id: string) => {
    const sibling = doc.nodes[id]
    return !!sibling && sibling.mask && (sibling.maskType === 'shape' || sibling.visible)
  })
  const affectedByMask =
    activeMaskInRange ||
    ordered.some((id: string) => {
      const item = doc.nodes[id]
      if (!item) return false
      if (item.mask || item.maskType) return true
      if (item.maskChain === 'break') return false
      return hasOpenSiblingMaskChain(doc, siblings, id)
    })
  if (affectedByMask) {
    fail('请先将蒙版内容转换为独立矢量')
  }
  for (const id of ordered) {
    const n = doc.nodes[id]
    if (n.connector || n.board || isSketchHotspot(doc, n)) {
      fail('连接线、白板对象和热点图层不支持形状构建')
    }
    if (
      !['rectangle', 'ellipse', 'polygon', 'star', 'vector', 'line'].includes(n.kind) ||
      n.children.length ||
      n.booleanOperation ||
      n.repeat ||
      n.mask ||
      n.maskType ||
      (n as DesignNode & { vectorBrush?: unknown }).vectorBrush
    ) {
      fail('仅支持未蒙版的基础形状、直线或矢量路径；请先烘焙布尔或画笔路径')
    }
    const hasVisibleFill = n.fills.some((p) => p.visible && p.opacity > 0)
    const hasVisibleStroke = n.strokes.some(
      (s) =>
        s.visible &&
        s.paint.visible &&
        s.paint.opacity > 0 &&
        (individualStrokeWeights(n, s)?.some((w) => w > 0) ?? s.width > 0),
    )
    const isOpenCandidate = n.kind === 'line' || (n.kind === 'vector' && (!!n.network || !!n.vectorGeometry))
    if (!hasVisibleFill && !hasVisibleStroke && !isOpenCandidate) {
      fail('所选形状需要可见填充、可见描边或开放分割路径')
    }
    let at: string | undefined = id
    while (at && doc.nodes[at]) {
      const ancestor: DesignNode = doc.nodes[at]
      if (
        ancestor.locked ||
        !ancestor.visible ||
        ancestor.mask ||
        (at !== id && ancestor.repeat)
      ) {
        fail('锁定、隐藏、蒙版或实例内容无法直接构建')
      }
      at = parents.get(at)
    }
    if (isInheritedInstanceSublayer(doc, id, parents)) {
      fail('锁定、隐藏、蒙版或实例内容无法直接构建')
    }
  }
  const nodes = ordered.map((id) => ({ ...doc.nodes[id], transform: worldMatrix(doc, id, parents) }))
  const parentTransform = worldMatrix(doc, parentId, parents)
  const fingerprint = JSON.stringify({ parent: parentId, siblings, nodes, parentTransform })
  return {
    ids: ordered,
    parent: parentId,
    position: Math.min(...ordered.map((id) => siblings.indexOf(id))),
    nodes,
    parentTransform,
    fingerprint,
  }
}

function kernel(
  nodes: DesignNode[],
  mode: 'partition' | ShapeBuilderMode,
  regionIds: string[] = [],
): ShapeBuilderResponse {
  return JSON.parse(
    geometry_json(JSON.stringify({ operation: 'shape-builder', nodes, mode, regionIds })),
  ) as ShapeBuilderResponse
}

function linearAngleTransform(angleDeg: number): Matrix {
  const rad = (angleDeg * Math.PI) / 180
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const norm = Math.max(Math.abs(c) + Math.abs(s), 1e-12)
  const a = c / norm
  const b = s / norm
  const ox = 0.5 - ((c + s) / norm) * 0.5
  const oy = 0.5 - (-b + a) * 0.5
  return inverse([a, -b, b, a, ox, oy])
}

export function remapPaintToTarget(
  sourcePaint: Paint,
  sourceNode: DesignNode,
  targetWorldMatrix: Matrix,
  targetWidth: number,
  targetHeight: number,
  naturalImageSize?: [number, number],
): Paint {
  const next = cloneValue(sourcePaint)
  if (!next.visible || next.kind === 'solid') return next

  const sw = Math.max(sourceNode.width, 1e-6)
  const sh = Math.max(sourceNode.height, 1e-6)
  const tw = Math.max(targetWidth, 1e-6)
  const th = Math.max(targetHeight, 1e-6)

  const sourceBox = multiply(sourceNode.transform, [sw, 0, 0, sh, 0, 0])
  const targetBox = multiply(targetWorldMatrix, [tw, 0, 0, th, 0, 0])
  const invTargetBox = tryInverse(targetBox)
  if (!invTargetBox) return next
  const boxMap = multiply(invTargetBox, sourceBox)

  let sourceUv: Matrix = [1, 0, 0, 1, 0, 0]
  if (next.transform) {
    sourceUv = next.transform
  } else if (next.kind === 'linear') {
    sourceUv = linearAngleTransform(next.angle)
  } else if (next.kind === 'image' && next.fit !== 'stretch' && naturalImageSize) {
    const [iw, ih] = naturalImageSize
    if (iw > 0 && ih > 0) {
      sourceUv = imageUvTransform(next, sw, sh, { width: iw, height: ih })
    }
  }
  const composed = multiply(boxMap, sourceUv)
  if (composed.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e7)) {
    next.transform = composed
  }
  return next
}

function resolveRegionStyle(region: ShapeBuilderRegion): ShapeBuilderStyleSource {
  if (region.styleSource) return region.styleSource
  const topNode = Math.max(...region.sources)
  return { node: topNode, order: topNode }
}

function copyReplacementBindings(
  source: DesignNode,
  expandedStrokeIdx: number | undefined,
  fillCount: number,
  strokeIndexMap: ReadonlyMap<number, number>,
  effectCount: number,
): Record<string, string> | undefined {
  if (!source.bindings) return undefined
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(source.bindings)) {
    if (key === 'opacity') {
      next[key] = value
      continue
    }
    if (key.startsWith('effects.')) {
      const match = /^effects\.(\d+)\./.exec(key)
      if (match && Number(match[1]) < effectCount) next[key] = value
      continue
    }
    if (expandedStrokeIdx !== undefined) {
      const prefix = `strokes.${expandedStrokeIdx}.paint.`
      if (key.startsWith(prefix) && fillCount > 0) {
        next[`fills.0.${key.slice(prefix.length)}`] = value
      }
      continue
    }
    if (key.startsWith('fills.')) {
      const match = /^fills\.(\d+)\./.exec(key)
      if (match && Number(match[1]) < fillCount) next[key] = value
      continue
    }
    if (key.startsWith('strokes.')) {
      const match = /^strokes\.(\d+)\.(.+)$/.exec(key)
      if (match) {
        const mapped = strokeIndexMap.get(Number(match[1]))
        if (mapped !== undefined) next[`strokes.${mapped}.${match[2]}`] = value
      }
    }
  }
  return Object.keys(next).length ? next : undefined
}

function buildReplacements(
  doc: DesignDocument,
  current: ReturnType<typeof inputs>,
  result: ShapeBuilderResponse,
  regionIds: string[],
  mode: ShapeBuilderMode,
): string[] {
  const selected = new Set(regionIds)
  const unselectedRegions = result.regions.filter((r) => !selected.has(r.id))
  const styles = unselectedRegions.map((r) => resolveRegionStyle(r))
  const regionSources: number[][] = unselectedRegions.map((r) => [...r.sources])
  if (mode === 'merge') {
    const selectedRegions = result.regions.filter((r) => selected.has(r.id))
    const chosenStyles = selectedRegions.map((r) => resolveRegionStyle(r))
    const fillInterior = chosenStyles.filter(
      (item) => item.stroke === undefined && current.nodes[item.node]?.fills.some((f) => f.visible && f.opacity > 0),
    )
    const anyInterior = fillInterior.length ? fillInterior : chosenStyles.filter((item) => item.stroke === undefined)
    const pool = anyInterior.length ? anyInterior : chosenStyles
    const winner = pool.reduce((best, item) => (item.order >= best.order ? item : best))
    styles.push(winner)
    regionSources.push([...new Set(selectedRegions.flatMap((r) => r.sources))].sort((a, b) => a - b))
  }

  const parentNode = doc.nodes[current.parent]
  const parentHasLayout = !!parentNode?.layout && parentNode.layout.mode !== 'none'
  const parentWorld = current.parentTransform
  const toParent = tryInverse(parentWorld)
  if (!toParent) fail('父容器变换不可逆，无法执行形状构建')
  const imageSizes = result.imageSizes ?? {}
  const locale = interfacePreference.getSnapshot().locale
  const expandedStrokes = new Set<string>()
  for (const region of result.regions) {
    if (region.styleSource?.stroke !== undefined) {
      expandedStrokes.add(`${region.styleSource.node}:${region.styleSource.stroke}`)
    }
  }
  let requiresSchema4 = false

  const replacements = result.networks.map((network, index) => {
    const style = styles[index]
    const source = current.nodes[style.node]
    const contributing = (regionSources[index] ?? [style.node])
      .map((srcIdx) => current.nodes[srcIdx])
      .filter((item): item is DesignNode => !!item)
    const n = node('vector', 0, 0, 1, 1)
    const transformed: Network = {
      ...network,
      vertices: network.vertices.map((v) => ({ ...v, ...apply(toParent, v) })),
      edges: network.edges.map((e) => ({
        ...e,
        ...(e.c1 ? { c1: apply(toParent, e.c1) } : {}),
        ...(e.c2 ? { c2: apply(toParent, e.c2) } : {}),
      })),
    }
    const box = bounds([
      ...transformed.vertices,
      ...transformed.edges.flatMap((e) =>
        [e.c1, e.c2].filter((p): p is NonNullable<typeof p> => !!p),
      ),
    ])
    n.name = mode === 'merge' && index === result.networks.length - 1
      ? localizedGeneratedName(locale, '合并区域', 'Merged Region')
      : localizedGeneratedName(locale, '构建区域', 'Built Region')
    n.width = Math.max(0.01, box.width)
    n.height = Math.max(0.01, box.height)
    n.transform = [1, 0, 0, 1, box.x, box.y]
    const local = (p: { x: number; y: number }) => ({ x: p.x - box.x, y: p.y - box.y })
    n.network = {
      ...transformed,
      vertices: transformed.vertices.map((v) => ({ ...v, ...local(v) })),
      edges: transformed.edges.map((e) => ({
        ...e,
        ...(e.c1 ? { c1: local(e.c1) } : {}),
        ...(e.c2 ? { c2: local(e.c2) } : {}),
      })),
    }

    const targetWorld = multiply(parentWorld, n.transform)
    if (style.stroke !== undefined && source.strokes[style.stroke]) {
      const strokePaint = source.strokes[style.stroke].paint
      const size = imageSizes[`s:${style.node}:${style.stroke}`]
      n.fills = [remapPaintToTarget(strokePaint, source, targetWorld, n.width, n.height, size)]
    } else {
      n.fills = source.fills.map((fill, fillIdx) =>
        remapPaintToTarget(
          fill,
          source,
          targetWorld,
          n.width,
          n.height,
          imageSizes[`f:${style.node}:${fillIdx}`],
        ),
      )
    }
    if (
      n.fills.some(
        (p) => p.transform != null || p.kind === 'angular' || p.kind === 'diamond',
      )
    ) {
      requiresSchema4 = true
    }
    const sourceHasVisibleFill = source.fills.some((f) => f.visible && f.opacity > 0)
    const strokeIndexMap = new Map<number, number>()
    // Keep stroke semantics consistent across merge and erase (#7010): when the
    // kernel has already expanded a visible stroke into standalone stroke-band
    // regions, never duplicate it onto filled interior regions (including the
    // merged output). Keep any non-expanded strokes (and wireframe strokes on
    // fill-less shapes) uniformly on all interior regions.
    if (style.stroke === undefined) {
      n.strokes = source.strokes.flatMap((st, strokeIdx) => {
        if (sourceHasVisibleFill && expandedStrokes.has(`${style.node}:${strokeIdx}`)) return []
        strokeIndexMap.set(strokeIdx, strokeIndexMap.size)
        const clonedStroke = cloneValue(st)
        if (clonedStroke.sideWeights === undefined && clonedStroke.strokeSide !== undefined) {
          delete clonedStroke.strokeSide
        }
        return [{
          ...clonedStroke,
          paint: remapPaintToTarget(
            st.paint,
            source,
            targetWorld,
            n.width,
            n.height,
            imageSizes[`s:${style.node}:${strokeIdx}`],
          ),
        }]
      })
    } else {
      n.strokes = []
    }
    n.effects = cloneValue(source.effects)
    n.opacity = source.opacity
    n.blend = source.blend
    const keepAbsolute =
      parentHasLayout &&
      (Boolean(source.sizing?.absolute) ||
        (contributing.length > 0 && contributing.every((item) => Boolean(item.sizing?.absolute))))
    if (keepAbsolute) {
      n.sizing = { ...defaultSizing(), absolute: true }
    }
    if (!parentHasLayout || keepAbsolute) {
      const constraintSource =
        source.constraints !== undefined
          ? source
          : [...contributing].reverse().find((item) => item.constraints !== undefined)
      if (constraintSource?.constraints) {
        n.constraints = cloneValue(constraintSource.constraints)
      }
    }
    const copiedBindings = copyReplacementBindings(
      source,
      style.stroke,
      n.fills.length,
      strokeIndexMap,
      n.effects.length,
    )
    if (copiedBindings) n.bindings = copiedBindings
    return n
  })

  if (requiresSchema4 && doc.schemaVersion < 4) {
    doc.schemaVersion = 4
  }

  const siblings =
    doc.nodes[current.parent]?.children || doc.pages.find((p) => p.id === current.parent)!.children
  if (replacements.length > 0 && hasOpenSiblingMaskChain(doc, siblings, siblings[current.position])) {
    replacements[0].maskChain = 'break'
    if (doc.schemaVersion < 4) doc.schemaVersion = 4
  }
  const keep = siblings.filter((id) => !current.ids.includes(id))
  keep.splice(current.position, 0, ...replacements.map((n) => n.id))
  siblings.splice(0, siblings.length, ...keep)
  commitShapeBuilderReplacements(doc, {
    parentId: current.parent,
    parentTransform: current.parentTransform,
    siblings,
    sourceIds: current.ids,
    sourceWorldNodes: current.nodes,
    replacements,
    styleNodes: styles.map((item) => item.node),
    regionSources,
    ...(mode === 'merge' && replacements.length > 0 ? { mergedIndex: replacements.length - 1 } : {}),
  })
  return replacements.map((n) => n.id)
}

export function previewShapeBuilder(doc: DesignDocument, ids: string[]): ShapeBuilderPreview {
  const prepared = inputs(doc, ids)
  const response = kernel(prepared.nodes, 'partition')
  registerMainThreadPickCache(response.regions, response.cacheId)
  return {
    ids: prepared.ids,
    parent: prepared.parent,
    position: prepared.position,
    nodes: prepared.nodes,
    fingerprint: prepared.fingerprint,
    regions: response.regions,
    warnings: response.warnings ?? [],
    imageSizes: response.imageSizes ?? {},
    cacheId: response.cacheId,
    cacheRealm: 'main',
  }
}

/** Applies a complete region gesture to an isolated document draft. No history,
 * I/O, renderer or secondary mutation: callers own the single atomic commit. */
export function applyShapeBuilder(
  doc: DesignDocument,
  preview: ShapeBuilderPreview,
  regionIds: string[],
  mode: ShapeBuilderMode,
): string[] {
  const current = inputs(doc, preview.ids)
  if (current.fingerprint !== preview.fingerprint) fail('形状构建预览已过期，请重新打开')
  if (!['merge', 'erase'].includes(mode)) fail('未知形状构建操作')
  const selected = new Set(regionIds)
  if (
    !selected.size ||
    selected.size !== regionIds.length ||
    regionIds.some((id) => !preview.regions.some((r) => r.id === id))
  ) {
    fail('请选择有效区域')
  }
  const result = kernel(current.nodes, mode, regionIds)
  return buildReplacements(doc, current, result, regionIds, mode)
}

function canUseGeometryWorker(): boolean {
  return (
    typeof Worker === 'function' &&
    typeof window !== 'undefined' &&
    !/jsdom/i.test(window.navigator?.userAgent ?? '')
  )
}

function runMicrotaskGeometry(payload: unknown, signal: AbortSignal): Promise<ShapeBuilderResponse> {
  return new Promise<ShapeBuilderResponse>((resolve, reject) => {
    queueMicrotask(() => {
      if (signal.aborted) {
        reject(new ShapeBuilderCancelledError())
        return
      }
      try {
        const parsed = JSON.parse(geometry_json(JSON.stringify(payload))) as ShapeBuilderResponse
        if (signal.aborted) {
          reject(new ShapeBuilderCancelledError())
          return
        }
        resolve(parsed)
      } catch (error) {
        reject(error)
      }
    })
  })
}

/** Session-scoped resident geometry Worker: reuses one warm WASM worker and its
 * in-memory curve/region cache across consecutive preview -> apply gestures,
 * terminating immediately on abort, timeout, worker fault, or session disposal. */
function createResidentSessionTransport(): { transport: ShapeBuilderTransport; dispose: () => void } {
  let worker: Worker | null = null
  let sentWasmModule = false
  let requestId = 0

  const killWorker = () => {
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
    worker = null
    sentWasmModule = false
  }

  const transport: ShapeBuilderTransport = (payload, signal) => {
    if (signal.aborted) return Promise.reject(new ShapeBuilderCancelledError())
    if (!canUseGeometryWorker()) return runMicrotaskGeometry(payload, signal)
    return new Promise<ShapeBuilderResponse>((resolve, reject) => {
      const id = ++requestId
      if (!worker) {
        worker = new Worker(new URL('./kernel/geometry-worker.ts', import.meta.url), { type: 'module' })
        sentWasmModule = false
      }
      const owned = worker
      let settled = false
      const detach = (terminate: boolean) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        if (owned === worker) {
          if (terminate) killWorker()
          else {
            owned.onmessage = null
            owned.onerror = null
          }
        }
      }
      const finish = (terminate: boolean, fn: () => void) => {
        if (settled) return
        settled = true
        detach(terminate)
        fn()
      }
      const onAbort = () => finish(true, () => reject(new ShapeBuilderCancelledError()))
      signal.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        finish(true, () => reject(new Error('形状构建计算超时，原图层已保留')))
      }, 15_000)
      owned.onmessage = (event) => {
        if (event.data?.id !== undefined && event.data.id !== id) return
        if (event.data?.error) finish(false, () => reject(new Error(String(event.data.error))))
        else finish(false, () => resolve(event.data.results as ShapeBuilderResponse))
      }
      owned.onerror = (event) => {
        finish(true, () => reject(new Error(event.message || '形状构建后台线程异常')))
      }
      try {
        const wasmModule = !sentWasmModule ? compiledKernelModule() : undefined
        if (wasmModule) sentWasmModule = true
        owned.postMessage(wasmModule ? { id, payload, wasmModule } : { id, payload })
      } catch (error) {
        finish(true, () => reject(error))
      }
    })
  }

  return { transport, dispose: killWorker }
}

export interface ShapeBuilderSessionStats {
  uiStalls: number
  maxMainThreadStepMs: number
  cancelledRequests: number
  completedRequests: number
}

export interface ShapeBuilderSession {
  preview(doc: DesignDocument, ids: string[]): Promise<ShapeBuilderPreview>
  pick(preview: ShapeBuilderPreview, a: Point, b?: Point): Promise<string[]>
  apply(
    doc: DesignDocument,
    preview: ShapeBuilderPreview,
    regionIds: string[],
    mode: ShapeBuilderMode,
  ): Promise<{ doc: DesignDocument; ids: string[] }>
  cancel(): void
  dispose(): void
  readonly stats: ShapeBuilderSessionStats
}

/** Cancellable Shape Builder session. Superseding or cancelling a request
 * aborts any in-flight Worker immediately and prevents stale completions. */
export function createShapeBuilderSession(
  customTransport?: ShapeBuilderTransport,
): ShapeBuilderSession {
  const ownedTransport = customTransport ? null : createResidentSessionTransport()
  const transport = customTransport ?? ownedTransport!.transport
  let activeController: AbortController | null = null
  let activePickController: AbortController | null = null
  let sequence = 0
  let disposed = false
  const stats: ShapeBuilderSessionStats = {
    uiStalls: 0,
    maxMainThreadStepMs: 0,
    cancelledRequests: 0,
    completedRequests: 0,
  }

  const recordStep = (startMs: number) => {
    const elapsed = performance.now() - startMs
    if (elapsed > stats.maxMainThreadStepMs) stats.maxMainThreadStepMs = elapsed
    // G2 UI stall threshold: continuous main-thread blocking >= 100ms during active session.
    if (elapsed >= 100) stats.uiStalls += 1
  }

  const nextTicket = () => {
    if (activePickController) {
      activePickController.abort()
      activePickController = null
    }
    if (activeController) {
      activeController.abort()
      stats.cancelledRequests += 1
    }
    const controller = new AbortController()
    activeController = controller
    const id = ++sequence
    return { id, controller }
  }

  return {
    stats,
    cancel() {
      if (activePickController) {
        activePickController.abort()
        activePickController = null
      }
      if (activeController) {
        activeController.abort()
        activeController = null
        stats.cancelledRequests += 1
      }
      sequence += 1
    },
    dispose() {
      disposed = true
      this.cancel()
      ownedTransport?.dispose()
    },
    async preview(doc, ids) {
      if (disposed) throw new ShapeBuilderCancelledError()
      const { id, controller } = nextTicket()
      const t0 = performance.now()
      const prepared = inputs(doc, ids)
      recordStep(t0)
      const usesMainThread = !customTransport && !canUseGeometryWorker()
      const response = await transport(
        { operation: 'shape-builder', nodes: prepared.nodes, mode: 'partition', regionIds: [] },
        controller.signal,
      )
      if (disposed || id !== sequence || controller.signal.aborted) {
        throw new ShapeBuilderCancelledError()
      }
      if (activeController === controller) activeController = null
      stats.completedRequests += 1
      if (usesMainThread) {
        registerMainThreadPickCache(response.regions, response.cacheId)
      }
      return {
        ids: prepared.ids,
        parent: prepared.parent,
        position: prepared.position,
        nodes: prepared.nodes,
        fingerprint: prepared.fingerprint,
        regions: response.regions,
        warnings: response.warnings ?? [],
        imageSizes: response.imageSizes ?? {},
        cacheId: usesMainThread ? response.cacheId : undefined,
        workerCacheId: usesMainThread ? undefined : response.cacheId,
        cacheRealm: usesMainThread ? 'main' : customTransport ? 'custom' : 'worker',
      }
    },
    async pick(preview, a, b = a) {
      if (disposed) throw new ShapeBuilderCancelledError()
      if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) {
        throw new Error('Invalid Shape Builder pointer coordinates')
      }
      if (!preview.regions.length) return []
      if (preview.cacheRealm === 'main' || (!customTransport && !canUseGeometryWorker())) {
        return shapeBuilderSegmentRegions(preview.regions, a, b, preview.cacheId)
      }
      if (activePickController) {
        activePickController.abort()
      }
      const controller = new AbortController()
      activePickController = controller
      const capturedSequence = sequence
      try {
        if (preview.workerCacheId !== undefined) {
          try {
            const response = await transport(
              { operation: 'shape-builder', mode: 'pick', cacheId: preview.workerCacheId, a, b },
              controller.signal,
            )
            if (disposed || capturedSequence !== sequence || controller.signal.aborted) {
              throw new ShapeBuilderCancelledError()
            }
            return response.hitRegionIds ?? []
          } catch (error) {
            if (error instanceof ShapeBuilderCancelledError) throw error
            if (disposed || capturedSequence !== sequence || controller.signal.aborted) {
              throw new ShapeBuilderCancelledError()
            }
            preview.workerCacheId = undefined
          }
        }
        const response = await transport(
          { operation: 'shape-builder', mode: 'pick', regions: preview.regions, a, b },
          controller.signal,
        )
        if (disposed || capturedSequence !== sequence || controller.signal.aborted) {
          throw new ShapeBuilderCancelledError()
        }
        if (typeof response.cacheId === 'number') {
          preview.workerCacheId = response.cacheId
        }
        return response.hitRegionIds ?? []
      } finally {
        if (activePickController === controller) activePickController = null
      }
    },
    async apply(doc, preview, regionIds, mode) {
      if (disposed) throw new ShapeBuilderCancelledError()
      const { id, controller } = nextTicket()
      const t0 = performance.now()
      const current = inputs(doc, preview.ids)
      if (current.fingerprint !== preview.fingerprint) fail('形状构建预览已过期，请重新打开')
      if (!['merge', 'erase'].includes(mode)) fail('未知形状构建操作')
      const selected = new Set(regionIds)
      if (
        !selected.size ||
        selected.size !== regionIds.length ||
        regionIds.some((rid) => !preview.regions.some((r) => r.id === rid))
      ) {
        fail('请选择有效区域')
      }
      recordStep(t0)
      const response = await transport(
        { operation: 'shape-builder', nodes: current.nodes, mode, regionIds },
        controller.signal,
      )
      if (disposed || id !== sequence || controller.signal.aborted) {
        throw new ShapeBuilderCancelledError()
      }
      if (activeController === controller) activeController = null
      const t1 = performance.now()
      const nextDoc = cloneValue(doc)
      const created = buildReplacements(nextDoc, current, response, regionIds, mode)
      recordStep(t1)
      stats.completedRequests += 1
      return { doc: nextDoc, ids: created }
    },
  }
}

/** Partition container children into flattenable shape leaves vs non-flattenable
 * preserved descendants (locked layers, hidden layers, slices, components/instances).
 * Top-level non-flattenable siblings stay untouched in place and are excluded from `consumed`. */
export function collectFlattenTargets(
  doc: DesignDocument,
  ordered: readonly string[],
  parent: string,
  parents: ReadonlyMap<string, string>,
) {
  const preserved: string[] = []
  const preservedSet = new Set<string>()
  const collectLeaves = (
    id: string,
    into: string[],
    localPreserved: string[],
    localPreservedSet: Set<string>,
    seen: Set<string>,
    insideContainer = false,
    insideBoolean = false,
  ) => {
    if (seen.has(id)) return
    const n = doc.nodes[id]
    if (!n) return
    if (!n.visible || n.locked || n.kind === 'slice' || n.instance || n.component || n.componentSet) {
      // Hidden operands inside a live boolean group dissolve with the boolean
      // on flatten instead of resurrecting as sibling canvas layers (#7010).
      if (insideContainer && !(insideBoolean && !n.visible) && !localPreservedSet.has(id)) {
        localPreservedSet.add(id)
        localPreserved.push(id)
      }
      return
    }
    seen.add(id)
    if ((n.kind === 'group' || n.kind === 'frame' || n.kind === 'section') && n.children.length && !n.booleanOperation) {
      if ((n.kind === 'frame' || n.kind === 'section') && n.fills.some(fill => fill.visible && fill.opacity > 0)) into.push(id)
      n.children.forEach(child => collectLeaves(child, into, localPreserved, localPreservedSet, seen, true, insideBoolean))
      return
    }
    if (n.booleanOperation && n.children.length) {
      n.children.forEach(child => collectLeaves(child, into, localPreserved, localPreservedSet, seen, true, true))
      return
    }
    into.push(id)
  }
  const sources: string[] = []
  const consumed: string[] = []
  for (const id of ordered) {
    const localSources: string[] = []
    const localPreserved: string[] = []
    const localPreservedSet = new Set<string>()
    collectLeaves(id, localSources, localPreserved, localPreservedSet, new Set(), false)
    if (!localSources.length) continue
    consumed.push(id)
    sources.push(...localSources)
    for (const pid of localPreserved) {
      if (!preservedSet.has(pid)) {
        preservedSet.add(pid)
        preserved.push(pid)
      }
    }
  }
  const only = consumed.length === 1 ? doc.nodes[consumed[0]] : undefined
  const operation: NonNullable<DesignNode['booleanOperation']> =
    only?.booleanOperation && only.children.length ? only.booleanOperation : 'union'
  const invParentWorld = doc.nodes[parent] ? inverse(worldMatrix(doc, parent, parents)) : identity()
  const preservedTransforms = new Map(preserved.map(pid => [pid, multiply(invParentWorld, worldMatrix(doc, pid, parents))]))
  return { sources, consumed, preserved, preservedSet, preservedTransforms, operation, only }
}
