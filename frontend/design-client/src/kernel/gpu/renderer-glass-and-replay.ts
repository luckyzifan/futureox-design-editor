import { figma_gradient_lookup, glass_capture_tiles, glass_field_program, glass_geometry_field, glass_geometry_interior, glass_material_uniforms, rational_box_kernel_rgba, rational_region_box_kernel_rgba, texture_clip_math_atlas, texture_replay_field, texture_replay_tiles } from '../../generated/design-kernel/design_kernel'
import type { Effect } from '../../model'
import { cachedFrozenJson, evaluatedGlass, isDeepFrozenData } from '../render-dependency'
import { SurfaceAllocationSite } from '../../../../design-desktop/src/render-surface-ledger.mjs'
import { exactBlendLattice, interactionEffectRegion } from './effect-region'
import { exactFilterKey } from './horizontal-filter-cache'
import { rectangleBorder } from './rect-partition'
import {containsRect, type Surface, type GpuRendererHost } from './renderer-surface-math'
import { sceneScale as scale } from './scene-index'
import { PREFIX_SCRATCH_BYTES } from './texture-prefix'
import { intersect, parameters, rect, type BackdropRegion, type BoxRegion, type GlassCaptureTile, type GpuNode, type Rect, type Texture, type TextureReplayPlan, type TextureReplayTile, type TextureSourcePlan } from './types'
const matrixF64 = new WeakMap<readonly number[], Float64Array>()
function matrixUniforms(matrix: readonly number[]): Float64Array {
  if (!Object.isFrozen(matrix) || !isDeepFrozenData(matrix)) return new Float64Array(matrix)
  let values = matrixF64.get(matrix)
  if (!values) {
    values = new Float64Array(matrix)
    matrixF64.set(matrix, values)
  }
  return values
}
const materialUniformsCache = new WeakMap<Effect, { fxJson: string; scale: number; uniforms: Float32Array }>()
function glassMaterialUniforms(fx: Effect, fxJson: string, scale: number): Float32Array {
  const cached = materialUniformsCache.get(fx)
  if (cached && cached.fxJson === fxJson && Object.is(cached.scale, scale)) return cached.uniforms
  const uniforms = glass_material_uniforms(fxJson, scale)
  if (Object.isFrozen(fx) && isDeepFrozenData(fx)) materialUniformsCache.set(fx, { fxJson, scale, uniforms })
  return uniforms
}
/** Premultiplied working-space glass tint for uniform slot 15 (floats 60..63).
 * Clear glass and effects without a tint upload zeros and keep pixels exact. */
function glassTintUniforms(host: GpuRendererHost, fx: Effect): [number, number, number, number] {
  const glass = fx.glass
  if (!glass || glass.material === 'clear' || !glass.tintColor) return [0, 0, 0, 0]
  const colour = host.color(glass.tintColor) as number[]
  const alpha = host.alpha(glass.tintColor) as number
  return [colour[0] * alpha, colour[1] * alpha, colour[2] * alpha, alpha]
}
export function glass(this: GpuRendererHost, 
    backdrop: Surface,
    mask: Surface,
    n: GpuNode,
    fx: Effect,
    unmasked = false,
    sample = -1,
  ) {
    const resolvedGlass = evaluatedGlass(fx)
    const glassTint = glassTintUniforms(this, fx)
    if (n.glassShape && resolvedGlass) {
      const region = n.rect
      const regionJson = cachedFrozenJson(region), shapeJson = cachedFrozenJson(n.glassShape), fxJson = cachedFrozenJson(fx)
      const upload = this.driver.uploadParameters
      if (!upload) throw new Error('后端不支持玻璃几何参数')
      let fieldRegion=import.meta.env.VITE_DESIGN_EFFECT_REGIONS!=='0'&&!this.interactionCapturing
        ?interactionEffectRegion(this.scene,region,2):region
      if(unmasked && sample>=0 && this.driver.managed && !this.scene.disableSparseGlass && !n.captureReplay && exactBlendLattice([region,mask.rect,fieldRegion])){
        const consumed=intersect(fieldRegion,mask.rect)
        if(consumed.w && consumed.h)fieldRegion=consumed
      }
      const fieldRegionJson = cachedFrozenJson(fieldRegion)
      let field:Surface|undefined, axes:Uint32Array|undefined
      if(!this.scene.disableSparseGlass && this.driver.name==='webgpu' && this.driver.managed && !this.driver.hdr &&
          !this.driver.displayMath && !this.scene.softwareRaster && !n.captureReplay && !fx.glass?.material && exactBlendLattice([region,fieldRegion]) &&
          fieldRegion.w*fieldRegion.h>=4096 && n.matrix[1]===0 && n.matrix[2]===0 && import.meta.env.VITE_DESIGN_GLASS_FIELD_AXES!=='0'){
        const started=performance.now()
        const program=glass_field_program(regionJson,fieldRegionJson,matrixUniforms(n.matrix),
          shapeJson,fxJson,sample)
        this.fieldBuildMs+=performance.now()-started
        if(program)try{
          axes=program.layout()
          const w=fieldRegion.w-axes[3],h=fieldRegion.h-axes[7]
          field=this.materialField(['glass-axes',region,fieldRegion,n.matrix,n.glassShape,fx.glass,sample],fieldRegion,
            ()=>program.field(),upload,()=>[w,h],w*h*16)
          this.fastWork.add('glassFieldTexelsSaved',fieldRegion.w*fieldRegion.h-w*h)
        }finally{program.free()}
      }
      if(!field&&!this.scene.disableSparseGlass&&this.driver.managed&&(this.scene.nativeInteraction&&!this.scene.coherentSamples||
          import.meta.env.VITE_DESIGN_COHERENT_SPARSE_GLASS==='1')&&!this.scene.softwareRaster&&
          !n.captureReplay&&import.meta.env.VITE_DESIGN_SPARSE_GLASS!=='0') {
        const started=performance.now()
        const plan=JSON.parse(this.prepareWithFailureOrigin(6, () => glass_geometry_interior(regionJson,fieldRegionJson,matrixUniforms(n.matrix),
          shapeJson,fxJson,sample), 9)) as {interior:Rect;value:number[]}|null
        this.fieldBuildMs+=performance.now()-started
        if(plan&&plan.interior.w*plan.interior.h>fieldRegion.w*fieldRegion.h*.5)
          return this.sparseGlass(backdrop,mask,n,fx,fieldRegion,plan,unmasked,sample,{fx:fxJson,shape:shapeJson,region:regionJson})
      }
      field ??= this.materialField(['glass', region, fieldRegion, n.matrix, n.glassShape, fx.glass, sample,
        !!this.scene.softwareRaster], fieldRegion, () => glass_geometry_field(
          fieldRegionJson, matrixUniforms(n.matrix), shapeJson,
          fxJson, sample, !!this.scene.softwareRaster, regionJson,
        ), upload)
      const texture = field.texture
      if (!this.driver.managed && n.captureReplay && sample >= 0) {
        const captured = this.capturedGlass(field, mask, n, fx, unmasked, sample, fxJson)
        this.retireUpload(texture)
        return captured
      }
      const offset =
        sample < 0
          ? [0, 0]
          : [
              [-0.125, -0.375],
              [0.375, -0.125],
              [-0.375, 0.125],
              [0.125, 0.375],
            ][sample]
      const out = this.run(34, region, [backdrop, field, mask], (u) => {
        u[39] = unmasked ? 1 : 0
        // The sampled, unmasked callers immediately compose with this same
        // mask (mode 3) before any filtering. At zero coverage over() returns
        // the destination without reading source RGB. Restrict the shortcut
        // to integer regions whose half-pixel centers are exact in f32;
        // fractional/large coordinates can make smp() read adjacent texels.
        const samePixel = [region, mask.rect].every(r =>
          [r.x, r.y, r.w, r.h].every(Number.isInteger) &&
          Math.max(Math.abs(r.x), Math.abs(r.y), Math.abs(r.x + r.w), Math.abs(r.y + r.h)) < 2 ** 22)
        u[41] = this.driver.managed && unmasked && sample >= 0 && samePixel ? 1 : 0
        u[40] = glassMaterialUniforms(fx, fxJson, scale(n.matrix))[4]
        u.set(offset, 44)
        u[46] = 3
        u[47] = 8
        u.set(glassTint, 60)
        if(axes){u[48]=3;u.set(axes,52)}
      })
      // The geometry field is consumed by the pass above (or by capturedGlass
      // before this point) and every leaf sample uploads its own: retire it
      // immediately so it cannot accumulate in coordinateMaps until frame
      // end. It stays alive until a completed checkpoint destroys it; it must
      // never re-enter the colour pool, whose reuse discipline only covers
      // encoder writes, not queue writeTexture uploads.
      this.retireUpload(texture)
      return out
    }
    const s = scale(n.matrix)
    let fxJson: string | undefined
    let field = this.run(9, n.rect, [mask])
    let step = 2 ** Math.ceil(Math.log2(Math.max(n.rect.w, n.rect.h))) / 2
    while (step >= 1) {
      const next = this.run(10, n.rect, [field], (u) => {
        u[36] = step
      })
      this.release(field)
      field = next
      step /= 2
    }
    const out = this.run(11, n.rect, [backdrop, field, mask], (u) => {
      u.set([Math.max(4, fx.radius * s * 2), fx.amount * s, fx.opacity, unmasked ? 1 : 0], 36)
      if (resolvedGlass) {
        const raw = glassMaterialUniforms(fx, fxJson ??= cachedFrozenJson(fx), s)
        const values = new Float32Array(13)
        values.set(raw.subarray(0, Math.min(raw.length, 13)))
        values[7] = resolvedGlass.material != null ? 2 : raw[7]
        values[10] = n.matrix[0] * n.size[0] * 0.5 + n.matrix[2] * n.size[1] * 0.5 + n.matrix[4]
        values[11] = n.matrix[1] * n.size[0] * 0.5 + n.matrix[3] * n.size[1] * 0.5 + n.matrix[5]
        values[12] = s
        u.set(values.subarray(0, 3), 36)
        u.set(values.subarray(4, 13), 40)
      }
      u.set(glassTint, 60)
    })
    this.release(field)
    return out
  }
export function sparseGlass(this: GpuRendererHost, backdrop:Surface,mask:Surface,n:GpuNode,fx:Effect,fieldRegion:Rect,
    plan:{interior:Rect;value:number[]},unmasked:boolean,sample:number,
    encoded?:{fx:string;shape:string;region:string}):Surface  {
    const region=n.rect,out=this.acquire(region, false, false, SurfaceAllocationSite.textureReplayOutput),scissor=this.drawRegion(region)
    const fxJson=encoded?.fx??cachedFrozenJson(fx),shapeJson=encoded?.shape??cachedFrozenJson(n.glassShape),regionJson=encoded?.region??cachedFrozenJson(region)
    const dispersion=glassMaterialUniforms(fx,fxJson,scale(n.matrix))[4]
    this.driver.clear(out.texture)
    const draw=scissor?{x:region.x+scissor.x,y:region.y+scissor.y,w:scissor.w,h:scissor.h}:region
    const interior=intersect(draw,plan.interior)
    const pieces=[...rectangleBorder(draw,interior),interior].filter(r=>r.w>0&&r.h>0)
    const offset=sample<0?[0,0]:[[-.125,-.375],[.375,-.125],[-.375,.125],[.125,.375]][sample]
    const glassTint = glassTintUniforms(this, fx)
    for(const piece of pieces) {
      const constant=piece===interior,fieldBounds=intersect(piece,fieldRegion)
      let field:Surface|undefined
      if(!constant&&fieldBounds.w&&fieldBounds.h)field=this.materialField(['glass-border',region,fieldBounds,n.matrix,n.glassShape,fx.glass,sample],fieldBounds,
        ()=>glass_geometry_field(cachedFrozenJson(fieldBounds),matrixUniforms(n.matrix),shapeJson,fxJson,sample,false,regionJson),this.driver.uploadParameters!)
      const u=parameters(region,backdrop.rect,field?.rect||fieldRegion,mask.rect)
      u[16]=34;u[39]=unmasked?1:0;u[40]=dispersion
      u.set(offset,44);u[46]=3;u[47]=8;u.set(glassTint,60)
      if(!field){u[48]=2;u.set(constant?plan.value:[0,0,0,0],52)}
      this.driver.pass(out.texture,u,[backdrop.texture,field?.texture||mask.texture,mask.texture],
        {x:piece.x-region.x,y:piece.y-region.y,w:piece.w,h:piece.h})
      this.passPixels+=piece.w*piece.h
      if(field)this.retireUpload(field.texture)
    }
    return out
  }
export function retainTextureData(this: GpuRendererHost, texture: Texture, r: Rect): Surface  {
    this.chargeTexture(texture, 'upload')
    this.busy.add(texture)
    this.used.add(texture)
    this.touch(texture)
    this.coordinateMaps.addOwned(texture)
    return { texture, rect: r }
  }
export function textureFieldRect(this: GpuRendererHost, r: Rect, side?: number): Rect  {
    if (
      !r ||
      ![r.x, r.y, r.w, r.h].every(Number.isSafeInteger) ||
      r.w < 1 ||
      r.h < 1 ||
      r.w > 1024 ||
      r.h > 1024 ||
      Math.abs(r.x) > 16_777_216 ||
      Math.abs(r.y) > 16_777_216 ||
      (side !== undefined && (r.x < 0 || r.y < 0 || r.x + r.w > side || r.y + r.h > side))
    )
      throw new Error('无效的纹理重放参数范围')
    return r
  }
export function replayField(this: GpuRendererHost, 
    n: GpuNode,
    viewport: Rect,
    origin: [number, number],
    sample: number,
    kind: number,
    r: Rect,
    encoded?: { replay?: string; viewport?: string },
  ): Surface  {
    this.textureFieldRect(r)
    const reusable = this.driver.uploadReplayParameters
    if (!reusable && !this.driver.uploadParameters) throw new Error('后端不支持纹理重放参数')
    const bytes = reusable ? (this.replayParameters ? 0 : 1024 * 1024 * 16) : r.w * r.h * 16
    if (this.overBudget(bytes)) throw this.budgetError('GPU 表面内存预算超限', 10)
    const values = texture_replay_field(
      encoded?.replay ?? cachedFrozenJson(n.textureReplay),
      encoded?.viewport ?? cachedFrozenJson(viewport),
      new Int32Array(origin),
      sample,
      kind,
    )
    if (values.length !== r.w * r.h * 4) throw new Error('纹理重放参数长度不一致')
    if (reusable) {
      const texture = reusable.call(this.driver, values, r.w, r.h, this.replayParameters)
      if (this.replayParameters && texture !== this.replayParameters)
        throw new Error('纹理重放参数缓冲区未复用')
      if (!this.replayParameters) {
        this.replayParameters = texture
        this.retainTextureData(texture, rect(0, 0, 1024, 1024))
      } else this.touch(texture)
      return { texture, rect: r }
    }
    return this.retainTextureData(this.driver.uploadParameters!(values, r.w, r.h), r)
  }
export function textureClipMath(this: GpuRendererHost): Surface  {
    if (this.textureMath) {
      this.touch(this.textureMath.texture)
      return this.textureMath
    }
    if (!this.driver.uploadRgba8) throw new Error('后端不支持纹理裁剪数学表')
    const bytes = 1024 * 1024 * 4
    if (this.overBudget(bytes)) throw this.budgetError('GPU 表面内存预算超限', 11)
    const values = texture_clip_math_atlas()
    if (values.length !== bytes) throw new Error('纹理裁剪数学表长度不一致')
    this.textureMath = this.retainTextureData(
      this.driver.uploadRgba8(values, 1024, 1024),
      rect(0, 0, 1024, 1024),
    )
    return this.textureMath
  }
export function replaySource(this: GpuRendererHost, 
    n: GpuNode,
    plan: TextureSourcePlan,
    viewport: Rect,
    origin: [number, number],
    sample: number,
    kind: number,
    encoded?: { replay?: string; viewport?: string },
  ): Surface  {
    if (plan.side !== (kind === 0 ? 1024 : 512)) throw new Error('纹理源尺寸不一致')
    this.textureFieldRect(plan.coverage, plan.side)
    const sourceRect = rect(0, 0, plan.side, plan.side)
    const source = this.empty(sourceRect)
    if (plan.paint.kind === 'solid') {
      const u = parameters(sourceRect)
      u[16] = 12
      u.set([...this.color(plan.paint.color), 1], 48)
      this.driver.pass(source.texture, u, [], plan.coverage)
    } else {
      if (plan.paint.kind !== 'linear') throw new Error('不支持的纹理源画笔')
      const key = cachedFrozenJson(plan.paint)
      let lookup = this.textureLookups.get(key)
      if (!lookup) {
        if (!this.driver.uploadRgba8) throw new Error('后端不支持纹理渐变查找表')
        if (this.overBudget(8192, 1024, 2)) throw this.budgetError('GPU 表面内存预算超限', 12)
        const values = figma_gradient_lookup(key)
        if (values.length !== 8192) throw new Error('纹理渐变查找表长度不一致')
        lookup = this.retainTextureData(
          this.driver.uploadRgba8(values, 1024, 2),
          rect(0, 0, 1024, 2),
        )
        this.textureLookups.set(key, lookup)
      } else this.touch(lookup.texture)
      const field = this.replayField(n, viewport, origin, sample, kind, plan.coverage, encoded)
      const u = parameters(sourceRect, lookup.rect, field.rect)
      u[16] = 45
      u[32] = plan.paint.opacity
      this.driver.pass(source.texture, u, [lookup.texture, field.texture], plan.coverage)
    }
    this.passPixels += plan.coverage.w * plan.coverage.h
    return source
  }
export function replayTextureTile(this: GpuRendererHost, 
    n: GpuNode,
    plan: TextureReplayPlan,
    target: Surface,
    sample: number,
    parentClip?: Surface,
  ) {
    const capture = plan.capture
    if (
      capture.capturePixels !== 1024 ||
      !Number.isFinite(capture.scale) ||
      capture.scale <= 0 ||
      capture.scale > 1 ||
      capture.nodeToTile.length !== 6 ||
      !capture.nodeToTile.every(Number.isFinite) ||
      (plan.original ? capture.originalPixels !== 512 : capture.originalPixels !== null)
    )
      throw new Error('无效的纹理捕获计划')
    const replayJson = cachedFrozenJson(n.textureReplay), viewportJson = cachedFrozenJson(target.rect)
    const encoded = { replay: replayJson, viewport: viewportJson }
    const expanded = this.replaySource(n, plan.expanded, target.rect, plan.origin, sample, 0, encoded)
    const original = plan.original
      ? this.replaySource(n, plan.original, target.rect, plan.origin, sample, 1, encoded)
      : undefined
    const effectRect = rect(0, 0, capture.capturePixels, capture.capturePixels)
    const r = capture.effectRect
    const fieldRect = this.textureFieldRect(intersect(rect(r[0], r[1], r[2], r[3]), effectRect))
    const field = this.replayField(n, target.rect, plan.origin, sample, 2, fieldRect, encoded)
    // The shader returns before sampling the clip atlas when unclipped. Leave
    // its input unset so the driver binds the transparent placeholder and the
    // frame never prepares or uploads the 4 MiB table.
    const inputs = [expanded.texture, (original || expanded).texture, field.texture]
    if (capture.clipped) inputs.push(this.textureClipMath().texture)
    const effect = this.empty(effectRect)
    const u = parameters(effectRect, expanded.rect, (original || expanded).rect, field.rect)
    u[16] = 43
    u.set([capture.scale, capture.clipped ? 1 : 0, original ? 1 : 0, capture.capturePixels], 36)
    u.set(capture.nodeToTile, 40)
    this.driver.pass(effect.texture, u, inputs, fieldRect)
    this.passPixels += fieldRect.w * fieldRect.h
    this.release(expanded, original)
    const coordinates = this.replayField(
      n,
      target.rect,
      plan.origin,
      sample,
      3,
      plan.copybackRegion,
      encoded,
    )
    let region = intersect(plan.copybackRegion, target.rect)
    if (parentClip) region = intersect(region, parentClip.rect)
    if (region.w && region.h) {
      const copy = parameters(target.rect, effect.rect, coordinates.rect, parentClip?.rect)
      copy[16] = 44
      copy[19] = parentClip ? 1 : 0
      const textures = [effect.texture, coordinates.texture]
      if (parentClip) textures.push(parentClip.texture)
      // The effect sample remains float through fixed-function parent blending.
      // Only the root frame clip applies; never reuse the leaf's shape mask.
      this.driver.over(
        target.texture,
        copy,
        textures,
        rect(region.x - target.rect.x, region.y - target.rect.y, region.w, region.h),
      )
      this.passPixels += region.w * region.h
    }
    this.release(effect)
  }
export function replayTexture(this: GpuRendererHost, n: GpuNode, targets: Surface[], clip?: Surface[]): boolean  {
    if (!n.textureReplay) return false
    if (this.driver.managed || targets.length !== 4) throw new Error('纹理重放要求四个 SDR 采样面')
    const replay = cachedFrozenJson(n.textureReplay)
    const plans: TextureReplayTile[][] = []
    // The target rectangles stay fixed between preflight and capture. Keep
    // small plans for this node only; wide viewports can still stream a phase.
    let remainingPlanChars = 256 * 1024
    const getTiles = (sample: number): TextureReplayTile[] => {
      if (plans[sample]) return plans[sample]
      const encoded = texture_replay_tiles(replay, cachedFrozenJson(targets[sample].rect), sample)
      const value = JSON.parse(encoded) as TextureReplayTile[]
      if (!Array.isArray(value)) throw new Error('无效的纹理重放瓦片列表')
      for (const tile of value) {
        if (
          !tile.origin ||
          tile.origin.length !== 2 ||
          !tile.origin.every(Number.isSafeInteger) ||
          !tile.outcome ||
          !['empty', 'passthrough', 'unsupported', 'capture'].includes(tile.outcome.kind)
        )
          throw new Error('无效的纹理重放瓦片')
      }
      if (encoded.length <= remainingPlanChars) {
        remainingPlanChars -= encoded.length
        plans[sample] = value
      }
      return value
    }
    let capture = false
    let passthrough = false
    let unsupported = false
    for (let sample = 0; sample < 4; sample++) {
      for (const tile of getTiles(sample)) {
        capture ||= tile.outcome.kind === 'capture'
        passthrough ||= tile.outcome.kind === 'passthrough'
        unsupported ||= tile.outcome.kind === 'unsupported'
      }
    }
    if (unsupported) return false
    if (capture && passthrough) throw new Error('纹理捕获与直绘瓦片不能混用')
    if (passthrough) {
      for (let sample = 0; sample < 4; sample++) {
        this.sampleIndex = sample
        const mask = this.mask(n.fill)
        const combined = clip ? this.combine(mask, clip[sample], n.rect) : undefined
        for (const paint of n.fills) {
          if (paint.visible)
            targets[sample] = this.paintOver(n, paint, combined || mask, targets[sample])
        }
        this.release(combined)
      }
      return true
    }
    for (let sample = 0; sample < 4; sample++) {
      this.sampleIndex = sample
      for (const tile of getTiles(sample)) {
        if (tile.outcome.kind === 'capture')
          this.replayTextureTile(n, tile.outcome.plan, targets[sample], sample, clip?.[sample])
        else if (tile.outcome.kind !== 'empty') throw new Error('纹理重放计划在绘制前后不一致')
      }
    }
    this.orderedEffectLayers++
    return true
  }
export function capturedGlass(this: GpuRendererHost, 
    field: Surface,
    mask: Surface,
    n: GpuNode,
    fx: Effect,
    unmasked: boolean,
    sample: number,
    fxJson = cachedFrozenJson(fx),
  ) {
    const tiles: GlassCaptureTile[] = JSON.parse(
      glass_capture_tiles(cachedFrozenJson(n.captureReplay), cachedFrozenJson(n.rect), sample),
    )
    const out = this.empty(n.rect)
    const dispersion = glassMaterialUniforms(fx, fxJson, scale(n.matrix))[4]
    const glassTint = glassTintUniforms(this, fx)
    for (const { region, plan, filter } of tiles) {
      const captureRect = rect(0, 0, plan.side, plan.side)
      const source = this.empty(captureRect)
      for (const primitive of plan.primitives) {
        const u = parameters(captureRect)
        u[16] = 12
        u.set(primitive.color, 48)
        this.driver.pass(source.texture, u, [], primitive.rect)
        this.passPixels += primitive.rect.w * primitive.rect.h
      }
      const down = this.empty(captureRect)
      if (filter.downRect.w && filter.downRect.h) {
        const u = parameters(captureRect, source.rect)
        u[16] = 40
        u.set([...filter.origin, ...filter.gradient, ...filter.sourceOrigin], 36)
        this.driver.pass(down.texture, u, [source.texture], filter.downRect)
        this.passPixels += filter.downRect.w * filter.downRect.h
      }
      this.release(source)
      const horizontal = this.empty(captureRect)
      if (filter.blurRect.w && filter.blurRect.h) {
        const u = parameters(captureRect, down.rect)
        u[16] = 41
        u.set([plan.kernelCount, 0, 64], 36)
        this.driver.pass(horizontal.texture, u, [down.texture], filter.blurRect)
        this.passPixels += filter.blurRect.w * filter.blurRect.h
      }
      this.release(down)
      const captured = this.empty(captureRect)
      if (filter.blurRect.w && filter.blurRect.h) {
        const u = parameters(captureRect, horizontal.rect)
        u[16] = 41
        u.set([plan.kernelCount, 1, 64], 36)
        this.driver.pass(captured.texture, u, [horizontal.texture], filter.blurRect)
        this.passPixels += filter.blurRect.w * filter.blurRect.h
      }
      this.release(horizontal)
      const u = parameters(n.rect, captureRect, field.rect, mask.rect)
      u[16] = 34
      u[39] = unmasked ? 1 : 0
      u[40] = dispersion
      u[46] = 3
      u[47] = 8
      u.set(glassTint, 60)
      u.set([1, ...plan.origin, plan.density], 48)
      // Driver regions address the destination texture, whereas tile regions
      // and the optical geometry field use global device coordinates.
      this.driver.pass(
        out.texture,
        u,
        [captured.texture, field.texture, mask.texture],
        rect(region.x - n.rect.x, region.y - n.rect.y, region.w, region.h),
      )
      this.passPixels += region.w * region.h
      this.release(captured)
    }
    return out
  }
export async function runBoxAxis(this: GpuRendererHost, current: Surface, output: Rect, axis: 0 | 1, radius: number, kind: Effect['kind'] = 'background-blur', smallGaussianSigma?: number): Promise<Surface>  {
    const gaussian = kind === 'gaussian-blur'
    const channels = (kind === 'shadow' || kind === 'inner-shadow') && this.optimized && this.driver.managed ? 8 : 15
    const prefixBytes = this.prefixAllowed && !this.driver.scratchBytes && !!this.driver.prepareCanvasBoxPass &&
      smallGaussianSigma === undefined && radius >= 32 ? PREFIX_SCRATCH_BYTES : 0
    if (prefixBytes > 0) await this.reclaimScratch(output.w * output.h * 16 + prefixBytes)
    else await this.reclaimForSurface(output)
    this.checkFrameCurrent()
    const kernel = smallGaussianSigma !== undefined
      ? this.smallGaussianKernel(smallGaussianSigma)
      : radius <= 512
      ? this.filterKernel('rational-box', radius, () => rational_box_kernel_rgba(radius))
      : this.filterKernel('rational-region-box', radius, () => rational_region_box_kernel_rgba(radius))
    const certified = smallGaussianSigma === undefined && radius <= 512 ? this.certifiedKernel(radius, true) : undefined
    // Authored Gaussians use the established full-density canvas
    // operator. Other boxes keep the original exact rational rounding.
    // Mode 22 is strictly shift-invariant: when an analytic region sits beyond
    // 2^20 (1,048,576) from the global origin, rebase both rects to (0,0) for
    // the filter pass so prefix/box shaders keep exact lattice admission.
    const rebaseFilter = !this.drawRegion(output) &&
      [output.x, output.y, output.x + output.w, output.y + output.h,
        current.rect.x, current.rect.y, current.rect.x + current.rect.w, current.rect.y + current.rect.h]
        .some(v => Math.abs(v) > 1_048_576)
    if (rebaseFilter) {
      const localOutput = rect(0, 0, output.w, output.h)
      const localCurrent: Surface = {
        ...current,
        rect: rect(current.rect.x - output.x, current.rect.y - output.y, current.rect.w, current.rect.h),
      }
      const filtered = this.run(22, localOutput, certified ? [localCurrent, kernel, certified] : [localCurrent, kernel],
        u => u.set([radius, axis, 0, smallGaussianSigma !== undefined ? 4 : gaussian ? 2 : this.prefixAllowed ? 3 : 1], 36),
        channels, undefined, false, undefined, true)
      return { ...filtered, rect: output }
    }
    return this.run(22, output, certified ? [current, kernel, certified] : [current, kernel],
      u => u.set([radius, axis, 0, smallGaussianSigma !== undefined ? 4 : gaussian ? 2 : this.prefixAllowed ? 3 : 1], 36), channels)
  }
export async function filterBoxRegion(this: GpuRendererHost, input: Surface, plan: BoxRegion, kind: Effect['kind'] = 'background-blur', smallGaussianSigma?: number): Promise<Surface>  {
    if (!plan.input.w || !plan.input.h) return this.empty(plan.output)
    if (!plan.axes.length || input.texture.transparentZero) return input
    let current = input
    try {
      if (input.texture.uniformColor) {
        await this.reclaimForSurface(plan.input)
        current = this.copy(input, plan.input)
      }
      for (const { output, axis, radius } of plan.axes) {
        const pause = this.yieldEncoding()
        if (pause) await pause
        const next = await this.runBoxAxis(current, output, axis, radius, kind, smallGaussianSigma)
        if (current !== input) this.release(current)
        current = next
      }
      return current
    } catch (error) {
      if (current !== input) this.release(current)
      throw error
    }
  }

export async function streamedBackdropBoxRegion(this: GpuRendererHost, backdrop: Surface, plan: BackdropRegion, color: string): Promise<Surface>  {
    const copy = this.driver.copyColorRegion!
    const [ax0, ax1] = plan.axes
    const out0 = ax0.output, out1 = ax1.output
    const sliceCount = Math.max(1, Math.ceil((out0.w * out0.h) / 1_572_864))
    const colWidth = Math.max(1, Math.ceil(out0.w / sliceCount))
    const slices0: Surface[] = [], slices1: Surface[] = []
    const reachX = ax0.radius + 1
    try {
      for (let batchStart = out0.x; batchStart < out0.x + out0.w; batchStart += colWidth * 2) {
        const batchEnd = Math.min(out0.x + out0.w, batchStart + colWidth * 2)
        const batchW = batchEnd - batchStart
        for (let sx = batchStart; sx < batchEnd; sx += colWidth) {
          const sw = Math.min(colWidth, batchEnd - sx)
          const r = rect(sx, out0.y, sw, out0.h)
          await this.reclaimForSurface(r); this.checkFrameCurrent()
          slices0.push(this.acquire(r))
        }
        const inX0 = Math.max(plan.input.x, batchStart - reachX)
        const inX1 = Math.min(plan.input.x + plan.input.w, batchEnd + reachX)
        for (let by = out0.y; by < out0.y + out0.h; by += 128) {
          const pause = this.yieldEncoding(); if (pause) await pause
          const bh = Math.min(128, out0.y + out0.h - by)
          const bandOutRect = rect(batchStart, by, batchW, bh)
          if (inX1 <= inX0) {
            await this.reclaimForSurface(bandOutRect); this.checkFrameCurrent()
            const zero = this.run(12, bandOutRect, [], u => u.set([0, 0, 0, 0], 48))
            try {
              for (const s0 of slices0) {
                copy.call(this.driver, s0.texture, zero.texture,
                  rect(s0.rect.x - batchStart, 0, s0.rect.w, bh), [0, by - out0.y])
              }
            } finally { this.release(zero) }
            continue
          }
          const bandInRect = rect(inX0, by, inX1 - inX0, bh)
          await this.reclaimForSurface(bandInRect); this.checkFrameCurrent()
          const bandIn = this.run(12, bandInRect, [], u => u.set([...this.color(color), 1], 48))
          try {
            if (plan.patchGroups?.length) {
              for (const group of plan.patchGroups) {
                const sub = intersect(group.rect, bandInRect)
                if (!sub?.w || !sub.h) continue
                await this.reclaimForSurface(group.rect); this.checkFrameCurrent()
                const base = this.run(12, group.rect, [], u => u.set([...this.color(color), 1], 48))
                const painted = await this.drawList(group.nodes, base)
                try {
                  copy.call(this.driver, bandIn.texture, painted.texture,
                    rect(sub.x - group.rect.x, sub.y - group.rect.y, sub.w, sub.h),
                    [sub.x - bandInRect.x, sub.y - bandInRect.y])
                } finally { this.release(painted) }
              }
            }
            const patch = plan.sourcePatch && intersect(plan.sourcePatch, bandInRect)
            if (patch?.w && patch.h) {
              await this.reclaimForSurface(patch); this.checkFrameCurrent()
              const pixels = this.copy(backdrop, patch)
              try {
                copy.call(this.driver, bandIn.texture, pixels.texture, rect(0, 0, patch.w, patch.h),
                  [patch.x - bandInRect.x, patch.y - bandInRect.y])
              } finally { this.release(pixels) }
            }
            const filteredBand = await this.runBoxAxis(bandIn, bandOutRect, 0, ax0.radius)
            try {
              for (const s0 of slices0) {
                copy.call(this.driver, s0.texture, filteredBand.texture,
                  rect(s0.rect.x - batchStart, 0, s0.rect.w, bh), [0, by - out0.y])
              }
            } finally {
              if (filteredBand !== bandIn) this.release(filteredBand)
            }
          } finally { this.release(bandIn) }
        }
        while (slices0.length) {
          const s0 = slices0.shift()!
          try {
            const pause = this.yieldEncoding(); if (pause) await pause
            const s1Rect = rect(s0.rect.x, out1.y, s0.rect.w, out1.h)
            const s1 = await this.runBoxAxis(s0, s1Rect, 1, ax1.radius)
            slices1.push(s1 === s0 ? this.retain(s0) : s1)
          } finally { this.release(s0) }
        }
      }
      if (plan.axes.length === 2) {
        await this.reclaimForSurface(out1); this.checkFrameCurrent()
        const merged = this.acquire(out1)
        try {
          for (const s1 of slices1) {
            copy.call(this.driver, merged.texture, s1.texture, rect(0, 0, s1.rect.w, s1.rect.h), [s1.rect.x - out1.x, 0])
          }
          return merged
        } catch (error) { this.release(merged); throw error }
      }
      const ax2 = plan.axes[2], out2 = ax2.output
      await this.reclaimForSurface(out2); this.checkFrameCurrent()
      let current: Surface | undefined = this.acquire(out2)
      try {
        for (let by = out1.y; by < out1.y + out1.h; by += 128) {
          const pause = this.yieldEncoding(); if (pause) await pause
          const bh = Math.min(128, out1.y + out1.h - by)
          const band1Rect = rect(out1.x, by, out1.w, bh)
          await this.reclaimForSurface(band1Rect); this.checkFrameCurrent()
          const band1 = this.acquire(band1Rect)
          try {
            for (const s1 of slices1) {
              copy.call(this.driver, band1.texture, s1.texture,
                rect(0, by - out1.y, s1.rect.w, bh), [s1.rect.x - out1.x, 0])
            }
            const band2Rect = rect(out2.x, by, out2.w, bh)
            const filtered2 = await this.runBoxAxis(band1, band2Rect, 0, ax2.radius)
            try {
              copy.call(this.driver, current.texture, filtered2.texture,
                rect(0, 0, out2.w, bh), [0, by - out2.y])
            } finally {
              if (filtered2 !== band1) this.release(filtered2)
            }
          } finally { this.release(band1) }
        }
        while (slices1.length) this.release(slices1.pop()!)
        for (let idx = 3; idx < plan.axes.length; idx++) {
          const { output, axis, radius } = plan.axes[idx]
          const pause = this.yieldEncoding(); if (pause) await pause
          const next = await this.runBoxAxis(current, output, axis, radius)
          if (next !== current) this.release(current)
          current = next
        }
        const done = current
        current = undefined
        return done
      } finally {
        if (current) this.release(current)
      }
    } finally {
      this.release(...slices0, ...slices1)
    }
  }

export async function analyticBackdrop(this: GpuRendererHost, backdrop: Surface, plan: BackdropRegion, nodeIdentity?: unknown): Promise<Surface>  {
    if (!plan.input.w || !plan.input.h) return this.empty(plan.output)
    const color = plan.baseColor ?? plan.uniformSource
    if (plan.tiles?.length) {
      const copy = this.driver.copyColorRegion
      if (!copy || !color) throw Error('Unsupported tiled analytic backdrop')
      const targetRect = plan.cacheBounds ?? plan.output
      const lease = plan.cacheBounds && this.scene.filterBatchLease
      const cacheKey = lease && nodeIdentity !== undefined
        ? exactFilterKey([
            nodeIdentity, color, targetRect,
            plan.patchGroups?.map(g => [g.rect, g.nodes.map(id => {
              const pn = this.scene.nodes[id]
              return pn ? [pn.matrix, pn.size, pn.fills, pn.opacity, pn.blend] : id
            })]),
            this.scene.view.zoom, this.scene.colorManagement, this.driver.hdr, this.driver.linearLight,
          ])
        : undefined
      if (lease && cacheKey && this.analyticBackdropBatch?.lease === lease &&
          this.analyticBackdropBatch.key === cacheKey && !this.ledger.isReleased(this.analyticBackdropBatch.surface) &&
          containsRect(this.analyticBackdropBatch.surface.rect, plan.output)) {
        const cached = this.analyticBackdropBatch.surface
        this.used.add(cached.texture)
        this.touch(cached.texture)
        return this.retain(cached)
      }
      if (lease) this.retireAnalyticBackdropBatch()
      const savedCapturing = this.interactionCapturing
      if (lease) this.interactionCapturing = true
      let result: Surface | undefined
      try {
        await this.reclaimForSurface(targetRect)
        result = this.acquire(targetRect)
        for (const tile of plan.tiles) {
          const filtered = await this.analyticBackdrop(backdrop, { ...tile, baseColor: color, sourcePatch: plan.sourcePatch, patchGroups: plan.patchGroups })
          try {
            const { x, y, w, h } = tile.output
            copy.call(this.driver, result.texture, filtered.texture, rect(0, 0, w, h), [x - targetRect.x, y - targetRect.y])
          } finally { this.release(filtered) }
        }
        if (lease && cacheKey && containsRect(targetRect, plan.output)) {
          this.analyticBackdropBatch = { lease, key: cacheKey, surface: result, published: false }
          return this.retain(result)
        }
        const sameTarget = containsRect(targetRect, plan.output) && containsRect(plan.output, targetRect)
        if (sameTarget) {
          const out = result
          result = undefined
          return out
        }
        await this.reclaimForSurface(plan.output)
        this.checkFrameCurrent()
        const cropped = this.copy(result, plan.output)
        this.release(result)
        result = undefined
        return cropped
      } catch (error) {
        if (result && this.analyticBackdropBatch?.surface !== result) this.release(result)
        throw error
      } finally {
        this.interactionCapturing = savedCapturing
      }
    }
    const out0 = plan.axes[0]?.output, out1 = plan.axes[1]?.output
    const needsStreamedInput = !!color && !!this.driver.copyColorRegion && plan.axes.length >= 2 &&
      plan.axes[0].axis === 0 && plan.axes[1].axis === 1 &&
      out0.y === plan.input.y && out0.h === plan.input.h &&
      out1.x === out0.x && out1.w === out0.w &&
      (plan.axes.length === 2 || (plan.axes[2].axis === 0 && plan.axes[2].output.y === out1.y && plan.axes[2].output.h === out1.h)) &&
      this.workingBytes + (plan.input.w * plan.input.h + out0.w * out0.h) * 16 + 32 * 1024 * 1024 > this.frameBudget
    if (needsStreamedInput) return this.streamedBackdropBoxRegion(backdrop, plan, color)
    await this.reclaimForSurface(plan.input)
    // This is the same opaque solid paint as the isolated parent. The region
    // retains the original logical zero boundary and each filter rounding step.
    const captured = color
      ? this.run(12, plan.input, [], u => u.set([...this.color(color), 1], 48))
      : this.copy(backdrop, plan.input)
    let filtered: Surface | undefined
    try {
      if (plan.patchGroups?.length) {
        const copy = this.driver.copyColorRegion
        if (!copy || !color) throw Error('Unsupported analytic backdrop patch')
        for (const group of plan.patchGroups) {
          const sub = intersect(group.rect, plan.input)
          if (!sub?.w || !sub.h) continue
          await this.reclaimForSurface(group.rect)
          const base = this.run(12, group.rect, [], u => u.set([...this.color(color), 1], 48))
          const painted = await this.drawList(group.nodes, base)
          try {
            copy.call(this.driver, captured.texture, painted.texture,
              rect(sub.x - group.rect.x, sub.y - group.rect.y, sub.w, sub.h),
              [sub.x - plan.input.x, sub.y - plan.input.y])
          } finally { this.release(painted) }
        }
      }
      const patch = plan.sourcePatch && intersect(plan.sourcePatch, plan.input)
      if (patch?.w && patch.h) {
        const copy = this.driver.copyColorRegion
        if (!copy || !color) throw Error('Unsupported analytic backdrop patch')
        await this.reclaimForSurface(patch)
        const pixels = this.copy(backdrop, patch)
        try {
          copy.call(this.driver, captured.texture, pixels.texture, rect(0, 0, patch.w, patch.h),
            [patch.x - plan.input.x, patch.y - plan.input.y])
        } finally { this.release(pixels) }
      }
      filtered = await this.filterBoxRegion(captured, plan)
      return filtered
    } finally {
      if (filtered !== captured) this.release(captured)
    }
  }
