import { beforeEach, describe, expect, test } from 'vitest'
import { programBuildsSettled, trackProgramBuilds } from './program-builds'

// Contract of the program-build count a worker uses before it ends itself.
// Only the GPU boundary is fake: a build is a promise the test settles by hand
// (no WGSL, programs or timing).

function deferred<T = unknown>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fakeDevice(builds: { render: () => Promise<unknown>; compute?: () => Promise<unknown> } = { render: () => Promise.resolve({}) }) {
  const synchronous = { pipeline: true }
  return {
    synchronous,
    device: {
      createRenderPipeline: () => synchronous.pipeline,
      createRenderPipelineAsync: builds.render,
      createComputePipelineAsync: builds.compute ?? (() => Promise.resolve({})),
      destroy: () => {},
    } as unknown as GPUDevice,
  }
}

describe('program builds in flight', () => {
  beforeEach(async () => { await programBuildsSettled() })

  test('an asynchronous build counts until it settles', async () => {
    const first = deferred(), second = deferred()
    const { device } = fakeDevice({ render: () => first.promise, compute: () => second.promise })
    let settled = false
    const result = trackProgramBuilds(device)
    const render = device.createRenderPipelineAsync({} as GPURenderPipelineDescriptor)
    const compute = device.createComputePipelineAsync({} as GPUComputePipelineDescriptor)
    void programBuildsSettled().then(() => { settled = true })
    expect(result).toBe(device)
    await Promise.resolve(); await Promise.resolve()
    expect(settled).toBe(false)
    first.resolve({ render: true }); second.resolve({ compute: true })
    expect(await render).toEqual({ render: true })
    expect(await compute).toEqual({ compute: true })
    await programBuildsSettled()
    expect(settled).toBe(true)
  })

  test('a build started while waiting is waited for too', async () => {
    const first = deferred(), later = deferred()
    let started = false
    const { device } = fakeDevice({ render: () => (started ? later.promise : first.promise) })
    trackProgramBuilds(device)
    const build = device.createRenderPipelineAsync({} as GPURenderPipelineDescriptor)
    let settled = false
    void programBuildsSettled().then(() => { settled = true })
    first.resolve({})
    await build
    started = true
    void device.createRenderPipelineAsync({} as GPURenderPipelineDescriptor).catch(() => {})
    await Promise.resolve(); await Promise.resolve()
    later.resolve({})
    await programBuildsSettled()
    expect(settled).toBe(true)
  })

  test('a build that the last build\'s later continuations start is waited for too', async () => {
    const first = deferred(), later = deferred()
    let builds = 0
    const { device } = fakeDevice({ render: () => (++builds === 1 ? first.promise : later.promise) })
    trackProgramBuilds(device)
    const build = device.createRenderPipelineAsync({} as GPURenderPipelineDescriptor)
    let settled = false
    const settling = programBuildsSettled().then(() => { settled = true })
    // Two continuations after the first build: when it settles, they start the
    // next build in the same turn, after the check's own continuation has run.
    void Promise.all([build]).then(() => build).then(() => device.createRenderPipelineAsync({} as GPURenderPipelineDescriptor).catch(() => {}))
    await new Promise(resolve => setTimeout(resolve, 20))
    first.resolve({})
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(builds).toBe(2)
    expect(settled).toBe(false)
    later.resolve({})
    await settling
    expect(settled).toBe(true)
  })

  test('a failed build counts as settled', async () => {
    const failed = deferred()
    const { device } = fakeDevice({ render: () => failed.promise })
    trackProgramBuilds(device)
    const build = device.createRenderPipelineAsync({} as GPURenderPipelineDescriptor)
    const observed = build.catch(error => error)
    failed.reject(new Error('build failed'))
    expect(String(await observed)).toContain('build failed')
    await programBuildsSettled()
  })

  test('programs built synchronously and the device itself are unchanged', () => {
    const { device, synchronous } = fakeDevice()
    trackProgramBuilds(device)
    expect(device.createRenderPipeline({} as GPURenderPipelineDescriptor)).toBe(synchronous.pipeline)
    expect(device.destroy).toBeTypeOf('function')
  })

  test('a device that refuses own properties is used as it is', async () => {
    const frozen = Object.freeze({ createRenderPipelineAsync: () => new Promise(() => {}), createComputePipelineAsync: () => Promise.resolve({}) })
    const device = trackProgramBuilds(frozen as unknown as GPUDevice)
    expect(device).toBe(frozen)
    void frozen.createRenderPipelineAsync()
    await programBuildsSettled()
  })
})
