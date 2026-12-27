import type { PipelineRegistry } from './pipeline-registry'

type CoveragePrograms = {
  registry: PipelineRegistry
  device: GPUDevice
  module: GPUShaderModule
  layout: GPUPipelineLayout
  cold: boolean
  scalarExtrema: boolean
  binary: Map<number, GPURenderPipeline>
  scalar: Map<number, GPURenderPipeline>
  checkOwner: () => void
  fragment: (mode: number) => GPUProgrammableStage
}

/** Keep one registry promise per coverage descriptor. A background upgrade
 * and an analytic scene can request the same binary program concurrently. */
export function registerCoveragePrograms(owner: CoveragePrograms) {
  const { registry, module, layout, device } = owner
  function registerGroup(group: 'binary' | 'scalar', modes: number[]) {
    const register = (mode: number) => {
      const key = `${group}:${mode}`
      registry.register(key, async () => {
        owner.checkOwner()
        const format = group === 'binary' ? 'rgba8unorm' : 'r32float'
        const pipeline = await device.createRenderPipelineAsync({
          layout, vertex: { module, entryPoint: 'quad' },
          fragment: { ...owner.fragment(mode), targets: [{ format }] },
          primitive: { topology: 'triangle-list' },
        })
        owner.checkOwner()
        owner[group].set(mode, pipeline)
      }, false)
      return key
    }
    const entries = modes.map(register)
    // The Windows rectangle mask uses exact scissored white draws. Keep
    // this descriptor out of the general scalar group and eager builds.
    if (owner.cold && group === 'scalar') register(12)
    registry.register(group, () => registry.prepare(entries))
  }
  registerGroup('binary', [12, 20])
  const modes = owner.cold ? [] : [12, 17, 20]
  if (owner.scalarExtrema) modes.unshift(5)
  registerGroup('scalar', modes)
}
