// Only immutable, built-in WGSL enters these caches. No scene, uniforms,
// bindings, labels derived from documents or persistent driver blobs.
import { compositorSpecialization, stageSources, type WgslStageEntry } from './wgsl-specialization'
import { WINDOWS_FILL, WINDOWS_IMAGE, WINDOWS_SOLID, withWindowsPaint } from './windows-paint'
import { WINDOWS_NORMAL_BACKDROP, withNormalBackdrop } from './windows-normal-backdrop'

const maxPrograms = 4
const maxChars = 2 * 1024 * 1024

type Recipe = {
  source: string
  signature: string
  program: ReturnType<typeof compositorSpecialization> & { readonly normalBackdrop: boolean; readonly splitPaint: boolean }
  chars: number
}

const recipes: Recipe[] = []

/** A fresh device in the same worker can reuse the CPU transformation.
 * Compare the entire assembled source and ordered entry/constant list.
 * The driver may bind different formats to the same entry, but those
 * pipelines and layouts remain with its device-owned pipeline registry. */
export function windowsCompositor(source: string, requests: readonly WgslStageEntry[], allowNormalBackdrop = false) {
  const signature = JSON.stringify([allowNormalBackdrop, requests.map(({ entryPoint, constants }) =>
    [entryPoint, Object.entries(constants ?? {})])])
  const index = recipes.findIndex(value => value.source === source && value.signature === signature)
  if (index >= 0) {
    const hit = recipes.splice(index, 1)[0]
    if (hit) {
      recipes.push(hit)
      return hit.program
    }
  }
  const variant = allowNormalBackdrop ? withNormalBackdrop(source) : undefined
  const constants = { COMPOSITOR_MODE: WINDOWS_NORMAL_BACKDROP }
  const paint = allowNormalBackdrop && requests.some(r => r.constants?.COMPOSITOR_MODE === 2)
    ? withWindowsPaint(variant ?? source) : undefined
  const stages = [...requests]
  if (variant) stages.push({ entryPoint: 'fragment', constants })
  const paintModes = [WINDOWS_FILL, WINDOWS_IMAGE].map(COMPOSITOR_MODE => ({ COMPOSITOR_MODE }))
  if (paint) for (const mode of paintModes) stages.push({ entryPoint: 'fragment', constants: mode })
  const compiled = compositorSpecialization(paint ?? variant ?? source, stages)
  const splitPaint = !!paint && paintModes.every(mode => !compiled.entry('fragment', mode).constants)
  const normalBackdrop = !!variant && !compiled.entry('fragment', constants).constants
  const program = Object.freeze({ ...compiled, normalBackdrop, splitPaint })
  const chars = source.length + signature.length + program.code.length
  if (chars <= maxChars) {
    let used = recipes.reduce((n, entry) => n + entry.chars, 0)
    while (recipes.length >= maxPrograms || used + chars > maxChars) {
      const oldest = recipes.shift()
      if (!oldest) break
      used -= oldest.chars
    }
    recipes.push({ source, signature, program, chars })
  }
  return program
}

// Keep the readback-only entry out of every interactive startup module.
export function windowsSolidSource(source: string) {
  const painted = withWindowsPaint(source, true)
  if (!painted) throw new Error('Unsupported Windows solid paint source')
  const constants = { COMPOSITOR_MODE: WINDOWS_SOLID }
  const program = compositorSpecialization(painted, [{ entryPoint: 'fragment', constants }])
  const entry = program.entry('fragment', constants)
  if (entry.constants || entry.entryPoint === 'fragment') throw new Error('Missing Windows solid specialization')
  const [code] = stageSources(program.code, [[entry.entryPoint]])
  if (!code) throw new Error('Missing Windows solid stage')
  return { code, entryPoint: entry.entryPoint }
}

export async function windowsSolidStage(device: GPUDevice, source?: string) {
  if (!source) throw new Error('Missing Windows readback source')
  const { code, entryPoint } = windowsSolidSource(source)
  const { module, errors } = await checkedShader(device, code, 'Windows solid readback', true)
  if (errors.length) throw new Error('Windows solid stage compilation failed')
  return { module, entryPoint }
}

// Limit the WGSL the Windows translator sees on the cold path.
// Share a small vertex module and fixed groups of common fragment programs.
// All uncommon entries and generic overrides still use the original module.
export async function windowsStages(device: GPUDevice, program: ReturnType<typeof windowsCompositor>, full: GPUShaderModule, paint: string) {
  const mode = (COMPOSITOR_MODE: number) => program.entry('fragment', { COMPOSITOR_MODE }).entryPoint
  const groups = [
    ['quad', program.entry(paint, { COMPOSITOR_MODE: 12 }).entryPoint, program.entry('exactPresent').entryPoint],
    ['exactNormal', 'exactNormalCorner', 'exactCopyCorner', 'exactSolidPaintOver', 'exactResolveStep', 'exactImageResolveStep', 'exactAlphaResolve', 'exactShadowOver'].map(name => program.entry(name).entryPoint),
    [1, 6, 15, 19, 21, 23, 24, 29, WINDOWS_NORMAL_BACKDROP].map(mode),
    [26, 27, 28, 65, WINDOWS_IMAGE, WINDOWS_FILL].map(mode),
  ]
  let slices: string[]
  try { slices = stageSources(program.code, groups) }
  catch { return undefined } // A new shader shape retains its already validated full module.
  const modules = await Promise.all(slices.map(code => checkedShader(device, code, 'Windows compositor stages', true)))
  const fragments = new Map<string, GPUShaderModule>()
  for (const [i, { module, errors }] of modules.entries()) {
    const names = groups[i]
    if (errors.length || !names) return
    for (const entry of names) fragments.set(entry, module)
  }
  const vertex = fragments.get('quad')
  if (vertex) return { vertex, fragment: (name: string) => fragments.get(name) ?? full }
}

type Checked = { module: GPUShaderModule; errors: GPUCompilationMessage[] }
type Modules = Map<string, Promise<Checked>>
const devices = new WeakMap<GPUDevice, Modules>()

async function check(device: GPUDevice, code: string, label: string): Promise<Checked> {
  const module = device.createShaderModule(label ? { code, label } : { code })
  const info = await module.getCompilationInfo()
  return { module, errors: info.messages.filter(message => message.type === 'error') }
}

/** Deduplicate validation and shader creation per live device. A rejected
 * validation can be retried, and cannot evict a newer request for the code. */
export function checkedShader(device: GPUDevice, code: string, label: string, cache: boolean) {
  if (!cache || code.length > maxChars / maxPrograms) return check(device, code, label)
  let entries = devices.get(device)
  if (!entries) {
    entries = new Map()
    devices.set(device, entries)
    void device.lost.then(() => devices.delete(device))
  }
  const modules = entries
  const hit = modules.get(code)
  if (hit) {
    modules.delete(code)
    modules.set(code, hit)
    return hit
  }
  if (modules.size >= maxPrograms) {
    const oldest = modules.keys().next()
    if (!oldest.done) modules.delete(oldest.value)
  }
  const pending = check(device, code, label)
  modules.set(code, pending)
  function forget() {
    if (modules.get(code) === pending) modules.delete(code)
  }
  void pending.then(({ errors }) => { if (errors.length) forget() }, forget)
  return pending
}
