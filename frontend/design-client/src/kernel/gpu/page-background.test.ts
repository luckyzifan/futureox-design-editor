import { expect,test } from 'vitest'
import { backgroundPaintRects,bindContentOwner,pageBackgroundProof,pageBackgroundSource,pixelSourceContract,previewBackgroundPaintRects } from './page-background'
import { physicalCoverageGaps } from './physical-coverage'
import type { GpuScene } from './types'

test('background certificates require private ownership, finite native bounds and a uniform output texel',()=>{
  const scene={view:{x:0,y:0,zoom:2},pagePaintRects:[[2,2,6,6]]} as GpuScene
  expect(pageBackgroundSource(scene)).toBeUndefined()
  bindContentOwner(scene,{})
  const source=pageBackgroundSource(scene)!
  expect(pageBackgroundProof(source,{x:0,y:0,w:8,h:8},8,8).pixel).toEqual([.5/8,.5/8])
  expect(pageBackgroundProof(source,{x:2,y:2,w:2,h:2},2,2).pixel).toBeUndefined()
  for(const field of ['transparent','checkerboard','grid','softwareRaster','resolve','presentation'])
    expect(pageBackgroundSource({...scene,[field]:true})).toBeUndefined()
  expect(pageBackgroundSource({...scene,pagePaintRects:[[0,0,Infinity,1]]})).toBeUndefined()
  const proof={...source,pixel:[.5/8,.5/8] as [number,number]}
  expect(backgroundPaintRects(proof,{x:2,y:-1,zoom:1},2,8,8)).toEqual([{x:6,y:0,width:2,height:4}])
  expect(backgroundPaintRects(proof,{x:2.1,y:0,zoom:1},2,8,8)).toEqual([{x:6,y:2,width:2,height:4}])
  expect(backgroundPaintRects(proof,{x:2,y:0,zoom:1.1},2,8,8)).toBeUndefined()
})

test('coverage gaps include single physical pixels, ignore blend overlays and clip outside rectangles',()=>{
  expect(physicalCoverageGaps([{x:-2,y:0,width:5,height:8},{x:4,y:0,width:8,height:8},{x:3,y:0,width:1,height:8,blend:true}],8,8))
    .toEqual([{x:3,y:0,width:1,height:8}])
  expect(physicalCoverageGaps([{x:0,y:0,width:8,height:4},{x:0,y:3,width:8,height:5}],8,8)).toEqual([])
})

test('empty tile proof preserves fractional margins and rejects content, revisions, contracts and density changes',async()=>{
  const {emptyBackgroundTile}=await import('./page-background')
  const owner={},proof={owner,contract:'page-1',view:{x:0,y:0,zoom:2},bounds:[[10.25,20.25,40.25,60.25]],pixel:[.5,.5] as [number,number]}
  const view={x:.125,y:-.125,zoom:2}
  expect(emptyBackgroundTile(proof,owner,'page-1',view,{x:-20,y:20,w:30,h:20})).toBe(true)
  expect(emptyBackgroundTile(proof,owner,'page-1',view,{x:-20,y:20,w:31,h:20})).toBe(false)
  expect(emptyBackgroundTile(proof,owner,'page-1',view,{x:40,y:20,w:1,h:20})).toBe(false)
  expect(emptyBackgroundTile(proof,owner,'page-1',view,{x:41,y:20,w:1,h:20})).toBe(true)
  for(const bad of [{...proof,owner:{}},{...proof,contract:'page-2'},{...proof,pixel:undefined},{...proof,view:{...proof.view,zoom:1}}])
    expect(emptyBackgroundTile(bad,owner,'page-1',view,{x:100,y:100,w:10,h:10})).toBe(false)
})

test('previewBackgroundPaintRects projects page bounds across zoom-out with conservative 1px guard',()=>{
  const proof={owner:{},contract:'page-1',view:{x:0,y:0,zoom:2},bounds:[[10,20,50,60]],pixel:[.5,.5] as [number,number]}
  // Exact same scale keeps exact rounding; zoom-out by 0.5x scales bounds and adds 1px outward margin.
  expect(previewBackgroundPaintRects(proof,{x:0,y:0,zoom:1},2,100,100)).toEqual([{x:10,y:20,width:40,height:40}])
  expect(previewBackgroundPaintRects(proof,{x:0,y:0,zoom:.5},2,100,100)).toEqual([{x:4,y:9,width:22,height:22}])
  expect(previewBackgroundPaintRects({...proof,pixel:undefined},{x:0,y:0,zoom:.5},2,100,100)).toBeUndefined()
  expect(previewBackgroundPaintRects(proof,{x:0,y:0,zoom:0},2,100,100)).toBeUndefined()
})

test('pixelSourceContract fast path matches legacy sorted JSON for all option shapes',()=>{
  const legacy=(options:Record<string,unknown>)=>{
    const placement=new Set(['width','height','view','gpuViewport','prepareViewport','captureViewport','frameResources','gpuRetainTileFragments','gpuCanonicalTileDemand','gpuCanonicalTileParts','gpuCullEmptyGaussian','gpuAnalyticRegions'])
    const normalized:Record<string,unknown>={...options,checkerboard:options.checkerboard??false}
    return JSON.stringify(Object.fromEntries(Object.keys(normalized).filter(key=>!placement.has(key)).sort().map(key=>[key,normalized[key]])))
  }
  const cases: Record<string,unknown>[] = [
    {},
    { checkerboard: true, width: 10, view: { x: 1 }, alpha: 2 },
    { checkerboard: null, beta: undefined, fn: () => 1, symbol: Symbol('x'), nan: NaN, inf: Infinity, neg: -0 },
    { nested: { a: [1, { b: 'x' }], toJSON: () => 7 }, text: 'quote"\\\n\u0000' },
    JSON.parse('{"__proto__":{"x":1},"alpha":2}') as Record<string,unknown>,
    { '2': 'two', '10': 'ten', zebra: true },
    { toJSON: () => ({ replaced: true }), alpha: 1 },
    { direct: { toJSON: () => 'direct' }, alpha: 1 },
  ]
  for (const options of cases) expect(pixelSourceContract(options)).toBe(legacy(options))
  const inherited=Object.assign(Object.create({ checkerboard: true }), { alpha: 1 }) as Record<string,unknown>
  expect(pixelSourceContract(inherited)).toBe(legacy(inherited))
})
