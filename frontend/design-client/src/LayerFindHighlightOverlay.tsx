import { memo, useSyncExternalStore } from 'react'
import { rebaseMatrix } from './canvas-rebase'
import type { Editor } from './engine'
import { matrixString } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { selectionMemberCorners } from './selection-outline'
import { layerFindTextSpans } from './layer-find'
import { subscribeLayerFindHighlight, layerFindHighlightSnapshot } from './layer-find-highlight'
import { kernelTextLayout } from './kernel/picking'
import { indexTextGeometry, selectionRects } from './text-edit-geometry'
import type { DesignDocument, DesignNode, Matrix } from './model'

type SceneLookup = { entry(id: string): { matrix: Matrix } | undefined }

const MATCH_FILL = '#ffd43b'
const MATCH_STROKE = '#e6a700'
const CURRENT_FILL = '#ff9f1a'
const CURRENT_STROKE = '#f06a00'

type LocalRect = { x: number; y: number; width: number; height: number; pose?: Matrix }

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

/** Figma-layout find highlights: yellow boxes for every matching layer on the
 * page and an orange text-fragment overlay on the current hit. */
export const LayerFindHighlightOverlay = memo(function LayerFindHighlightOverlay({ editor, doc, pageId, scene, zoom, origin }: {
  editor: Editor
  doc: DesignDocument
  pageId: string
  scene: SceneLookup
  zoom: number
  origin?: { x: number; y: number }
}) {
  const highlight = useSyncExternalStore(
    listener => subscribeLayerFindHighlight(editor, listener),
    () => layerFindHighlightSnapshot(editor),
  )
  if (!highlight || highlight.pageId !== pageId || !highlight.query) return null
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const currentId = highlight.current?.pageId === pageId ? highlight.current.id : undefined
  const visibleResults = highlight.results.filter(result => result.pageId === pageId && doc.nodes[result.id])
  const currentNode = currentId ? doc.nodes[currentId] : undefined
  const spans = currentNode?.kind === 'text'
    ? layerFindTextSpans(currentNode.text, highlight.query, highlight.matchCase, highlight.wholeWords, highlight.useRegex)
    : []
  const currentSpan = highlight.currentSpan
  const currentSpanIndex = currentSpan
    ? spans.findIndex(span => span[0] === currentSpan[0] && span[1] === currentSpan[1])
    : -1
  return <g className="layer-find-highlights" data-testid="layer-find-highlights" data-find-highlight-page={pageId} pointerEvents="none">
    {visibleResults.map(result => {
      const entry = scene.entry(result.id)
      const corners = entry && selectionMemberCorners(doc, result.id, entry.matrix)
      if (!corners?.length) return null
      const current = result.id === currentId
      return <polygon key={`box-${result.id}`}
        className="layer-find-highlight layer-find-layer-highlight"
        data-testid="layer-find-highlight"
        data-find-highlight={current ? 'current' : 'match'}
        data-find-id={result.id}
        data-node-id={result.id}
        points={corners.map(point => `${point.x - ox},${point.y - oy}`).join(' ')}
        fill={current ? CURRENT_FILL : MATCH_FILL}
        fillOpacity={current ? 0.08 : 0.12}
        stroke={current ? CURRENT_STROKE : MATCH_STROKE}
        strokeWidth={current ? 2 : 1.5}
        vectorEffect="non-scaling-stroke"
        strokeDasharray={current ? undefined : `${4 / Math.max(zoom, 0.01)} ${3 / Math.max(zoom, 0.01)}`}
      />
    })}
    {currentNode?.kind === 'text' && currentNode.text && spans.length > 0 && (() => {
      const nodeId = currentId
      if (!nodeId) return null
      const entry = scene.entry(nodeId)
      if (!entry) return null
      const local = selectionLocalBounds(doc, nodeId)
      const transform = matrixString(rebaseMatrix(entry.matrix, ox, oy))
      return <g data-testid="layer-find-text-highlights" data-node-id={currentId} transform={transform}>
        {spans.map(([start, end], index) => {
          const current = index === (currentSpanIndex >= 0 ? currentSpanIndex : 0)
          const rects = spanRects(currentNode, start, end).map(rect => ({ ...rect, x: rect.x + local.x, y: rect.y + local.y }))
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
    })()}
  </g>
})
