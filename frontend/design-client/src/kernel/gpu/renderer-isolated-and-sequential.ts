import { rational_large_tent_kernel_rgba, rational_tent_kernel_rgba } from '../../generated/design-kernel/design_kernel'
import { sourceBitmap } from '../../source-bitmap'
import { isKernelErrorCode, KERNEL_ERROR_CODES } from '../error-codes'
import { isRecoverablePreviewBudget } from '../preview-budget-recovery'
import { SurfaceAllocationSite } from '../../../../design-desktop/src/render-surface-ledger.mjs'
import { planDisplayMaterialSource } from './display-material-source'
import { exactBlendLattice } from './effect-region'
import { exactFilterKey, fullSampleCoverage } from './horizontal-filter-cache'
import { completeFilterAxisSupport } from './opaque-filter'
import { prefixAlignedRgbStrip, prefixAlignedStrip } from './prefix-band'
import {sameSurface, type Surface, type GpuRendererHost } from './renderer-surface-math'
import { sceneScale as scale } from './scene-index'
import { planSequentialDisplay, type SequentialDisplayPlan } from './sequential-display-plan'
import { shadowFilterRegion } from './shadow-filter-region'
import { PREFIX_SCRATCH_BYTES } from './texture-prefix'
import { intersect, parameters, rect, type GpuNode, type GpuScene, type PathMesh, type Rect, type Texture } from './types'
export async function streamIsolatedFilter(this: GpuRendererHost, n: GpuNode, targets: Surface[], clip?: Surface[]): Promise<Surface[] | undefined>  {
    const effects = n.effects.filter(e => e.visible)
    const radius = effects[0] ? effects[0].radius * scale(n.matrix) : 0
    if (!this.optimized || !this.driver.managed || this.driver.displayMath || !this.driver.maskRegion ||
        !this.driver.sequentialSampleResolve || !this.scene.integratedBlur || this.displayFilterActive(radius) ||
        !this.filterSourceSupported(n,true,true) ||
        effects.length !== 1 || effects[0].gradientBlur ||
        !(effects[0].kind === 'blur' || effects[0].kind === 'shadow' && effects[0].spread === 0 &&
          this.driver.exactShadowOver) ||
        n.fills.some(p => p.kind !== 'solid' && p.kind !== 'image')) return
    const wholeCandidate = import.meta.env.VITE_DESIGN_WHOLE_IMAGE_FILTER !== '0'
    const displayRadiusEligible = n.blend === 'normal' && effects[0].kind === 'blur' && !effects[0].gradientBlur
    const boundedShadow = effects[0].kind === 'shadow' && radius > 512 && radius <= 4096 &&
      this.driver.captureDisplay === true && !this.driver.hdr &&
      !!this.driver.uploadBoundedShadowKernel && Number.isSafeInteger(this.driver.boundedShadowPacketMaxDimension) &&
      this.driver.boundedShadowPacketMaxDimension! > 0
    const largeShadow = effects[0].kind === 'shadow' && radius > 2048 && radius <= 4096 && (boundedShadow ||
      import.meta.env.VITE_DESIGN_LARGE_SHADOW_TENT === '1' && import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX_LARGE === '1' &&
      import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX === '1')
    if (!(radius > 0 && (radius <= 2048 || largeShadow))) return
    const kernelOperator = boundedShadow ? 'rational-shadow-tent' : largeShadow ? 'rational-large-tent' : 'rational-tent'
    const kernelBytes = () => largeShadow ? rational_large_tent_kernel_rgba(radius) : rational_tent_kernel_rgba(radius)
    const output = intersect(n.rect, targets[0].rect)
    if (!output.w || !output.h) return targets
    const shadow = effects[0].kind === 'shadow'
    const filterOutput = shadow ? shadowFilterRegion(n.rect, output,
      n.matrix[0] * effects[0].x + n.matrix[2] * effects[0].y,
      n.matrix[1] * effects[0].x + n.matrix[3] * effects[0].y) : output
    if (!filterOutput) return
    const reach = Math.ceil(radius) + 1
    let input = intersect(n.rect, {x:filterOutput.x-reach,y:filterOutput.y-reach,w:filterOutput.w+reach*2,h:filterOutput.h+reach*2})
    // A finite solid leaf is exactly transparent outside its compiled coverage
    // rectangle. Do not raster/filter thousands of known-zero halo rows. Keep
    // the original output and tent denominator: absent source texels are +0,
    // not edge-clamped samples or a renormalized smaller filter.
    const sourceBounds=[...(n.fill.count?[n.fill.rect]:[]),...n.strokes.filter(s=>s.path.count).map(s=>s.path.rect)]
    if (!n.children.length && sourceBounds.length && [...n.fills,...n.strokes.map(s=>s.paint)].every(p => !p.visible || p.kind === 'solid' &&
        this.color(p.color).every(Number.isFinite) && Number.isFinite(this.alpha(p.color)) && Number.isFinite(p.opacity)) &&
        exactBlendLattice(sourceBounds)) {
      const left=Math.min(...sourceBounds.map(r=>r.x)),top=Math.min(...sourceBounds.map(r=>r.y))
      const right=Math.max(...sourceBounds.map(r=>r.x+r.w)),bottom=Math.max(...sourceBounds.map(r=>r.y+r.h))
      const supported = intersect(input, {x:left,y:top,w:right-left,h:bottom-top})
      if (supported.w && supported.h) {
        // The prefix operator retains its original in-source output contract;
        // keep transparent padding between coverage and the requested result.
        const x = Math.min(supported.x, filterOutput.x), y = Math.min(supported.y, filterOutput.y)
        input = intersect(input, { x, y, w: Math.max(supported.x + supported.w, filterOutput.x + filterOutput.w) - x,
          h: Math.max(supported.y + supported.h, filterOutput.y + filterOutput.h) - y })
      }
    }
    if (!exactBlendLattice([input, output]) || input.w > 8192 || input.h > 8192) return
    const material = this.filterSourceSupported(n) ? await this.streamDisplayMaterial(n, targets, input, output, clip) : undefined
    if (material) return material
    if (this.interactionCapturing || this.scene.interactionRetained) return
    if (radius < (wholeCandidate && effects[0].kind === 'blur' ? 32 : 64)) return
    const staticIdentity = this.staticImageFilterIdentity(n, input, output, radius)
    if (staticIdentity) {
      this.staticImageBlurEligible++
      // Peek only. A cache hit must not upload the source or allocate H/table
      // scratch before discovering the already-completed exact result.
      const image = this.images.get(staticIdentity.imageKey)
      const source = image && this.staticImageBlurs.source(image.texture, staticIdentity.descriptor.uri, staticIdentity.descriptor.policy)
      const borrowed = source && this.staticImageBlurs.borrow(source, staticIdentity.key, input, output,
        this.driver.completedResourceEpoch, this.driver.resourceEpoch)
      if (borrowed) {
        this.used.add(borrowed.plane.texture); this.touch(borrowed.plane.texture)
        try {
          for (let sample = 0; sample < 4; sample++) {
            await this.reclaimForSurface(targets[sample].rect)
            targets[sample] = this.merge(borrowed.plane, targets[sample], n.blend, n.opacity, clip?.[sample])
          }
          this.staticImageBlurHits++; this.staticImageBlurPixels += output.w * output.h
          this.sampleIndex = undefined; this.orderedEffectLayers++
          return targets
        } finally { borrowed.release() }
      }
      // Only a complete large-tile miss retires the single old slot. Narrow
      // edge tiles never enter this branch, so cannot evict the reusable first
      // tile. Release before cold H/table allocation rather than after it.
      this.staticImageBlurs.clear()
      this.staticImageBlurs.collect(this.driver.completedResourceEpoch)
    }
    // A scene containing only >2048 shadows lacks the legacy prefix feature
    // bit. Prepare only after source/window admission; no scratch is allocated
    // until the ordinary byte check at the first encoded filter pass.
    if (largeShadow && this.driver.name === 'webgpu') {
      await this.driver.prepareFilters?.(true)
      this.checkFrameCurrent()
    }
    // Reserve room for the persistent horizontal result and four RGBA strips.
    await this.reclaimScratch(filterOutput.w*input.h*16 + input.w*64*16*4)
    const alignBands = this.driver.name === 'webgpu' && this.prefixAllowed &&
      import.meta.env.VITE_DESIGN_PREFIX_ALIGNED_STRIPS !== '0' &&
      !this.filterKernel(kernelOperator, radius, kernelBytes).texture.prefixRationalUnsupported
    // Shadow assembly consumes alpha only. If the existing rational prefix
    // cannot accelerate this fractional kernel, avoid three unused exact RGB
    // reducers. Retain RGBA storage/copies and the same H->V rounding boundary.
    const filterChannels = shadow && radius > 512 &&
      (boundedShadow || import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX === '1' && import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX_LARGE === '1' ||
        !Number.isInteger(radius) && import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX !== '1' &&
        this.filterKernel(kernelOperator, radius, kernelBytes).texture.prefixRationalUnsupported)
      ? 8 : 15
    const stripRows = alignBands ? prefixAlignedStrip(input.w) : 64
    const stripColumns = alignBands ? prefixAlignedStrip(input.h) : 64
    const previousFields = this.filterImageFields
    this.filterImageFields = { rect: input, fields: new Map(), pinned: new Set() }
    let staticSourcePin: Texture | undefined
    try {
    const reusable = this.horizontalFilterSource(n, input, filterOutput, radius)
    const horizontal = this.acquire({x:filterOutput.x,y:input.y,w:filterOutput.w,h:input.h}, false, false, SurfaceAllocationSite.isolatedHorizontal)
    this.driver.clear(horizontal.texture)
    // Lookup happens after allocation: admission pressure is allowed to drop
    // the old entry. No await separates this last ownership check and its copy.
    const cached = reusable && this.horizontalFilters.get(reusable.lease, reusable.key, reusable.image, horizontal.rect)
    const missing = [{ y: input.y, h: input.h }]
    if (cached) {
      const { plane, overlap } = cached
      this.used.add(plane.texture); this.touch(plane.texture)
      this.driver.copyRegion!(horizontal.texture, plane.texture,
        {x:overlap.x-plane.rect.x,y:overlap.y-plane.rect.y,w:overlap.w,h:overlap.h},
        [overlap.x-horizontal.rect.x,overlap.y-horizontal.rect.y])
      this.horizontalFilterHits++
      this.horizontalFilterPixels += overlap.w * overlap.h
      this.horizontalFilterRows += overlap.h
      missing.splice(0,1,...[
        {y:input.y,h:overlap.y-input.y},
        {y:overlap.y+overlap.h,h:input.y+input.h-overlap.y-overlap.h},
      ].filter(part=>part.h>0))
      // The copy now owns the last queued read. Return old storage to the
      // ordered pool immediately rather than keep two cache entries alive.
      this.horizontalFilters.clear()
    }
    const imageTable=missing.length?await this.prepareFilterImageTable(n,input):undefined
    const staticTable = staticIdentity && imageTable && this.staticImageTableProofs.get(imageTable)
    if (staticTable) {
      staticSourcePin = this.images.get(staticIdentity.imageKey)?.texture
      if (staticSourcePin) this.pendingImageTableSources.add(staticSourcePin)
    }
    const opaqueHorizontal = !!imageTable?.opaqueAlpha && completeFilterAxisSupport(input, horizontal.rect, 0, radius)
    const rows = alignBands && opaqueHorizontal && import.meta.env.VITE_DESIGN_PREFIX_RGB_RESOLVE !== '0'
      ? prefixAlignedRgbStrip(input.w, filterOutput.w) : stripRows
    let whole = false
    // The original strip blits canonicalize -0. Nonnegative resolved RGBA and
    // positive tent weights cannot produce -0, including underflow, so only
    // this private upload proof permits omitting those intermediate blits.
    if (wholeCandidate && radius >= 32 && radius < 64 && imageTable?.nonnegativeResolved === true && alignBands &&
        missing.length === 1 && missing[0].y === input.y && missing[0].h === input.h && input.w * input.h <= 1_500_000) {
      const required = input.w * input.h * 16 + PREFIX_SCRATCH_BYTES
      await this.reclaimScratch(required)
      this.checkFrameCurrent()
      if (this.workingBytes + required <= this.frameBudget) {
        const resolved = this.acquire(input, false, false, SurfaceAllocationSite.filterTableResolve)
        try {
          this.driver.resolveImageTable!(resolved.texture, imageTable, 0, 0)
          this.imageXTablePixels += input.w * input.h; this.passPixels += input.w * input.h
          this.sampleIndex = undefined
          this.exactTentAxis(resolved, radius, 0, horizontal.rect, horizontal, false, displayRadiusEligible, false, filterChannels, largeShadow, boundedShadow)
          this.wholeFilterAxes++; whole = true
        } finally { this.release(resolved) }
      }
    }
    if (!whole) for (const part of missing) for (let y=part.y;y<part.y+part.h;y+=rows) {
      await this.reclaimScratch()
      const pause=this.yieldEncoding(); if(pause) await pause
      const region={x:input.x,y,w:input.w,h:Math.min(rows,part.y+part.h-y)}
      let resolved:Surface|undefined
      if(imageTable){
        resolved=this.acquire(region, false, false, SurfaceAllocationSite.filterRegionResolve)
        this.driver.resolveImageTable!(resolved.texture,imageTable,region.x-input.x,region.y-input.y)
        this.imageXTablePixels+=region.w*region.h
        this.passPixels+=region.w*region.h
      }else for(let i=0;i<4;i++) {
        const fused = this.resolveFilterImageSample(n, region, i, resolved)
        if (fused) { this.release(resolved); resolved = fused; continue }
        const layer=this.filterSource(n,region,i)
        const next=this.run(48,region,resolved?[layer,resolved]:[layer],u=>{u[17]=i})
        this.release(layer,resolved);resolved=next
      }
      this.sampleIndex=undefined
      const filtered=this.exactTentAxis(resolved!,radius,0,{x:filterOutput.x,y,w:filterOutput.w,h:region.h},undefined,false,displayRadiusEligible,false,filterChannels,largeShadow,boundedShadow)
      this.release(resolved)
      const u=parameters(horizontal.rect,filtered.rect);u[16]=0
      this.driver.pass(horizontal.texture,u,[filtered.texture],{x:0,y:y-input.y,w:filterOutput.w,h:region.h})
      this.release(filtered)
    }
    if(opaqueHorizontal)
      horizontal.texture.opaqueAlpha=true
    if(imageTable && this.driver.retireImageTable){
      const before=this.driver.scratchBytes||0,at=performance.now()
      try{await this.driver.retireImageTable(imageTable)}
      finally{this.noteScratch(before);this.checkpointMs+=performance.now()-at}
    }
    await this.reclaimScratch(filterOutput.w*filterOutput.h*16 + (whole ? 0 : filterOutput.h*64*16))
    const blurred=this.acquire(filterOutput, false, false, SurfaceAllocationSite.isolatedBlurOutput)
    if (!whole) this.driver.clear(blurred.texture)
    // Bound vertical encoding too: one whole-width prefix pass can otherwise
    // delay camera-presentation messages behind hundreds of dispatches.
    const columns = alignBands && horizontal.texture.opaqueAlpha && completeFilterAxisSupport(horizontal.rect, filterOutput, 1, radius) &&
      import.meta.env.VITE_DESIGN_PREFIX_RGB_RESOLVE !== '0' ? prefixAlignedRgbStrip(input.h, filterOutput.h) : stripColumns
    if (whole) {
      const pause = this.yieldEncoding(); if (pause) await pause
      this.exactTentAxis(horizontal, radius, 1, filterOutput, blurred, false, displayRadiusEligible, false, filterChannels, largeShadow, boundedShadow)
      this.wholeFilterAxes++
    } else for(let x=filterOutput.x;x<filterOutput.x+filterOutput.w;x+=columns){
      const pause=this.yieldEncoding();if(pause)await pause
      await this.reclaimScratch()
      const region={x,y:filterOutput.y,w:Math.min(columns,filterOutput.x+filterOutput.w-x),h:filterOutput.h}
      const filtered=this.exactTentAxis(horizontal,radius,1,region,undefined,false,displayRadiusEligible,false,filterChannels,largeShadow,boundedShadow)
      const u=parameters(filterOutput,filtered.rect);u[16]=0
      this.driver.pass(blurred.texture,u,[filtered.texture],{x:x-filterOutput.x,y:0,w:region.w,h:region.h})
      this.release(filtered)
    }
    // Ownership transfers only after the original Y filter has consumed the
    // complete plane. Pending entries cannot satisfy another tile yet.
    if (!reusable || !this.horizontalFilters.stage(reusable.lease, reusable.key, reusable.image, horizontal))
      this.release(horizontal)
    const sharpNode=shadow?{...n,rect:output,fills:n.fills.map(p=>({...p}))}:undefined
    const boundedCorners = shadow && exactBlendLattice([output, blurred.rect]) && this.boundedSampleShadow(n, effects[0])
    const sharedMerges: { destination: Surface; mask?: Surface; result: Surface }[] = []
    const shareResolvedMerge = !shadow && this.scene.coherentSamples &&
      fullSampleCoverage(n.fill, this.scene.curves, targets[0].rect)
    for(let i=0;i<4;i++) {
      await this.reclaimScratch()
      this.checkFrameCurrent()
      const destination = targets[i], mask = clip?.[i]
      const shared = shareResolvedMerge && sharedMerges.find(entry =>
        sameSurface(entry.destination, destination) && this.equivalentClips(entry.mask,mask,destination.rect))
      if (shared) {
        targets[i] = this.retain(shared.result)
        this.release(destination)
        continue
      }
      let source=blurred
      if(sharpNode){
        await this.reclaimForSurface(output)
        this.checkFrameCurrent()
        const sharp=this.filterSource(n,output,i)
        source=this.shadow(sharp,blurred,sharpNode,effects[0],true,boundedCorners)
        this.release(sharp)
      }
      await this.reclaimForSurface(destination.rect)
      this.checkFrameCurrent()
      targets[i]=this.merge(source,targets[i],n.blend,n.opacity,clip?.[i])
      if (shareResolvedMerge) sharedMerges.push({ destination, mask, result: targets[i] })
      if(shadow)this.release(source)
    }
    this.sampleIndex=undefined
    const nativeSameInput = staticTable && Object.keys(input).every(key =>
      Object.is(input[key as keyof Rect], staticTable.input[key as keyof Rect]))
    if (!staticIdentity || !nativeSameInput ||
      !this.staticImageBlurs.stage(staticTable.source, staticIdentity.key, input, blurred, this.driver.resourceEpoch))
      this.release(blurred)
    this.orderedEffectLayers++
    return targets
    } finally {
      if (staticSourcePin) this.pendingImageTableSources.delete(staticSourcePin)
      this.filterImageFields = previousFields
    }
  }
  /** Screen-only material approximation. Keep native geometry, the original
   * four coordinate phases and painter order. Only an interior opaque image's
   * single blur is evaluated once in its source lattice, independently of
   * camera zoom. No exact/finite certificate is attached to the cached result.
   */
export async function resolveDisplayMaterial(this: GpuRendererHost, n: GpuNode, input: Rect, output: Rect) {
    let pendingSurfaceAdmission: Surface | Promise<Surface>
    if (!this.scene.displayMaterialSource || import.meta.env.VITE_DESIGN_DISPLAY_MATERIAL_SOURCE !== '1' ||
        !this.driver.imageTableRange || this.imageMips || this.imageAtlas || this.scene.displayFilters ||
        this.driver.name !== 'webgpu' || this.driver.hdr || this.driver.displayMath) {
      this.sequentialRejected(603, input, { state: Number(!this.scene.displayMaterialSource) |
        Number(import.meta.env.VITE_DESIGN_DISPLAY_MATERIAL_SOURCE !== '1') << 1 |
        Number(!this.driver.imageTableRange) << 2 | Number(this.imageMips) << 3 | Number(this.imageAtlas) << 4 |
        Number(!!this.scene.displayFilters) << 5 | Number(this.driver.name !== 'webgpu') << 6 |
        Number(!!this.driver.hdr) << 7 | Number(!!this.driver.displayMath) << 8 })
      return
    }
    const paint = n.fills.filter(p => p.visible)[0]
    if (!paint?.image) { this.sequentialRejected(611, input); return }
    if (!fullSampleCoverage(n.fill, this.scene.curves, input)) { this.sequentialRejected(604, input); return }
    let image: Surface
    try { image = this.imageFor(paint.image, 0, false, paint.adjust) }
    catch (error) {
      if (!this.canFallbackFromWholeImage(error)) throw error
      this.sequentialRejected(605, input)
      return
    }
    const range = this.driver.imageTableRange(image.texture)
    const plan = planDisplayMaterialSource(this.scene, n, input, image.rect.w, image.rect.h, range)
    if (!plan) {
      this.sequentialRejected(605, input, { state: Number(!!range) | Number(range?.opaqueAlpha === true) << 1 |
        Number(range?.nonnegativeRgb === true) << 2 |
        Number(!!range?.maximum.every(value => Number.isInteger(value) && value >= 1 && value <= 127)) << 3,
        expectedWidthComparison: image.rect.w, expectedHeightComparison: image.rect.h,
        radius: (n.effects.find(effect => effect.visible)?.radius ?? 0) * (image.rect.w / n.size[0]) })
      return
    }
    // Keep the complete screen-space halo away from image-edge clamping.
    // The original full affine transform remains in the sampling program.
    const ratio = image.rect.w / n.size[0], m = n.inverse, margin = plan.radius + 2
    for (const x of [input.x - 1, input.x + input.w + 1]) for (const y of [input.y - 1, input.y + input.h + 1]) {
      const sx = (m[0] * x + m[2] * y + m[4]) * ratio
      const sy = (m[1] * x + m[3] * y + m[5]) * ratio
      if (sx < margin || sy < margin || sx > image.rect.w - margin || sy > image.rect.h - margin) {
        this.sequentialRejected(606, input, { radius: plan.radius }); return
      }
    }
    const key = exactFilterKey([plan.radius, image.rect, this.scene.colorManagement,
      this.driver.linearLight, this.driver.hdr, this.driver.certifiedFilter])
    if (!key) { this.sequentialRejected(612, input); return }
    let cached = this.displayMaterial
    if (!cached || cached.source !== image.texture || cached.key !== key) {
      this.retireDisplayMaterial()
      const required = image.rect.w * image.rect.h * 16 * 2
      this.pendingImageTableSources.add(image.texture)
      try {
        await this.reclaimScratch(required)
        this.checkFrameCurrent()
        if (this.workingBytes + required > this.frameBudget) {
          this.sequentialRejected(607, input, { admissionRequiredBytes: required, admissionWorkingBytes: this.workingBytes,
            admissionBudgetBytes: this.frameBudget }); return
        }
        // The cache lives in source pixels, outside the current pose window.
        // Never apply a screen-space interaction scissor to its H/V passes.
        const capturing = this.interactionCapturing
        let surface: Surface
        try { this.interactionCapturing = true; surface = (pendingSurfaceAdmission = this.blur(image, plan.radius / 2, true,false,false,true), pendingSurfaceAdmission instanceof Promise ? await pendingSurfaceAdmission : pendingSurfaceAdmission) }
        finally { this.interactionCapturing = capturing }
        if (surface === image) { this.sequentialRejected(613, input); return }
        cached = this.displayMaterial = { source: image.texture, key, surface, published: false }
        this.displayMaterialBuilds++
      } finally { this.pendingImageTableSources.delete(image.texture) }
    } else this.displayMaterialHits++
    this.used.add(cached.surface.texture); this.touch(cached.surface.texture)
    this.displayMaterialBorrowed = true
    let resolved: Surface | undefined, retained = false
    try {
      const node = { ...n, rect: output }, samplePaint = { ...paint }
      for (let sample = 0; sample < 4; sample++) {
        await this.reclaimScratch()
        const pause = this.yieldEncoding(); if (pause) await pause
        this.sampleIndex = sample
        const mask = this.acquire(output, !!this.driver.createBinaryCoverage, false, SurfaceAllocationSite.displayMaterialMask)
        let layer: Surface | undefined
        try {
          this.driver.maskRegion!(n.fill, mask.texture, sample, output)
          layer = (pendingSurfaceAdmission = this.paint(node, samplePaint, mask, cached.surface,true), pendingSurfaceAdmission instanceof Promise ? await pendingSurfaceAdmission : pendingSurfaceAdmission)
          const next = this.run(48, output, resolved ? [layer, resolved] : [layer], u => { u[17] = sample })
          this.release(resolved); resolved = next
        } finally { this.release(mask, layer); this.imageGrids.delete(samplePaint) }
      }
      this.sampleIndex = undefined
      retained = true
      return resolved
    } finally {
      this.sampleIndex = undefined
      if (!retained) this.release(resolved)
      this.displayMaterialBorrowed = false
    }
  }
export async function streamDisplayMaterial(this: GpuRendererHost, n: GpuNode, targets: Surface[], input: Rect, output: Rect, clip?: Surface[]) {
    const resolved = await this.resolveDisplayMaterial(n, input, output)
    if (!resolved) return
    try {
      for (let sample = 0; sample < 4; sample++) {
        await this.reclaimForSurface(targets[sample].rect)
        targets[sample] = this.merge(resolved, targets[sample], n.blend, n.opacity, clip?.[sample])
      }
      this.orderedEffectLayers++
      return targets
    } finally {
      this.release(resolved)
    }
  }
export function sequentialMask(this: GpuRendererHost, path: PathMesh, region: Rect) {
    if (this.sampleIndex === undefined) { this.sequentialRejected(608, region); throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED) }
    const mask = this.acquire(region, true, false, SurfaceAllocationSite.displayImageMask)
    if (path.count) this.driver.maskRegion!(path, mask.texture, this.sampleIndex, region)
    else this.driver.clear(mask.texture)
    return { ...mask, opaqueInterior: path.opaqueRect }
  }
export async function drawSequentialNodes(this: GpuRendererHost, ids: readonly string[], target: Surface, plan: SequentialDisplayPlan,
    materials: ReadonlyMap<string, Surface>): Promise<Surface>  {
    for (const id of ids) {
      const n = this.scene.nodes[id], admitted = plan.regions.get(id)
      if (!n || !admitted) continue // Compiler-owned culling sentinels paint nothing.
      const region = intersect(admitted, target.rect)
      if (!region.w || !region.h) continue
      const pause = this.yieldEncoding(); if (pause) await pause
      await this.reclaimScratch()
      const material = materials.get(id)
      if (material) { target = this.merge(material, target, n.blend, n.opacity); continue }
      // Preserve every isolation and painter-order boundary. Only color
      // scratch is cropped; original coverage-program bounds stay intact.
      const node = { ...n, rect: region }
      let layer = this.empty(region), mask: Surface | undefined
      try {
        if (n.fills.some(p => p.visible)) {
          mask = this.sequentialMask(n.fill, region)
          for (const paint of n.fills) if (paint.visible) {
            // Address fields are scoped to this immutable band and phase.
            // Sharing a paint object's field cache across different cropped
            // color bounds would reuse the first band's image coordinates.
            const samplePaint = paint.kind === 'image' ? { ...paint } : paint
            try {
              const admission = this.reclaimForPaintOver(node, samplePaint, mask, layer)
              if (admission) await admission
              const painted = this.paintOver(node, samplePaint, mask, layer, undefined, true)
              layer = painted instanceof Promise ? await painted : painted
            }
            finally { if (samplePaint !== paint) this.imageGrids.delete(samplePaint) }
          }
        }
        layer = await this.drawSequentialNodes(n.children, layer, plan, materials)
        target = this.merge(layer, target, n.blend, n.opacity)
      } finally { this.release(mask, layer) }
    }
    return target
  }
export async function sequentialViewport(this: GpuRendererHost, scene: GpuScene, output: Rect, readback: boolean, present: boolean): Promise<Surface>  {
    if (!this.driver.maskRegion || !this.driver.copyRegion || !this.driver.createBinaryCoverage ||
        !this.driver.abortFrameAndReleaseFilterScratch) {
      this.sequentialRejected(601, output); throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED)
    }
    let frame: Surface | undefined
    try {
    const candidates = new Set<string>()
    for (const n of Object.values(scene.nodes)) {
      if (!n.effects.some(effect => effect.visible)) continue
      const region = intersect(n.rect, output)
      if (region.w && region.h) candidates.add(n.id)
    }
    const preparedImages = new Set<string>()
    // A node ID is not a range proof. Bind admission to this driver's actual
    // immutable level-zero uploads, just as the material source path does.
    // Mip/atlas policies keep their original sampling-dependent fallback.
    if (candidates.size <= 1 && !this.imageMips && !this.imageAtlas && this.driver.imageTableRange) {
      let abortedImages = false
      for (const n of Object.values(scene.nodes)) {
        const paints = n.fills.filter(paint => paint.visible && paint.kind === 'image')
        const region = intersect(n.rect, output)
        if (!paints.length || n.effects.length || !region.w || !region.h) continue
        const admitted = paints.every(paint => {
          if (!paint.image) return false
          // Display-only accumulation must leave a native source that cannot
          // fit a full texture to the exact level-zero window path.
          if (present && !readback) {
            const source = sourceBitmap(paint.image)
            const limit = this.driver.sourceImageLimit || 16384
            if (source?.samples &&
                (source.width > limit || source.height > limit || source.width * source.height * 16 > this.frameBudget) &&
                !this.images.has(this.imageKey(paint.image, 0, false, paint.adjust)))
              return false
          }
          let image: Surface
          try { image = this.imageFor(paint.image, 0, false, paint.adjust) }
          catch (error) {
            if (!this.canFallbackFromWholeImage(error)) throw error
            abortedImages = true
            return false
          }
          const range = this.driver.imageTableRange!(image.texture)
          const proven = !!range && range.pixels === image.rect.w * image.rect.h && range.opaqueAlpha === true &&
            range.nonnegativeRgb === true && range.maximum.length === 4 &&
            range.maximum.every(value => Number.isInteger(value) && value >= 1 && value <= 127)
          // Preserve that exact upload while later nodes are admitted. A
          // second large source must not evict an already-proved first one.
          if (proven) this.sequentialImagePins.add(image.texture)
          return proven
        })
        if (abortedImages) break
        if (admitted) preparedImages.add(n.id)
      }
    }
    let planRejection = 0
    const plan = planSequentialDisplay(scene, output, { managed: !!this.driver.managed, hdr: !!this.driver.hdr,
      present, readback, preparedMaterialIds: candidates, preparedImageIds: preparedImages, allowCulledNodes: true,
      onReject: code => { planRejection = code } })
    if (!plan) { this.sequentialRejected(602, output, { count: candidates.size, state: planRejection }); throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED) }
      for (const id of candidates)
        for (const paint of scene.nodes[id].fills) if (paint.visible && paint.kind === 'image' && paint.image) {
          try { this.sequentialImagePins.add(this.imageFor(paint.image, 0, false, paint.adjust).texture) }
          catch (error) {
            if (!this.canFallbackFromWholeImage(error)) throw error
            throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED, { cause: error })
          }
        }
      frame = this.acquire(output, false, false, SurfaceAllocationSite.sequentialFrame)
      this.driver.clear(frame.texture)
      // The frame stays resident. Bounded bands avoid four full-frame planes
      // plus arbitrary nested isolation stacks exceeding the shared ledger.
      const rows = Math.max(1, Math.min(512, Math.floor(524_288 / output.w)))
      for (let y = output.y; y < output.y + output.h; y += rows) {
        const band = { x: output.x, y, w: output.w, h: Math.min(rows, output.y + output.h - y) }
        const materials = new Map<string, Surface>()
        let accumulated: Surface | undefined
        try {
          // A shorter last band needs different scratch dimensions. Admit
          // that real allocation demand before encoding, preserving source
          // pins and the unchanged shared working-memory ceiling.
          await this.reclaimForSurface(band, plan.maxDepth + 4)
          for (const id of candidates) {
            const node = scene.nodes[id], region = intersect(plan.regions.get(id)!, band)
            if (!region.w || !region.h) continue
            const radius = node.effects.find(effect => effect.visible)!.radius * scale(node.matrix), reach = Math.ceil(radius) + 1
            const input = intersect(node.rect, { x: region.x - reach, y: region.y - reach,
              w: region.w + reach * 2, h: region.h + reach * 2 })
            const resolved = await this.resolveDisplayMaterial(node, input, region)
            if (!resolved) { this.sequentialRejected(609, input); throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED) }
            materials.set(id, resolved)
          }
          for (let sample = 0; sample < 4; sample++) {
            this.sampleIndex = sample
            let plane: Surface | undefined
            try {
              const uniform = !!this.driver.constantTextureSampling
              plane = this.run(12, uniform ? rect(0, 0, 1, 1) : band, [], u => {
                u.set([...this.color(scene.background), scene.transparent ? 0 : this.alpha(scene.background)], 48)
                u.set([scene.view.x, scene.view.y, scene.view.zoom, 0], 44)
              })
              if (uniform) { plane.texture.uniformColor = true; plane = { ...plane, rect: band } }
              plane = await this.drawSequentialNodes(plan.roots, plane, plan, materials)
              const next = this.run(48, band, accumulated ? [plane, accumulated] : [plane], u => { u[17] = sample })
              this.release(accumulated); accumulated = next
            } finally { this.release(plane) }
          }
          this.driver.copyRegion(frame.texture, accumulated!.texture, { x: 0, y: 0, w: band.w, h: band.h },
            [0, band.y - output.y])
        } finally {
          this.sampleIndex = undefined
          this.release(accumulated, ...materials.values())
          // Constants are sample/band scratch here, not whole-frame cache pins.
          for (const surface of this.constantTargets.values()) this.release(surface)
          this.constantTargets.clear()
        }
      }
      return frame
    } catch (error) {
      if (!(error instanceof Error && isKernelErrorCode(error, KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED)))
        this.sequentialRejected(610, output, { state: Number(isRecoverablePreviewBudget(error, this.driver.lost)),
          admissionWorkingBytes: this.workingBytes, admissionBudgetBytes: this.frameBudget })
      this.release(frame); throw error
    }
    finally { this.sequentialImagePins.clear() }
  }
