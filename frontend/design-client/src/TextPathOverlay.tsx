import { useMemo } from 'react'
import { matrixString } from './geometry'
import { rotatedResizeCursor } from './rotated-cursor'
import type { DesignNode, Matrix } from './model'
import { sampleTextPathAtDistance } from './typography-advanced'

export function TextPathHandlesSvg({
  node,
  matrix,
  zoom,
  locale,
  onDragStartOffset,
  onDragNormalOffset,
  onFlipDirection,
}: {
  node: DesignNode
  matrix: Matrix
  zoom: number
  locale: 'zh-CN' | 'en'
  onDragStartOffset: (e: React.PointerEvent<SVGElement>) => void
  onDragNormalOffset: (e: React.PointerEvent<SVGElement>) => void
  onFlipDirection: (e: React.MouseEvent<SVGElement>) => void
}) {
  const tp = node.textPath
  const sample = useMemo(() => {
    if (!tp) return null
    return sampleTextPathAtDistance(tp.network, tp.offset, tp.normal, tp.reverse)
  }, [tp])
  if (!tp || !sample) return null

  const en = locale === 'en'
  const { anchor, baselinePoint, endPoint, normalVec, spineD } = sample
  const handleR = 5.5 / zoom
  const diamond = handleR * 1.15
  // Offset the normal handle slightly above the anchor even when normal === 0 so both handles stay independently grabbable
  const normalKnob =
    Math.hypot(baselinePoint.x - anchor.x, baselinePoint.y - anchor.y) < 12 / zoom
      ? { x: anchor.x + normalVec.x * (18 / zoom), y: anchor.y + normalVec.y * (18 / zoom) }
      : baselinePoint
  const flipPos = {
    x: anchor.x - normalVec.x * (18 / zoom),
    y: anchor.y - normalVec.y * (18 / zoom),
  }

  return (
    <g
      data-testid="text-path-handles"
      data-node-id={node.id}
      transform={matrixString(matrix)}
    >
      <path
        data-testid="text-path-spine"
        d={spineD}
        fill="none"
        stroke="#0d99ff"
        strokeWidth={1.25 / zoom}
        strokeDasharray={`${4 / zoom} ${3 / zoom}`}
        opacity={0.85}
        pointerEvents="none"
      />
      <circle
        data-testid="text-path-end-marker"
        cx={endPoint.x}
        cy={endPoint.y}
        r={3 / zoom}
        fill="#ffffff"
        stroke="#0d99ff"
        strokeWidth={1.25 / zoom}
        pointerEvents="none"
      />
      <line
        x1={anchor.x}
        y1={anchor.y}
        x2={normalKnob.x}
        y2={normalKnob.y}
        stroke="#0d99ff"
        strokeWidth={1 / zoom}
        strokeDasharray={`${2 / zoom} ${2 / zoom}`}
        pointerEvents="none"
      />
      <polygon
        data-testid="text-path-start-handle"
        points={`${anchor.x},${anchor.y - diamond} ${anchor.x + diamond},${anchor.y} ${anchor.x},${anchor.y + diamond} ${anchor.x - diamond},${anchor.y}`}
        fill="#0d99ff"
        stroke="#ffffff"
        strokeWidth={1.25 / zoom}
        style={{ cursor: rotatedResizeCursor(1, 0, matrix) }}
        pointerEvents="all"
        onPointerDown={e => {
          e.stopPropagation()
          onDragStartOffset(e)
        }}
      >
        <title>{en ? `Drag along path to change start offset (${Math.round(tp.offset)}px)` : `沿路径拖动调整文字起始偏移 (${Math.round(tp.offset)}px)`}</title>
      </polygon>
      <circle
        data-testid="text-path-normal-handle"
        cx={normalKnob.x}
        cy={normalKnob.y}
        r={handleR * 0.85}
        fill="#ffffff"
        stroke="#0d99ff"
        strokeWidth={1.5 / zoom}
        style={{ cursor: rotatedResizeCursor(0, 1, matrix) }}
        pointerEvents="all"
        onPointerDown={e => {
          e.stopPropagation()
          onDragNormalOffset(e)
        }}
      >
        <title>{en ? `Drag perpendicular to adjust baseline offset (${Math.round(tp.normal)}px)` : `垂直拖动调整路径基线偏移 (${Math.round(tp.normal)}px)`}</title>
      </circle>
      <g
        data-testid="text-path-flip-btn"
        transform={`translate(${flipPos.x} ${flipPos.y})`}
        style={{ cursor: 'pointer' }}
        pointerEvents="all"
        onPointerDown={e => e.stopPropagation()}
        onClick={e => {
          e.stopPropagation()
          onFlipDirection(e)
        }}
      >
        <circle r={7 / zoom} fill="#ffffff" stroke="#0d99ff" strokeWidth={1.25 / zoom} />
        <text
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={8.5 / zoom}
          fill="#0d99ff"
          fontWeight={700}
          pointerEvents="none"
        >
          ⇄
        </text>
        <title>{en ? 'Flip text direction along path' : '翻转路径文字方向'}</title>
      </g>
    </g>
  )
}
