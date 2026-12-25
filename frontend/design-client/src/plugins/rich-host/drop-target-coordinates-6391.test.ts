import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
test('drop target coordinates are local to editable rotated frame, page fallback otherwise',async()=>{
 const d=blank(),frame=node('frame',0,0,100,100),locked=node('frame',500,100,80,80),shape=node('rectangle',700,100,60,60)
 frame.transform=[0,1,-1,0,300,100];frame.fills=[paint('#ffffff')];locked.fills=[paint('#ffffff')];locked.locked=true
 for(const n of [frame,locked,shape])d.nodes[n.id]=n;d.pages[0].children=[frame.id,locked.id,shape.id]
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument)
 const b={manifest:parsePluginManifest({id:'qa.drop.coordinates',name:'Local drop',api:'1.0.0',main:'code.js',editorType:['figma']}),ui:null,main:`figma.on('drop',e=>{figma.notify(JSON.stringify({id:e.node.id,x:e.x,y:e.y,ax:e.absoluteX,ay:e.absoluteY}));return false})`}
 const run=await openPlugin(e,b)
 try{
  const args={files:[{name:'test.svg',type:'image/svg+xml',base64:Buffer.from('<svg/>').toString('base64')}]}
  const cases=[[260,130,frame.id,30,40],[520,120,e.state.page,520,120],[720,120,e.state.page,720,120],[950,950,e.state.page,950,950]] as const
  for(const [x,y,id,lx,ly] of cases){
   expect(await run.dispatchUiDrop(args,x,y,{})).toBe(true)
   expect(JSON.parse(run.notifications.at(-1)!)).toMatchObject({id,x:lx,y:ly,ax:x,ay:y})
  }
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==','base64'))
  expect(await run.dispatchPngDrop('local.png',png,260,130,()=>true)).toBe(true)
  expect(JSON.parse(run.notifications.at(-1)!)).toMatchObject({id:frame.id,x:30,y:40,ax:260,ay:130})
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{run.close();e.dispose()}
})
