import { gradient_blur_composite_uniforms, sketch_blur_plate_filter, sketch_blur_radial_plate_schedule, sketch_blur_ramp_uniforms } from '../../generated/design-kernel/design_kernel'
import type { Effect } from '../../model'
import { backdropRadius, cachedFrozenJson, isDeepFrozenData } from '../render-dependency'
import { guardedPixelWindow } from './effect-region'
import { progressiveBackdropAxes, progressiveGaussianAnchors } from './progressive-backdrop-order'
import type {Surface, GpuRendererHost } from './renderer-surface-math'
import { sceneScale as scale } from './scene-index'
import type { GpuNode, Rect } from './types'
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
const guardedWindowJson = new WeakMap<object, string>()
function guardedWindowJsonFor(rect: Rect): string {
  if (!Object.isFrozen(rect)) return JSON.stringify(guardedPixelWindow(rect))
  let json = guardedWindowJson.get(rect)
  if (json === undefined) {
    json = JSON.stringify(guardedPixelWindow(rect))
    guardedWindowJson.set(rect, json)
  }
  return json
}
export async function sketchBlurRamp(this: GpuRendererHost, 
    input: Surface,
    node: GpuNode,
    effect: Effect,
    sigma: number,
    clampEdges: boolean,
    matrix: readonly number[] = node.matrix,
  ): Promise<Surface>  {
    if (!Number.isFinite(sigma) || sigma < 0 || sigma > 8192) throw Error('Sketch progressive blur sigma must be in [0,512]')
    if (sigma === 0 || input.texture.transparentZero) return input
    if (sigma > 512) {
      const levels = Math.min(8, Math.max(1, Math.ceil(Math.log2(sigma / 512))))
      const factor = 2 ** levels
      let small: Surface | undefined, filtered: Surface | undefined
      try {
        for (let i = 0; i < levels; i++) {
          const src = small || input, b = src.rect, left = Math.floor(b.x / 2), top = Math.floor(b.y / 2)
          const half: Rect = { x: left, y: top, w: Math.max(1, Math.ceil((b.x + b.w) / 2) - left), h: Math.max(1, Math.ceil((b.y + b.h) / 2) - top) }
          if (this.surfaceNeedsAdmission(half)) await this.reclaimForSurface(half)
          this.checkFrameCurrent()
          const next = this.run(75, half, [src], u => { u[37] = Number(!!src.texture.scalarCoverage) })
          if (small) this.release(small)
          small = next
        }
        const scaledMatrix = matrix.map(v => v / factor)
        filtered = await sketchBlurRamp.call(this, small!, node, effect, Math.min(512, sigma / factor), clampEdges, scaledMatrix)
        if (this.surfaceNeedsAdmission(input.rect)) await this.reclaimForSurface(input.rect)
        this.checkFrameCurrent()
        return this.run(74, input.rect, [filtered], u => {
          u[36] = factor
          u[37] = Number(!!filtered!.texture.scalarCoverage)
        })
      } finally {
        if (filtered && filtered !== small) this.release(filtered)
        if (small) this.release(small)
      }
    }
    const field = sketch_blur_ramp_uniforms(
      guardedWindowJsonFor(input.rect), matrixUniforms(matrix), cachedFrozenJson(effect.gradientBlur),
    )
    const axisAlignedBackdrop = clampEdges && matrix[1] === 0 && matrix[2] === 0
    const [a, b, c, d, x, y] = matrix
    const preservesSharp = axisAlignedBackdrop || !clampEdges && node.sharpLinearLayer && b === 0 && c === 0 &&
      a > 0 && d > 0 && Number.isInteger(x) && Number.isInteger(y) &&
      Number.isInteger(x + a * node.size[0]) && Number.isInteger(y + d * node.size[1])
    const schedule = sketch_blur_radial_plate_schedule(field, sigma, clampEdges, Boolean(preservesSharp))
    if (schedule.length >= 3) {
      let accum = input
      let prevSigma = 0
      try {
        for (let idx = 3; idx < schedule.length; idx++) {
          const level = schedule[idx]
          const kernel = sketch_blur_plate_filter(level, clampEdges)
          const weights = kernel.subarray(2)
          const axes = weights.length ? 2 : kernel[1] * 2
          let current = input
          try {
            for (let pass = 0; pass < axes; pass++) {
              if (this.surfaceNeedsAdmission(input.rect)) await this.reclaimForSurface(input.rect)
              this.checkFrameCurrent()
              const next = this.run(64, input.rect, [current], params => {
                params.set([0, 0, 0, 1, 0, 0, 0, 1], 36)
                params.set([kernel[0], pass % 2, Number(clampEdges), 0, 0, 0], 44)
                if (weights.length) {
                  params[49] = 4
                  params[52] = weights[0]
                  params[53] = weights.length - 1
                  const head = Math.min(8, weights.length - 1)
                  params.set(weights.subarray(1, 1 + head), 36)
                  params.set(weights.subarray(1 + head), 56)
                } else {
                  params[51] = Math.floor(pass / 2) % 4
                  params.set([0, 1], 64)
                }
              })
              if (current !== input) this.release(current)
              current = next
            }
          } catch (error) {
            if (current !== input) this.release(current)
            throw error
          }
          if (this.surfaceNeedsAdmission(input.rect)) await this.reclaimForSurface(input.rect)
          this.checkFrameCurrent()
          let blended: Surface
          try {
            blended = this.run(64, input.rect, [accum, current], params => {
              params.set(field.subarray(0, 8), 36)
              params.set([sigma, 0, Number(clampEdges), 0, 0, 2], 44)
              params[52] = prevSigma
              params[53] = level
              params.set(field.subarray(8), 64)
            })
          } catch (error) {
            if (current !== input) this.release(current)
            throw error
          }
          if (accum !== input && accum !== current) this.release(accum)
          if (current !== input) this.release(current)
          accum = blended
          prevSigma = level
        }
        return accum
      } catch (error) {
        if (accum !== input) this.release(accum)
        throw error
      }
    }
    // scheduled_boxes in sketch_progressive_blur.rs. A sharp stop must not
    // keep the strong end on three boxes; the shader skips the fourth pair
    // where the local radius is still below four device pixels.
    const ramp = effect.gradientBlur?.sketch
    const maxStrength = ramp?.stops.reduce((max, stop) => Math.max(max, stop.strength), 0) ?? 0
    const variable = !!ramp && (ramp.shape === 'radial' || ramp.stops.length > 2)
    const boxes = variable && sigma * maxStrength >= 4 ? 4 : 3
    let current = input
    try {
      for (let pass = 0; pass < boxes * 2; pass++) {
        if (this.surfaceNeedsAdmission(input.rect)) await this.reclaimForSurface(input.rect)
        this.checkFrameCurrent()
        const blendSharp = preservesSharp && pass + 1 === boxes * 2
        const next = this.run(64, input.rect, blendSharp ? [current, input] : [current], params => {
          params.set(field.subarray(0, 8), 36)
          params.set([sigma, pass % 2, Number(clampEdges), 0, 0, Number(blendSharp)], 44)
          params[51] = Math.floor(pass / 2)
          params.set(field.subarray(8), 64)
        })
        if (current !== input) this.release(current)
        current = next
      }
      return current
    } catch (error) {
      if (current !== input) this.release(current)
      throw error
    }
  }
export async function gradientBlur(this: GpuRendererHost, sharp:Surface, blurred:Surface, n:GpuNode, fx:Effect):Promise<Surface>  {
    if(!fx.gradientBlur)return blurred
    // The inverse guard uses integer bounds. The shader keeps the capture's
    // actual origin, including the fractional offset of a backdrop.
    const boundsJson = fx.kind === 'background-blur' ? guardedWindowJsonFor(sharp.rect) : cachedFrozenJson(sharp.rect)
    const values = gradient_blur_composite_uniforms(
      boundsJson, matrixUniforms(n.matrix), cachedFrozenJson(fx.gradientBlur),
    )
    return this.run(46, sharp.rect, [sharp, blurred], u => {
      u.set(values.subarray(0, 4), 36)
      u.set(values.subarray(4, 6), 40)
    })
  }
export async function consumeBackdropGradient(this: GpuRendererHost, sharp: Surface, blurred: Surface, n: GpuNode, fx: Effect) {
    try {
      return await this.gradientBlur(sharp, blurred, n, fx)
    } finally {
      this.release(sharp, blurred === sharp ? undefined : blurred)
    }
  }
export async function progressiveLayerBlur(this: GpuRendererHost, input: Surface, n: GpuNode, fx: Effect): Promise<Surface>  {
    if (!this.driver.managed) return this.variableTentBackdrop(input, n, fx, false)
    if (!this.scene.integratedBlur && !this.scene.colorManagement)
      return this.analyticGaussianBackdrop(input, n, fx)
    return this.floatBackdropEndpoints(input, n, fx, false)
  }
  /** Background progressive: one separable tent whose radius is the authored
   * segment. */
export function variableTentBackdrop(this: GpuRendererHost, background: Surface, n: GpuNode, fx: Effect, cropped: boolean): Surface  {
    const ramp = fx.gradientBlur!
    const factor = scale(n.matrix)
    const values = gradient_blur_composite_uniforms(
      guardedWindowJsonFor(background.rect), matrixUniforms(n.matrix), cachedFrozenJson(ramp),
    )
    const r0 = fx.radius * ramp.startCount * factor
    const r1 = fx.radius * ramp.endCount * factor
    const pass = (input: Surface, axis: number) => this.run(65, input.rect, [input], u => {
      u.set(values.subarray(0, 3), 36)
      u[40] = r0
      u[41] = r1
      u[44] = axis
      u[45] = cropped ? 1 : 0
    })
    // values[0] and values[1] are the CPU field's a and b. Filter along the
    // segment first, matching variable_endpoint_tent.
    const [firstAxis, secondAxis] = progressiveBackdropAxes(values[0], values[1])
    const first = pass(background, firstAxis)
    if (first !== background) this.release(background)
    const second = pass(first, secondAxis)
    if (second !== first) this.release(first)
    return second
  }
export async function floatBackdropEndpoints(this: GpuRendererHost, source: Surface, n: GpuNode, fx: Effect, cropped: boolean): Promise<Surface>  {
    const ramp = fx.gradientBlur!
    const factor = scale(n.matrix)
    const startSigma = fx.radius * ramp.startCount * factor / 2
    const endSigma = fx.radius * ramp.endCount * factor / 2
    let start: Surface | undefined
    let end: Surface | undefined
    let output: Surface | undefined
    try {
      start = await this.blur(source, startSigma, cropped, false, false, true)
      if (startSigma === endSigma) {
        output = start
      } else {
        end = await this.blur(source, endSigma, cropped, false, false, true)
        if (this.surfaceNeedsAdmission(source.rect)) await this.reclaimForSurface(source.rect)
        this.checkFrameCurrent()
        const field = gradient_blur_composite_uniforms(
          guardedWindowJsonFor(source.rect), matrixUniforms(n.matrix), cachedFrozenJson(ramp),
        )
        output = this.run(46, source.rect, [start, end], u => {
          u.set(field.subarray(0, 3), 36)
          u[44] = 1
        })
      }
      return output
    } finally {
      this.release(source === output ? undefined : source,
        start === output ? undefined : start, end === output ? undefined : end)
    }
  }

export async function analyticGaussianBackdrop(this: GpuRendererHost, source: Surface, n: GpuNode, fx: Effect): Promise<Surface>  {
    const ramp = fx.gradientBlur!
    const factor = scale(n.matrix)
    const startSigma = fx.radius * ramp.startCount * factor / 2
    const endSigma = fx.radius * ramp.endCount * factor / 2
    const maxSigma = Math.max(startSigma, endSigma)
    if (!Number.isFinite(startSigma) || !Number.isFinite(endSigma) ||
        startSigma < 0 || endSigma < 0 || maxSigma > 8192)
      throw Error('Progressive background blur sigma must be in [0, 512]')
    if (maxSigma > 512) {
      const levels = Math.min(8, Math.max(1, Math.ceil(Math.log2(maxSigma / 512))))
      const factor = 2 ** levels
      let small: Surface | undefined, filtered: Surface | undefined
      try {
        for (let i = 0; i < levels; i++) {
          const src = small || source, b = src.rect, left = Math.floor(b.x / 2), top = Math.floor(b.y / 2)
          const half: Rect = { x: left, y: top, w: Math.max(1, Math.ceil((b.x + b.w) / 2) - left), h: Math.max(1, Math.ceil((b.y + b.h) / 2) - top) }
          if (this.surfaceNeedsAdmission(half)) await this.reclaimForSurface(half)
          this.checkFrameCurrent()
          const next = this.run(75, half, [src], u => { u[37] = Number(!!src.texture.scalarCoverage) })
          if (small) this.release(small)
          small = next
        }
        const scaledNode: GpuNode = { ...n, matrix: n.matrix.map(v => v / factor) as GpuNode['matrix'] }
        filtered = await analyticGaussianBackdrop.call(this, small!, scaledNode, fx)
        if (this.surfaceNeedsAdmission(source.rect)) await this.reclaimForSurface(source.rect)
        this.checkFrameCurrent()
        const out = this.run(74, source.rect, [filtered], u => {
          u[36] = factor
          u[37] = Number(!!filtered!.texture.scalarCoverage)
        })
        this.release(source)
        return out
      } catch (error) {
        if (filtered && filtered !== small) this.release(filtered)
        if (small && small !== filtered) this.release(small)
        throw error
      } finally {
        if (filtered && filtered !== small) this.release(filtered)
        if (small && small !== filtered) this.release(small)
      }
    }
    const values = gradient_blur_composite_uniforms(
      guardedWindowJsonFor(source.rect), matrixUniforms(n.matrix), cachedFrozenJson(ramp),
    )
    if (startSigma === endSigma || (values[0] === 0 && values[1] === 0)) {
      let blurred: Surface | undefined
      try {
        blurred = await this.blur(source, startSigma, false, false, false, true)
        return blurred
      } finally {
        if (blurred !== source) this.release(source)
      }
    }
    const anchors = progressiveGaussianAnchors(n.matrix, ramp.start, ramp.end)
    let current = source
    try {
      for (const axis of progressiveBackdropAxes(values[0], values[1])) {
        if (this.surfaceNeedsAdmission(current.rect)) await this.reclaimForSurface(current.rect)
        this.checkFrameCurrent()
        const next = this.run(66, current.rect, [current], u => {
          u[36] = values[0]
          u[37] = values[1]
          u[38] = startSigma
          u[39] = endSigma
          u.set(anchors.p0, 40)
          u[44] = axis
          u[45] = anchors.p1Hi[0]
          u[46] = anchors.p1Hi[1]
          u[47] = 0
          u[48] = anchors.p1Lo[0]
          u[49] = anchors.p1Lo[1]
        })
        if (next !== current) this.release(current)
        current = next
      }
      return current
    } catch (error) {
      this.release(current)
      throw error
    }
  }

export async function filterBackdropEffect(this: GpuRendererHost, background: Surface, n: GpuNode, fx: Effect, cropped: boolean): Promise<Surface>  {
    if (fx.kind === 'background-blur' && fx.gradientBlur && !fx.gradientBlur.sketch) {
      if (!this.scene.floatCompositing) return this.variableTentBackdrop(background, n, fx, cropped)
      if (!this.scene.integratedBlur && !this.scene.colorManagement && !cropped)
        return this.analyticGaussianBackdrop(background, n, fx)
      return this.floatBackdropEndpoints(background, n, fx, cropped)
    }
    const sigma = (backdropRadius(fx) * scale(n.matrix)) / 2
    const blurred = fx.sketchBackdrop && fx.kind === 'glass'
      ? this.blur(background, fx.radius * scale(n.matrix), true, false, false, true, false, true)
      : cropped
        ? await this.blurBackdropRegion(background, sigma, n)
        : this.blur(background, sigma, false)
    const surface = blurred instanceof Promise ? await blurred : blurred
    if (surface !== background) this.release(background)
    return surface
  }
