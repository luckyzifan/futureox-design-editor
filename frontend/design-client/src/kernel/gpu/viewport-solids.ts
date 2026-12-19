import { analyticSolidLeaf, packAnalyticSolids, ANALYTIC_SOLID_FLOATS, ANALYTIC_SOLID_LIMIT, type AnalyticSolid } from './analytic-solid-batch'
import { exactBlendLattice } from './effect-region'
import type { GpuScene, Rect, Driver } from './types'

const SIDE = 16
const MIN_LEAVES = 128
const MAX_WORDS = 400_000
type Grid = Rect & { columns: number; count: number }
const plans = new WeakMap<Float32Array, Grid>()

/** A complete managed SDR root stack over its original constant page. Each
 * pixel sees exactly its own ordered subset. No unbounded per-pixel loops,
 * no blend approximations and no render-pass-sized intermediate per leaf. */
export function viewportSolids(scene: GpuScene, target: Rect, remaining: number,
  colour: (key:string) => readonly number[], alpha: (key:string) => number) {
  if (scene.roots.length < MIN_LEAVES || scene.coherentSamples || scene.interactionRetained ||
      scene.softwareRaster || scene.resolve || scene.presentation || scene.progressiveBlurRepair ||
      scene.zoomFocusNode || scene.interactionWindow || !exactBlendLattice([target]) ||
      target.w <= 0 || target.h <= 0 || !Number.isSafeInteger(remaining) || remaining < MIN_LEAVES) return
  const columns = Math.ceil(target.w / SIDE), rows = Math.ceil(target.h / SIDE), bins = rows * columns
  const limit = Math.min(MAX_WORDS, remaining * ANALYTIC_SOLID_FLOATS)
  if (bins * 4 + MIN_LEAVES * ANALYTIC_SOLID_FLOATS > limit) return
  const counts = new Uint8Array(bins), items: AnalyticSolid[] = []
  let references = 0
  for (const id of scene.roots) {
    const node = scene.nodes[id]
    // The native compiler leaves culled IDs in the original painter order.
    if (!node || node.opacity <= 0) continue
    if (node.analyticRegion || node.opaqueCoverage || node.tint || node.sourceFilterField ||
        node.previewSource || node.previewDynamic || !node.fill?.count) return
    const item = analyticSolidLeaf(node, target, Math.floor((scene.curves?.length || 0) / 4), colour, alpha)
    if (!item || item.alpha !== 1 || item.opacity !== 1 || !item.rgb.every(v => !Object.is(v,-0))) return
    const {x,y,w,h} = item.write
    const left = Math.floor((x-target.x)/SIDE), top = Math.floor((y-target.y)/SIDE)
    const right = Math.ceil((x+w-target.x)/SIDE), bottom = Math.ceil((y+h-target.y)/SIDE)
    references += (right-left)*(bottom-top)
    if ((items.length+1)*ANALYTIC_SOLID_FLOATS + bins*4 + Math.ceil(references/4)*4 > limit) return
    for (let row=top; row<bottom; row++) for (let col=left; col<right; col++)
      if (++counts[row*columns+col] > ANALYTIC_SOLID_LIMIT) return
    items.push(item)
  }
  if (items.length < MIN_LEAVES) return
  const first = items.length*ANALYTIC_SOLID_FLOATS
  const data = new Float32Array(first + bins*4 + Math.ceil(references/4)*4)
  for (let i=0;i<items.length;i+=ANALYTIC_SOLID_LIMIT)
    data.set(packAnalyticSolids(items.slice(i,i+ANALYTIC_SOLID_LIMIT)), i*ANALYTIC_SOLID_FLOATS)
  let offset = first + bins*4
  for (let i=0;i<bins;i++) {
    data[first+i*4] = offset
    offset += counts[i]
  }
  for (let i=0;i<items.length;i++) {
    const {x,y,w,h} = items[i].write
    const right = Math.ceil((x+w-target.x)/SIDE), bottom = Math.ceil((y+h-target.y)/SIDE)
    for (let row=Math.floor((y-target.y)/SIDE); row<bottom; row++)
      for (let col=Math.floor((x-target.x)/SIDE); col<right; col++) {
        const header=first+(row*columns+col)*4
        data[data[header]+data[header+1]++] = i
      }
  }
  const count = items.length
  plans.set(data, { ...target, columns, count })
  return { data, count }
}

export function viewportGrid(data: Float32Array, count:number, target:Rect) {
  const plan=plans.get(data)
  return plan?.count===count && target.x===plan.x && target.y===plan.y && target.w===plan.w && target.h===plan.h ? plan.columns : 0
}

// One invocation owns a pixel. Each index and offset is < 2^24, so the
// existing float word arena represents it exactly. Use the original area
// program and round-to-nearest paint arithmetic, including partial coverage.
export const viewportSolidWgsl = /* wgsl */ `
fn viewportSolid(p:vec2<f32>,local:vec2<u32>,base:u32)->vec4<f32>{
 let bin=(local.y/16u)*u32(u(10).x)+local.x/16u;
 let header=solidData[base+6u*u32(u(9).y)+bin];
 var acc=textureLoad(sourceA,vec2<i32>(0),0);
 for(var i=0u;i<min(48u,u32(header.y));i++){
  let pos=u32(header.x)+i;
  let item=base+6u*u32(solidData[base+pos/4u][pos%4u]);
  let place=solidData[item+4u];
  let write=vec4<f32>(place.yzw,solidData[item+5u].x);
  if(any(p<write.xy)||any(p>=write.xy+write.zw)){continue;}
  let coverage=analyticCoverageAt(p,solidData[item],solidData[item+1u],solidData[item+2u]);
  let pixel=analyticCovered(solidData[item+3u],place.x,coverage);
  acc=over(acc,mulRN4(pixel,vec4<f32>(1.)),0);
 }
 return acc;
}
`

export function canBatchSolids(driver: Driver, scene: GpuScene, optimized: boolean, frame?: { present: boolean; readback: boolean }) {
  return import.meta.env?.VITE_DESIGN_ANALYTIC_SOLID_BATCH!=='0' && optimized && driver.name==='webgpu' &&
    !!driver.managed && !driver.hdr && !driver.displayMath && !!driver.drawAnalyticSolids &&
    !!driver.analyticSolidsReady && !scene.coherentSamples && !scene.interactionRetained &&
    !scene.softwareRaster && !scene.resolve && !scene.presentation &&
    frame?.present===true && frame.readback!==true
}
