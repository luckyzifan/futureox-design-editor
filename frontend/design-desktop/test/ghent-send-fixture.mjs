import { readFileSync } from 'node:fs'
import init, { export_sketch_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { layerId as id } from './ghent-ui-fixture.mjs'

export async function sendFixture() {
  await init({ module_or_path: readFileSync(new URL('../../design-client/public/kernel/design_kernel_bg.wasm', import.meta.url)) })
  const layer = (i,name,kind,x,y,width,height,children=[],extra={}) => ({
    id:id(i), name, kind, transform:[1,0,0,1,x,y], width,height,children:children.map(id),
    fills:kind==='section'?[]:[{kind:'solid',color:i%2===0?'#616cdf':'#f69f43'}], ...extra,
  })
  const nodes = [
    layer(2,'Art','frame',-40,50,260,180,[3,8]), layer(3,'Block','rectangle',10,20,60,40),
    layer(4,'Local','section',400,180,300,300,[5]),
    layer(5,'Existing','frame',30,40,80,150),
    layer(6,'Mark','frame',0,300,110,60,[],{component:{properties:{},variants:{}}}),
    layer(7,'Decoration','frame',160,300,160,60,[],{graphic:true}),
    layer(8,'Placed','frame',118,32,110,60,[],{instance:{componentId:id(6),propertyValues:{},overrides:{}}}),
    layer(11,'Remote','section',-300,-200,360,200,[12]),
    layer(12,'One','frame',50,50,80,100),
    layer(13,'Screen','frame',600,40,110,250),
  ]
  const pages = [{id:id(1),name:'Draft',children:[2,4,6,7].map(id),background:'#f5f5f5'},
    {id:id(10),name:'Archive',children:[11,13].map(id),background:'#f5f5f5'}]
  return export_sketch_json(JSON.stringify({schemaVersion:38,id:id(0),name:'Send',pages,nodes:Object.fromEntries(nodes.map(n=>[n.id,n]))}))
}
