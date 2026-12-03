import { readFileSync } from 'node:fs'
import init, { export_sketch_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'

export const stackId = n => '81510A00-D211-4984-A922-'+String(n).padStart(12,'0')
export async function stackFixture() {
  await init({module_or_path: readFileSync(new URL('../../design-client/public/kernel/design_kernel_bg.wasm',import.meta.url))})
  const obj = (i, name, x, y, width, height, color, children = [], extra = {}) => ({
    id:stackId(i), name, kind: children.length ? 'frame' : 'rectangle',
    transform:[1,0,0,1,x,y], width, height, children:children.map(stackId),
    fills:[{kind:'solid',color}], ...extra,
  })
  const items = [10,11,12,13,14,15,16,17]
  const colors = ['#ef6883','#e98342','#dfad32','#57bb80','#61c3ce','#3d91de','#6550df','#ac58dc']
  const layout = {mode:'horizontal',gap:14,lineGap:12,padding:[10,10,10,10],wrap:true,justify:'start',align:'start'}
  const nodes = [
    obj(2,'Harbor',0,0,230,176,'#ffffff',items,{layout,clip:true}),
    ...items.map((id,j)=>obj(id,'Row '+(j+1),10+(j%3)*74,10+Math.floor(j/3)*52,60,40,colors[j])),
    obj(3,'Port',265,0,230,176,'#ffffff',items.map(n=>n+10),{layout:{...layout,mode:'vertical',gap:12,lineGap:14},clip:true}),
    ...items.map((id,j)=>obj(id+10,'Col '+(j+1),10+Math.floor(j/3)*74,10+(j%3)*52,60,40,colors[j])),
    obj(4,'Token',0,216,76,48,'#6159f3',[],{radii:[12,12,12,12]}),
  ]
  return export_sketch_json(JSON.stringify({id:stackId(0),schemaVersion:38,name:'Harbor',
    pages:[{id:stackId(1),name:'Stacks',children:[2,3,4].map(stackId),background:'#f5f5f5'}],
    nodes:Object.fromEntries(nodes.map(n=>[n.id,n]))}))
}
