import { useImperativeHandle, useLayoutEffect, useMemo, useState, type Ref } from 'react'
import { liveStretchOutline } from './freehand-stretch-preview'
import { matrixString, worldMatrix } from './geometry'
import { SvgShapeSurface } from './Renderer'
import type { DesignDocument, DesignNode } from './model'

export type FreehandPreviewHandle = {
  draw(node: DesignNode | null): void
  commit(id: string): void
}

/** A pointer sample updates one SVG shape without invalidating the page.
 * Keep each finished stroke until a frame containing that stroke arrives.
 * More than one stroke may finish before the first frame is ready. */
export function FreehandPreview({ ref, document, presented, zoom }: {
  ref: Ref<FreehandPreviewHandle>
  zoom: number
  document: DesignDocument
  presented?: DesignDocument
}) {
  const [draft, draw] = useState<DesignNode | null>(null)
  const [pending, setPending] = useState<string[]>([])
  useImperativeHandle(ref, () => ({
    draw,
    commit(id) {
      draw(null)
      setPending(ids => [...ids, id])
    },
  }), [])

  useLayoutEffect(() => {
    if (!pending.length) return
    const remaining = pending.filter(id => document.nodes[id] && !presented?.nodes[id])
    if (remaining.length !== pending.length) setPending(remaining)
  }, [pending, document, presented])

  const stretch = useMemo(() => draft && liveStretchOutline(draft, zoom), [draft, zoom])
  if (!draft && !pending.length) return null
  return <g aria-hidden="true" pointerEvents="none" data-testid="freehand-wet-ink">
    {pending.map(id => {
      const node = document.nodes[id]
      if (!node?.visible || presented?.nodes[id]) return null
      // The staged outline is already a vector shape. Rebuilding the certified
      // kernel outline here would expand the full curved brush synchronously
      // on pointer-up while the exact frame is still being prepared. Keep the
      // same bounded sampler as the live draft until that frame arrives.
      const outline = liveStretchOutline(node, zoom)
      return <g key={id} transform={matrixString(worldMatrix(document, id))} opacity={node.opacity}>
        {outline
          ? <path d={outline} fill={node.fills[0]?.color} fillRule="nonzero" data-freehand-stretch="true" />
          : <SvgShapeSurface n={node} />}
      </g>
    })}
    {draft && <g key={draft.id} transform={matrixString(draft.transform)} opacity={draft.opacity}>
      {stretch ? <path d={stretch} fill={draft.fills[0]?.color} fillRule="nonzero" data-freehand-stretch="true" /> : <SvgShapeSurface n={draft} />}
    </g>}
  </g>
}
