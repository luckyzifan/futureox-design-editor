import { useMemo, type KeyboardEvent, type PointerEvent, type SyntheticEvent } from 'react'
import { matrixString } from './geometry'
import { isCompositionKey } from './modal-keyboard'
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
  onNudgeStartOffset,
  onNudgeNormalOffset,
}: {
  node: DesignNode
  matrix: Matrix
  zoom: number
  locale: 'zh-CN' | 'en'
  onDragStartOffset: (e: PointerEvent<SVGElement>) => void
  onDragNormalOffset: (e: PointerEvent<SVGElement>) => void
  onFlipDirection: (e: SyntheticEvent<SVGElement>) => void
  onNudgeStartOffset?: (delta: number) => void
  onNudgeNormalOffset?: (delta: number) => void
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

  const startTitle = en ? `Drag along path to change start offset (${Math.round(tp.offset)}px)` : `沿路径拖动调整文字起始偏移 (${Math.round(tp.offset)}px)`
  const normalTitle = en ? `Drag perpendicular to adjust baseline offset (${Math.round(tp.normal)}px)` : `垂直拖动调整路径基线偏移 (${Math.round(tp.normal)}px)`
  const flipTitle = en ? 'Flip text direction along path' : '翻转路径文字方向'

  const handleNudgeKeyDown = (
    e: KeyboardEvent<SVGElement>,
    onNudge: ((delta: number) => void) | undefined,
    positiveKeys: readonly string[],
    negativeKeys: readonly string[],
  ) => {
    if (e.defaultPrevented || isCompositionKey(e.nativeEvent) || e.metaKey || e.ctrlKey || e.altKey) return
    const step = e.shiftKey ? 10 : 1
    let delta = 0
    if (positiveKeys.includes(e.key)) delta = step
    else if (negativeKeys.includes(e.key)) delta = -step
    if (!delta) return
    e.preventDefault()
    e.stopPropagation()
    onNudge?.(delta)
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
        role="button"
        tabIndex={0}
        aria-label={startTitle}
        points={`${anchor.x},${anchor.y - diamond} ${anchor.x + diamond},${anchor.y} ${anchor.x},${anchor.y + diamond} ${anchor.x - diamond},${anchor.y}`}
        fill="#0d99ff"
        stroke="#ffffff"
        strokeWidth={1.25 / zoom}
        style={{ cursor: rotatedResizeCursor(1, 0, matrix) }}
        pointerEvents="all"
        onPointerDown={e => {
          if (e.isPrimary === false || e.button !== 0) return
          e.stopPropagation()
          onDragStartOffset(e)
        }}
        onKeyDown={e => handleNudgeKeyDown(e, onNudgeStartOffset, ['ArrowRight', 'ArrowDown'], ['ArrowLeft', 'ArrowUp'])}
      >
        <title>{startTitle}</title>
      </polygon>
      <circle
        data-testid="text-path-normal-handle"
        role="button"
        tabIndex={0}
        aria-label={normalTitle}
        cx={normalKnob.x}
        cy={normalKnob.y}
        r={handleR * 0.85}
        fill="#ffffff"
        stroke="#0d99ff"
        strokeWidth={1.5 / zoom}
        style={{ cursor: rotatedResizeCursor(0, 1, matrix) }}
        pointerEvents="all"
        onPointerDown={e => {
          if (e.isPrimary === false || e.button !== 0) return
          e.stopPropagation()
          onDragNormalOffset(e)
        }}
        onKeyDown={e => handleNudgeKeyDown(e, onNudgeNormalOffset, ['ArrowUp', 'ArrowRight'], ['ArrowDown', 'ArrowLeft'])}
      >
        <title>{normalTitle}</title>
      </circle>
      <g
        data-testid="text-path-flip-btn"
        role="button"
        tabIndex={0}
        aria-label={flipTitle}
        transform={`translate(${flipPos.x} ${flipPos.y})`}
        style={{ cursor: 'pointer' }}
        pointerEvents="all"
        onPointerDown={e => {
          if (e.isPrimary === false || e.button !== 0) return
          e.stopPropagation()
        }}
        onClick={e => {
          e.stopPropagation()
          onFlipDirection(e)
        }}
        onKeyDown={e => {
          if (e.defaultPrevented || isCompositionKey(e.nativeEvent) || e.metaKey || e.ctrlKey || e.altKey) return
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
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
        <title>{flipTitle}</title>
      </g>
    </g>
  )
}
