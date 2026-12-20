import {expect,test} from 'vitest'
import {sourceTileRetirement,rememberSourceTier,zoomOutRetentionCohort,sourceTileRetentionPlan,sourceTileRetentionLimit,SOURCE_TILE_RETENTION_BYTES} from './source-tile-retirement'
import {PAGE_MEMORY_POLICIES} from './page-memory-policy'

test('lower-density motion keeps a complete 25-tile return view inside the same 32 slots',()=>{
  const group=(prefix:string,count:number,time:number)=>Array.from({length:count},(_,i)=>({key:prefix+i,used:time+i}))
  const last=group('last',25,0),older=group('older',16,100),active=group('moving',3,200)
  const history=[new Set(older.map(t=>t.key)),new Set(last.map(t=>t.key))]
  const cache=[...older,...last,...active],protectedKeys=new Set(active.map(t=>t.key))
  const trim=(prefer:boolean)=>new Set(sourceTileRetirement(cache,history,prefer)
    .filter(t=>!protectedKeys.has(t.key)).slice(0,cache.length-32).map(t=>t.key))
  expect(last.some(t=>trim(false).has(t.key))).toBe(true)
  const dropped=trim(true);expect(cache.length-dropped.size).toBe(32)
  expect(last.every(t=>!dropped.has(t.key))).toBe(true)
  expect([...dropped]).toEqual(older.slice(0,12).map(t=>t.key))
})

test('nearby high zoom completions keep the wide return cohort within the same two history slots',()=>{
  const wide=new Set(['wide']),near=new Set(['near']),latest=new Set(['latest'])
  const history=new Map([[2.00000004,wide],[64.000001,near]])
  rememberSourceTier(history,64.000004,latest)
  expect([...history.values()]).toEqual([wide,latest]);expect(history.size).toBe(2)
  rememberSourceTier(history,2.00000038,near)
  expect([...history.values()]).toEqual([latest,near]);expect(history.size).toBe(2)
})

test('a 25% return keeps the coarse cohort that a scale>=2 gate drops',()=>{
  const page=new Set(['page']),crop=new Set(['crop'])
  const history=[[2,page],[64,crop]] as const
  expect(zoomOutRetentionCohort(history,0.5)).toBe(page)
  expect(zoomOutRetentionCohort(history,64)).toBe(page)
  expect(zoomOutRetentionCohort(history,2)).toBeUndefined()
  expect(zoomOutRetentionCohort(history,Number.NaN)).toBeUndefined()
  const tiles=[{key:'page',used:1},{key:'crop',used:50},{key:'live',used:9}]
  const dropped=sourceTileRetirement(tiles,[page,crop],false,zoomOutRetentionCohort(history,0.5))
    .filter(tile=>tile.key!=='live').slice(0,1)
  expect(dropped.map(tile=>tile.key)).toEqual(['crop'])
})

test('wide-cohort preference evicts old fine tiles before return pixels without growing capacity',()=>{
 const wide=Array.from({length:25},(_,i)=>({key:'wide'+i,used:i}))
 const fine=Array.from({length:16},(_,i)=>({key:'fine'+i,used:100+i}))
 const active=Array.from({length:3},(_,i)=>({key:'active'+i,used:200+i}))
 const coarse=new Set(wide.map(t=>t.key)),history=[coarse,new Set(fine.map(t=>t.key))]
 const dropped=sourceTileRetirement([...wide,...fine,...active],history,false,coarse)
   .filter(t=>!t.key.startsWith('active')).slice(0,12)
 expect(dropped.every(t=>t.key.startsWith('fine'))).toBe(true)
 expect(wide.length+fine.length+active.length-dropped.length).toBe(32)
})

test('the viewport left by an inward gesture survives pressure from the wider startup frame',()=>{
  const group=(prefix:string,count:number)=>Array.from({length:count},(_,i)=>({key:prefix+i,used:i}))
  const wide=group('wide',20),from=group('from',20),active=group('active',4)
  const wideKeys=new Set(wide.map(tile=>tile.key)),returnKeys=new Set(from.map(tile=>tile.key))
  const cache=[...wide,...from,...active]
  const dropped=sourceTileRetirement(cache,[wideKeys],false,wideKeys,returnKeys)
    .filter(tile=>!active.includes(tile)).slice(0,cache.length-32)
  expect(dropped).toEqual(wide.slice(0,12))
})

test('ranking each key once keeps the former comparator order across every retention class', () => {
  // The comparator sourceTileRetirement used before it ranked each key once.
  const former = <T extends {key:string;used:number}>(tiles:T[], history:Set<string>[], preferLast:boolean,
    wider?:Set<string>, zoomReturn?:Set<string>) => [...tiles].sort((a, b) => {
    const rank = (key: string) => {
      if (zoomReturn?.has(key)) return history.length + 2
      if (wider?.has(key)) return history.length + 1
      for (let i = history.length - 1; i >= 0; i--) if (history[i].has(key)) return preferLast ? i + 1 : 1
      return 0
    }
    return rank(a.key) - rank(b.key) || a.used - b.used
  })
  let seed = 7
  const random = () => ((seed = (Math.imul(seed, 668265263) + 1013904223) >>> 0) / 4294967296)
  const cohort = () => new Set(Array.from({ length: 12 }, () => `k${Math.floor(random() * 40)}`))
  for (let round = 0; round < 300; round++) {
    const tiles = Array.from({ length: 1 + Math.floor(random() * 60) }, () => ({
      key: `k${Math.floor(random() * 40)}`, used: Math.floor(random() * 5) }))
    const history = [cohort(), cohort()]
    const preferLast = random() < 0.5
    const wider = random() < 0.5 ? new Set(['k3', 'k7', 'k39']) : undefined
    const zoomReturn = random() < 0.5 ? new Set(['k1', 'k3']) : undefined
    expect(sourceTileRetirement(tiles, history, preferLast, wider, zoomReturn))
      .toEqual(former(tiles, history, preferLast, wider, zoomReturn))
  }
})

test('retention limits combine the existing count cap with the bounded byte default',()=>{
  expect(SOURCE_TILE_RETENTION_BYTES).toBe(PAGE_MEMORY_POLICIES.balanced.inactiveBytes)
  expect(sourceTileRetentionLimit(0)).toEqual({count:32,bytes:SOURCE_TILE_RETENTION_BYTES})
  expect(sourceTileRetentionLimit(5)).toEqual({count:32,bytes:SOURCE_TILE_RETENTION_BYTES})
  expect(sourceTileRetentionLimit(20,256)).toEqual({count:60,bytes:256})
  expect(sourceTileRetentionLimit(Number.NaN).count).toBe(32)
  for(const invalid of [0,-1,Number.NaN,Number.POSITIVE_INFINITY]){
    expect(sourceTileRetentionLimit(1,invalid).bytes).toBe(Infinity)
  }
})

test('count cap still trims tiny or unknown-byte tiles when the byte ceiling is not binding',()=>{
  const tiles=Array.from({length:40},(_,i)=>({key:`t${i}`,used:i,width:1,height:1,gpuTile:i+1,bytes:new Uint8Array(0)}))
  const victims=sourceTileRetentionPlan(tiles,[],false,{plannedTiles:1,protectedKeys:new Set(['t0'])})
  expect(victims.map(tile=>tile.key)).toEqual(['t1','t2','t3','t4','t5','t6','t7','t8'])
  expect(tiles.length-victims.length).toBe(32)
  expect(sourceTileRetentionPlan(tiles,[],false,{plannedTiles:20})).toEqual([])
})

test('byte ceiling evicts oldest evictable tiles before the count cap is reached',()=>{
  const tiles=Array.from({length:10},(_,i)=>({key:`b${i}`,used:i,width:4,height:4,gpuTile:i+1,bytes:new Uint8Array(0)}))
  // Each unique GPU handle costs 4 * 4 * 4 = 64 bytes; 640 > 256.
  const victims=sourceTileRetentionPlan(tiles,[],false,{plannedTiles:1,byteLimit:256})
  expect(victims.map(tile=>tile.key)).toEqual(['b0','b1','b2','b3','b4','b5'])
  expect(tiles.filter(tile=>!victims.includes(tile)).map(tile=>tile.key)).toEqual(['b6','b7','b8','b9'])
})

test('shared payload buffers, linear storage and shared bitmaps count once',()=>{
  const shared=new ArrayBuffer(128)
  const sharedTiles=Array.from({length:4},(_,i)=>({
    key:`s${i}`,used:i,width:2,height:2,gpuTile:i+1,bytes:new Uint8Array(shared,i*8,8),
  }))
  // Shared buffer 128 once + four 16-byte GPU handles = 192.
  expect(sourceTileRetentionPlan(sharedTiles,[],false,{plannedTiles:1,byteLimit:192})).toEqual([])
  expect(sourceTileRetentionPlan(sharedTiles,[],false,{plannedTiles:1,byteLimit:176}).map(tile=>tile.key)).toEqual(['s0'])

  const bitmap={} as ImageBitmap
  const linear=new Float32Array(64)
  const bitmapTiles=Array.from({length:2},(_,i)=>({
    key:`m${i}`,used:i,width:4,height:4,bytes:new Uint8Array(0),linear,bitmap,
  }))
  // Linear buffer 256 once, shared bitmap 64 once, two mounted canvases 64 each = 448.
  expect(sourceTileRetentionPlan(bitmapTiles,[],false,{plannedTiles:1,byteLimit:448})).toEqual([])
  expect(sourceTileRetentionPlan(bitmapTiles,[],false,{plannedTiles:1,byteLimit:447}).map(tile=>tile.key)).toEqual(['m0'])
})

test('active viewport, overview and strip overview keys are never evicted',()=>{
  const tiles=Array.from({length:6},(_,i)=>({key:`k${i}`,used:i,width:4,height:4,gpuTile:i+1,bytes:new Uint8Array(0)}))
  const protectedKeys=new Set(['k0'])
  const victims=sourceTileRetentionPlan(tiles,[],false,{
    plannedTiles:1,byteLimit:128,protectedKeys,
    isProtected:tile=>tile.key==='k1'||tile.key==='k4',
  })
  expect(victims.map(tile=>tile.key)).toEqual(['k2','k3','k5'])
  expect(tiles.filter(tile=>!victims.includes(tile)).map(tile=>tile.key)).toEqual(['k0','k1','k4'])
})

test('byte eviction keeps sourceTileRetirement cohort and zoom-return ordering',()=>{
  const group=(prefix:string,count:number,time:number)=>Array.from({length:count},(_,i)=>({
    key:`${prefix}${i}`,used:time+i,width:4,height:4,gpuTile:time+i+1,bytes:new Uint8Array(0),
  }))
  const fine=group('fine',4,0),wide=group('wide',4,100),active=group('active',2,200)
  const cache=[...fine,...wide,...active]
  const fineKeys=new Set(fine.map(tile=>tile.key)),wideKeys=new Set(wide.map(tile=>tile.key))
  const activeKeys=new Set(active.map(tile=>tile.key))
  const history=[fineKeys],zoomReturn=new Set(['fine0'])
  for(const preferLast of [false,true]){
    const ordered=sourceTileRetirement(cache,history,preferLast,wideKeys,zoomReturn)
      .filter(tile=>!activeKeys.has(tile.key)).slice(0,4).map(tile=>tile.key)
    const victims=sourceTileRetentionPlan(cache,history,preferLast,{
      plannedTiles:1,byteLimit:384,wider:wideKeys,zoomReturn,protectedKeys:activeKeys,
    })
    expect(victims.map(tile=>tile.key)).toEqual(ordered)
  }
  const victims=sourceTileRetentionPlan(cache,history,false,{
    plannedTiles:1,byteLimit:384,wider:wideKeys,zoomReturn,protectedKeys:activeKeys,
  })
  expect(victims.map(tile=>tile.key)).toEqual(['fine1','fine2','fine3','wide0'])
})

test('zero or unknown tile bytes fall back to the count cap and invalid byte limits only disable bytes',()=>{
  const unknown=Array.from({length:40},(_,i)=>({key:`u${i}`,used:i}))
  expect(sourceTileRetentionPlan(unknown,[],false,{plannedTiles:1,byteLimit:1}).map(tile=>tile.key))
    .toEqual(Array.from({length:8},(_,i)=>`u${i}`))
  const zero=Array.from({length:34},(_,i)=>({key:`z${i}`,used:i,width:0,height:0,bytes:new Uint8Array(0)}))
  expect(sourceTileRetentionPlan(zero,[],false,{plannedTiles:1,byteLimit:1}).map(tile=>tile.key))
    .toEqual(['z0','z1'])
  for(const byteLimit of [0,-1,Number.NaN,Number.POSITIVE_INFINITY]){
    expect(sourceTileRetentionPlan(zero,[],false,{plannedTiles:1,byteLimit}).map(tile=>tile.key))
      .toEqual(['z0','z1'])
  }
})
