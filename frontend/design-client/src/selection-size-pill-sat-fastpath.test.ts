import { expect, test } from 'vitest'
import type { Bounds, Point } from './model'
import {
  avoidSelectionSizePillText,
  selectionSizePillLayout,
  type SelectionSizePillLayout,
  type SelectionSizePillTextAvoidance,
} from './selection-size-label'
import { selectionChromeChipWidth } from './canvas-measurements'

function referencePillChipQuad(layout: SelectionSizePillLayout, chipWidth: number, zoom: number): Point[] {
  const width = chipWidth / zoom
  const top = (layout.offsetY - 13) / zoom, bottom = (layout.offsetY + 5) / zoom
  const [ux, uy, nx, ny] = layout.basis
  return [
    [-width / 2, top], [width / 2, top], [width / 2, bottom], [-width / 2, bottom],
  ].map(([x, y]) => ({ x: layout.anchor.x + ux * x + nx * y, y: layout.anchor.y + uy * x + ny * y }))
}

function referenceQuadIntersectsBounds(quad: readonly Point[], box: Bounds): boolean {
  const corners: Point[] = [
    { x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height },
  ]
  const axes: Point[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }]
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4]
    axes.push({ x: -(b.y - a.y), y: b.x - a.x })
  }
  for (const axis of axes) {
    if (axis.x === 0 && axis.y === 0) continue
    let qMin = Infinity, qMax = -Infinity, rMin = Infinity, rMax = -Infinity
    for (const p of quad) { const v = p.x * axis.x + p.y * axis.y; qMin = Math.min(qMin, v); qMax = Math.max(qMax, v) }
    for (const p of corners) { const v = p.x * axis.x + p.y * axis.y; rMin = Math.min(rMin, v); rMax = Math.max(rMax, v) }
    if (qMax <= rMin || rMax <= qMin) return false
  }
  return true
}

function referenceAvoid(
  layout: SelectionSizePillLayout,
  selectionBox: Bounds,
  avoidance: SelectionSizePillTextAvoidance | undefined,
): SelectionSizePillLayout {
  if (!avoidance || !avoidance.textBounds.length ||
      !(avoidance.zoom > 0) || !Number.isFinite(avoidance.zoom)) return layout
  const chipWidth = selectionChromeChipWidth(avoidance.text, 10) + 12
  const clear = (candidate: SelectionSizePillLayout) =>
    !avoidance.textBounds.some(box => referenceQuadIntersectsBounds(referencePillChipQuad(candidate, chipWidth, avoidance.zoom), box))
  if (clear(layout)) return layout
  const { x, y, width, height } = selectionBox
  const centerX = x + width / 2, centerY = y + height / 2
  const sideAnchorX = (8 + chipWidth / 2) / avoidance.zoom
  const sideAnchorY = centerY - (layout.offsetY - 4) / avoidance.zoom
  const candidates: SelectionSizePillLayout[] = [
    { anchor: { x: centerX, y }, basis: [1, 0, 0, 1], angle: 0, offsetY: -layout.offsetY, placement: 'top' },
    { anchor: { x: x + width + sideAnchorX, y: sideAnchorY }, basis: [1, 0, 0, 1], angle: 0, offsetY: layout.offsetY, placement: 'right' },
    { anchor: { x: x - sideAnchorX, y: sideAnchorY }, basis: [1, 0, 0, 1], angle: 0, offsetY: layout.offsetY, placement: 'left' },
  ]
  for (const candidate of candidates) if (clear(candidate)) return candidate
  return layout
}

test('scalar SAT avoidance matches the previous allocation-based implementation', () => {
  let state = 0x12345678
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
  const range = (min: number, max: number) => min + (max - min) * next()
  for (let caseIndex = 0; caseIndex < 250; caseIndex++) {
    const box: Bounds = { x: range(-400, 400), y: range(-400, 400), width: range(5, 220), height: range(5, 180) }
    const rotated = caseIndex % 3 === 0
    const corners = rotated
      ? [
          { x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
          { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height },
        ].map(({ x, y }) => {
          const angle = range(-Math.PI, Math.PI), c = Math.cos(angle), s = Math.sin(angle)
          return { x: x * c - y * s, y: x * s + y * c }
        })
      : []
    const layout = rotated
      ? selectionSizePillLayout(corners, box)
      : selectionSizePillLayout([], box)
    const textBounds: Bounds[] = Array.from({ length: 1 + Math.floor(next() * 30) }, () => ({
      x: range(-500, 500), y: range(-500, 500), width: range(1, 180), height: range(1, 80),
    }))
    const avoidance: SelectionSizePillTextAvoidance = {
      textBounds,
      zoom: [0.25, 0.5, 1, 2, 4][caseIndex % 5],
      text: `${Math.round(box.width)} × ${Math.round(box.height)}`,
    }
    expect(avoidSelectionSizePillText(layout, box, avoidance)).toEqual(referenceAvoid(layout, box, avoidance))
  }
})
