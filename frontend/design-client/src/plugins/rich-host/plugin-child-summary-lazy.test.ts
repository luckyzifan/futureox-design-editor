import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
const manifest=parsePluginManifest({name:'Child identity and lazy readback',id:'qa.child.identity.readback',api:'1.0.0',main:'code.js',editorType:['figma'],networkAccess:{allowedDomains:['none']}})
for(const n of [3,513,1025])for(const nested of [false,true])it('child identity, properties and mutations '+n+' nested '+nested,async()=>{
 const d=blank(),p=node('frame',0,0,200,200),q=node('frame',300,0,200,200),ids:string[]=[]
 d.nodes[p.id]=p;d.nodes[q.id]=q;d.pages[0].children=[p.id,q.id]
 for(let i=0;i<n;i++){const c=node(i===n-1?'ellipse':'rectangle',i%80,i%60,5,7);c.name='Child '+i;c.visible=i%5!==0;d.nodes[c.id]=c;ids.push(c.id)}
 if(nested)p.children=ids.slice();else d.pages[0].children.push(...ids)
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument),m:any[]=[]
 try{
 const h=await openPlugin(e,{manifest,ui:null,main:`
 (()=>{
 const page=figma.currentPage,p=figma.getNodeById('${p.id}'),q=figma.getNodeById('${q.id}'),parent=${nested?'p':'page'}
 const list=parent.children, kid=figma.getNodeById('${ids[n-1]}'), first=figma.getNodeById('${ids[0]}'), middle=figma.getNodeById('${ids[Math.floor(n/2)]}')
 const orig=[list.indexOf(kid),list.indexOf(first),list.indexOf(middle),list[list.length-1]===kid, parent.children[list.length-1]===kid]
 const read=[kid.type,kid.name,kid.visible,first.visible,middle.type,middle.name]
 q.appendChild(kid)
 const moved=q.children[0]===kid&&kid.parent===q&&parent.children.indexOf(kid)===-1
 kid.visible=false
 const edited=q.children[0].visible===false&&q.children[0].type==='ELLIPSE'
 parent.insertChild(0,kid)
 const restored=parent.children[0]===kid&&kid.parent===parent&&q.children.length===0&&!kid.visible
 middle.remove()
 const removed=figma.getNodeById(middle.id)===null&&parent.children.indexOf(middle)===-1
 figma.ui.postMessage({orig,read,moved,edited,restored,removed,order:parent.children.map(c=>c.id)})
 figma.closePlugin()
 })()
 `},{onPostMessage:x=>m.push(x)})
 try{
 expect(m).toHaveLength(1);const r=m[0],offset=nested?0:2
 expect(r.orig).toEqual([n-1+offset,offset,Math.floor(n/2)+offset,true,true])
 expect(r.read).toEqual(['ELLIPSE','Child '+(n-1),(n-1)%5!==0,false,'RECTANGLE','Child '+Math.floor(n/2)])
 expect([r.moved,r.edited,r.restored,r.removed]).toEqual([true,true,true,true])
 const order=[ids[n-1],...(nested?[]:[p.id,q.id]),...ids.slice(0,n-1).filter(id=>id!==ids[Math.floor(n/2)])]
 expect(r.order).toEqual(order)
 const after=encodeDocumentBinary(e.authoredDocument),cold=validateDocument(decodeDocumentBinary(after))
 expect(nested?cold.nodes[p.id].children:cold.pages[0].children).toEqual(order);expect(cold.nodes[ids[n-1]].visible).toBe(false);expect(cold.nodes[ids[Math.floor(n/2)]]).toBeUndefined()
 e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{h.close()}
 }finally{e.dispose()}
})
