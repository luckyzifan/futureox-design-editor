import {expect,it} from 'vitest'
import {Editor} from './engine'
import {blank,node,validateDocument} from './model'
import {setSketchOverlay,setSketchFlowOverlay,writeSketchBackdrop,writeSketchOverlayInteraction,writeSketchAlignment,sketchFlowOverlay,sketchOverlay,effectiveSketchOverlay,sketchBackdrop} from './sketch-overlay'
import {export_sketch_report_json,import_sketch_json} from './generated/design-kernel/design_kernel'
import {parseDocumentJson} from './document-compact-json'
import {unzipSync,strFromU8} from 'fflate'
const cases=[{interaction:0,backdrop:true},{interaction:2,backdrop:true},{interaction:2,backdrop:false},{interaction:undefined,backdrop:true},{interaction:undefined,backdrop:'empty'},{interaction:undefined,backdrop:false}] as const
it.each(cases)('#6668 per-trigger override interaction=$interaction backdrop=$backdrop',({interaction,backdrop})=>{
 const doc=blank('Flow backdrop override');doc.schemaVersion=39
 const home=node('frame',0,0,360,640),trigger=node('rectangle',12,20,80,50),other=node('rectangle',12,90,80,50),overlay=node('frame',420,0,200,120)
 home.name='Home';trigger.name='Trigger';other.name='Other';overlay.name='Overlay'
 home.children=[trigger.id,other.id]
 for(const n of [home,trigger,other,overlay])doc.nodes[n.id]=n
 doc.pages[0].children=[home.id,overlay.id]
 doc.prototype={interactions:{[trigger.id]:[{trigger:'click',actions:[{kind:'overlay',target:overlay.id,transitionStyle:'none'}]}],[other.id]:[{trigger:'click',actions:[{kind:'overlay',target:overlay.id,transitionStyle:'none'}]}]}}
 setSketchOverlay(doc,overlay.id,1)
 writeSketchBackdrop(doc,overlay,{enabled:true,color:'#000000',opacity:.4,blur:true,radius:8,saturation:1})
 setSketchFlowOverlay(doc,trigger,{toggle:true,closeExisting:true})
 writeSketchAlignment(doc,overlay,trigger,{layer:false,source:{x:.5,y:.5},overlay:{x:.5,y:.5},offset:{x:9,y:-4}})
 if(interaction!==undefined)writeSketchOverlayInteraction(doc,overlay,trigger,interaction)
 if(backdrop===true)writeSketchBackdrop(doc,overlay,{enabled:true,color:'#ff0000',opacity:.85,blur:false},trigger)
 if(backdrop==='empty')setSketchFlowOverlay(doc,trigger,{...sketchFlowOverlay(doc,trigger),backdrop:{}})
 const initial=effectiveSketchOverlay(doc,overlay,trigger)!
 const defaults=effectiveSketchOverlay(doc,overlay,other)!
 const [bytes,notices]=export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array,string[]]
 expect(bytes.byteLength).toBeGreaterThan(100)
 const files=unzipSync(bytes)
 const page=JSON.parse(strFromU8(files[Object.keys(files).find(k=>k.startsWith('pages/')&&k.endsWith('.json'))!]))
 const wire=page.layers.find((l:any)=>l.name==='Home').layers.find((l:any)=>l.name==='Trigger')
 expect(wire.flow.destinationArtboardID).toBeTruthy()
 const hasPrivate=interaction!==undefined||backdrop!==false
 const privateFields=wire.userInfo?.['com.futureox.design-kernel']?.sketchFlowOverlayOverrides
 if(hasPrivate){
  expect(privateFields).toBeDefined()
  if(interaction!==undefined)expect(privateFields.interaction).toBe(interaction)
  if(backdrop==='empty')expect(privateFields.backdrop).toEqual({})
 }else expect(privateFields).toBeUndefined()
 expect(wire.flow.overlayBackgroundInteraction).toBeUndefined()
 const reopened=parseDocumentJson(import_sketch_json(bytes)).document as NonNullable<ConstructorParameters<typeof Editor>[0]>
 validateDocument(reopened)
 const byName=(name:string)=>Object.values(reopened.nodes).find(n=>n.name===name)!
 const effective=effectiveSketchOverlay(reopened,byName('Overlay'),byName('Trigger'))!
 const defaulted=effectiveSketchOverlay(reopened,byName('Overlay'),byName('Other'))!
 expect.soft(effective.interaction).toBe(initial.interaction)
 expect.soft(sketchBackdrop(effective.backdrop,reopened)).toEqual(sketchBackdrop(initial.backdrop,doc))
 expect.soft(defaulted.interaction).toBe(defaults.interaction)
 expect.soft(sketchBackdrop(defaulted.backdrop,reopened)).toEqual(sketchBackdrop(defaults.backdrop,doc))
 expect.soft(sketchFlowOverlay(reopened,byName('Trigger'))).toMatchObject({toggle:true,closeExisting:true})
 expect.soft(sketchOverlay(reopened,byName('Overlay'))?.interaction).toBe(1)
 if(hasPrivate)expect.soft(notices).toContain('Sketch: flow-overlay-overrides-in-userInfo')
 else expect.soft(notices).not.toContain('Sketch: flow-overlay-overrides-in-userInfo')
 const cold=new Editor(reopened);cold.dispose()
})
