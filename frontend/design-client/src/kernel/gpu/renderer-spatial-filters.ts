import { motion_blur_cascade_passes, motion_blur_kernel, sketch_gaussian_parameters, sketch_gaussian_regions, sketch_motion_blur_passes, small_gaussian_kernel_rgba, zoom_blur_coordinates } from '../../generated/design-kernel/design_kernel'
import type { Effect } from '../../model'
import { SKETCH_LAYER_GAUSSIAN_MODE } from './compositor-modes'
import type {Surface, GpuRendererHost } from './renderer-surface-math'
import { sceneScale as scale } from './scene-index'
import { parameters, rect, type GpuNode, type Rect } from './types'
import { ZOOM_MASK_COMPOSITE_MODE, ZOOM_MASK_SUMMARY_MODE, ZOOM_UNIFORM_BLOCK, ZOOM_UNIFORM_LEAF } from './zoom-focus-mask'
const STAGES = [1, 2, 1, 2, 1, 2]
const frozenPlanJson = new WeakMap<object, string>()
function planJson(plan: object): string {
  if (!Object.isFrozen(plan)) return JSON.stringify(plan)
  let json = frozenPlanJson.get(plan)
  if (json === undefined) {
    json = JSON.stringify(plan)
    frozenPlanJson.set(plan, json)
  }
  return json
}
const planLayouts = new WeakMap<object, { rect: [number, number, number, number]; layout: Int32Array }>()
function sketchGaussianLayout(plan: NonNullable<GpuNode['sketchLayerGaussian']>, encoded: string, rect: Rect): Int32Array {
  if (!Object.isFrozen(plan)) return sketch_gaussian_regions(encoded, JSON.stringify(rect))
  const cached = planLayouts.get(plan)
  if (cached && Object.is(cached.rect[0], rect.x) && Object.is(cached.rect[1], rect.y) &&
      Object.is(cached.rect[2], rect.w) && Object.is(cached.rect[3], rect.h)) return cached.layout
  const layout = sketch_gaussian_regions(encoded, JSON.stringify(rect))
  planLayouts.set(plan, { rect: [rect.x, rect.y, rect.w, rect.h], layout })
  return layout
}
export function zoomFilterKernel(this: GpuRendererHost, bounds: Rect, n: GpuNode, zoom: NonNullable<Effect['zoomBlur']>) {
    return this.filterKernel(`zoom:${JSON.stringify([bounds,n.matrix,n.size,zoom.center,!!n.sketchZoomSampling])}`,zoom.amount,
      ()=>zoom_blur_coordinates(JSON.stringify(zoom),new Float64Array(n.matrix),new Float64Array(n.size),
        JSON.stringify(bounds),n.sketchZoomSampling),values=>[256,values.length/1024])
  }
export async function composeZoomedMask(this: GpuRendererHost, n: GpuNode, zoom: NonNullable<Effect['zoomBlur']>, backdrop: Surface, output: Rect) {
    const bounds=n.rect
    const leaf=rect(0,0,Math.ceil(bounds.w/ZOOM_UNIFORM_LEAF),Math.ceil(bounds.h/ZOOM_UNIFORM_LEAF))
    const coarse=rect(0,0,Math.ceil(bounds.w/ZOOM_UNIFORM_BLOCK),Math.ceil(bounds.h/ZOOM_UNIFORM_BLOCK))
    const bytes=16*(output.w*output.h+leaf.w*leaf.h+coarse.w*coarse.h)
    if (bounds.w*bounds.h < 262144 || this.workingBytes+bytes > this.frameBudget) return
    const mask=await this.fillMask(n)
    this.checkFrameCurrent()
    if (!mask.normalizedCoverage && !mask.texture.binaryCoverage) return
    const kernel=this.zoomFilterKernel(bounds,n,zoom)
    if (this.workingBytes+bytes > this.frameBudget) return
    const configure=(u:Float32Array) => {
      u.set([bounds.x,bounds.y,bounds.w,bounds.h],4)
      u.set([mask.rect.x,mask.rect.y,mask.rect.w,mask.rect.h],52)
    }
    const leaves=this.run(ZOOM_MASK_SUMMARY_MODE,leaf,[mask],configure,15,undefined,false,undefined,true)
    let blocks:Surface|undefined
    try {
      blocks=this.run(ZOOM_MASK_SUMMARY_MODE,coarse,[mask,leaves], u=>{configure(u);u[36]=1},15,undefined,false,undefined,true)
      return this.run(ZOOM_MASK_COMPOSITE_MODE,output,[mask,kernel,blocks,backdrop],u=>{
        configure(u)
        const b=backdrop.rect
        u.set([b.x,b.y,b.w,b.h],44)
        u.set([...this.color(n.fills[0].color),1],48)
      })
    } finally {this.release(leaves,blocks)}
  }
export async function sketchLayerGaussian(this: GpuRendererHost, input: Surface, n: GpuNode, plan: NonNullable<GpuNode['sketchLayerGaussian']>): Promise<Surface>  {
    const rotates = !!plan.rotation
    const readsBitmap = rotates || plan.phase.some(Boolean)
    if (input.texture.transparentZero && !readsBitmap) return input
    const encoded = planJson(plan)
    const layout = sketchGaussianLayout(plan, encoded, input.rect)
    const header = 16, bandLength = 16
    const draw = async (r: Rect, inputs: Surface[], configure: (u: Float32Array) => void) => {
      await this.reclaimForSurface(r)
      this.checkFrameCurrent()
      return this.run(SKETCH_LAYER_GAUSSIAN_MODE, r, inputs, configure, 15, undefined, false, undefined, true)
    }
    if (layout.length === header) {
      await this.reclaimForSurface(input.rect)
      this.checkFrameCurrent()
      return this.empty(input.rect)
    }
    const bitmap = readsBitmap ? this.imageFor(n.fills[0].image!) : undefined
    const dims = bitmap ? [bitmap.rect.w, bitmap.rect.h] : [0, 0]
    const key = JSON.stringify([plan.logicalSize, plan.scale, plan.margin, plan.phase, plan.rotation, dims])
    const rows = rotates ? 10 : 8
    const kernel = this.filterKernel(`sketch-layer-gaussian:${key}`, plan.tapCount,
      () => sketch_gaussian_parameters(encoded, dims[0], dims[1]), values => [values.length / (4 * rows), rows])
    const downsample = plan.work[0] > layout[12]
    const shifted = downsample && !rotates && readsBitmap
    const expanded = !readsBitmap && (input.texture.uniformColor || input.texture.scalarCoverage) ? this.copy(input) : undefined
    const configureProjection = (u: Float32Array, axis: number) => {
      u.set([3, axis, Number(downsample)], 36)
      u.set(plan.mirrored.map(Number), 40)
      u.set(layout.subarray(10, 14), 44)
    }
    const finalPass = (u: Float32Array) => {
      if (rotates) {
        const { x, y, w, h } = plan.output
        u[36] = 5
        u.set([x, y, w, h], 40)
        u.set(layout.subarray(14, 16), 44)
        u[46] = Number(!downsample)
      } else if (shifted) {
        u[36] = 4
        u.set(layout.subarray(4, 7), 40)
        u.set(layout.subarray(7, 10), 44)
      } else configureProjection(u, Number(downsample))
    }
    let current: Surface | undefined
    let result: Surface | undefined
    try {
      if (layout.length > header + bandLength) {
        await this.reclaimForSurface(input.rect)
        this.checkFrameCurrent()
        result = this.run(12, input.rect, [], undefined, 15, undefined, false, undefined, true)
      }
      const region = (at: number) => ({x: layout[at], y: layout[at + 1], w: layout[at + 2], h: layout[at + 3]})
      for (let at = header; at < layout.length; at += bandLength) {
        const band = region(at), work = region(at + 4), projection = region(at + 8)
        current = await draw(work, [bitmap || expanded || input, kernel], u => {
          u[36] = rotates ? 6 : 0
          u.set(bitmap ? [bitmap.rect.x, bitmap.rect.y, 1, 1] : layout.subarray(0, 4), 44)
        })
        for (const stage of STAGES) {
          const next = await draw(work, [current], u => u.set([stage, plan.tapCount], 36))
          this.release(current)
          current = next
        }
        if (!rotates || downsample) {
          const projected = await draw(projection, [current, kernel], u => configureProjection(u, Number(!downsample)))
          this.release(current)
          current = projected
        }
        if (shifted || rotates && downsample) {
          const next = await draw(region(at + 12), [current, kernel], u => configureProjection(u, 1))
          this.release(current)
          current = next
        }
        if (result) {
          const u = parameters(result.rect, current.rect, kernel.rect)
          u[16] = SKETCH_LAYER_GAUSSIAN_MODE
          finalPass(u)
          const clip = {...band, x: band.x - result.rect.x, y: band.y - result.rect.y}
          this.driver.pass(result.texture, u, [current.texture, kernel.texture], clip)
          this.passPixels += band.w * band.h
        } else {
          result = await draw(input.rect, [current, kernel], finalPass)
        }
        this.release(current)
        current = undefined
      }
      const value = result!
      result = undefined
      return value
    } finally { this.release(current, expanded, result) }
  }
export async function spatialBlur(this: GpuRendererHost, input: Surface, n: GpuNode, fx: Effect, isMask = false, outputRect?: Rect): Promise<Surface>  {
    if(fx.zoomBlur){
      if(fx.zoomBlur.amount===0)return input
      const kernel=this.zoomFilterKernel(input.rect,n,fx.zoomBlur)
      const render = () => this.run(62,input.rect,[input,kernel])
      return this.admitSurface(input.rect, 1, false, false, [input, kernel], render) ?? render()
    }
    if (fx.radius === 0) return input
    if (fx.kind === 'gaussian-blur') {
      const plan = n.sketchLayerGaussian
      if (this.driver.managed && plan && (!isMask || !plan.rotation && !plan.phase.some(Boolean))) {
        return this.sketchLayerGaussian(input, n, plan)
      }
      const sigma = fx.radius * scale(n.matrix)
      if (fx.gradientBlur?.sketch) return this.sketchBlurRamp(input, n, fx, sigma, false)
      if (sigma >= 0.1 && sigma <= 2) {
        if (input.texture.transparentZero) return input
        // Match effects::sketch_small_gaussian_sigma (2/sqrt(π)) and its reach.
        const reach = Math.ceil(3 * sigma * 2 / Math.sqrt(Math.PI))
        const kernel = this.smallGaussianKernel(sigma)
        const run = () => {
          // Mode 22, policy 4 uses the supplied rational or Q24 weights.
          // It bypasses the optional tent display approximation.
          const expand = input.texture.uniformColor || input.texture.scalarCoverage
          const source = expand ? this.copy(input) : input
          let h: Surface | undefined
          try {
            h = this.run(22, input.rect, [source, kernel], u => u.set([reach, 0, 0, 4], 36))
            return this.run(22, input.rect, [h, kernel], u => u.set([reach, 1, 0, 4], 36))
          } finally {
            this.release(h, expand ? source : undefined)
          }
        }
        const copies = input.texture.uniformColor || input.texture.scalarCoverage ? 3 : 2
        return await (this.admitSurface(input.rect, copies, false, false, [input, kernel], run) ?? run())
      }
      const wide=await this.wideImageGaussian(input,n,sigma)
      return wide || await this.foregroundBlur(input, n, fx, sigma, false, outputRect)
    }
    const direction = [n.matrix[0],n.matrix[1],n.matrix[2],n.matrix[3],0,0]
    if (n.sketchMotionOutput) {
      const stages = sketch_motion_blur_passes(fx.radius, fx.motionAngle ?? 0, new Float64Array(direction))
      const { x, y, w, h } = n.sketchMotionOutput
      let current = input
      try {
        for (let at = 0; at < stages.length; at += 20) {
          const source = current
          const uniforms = stages.subarray(at, at + 20)
          const run = () => this.run(61, input.rect, [source], u => {
            u.set(uniforms, 36)
            u.set([x, y, x + w, y + h], 56)
          }, 15, undefined, false, undefined, true)
          current = await (this.admitSurface(input.rect, 1, false, false, [source], run) ?? run())
          if (source !== input) this.release(source)
        }
        return current
      } catch (error) {
        if (current !== input) this.release(current)
        throw error
      }
    }
    const motionAngle = fx.motionAngle ?? 0
    const modAngle = ((motionAngle % 360) + 360) % 360
    const sin = modAngle === 0 || modAngle === 180 ? 0 : modAngle === 90 ? 1 : modAngle === 270 ? -1 : Math.sin(motionAngle * Math.PI / 180)
    const cos = modAngle === 0 ? 1 : modAngle === 180 ? -1 : modAngle === 90 || modAngle === 270 ? 0 : Math.cos(motionAngle * Math.PI / 180)
    const dirX = direction[0] * cos + direction[2] * sin
    const dirY = direction[1] * cos + direction[3] * sin
    if (fx.radius * Math.hypot(dirX, dirY) > 512) {
      const stages = motion_blur_cascade_passes(fx.radius, motionAngle, new Float64Array(direction))
      let current = input
      try {
        for (let at = 0; at < stages.length; at += 20) {
          const source = current
          const uniforms = stages.subarray(at, at + 20)
          const run = () => this.run(61, input.rect, [source], u => {
            u.set(uniforms, 36)
          }, 15, undefined, false, undefined, true)
          current = await (this.admitSurface(input.rect, 1, false, false, [source], run) ?? run())
          if (source !== input) this.release(source)
        }
        return current
      } catch (error) {
        if (current !== input) this.release(current)
        throw error
      }
    }
    const kernel = this.filterKernel(`motion:${JSON.stringify([direction,motionAngle])}`,fx.radius,
      () => motion_blur_kernel(fx.radius,motionAngle,new Float64Array(direction)), values => [256,values.length/1024])
    const pending = this.admitSurface(input.rect,1,false,false,[input,kernel],()=>this.run(61,input.rect,[input,kernel]))
    return pending ? await pending : this.run(61,input.rect,[input,kernel])
  }
export function smallGaussianKernel(this: GpuRendererHost, sigma: number): Surface  {
    return this.filterKernel('small-gaussian', sigma, () => {
      const coefficients = small_gaussian_kernel_rgba(sigma, !this.driver.managed)
      if (!coefficients) throw Error('Invalid small Gaussian sigma')
      return coefficients
    })
  }
