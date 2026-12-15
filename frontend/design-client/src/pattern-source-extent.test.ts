import {test,expect} from 'vitest'
import {VectorEngine} from './generated/design-kernel/design_kernel'
import {blank,node,paint,defaultPatternTile} from './model'
for (const width of [2048,5120]) test('pattern includes both halves of a '+width+'px source',()=>{
 const doc=blank('Pattern source halves')
 doc.schemaVersion=38
 const source=node('frame',0,1000,width,200)
 source.fills=[paint('#ff0000')]
 const end=node('rectangle',width*.82,0,width*.18,200)
 end.fills=[paint('#0000ff')]
 source.children=[end.id]
 const target=node('rectangle',0,0,width,200)
 target.fills=[{...paint('#ffffff','pattern'),sourceNodeId:source.id,tile:{...defaultPatternTile(),mode:'grid',size:[width,200],scale:1,alignment:['center','center']}}]
 doc.nodes={[source.id]:source,[end.id]:end,[target.id]:target}
 doc.pages[0].children=[source.id,target.id]
 const engine=new VectorEngine()
 try{
   engine.load_document(JSON.stringify(doc))
   const pixels=engine.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:512,height:64,view:{x:0,y:0,zoom:512/width},transparent:true,rasterProfile:'analytic'}))
   const sample=(x:number)=>Array.from(pixels.slice((512*8+x)*4,(512*8+x)*4+4))
   expect(sample(32)).toEqual([255,0,0,255])
   expect(sample(460)).toEqual([0,0,255,255])
 }finally{engine.free()}
})
