import {expect,it} from 'vitest'
import {strToU8,zipSync} from 'fflate'
import {parseDocumentJson} from './document-compact-json'
import {import_sketch_json} from './generated/design-kernel/design_kernel'
const frame=(_class:string,id:string,name:string,x=0,layers:unknown[]=[])=>({_class,do_objectID:id,name,frame:{_class:'rect',x,y:0,width:120,height:80},layers})
const sourceFlow={_class:'flow',destinationArtboardID:'TARGET-A',interactionTrigger:2,animationType:1,duration:.45,animationTiming:2,maintainScrollPosition:true}
const fixture=(destination:string,template:boolean)=>{
 const hot={...frame('MSImmutableHotspotLayer','HOT','Hotspot'),...(template?{flow:sourceFlow}:{})}
 const master={...frame('symbolMaster','MASTER','Card',0,[hot]),symbolID:'SYMBOL'}
 const instance={...frame('symbolInstance','INSTANCE','Instance',160),symbolID:'SYMBOL',overrideValues:[{_class:'overrideValue',overrideName:'HOT_flowDestination',value:destination}]}
 return zipSync({'meta.json':strToU8(JSON.stringify({appVersion:'99.1',version:146})),'document.json':strToU8(JSON.stringify({_class:'document',do_objectID:'DOC',colorSpace:0,currentPageIndex:0,pages:[{_class:'MSJSONFileReference',_ref:'pages/PAGE'}]})),'user.json':strToU8('{}'),'pages/PAGE.json':strToU8(JSON.stringify({_class:'page',do_objectID:'PAGE',name:'Page',layers:[frame('artboard','TARGET-A','Target A',300),frame('artboard','TARGET-B','Target B',480),master,instance]}))})
}
it.each(['TARGET-B','back','automatic'])('#6668 native destination inheritance $destination',(destination)=>{
 const doc=parseDocumentJson(import_sketch_json(fixture(destination,true))).document
 const original=doc.prototype!.interactions.HOT[0]
 expect(original).toMatchObject({trigger:'hover',actions:[{kind:'navigate',target:'TARGET-A',transitionStyle:'slide-left',durationMs:450,easingCurve:'ease-out',transitionPreserveScroll:true}]})
 const events=doc.nodes.INSTANCE.instance!.overrides.HOT.prototypeInteractions
 expect(events).toMatchObject([{trigger:'hover',actions:[{kind:destination==='back'?'back':'navigate',...(destination==='back'?{}:{target:destination==='automatic'?'HOT':'TARGET-B'}),transitionStyle:'slide-left',durationMs:450,easingCurve:'ease-out',transitionPreserveScroll:true}]}])
})
it('#6668 native empty destination is explicitly disabled',()=>{
 const doc=parseDocumentJson(import_sketch_json(fixture('',true))).document
 expect(doc.nodes.INSTANCE.instance!.overrides.HOT.prototypeInteractions).toEqual([])
})
it('#6668 no source flow retains click default',()=>{
 const doc=parseDocumentJson(import_sketch_json(fixture('TARGET-B',false))).document
 expect(doc.nodes.INSTANCE.instance!.overrides.HOT.prototypeInteractions).toEqual([{trigger:'click',actions:[{kind:'navigate',target:'TARGET-B',transitionStyle:'none'}]}])
})
