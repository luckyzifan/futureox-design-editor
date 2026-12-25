import { expect, test, vi } from 'vitest'
import { blank, node } from '../model'
import { PageTranslation } from './page-translation'
import type { InteractionProps } from './interaction-layers'
// CPU-side presentation bookkeeping only, no physical GPU or Electron timing.
test.each(['exact','cloned','history-hook'] as const)('#6707 released fractional clipped board does not retain stale sprite after undo (%s)',mode=>{
 const cloned=mode==='cloned'
 const doc=blank(),board=node('frame',-400,0,800,90),neighbor=node('frame',900,0,100,90)
 for(const n of [board,neighbor]){n.blend='normal';n.clip=true;doc.nodes[n.id]=n}
 const paint=board.fills[0];if(paint.kind!=='solid')throw Error('expected solid');paint.color='color(srgb 0.8 0.9 1 / 1)'
 const page=doc.pages[0]; page.children=[board.id,neighbor.id]
 const props:InteractionProps={document:doc,selection:[board.id],active:true,epoch:1,figmaBoardPreview:true,control:{current:null},onReady(){}}
 const camera={view:{x:0,y:0,zoom:1},width:100,height:90,dpr:1}
 const tile={key:'expanded',serial:1,gpuTile:7,bytes:new Uint8Array(),x:-257,y:-1,width:614,height:92,zoom:1}
 const native=vi.fn(()=>({x:40.4,y:.4})),movement=new PageTranslation(vi.fn(),native,undefined,vi.fn(()=>true))
 expect(movement.prepare(props,page.id,doc,[],doc,true,false,camera,[{tile,active:true,layer:0}])).toBe(true)
 movement.control.apply(doc,{[board.id]:{transform:[1,0,0,1,-360,0]}})
 const transform:typeof board.transform=[1,0,0,1,-359.6,.4]
 expect(movement.control.apply(doc,{[board.id]:{transform}})).toEqual({x:40.4,y:.4})
 const committed={...doc,nodes:{...doc.nodes,[board.id]:{...board,transform}}}
 expect(movement.items(camera.view,committed)?.find(x=>x.layer===4)?.clip?.left).toBeCloseTo(-360)
 movement.control.releaseInput?.('move')
 movement.control.end(committed)
 // Renderer still owns the old source while the committed fractional frame warms.
 movement.prepare({...props,active:false,document:committed},page.id,doc,[],doc,true,false,camera,[{tile,active:true,layer:0}])
 expect(movement.items(camera.view,committed)?.find(x=>x.layer===4)?.clip?.left).toBeCloseTo(-360)
 const undo=cloned?structuredClone(doc):doc
 if(mode==='history-hook'){ expect(movement.control.applyHistoryDocument).toBeTypeOf('function');movement.control.applyHistoryDocument!(undo) }
 const idle={...props,active:false,document:undo}
 movement.prepare(idle,page.id,undo,[],doc,true,false,camera,[{tile,active:true,layer:0}])
 const sprite=movement.items(camera.view,undo)?.find(x=>x.layer===4)
 expect(undo.nodes[board.id].transform[4]).toBe(-400)
 // A cleared sprite is correct; if retained, its pose must agree with the restored model.
 expect(sprite?.clip?.left??-400).toBeCloseTo(-400)
})
