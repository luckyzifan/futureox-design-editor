import {expect,test,vi} from 'vitest'
import {Editor} from './engine'
import {blank,node} from './model'
import {allParents,worldMatrix,multiply,inverse,apply} from './geometry'
import {VectorEngine} from './generated/design-kernel/design_kernel'

function fixture(affine=false){
 const d=blank(),board=node('frame',0,0,600,400),frame=node('frame',20,30,90,20),child=node('rectangle',23,0,67,20),master=node('frame',900,0,80,40)
 if(affine)board.transform=[.9,.1,-.2,1.1,5.125,-3.375]
 board.clip=true;frame.clip=true;child.constraints={horizontal:'scale',vertical:'center',referenceWidth:90,referenceHeight:20}
 frame.children=[child.id];board.children=[frame.id];master.component={variants:{},properties:{}}
 d.schemaVersion=16;d.nodes=Object.fromEntries([board,frame,child,master].map(n=>[n.id,n]));d.pages[0].children=[board.id,master.id]
 return {d,board,frame,child}
}

test('a GPU-only move seeds the resolved translation plan before release without publishing or re-resolving layout',()=>{
 const f=fixture(),e=new Editor(f.d),id=f.child.id,oracle=new Editor(f.d)
 const calls=vi.spyOn(VectorEngine.prototype,'resolve_components_patch')
 try{
  for(const editor of [e,oracle]){editor.select([id]);editor.begin('Move')}
  const before=e.state.doc,move={ids:[id],point:{x:79,y:40},force:false,preserveParent:false}
  const patches={[id]:{transform:[1,0,0,1,25,0] as typeof f.child.transform}}
  calls.mockClear();expect(e.canvasMovePreview(patches,move).retainsParents).toBe(true)
  expect(e.state.doc).toBe(before);expect(calls).not.toHaveBeenCalled()
  expect(e.preview(patches,move)).toBe(true);expect(calls).not.toHaveBeenCalled()
  oracle.preview(patches,move);expect(e.state.doc).toEqual(oracle.state.doc)
  e.commit();const final=e.state.doc;e.undo();expect(e.state.doc).toEqual(before);e.redo();expect(e.state.doc).toEqual(final)
 }finally{calls.mockRestore();e.dispose();oracle.dispose()}
})

test.each([false,true])('same-parent placement reuses its resolved base and matches the uncached native path (affine=%s)',affine=>{
 const f=fixture(affine),a=new Editor(f.d),b=new Editor(f.d),id=f.child.id
 const calls=vi.spyOn(VectorEngine.prototype,'resolve_components_patch')
 try{
  for(const e of [a,b]){e.select([id]);e.begin('Move')}
  const original=a.state.doc,parents=allParents(original),parent=worldMatrix(original,f.frame.id,parents),start=worldMatrix(original,id,parents)
  let settled=false,afterFirst=0
  for(const [dx,dy] of [[0,22],[3,24],[8,29],[15,31],[4,0],[1,25],[8,28]]){
   const world=multiply([1,0,0,1,dx,dy],start),transform=multiply(inverse(parent),world)
   const point=apply(world,{x:33.5,y:10}),move={ids:[id],point,force:false,preserveParent:false},patch={[id]:{transform}}
   const converted=a.canvasMovePreview(patch,move)
   expect(a.preview(patch,move)).toBe(true)
   const aCalls=calls.mock.calls.length
   if(settled&&dy>20&&dx!==1)expect(aCalls).toBe(afterFirst)
   // Independent oracle: force the old complete placement/layout route.
   delete (b as any).transaction.movePreview
   expect(b.preview(patch,move)).toBe(true)
   expect(a.state.doc).toEqual(b.state.doc)
   expect(a.state.doc.nodes[id].fills).toEqual(original.nodes[id].fills)
   if(settled&&dy>20&&dx!==1)expect(converted.retainsParents).toBe(true)
   afterFirst=calls.mock.calls.length;settled=dy>20
  }
  a.commit();b.commit();expect(a.state.doc).toEqual(b.state.doc)
  const final=a.state.doc;a.undo();expect(a.state.doc).toEqual(original);a.redo();expect(a.state.doc).toEqual(final)
 }finally{calls.mockRestore();a.dispose();b.dispose()}
})

test('instance-owned children cannot request a reparent fallback that will not happen',()=>{
 const f=fixture(),instance=node('frame',700,200,90,20)
 f.frame.component={variants:{},properties:{}}
 instance.instance={componentId:f.frame.id,overrides:{},propertyValues:{}}
 f.d.nodes[instance.id]=instance;f.d.pages[0].children.push(instance.id)
 const editor=new Editor(f.d)
 try{
  const child=Object.values(editor.state.doc.nodes).find(n=>n.instanceOrigin?.owner===instance.id&&n.instanceOrigin.source===f.child.id)!
  expect(child).toBeDefined();editor.select([child.id]);editor.begin('Move')
  expect(editor.canvasMovePreservesParents([child.id],{x:300,y:200})).toBe(true)
 }finally{editor.dispose()}
})

test('undo followed by another ordinary reparent uses a complete resident delta',()=>{
 const f=fixture(),e=new Editor(f.d),full=vi.spyOn(VectorEngine.prototype,'resolve_components_full')
 try{
  e.select([f.child.id]);const original=e.state.doc
  const move={ids:[f.child.id],point:{x:100,y:90},force:false,preserveParent:false}
  e.begin('First move');e.preview({[f.child.id]:{transform:[1,0,0,1,40,50]}},move);e.commit();e.undo()
  expect(e.state.doc).toEqual(original);full.mockClear()
  e.begin('Second move');expect(e.preview({[f.child.id]:{transform:[1,0,0,1,45,55]}},move)).toBe(true)
  expect(full).not.toHaveBeenCalled();e.cancel();expect(e.state.doc).toEqual(original)
 }finally{full.mockRestore();e.dispose()}
})

test('two-layer drag queries reuse fixed topology without enumerating the document', () => {
  const document = blank()
  const count = Number(process.env.FUTUREOX_DRAG_BENCH_NODES || 300)
  for (let i = 0; i < count; i++) {
    const layer = node('rectangle', i * 4, 0, 3, 3)
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  const editor = new Editor(document)
  try {
    let scans = 0
    const base = editor.state.doc
    const nodes = new Proxy(base.nodes, {
      ownKeys(target) { scans++; return Reflect.ownKeys(target) },
    })
    editor.set({ doc: { ...base, nodes } })
    const ids = base.pages[0].children.slice(0, 2)
    editor.select(ids)
    editor.begin('Move')
    const source = editor.state.doc
    const move = (dx: number) => {
      const patches = Object.fromEntries(ids.map(id => {
        const transform = [...source.nodes[id].transform] as typeof source.nodes[string]['transform']
        transform[4] += dx
        return [id, { transform }]
      }))
      return editor.canvasMovePreview(patches, { ids, point: { x: dx, y: 2 }, force: false, preserveParent: false }, true)
    }
    for (let i = 0; i < 4; i++) move(i)
    scans = 0
    const durations: number[] = []
    for (let i = 0; i < 32; i++) {
      const start = performance.now()
      const result = move(i % 2 === 0 ? i : -i)
      durations.push(performance.now() - start)
      expect(result.retainsParents).toBe(true)
    }
    if (process.env.FUTUREOX_DRAG_BENCH_NODES) {
      durations.sort((a, b) => a - b)
      console.log('multi-drag-query', JSON.stringify({ count, scans, samples: durations.length, medianMs: durations[16], p95Ms: durations[30] }))
    }
    expect(scans).toBe(0)
    expect(editor.state.doc).toBe(source)
    editor.cancel()
  } finally { editor.dispose() }
})

test('one hundred rigid group siblings preserve authored poses, placement and undo', () => {
  const document = blank(), frame = node('frame', 28, 12, 760, 440), group = node('group', 37, 20, 700, 420)
  const leaves = Array.from({ length: 104 }, (_, i) =>
    node(i % 2 ? 'rectangle' : 'ellipse', 12 * (i % 20), 24 * Math.floor(i / 20), 14, 11))
  frame.children = [group.id]
  group.children = leaves.map(leaf => leaf.id)
  document.pages[0].children = [frame.id]
  document.nodes = Object.fromEntries([frame, group, ...leaves].map(item => [item.id, item]))
  const ids = group.children.slice(2, 102).reverse()
  const baseline = new Editor(document), candidate = new Editor(document)
  try {
    for (const editor of [baseline, candidate]) { editor.select(ids); editor.begin('Move') }
    const original = candidate.state.doc
    for (const [dx, dy] of [[.37, .31], [55.3, 30.8], [-12.08, 4.25]]) {
      const patches = Object.fromEntries(ids.map(id => {
        const pose = [...original.nodes[id].transform] as typeof leaves[number]['transform']
        pose[4] += dx
        pose[5] += dy
        return [id, { transform: pose }]
      }))
      const move = { ids, point: { x: 40 + dx, y: 50 + dy }, force: false, preserveParent: false }
      for (const [editor, on] of [[baseline, false], [candidate, true]] as const) {
        vi.stubEnv('VITE_DESIGN_RIGID_SIBLING_SELECTION', on ? '1' : '')
        expect(editor.canvasMovePreview(patches, move, true).retainsParents).toBe(true)
        expect(editor.preview(patches, move)).toBe(true)
      }
      expect(candidate.state.doc).toEqual(baseline.state.doc)
      expect(candidate.state.doc.nodes[group.id]).toBe(original.nodes[group.id])
    }
    for (const editor of [baseline, candidate]) expect(editor.commit()?.status).toBe('committed')
    const settled = candidate.state.doc
    expect(settled).toEqual(baseline.state.doc)
    candidate.undo(); expect(candidate.state.doc).toEqual(original)
    candidate.redo(); expect(candidate.state.doc).toEqual(settled)
  } finally {
    vi.unstubAllEnvs()
    baseline.dispose()
    candidate.dispose()
  }
})
