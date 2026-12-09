import { expect, test } from 'vitest'
import {
  ellipseArcClosed,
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
  expect(handles[0].point.x).toBeCloseTo(160, 6)
  expect(handles[0].point.y).toBeCloseTo(50, 6)
  expect(showEllipseHandles(true, false, false)).toBe(false)
  expect(showEllipseHandles(true, true, false)).toBe(true)
  expect(showEllipseHandles(true, false, true)).toBe(true)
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
