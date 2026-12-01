import { expect, test } from 'vitest'
import { blank,node,defaultLayout,defaultSizing } from './model'
import { gridAxisSpans,gridOverlayCells,gridOverlayPlan,gridOverlayRectangles } from './grid-overlay'
import { layout_grid_frame_json } from './generated/design-kernel/design_kernel'
test('grid spans are provided by the actual WASM section packer',()=>{
  expect(gridAxisSpans([100,60,100]).spans).toEqual([{start:0,end:100},{start:160,end:260}])
})
test('all solved grid cells are highlighted, without treating another column as a gap',()=>{
  const d=blank(),f=node('frame',0,0,180,160)
  f.layout={...defaultLayout(),mode:'grid',columns:2,gap:10,lineGap:20,padding:[0,0,0,0]}
  d.nodes[f.id]=f;d.pages[0].children=[f.id]
  for(const [x,y,w,h] of [[0,0,80,60],[95,0,80,80],[0,100,80,50],[95,100,80,50]]){const c=node('rectangle',x,y,w,h);d.nodes[c.id]=c;f.children.push(c.id)}
  expect(gridOverlayRectangles(d,f.id).map(({x,y,width,height})=>({x,y,width,height}))).toEqual([
    {x:0,y:0,width:85,height:80},{x:95,y:0,width:85,height:80},
    {x:0,y:100,width:85,height:50},{x:95,y:100,width:85,height:50}])
  const plan = gridOverlayPlan(d, f.id)!
  const full = JSON.parse(layout_grid_frame_json(JSON.stringify(d), f.id))
  expect({ cols: plan.cols, rows: plan.rows, padding: plan.padding }).toEqual(full)
  expect(gridOverlayCells(plan, { x: 100, y: 105, width: 20, height: 30 }))
    .toEqual(gridOverlayRectangles(d, f.id).slice(-1))
})
test('grid overlay projection preserves nested Hug auto-layout cards and centered Hug text children',()=>{
  const d=blank(),f=node('frame',0,0,220,140)
  f.layout={...defaultLayout(),mode:'grid',columns:2,gap:12,lineGap:16,align:'stretch',padding:[8,8,8,8]}
  const card=node('frame',8,8,90,72)
  card.layout={...defaultLayout(),mode:'vertical',gap:6}
  card.sizing={...defaultSizing(),width:'hug',height:'hug'}
  const inner=node('rectangle',0,0,64,40)
  card.children=[inner.id]
  const label=node('text',110,8,80,24)
  label.text='标题'
  label.sizing={...defaultSizing(),width:'hug',height:'hug'}
  if(label.textStyle)label.textStyle={...label.textStyle,align:'center'}
  f.children=[card.id,label.id]
  d.nodes[f.id]=f;d.nodes[card.id]=card;d.nodes[inner.id]=inner;d.nodes[label.id]=label
  d.pages[0].children=[f.id]
  const plan=gridOverlayPlan(d,f.id)!
  const full=JSON.parse(layout_grid_frame_json(JSON.stringify(d),f.id))
  expect({cols:plan.cols,rows:plan.rows,padding:plan.padding}).toEqual(full)
})
