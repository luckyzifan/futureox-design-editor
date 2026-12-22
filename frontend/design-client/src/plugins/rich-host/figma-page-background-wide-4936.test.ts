import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { defaultColorSettings } from '../../color'
import { Editor } from '../../engine'
import { blank, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { openPlugin, pluginBundleFromZip } from './index'
const cases=[
  {name:'hex', value:'#808080', alpha:1, channel:128/255},
  {name:'P3 alpha', value:'color(display-p3 0.55 0.55 0.55 / 0.75)', alpha:.75, channel:.55},
  {name:'Rec2020 alpha', value:'color(rec2020 0.5 0.5 0.5 / 0.75)', alpha:.75, channel:.55},
]
it.each(cases.flatMap(c=>['fresh','FD cold'].map(mode=>({...c,mode}))))('$name $mode canvas color matches the real renderer',async({value,alpha,channel,mode})=>{
  const d=blank('Managed page background');d.schemaVersion=3;d.rasterProfile='figma'
  d.colorManagement={...defaultColorSettings(),documentSpace:'display-p3'}
  d.pages[0].background=value
  const live=mode==='fresh'?d:decodeDocumentBinary(encodeDocumentBinary(d)) as DesignDocument
  const oracle=new VectorEngine(); let first:number[]
  try{
    oracle.load_document(JSON.stringify(live))
    first=Array.from(oracle.render_rgba(JSON.stringify({pageId:live.pages[0].id,width:4,height:4,view:{x:0,y:0,zoom:1},transparent:false,rasterProfile:'figma'})).slice(0,4))
  }finally{oracle.free()}
  const ed=new Editor(live)
  const bundle=await pluginBundleFromZip(zipSync({
    'manifest.json':strToU8(JSON.stringify({name:'Managed backgrounds',id:'local.profile.page',api:'1.0.0',main:'code.js',networkAccess:{allowedDomains:['none']}})),
    'code.js':strToU8('figma.notify(JSON.stringify({profile:figma.root.documentColorProfile, paint:figma.currentPage.backgrounds[0]})); figma.closePlugin()'),
  }))
  try {
    const out:string[]=[]
    const h=await openPlugin(ed,bundle,{onNotify:x=>out.push(x)});h.close()
    expect(out).toHaveLength(1)
    const observed=JSON.parse(out[0])
    expect(first[0]).toBeGreaterThan(50)
    expect(observed.profile).toBe('DISPLAY_P3')
    expect(observed.paint.opacity).toBeCloseTo(alpha,4)
    for (const k of ['r','g','b']) expect(Math.abs(observed.paint.color[k]-channel)).toBeLessThan(.014)
  }finally{ed.dispose()}
})
