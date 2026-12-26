import { expect, test } from 'vitest'
import { NavigationCost, ZoomDemand } from './navigation-cost'
import type { RasterTile, TileFillPriority } from './tile-cache'
test('measured cost orders equal coverage tiers and ages expensive work without crossing scope',()=>{
  const model=new NavigationCost(),tiles=['slow','fast','hole'].map(key=>({key,x:0,y:0,width:514,height:514,zoom:1} satisfies RasterTile))
  const priorities=new Map(tiles.map(tile=>[tile,1 as TileFillPriority]))
  model.reset('a');model.record('a','slow',100);model.record('a','fast',5)
  expect(model.choose(tiles.slice(0,2),priorities)).toBe(tiles[1])
  for(let i=0;i<3;i++)expect(model.choose(tiles.slice(0,2),priorities)).toBe(tiles[1])
  expect(model.choose(tiles.slice(0,2),priorities)).toBe(tiles[0])
  priorities.set(tiles[2],0);expect(model.choose(tiles,priorities)).toBe(tiles[2])
  model.reset('b');model.record('a','slow',1000)
  expect(model.choose(tiles.slice(0,2),priorities)).toBe(tiles[0])
})
test('forecast biases only tied coverage tiers and releases instantly on zoom reversal',()=>{
 const demand = new ZoomDemand(), view={x:0,y:0,zoom:1}
 expect(demand.sample(view,120,1,true)).toBeUndefined()
 expect(demand.sample({...view,zoom:1.1},120,9,false)).toBeUndefined()
 const forecast=demand.sample({...view,zoom:1.21},120,17,false)?.({x:0,y:0,width:1024,height:512})
 expect(forecast?.width).toBeLessThan(1024)
 const right={key:'right',x:512,y:0,zoom:1,width:512,height:512}
 const left={...right,key:'left',x:0}
 const model=new NavigationCost()
 expect(model.choose([right,left],new Map(),forecast)).toBe(left)
 expect(model.choose([right,left],new Map([[right,0],[left,1]]),forecast)).toBe(right)
 expect(demand.sample(view,120,25,false)).toBeUndefined()
 expect(demand.sample({...view,zoom:1.5},60,35,false)).toBeUndefined()
})
test('reordered tiles keep their wait credit by identity and a replacement does not inherit it',()=>{
 const m=new NavigationCost()
 m.reset('page')
 const slow={key:'slow',x:0,y:0,zoom:1,width:512,height:512},fast={...slow,key:'fast'}
 m.record('page','slow',100)
 m.record('page','fast',1)
 for (let i=0;i<4;i++) expect(m.choose(i%2?[fast,slow]:[slow,fast],new Map())).toBe(fast)
 expect(m.choose([slow,fast],new Map())).toBe(slow)
 for(let i=0;i<4;i++) m.choose([slow,fast],new Map())
 expect(m.choose([{...slow,key:'new'},fast],new Map())).toBe(fast)
})
