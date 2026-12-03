import { readFileSync } from 'node:fs'
import init, { export_sketch_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'

// Public, synthetic geometry shared by the Sketch and Electron UI checks.
export const layerId = i => `731EE4BA-3C6F-4DD5-9B97-${String(i).padStart(12,'0')}`
const node = (i, name, kind, x, y, width, height, children, color, extra) => ({
  id: layerId(i), name, kind, transform: [1, 0, 0, 1, x, y], width, height,
  children: children.map(layerId), fills: color ? [{kind:'solid', color}] : [],
  ...extra,
})

export async function ghentUIFixture() {
  await init({ module_or_path: readFileSync(new URL('../../design-client/public/kernel/design_kernel_bg.wasm', import.meta.url)) })
  const nodes = [
    node(2, 'Art', 'frame', 0, 0, 280, 260, [3,4], '#ffffff', {clip:true}),
    node(3, 'Panel', 'rectangle', 16, 22, 208, 190, [], '#625aff', {radii:[12,12,12,12]}),
    node(4, 'Chip', 'rectangle', 40, 54, 110, 65, [], '#ff9e68'),
    node(5, 'Stack', 'frame', 330, 0, 315, 240, [6,9], '#ffffff', {clip:true, layout:{
      mode:'horizontal', gap:15, padding:[10,10,10,10], justify:'start', align:'start'}}),
    node(6, 'Nest', 'frame', 10, 10, 128, 140, [7,8], '#e6e5fb', {clip:true}),
    node(7, 'Spot', 'rectangle', 16, 25, 48, 48, [], '#ffac64'),
    node(8, 'Accent', 'rectangle', 16, 95, 96, 24, [], '#625aff'),
    node(9, 'Strip', 'rectangle', 153, 10, 64, 140, [], '#84dacc'),
    node(10, 'Wash', 'rectangle', 30, 328, 280, 168, [], '#e83b5e', {sketchFade:{
      enabled:true, radial:false, from:[0,.5], to:[1,.5], ellipse:0,
      stops:[{position:0,alpha:1},{position:1,alpha:0}]}}),
  ]
  return export_sketch_json(JSON.stringify({ id:layerId(0), name:'Atelier', schemaVersion:38,
    pages:[{id:layerId(1),name:'Shapes',children:[2,5,10].map(layerId),background:'#f5f5f5'}],
    nodes:Object.fromEntries(nodes.map(n => [n.id,n])) }))
}
