import { expect, test } from 'vitest'
import {
  beginArcDrag,
  cornerRadiusAfterDrag,
  dragEllipseArc,
  ellipseArcClosed,
  ellipseArcInnerRadius,
  ellipseHandleHit,
  ellipseHandlePoints,
  rectangleCornerIndices,
  shapeParameterCaption,
  showEllipseHandles,
  showPolygonStarHandles,
} from './shape-control-handles'

const full = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0 }

test('a closed ellipse keeps a single sweep point on the right edge', () => {
  expect(ellipseArcClosed(undefined)).toBe(true)
  expect(ellipseArcClosed(full)).toBe(true)
  expect(ellipseArcClosed({ sweepAngle: -Math.PI * 2, innerRadius: 0 })).toBe(true)
  expect(ellipseArcClosed({ ...full, innerRadius: 0.4 })).toBe(false)
  expect(ellipseArcClosed({ ...full, sweepAngle: Math.PI })).toBe(false)
  const handles = ellipseHandlePoints(160, 100, full, true)
  expect(handles.map(handle => handle.field)).toEqual(['arcSweep'])
  // 75% of the right radius: inside the fill and 20 units clear of the
  // x = width resize edge at zoom 1.
  expect(handles[0].point.x).toBeCloseTo(140, 6)
  expect(handles[0].point.y).toBeCloseTo(50, 6)
  expect(showEllipseHandles(true, false, false)).toBe(false)
  expect(showEllipseHandles(true, true, false)).toBe(true)
  expect(showEllipseHandles(true, false, true)).toBe(true)
})

test('#3104 the closed sweep hit target sits inboard and leaves the resize edge to its own control', () => {
  expect(ellipseHandleHit(160, 100, full, true, { x: 140, y: 50 }, 11)).toBe(true)
  expect(ellipseHandleHit(160, 100, full, true, { x: 160, y: 50 }, 11)).toBe(false)
})

test('an opened arc separates start, sweep, and inner points', () => {
  const arc = { startAngle: 0, sweepAngle: Math.PI * 2 - 0.05, innerRadius: 0 }
  const handles = ellipseHandlePoints(160, 100, arc, false, 14)
  expect(handles.map(handle => handle.field)).toEqual(['arcStart', 'arcSweep', 'arcInner'])
  const [start, sweep, inner] = handles.map(handle => handle.point)
  for (const [a, b] of [[start, sweep], [start, inner], [sweep, inner]] as const)
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(14)
  expect(showEllipseHandles(false, false, false)).toBe(true)
})

test('a full ring does not stack start and sweep on the same point', () => {
  const arc = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0.45 }
  const handles = ellipseHandlePoints(120, 120, arc, false, 14)
  const [start, sweep] = handles
  expect(Math.hypot(start.point.x - sweep.point.x, start.point.y - sweep.point.y)).toBeGreaterThanOrEqual(14)
  expect(handles[2].point.x).toBeLessThan(60)
})

test('equal Figma corners appear only while hovered or dragged', () => {
  expect(rectangleCornerIndices('figma', [0, 0, 0, 0], false, false)).toEqual([])
  expect(rectangleCornerIndices('figma', [8, 8, 8, 8], true, false)).toEqual([0, 1, 2, 3])
  expect(rectangleCornerIndices('figma', [8, 8, 8, 8], false, true)).toEqual([0, 1, 2, 3])
  expect(rectangleCornerIndices('figma', [8, 0, 0, 0], false, false)).toEqual([0, 1, 2, 3])
  expect(rectangleCornerIndices('sketch', [0, 0, 0, 0], false, false)).toEqual([0, 1, 2, 3])
  expect(showPolygonStarHandles(false, false)).toBe(false)
  expect(showPolygonStarHandles(true, false)).toBe(true)
})

test('drag captions use the live count, ratio, radius, and arc values', () => {
  const star = { points: 5, innerRadius: (3 - Math.sqrt(5)) / 2, cornerRadius: 8 }
  expect(shapeParameterCaption('points', star, undefined, 'en')).toBe('Count: 5')
  expect(shapeParameterCaption('innerRadius', star, undefined, 'en')).toBe('Ratio: 38.2%')
  expect(shapeParameterCaption('cornerRadius', star, undefined, 'en')).toBe('Radius: 8')
  expect(shapeParameterCaption('rectangleCorner', { radii: [12, 4, 4, 4] }, 0, 'zh-CN')).toBe('圆角 12')
  expect(shapeParameterCaption('arcSweep', { arc: { startAngle: 0, sweepAngle: Math.PI * 1.5, innerRadius: 0.4 } }, undefined, 'en')).toBe('Sweep: 270°')
  expect(shapeParameterCaption('arcInner', { arc: { startAngle: 0, sweepAngle: Math.PI, innerRadius: 0.4 } }, undefined, 'zh-CN')).toBe('内径 40%')
  expect(shapeParameterCaption('gradientAngle', star, undefined, 'en')).toBeNull()
})

function onEllipse(width: number, height: number, degrees: number, radius = 1) {
  const angle = degrees * Math.PI / 180
  return { x: width / 2 + Math.cos(angle) * width / 2 * radius, y: height / 2 + Math.sin(angle) * height / 2 * radius }
}

test('#2619 a downward polygon-corner drag grows the radius instead of sticking at zero', () => {
  expect(cornerRadiusAfterDrag(8, 10, 100)).toBe(18)
  expect(cornerRadiusAfterDrag(8, -20, 100)).toBe(0)
  expect(cornerRadiusAfterDrag(8, Number.NaN, 100)).toBe(8)
})

test('#2619 closed ellipse sweep opens clockwise and crosses 180° without folding back', () => {
  const width = 200, height = 100
  const full = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0 }
  let state = beginArcDrag(full, width, height, onEllipse(width, height, 0))
  state = dragEllipseArc(state, width, height, onEllipse(width, height, 10), 'arcSweep', false)
  expect(state.arc.sweepAngle).toBeCloseTo(-(Math.PI * 2 - 10 * Math.PI / 180), 8)
  state = dragEllipseArc(state, width, height, onEllipse(width, height, 179), 'arcSweep', false)
  expect(state.arc.sweepAngle).toBeCloseTo(-(Math.PI * 2 - 179 * Math.PI / 180), 8)
  state = dragEllipseArc(state, width, height, onEllipse(width, height, 181), 'arcSweep', false)
  expect(state.arc.sweepAngle).toBeCloseTo(-(Math.PI * 2 - 181 * Math.PI / 180), 8)
  let counter = beginArcDrag(full, width, height, onEllipse(width, height, 0))
  counter = dragEllipseArc(counter, width, height, onEllipse(width, height, -90), 'arcSweep', false)
  counter = dragEllipseArc(counter, width, height, onEllipse(width, height, -181), 'arcSweep', false)
  expect(counter.arc.sweepAngle).toBeCloseTo(Math.PI * 2 - 181 * Math.PI / 180, 8)
  expect(counter.arc.sweepAngle).toBeGreaterThan(0)
})

test('#2619 an open arc keeps its sweep while crossing the atan2 fold', () => {
  const width = 200, height = 100
  const initial = { startAngle: 0, sweepAngle: Math.PI * 1.5, innerRadius: 0 }
  let state = beginArcDrag(initial, width, height, onEllipse(width, height, 170))
  state = dragEllipseArc(state, width, height, onEllipse(width, height, 190), 'arcSweep', false)
  expect(state.arc.sweepAngle).toBeCloseTo(Math.PI * 1.5 + 20 * Math.PI / 180, 6)
})

test('#4492 holding Shift accumulates small ellipse arc drag steps instead of freezing at zero', () => {
  const width = 200, height = 100
  const closed = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0 }
  let state = beginArcDrag(closed, width, height, onEllipse(width, height, 0))
  for (let degrees = 3; degrees <= 30; degrees += 3)
    state = dragEllipseArc(state, width, height, onEllipse(width, height, degrees), 'arcSweep', true)
  expect(state.accumulated).toBeCloseTo(Math.PI / 6, 8)
  expect(state.arc.sweepAngle).toBeCloseTo(-(Math.PI * 2 - Math.PI / 6), 8)
  let start = beginArcDrag({ startAngle: 0, sweepAngle: Math.PI, innerRadius: 0 }, width, height, onEllipse(width, height, 0))
  for (let degrees = 3; degrees <= 30; degrees += 3)
    start = dragEllipseArc(start, width, height, onEllipse(width, height, degrees), 'arcStart', true)
  expect(start.arc.startAngle).toBeCloseTo(Math.PI / 6, 8)
  expect(start.arc.sweepAngle).toBe(Math.PI)
})

test('#4492 the inner arc handle reaches both edges and stays clamped through the center', () => {
  const width = 200, height = 100
  const arc = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0 }
  expect(ellipseArcInnerRadius(width, height, arc, onEllipse(width, height, 180, 1))).toBeCloseTo(1, 10)
  expect(ellipseArcInnerRadius(width, height, arc, onEllipse(width, height, 180, 0.85))).toBeCloseTo(0.85, 10)
  // The selected midpoint ray for a full ring is 180°.
  expect(ellipseArcInnerRadius(width, height, arc, { x: width / 2, y: height / 2 })).toBe(0)
  expect(ellipseArcInnerRadius(width, height, arc, onEllipse(width, height, 0, 0.7))).toBe(0)
  const open = { startAngle: 0, sweepAngle: Math.PI / 2, innerRadius: 0.2 }
  const midAngle = open.startAngle + open.sweepAngle / 2
  const outer = { x: width / 2 + Math.cos(midAngle) * width / 2, y: height / 2 + Math.sin(midAngle) * height / 2 }
  expect(ellipseArcInnerRadius(width, height, open, outer)).toBeCloseTo(1, 10)
})

test('#2619 dragging the start handle rotates the start angle without touching sweep', () => {
  const width = 200, height = 100
  const initial = { startAngle: 0, sweepAngle: Math.PI, innerRadius: 0.2 }
  const state = dragEllipseArc(beginArcDrag(initial, width, height, onEllipse(width, height, 0)), width, height,
    onEllipse(width, height, 30), 'arcStart', false)
  expect(state.arc.startAngle).toBeCloseTo(Math.PI / 6, 8)
  expect(state.arc.sweepAngle).toBe(Math.PI)
  expect(state.arc.innerRadius).toBe(0.2)
})
