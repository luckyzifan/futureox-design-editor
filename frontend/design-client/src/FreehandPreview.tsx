import { memo, useImperativeHandle, useLayoutEffect, useState, type Ref } from 'react'
import { rebaseMatrix } from './canvas-rebase'
import { liveStretchOutline } from './freehand-stretch-preview'
import { matrixString, worldMatrix } from './geometry'
import { SvgShapeSurface } from './Renderer'
import type { DesignDocument, DesignNode } from './model'

export type FreehandPreviewHandle = {
  draw(node: DesignNode | null): void
  commit(node: DesignNode): void
}

// Keep the lightweight outline through the handoff. If a committed node
// changes before the backing catches up, its actual style takes precedence.
const InkShape = memo(function InkShape({ node, zoom }: { node: DesignNode; zoom?: number }) {
  const outline = zoom && liveStretchOutline(node, zoom)
  return outline && node.fills[0]
    ? <path d={outline} fill={node.fills[0].color} fillRule="nonzero" data-freehand-stretch="true" />
    : <SvgShapeSurface n={node} />
})

/** A pointer sample updates one SVG shape without invalidating the page.
 * Keep each finished stroke until a frame containing that stroke arrives.
 * More than one stroke may finish before the first frame is ready. */
export function FreehandPreview({ ref, document, presented, zoom, origin }: {
  ref: Ref<FreehandPreviewHandle>
  zoom: number
  document: DesignDocument
  presented?: DesignDocument
  origin?: { x: number; y: number }
}) {
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const [draft, draw] = useState<DesignNode | null>(null)
  const [pending, setPending] = useState<DesignNode[]>([])
  useImperativeHandle(ref, () => ({
    draw,
    commit(node) {
      draw(null)
      setPending(strokes => [...strokes, node])
    },
  }), [])

  useLayoutEffect(() => {
    if (!pending.length) return
    const remaining = pending.filter(({ id }) => document.nodes[id] && !presented?.nodes[id])
    if (remaining.length !== pending.length) setPending(remaining)
  }, [pending, document, presented])

  if (!draft && !pending.length) return null
  return <g aria-hidden="true" pointerEvents="none" data-testid="freehand-wet-ink">
    {pending.map(stroke => {
      const { id } = stroke
      const node = document.nodes[id]
      if (!node?.visible || presented?.nodes[id]) return null
      return <g key={id} transform={matrixString(rebaseMatrix(worldMatrix(document, id), ox, oy))} opacity={node.opacity}>
        <InkShape node={node} zoom={node === stroke ? zoom : undefined} />
      </g>
    })}
    {draft && <g key={draft.id} transform={matrixString(rebaseMatrix(draft.transform, ox, oy))} opacity={draft.opacity}>
      <InkShape node={draft} zoom={zoom} />
    </g>}
  </g>
}
