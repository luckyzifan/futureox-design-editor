import type { GpuNode, GpuPaint, Rect } from './types'
import type { Surface } from './renderer-surface-math'

/** Narrow host interface on `GpuRenderer` used to composite baked Schema 44
 * `kind === 'shader'` layer effects via existing compositor modes
 * (12, 2, 15, 1, 3/plus-lighter), matching `shader_eval::apply_effect`. */
export interface ShaderEffectHost {
  sampleIndex: number | undefined
  surfaceNeedsAdmission(rect: Rect, copies?: number): boolean
  reclaimForSurface(rect: Rect, copies?: number): Promise<void>
  checkFrameCurrent(): void
  run(mode: number, out: Rect, inputs?: Surface[], set?: (u: Float32Array) => void): Surface
  paint(n: GpuNode, p: GpuPaint, mask: Surface, material: Surface | undefined, admit: true): Surface | Promise<Surface>
  combine(a: Surface, b: Surface, r: Rect, outside?: boolean): Surface
  compose(src: Surface, dst: Surface, mode?: string, opacity?: number, mask?: Surface, output?: Rect): Surface
  release(...surfaces: (Surface | undefined)[]): void
}

function findShaderEffectPaint(n: GpuNode, fxIndex: number): GpuPaint | undefined {
  const entry = n.shaderEffects?.find(item => item.index === fxIndex)
  const paint = entry?.paint
  return paint && paint.visible && paint.opacity > 0 && paint.kind === 'image' ? paint : undefined
}

async function applyOne(
  host: ShaderEffectHost,
  n: GpuNode,
  paint: GpuPaint,
  layer: Surface,
): Promise<Surface> {
  let full: Surface | undefined
  let sFull: Surface | undefined
  let source: Surface | undefined
  let keepMask: Surface | undefined
  let scaledDst: Surface | undefined
  try {
    if (host.surfaceNeedsAdmission(n.rect, 2)) await host.reclaimForSurface(n.rect, 2)
    host.checkFrameCurrent()
    full = host.run(12, n.rect, [], u => u.set([1, 1, 1, 1], 48))
    const painted = host.paint(n, paint, full, undefined, true)
    sFull = painted instanceof Promise ? await painted : painted
    if (host.surfaceNeedsAdmission(n.rect, 2)) await host.reclaimForSurface(n.rect, 2)
    host.checkFrameCurrent()
    source = host.run(15, n.rect, [sFull, sFull, layer], u => u.set([15, 0, 1, 1], 16))
    keepMask = host.combine(full, sFull, n.rect, true)
    if (host.surfaceNeedsAdmission(n.rect, 2)) await host.reclaimForSurface(n.rect, 2)
    host.checkFrameCurrent()
    scaledDst = host.run(15, n.rect, [layer, layer, keepMask], u => u.set([15, 0, 1, 1], 16))
    return host.compose(source, scaledDst, 'plus-lighter', 1, undefined, n.rect)
  } finally {
    host.release(full, sFull, source, keepMask, scaledDst)
  }
}

export async function applyShaderEffectSurface(
  host: ShaderEffectHost,
  n: GpuNode,
  fxIndex: number,
  layer: Surface,
): Promise<Surface> {
  const paint = findShaderEffectPaint(n, fxIndex)
  if (!paint) return layer
  const next = await applyOne(host, n, paint, layer)
  if (next !== layer) host.release(layer)
  return next
}

export async function applyShaderEffectPlanes(
  host: ShaderEffectHost,
  n: GpuNode,
  fxIndex: number,
  planes: Surface[],
): Promise<Surface[]> {
  const paint = findShaderEffectPaint(n, fxIndex)
  if (!paint) return planes
  const outputs: Surface[] = []
  const prevSample = host.sampleIndex
  try {
    for (let index = 0; index < planes.length; index++) {
      host.sampleIndex = index
      outputs.push(await applyOne(host, n, paint, planes[index]))
    }
    host.release(...planes)
    return outputs
  } catch (error) {
    host.release(...outputs)
    throw error
  } finally {
    host.sampleIndex = prevSample
  }
}
