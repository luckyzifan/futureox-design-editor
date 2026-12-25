import {expect,it} from 'vitest'
import {blank,node,validateDocument} from './model'
import {insertInstance} from './components'
import {setSketchNodeBinding} from './sketch-node-bindings'
import {export_sketch_report_json} from './generated/design-kernel/design_kernel'
import {unzipSync,strFromU8} from 'fflate'
const wireID='DEADBEEF-DEAD-4BEE-8FED-DEADBEEF0001'
const cases=[
 {installed:true,kind:'navigate',expected:'target'},
 {installed:true,kind:'overlay',expected:'target'},
 {installed:false,kind:'navigate',expected:'target'},
 {installed:true,kind:'back',expected:'back'},
 {installed:true,kind:'navigate',automatic:true,expected:'automatic'},
 {installed:true,kind:'none',expected:''},
] as const
it.each(cases)('#6668 actual native destination $kind installed=$installed automatic=$automatic',({installed,kind,expected,...opts})=>{
 const doc=blank('Native IDs');doc.schemaVersion=43
 const target=node('frame',400,0,100,90), master=node('frame',0,0,120,80),hot=node('rectangle',10,8,45,30)
 target.name='Destination';master.name='Master';hot.name='Hotspot'
 master.component={variants:{},properties:{}}
 master.children=[hot.id];for(const n of [target,master,hot])doc.nodes[n.id]=n
 doc.pages[0].children=[target.id,master.id]
 if(installed)setSketchNodeBinding(doc,target,'sketchInstalledWireID',wireID)
 const id=insertInstance(doc,master.id,doc.pages[0].id,{x:160,y:120});doc.nodes[id].name='Instance'
 const actions=kind==='none'?[]:[{trigger:'click',actions:[kind==='back'?{kind:'back',transitionStyle:'none'}:{kind,target:target.id,transitionStyle:'none',...('automatic' in opts&&opts.automatic?{value:'sketch-auto-link-right'}:{})}]}]
 doc.nodes[id].instance!.overrides[hot.id]={prototypeInteractions:actions}
 validateDocument(doc)
 const [bytes]=export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array,string[]]
 const files=unzipSync(bytes)
 const page=JSON.parse(strFromU8(files[Object.keys(files).find(k=>k.startsWith('pages/')&&k.endsWith('.json'))!]))
 const targetWire=page.layers.find((l:any)=>l.name==='Destination')
 const inst=page.layers.find((l:any)=>l.name==='Instance')
 expect(targetWire.do_objectID).toBeTruthy()
 if(installed)expect(targetWire.do_objectID).toBe(wireID)
 expect(inst.overrideValues.find((v:any)=>v.overrideName.endsWith('_flowDestination'))?.value).toBe(expected==='target'?targetWire.do_objectID:expected)
})
