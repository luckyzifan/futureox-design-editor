import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint,defaultLayout,defaultTextStyle,stroke} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromFiles} from './index'
import {nodeInspectorCss} from '../../automation/export'

async function bundle(code:string){
 const files={
  'manifest.json':JSON.stringify({name:'Inspector CSS surface',id:'qa.inspector-css',api:'1.0.0',main:'code.js',editorType:['figma']}),
  'code.js':code,
 }
 return pluginBundleFromFiles(Object.entries(files).map(([name,body])=>({name,size:Buffer.byteLength(body),text:async()=>body})))
}
it('quotes remain intact; the two compound small caps properties remain distinct',()=>{
 const d=blank('local text CSS'),label=node('text',0,0,130,22),rect=node('rectangle',3,4,40,34)
 label.text='Test';label.fontSize=18;label.textStyle={...defaultTextStyle(),textCase:'smallCaps'}
 rect.fills=[{...paint('#0268ab'),kind:'linear',stops:[{offset:0,color:'#0268ab'},{offset:1,color:'#cc8844'}]}]
 rect.strokes=[stroke('#010203',2)]
 d.nodes[label.id]=label;d.nodes[rect.id]=rect;d.pages[0].children=[label.id,rect.id]
 const txt=nodeInspectorCss(d,d.pages[0].id,label.id), shape=nodeInspectorCss(d,d.pages[0].id,rect.id)
 expect(txt).toMatchObject({'font-size':'18px','font-variant-caps':'small-caps','text-transform':'none'})
 expect(shape).toMatchObject({width:'40px',height:'34px'})
 expect(shape['background-image']).toContain('linear-gradient')
 expect(shape.border??shape.outline).toContain('solid')
})
it('collection reads just the requested frame declarations despite its large child count',()=>{
 const d=blank('no subtree codegen'),frame=node('frame',0,0,340,220)
 frame.layout={...defaultLayout(),mode:'horizontal',gap:12,padding:[6,8,10,12]}
 d.nodes[frame.id]=frame;d.pages[0].children=[frame.id]
 for(let i=0;i<226;i++){
  const c=node('rectangle',i*2,0,4,4);c.fills=[paint('#a1b2c3')];frame.children.push(c.id);d.nodes[c.id]=c
 }
 const css=nodeInspectorCss(d,d.pages[0].id,frame.id)
 expect(css).toMatchObject({width:'340px',height:'220px',display:'flex',gap:'12px 12px'})
 expect(Object.values(css).join(' ')).not.toContain('#a1b2c3')
})
it('plugin may read another page and sees staged changes without committing during the read',async()=>{
 const d=blank('local pages'),first=d.pages[0],second=blank('other').pages[0]
 d.pages.push(second)
 const rect=node('rectangle',0,0,64,31)
 rect.fills=[paint('#116688')]
 d.nodes[rect.id]=rect;second.children=[rect.id]
 const e=new Editor(d)
 try {
  const before=encodeDocumentBinary(e.authoredDocument)
  const b=await bundle(`(async function(){
   const x=await figma.getNodeByIdAsync(${JSON.stringify(rect.id)})
   console.log(JSON.stringify(await x.getCSSAsync()))
   x.resize(79,35)
   console.log(JSON.stringify(await x.getCSSAsync()))
  })()`)
  const p=await openPlugin(e,b)
  try {
   expect(JSON.parse(p.logs[0])).toMatchObject({width:'64px',height:'31px'})
   expect(JSON.parse(p.logs[1])).toMatchObject({width:'79px',height:'35px'})
   expect(p.flushes).toBe(1)
   expect(e.state.page).toBe(first.id)
   e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  }finally{p.close()}
 }finally{e.dispose()}
})
