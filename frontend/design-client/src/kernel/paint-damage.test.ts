import { expect, test } from 'vitest'
import { analyticDisplayDamage, disjointNativeRepair, paintDamageIntersects, paintDamageRects, strokeDisplayDamage, tileRepairRects, tileRepairWindow, viewportDamage, type PaintRect } from './paint-damage'

test('canonical packet preparation and presentation use identical tile intersections', () => {
  const camera = { x: -512, y: 0, zoom: 2 }
  const project = (...rects: PaintRect[]) => tileRepairWindow({ ...camera, rects }, camera, 512, 512)
  expect(project([0, 0, 50, 50])).toBeUndefined()
  expect(project([256, 0, 256, 256])).toBeUndefined()
  expect(project([256, 0, 2, 2], [510, 254, 2, 2])).toBeUndefined()
  const part = { x: 0, y: 2, w: 6, h: 8 }
  expect(project([0, 0, 50, 50], [256, 2, 2, 2])).toEqual({ region: part, parts: [part] })
  expect(project([256, 2, 2, 2], [266, 2, 2, 2])).toEqual({
    region: { ...part, w: 26 }, parts: [part, { ...part, x: 18, w: 8 }],
  })
})

test('disjoint damage retains tiles in the union gap and invalidates both endpoints',()=>{
  const damage={full:false,bounds:[0,0,1100,100] as [number,number,number,number],rects:[[0,0,100,100],[1000,0,100,100]] as [number,number,number,number][]}
  expect(paintDamageIntersects(damage,[0,0,100,100])).toBe(true)
  expect(paintDamageIntersects(damage,[500,0,100,100])).toBe(false)
  expect(paintDamageIntersects(damage,[1050,0,100,100])).toBe(true)
  expect(paintDamageIntersects({...damage,full:true},[500,0,100,100])).toBe(true)
  expect(paintDamageIntersects({full:false,bounds:damage.bounds},[500,0,100,100])).toBe(true)
  expect(paintDamageRects({full:false,rects:[],bounds:damage.bounds})).toEqual([])
})

test('viewport repair bounds include both poses, fractional camera and the sampling neighbours', () => {
  const camera = { x: -.25, y: 1.125, zoom: 2 }
  expect(viewportDamage({full:false,rects:[[0,0,3,4],[8,6,2.25,7]]},camera,100,80))
    .toEqual({x:0,y:0,w:23,h:30})
  expect(viewportDamage({full:true,rects:[[0,0,1,1]]},camera,100,80)).toBeUndefined()
  expect(viewportDamage({full:false,rects:[[100,100,1,1]]},camera,100,80)).toBeUndefined()
  expect(viewportDamage({full:false,rects:[[0,0,100,100]]},camera,100,80)).toBeUndefined()
  expect(viewportDamage({full:false,rects:[[NaN,0,1,1]]},camera,100,80)).toBeUndefined()
})
test('native backdrop influence keeps unrelated portions of a wide lens reusable', () => {
  const camera = { x: 0, y: 0, zoom: 1 }
  const direct: [number, number, number, number][] = [[35, 40, 10, 10], [65, 40, 10, 10]]
  const readers = [{ bounds: [30, 62, 512, 18] as [number,number,number,number], reach: 20 }]
  const scoped = analyticDisplayDamage(direct,readers,camera)!
  const damage = { full:false, rects:scoped.rects }
  expect(paintDamageIntersects(damage,[70,65,2,2])).toBe(true)
  expect(paintDamageIntersects(damage,[280,65,2,2])).toBe(false)
  expect(analyticDisplayDamage(direct,readers,{...camera,zoom:.1})).toBeUndefined()
})

test('old and new native damage stay separate, and optical writes deny the small copy', () => {
  const camera = {x:5.25,y:11.5,zoom:1}
  const damage = analyticDisplayDamage([[10,10,10,10],[60,60,10,10]],[],camera)
  expect(disjointNativeRepair(damage, [[30,30,12,12]])).toBe(true)
  expect(disjointNativeRepair(damage, [[22,9,6,6]])).toBe(false)
  expect(disjointNativeRepair(damage, undefined)).toBe(false)
  const optical = analyticDisplayDamage([[10,10,10,10],[60,60,10,10]],[
    {bounds:[31,12,20,20],reach:14},
  ],camera)
  expect(disjointNativeRepair(optical, [])).toBe(false)
})

test('an indexed leaf batch can use a bounded viewport union while default repairs keep their rectangle cap', () => {
  const rects = Array.from({ length: 200 }, (_, i): [number, number, number, number] => [4 + i % 10, 6 + i % 20, 6, 4])
  const damage = { full: false, rects }, camera = { x: 3, y: 4, zoom: 2 }
  expect(viewportDamage(damage, camera, 128, 128)).toBeUndefined()
  expect(viewportDamage(damage, camera, 128, 128, 256)).toEqual({ x: 9, y: 14, w: 34, h: 50 })
  expect(viewportDamage({ ...damage, full: true }, camera, 128, 128, 256)).toBeUndefined()
})

test('native stroke damage keeps an empty arc interior and clips each pose to the requested tile', () => {
  const camera = { x: .25, y: -.5, zoom: 40 }
  const coarse = analyticDisplayDamage([[0,0,32,32],[8,0,32,32]],[],camera)!
  const old: PaintRect[] = [[1,1,3,4],[3,3,2,4],[28,25,2,4]]
  const next: PaintRect[] = [[9,1,2,4],[36,25,2,4]]
  const fine = strokeDisplayDamage(coarse, [old,next])
  expect(fine.poseSplit).toBe(3)
  expect(fine.rects).toEqual([...old,...next])
  expect(paintDamageIntersects({ full:false, rects:fine.rects }, [14,14,12,10])).toBe(false)
  expect(tileRepairRects(fine, camera, 514, 514)).toEqual([[1,1,4,6],[9,1,2,4]])
  expect(tileRepairRects(fine, { ...camera, x:-1024, y:-900 }, 514, 514)).toEqual([old[2],next[1]])
  expect(tileRepairRects(fine, { ...camera, x:-548, y:-548 }, 514, 400)).toEqual([])
  expect(tileRepairRects(coarse, camera, 514, 514)).toBe(coarse.rects)
})

test('disjoint offscreen poses cannot inflate a localized repair or hide a sampling neighbour', () => {
  const view = { x: 0, y: 0, zoom: 1 }
  const actual: PaintRect = [30, 26, 6, 4]
  const outside: PaintRect[] = [[-40, 85, 3, 2], [85, -20, 4, 6], [103, 70, 3, 3], [23, 102, 7, 1]]
  expect(viewportDamage({full: false, rects: [...outside, actual]}, view, 100, 100))
    .toEqual({ x: 28, y: 24, w: 10, h: 8 })
  expect(viewportDamage({full: false, rects: outside}, view, 100, 100)).toBeUndefined()
  expect(viewportDamage({full: false, rects: [actual, [101,26,1,1]]}, view, 100, 100))
    .toEqual({ x: 28, y: 24, w: 72, h: 8 })
  expect(viewportDamage({full: false, rects: [actual, [105,0,-1,1]]}, view, 100, 100)).toBeUndefined()
})

test('each two-pixel sampling neighbour survives fractional tile crossings', () => {
  const camera = { x:-40.5, y:-40.5, zoom:40 }
  const coarse = analyticDisplayDamage([[0,0,20,20],[0,0,20,20]],[],camera)!
  const edges: PaintRect[] = [[0,1,1,2],[13.875,1,1,2]]
  const fine = strokeDisplayDamage(coarse, [[edges[0]],[edges[1]]])
  expect(tileRepairRects(fine, camera, 514, 514)).toEqual(edges)
  expect(viewportDamage({full:false,rects:[edges[0]]},camera,514,514)?.w).toBe(2)
  expect(viewportDamage({full:false,rects:[edges[1]]},camera,514,514)?.w).toBe(2)
})

test('incomplete or untrusted partitions preserve the coarse certificate for both poses', () => {
  const camera = { x:0, y:0, zoom:48 }
  const coarse = analyticDisplayDamage([[0,0,32,32],[2,2,32,32]],[],camera)!
  const a: PaintRect = [5,5,2,2]
  const invalid: (PaintRect[][] | undefined)[] = [undefined, [], [[a]], [[],[a]], [[a],[]],
    [[a],[a],[a]], [[a],[[1,1,3,3]]], [[[0,0,33,5]],[a]], [[a],[[2,2,0,1]]],
    [[a],[[NaN,5,2,2]]], [Array(17).fill(a),[a]]]
  for (const parts of invalid) expect(strokeDisplayDamage(coarse, parts)).toBe(coarse)
  for (const zoom of [31,65]) {
    const other = { ...coarse, zoom }
    expect(strokeDisplayDamage(other, [[a],[a]])).toBe(other)
  }
  const reader = { ...coarse, rects:[...coarse.rects,a] }
  expect(strokeDisplayDamage(reader, [[a],[a]])).toBe(reader)
})
