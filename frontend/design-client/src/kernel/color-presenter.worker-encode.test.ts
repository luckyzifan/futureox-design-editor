import { afterEach, expect, test, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { ColorPresenter, workerDisplayEncodeEnabled } from './color-presenter'
import { DisplayEncodeChannel } from './display-encode-channel'
import { encodeDisplayHalfFloat, handleDisplayEncodeRequest } from './display-encode'
import { defaultColorSettings, type ColorSettings } from '../color'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  delete import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE
})

const sha256 = (half: Uint16Array) =>
  createHash('sha256')
    .update(new Uint8Array(half.buffer, half.byteOffset, half.byteLength))
    .digest('hex')

const settings: ColorSettings = defaultColorSettings()
const settingsJson = JSON.stringify(settings)

/** 4x2 linear frame (32 floats) with in-range, negative and super-range samples. */
const frame = (scale = 1) =>
  Float32Array.from([
    0, 0.5, 1, 1,
    2 * scale, -0.025, 4, 1,
    0.25, 0.75, -1, 8,
    0, 1, 65504, 1,
    0.125 * scale, 3, -0.5, 0.5,
    1.5, 0, -8, 1,
    7 * scale, 0.5, 0.25, -1,
    0, -0.0125, 2, 0.75,
  ])

type Write = { data: unknown; bytesPerRow: number; size: unknown }
function fakeSurface() {
  const writes: Write[] = []
  const configurations: Array<Record<string, unknown>> = []
  const unconfigured = vi.fn()
  const context = {
    configure(value: Record<string, unknown>) {
      configurations.push(value)
    },
    getConfiguration: () => configurations[configurations.length - 1],
    getCurrentTexture: () => ({}),
    unconfigure: unconfigured,
  }
  const canvas = {
    getContext: () => context,
    dataset: {} as Record<string, string>,
    width: 0,
    height: 0,
  }
  const destroyed = vi.fn()
  const device = {
    lost: new Promise<void>(() => {}),
    limits: { maxTextureDimension2D: 8192 },
    destroy: destroyed,
    queue: {
      writeTexture: (_destination: unknown, data: unknown, layout: { bytesPerRow: number }, size: unknown) => {
        writes.push({ data, bytesPerRow: layout.bytesPerRow, size })
      },
      onSubmittedWorkDone: async () => {},
    },
    pushErrorScope: vi.fn(),
    popErrorScope: async () => undefined,
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, device: device as unknown as GPUDevice, writes, unconfigured }
}

function stubGpu(device: GPUDevice) {
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1, COPY_DST: 2, COPY_SRC: 4 })
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ requestDevice: async () => device }) } })
  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query.includes('dynamic-range') && false }) })
}

type EncodeRequest = { id: number; linear: Float32Array; settingsJson: string; space: 'srgb' | 'display-p3' }
/** A Worker double whose realm runs the exact shared encode the real entry
 * runs, so flag-on presenter paths can be compared against the synchronous
 * reference bytes without spawning a real Worker. */
function fakeWorkerClass(responder: (request: EncodeRequest) => unknown = handleDisplayEncodeRequest) {
  const instances: FakeWorker[] = []
  class FakeWorker {
    onmessage: ((event: { data: unknown }) => void) | undefined
    onerror: (() => void) | undefined
    terminated = false
    posted: EncodeRequest[] = []
    constructor(_url: URL, _options?: unknown) {
      instances.push(this)
    }
    postMessage(message: EncodeRequest) {
      this.posted.push(message)
      queueMicrotask(async () => {
        this.onmessage?.({ data: await responder(message) })
      })
    }
    terminate() {
      this.terminated = true
    }
  }
  return { klass: FakeWorker as unknown as typeof Worker, instances }
}

async function createdPresenter(hdrCompositing = false) {
  const surface = fakeSurface()
  stubGpu(surface.device)
  const presenter = await ColorPresenter.create(surface.canvas, hdrCompositing)
  return { presenter, surface }
}

test('the pure opt-in evaluator accepts only the exact string "1"', () => {
  for (const value of [undefined, '', '0', 'true', 'yes', 1, true, null, {}])
    expect(workerDisplayEncodeEnabled({ VITE_DESIGN_HDR_WORKER_ENCODE: value })).toBe(false)
  expect(workerDisplayEncodeEnabled({ VITE_DESIGN_HDR_WORKER_ENCODE: '1' })).toBe(true)
})

for (const value of [undefined, '0', 'true']) {
  test(`default-off negative control: ${String(value ?? 'unset')} never creates a Worker and keeps the synchronous call path`, async () => {
    delete import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE
    if (value !== undefined) import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = value
    const worker = fakeWorkerClass()
    vi.stubGlobal('Worker', worker.klass)
    const { presenter, surface } = await createdPresenter()
    const linear = frame()
    await presenter.present(linear, 4, 2, settings)
    expect(worker.instances).toHaveLength(0)
    // The bytes on the GPU queue are exactly the synchronous shared encode.
    expect(surface.writes).toHaveLength(1)
    expect(surface.writes[0].bytesPerRow).toBe(32)
    expect(sha256(surface.writes[0].data as Uint16Array)).toBe(
      sha256(encodeDisplayHalfFloat(linear, settingsJson, 'srgb')),
    )
    expect(surface.canvas.dataset.transport).toBe('linear-float-buffer')
    presenter.dispose()
  })
}

test('with the flag exactly "1" the presenter encodes through the worker and still writes bit-identical bytes', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass()
  vi.stubGlobal('Worker', worker.klass)
  const { presenter, surface } = await createdPresenter()
  const linear = frame()
  await presenter.present(linear, 4, 2, settings)
  // One shared worker, one encode request carrying immutable parameters.
  expect(worker.instances).toHaveLength(1)
  expect(worker.instances[0].posted).toHaveLength(1)
  expect(worker.instances[0].posted[0].settingsJson).toBe(settingsJson)
  expect(worker.instances[0].posted[0].space).toBe('srgb')
  // The posted linear buffer is a private copy: the caller's tile bytes stay usable.
  expect(worker.instances[0].posted[0].linear).not.toBe(linear)
  expect(worker.instances[0].posted[0].linear[0]).toBe(linear[0])
  expect(sha256(surface.writes[0].data as Uint16Array)).toBe(
    sha256(encodeDisplayHalfFloat(linear, settingsJson, 'srgb')),
  )
  expect(surface.canvas.dataset.transport).toBe('linear-float-buffer')
  presenter.dispose()
  expect(worker.instances[0].terminated).toBe(true)
})

test('a worker encode failure rejects with a structured code instead of writing pixels', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass((request) => ({ id: request.id, failure: 'encode-failed' }))
  vi.stubGlobal('Worker', worker.klass)
  const { presenter, surface } = await createdPresenter()
  await expect(presenter.present(frame(), 4, 2, settings)).rejects.toMatchObject({
    name: 'FloatDisplayError',
    code: 'encode-failed',
  })
  expect(surface.writes).toHaveLength(0)
  presenter.dispose()
})

test('an unavailable Worker fails closed with a sticky structured error, never a silent fallback', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        throw new TypeError('Workers are blocked in this realm')
      }
    },
  )
  const { presenter, surface } = await createdPresenter()
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(presenter.present(frame(), 4, 2, settings)).rejects.toMatchObject({
      code: 'encode-worker-unavailable',
    })
  expect(surface.writes).toHaveLength(0)
  presenter.dispose()
})

test('forked presenters share one encode worker, terminated only with the last dispose', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass()
  vi.stubGlobal('Worker', worker.klass)
  const { presenter: root } = await createdPresenter()
  const second = fakeSurface()
  stubGpu(second.device)
  const forked = root.fork(second.canvas)
  await root.present(frame(), 4, 2, settings)
  expect(worker.instances).toHaveLength(1)
  await forked.present(frame(2), 4, 2, settings)
  expect(worker.instances).toHaveLength(1)
  expect(worker.instances[0].posted).toHaveLength(2)
  root.dispose()
  expect(worker.instances[0].terminated).toBe(false)
  forked.dispose()
  expect(worker.instances[0].terminated).toBe(true)
})

test('channel backpressure keeps only the latest frame and counts content-free drops', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass()
  vi.stubGlobal('Worker', worker.klass)
  const channel = DisplayEncodeChannel.create()
  const first = channel.encode(frame(), settingsJson, 'srgb')
  const latest = channel.encode(frame(2), settingsJson, 'srgb')
  await expect(first).rejects.toMatchObject({ code: 'encode-superseded' })
  // The stale reply (id 1) is discarded; only the latest request may land.
  worker.instances[0].onmessage?.({ data: { id: 1, half: new Uint16Array(16) } })
  worker.instances[0].onmessage?.({ data: { id: 2, half: new Uint16Array(16) } })
  await expect(latest).resolves.toBeInstanceOf(Uint16Array)
  const counts = channel.counters()
  expect(counts.droppedFrames).toBe(1)
  expect(counts.encodedFrames).toBe(1)
  expect(counts.maxQueueDepth).toBeLessThanOrEqual(2)
  channel.dispose()
})

test('disposing the channel rejects pending frames, terminates the worker and fails later encodes closed', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass()
  vi.stubGlobal('Worker', worker.klass)
  const channel = DisplayEncodeChannel.create()
  const pending = channel.encode(frame(), settingsJson, 'srgb')
  channel.dispose()
  await expect(pending).rejects.toMatchObject({ code: 'device-lost' })
  expect(worker.instances[0].terminated).toBe(true)
  await expect(channel.encode(frame(), settingsJson, 'srgb')).rejects.toMatchObject({
    code: 'device-lost',
  })
})
