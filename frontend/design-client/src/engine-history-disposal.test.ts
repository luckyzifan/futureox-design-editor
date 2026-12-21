import { afterEach,expect,test,vi } from 'vitest'
import { Editor } from './engine'
import { Graph } from './kernel/graph'
import { GraphApi } from './generated/design-kernel/design_kernel'
import { blank,node,type DesignDocument } from './model'
afterEach(()=>vi.restoreAllMocks())
for(const [name,size,closeFirst] of [['shared-three',3,false],['explicit-close',3,true],['cap-ten',10,false]] as const){
 test(name+' tracks actual WASM GraphApi disposal on Editor teardown',()=>{
  const live=new Set<number>(), freed=new Set<number>(), seen=new WeakMap<GraphApi,number>()
  let opened=0, duplicate=0
  const opening=Graph.open.bind(Graph), releasing=GraphApi.prototype.free
  vi.spyOn(Graph,'open').mockImplementation(json=>{
   const g=opening(json),n=++opened
   seen.set(g.api,n);live.add(n)
   return g
  })
  vi.spyOn(GraphApi.prototype,'free').mockImplementation(function(this:GraphApi){
   const key=seen.get(this)
   if(key!==undefined){
    if(freed.has(key))duplicate++
    else {freed.add(key);live.delete(key)}
   }
   return releasing.call(this)
  })
  const f=Array.from({length:size},(_,i)=>{
   const d=blank('Edited tab '+i), shape=node('rectangle',10,20,30,40)
   shape.name='Before '+i;d.nodes[shape.id]=shape;d.pages[0].children=[shape.id]
   return {d,shape}
  })
  const e=new Editor(f[0].d), saved:DesignDocument[]=[]
  try {
   for(const [i,x] of f.entries()){
    if(i)e.load(x.d,false,false,true)
    e.change('Meaningful rename',(draft)=>{draft.nodes[x.shape.id].name='Changed '+i})
    expect(e.historyBackend).toBe('graph-api')
    expect(e.canUndo).toBe(true)
    saved.push(e.authoredDocument)
   }
   expect(opened).toBe(size)
   if(size===3){
    e.load(saved[0],false,false,true)
    expect(e.canUndo).toBe(true);e.undo();expect(e.authoredDocument.nodes[f[0].shape.id].name).toBe('Before 0')
    e.redo();expect(e.authoredDocument.nodes[f[0].shape.id].name).toBe('Changed 0')
    e.load(saved[2],false,false,true)
    expect(opened).toBe(3)
   }
   if(closeFirst) e.forgetDocumentHistory(f[1].d.id)
   const liveBefore=live.size
   expect(liveBefore).toBe(size===10?9:closeFirst?2:3)
   e.dispose();const after={live:live.size,freed:freed.size,duplicate}
   e.dispose();expect({live:live.size,freed:freed.size,duplicate}).toEqual(after)
   expect(e.authoredDocument.id).toBe(f.at(-1)!.d.id) // keep disposed editor reachable through measurement
   expect(after.live).toBe(0)
   expect(after.freed).toBe(size)
   expect(duplicate).toBe(0)
  }finally{
   for(const x of f)e.forgetDocumentHistory(x.d.id) // test cleanup only, after the observation
   e.dispose()
  }
 })
}
