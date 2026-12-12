import { expect, test } from 'vitest'
import { analyticDisplayDamage, disjointNativeRepair, paintDamageIntersects, paintDamageRects, viewportDamage } from './paint-damage'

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
