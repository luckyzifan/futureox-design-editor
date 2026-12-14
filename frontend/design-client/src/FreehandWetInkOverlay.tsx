import React from 'react'
import { matrixString, networkD } from './geometry'
import { kernelStrokePaths, kernelSvgPaths } from './kernel/picking'
import type { DesignNode } from './model'

/** Lightweight top-layer wet-ink preview for active freehand strokes.
 * Renders only the single in-progress stroke over the frozen compositor frame
 * so 1,500+ node pages stay at display refresh rate without cloning or
 * re-submitting the full document on every requestAnimationFrame (#3079). */
export const FreehandWetInkOverlay = React.memo(function FreehandWetInkOverlay({
  node,
}: {
  node: DesignNode
}) {
  const opacity = node.opacity < 1 ? node.opacity : undefined
  if (node.kind === 'ellipse') {
    const fill = node.fills.find(p => p.visible)
    return (
      <g
        data-testid="freehand-wet-ink"
        data-node-id={node.id}
        transform={matrixString(node.transform)}
        opacity={opacity}
        pointerEvents="none"
      >
        {fill && (
          <ellipse
            cx={node.width / 2}
            cy={node.height / 2}
            rx={Math.max(node.width, 0.01) / 2}
            ry={Math.max(node.height, 0.01) / 2}
            fill={fill.color}
            fillOpacity={fill.opacity < 1 ? fill.opacity : undefined}
          />
        )}
      </g>
    )
  }

  const visibleFills = node.fills.filter(p => p.visible)
  const visibleStrokes = node.strokes.filter(s => s.visible && s.paint.visible)

  // Render live vectorBrush wet ink directly from the fitted spline instead of
  // invoking synchronous WASM stretch/scatter outline tessellation on every rAF
  // frame (#3079). Exact vectorBrush rendering commits once on pointerup.
  if (node.vectorBrush) {
    const fillPaint = visibleFills[0]
    const brushColor = fillPaint?.color || node.strokes[0]?.paint.color || '#000000'
    const brushFillOpacity = fillPaint && fillPaint.opacity < 1 ? fillPaint.opacity : undefined
    const d = node.network ? networkD(node.network) : ''
    if (!d) return null
    return (
      <g
        data-testid="freehand-wet-ink"
        data-node-id={node.id}
        transform={matrixString(node.transform)}
        opacity={opacity}
        pointerEvents="none"
      >
        <path
          d={d}
          fill="none"
          stroke={brushColor}
          strokeOpacity={brushFillOpacity}
          strokeWidth={Math.max(0.5, node.vectorBrush.width || node.strokes[0]?.width || 1)}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    )
  }

  const paths = (() => {
    try {
      return kernelSvgPaths(node)
    } catch {
      return null
    }
  })()

  const hasProfileStroke = visibleStrokes.some(s => !!s.widthProfile?.length)
  const expandedStrokes = hasProfileStroke
    ? (() => {
        try {
          return kernelStrokePaths(node)
        } catch {
          return null
        }
      })()
    : null
  const rawD = node.network ? networkD(node.network) : ''
  const fillD = paths?.fill || rawD
  const strokeD = paths?.stroke || rawD
  const fillRule = node.network?.fillRule || 'nonzero'

  return (
    <g
      data-testid="freehand-wet-ink"
      data-node-id={node.id}
      transform={matrixString(node.transform)}
      opacity={opacity}
      pointerEvents="none"
    >
      {fillD &&
        visibleFills.map(p => (
          <path
            key={p.id}
            d={fillD}
            fill={p.color}
            fillOpacity={p.opacity < 1 ? p.opacity : undefined}
            fillRule={fillRule}
          />
        ))}
      {visibleStrokes.map(s => {
        const outlined = s.widthProfile?.length ? expandedStrokes?.[node.strokes.indexOf(s)] : undefined
        if (outlined) {
          return (
            <path
              key={s.id}
              d={outlined}
              fill={s.paint.color}
              fillOpacity={s.paint.opacity < 1 ? s.paint.opacity : undefined}
              fillRule="nonzero"
            />
          )
        }
        if (!strokeD) return null
        return (
          <path
            key={s.id}
            d={strokeD}
            fill="none"
            stroke={s.paint.color}
            strokeOpacity={s.paint.opacity < 1 ? s.paint.opacity : undefined}
            strokeWidth={s.width}
            strokeLinecap={s.cap}
            strokeLinejoin={s.join}
          />
        )
      })}
    </g>
  )
})
