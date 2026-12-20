import { expect, test } from 'vitest'
import { catalogueIndex, publishCatalogue } from './source-viewport-index'
import { visibleMaterialDetail, viewportMaterialsMeetScreenDensity, type OpeningView } from './source-opening-preview'
import { materialScope } from './source-material-scope'

test('viewport candidate pruning preserves authored index order, overscan, focus and density across pages', () => {
  const items = Array.from({length:8192}, (_,i) => {
    const rect={x:(i%128-64)*128,y:(Math.floor(i/128)-32)*128,width:90,height:85}
    return {key:'preview-'+i,id:'r'+i,name:'Material '+i,kind:'artboard',pageId:i%2?'A':'B',pageName:'Page',source:rect,placed:rect,bytes:9000}
  })
  const plain:OpeningView={owner:{documentId:'a',sessionEpoch:1},bounds:{x:0,y:0,width:700,height:680},pages:[],items,
    images:new Map(),finished:true,cacheHit:false,rendered:0}
  const indexed={...plain,items:publishCatalogue(items.slice())}
  const index=catalogueIndex(indexed.items)
  if (!index) throw Error('Missing catalogue')
  expect(index.count('A')).toBe(4096)
  expect(index.candidates({x:0,y:0,zoom:2},300,200).length).toBeLessThan(128)
  const window = index.window(-100,-200,400,230,'B')
  expect(window.map(r=>r.index)).toEqual(items.flatMap(({placed:b,pageId},i)=>
    pageId==='B'&&b.x+b.width > -100 && b.y+b.height > -200 && b.x<400 && b.y<230 ? [i] : []))
  for (const zoom of [.01,.21,1,3.45,11]) for (const pageId of ['A','B',undefined]) {
    const view={x:213,y:120,zoom}
    for (const focus of [undefined,4160]) {
      const params=[view,880,550,2,pageId,focus] as const
      expect(visibleMaterialDetail(indexed,...params)).toEqual(visibleMaterialDetail(plain,...params))
    }
    const args=[view,880,550,2,pageId,undefined,items] as const
    expect(viewportMaterialsMeetScreenDensity(indexed,...args)).toBe(viewportMaterialsMeetScreenDensity(plain,...args))
  }
  const scope=[[4160],['preview-4162','preview-4161'],{x:0,y:0,width:500,height:300}] as const
  expect(materialScope(indexed.items,...scope)).toEqual(materialScope(items,...scope))
})
