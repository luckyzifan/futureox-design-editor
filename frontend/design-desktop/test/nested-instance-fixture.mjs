import { createRequire } from 'node:module'
const {zipSync,strToU8}=createRequire(new URL('../../design-client/package.json',import.meta.url))('fflate')
export const id = n => '77000000-0000-4000-8000-' + String(n).padStart(12,'0')
export const member = 'pages/'+id(1)
const rect = (x,y,width,height) => ({_class:'rect',x,y,width,height})
const relative = {horizontalSizing:3,verticalSizing:3,horizontalPins:0,verticalPins:0,resizingConstraint:63}
const style = (r, auto, ink) => ({
  _class:'style', corners:{_class:'MSImmutableStyleCorners',style:0,radii:[r],prefersConcentric:auto},
  fills:ink ? [{_class:'fill',fillType:0,isEnabled:true,color:{
    _class:'color',red:+(ink==='red'),green:+(ink==='green'),blue:+(ink==='blue'),alpha:1,
  }}] : [],
})
const master = (n, frame, radius, color, child) => ({
  _class:'symbolMaster',name:'Main'+n,frame, do_objectID:id(n),symbolID:id(n+1000),
  groupBehavior:1,clippingBehavior:1,allowsOverrides:true,style:style(radius,true,color),layers:[child],
})
const place = (n, component, frame, radius) => ({
  _class:'symbolInstance',do_objectID:id(n),name:'Placed'+n,symbolID:id(component+1000),
  frame, scale:1, overrideValues:[],style:style(radius,true), ...relative,
})

export function nestedInstanceFixture(scaled = false) {
  const face = {
    _class:'rectangle', do_objectID:id(101),name:'Face',frame:rect(2,2,28,28),style:style(6,true,'blue'),
    points:['{0, 0}','{1, 0}','{1, 1}','{0, 1}'].map(point=>({_class:'curvePoint',point,cornerRadius:6,curveMode:1})),
    ...relative,
  }
  const badge = master(100,rect(0,0,32,32),8,'red',face)
  const outer = master(104,rect(0,96,64,64),20,'green',place(105,100,rect(4,4,44,48),16))
  if (scaled) {
    badge.style.corners.prefersConcentric = false
    outer.layers[0].scale = 1.5
    delete outer.layers[0].style
  }
  const panel = {
    _class:'group',do_objectID:id(109),name:'Tile',frame:rect(80,96,104,104),
    groupBehavior:1,clippingBehavior:2,style:style(30,false),
    layers:[place(110,104,rect(5,10,88,76),25)],
    exportOptions:{_class:'exportOptions',shouldTrim:false,exportFormats:[{
      _class:'exportFormat',name:'',fileFormat:'png',scale:1,absoluteSize:0,visibleScaleType:0,namingScheme:0,
    }]},
  }
  const data = {
    'meta.json':{version:197,compatibilityVersion:99,appVersion:'2026.4.1',build:238420,app:'com.bohemiancoding.sketch3'},
    'document.json':{_class:'document',do_objectID:id(0),colorSpace:1,
      pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:member}]},
    'user.json':{},
    [member+'.json']:{_class:'page',name:'Badges',do_objectID:id(1),layers:[badge,outer,panel]},
  }
  return zipSync(Object.fromEntries(Object.entries(data).map(([key,value])=>[key,strToU8(JSON.stringify(value))])),
    {mtime:new Date(2026,0,1)})
}
