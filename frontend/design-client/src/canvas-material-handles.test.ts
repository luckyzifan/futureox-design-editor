import { expect, test } from 'vitest'
import { effect, node, paint } from './model'
import { apply, inverse } from './commands/affine'
import { parsePickerColor } from './color-field'
import {
  toggleSketchMaxRadius, sketchRadiiAfterDrag, cornerHandlePoint, cornerRadiiAfterDrag, cornerRadiusAtPointer, maxCornerRadius, canvasGradientEdit, editableGradient, ellipseTransformMatches, firstGlass, fittedCornerRadii,
  glassHandleLocal, glassLightAngle, glassLightDirection, gradientAngleFromLocal, gradientAngleHandle, gradientCrossHandle,
  gradientCrossRadiusFromLocal, gradientEllipseTransform, gradientEndpoints, gradientStopColor, gradientStopOffset, gradientStopPoint,
  insertGradientStop, readGradientCrossRadius, rectangleCornerTarget, rotateGradientPaint, setGradientAngle,
} from './canvas-material-handles'

test('fitted corners match the kernel shared-edge limit', () => {
  expect(fittedCornerRadii(100, 80, [12, 12, 12, 12])).toEqual([12, 12, 12, 12])
  expect(fittedCornerRadii(100, 80, [80, 80, 0, 0])).toEqual([50, 50, 0, 0])
  expect(fittedCornerRadii(100, 80, [30, 0, 4, 0])).toEqual([30, 0, 4, 0])
})

test('uniform drag writes every corner and Alt writes one', () => {
  const uniform = cornerRadiiAfterDrag(120, 80, [4, 4, 4, 4], 0, { x: 18, y: 30 }, true)
  expect(uniform).toEqual([18, 18, 18, 18])
  const single = cornerRadiiAfterDrag(120, 80, [4, 9, 2, 1], 1, { x: 100, y: 14 }, false)
  expect(single).toEqual([4, 14, 2, 1])
  expect(cornerRadiiAfterDrag(40, 20, [0, 0, 0, 0], 2, { x: -5, y: 100 }, false)[2]).toBe(0)
})

test('corner handles sit inside the shape and clear a zero-radius corner', () => {
  expect(rectangleCornerTarget(node('rectangle'))).toBe(true)
  expect(rectangleCornerTarget(node('ellipse'))).toBe(false)
  const sharp = cornerHandlePoint(80, 60, [0, 0, 0, 0], 0, 14)
  expect(sharp.x).toBeCloseTo(14 / Math.SQRT2)
  expect(sharp.y).toBeCloseTo(14 / Math.SQRT2)
  expect(cornerHandlePoint(80, 60, [20, 0, 0, 0], 0, 14)).toEqual({ x: 20, y: 20 })
})

test('glass light angle 0 points down and the drag inverts it', () => {
  expect(glassLightDirection(0).x).toBeCloseTo(0)
  expect(glassLightDirection(0).y).toBeCloseTo(1)
  expect(glassLightAngle(0, 20, false, 45)).toBeCloseTo(0)
  expect(glassLightAngle(20, 0, false, 0)).toBeCloseTo(-90)
  expect(glassLightAngle(0, 0, false, 33)).toBe(33)
  expect(glassLightAngle(0, 20, true, 0)).toBe(0)
  const handle = glassHandleLocal(40, 20, 0, 16)
  expect(handle).toEqual({ x: 20, y: 26 })
  const lens = node('rectangle', 0, 0, 40, 20)
  lens.effects = [effect('glass')]
  expect(firstGlass(lens)?.angle).toBe(45)
  lens.effects[0].glass!.material = 'clear'
  expect(firstGlass(lens)).toBeNull()
  lens.effects[0].visible = false
  expect(firstGlass(lens)).toBeNull()
})

test('gradient handles follow the kernel angle and keep stops on the segment', () => {
  const ends = gradientEndpoints(100, 50, 0)
  expect(ends.end.x).toBeGreaterThan(ends.start.x)
  expect(gradientAngleFromLocal(100, 50, ends.end, false, 12)).toBeCloseTo(0)
  expect(gradientAngleFromLocal(100, 50, { x: 50, y: 0 }, true, 0)).toBeCloseTo(-90)
  const handle = gradientAngleHandle(100, 50, 0, 10)
  expect(handle.x).toBeGreaterThan(ends.end.x)
  expect(gradientStopOffset(ends.start, ends.end, ends.start)).toBe(0)
  expect(gradientStopOffset(ends.start, ends.end, ends.end)).toBe(1)
  const shape = node('rectangle')
  shape.fills = [{ ...paint('#112233', 'linear'), transform: [2, 0, 0, 2, -0.5, -0.5] }]
  expect(editableGradient(shape)).toBeNull()
  shape.fills = [paint('#112233'), { ...paint('#112233', 'angular'), angle: 20 }]
  expect(editableGradient(shape)?.index).toBe(1)
  shape.fills.push(paint('#445566'))
  expect(editableGradient(shape)).toBeNull()
})

test('#4485 radial, diamond and angular handles start at the gradient centre', () => {
  for (const kind of ['radial', 'diamond', 'angular'] as const) {
    expect(gradientEndpoints(300, 300, 0, kind).start).toEqual({ x: 150, y: 150 })
    const end = gradientStopPoint(300, 300, 0, 1, kind)
    const expected = gradientEndpoints(300, 300, 0, kind).end
    expect(end.x).toBeCloseTo(expected.x, 8)
    expect(end.y).toBeCloseTo(expected.y, 8)
  }
  expect(gradientStopPoint(300, 300, 0, 0, 'radial')).toEqual({ x: 150, y: 150 })
  expect(gradientStopPoint(300, 300, 0, 1, 'radial')).toEqual({ x: 300, y: 150 })
  expect(gradientStopPoint(300, 300, 0, 0, 'diamond')).toEqual({ x: 150, y: 150 })
  // Angular t=0 is the +X ray from the centre; t=0.25 is 90° clockwise.
  expect(gradientStopPoint(300, 300, 0, 0, 'angular')).toEqual({ x: 300, y: 150 })
  const quarter = gradientStopPoint(300, 300, 0, 0.25, 'angular')
  expect(quarter.x).toBeCloseTo(150, 6)
  expect(quarter.y).toBeCloseTo(300, 6)
})

test('#4485 transformed gradients keep canvas handles and rotate with aspect conjugation', () => {
  const shape = node('rectangle', 0, 0, 400, 100)
  const imported = { ...paint('#ff0000', 'linear'), angle: 0, transform: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number] }
  shape.fills = [imported]
  expect(canvasGradientEdit(shape, imported.id)).not.toBeNull()
  const rotated = rotateGradientPaint(imported, 45, { width: 400, height: 100 })
  const transform = rotated.transform!
  const angle = Math.atan2(transform[1] * 100, transform[0] * 400) * 180 / Math.PI
  expect(Math.abs(angle)).toBeCloseTo(45, 5)
  expect(rotated.angle).toBe(45)
  const direct = setGradientAngle(imported, 45, { width: 400, height: 100 })
  expect(Math.abs(Math.atan2(direct.transform![1] * 100, direct.transform![0] * 400) * 180 / Math.PI)).toBeCloseTo(45, 5)
  const endpoints = gradientEndpoints(400, 100, 0, 'linear', [1, 0, 0, 1, 0, 0])
  expect(endpoints.start).toEqual({ x: 0, y: 50 })
  expect(endpoints.end).toEqual({ x: 400, y: 50 })
})

test('#4485 gradient stop interpolation preserves Display P3', () => {
  const stops = [
    { offset: 0, color: 'color(display-p3 1 0 0)' },
    { offset: 1, color: 'color(display-p3 0 0 1)' },
  ]
  const mixed = gradientStopColor(stops, 0.5)
  expect(mixed).toBe('color(display-p3 0.5 0 0.5)')
  expect(parsePickerColor(mixed)?.editable).toBe(true)
  const inserted = insertGradientStop(stops, 0.5)
  expect(inserted?.[1].color).toBe('color(display-p3 0.5 0 0.5)')
  expect(parsePickerColor('color(display-p3 0 0 1)')?.space).toBe('display-p3')
})

test('default cross radius writes no transform and a shorter radius stays on the kernel circle', () => {
  expect(gradientEllipseTransform(100, 80, 0, 0.5)).toBeUndefined()
  const transform = gradientEllipseTransform(200, 100, 0, 0.25)
  expect(transform).toBeDefined()
  const handle = gradientCrossHandle(200, 100, 0, 0.25)
  const uv = { x: handle.x / 200, y: handle.y / 100 }
  const sampled = apply(inverse(transform!), uv)
  expect(Math.hypot((sampled.x - 0.5) * 2, (sampled.y - 0.5) * 2)).toBeCloseTo(1, 5)
  const primary = { x: 1, y: 0.5 }
  const primarySample = apply(inverse(transform!), primary)
  expect(Math.hypot((primarySample.x - 0.5) * 2, (primarySample.y - 0.5) * 2)).toBeCloseTo(1, 5)
  expect(readGradientCrossRadius(200, 100, 0, transform)).toBeCloseTo(0.25, 5)
  expect(ellipseTransformMatches(200, 100, { kind: 'radial', angle: 0, transform })).toBe(true)
  expect(ellipseTransformMatches(200, 100, { kind: 'radial', angle: 0, transform: [2, 0, 0, 2, -0.5, -0.5] })).toBe(false)
  expect(gradientCrossRadiusFromLocal(200, 100, 0, handle)).toBeCloseTo(0.25, 5)
})

test('clicking a gradient axis inserts one interpolated stop and ignores duplicates', () => {
  const stops = [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }]
  const next = insertGradientStop(stops, 0.5)
  expect(next).toEqual([
    { offset: 0, color: '#000000' },
    { offset: 0.5, color: '#808080' },
    { offset: 1, color: '#ffffff' },
  ])
  expect(insertGradientStop(next!, 0.5)).toBeNull()
  const shape = node('rectangle', 0, 0, 80, 40)
  shape.fills = [{ ...paint('#112233', 'mesh'), mesh: { rows: 2, columns: 2, points: [
    { x: 0, y: 0, color: '#112233', opacity: 1 },
    { x: 1, y: 0, color: '#445566', opacity: 1 },
    { x: 0, y: 1, color: '#778899', opacity: 1 },
    { x: 1, y: 1, color: '#aabbcc', opacity: 1 },
  ] } }]
  expect(canvasGradientEdit(shape, shape.fills[0].id)?.paint.kind).toBe('mesh')
  expect(canvasGradientEdit(shape, 'missing')).toBeNull()
})

test('Sketch corner drag matches equal corners, Command isolates one and Option moves all', () => {
  const box = node('rectangle', 0, 0, 100, 64)
  box.radii = [6, 0, 6, 0]
  const drag = (single: boolean, all: boolean) =>
    sketchRadiiAfterDrag(box, 0, { x: 16, y: 10 }, { x: 10, y: 10 }, single, all)
  expect(drag(false, false)).toEqual([12, 0, 12, 0])
  expect(drag(true, false)).toEqual([12, 0, 6, 0])
  expect(drag(false, true)).toEqual([12, 12, 12, 12])
  toggleSketchMaxRadius(box)
  expect(fittedCornerRadii(100, 64, box.radii)).toEqual([32, 32, 32, 32])
  expect(fittedCornerRadii(320, 240, box.radii)).toEqual([120, 120, 120, 120])
  expect(sketchRadiiAfterDrag(box, 0, { x: 26, y: 32 }, { x: 32, y: 32 }, false, false))
    .toEqual([26, 26, 26, 26])
  toggleSketchMaxRadius(box)
  expect(box.radii).toEqual([0, 0, 0, 0])
})

test('#2619 authored corner radii stop at half the shorter side', () => {
  expect(maxCornerRadius(100, 60)).toBe(30)
  expect(cornerRadiusAtPointer(100, 60, 0, { x: 500, y: 500 })).toBe(30)
  expect(cornerRadiusAtPointer(100, 60, 2, { x: -500, y: -500 })).toBe(30)
  expect(cornerRadiiAfterDrag(100, 60, [0, 0, 0, 0], 0, { x: 900, y: 900 }, true, { x: 0, y: 0 }))
    .toEqual([30, 30, 30, 30])
})

test('#4864 non-square linear angle handles use the normalized UV mapping', () => {
  for (const angle of [0, 30, 45, 135]) {
    const ends = gradientEndpoints(400, 100, angle)
    expect(gradientAngleFromLocal(400, 100, ends.end, false, -999)).toBeCloseTo(angle, 6)
    const handle = gradientAngleHandle(400, 100, angle, 14)
    expect(gradientAngleFromLocal(400, 100, handle, false, -999)).toBeCloseTo(angle, 6)
  }
  // Radial handles retain their pixel-metric crossBasis direction.
  const radial = gradientAngleHandle(400, 100, 45, 14, 'radial')
  expect(gradientAngleFromLocal(400, 100, radial, false, -999, 'radial')).toBeCloseTo(45, 6)
})

test('#4864 cross drag preserves imported gradient centre and tangent scale', () => {
  const base = [2, 0, 0, 1.5, 0.25, -0.1] as [number, number, number, number, number, number]
  const center = apply(base, { x: 0.5, y: 0.5 })
  const next = gradientEllipseTransform(200, 100, 0, 0.25, base)
  expect(next).toBeDefined()
  expect(apply(next!, { x: 0.5, y: 0.5 }).x).toBeCloseTo(center.x, 6)
  expect(apply(next!, { x: 0.5, y: 0.5 }).y).toBeCloseTo(center.y, 6)
  // The perpendicular (primary) tangent keeps its imported linear scale.
  expect(next![0]).toBeCloseTo(base[0], 6)
  expect(next![1]).toBeCloseTo(base[1], 6)
  expect(readGradientCrossRadius(200, 100, 0, next)).toBeCloseTo(0.25, 6)
  const handle = gradientCrossHandle(200, 100, 0, 0.25, next)
  expect(gradientCrossRadiusFromLocal(200, 100, 0, handle, next)).toBeCloseTo(0.25, 6)
})

test('#7598 blur centers track displacement from the gesture origin, including repeated events', async()=>{
  const {dragBlurEffectParameter,blurAspectRatio}=await import('./canvas-material-handles')
  const radial=effect('blur')
  radial.gradientBlur={start:[10,20],end:[110,20],startCount:1,endCount:2,smooth:false,sketch:{shape:'radial',ellipse:1,stops:[]}}
  const zoom=effect('zoom-blur')
  zoom.zoomBlur={amount:1,center:[.25,.5]}
  const original=[radial,zoom], current=structuredClone(original)
  for(const dx of [4,20,20]) {
    dragBlurEffectParameter(current,original,0,'blurEndpoint',{blurEndpoint:'start'},{width:200,height:100},{x:10,y:20},dx,10,false)
    dragBlurEffectParameter(current,original,1,'zoomBlurCenter',{},{width:200,height:100},{x:10,y:20},dx,10,false)
  }
  expect(current[0].gradientBlur?.start).toEqual([30,30])
  expect(current[0].gradientBlur?.end).toEqual([130,30])
  expect(current[1].zoomBlur?.center).toEqual([.35,.6])
  expect(blurAspectRatio(radial.gradientBlur,{x:10,y:20})).toBe(1e6)
  expect(fittedCornerRadii(-1,100,[1,1,1,1])).toEqual([0,0,0,0])
})

test.each(['angular','diamond'] as const)('#7598 transformed %s angles use screen axes',kind=>{
  expect(gradientAngleFromLocal(400,100,{x:250,y:100},false,0,kind,true)).toBeCloseTo(45)
  expect(gradientAngleFromLocal(400,100,{x:250,y:100},false,0,kind,false)).toBeCloseTo(75.9637565)
})

test('#7605 Max clears only the edited radius binding and automatic sizing',()=>{
  const rect=node('rectangle')
  rect.autoCorners=true
  rect.bindings={cornerRadius:'uniform','radii.3':'left','radii.2':'right',opacity:'alpha'}
  toggleSketchMaxRadius(rect,3)
  expect(rect.bindings).toEqual({'radii.2':'right',opacity:'alpha'})
  expect(rect.autoCorners).toBeUndefined()
  toggleSketchMaxRadius(rect)
  expect(rect.bindings).toEqual({opacity:'alpha'})
})
