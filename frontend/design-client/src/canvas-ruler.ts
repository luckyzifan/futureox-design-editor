import type { CanvasCamera, CanvasSize } from './canvas-camera'

export type RulerAxis = 'x' | 'y'
export type RulerTick = { value: number; label: number; at: number }
export type RulerPalette = { border: string; label: string; font: string }

/** Tick positions in CSS pixels for one ruler edge. Pure so the canvas
 * rasterizer and tests share the exact same origin/zoom contract. */
export function rulerTicks(
  axis: RulerAxis,
  view: CanvasCamera,
  size: CanvasSize,
  origin: { x: number; y: number },
  pxPerUnit: number,
): RulerTick[] {
  const targetUnitStep = 80 / (view.zoom * pxPerUnit)
  const baseUnitStep = 10 ** Math.floor(Math.log10(Math.max(1e-6, targetUnitStep)))
  const tickUnitStep = ([1, 2, 5, 10].find(value => value * baseUnitStep >= targetUnitStep) || 10) * baseUnitStep
  const offset = axis === 'x' ? view.x : view.y
  const length = axis === 'x' ? size.width : size.height
  const originPx = axis === 'x' ? origin.x : origin.y
  const minPx = -offset / view.zoom
  const maxPx = (length - offset) / view.zoom
  const minUnits = (minPx - originPx) / pxPerUnit
  const maxUnits = (maxPx - originPx) / pxPerUnit
  const start = Math.floor(minUnits / tickUnitStep)
  const count = Math.min(200, Math.ceil((maxUnits - minUnits) / tickUnitStep) + 2)
  return Array.from({ length: Math.max(0, count) }, (_, index) => {
    const unitValue = (start + index) * tickUnitStep
    const worldPx = originPx + unitValue * pxPerUnit
    return { value: worldPx, label: Number(unitValue.toFixed(4)), at: worldPx * view.zoom + offset }
  })
}

export type RulerSelectionRange = { start: number; end: number; labelStart: string; labelEnd: string }

/** Format a ruler selection-edge coordinate in the active ruler unit. Keep `px`
 * integer-rounded at ordinary zoom while preserving fractional digits for
 * physical units (`in`/`cm`/`mm`/`pt`/`pc`) and high-zoom subpixel views (#6757). */
export function formatRulerRangeLabel(worldPx: number, originPx: number, pxPerUnit: number, zoom = 1): string {
  const value = (worldPx - originPx) / pxPerUnit
  if (!Number.isFinite(value)) return '0'
  const decimals = pxPerUnit > 1 ? (zoom >= 16 ? 4 : 2) : (zoom >= 16 ? 2 : 0)
  const rounded = decimals === 0 ? Math.round(value) : Number(value.toFixed(decimals))
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

/** Paint one ruler's ticks into a Canvas 2D bitmap. The element's CSS size
 * stays fixed; panning only changes pixels, never DOM layout or style. */
export function paintRuler(
  ctx: CanvasRenderingContext2D,
  axis: RulerAxis,
  ticks: readonly RulerTick[],
  length: number,
  thickness: number,
  palette: RulerPalette,
  selectionRange?: RulerSelectionRange | null,
) {
  ctx.clearRect(0, 0, axis === 'x' ? length : thickness, axis === 'x' ? thickness : length)
  if (selectionRange && selectionRange.end >= selectionRange.start) {
    const s = Math.max(0, Math.min(length, selectionRange.start))
    const e = Math.max(0, Math.min(length, selectionRange.end))
    if (e > s) {
      ctx.fillStyle = 'rgba(13, 153, 255, 0.18)'
      if (axis === 'x') ctx.fillRect(s, 0, e - s, thickness)
      else ctx.fillRect(0, s, thickness, e - s)
      ctx.strokeStyle = '#0d99ff'
      ctx.lineWidth = 1
      ctx.beginPath()
      if (axis === 'x') {
        if (selectionRange.start >= 0 && selectionRange.start <= length) { ctx.moveTo(s, 0); ctx.lineTo(s, thickness) }
        if (selectionRange.end >= 0 && selectionRange.end <= length) { ctx.moveTo(e, 0); ctx.lineTo(e, thickness) }
      } else {
        if (selectionRange.start >= 0 && selectionRange.start <= length) { ctx.moveTo(0, s); ctx.lineTo(thickness, s) }
        if (selectionRange.end >= 0 && selectionRange.end <= length) { ctx.moveTo(0, e); ctx.lineTo(thickness, e) }
      }
      ctx.stroke()
    }
  }
  ctx.strokeStyle = palette.border
  ctx.fillStyle = palette.label
  ctx.lineWidth = 1
  ctx.font = palette.font
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  for (const tick of ticks) {
    if (axis === 'x') {
      ctx.beginPath()
      ctx.moveTo(tick.at, thickness - 15)
      ctx.lineTo(tick.at, thickness)
      ctx.stroke()
      ctx.fillText(String(tick.label), tick.at + 2, thickness - 15)
    } else {
      ctx.beginPath()
      ctx.moveTo(3, tick.at)
      ctx.lineTo(thickness, tick.at)
      ctx.stroke()
      ctx.save()
      ctx.translate(thickness - 8, tick.at + 2)
      ctx.rotate(Math.PI / 2)
      ctx.fillText(String(tick.label), 0, -7)
      ctx.restore()
    }
  }
  if (
    selectionRange &&
    selectionRange.end >= selectionRange.start &&
    selectionRange.end >= 0 &&
    selectionRange.start <= length
  ) {
    const showStart = selectionRange.start >= 0 && selectionRange.start <= length
    const minLabelGap = Math.max(28, selectionRange.labelStart.length * 6 + 6)
    const showEnd = selectionRange.end >= 0 && selectionRange.end <= length &&
      (!showStart || selectionRange.end - selectionRange.start > minLabelGap)
    ctx.fillStyle = '#0d99ff'
    ctx.font = palette.font
    if (axis === 'x') {
      if (showStart) ctx.fillText(selectionRange.labelStart, Math.max(2, selectionRange.start + 2), 2)
      if (showEnd) ctx.fillText(selectionRange.labelEnd, Math.max(2, selectionRange.end + 2), 2)
    } else {
      if (showStart) {
        ctx.save()
        ctx.translate(thickness - 8, Math.max(2, selectionRange.start + 2))
        ctx.rotate(Math.PI / 2)
        ctx.fillText(selectionRange.labelStart, 0, -7)
        ctx.restore()
      }
      if (showEnd) {
        ctx.save()
        ctx.translate(thickness - 8, Math.max(2, selectionRange.end + 2))
        ctx.rotate(Math.PI / 2)
        ctx.fillText(selectionRange.labelEnd, 0, -7)
        ctx.restore()
      }
    }
  }
}

export function drawRulerCanvas(
  canvas: HTMLCanvasElement | null,
  axis: RulerAxis,
  ticks: readonly RulerTick[],
  length: number,
  palette: RulerPalette,
  selectionRange?: RulerSelectionRange | null,
) {
  const thickness = 20
  if (!canvas || !Number.isFinite(length) || length <= 0) return
  const ratio = typeof devicePixelRatio === 'number' && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
    ? Math.min(4, devicePixelRatio) : 1
  const width = axis === 'x' ? length : thickness
  const height = axis === 'x' ? thickness : length
  const pixelWidth = Math.max(1, Math.round(width * ratio))
  const pixelHeight = Math.max(1, Math.round(height * ratio))
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight
  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = canvas.getContext('2d')
  } catch {
    return
  }
  if (!ctx) return
  try {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    paintRuler(ctx, axis, ticks, length, thickness, palette, selectionRange)
  } catch {
    // Partial canvas implementations (for example a stub in a headless DOM)
    // have no 2D methods; the ruler chrome remains usable without pixels.
    return
  }
}
