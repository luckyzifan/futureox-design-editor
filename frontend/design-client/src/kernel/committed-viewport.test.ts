import { afterEach, expect, test, vi } from 'vitest'
import { committedViewport, retiresNavigationPreview } from './committed-viewport'
import { captureRegions } from './gpu/viewport-camera'
import type { RasterTile } from './tile-cache'

afterEach(() => vi.unstubAllEnvs())
const camera = {x:22.5,y:-1.25,zoom:2.25}
const band = (offset:number, height:number, group='first'): RasterTile => ({
  key:group+'-'+offset, committedViewport:true, zoom:camera.zoom, gutter:0,
  x:-camera.x, y:-camera.y+offset, width:1920, height,
  viewportBand:{group,count:3,top:-camera.y,offset},
})
const ready = (tiles:RasterTile[]) => committedViewport(tiles,()=>true,camera,1920,1080)

test('only a full exact cohort from one current capture can reappear',()=>{
  const a=band(0,360), b=band(360,360), c=band(720,360)
  expect(ready([b,c,a])).toBeUndefined()
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS','0')
  expect(ready([a,b,c])).toBeUndefined()
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS','1')
  expect(ready([b,c,a])).toEqual([a,b,c])
  expect(ready([b,c,a,a])).toBeUndefined()
  expect(committedViewport([a,b,c],tile=>tile!==b,camera,1920,1080)).toBeUndefined()
  for (const wrong of [band(360,360,'other'),band(359,361),band(361,359),{...b,gutter:1},
    {...b,y:b.y+.00001},{...b,zoom:2.24},{...b,width:1919},{...b,committedViewport:undefined}])
    expect(ready([a,wrong,c])).toBeUndefined()
  const whole={...a,viewportBand:undefined,height:1080}
  expect(ready([b,c,whole])).toEqual([whole])
})

test('only replayable viewport captures retire navigation previews; fallback commits keep return-zoom cache',()=>{
  const replay = {...band(0,360), viewportReplay:true as const}
  const fallback = band(0,360)
  expect(retiresNavigationPreview([replay])).toBe(false)
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS','1')
  expect(retiresNavigationPreview([replay])).toBe(true)
  expect(retiresNavigationPreview([{...replay,viewportReplay:undefined}])).toBe(false)
  expect(retiresNavigationPreview([fallback])).toBe(false)
  expect(retiresNavigationPreview([{...fallback,committedViewport:undefined}])).toBe(false)
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS','0')
  expect(retiresNavigationPreview([replay])).toBe(false)
})

test('disabled policy skips traversal and the first replayable capture ends the scan', () => {
  function* residents() {
    yield band(0,360)
    yield { ...band(360,360), viewportReplay:true as const }
    throw Error('unexpected traversal after a decisive result')
  }
  const tiles = residents()
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS','0')
  expect(retiresNavigationPreview(tiles)).toBe(false)
  expect(tiles.next().value).toEqual(band(0,360))
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS','1')
  expect(retiresNavigationPreview(tiles)).toBe(true)
  expect(retiresNavigationPreview([])).toBe(false)
})

test('heavy stroke bands partition integer device pixels without changing the crop or focus path',()=>{
  const crop={x:-12,y:47,width:1538,height:1524}
  expect(captureRegions(crop,false)).toEqual([crop])
  const bands=captureRegions(crop,false,true)
  expect(bands.length).toBe(3)
  let y=crop.y
  for (const r of bands) {
    expect(r).toMatchObject({x:crop.x,width:crop.width,y})
    y+=r.height
  }
  expect(y).toBe(crop.y+crop.height)
  expect(captureRegions(crop,true)).toHaveLength(2)
})
