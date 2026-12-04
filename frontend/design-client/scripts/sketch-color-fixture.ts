import {strToU8,zipSync} from 'fflate'

export const colorId = (n:number) => '56000000-0000-4000-8000-'+String(n).padStart(12,'0')
const rgba=(red:number,green:number,blue:number,alpha=1)=>({_class:'color',red,green,blue,alpha})
const colors=[rgba(1,0,0),rgba(0.214123456789,0.75,0.3,0.7),rgba(0,0,1,0)]
const id=colorId

export function sketchColors(colorSpace:1|2, borders=false) {
  const layer=(n:number,fill:object)=>({
    _class:'rectangle',do_objectID:id(n),name:'Paint'+n,isVisible:true,
    style:borders && n!==6
      ? {_class:'style',fills:[],miterLimit:10,borderOptions:{_class:'borderOptions',isEnabled:true,centerDashes:true,dashPattern:[]},
          borders:[{_class:'border',isEnabled:true,position:0,thickness:8,...fill}]}
      : {_class:'style',fills:[{_class:'fill',isEnabled:true,...fill}]},
    frame:{_class:'rect',x:0,y:48*(n-3),width:128,height:32},
    points:['{0, 0}','{1, 0}','{1, 1}','{0, 1}'].map(point=>({_class:'curvePoint',point,curveMode:1,cornerRadius:0})),
    exportOptions:{_class:'exportOptions',exportFormats:[{_class:'exportFormat',fileFormat:'png',name:'',scale:1}]},
  })
  const gradient=(colorInterpolation:number,radial=false)=>layer(colorInterpolation+(radial?7:3),{
    fillType:1,gradient:{_class:'gradient',gradientType:radial?1:0,from:radial?'{0.5, 0.5}':'{0, 0.5}',
      to:'{1, 0.5}',elipseLength:1,colorInterpolation,
      // The last border stop keeps nonzero alpha so Sketch's layer PNG
      // and SVG have the same 136 × 40 viewport, including the outer edge.
      stops:colors.map((color,i)=>({_class:'gradientStop',position:i/2,color:borders && i===2 ? {...color,alpha:0.2} : color})),
    },
  })
  const layers=[
    gradient(0),gradient(1),gradient(2),
    layer(6,{fillType:0,color:rgba(1.25,-0.05,0.625,0.75)}),
    layer(7,{fillType:0,color:rgba(0.844987654321,0.135792468,0.996,0.625)}),
    gradient(1,true),gradient(2,true),
  ]
  const page='pages/'+id(2)
  const files={
    'meta.json':{app:'com.bohemiancoding.sketch3',appVersion:'2026.4.1',version:197,compatibilityVersion:99,build:238420},
    'document.json':{_class:'document',do_objectID:id(1),colorSpace,
      pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:page}]},
    'user.json':{},
    [page+'.json']:{_class:'page',name:'Colors',do_objectID:id(2),layers},
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([key,data])=>[key,strToU8(JSON.stringify(data))])),
    {mtime:new Date(2026,0,1)})
}
