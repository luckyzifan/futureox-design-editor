import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, effect, validateDocument, defaultLayoutGrid, type DesignNode, type GradientBlur } from './model'
import { scaleSubtreePatches } from './selection-scale'
import { defaultVectorBrush } from './vector-brush'
import { insertInstance, stampKeys } from './components'
const gradient:GradientBlur={start:[10,0],end:[10,40],startCount:.4,endCount:2,smooth:true}
function fixture(){
 const doc=blank('Scale offsets and gradients');doc.schemaVersion=43
 const text=node('text',0,0,100,40);text.text='AB';text.textRuns=[{start:0,end:1,fontSize:12,baselineOffset:6},{start:1,end:2,fontSize:12,baselineOffset:-4}]
 const active=node('rectangle',110,0,40,40);active.effects=[{...effect('blur'),radius:10,gradientBlur:structuredClone(gradient)}]
 const inactive=node('rectangle',160,0,40,40);inactive.effects=[{...effect('blur'),radius:20,inactiveGradientBlur:{baseRadius:10,parameters:structuredClone(gradient)}}]
 doc.nodes={[text.id]:text,[active.id]:active,[inactive.id]:inactive};doc.pages[0].children=[text.id,active.id,inactive.id]
 return {doc,text,active,inactive}
}
test.each([.5,2,4])('K scales signed baseline shift, not just font size at %sx',factor=>{
 const {doc,text}=fixture();const patch=scaleSubtreePatches(doc,[text.id],factor,{x:0,y:0})[text.id]
 expect(patch.textRuns?.map(r=>[r.fontSize,r.baselineOffset])).toEqual([[12*factor,6*factor],[12*factor,-4*factor]])
})
test.each([.5,2,4])('K keeps active gradient geometry and effective radii proportional at %sx',factor=>{
 const {doc,active}=fixture();const patch=scaleSubtreePatches(doc,[active.id],factor,{x:0,y:0})[active.id]
 const fx=patch.effects![0],r=fx.gradientBlur!
 expect([fx.radius*r.startCount,fx.radius*r.endCount]).toEqual([4*factor,20*factor])
 expect([r.start,r.end]).toEqual([[10*factor,0],[10*factor,40*factor]])
 expect([r.startCount,r.endCount,r.smooth]).toEqual([.4,2,true])
})
test.each([.5,2,4])('K keeps inactive gradient geometry and stored base radius proportional at %sx',factor=>{
 const {doc,inactive}=fixture();const patch=scaleSubtreePatches(doc,[inactive.id],factor,{x:0,y:0})[inactive.id]
 const fx=patch.effects![0],saved=fx.inactiveGradientBlur!
 expect(fx.radius).toBe(20*factor)
 expect(saved.baseRadius).toBe(10*factor)
 expect([saved.parameters.start,saved.parameters.end]).toEqual([[10*factor,0],[10*factor,40*factor]])
 expect([saved.parameters.startCount,saved.parameters.endCount]).toEqual([.4,2])
})
test('real Editor K transaction validates and undo/redo preserves text and gradient state',()=>{
 const {doc,text,active,inactive}=fixture();validateDocument(doc)
 const editor=new Editor(doc)
 try {
  editor.select([text.id,active.id,inactive.id]);const before=JSON.stringify(editor.authoredDocument)
  expect(editor.scaleSelection(4,0)).toBe(true)
  const after=editor.authoredDocument
  expect(after.nodes[text.id].textRuns?.[0].baselineOffset).toBe(24)
  expect(after.nodes[active.id].effects[0].gradientBlur?.end).toEqual([40,160])
  expect(after.nodes[inactive.id].effects[0].inactiveGradientBlur?.baseRadius).toBe(40)
  validateDocument(JSON.parse(JSON.stringify(after)))
  editor.undo();expect(JSON.stringify(editor.authoredDocument)).toBe(before)
  editor.redo();expect(JSON.stringify(editor.authoredDocument)).toBe(JSON.stringify(after))
 }finally{editor.dispose()}
})
test('K clamps model limits and preserves signed offsets, ratios and Sketch ramp data',()=>{
 const {doc,text,active,inactive}=fixture()
 text.textRuns![0].baselineOffset=4000;text.textRuns![1].baselineOffset=-4000
 active.effects[0].kind='gaussian-blur';active.effects[0].radius=900
 const ramp=active.effects[0].gradientBlur!
 ramp.start=[9e6,-9e6];ramp.end=[-9e6,9e6];ramp.sketch={shape:'radial',ellipse:2,stops:[{offset:0,strength:.2},{offset:1,strength:1}]}
 inactive.effects[0].inactiveGradientBlur!.baseRadius=900
 const patches=scaleSubtreePatches(doc,[text.id,active.id,inactive.id],4,{x:0,y:0})
 expect(patches[text.id].textRuns?.map(r=>r.baselineOffset)).toEqual([4096,-4096])
 const fx=patches[active.id].effects![0];expect(fx.radius).toBe(1000);expect(fx.gradientBlur?.start).toEqual([1e7,-1e7]);expect(fx.gradientBlur?.end).toEqual([-1e7,1e7])
 expect(fx.gradientBlur?.sketch).toEqual(ramp.sketch)
 expect(patches[inactive.id].effects?.[0].inactiveGradientBlur?.baseRadius).toBe(1000)
})
test('#6138 K scales instance child pathOffset, textPath, vectorBrush and layout grids through overrides',()=>{
 const line={fillRule:'nonzero' as const,vertices:[{id:'a',x:0,y:0},{id:'b',x:10,y:0}],edges:[{id:'e',from:'a',to:'b'}]}
 const square={fillRule:'nonzero' as const,vertices:[{id:'a',x:0,y:0},{id:'b',x:10,y:0},{id:'c',x:10,y:10},{id:'d',x:0,y:10}],
  edges:[{id:'ab',from:'a',to:'b'},{id:'bc',from:'b',to:'c'},{id:'cd',from:'c',to:'d'},{id:'da',from:'d',to:'a'}]}
 const doc=blank('scale instance child placement fields');doc.schemaVersion=43
 const main=node('frame',0,0,120,120);main.fills=[];main.component={variants:{},properties:{}}
 main.layoutGrids=[{...defaultLayoutGrid(),axis:'column',count:12,gutter:8,margin:4,sectionSize:undefined}]
 const offset=node('vector',0,0,20,20);offset.network=structuredClone(square);offset.pathOffset=4
 const text=node('text',0,0,40,20);text.text='Hi';text.fontSize=12
 text.textPath={network:structuredClone(line),offset:5,normal:3,reverse:false}
 const brushed=node('vector',0,0,20,20);brushed.network=structuredClone(line)
 brushed.vectorBrush=defaultVectorBrush(square);brushed.vectorBrush.width=16;brushed.vectorBrush.spacing=24;brushed.vectorBrush.scatter=2
 const grid=node('frame',0,0,60,60);grid.fills=[]
 grid.layoutGrid={...defaultLayoutGrid(),axis:'column',count:4,gutter:8,margin:4}
 main.children=[offset.id,text.id,brushed.id,grid.id]
 doc.nodes={[main.id]:main,[offset.id]:offset,[text.id]:text,[brushed.id]:brushed,[grid.id]:grid}
 doc.pages[0].children=[main.id];stampKeys(doc,main.id)
 const instanceId=insertInstance(doc,main.id,doc.pages[0].id,{x:200,y:0})
 const patch=scaleSubtreePatches(doc,[instanceId],4,{x:200,y:0})[instanceId]
 const overrides=patch.instance!.overrides
 const key=(n:DesignNode)=>n.componentKey||n.id
 expect(overrides[key(offset)].pathOffset).toBe(16)
 const scaledPath=overrides[key(text)].textPath as NonNullable<DesignNode['textPath']>
 expect(scaledPath.offset).toBe(20);expect(scaledPath.normal).toBe(12);expect(scaledPath.network.vertices[1]).toMatchObject({x:40,y:0})
 const scaledBrush=overrides[key(brushed)].vectorBrush as NonNullable<DesignNode['vectorBrush']>
 expect(scaledBrush.width).toBe(64);expect(scaledBrush.spacing).toBe(96);expect(scaledBrush.scatter).toBe(8)
 expect(scaledBrush.source.vertices[1]).toMatchObject({x:40,y:0})
 expect(overrides[key(grid)].layoutGrid).toMatchObject({gutter:32,margin:16,count:4})
 const rootOverride=overrides.$root as {layoutGrids?:Array<Record<string,unknown>>}
 expect(rootOverride.layoutGrids?.[0]).toMatchObject({gutter:32,margin:16,count:12})
 const next=structuredClone(doc);Object.assign(next.nodes[instanceId],structuredClone(patch))
 expect(validateDocument(JSON.parse(JSON.stringify(next)))).toEqual(next)
})
