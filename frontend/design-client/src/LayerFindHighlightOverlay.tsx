import { memo, useId, useSyncExternalStore } from 'react'
import { rebaseMatrix } from './canvas-rebase'
import type { Editor } from './engine'
import { apply, inverse, matrixString, worldMatrix } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { selectionMemberCorners } from './selection-outline'
import { layerFindTextSpans } from './layer-find'
import { subscribeLayerFindHighlight, layerFindHighlightSnapshot } from './layer-find-highlight'
import { kernelTextLayout } from './kernel/picking'
import { indexTextGeometry, selectionRects } from './text-edit-geometry'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'

type SceneLookup = { entry(id: string): { matrix: Matrix } | undefined }

const MATCH_FILL = '#ffd43b'
const MATCH_STROKE = '#e6a700'
const CURRENT_FILL = '#ff9f1a'
const CURRENT_STROKE = '#f06a00'
const MAX_TEXT_HIGHLIGHT_LAYERS = 200

type LocalRect = { x: number; y: number; width: number; height: number; pose?: Matrix }
type ClipPlane = { inv: Matrix; width: number; height: number }
type AncestorClip =
  | { clipped: false }
  | { clipped: true; empty: true }
  | { clipped: true; empty: false; key: string; polygon: Point[]; planes: ClipPlane[] }

function clipPolygonByRect(polygon: readonly Point[], invAnc: Matrix, width: number, height: number): Point[] {
  let current: Point[] = [...polygon]
  const planes = [
    (p: Point) => p.x,
    (p: Point) => width - p.x,
    (p: Point) => p.y,
    (p: Point) => height - p.y,
  ]
  for (const distance of planes) {
    const kept: Point[] = []
    for (let i = 0; i < current.length; i += 1) {
      const a = current[i]
      const b = current[(i + 1) % current.length]
      const da = distance(apply(invAnc, a))
      const db = distance(apply(invAnc, b))
      if (da >= 0) kept.push(a)
      if ((da >= 0) !== (db >= 0)) {
        const denom = da - db
        if (Math.abs(denom) > 1e-12) {
          const t = da / denom
          kept.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
        }
      }
    }
    current = kept
    if (current.length < 3) return []
  }
  return current
}

function resolveAncestorClip(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
  scene: SceneLookup,
  cache: Map<string, AncestorClip>,
): AncestorClip {
  const clipAncestors: string[] = []
  const seen = new Set<string>([nodeId])
  for (let current = parents.get(nodeId); current && doc.nodes[current]; current = parents.get(current)) {
    if (seen.has(current)) break
    seen.add(current)
    if (doc.nodes[current]?.clip) clipAncestors.push(current)
  }
  if (!clipAncestors.length) return { clipped: false }
  const key = clipAncestors.join('/')
  const cached = cache.get(key)
  if (cached) return cached
  let polygon: Point[] | undefined
  const planes: ClipPlane[] = []
  for (let i = clipAncestors.length - 1; i >= 0; i -= 1) {
    const ancId = clipAncestors[i]
    const anc = doc.nodes[ancId]
    if (!anc || !(anc.width > 0 && anc.height > 0)) {
      const empty: AncestorClip = { clipped: true, empty: true }
      cache.set(key, empty)
      return empty
    }
    const matrix = scene.entry(ancId)?.matrix ?? worldMatrix(doc, ancId, parents)
    const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
    if (!matrix.every(Number.isFinite) || !Number.isFinite(det) || Math.abs(det) < 1e-12) {
      const empty: AncestorClip = { clipped: true, empty: true }
      cache.set(key, empty)
      return empty
    }
    const inv = inverse(matrix)
    planes.push({ inv, width: anc.width, height: anc.height })
    if (!polygon) {
      polygon = [
        apply(matrix, { x: 0, y: 0 }),
        apply(matrix, { x: anc.width, y: 0 }),
        apply(matrix, { x: anc.width, y: anc.height }),
        apply(matrix, { x: 0, y: anc.height }),
      ]
    } else {
      polygon = clipPolygonByRect(polygon, inv, anc.width, anc.height)
    }
    if (polygon.length < 3) {
      const empty: AncestorClip = { clipped: true, empty: true }
      cache.set(key, empty)
      return empty
    }
  }
  const resolved: AncestorClip = polygon && polygon.length >= 3
    ? { clipped: true, empty: false, key, polygon, planes }
    : { clipped: true, empty: true }
  cache.set(key, resolved)
  return resolved
}

/** Approximate horizontal span boxes when the kernel font layout is absent
 * (jsdom/headless before fonts load). The layer box still marks the match. */
function fallbackSpanRects(node: DesignNode): LocalRect[] {
  const width = Math.max(0, node.width), height = Math.max(0, node.height)
  if (!(width > 0 && height > 0)) return []
  return [{ x: 0, y: 0, width, height }]
}

function spanRects(node: DesignNode, start: number, end: number): LocalRect[] {
  if (node.kind !== 'text' || !node.text) return []
  try {
    const layout = kernelTextLayout(node)
    if (!layout) return fallbackSpanRects(node)
    const geometry = indexTextGeometry(layout, !!node.textPath)
    const boxes = selectionRects(layout.glyphs, [start, end], offset => {
      const line = geometry.line(offset)
      return node.textPath || !line ? { flat: { y: 0 }, height: node.fontSize || 12 } : { flat: { y: line.y }, height: line.height }
    })
    const rects = boxes.filter(box => Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.width) && Number.isFinite(box.height) && box.width > 0 && box.height > 0)
    return rects.length ? rects : fallbackSpanRects(node)
  } catch {
    return fallbackSpanRects(node)
  }
}

/** Figma-layout find highlights: yellow boxes and text-fragment highlights for
 * every matching layer on the page (clipped to any `clip: true` ancestors) and
 * an orange emphasis on the active current match. */
export const LayerFindHighlightOverlay = memo(function LayerFindHighlightOverlay({ editor, doc, pageId, scene, zoom, origin }: {
  editor: Editor
  doc: DesignDocument
  pageId: string
  scene: SceneLookup
  zoom: number
  origin?: { x: number; y: number }
}) {
  const clipIdPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const highlight = useSyncExternalStore(
    listener => subscribeLayerFindHighlight(editor, listener),
    () => layerFindHighlightSnapshot(editor),
  )
  if (!highlight || highlight.pageId !== pageId || !highlight.query) return null
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const currentId = highlight.current?.pageId === pageId ? highlight.current.id : undefined
  const visibleResults = highlight.results.filter(result => result.pageId === pageId && doc.nodes[result.id])
  const parents = editor.parentMap(doc)
  const clipCache = new Map<string, AncestorClip>()
  const clipIds = new Map<string, string>()
  const clipDefs: Array<{ id: string; points: string }> = []
  const registerClip = (clip: AncestorClip): string | undefined => {
    if (!clip.clipped || clip.empty) return undefined
    let clipId = clipIds.get(clip.key)
    if (!clipId) {
      clipId = `lf-clip-${clipIdPrefix}-${clipDefs.length}`
      clipIds.set(clip.key, clipId)
      clipDefs.push({
        id: clipId,
        points: clip.polygon.map(point => `${point.x - ox},${point.y - oy}`).join(' '),
      })
    }
    return `url(#${clipId})`
  }

  const layerBoxes = visibleResults.map(result => {
    const entry = scene.entry(result.id)
    const rawCorners = entry && selectionMemberCorners(doc, result.id, entry.matrix)
    if (!rawCorners?.length) return null
    const clip = resolveAncestorClip(doc, result.id, parents, scene, clipCache)
    if (clip.clipped && clip.empty) return null
    let corners: Point[] = rawCorners
    if (clip.clipped) {
      for (const plane of clip.planes) {
        corners = clipPolygonByRect(corners, plane.inv, plane.width, plane.height)
        if (corners.length < 3) return null
      }
    }
    const clipUrl = registerClip(clip)
    const current = result.id === currentId
    return <polygon key={`box-${result.id}`}
      className="layer-find-highlight layer-find-layer-highlight"
      data-testid="layer-find-highlight"
      data-find-highlight={current ? 'current' : 'match'}
      data-find-id={result.id}
      data-node-id={result.id}
      clipPath={clipUrl}
      points={corners.map(point => `${point.x - ox},${point.y - oy}`).join(' ')}
      fill={current ? CURRENT_FILL : MATCH_FILL}
      fillOpacity={current ? 0.08 : 0.12}
      stroke={current ? CURRENT_STROKE : MATCH_STROKE}
      strokeWidth={current ? 2 : 1.5}
      vectorEffect="non-scaling-stroke"
      strokeDasharray={current ? undefined : `${4 / Math.max(zoom, 0.01)} ${3 / Math.max(zoom, 0.01)}`}
    />
  })

  const textResults: typeof visibleResults = []
  let hasCurrentText = false
  for (const result of visibleResults) {
    const candidate = doc.nodes[result.id]
    if (candidate?.kind !== 'text' || !candidate.text) continue
    if (textResults.length < MAX_TEXT_HIGHLIGHT_LAYERS) {
      textResults.push(result)
      if (result.id === currentId) hasCurrentText = true
    } else if (result.id === currentId && !hasCurrentText) {
      textResults[textResults.length - 1] = result
      hasCurrentText = true
    }
  }

  const currentSpan = highlight.currentSpan
  const textHighlights = textResults.map(result => {
    const node = doc.nodes[result.id]
    if (!node || node.kind !== 'text' || !node.text) return null
    const spans = layerFindTextSpans(node.text, highlight.query, highlight.matchCase, highlight.wholeWords, highlight.useRegex)
    if (!spans.length) return null
    const entry = scene.entry(result.id)
    if (!entry) return null
    const clip = resolveAncestorClip(doc, result.id, parents, scene, clipCache)
    if (clip.clipped && clip.empty) return null
    const clipUrl = registerClip(clip)
    const isCurrentNode = result.id === currentId
    const currentSpanIndex = isCurrentNode && currentSpan
      ? spans.findIndex(span => span[0] === currentSpan[0] && span[1] === currentSpan[1])
      : -1
    const local = selectionLocalBounds(doc, result.id)
    const transform = matrixString(rebaseMatrix(entry.matrix, ox, oy))
    const group = <g key={`text-${result.id}`} data-testid="layer-find-text-highlights" data-node-id={result.id} transform={transform}>
      {spans.map(([start, end], index) => {
        const current = isCurrentNode && index === (currentSpanIndex >= 0 ? currentSpanIndex : 0)
        const rects = spanRects(node, start, end).map(rect => ({ ...rect, x: rect.x + local.x, y: rect.y + local.y }))
        if (!rects.length) return null
        return <g key={`span-${start}-${end}`} className="layer-find-text-highlight" data-find-text-highlight={current ? 'current' : 'match'} data-find-span={`${start}:${end}`}>
          {rects.map((rect, rectIndex) =>
            <rect key={rectIndex} className="layer-find-text-range" x={rect.x} y={rect.y} width={rect.width} height={rect.height}
              transform={rect.pose ? matrixString(rect.pose) : undefined}
              data-testid={current ? 'layer-find-current-text' : 'layer-find-match-text'}
              fill={current ? CURRENT_FILL : MATCH_FILL}
              fillOpacity={current ? 0.42 : 0.24}
              stroke={current ? CURRENT_STROKE : undefined}
              strokeWidth={current ? 1 : 0}
              vectorEffect="non-scaling-stroke"
            />)}
        </g>
      })}
    </g>
    return clipUrl ? <g key={`text-clip-${result.id}`} clipPath={clipUrl}>{group}</g> : group
  })

  return <g className="layer-find-highlights" data-testid="layer-find-highlights" data-find-highlight-page={pageId} pointerEvents="none">
    {clipDefs.length > 0 && <defs>
      {clipDefs.map(def => <clipPath key={def.id} id={def.id}><polygon points={def.points} /></clipPath>)}
    </defs>}
    {layerBoxes}
    {textHighlights}
  </g>
})
