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

type Write = { texture: unknown; data: unknown; bytesPerRow: number; size: unknown }
function fakeSurface() {
  const writes: Write[] = []
  const configurations: Array<Record<string, unknown>> = []
  const unconfigured = vi.fn()
  // A fork writes through the root's device, so each canvas carries its own
  // current-texture token to attribute the recorded writes.
  const texture = {}
  const context = {
    configure(value: Record<string, unknown>) {
      configurations.push(value)
    },
    getConfiguration: () => configurations[configurations.length - 1],
    getCurrentTexture: () => texture,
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
      writeTexture: (
        destination: { texture: unknown },
        data: unknown,
        layout: { bytesPerRow: number },
        size: unknown,
      ) => {
        writes.push({ texture: destination.texture, data, bytesPerRow: layout.bytesPerRow, size })
      },
      onSubmittedWorkDone: async () => {},
    },
    pushErrorScope: vi.fn(),
    popErrorScope: async () => undefined,
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, device: device as unknown as GPUDevice, texture, writes, unconfigured }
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

function installWorker(worker: ReturnType<typeof fakeWorkerClass>) {
  vi.stubGlobal('Worker', worker.klass)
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
    installWorker(worker)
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
  installWorker(worker)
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
  installWorker(worker)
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
  installWorker(worker)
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

test('forked presenters presenting concurrently each receive their own bit-identical bytes', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  // Replies are held until released, so both forks are in flight at once.
  const release: Array<() => void> = []
  const worker = fakeWorkerClass(
    (request) =>
      new Promise((resolve) => {
        release.push(() => resolve(handleDisplayEncodeRequest(request)))
      }),
  )
  installWorker(worker)
  const { presenter: root, surface } = await createdPresenter()
  const second = fakeSurface()
  stubGpu(second.device)
  const forked = root.fork(second.canvas)
  const rootLinear = frame(),
    forkLinear = frame(2)
  const rootFrame = root.present(rootLinear, 4, 2, settings)
  const forkFrame = forked.present(forkLinear, 4, 2, settings)
  // Progressive tiles present concurrently: one shared worker, both frames in flight.
  expect(worker.instances).toHaveLength(1)
  expect(worker.instances[0].posted).toHaveLength(2)
  // Let both requests reach the held responder before answering either.
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(release).toHaveLength(2)
  for (const reply of release) reply()
  await Promise.all([rootFrame, forkFrame])
  // A fork writes through the shared device; the texture token attributes each write.
  const landed = (texture: unknown) => surface.writes.filter((write) => write.texture === texture)
  expect(second.writes).toHaveLength(0)
  expect(landed(surface.texture)).toHaveLength(1)
  expect(landed(second.texture)).toHaveLength(1)
  expect(sha256(landed(surface.texture)[0].data as Uint16Array)).toBe(
    sha256(encodeDisplayHalfFloat(rootLinear, settingsJson, 'srgb')),
  )
  expect(sha256(landed(second.texture)[0].data as Uint16Array)).toBe(
    sha256(encodeDisplayHalfFloat(forkLinear, settingsJson, 'srgb')),
  )
  root.dispose()
  forked.dispose()
  expect(worker.instances[0].terminated).toBe(true)
})

test('overlapping presents of one presenter keep only the latest frame', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const release: Array<() => void> = []
  const worker = fakeWorkerClass(
    (request) =>
      new Promise((resolve) => {
        release.push(() => resolve(handleDisplayEncodeRequest(request)))
      }),
  )
  installWorker(worker)
  const { presenter, surface } = await createdPresenter()
  const older = presenter.present(frame(), 4, 2, settings)
  const replaced = presenter.present(frame(2), 4, 2, settings)
  const latest = presenter.present(frame(3), 4, 2, settings)
  const replacedResult = expect(replaced).rejects.toMatchObject({ code: 'encode-superseded' })
  await expect(older).rejects.toMatchObject({ code: 'encode-superseded' })
  await replacedResult
  await vi.waitFor(() => expect(release).toHaveLength(1))
  expect(worker.instances[0].posted.map(({ id }) => id)).toEqual([1])
  release[0]()
  await vi.waitFor(() => expect(release).toHaveLength(2))
  expect(worker.instances[0].posted.map(({ id }) => id)).toEqual([1, 3])
  release[1]()
  await latest
  // The superseded frame never reaches the GPU queue.
  expect(surface.writes).toHaveLength(1)
  expect(surface.writes[0].texture).toBe(surface.texture)
  expect(sha256(surface.writes[0].data as Uint16Array)).toBe(
    sha256(encodeDisplayHalfFloat(frame(3), settingsJson, 'srgb')),
  )
  presenter.dispose()
})

test('channel backpressure keeps only the latest frame of a lane and counts content-free drops', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass()
  installWorker(worker)
  const channel = DisplayEncodeChannel.create()
  const lane = {}
  const first = channel.encode(lane, frame(), settingsJson, 'srgb')
  const latest = channel.encode(lane, frame(2), settingsJson, 'srgb')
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

test('queued replacements defer their copy until dispatch and superseded frames are never copied', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const release: Array<() => void> = []
  const worker = fakeWorkerClass((request) =>
    new Promise((resolve) => {
      release.push(() => resolve(handleDisplayEncodeRequest(request)))
    }),
  )
  installWorker(worker)
  const channel = DisplayEncodeChannel.create()
  const lane = {}
  const firstSource = frame()
  const secondSource = frame(2)
  const thirdSource = frame(3)
  const slice = vi.spyOn(Float32Array.prototype, 'slice')
  try {
    const first = channel.encode(lane, firstSource, settingsJson, 'srgb')
    const second = channel.encode(lane, secondSource, settingsJson, 'srgb')
    expect(slice).toHaveBeenCalledTimes(1)
    expect(secondSource.buffer.byteLength).toBeGreaterThan(0)
    await expect(first).rejects.toMatchObject({ code: 'encode-superseded' })
    expect(slice).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(release).toHaveLength(1))
    // Replacing the queued frame rejects it without ever copying its buffer.
    const third = channel.encode(lane, thirdSource, settingsJson, 'srgb')
    await expect(second).rejects.toMatchObject({ code: 'encode-superseded' })
    expect(slice).toHaveBeenCalledTimes(1)
    expect(secondSource.buffer.byteLength).toBeGreaterThan(0)
    release[0]()
    await vi.waitFor(() => expect(release).toHaveLength(2))
    expect(slice).toHaveBeenCalledTimes(2)
    expect(worker.instances[0].posted.map(({ id }) => id)).toEqual([1, 3])
    expect(worker.instances[0].posted[1].linear).not.toBe(thirdSource)
    release[1]()
    await expect(third).resolves.toBeInstanceOf(Uint16Array)
  } finally {
    slice.mockRestore()
    channel.dispose()
  }
})

test('concurrent lanes on one worker never supersede each other', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass()
  installWorker(worker)
  const channel = DisplayEncodeChannel.create()
  const tile = {},
    otherTile = {}
  const first = channel.encode(tile, frame(), settingsJson, 'srgb')
  const neighbour = channel.encode(otherTile, frame(2), settingsJson, 'srgb')
  const latest = channel.encode(tile, frame(3), settingsJson, 'srgb')
  await expect(first).rejects.toMatchObject({ code: 'encode-superseded' })
  await expect(neighbour).resolves.toBeInstanceOf(Uint16Array)
  await expect(latest).resolves.toBeInstanceOf(Uint16Array)
  // Two transfers and one queued replacement can coexist on this device.
  expect(channel.counters().droppedFrames).toBe(1)
  expect(channel.counters().encodedFrames).toBe(2)
  expect(channel.counters().maxQueueDepth).toBe(3)
  channel.dispose()
})

test('disposing one presenter releases its queued replacement and leaves another fork usable', async () => {
  vi.stubEnv('VITE_DESIGN_HDR_WORKER_ENCODE', '1')
  const release: Array<() => void> = []
  const worker = fakeWorkerClass((request) => new Promise(resolve => {
    release.push(() => resolve(handleDisplayEncodeRequest(request)))
  }))
  installWorker(worker)
  const { presenter: root, surface } = await createdPresenter()
  const neighbour = root.fork(fakeSurface().canvas)
  const first = root.present(frame(), 4, 2, settings)
  const next = root.present(frame(2), 4, 2, settings)
  const other = neighbour.present(frame(3), 4, 2, settings)
  const replaced = expect(first).rejects.toMatchObject({ code: 'encode-superseded' })
  const cancelled = expect(next).rejects.toMatchObject({ code: 'device-lost' })
  root.dispose()
  await Promise.all([replaced, cancelled])
  await vi.waitFor(() => expect(release).toHaveLength(2))
  expect(worker.instances[0].posted.map(({ id }) => id)).toEqual([1, 3])
  for (const respond of release) respond()
  await other
  expect(surface.writes).toHaveLength(1)
  expect(worker.instances[0].terminated).toBe(false)
  neighbour.dispose()
})

test('disposing the channel rejects pending frames, terminates the worker and fails later encodes closed', async () => {
  import.meta.env.VITE_DESIGN_HDR_WORKER_ENCODE = '1'
  const worker = fakeWorkerClass()
  installWorker(worker)
  const channel = DisplayEncodeChannel.create()
  const lane = {}
  const pending = channel.encode(lane, frame(), settingsJson, 'srgb')
  channel.dispose()
  await expect(pending).rejects.toMatchObject({ code: 'device-lost' })
  expect(worker.instances[0].terminated).toBe(true)
  await expect(channel.encode(lane, frame(), settingsJson, 'srgb')).rejects.toMatchObject({
    code: 'device-lost',
  })
})

test('a detached queued frame rejects at dispatch and the next frame still encodes', async () => {
  const worker = fakeWorkerClass()
  installWorker(worker)
  const channel = DisplayEncodeChannel.create()
  const lane = {}
  try {
    const first = channel.encode(lane, frame(), settingsJson, 'srgb')
    const queued = frame()
    const second = channel.encode(lane, queued, settingsJson, 'srgb')
    structuredClone(queued.buffer, { transfer: [queued.buffer] })
    await Promise.all([
      expect(first).rejects.toMatchObject({ code: 'encode-superseded' }),
      expect(second).rejects.toMatchObject({ code: 'encode-worker-unavailable' }),
    ])
    const live = frame(3)
    expect(await channel.encode(lane, live, settingsJson, 'srgb')).toEqual(encodeDisplayHalfFloat(live, settingsJson, 'srgb'))
  } finally { channel.dispose() }
})

test('shared linear storage keeps admission-time bytes across queued producer updates', async () => {
  const worker = fakeWorkerClass()
  installWorker(worker)
  const channel = DisplayEncodeChannel.create()
  const lane = {}
  try {
    const shared = new Float32Array(new SharedArrayBuffer(frame().byteLength))
    shared.set(frame())
    const first = channel.encode(lane, frame(2), settingsJson, 'srgb')
    const second = channel.encode(lane, shared, settingsJson, 'srgb')
    shared.fill(0)
    await expect(first).rejects.toMatchObject({ code: 'encode-superseded' })
    expect(await second).toEqual(encodeDisplayHalfFloat(frame(), settingsJson, 'srgb'))
  } finally { channel.dispose() }
})
