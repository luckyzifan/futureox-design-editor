import { strToU8, zipSync } from 'fflate'

export const gamutId = (n:number) => '57000000-0000-4000-8000-'+String(n).padStart(12,'0')
const rect = (x:number, y:number, width:number, height:number) => ({_class:'rect',x,y,width,height})
const rgba = (red:number,green:number,blue:number,alpha:number) => ({_class:'color',red,green,blue,alpha})

/** Columns are center, inside and outside. Rows are Classic, Perceptual
 * and Vibrant for a linear and then a radial border. The solid P3 fill
 * behind the partly transparent stroke must contribute in document space. */
export function gamutBorders(space:1|2, radius=0) {
  const layers = Array.from({length:18},(_,index)=>{
    const position = index%3, row = Math.floor(index/3)
    const gradient = {
      _class:'gradient', gradientType:row<3?0:1, colorInterpolation:row%3,
      from:row<3?'{0, 0.5}':'{0.5, 0.5}', to:'{1, 0.5}', elipseLength:1,
      stops:[rgba(1,0,0,1), rgba(0.214123456789,0.75,0.3,0.7), rgba(0,0,1,0.2)]
        .map((color,i)=>({_class:'gradientStop',position:i/2,color})),
    }
    return {
      _class:'rectangle', name:'Border'+index, do_objectID:gamutId(10+index),
      exportOptions:{_class:'exportOptions',shouldTrim:false,exportFormats:[{_class:'exportFormat',fileFormat:'png',name:'',scale:1}]},
      frame:rect(12+152*position,12+56*row,128,32),
      points:['{0, 0}','{1, 0}','{1, 1}','{0, 1}'].map(point=>({_class:'curvePoint',point,curveMode:1,cornerRadius:radius})),
      style:{
        _class:'style', miterLimit:10,
        borderOptions:{_class:'borderOptions',isEnabled:true,centerDashes:true,dashPattern:[]},
        fills:[{_class:'fill',isEnabled:true,fillType:0,color:rgba(0,1,0,0.6)}],
        borders:[{_class:'border',isEnabled:true,position,thickness:8,fillType:1,gradient}],
      },
    }
  })
  const frame={
    _class:'group',name:'Gamut',do_objectID:gamutId(3),groupBehavior:1,clippingBehavior:1,
    frame:rect(0,0,456,336),style:{_class:'style'},layers,
    exportOptions:{_class:'exportOptions',shouldTrim:false,exportFormats:[{_class:'exportFormat',fileFormat:'png',name:'',scale:1}]},
  }
  const page='pages/'+gamutId(2)
  const files={
    'meta.json':{app:'com.bohemiancoding.sketch3',appVersion:'2026.4.1',version:197,compatibilityVersion:99,build:238420},
    'document.json':{_class:'document',do_objectID:gamutId(1),colorSpace:space,
      pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:page}]},
    'user.json':{},[page+'.json']:{_class:'page',name:'Colors',do_objectID:gamutId(2),layers:[frame]},
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([key,data])=>[key,strToU8(JSON.stringify(data))])),
    {mtime:new Date(2026,0,1)})
}
