import { SurfaceAllocationSite } from '../../../../design-desktop/src/render-surface-ledger.mjs'
import type { GpuRendererHost, Surface } from './renderer-surface-math'
import { independentFilters } from './viewport-filters'
import { noteViewportBatch, viewportSolids } from './viewport-solids'

// One cursor per root pass. A rejected or overlapping stack must not be
// planned again from every following node (quadratic for dense artwork).
export function viewportRuns(host: GpuRendererHost) {
  const { scene,driver } = host
  let next = 0
  return (start:number,target:Surface) => {
    if (start<next || target.logicalBounds || !driver.drawAnalyticSolids || scene.roots.length-start<64) return
    const remaining=driver.analyticSolidRemaining?.() ?? 0
    if (remaining<128) return
    // The compiler keeps the page roster when camera culling removed
    // the first few leaves. Classify the first actual contributing leaf.
    let visible=start
    while (visible<scene.roots.length && !(scene.nodes[scene.roots[visible]]?.opacity>0)) visible++
    next=visible
    const node=scene.nodes[scene.roots[visible]]
    if (!node) return
    const filtered=!!node?.effects.some(fx=>fx.visible)
    if (filtered && !['blur','gaussian-blur'].includes(node.effects[0]?.kind)) return
    next = visible + 64
    const run=filtered ? independentFilters(scene,start,target.rect) : undefined
    if (filtered && !run) return
    if (run && host.displayFilterActive(run.sigma*2)) return
    const rect=run?.bounds ?? target.rect
    if (host.surfaceNeedsAdmission(rect,run ? 3 : 1) ||
        run && (host.surfaceNeedsAdmission(target.rect) || host.overBudget(16*(3*rect.w*rect.h+target.rect.w*target.rect.h)))) return
    const plan=viewportSolids(scene,rect,remaining,v=>host.color(v),v=>host.alpha(v),
      {start,end:run?.end ?? scene.roots.length,filtered})
    if (!plan) return
    next=plan.end
    host.checkFrameCurrent()
    const out=host.acquire(rect,false,false,SurfaceAllocationSite.passOutput,78)
    let painted=false
    try {
      const source=run ? host.empty(rect) : target
      try {
        painted=driver.drawAnalyticSolids(out.texture,source.texture,rect,undefined,undefined,plan.data,plan.count,false)
      } finally { if (run) host.release(source) }
    } finally { if (!painted) host.release(out) }
    if (!painted) return
    if (start===0 && plan.end===scene.roots.length) noteViewportBatch(scene)
    host.passPixels+=rect.w*rect.h
    host.fastWork.add('analyticSolidBatches')
    host.fastWork.add('analyticSolidNodes',plan.count)
    if (!run) {
      host.release(target)
      return {target:out,end:plan.end}
    }
    return resolveFilter(host,run,target,out)
  }
}

async function resolveFilter(host:GpuRendererHost, run:NonNullable<ReturnType<typeof independentFilters>>, target:Surface, input:Surface) {
  let filtered: Surface | undefined
  try {
    const fx=run.node.effects[0]
    filtered=fx.kind==='gaussian-blur' ? await host.spatialBlur(input,run.node,fx)
      : await host.foregroundBlur(input,run.node,fx,run.sigma)
    host.checkFrameCurrent()
    const composed:Surface=host.compose(filtered,target)
    host.release(target)
    return {target:composed,end:run.end}
  } finally {
    if (filtered && filtered!==input) host.release(filtered)
    host.release(input)
  }
}
