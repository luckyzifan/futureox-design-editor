import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank,node, type Network, type Point } from './model'
import { interfacePreference } from './interface-preference'
import { smoothJoinSelection } from './figma-vector-menu'
function fixture(reverseA:boolean,reverseB:boolean,straightB:boolean){
 const a={id:'a',x:60,y:60},b={id:'b',x:360,y:60},left={id:'left',x:10,y:10},right={id:'right',x:410,y:110}
 const nearA={x:50,y:60},farA={x:20,y:30},nearB={x:380,y:80},farB={x:390,y:100}
 const edgeA=reverseA?{id:'e1',from:a.id,to:left.id,c1:nearA,c2:farA}:{id:'e1',from:left.id,to:a.id,c1:farA,c2:nearA}
 const bCurved=reverseB?{id:'e2',from:right.id,to:b.id,c1:farB,c2:nearB}:{id:'e2',from:b.id,to:right.id,c1:nearB,c2:farB}
 const edgeB=straightB?{id:'e2',from:b.id,to:right.id}:bCurved
 const network:Network={vertices:[left,a,b,right],edges:[edgeA,edgeB],fillRule:'nonzero'}
 return {network,a,b,nearA,nearB:straightB?right:nearB}
}
function opposite(anchor:Point,existing:Point,bridge:Point){
 const ax=existing.x-anchor.x,ay=existing.y-anchor.y,bx=bridge.x-anchor.x,by=bridge.y-anchor.y
 expect(ax*by-ay*bx).toBeCloseTo(0,7);expect(ax*bx+ay*by).toBeLessThan(0)
}
for(const reverseA of [false,true]) for(const reverseB of [false,true]) for(const straightB of [false,true]) {
 test(`#6138 Smooth Join preserves adjacent authored geometry ${reverseA}/${reverseB}/${straightB}`,()=>{
  const pref=interfacePreference.getSnapshot();interfacePreference.set({uiMode:'figma'})
  const {network,a,b,nearA,nearB}=fixture(reverseA,reverseB,straightB)
  const doc=blank('Smooth join'),v=node('vector',0,0,420,140);v.network=network;doc.nodes[v.id]=v;doc.pages[0].children=[v.id]
  const editor=new Editor(doc)
  try{
   editor.select([v.id]);editor.set({tool:'vector',editingVertex:null,editingVertices:['a','b']})
   const before=editor.authoredDocument;expect(smoothJoinSelection(editor)).toBe(true)
   const after=editor.authoredDocument, joined=after.nodes[v.id].network!
   expect(joined.edges.slice(0,2)).toEqual(before.nodes[v.id].network!.edges)
   const bridge=joined.edges.find(e=>e.from==='a'&&e.to==='b')!
   expect(bridge.c1).toBeDefined();expect(bridge.c2).toBeDefined()
   opposite(a,nearA,bridge.c1!);opposite(b,nearB,bridge.c2!)
   expect(joined.curveModes?.a).toBe('asymmetric');expect(joined.curveModes?.b).toBe('asymmetric')
   editor.undo();expect(editor.authoredDocument).toEqual(before)
   editor.redo();expect(editor.authoredDocument).toEqual(after)
  }finally{editor.dispose();interfacePreference.set(pref)}
 })
}
