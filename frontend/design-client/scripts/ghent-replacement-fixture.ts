import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { variantFixture, variantId as id } from './ghent-variant-fixture.ts'

export function replacementFixture() {
  const files = unzipSync(variantFixture(false))
  const key='pages/'+id(2)+'.json'
  const page=JSON.parse(strFromU8(files[key]))
  const doc=JSON.parse(strFromU8(files['document.json']))
  const box=(x:number,y:number,width:number,height:number)=>({_class:'rect',x,y,width,height})
  const shape=(n:number,x:number,name:string,width:number)=>({
    _class:'rectangle',do_objectID:id(n),name,frame:box(x,8,width,54),
    style:{_class:'style',fills:[{_class:'fill',fillType:0,isEnabled:true,
      color:{_class:'color',red:0,green:0,blue:0,alpha:1}}]},
    exportOptions:page.layers[1].exportOptions,
  })
  page.layers.push({
    _class:'group',name:'Toolbar',groupBehavior:1,do_objectID:id(40),frame:box(20,240,210,80),
    layers:[shape(41,0,'Left',20),shape(42,32,'Chip',96),shape(43,150,'Right',20)],
  })
  doc.layerStyles={_class:'sharedStyleContainer',objects:[{
    _class:'sharedStyle',do_objectID:id(50),name:'Mint',
    value:{_class:'style',fills:[{_class:'fill',fillType:0,isEnabled:true,
      color:{_class:'color',red:0,green:1,blue:1,alpha:1}}]},
  }]}
  files[key]=strToU8(JSON.stringify(page))
  files['document.json']=strToU8(JSON.stringify(doc))
  return zipSync(files,{mtime:new Date(2026,0,1)})
}
