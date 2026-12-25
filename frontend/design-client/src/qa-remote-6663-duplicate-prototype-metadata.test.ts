import {expect,it,afterEach} from 'vitest'
import {Editor} from './engine'
import {blank,node} from './model'
import {interfacePreference} from './interface-preference'
import {writePrototypeDevicePreset,readPrototypeDevicePreset} from './prototype-presentation'
import {setSketchNodeBinding,readSketchNodeBinding} from './sketch-node-bindings'
import {writeSketchViewport,sketchViewport} from './sketch-prototype-viewport'
import {setSketchOverlay,setSketchFlowOverlay,sketchOverlay,sketchFlowOverlay} from './sketch-overlay'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
afterEach(()=>interfacePreference.set({uiMode:'figma'}))
const modes=(['figma','sketch'] as const).flatMap(layout=>[false,true].map(page=>({layout,page})))
it.each(modes)('#6663 $layout duplicate page=$page preserves five prototype bindings',({layout,page})=>{
 interfacePreference.set({uiMode:layout})
 const doc=blank('Copy prototype metadata');doc.schemaVersion=39
 const first=node('frame',0,0,393,852),button=node('rectangle',10,20,100,40),overlay=node('frame',450,0,300,200)
 first.name='Screen';overlay.name='Overlay';button.name='Button';first.children=[button.id];first.prototypeOverflow='vertical'
 for(const n of [first,button,overlay])doc.nodes[n.id]=n
 doc.pages[0].children=[first.id,overlay.id]
 doc.prototype={interactions:{[button.id]:[{trigger:'click',actions:[{kind:'overlay',target:overlay.id}]}]}}
 writePrototypeDevicePreset(doc,first,'iphone-16-pro')
 writeSketchViewport(doc,first.id,{name:'Custom',width:360,height:640})
 setSketchOverlay(doc,overlay.id,1)
 const f=JSON.stringify({overlayPositionType:'CENTER',overlayBackgroundInteraction:'CLOSE_ON_CLICK_OUTSIDE',overlayBackgroundAppearance:{backgroundType:'NONE'}})
 setSketchNodeBinding(doc,overlay,'figOverlayFrameSettings',f)
 setSketchFlowOverlay(doc,button,{interaction:2,toggle:true,closeExisting:true})
 const ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument),pageId=ed.state.page
  if(page)expect(ed.duplicatePage(pageId,layout)).toBe(true)
  else {ed.select([first.id,overlay.id]);ed.duplicate()}
  const after=ed.authoredDocument,roots=page?after.pages.find(p=>p.id!==pageId)!.children:ed.state.selection
  const firstCopy=roots.map(id=>after.nodes[id]).find(n=>n.prototypeOverflow==='vertical')!
  const overlayCopy=roots.map(id=>after.nodes[id]).find(n=>n.id!==firstCopy.id)!
  const buttonCopy=after.nodes[firstCopy.children[0]]
  expect(firstCopy.id).not.toBe(first.id)
  expect(sketchViewport(after,firstCopy)).toEqual(sketchViewport(doc,first))
  expect(readPrototypeDevicePreset(after,firstCopy)).toEqual(readPrototypeDevicePreset(doc,first))
  expect(sketchOverlay(after,overlayCopy)).toEqual(sketchOverlay(doc,overlay))
  expect(readSketchNodeBinding(after,overlayCopy,'figOverlayFrameSettings')).toBe(f)
  expect(sketchFlowOverlay(after,buttonCopy)).toEqual(sketchFlowOverlay(doc,button))
  expect(after.prototype!.interactions[buttonCopy.id][0].actions[0].target).toBe(overlayCopy.id)
  const cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(after)) as ConstructorParameters<typeof Editor>[0])
  try{expect(readSketchNodeBinding(cold.authoredDocument,cold.authoredDocument.nodes[overlayCopy.id],'figOverlayFrameSettings')).toBe(f)}finally{cold.dispose()}
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})
