import { expect,test } from 'vitest'
import { Editor } from '../../engine'
import { blank,node,defaultLayout,validateDocument } from '../../model'
import { stampKeys,insertInstance } from '../../components'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin,parsePluginManifest } from './index'
test('auto layout membership respects eligible scene types and actual fields',async()=>{
 const d=blank('Layout mixin'),frame=node('frame',0,0,120,80),plain=node('frame',0,90,100,50),component=node('frame',140,0,120,80),r=node('rectangle',0,0,30,20),t=node('text',0,0,30,20),g=node('group',0,160,120,80),set=node('frame',400,0,120,80),grid=node('frame',400,90,120,80)
 frame.layout={...defaultLayout(),mode:'horizontal',gap:8,wrap:true,lineGap:3}
 component.name='Card';component.component={variants:{},properties:{}};component.layout={...defaultLayout(),mode:'vertical',gap:7}
 set.componentSet=true;set.layout={...defaultLayout(),mode:'horizontal'};grid.layout={...defaultLayout(),mode:'grid',columns:2};
 frame.children=[r.id,t.id];d.nodes={[frame.id]:frame,[plain.id]:plain,[component.id]:component,[r.id]:r,[t.id]:t,[g.id]:g,[set.id]:set,[grid.id]:grid}
 d.pages[0].children=[frame.id,plain.id,component.id,g.id,set.id,grid.id];d.schemaVersion=10;stampKeys(d,component.id);const inst=insertInstance(d,component.id,d.pages[0].id,{x:200,y:150})
 const e=new Editor(validateDocument(d)),before=encodeDocumentBinary(e.authoredDocument),messages:any[]=[]
 const ids=[frame.id,plain.id,component.id,inst,set.id,grid.id,r.id,t.id,g.id]
 const keys=['layoutMode','layoutWrap','itemSpacing','paddingTop','paddingLeft','counterAxisAlignContent','counterAxisSpacing','primaryAxisSizingMode','counterAxisSizingMode','primaryAxisAlignItems','counterAxisAlignItems']
 const main=`const ids=${JSON.stringify(ids)},keys=${JSON.stringify(keys)}; figma.ui.postMessage(ids.map(id=>{const n=figma.getNodeById(id);return {type:n.type,mode:n.layoutMode,values:keys.map(k=>k in n),itemSpacing:n.itemSpacing,removed:n.removed,unknown:'nonexistentAutoLayoutProperty' in n}}));figma.closePlugin()`
 const manifest=parsePluginManifest({name:'Auto layout membership',id:'qa.auto.layout.membership',api:'1.0.0',main:'code.js',editorType:['figma'],networkAccess:{allowedDomains:['none']}})
 try{const h=await openPlugin(e,{manifest,main,ui:null},{onPostMessage:m=>messages.push(m)});try{
 const rows=messages[0]
 expect(rows.map((r:any)=>r.type)).toEqual(['FRAME','FRAME','COMPONENT','INSTANCE','COMPONENT_SET','FRAME','RECTANGLE','TEXT','GROUP'])
 for(const row of rows.slice(0,6))expect(row.values).toEqual(keys.map(()=>true))
 for(const row of rows.slice(6))expect(row.values).toEqual(keys.map(()=>false))
 expect(rows[0]).toMatchObject({mode:'HORIZONTAL',itemSpacing:8})
 expect(rows[1].mode).toBe('NONE');expect(rows[5].mode).toBe('GRID')
 expect(rows[2]).toMatchObject({mode:'VERTICAL',itemSpacing:7})
 expect(rows.every((r:any)=>r.unknown===false)).toBe(true)
 expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{h.close()}}finally{e.dispose()}
})
