import { sceneScale } from './scene-index'
import { gaussianRadii } from './renderer-surface-math'
import type { GpuNode, GpuScene, Rect } from './types'
import { intersect } from './types'

export type FilterRun = { node: GpuNode; sigma:number; support:number; bounds:Rect }

/** A shared separable filter is exact only if no two kernels can contribute
 * to the same pixel, including intermediate passes and the offscreen halo.
 * Keep the compiler's crop at the outside edge of each contributing region.
 * Only test a bounded number of pairs. An unproved stack stays isolated. */
export function independentFilters(scene: GpuScene, start:number, target:Rect) {
  let run: FilterRun | undefined
  const work: Rect[] = []
  let end = start
  for (; end < scene.roots.length; end++) {
    const n = scene.nodes[scene.roots[end]]
    if (!n || n.opacity <= 0) continue
    const fx=n.effects[0]
    if (!fx?.visible || n.effects.length !== 1 || (fx.kind!=='blur' && fx.kind!=='gaussian-blur') ||
        fx.gradientBlur || fx.zoomBlur || n.sketchLayerGaussian || n.gaussianRegion || n.sourceFilterField ||
        n.strokes.length || n.opacity!==1 || !n.fill?.rect || n.clip || n.mask || n.maskId || n.children.length ||
        n.blend!=='normal' || n.passthrough || n.fills.length!==1 || n.fills[0]?.kind!=='solid') break
    const sigma = fx.radius*sceneScale(n.matrix)/(fx.kind==='blur'?2:1)
    if (!(sigma>=.1 && sigma<=16) || run && (sigma!==run.sigma || fx.kind!==run.node.effects[0].kind)) break
    const support = run?.support ?? (fx.kind==='gaussian-blur' && sigma<=2 ? Math.ceil(3*sigma*2/Math.sqrt(Math.PI))
      : scene.integratedBlur && fx.kind==='blur' ? Math.ceil(sigma*2) : gaussianRadii(sigma).reduce((a,b)=>a+b,0))
    if (support < 1) break
    const r=n.fill.rect
    if (r.w<=0 || r.h<=0 || n.rect.w<=0 || n.rect.h<=0) break
    const full = {x:r.x-support,y:r.y-support,w:r.w+2*support,h:r.h+2*support}
    // A cropped source is safe only if its effects cannot reach the target
    // from beyond that edge. Otherwise preserve per-layer clamp semantics.
    const halo = {x:target.x-support,y:target.y-support,w:target.w+2*support,h:target.h+2*support}
    const needed = intersect(full,halo)
    if (needed.w && needed.h && !contains(n.rect,needed)) break
    const bounds = run ? union(run.bounds,n.rect) : {...n.rect}
    if (bounds.w>4096 || bounds.h>4096 || bounds.w*bounds.h>4_194_304 || work.length===4096) break
    run = { node:run?.node ?? n, sigma, support, bounds }
    work.push(full)
  }
  if (!run || work.length < 64) return
  work.sort((a,b)=>a.y-b.y)
  let checks = 0
  for (let i=0; i<work.length; i++) {
    const r=work[i]
    for(let j=i+1; j<work.length && work[j].y<r.y+r.h; j++){
      const b=work[j]
      if (++checks>250000 || (r.x<b.x+b.w && b.x<r.x+r.w)) return
    }
  }
  return { ...run, end }
}

function contains(r: Rect, q: Rect) {
  return r.x<=q.x && r.y<=q.y && r.x+r.w>=q.x+q.w && r.y+r.h>=q.y+q.h
}

function union(a:Rect,b:Rect):Rect {
  const x=Math.min(a.x,b.x), y=Math.min(a.y,b.y)
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y}
}
