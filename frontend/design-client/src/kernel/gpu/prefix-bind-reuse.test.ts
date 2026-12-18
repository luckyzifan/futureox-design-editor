import { expect, test } from 'vitest'
import { TexturePrefix } from './texture-prefix'
import { prefixBandSize } from './prefix-band'

test('dynamic prefix uniforms reuse bind groups across channels/bands and cache texture views', () => {
  let groups = 0, views = 0, uniformCalls = 0
  const bufferA = { id: 'A' }, bufferB = { id: 'B' }
  const pipeline = { scan: 'scan', solve: 'solve' }
  const prefix = Object.create(TexturePrefix.prototype) as TexturePrefix
  Object.assign(prefix, {
    dynamicUniform: true,
    sourceLayout: {},
    scratchGroup: {},
    resolve: ['r0', 'r1', 'r2', 'r3'],
    scan: pipeline.scan,
    solve: pipeline.solve,
    device: {
      createBindGroup(descriptor: any) {
        groups++
        return { descriptor, id: groups }
      },
    },
    uniform(_u: Float32Array) {
      uniformCalls++
      // Simulate a 4-slot uniform arena rolling after four allocations.
      const buffer = Math.floor((uniformCalls - 1) / 4) % 2 === 0 ? bufferA : bufferB
      const offset = ((uniformCalls - 1) % 4) * 1024
      return { buffer, offset, size: 1024 }
    },
  })
  const bound: number[][] = []
  const makePass = () => {
    const pass: any = {
      setPipeline() {},
      setBindGroup(slot: number, _group: any, offsets?: number[]) {
        if (slot === 0) bound.push(offsets ?? [])
      },
      setScissorRect() {},
      dispatchWorkgroups() {},
      draw() {},
      end() {},
    }
    return pass
  }
  const encoder = {
    beginComputePass: () => makePass(),
    beginRenderPass: () => makePass(),
  } as unknown as GPUCommandEncoder
  const texture = (width: number, height: number) => ({
    width, height, format: 'rgba32float',
    createView() { views++; return { id: views } },
  }) as unknown as GPUTexture
  const target = texture(1032, 59), source = texture(3484, 59), blank = texture(1, 1)
  const rect = { x: -13, y: 37, w: 1032, h: 59 }, u = new Float32Array(256)
  u.set([rect.x, rect.y, rect.w, rect.h], 0)
  u.set([-13, 37, source.width, source.height], 4)
  u.set([1224.3035888671875, 0, 0, 1], 36)
  u[16] = 22
  const bands = Math.ceil(59 / prefixBandSize(3484))
  const channels = 15, enabledChannels = 4
  expect(prefix.encode(() => encoder, target, [source, blank, blank], u, 1224.3035888671875, 'tent', rect, channels)).toBe(true)
  // 4 channels x bands passes, all sharing a bind group per uniform arena buffer.
  expect(uniformCalls).toBe(enabledChannels * bands)
  expect(groups).toBe(Math.ceil(uniformCalls / 4))
  expect(views).toBe(3)
  expect(bound).toHaveLength(enabledChannels * bands * 3)
  expect(bound.every((offsets) => offsets.length === 1 && offsets[0] % 1024 === 0)).toBe(true)
  // A second encode reuses cached texture views (but still allocates fresh uniforms/groups).
  expect(prefix.encode(() => encoder, target, [source, blank, blank], u, 1224.3035888671875, 'tent', rect, channels)).toBe(true)
  expect(views).toBe(3)
})
