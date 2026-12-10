import { afterAll, expect, test, vi } from 'vitest'
import type { PreparationChannel as Channel } from './preparation-channel'

/* Deterministic virtual-clock model of a viewport tile fill against the real
 * PreparationChannel and a strictly serial backend. Both physical backends do
 * execute one compile at a time: the WASM worker chains every message onto one
 * promise queue (preparation-worker.ts `queue = queue.then(...)`) and the
 * native Node worker keeps a single active frame to the Rust child
 * (preparation-worker.mjs `active` + FIFO `queue`). The counters below are the
 * evidence that VITE_DESIGN_PARALLEL_TILE_COMPILE only pays off together with
 * the flag-gated consumer early-issue/second-slot shape: the flag alone never
 * changes dispatch, and flag off always reproduces the single-flight channel. */

class Clock {
  now = 0
  private events: { at: number; seq: number; fn: () => void }[] = []
  private seq = 0
  schedule(delay: number, fn: () => void) {
    this.events.push({ at: this.now + Math.max(0, delay), seq: this.seq++, fn })
  }
  get size() { return this.events.length }
  /** Advance one virtual event; the caller yields to the real event loop so
   * awaited continuations (microtasks) run before the next virtual step. */
  step() {
    if (!this.events.length) return false
    this.events.sort((a, b) => a.at - b.at || a.seq - b.seq)
    const event = this.events.shift()!
    this.now = event.at
    event.fn()
    return true
  }
}

/** Drive the virtual clock to quiescence, flushing microtasks between steps. */
async function pump(clock: Clock) {
  while (clock.step()) await new Promise<void>(resolve => setImmediate(resolve))
}

class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null
  closed = false
  sent = 0
  sentLog: { at: number; data: Record<string, unknown> }[] = []
  private peer?: FakePort
  constructor(private clock: Clock, private hop: number) {}
  attach(peer: FakePort) { this.peer = peer }
  postMessage(data: unknown) {
    if (this.closed || !this.peer) return
    this.sent++
    this.sentLog.push({ at: this.clock.now, data: data as Record<string, unknown> })
    const peer = this.peer
    this.clock.schedule(this.hop, () => { if (!peer.closed) peer.onmessage?.({ data }) })
  }
  start() {}
  close() { this.closed = true }
  addEventListener() {}
  onmessageerror: unknown = null
}

function connect(clock: Clock, hop: number) {
  const a = new FakePort(clock, hop), b = new FakePort(clock, hop)
  a.attach(b); b.attach(a)
  return [a, b] as const
}

class SerialBackend {
  busyUntil = -1
  completions = 0
  idleGaps = 0
  idleMs = 0
  busyArrivals = 0
  executionOrder: number[] = []
  constructor(private server: FakePort, private clock: Clock, private compileMs: number, private plannedTiles: number) {
    server.onmessage = event => {
      const data = event.data as { id: number; cancel?: number }
      if (data.cancel) return
      const start = Math.max(this.clock.now, this.busyUntil)
      if (this.busyUntil >= 0) {
        if (start > this.busyUntil) {
          if (this.plannedTiles - this.completions > 0) { this.idleGaps++; this.idleMs += start - this.busyUntil }
        } else this.busyArrivals++
      }
      this.busyUntil = start + this.compileMs
      this.clock.schedule(start + this.compileMs - this.clock.now, () => {
        this.completions++
        this.executionOrder.push(data.id)
        this.server.postMessage({ id: data.id, value: new Uint8Array([1]) })
      })
    }
  }
}

type Slot = { index: number; bytes: Promise<unknown> } | undefined

function makeFill(clock: Clock, client: Channel, shape: 'baseline' | 'two-slots', tiles: number,
  decodeMs: number, gpuMs: number) {
  const requests: { at: number }[] = []
  // Reads go through functions so TypeScript flow analysis cannot narrow the
  // slots to `undefined` inside run(); writes target the array directly.
  const slots: Slot[] = [undefined, undefined]
  const near = () => slots[0], far = () => slots[1]
  const requestCompile = (index: number) => {
    requests.push({ at: clock.now })
    return client.request('canvas', 'compile_gpu_packet', [`tile-${index}`]).catch((error: unknown) => error)
  }
  const held = (index: number) => near()?.index === index || far()?.index === index
  const startInto = (index: number) => {
    if (index >= tiles || held(index)) return
    const work = { index, bytes: requestCompile(index) }
    if (!near()) slots[0] = work
    else if (!far()) slots[1] = work
  }
  return {
    requests,
    async run() {
      slots[0] = undefined; slots[1] = undefined
      for (let k = 0; k < tiles; k++) {
        let bytes: unknown
        const nearSlot = near(), farSlot = far()
        if (nearSlot?.index === k) { bytes = await nearSlot.bytes; slots[0] = undefined }
        else if (farSlot?.index === k) { bytes = await farSlot.bytes; slots[1] = undefined }
        else bytes = await requestCompile(k)
        void bytes
        // preparedChoice fence check happens before any speculation.
        if (shape === 'two-slots') startInto(k + 1) // early issue, before decode
        await new Promise<void>(resolve => clock.schedule(decodeMs, resolve))
        if (shape === 'baseline') startInto(k + 1) // speculation after decode+plan
        if (shape === 'two-slots') startInto(k + 2)
        await new Promise<void>(resolve => clock.schedule(gpuMs, resolve))
      }
      await Promise.all([near()?.bytes, far()?.bytes].filter(Boolean))
    },
  }
}

async function runScenario(shape: 'baseline' | 'two-slots', parallel: boolean, tiles = 8,
  compileMs = 10, decodeMs = 3, gpuMs = 5, hop = 1): Promise<Awaited<ReturnType<typeof runScenarioInner>>> {
  vi.stubEnv('VITE_DESIGN_PARALLEL_TILE_COMPILE', parallel ? '1' : '')
  vi.resetModules()
  const { PreparationChannel } = await import('./preparation-channel') as { PreparationChannel: typeof Channel }
  try { return await runScenarioInner(PreparationChannel, shape, parallel, tiles, compileMs, decodeMs, gpuMs, hop) }
  finally { vi.unstubAllEnvs() }
}

async function runScenarioInner(PreparationChannel: typeof Channel, shape: 'baseline' | 'two-slots', parallel: boolean, tiles: number,
  compileMs: number, decodeMs: number, gpuMs: number, hop: number) {
  const clock = new Clock()
  const [clientPort, serverPort] = connect(clock, hop)
  const client = new PreparationChannel(clientPort as unknown as MessagePort)
  const backend = new SerialBackend(serverPort, clock, compileMs, tiles)
  const fill = makeFill(clock, client, shape, tiles, decodeMs, gpuMs)
  const startedAt = clock.now
  const promise = fill.run()
  await pump(clock)
  await promise
  const posted = clientPort.sentLog.filter(entry => typeof entry.data.id === 'number' && !entry.data.cancel && entry.data.method === 'compile_gpu_packet')
  const deferred = fill.requests.filter((request, index) => {
    const post = posted[index]
    return post && post.at > request.at
  }).length
  const order = backend.executionOrder.join(',')
  client.close(); serverPort.close()
  return { shape, parallel, tiles, idleGaps: backend.idleGaps, idleMs: backend.idleMs, busyArrivals: backend.busyArrivals, deferredDispatches: deferred, makespan: clock.now - startedAt, dispatchOrder: order }
}

test('evidence: serial backend idle bubbles across consumer shapes and channel modes', async () => {
  const rows = []
  for (const shape of ['baseline', 'two-slots'] as const) {
    for (const parallel of [false, true]) {
      rows.push(await runScenario(shape, parallel))
    }
  }
  console.info('EVIDENCE_ROWS', JSON.stringify(rows, null, 1))
  const [baselineOff, baselineOn, twoSlotsOff, twoSlotsOn] = rows
  // Dispatch order stays FIFO in every mode.
  for (const row of rows) expect(row.dispatchOrder).toBe('1,2,3,4,5,6,7,8')
  // Flag off always matches the baseline channel behaviour: one in flight.
  expect(baselineOff.deferredDispatches).toBe(0)
  expect(baselineOff.busyArrivals).toBe(0)
  // With the current consumer the channel queue never holds a compile and the
  // serial compiler idles at every tile boundary: single-flight is not the
  // binding constraint, the consumer's post-decode issue timing is.
  expect(baselineOff.idleGaps).toBe(7)
  // The channel flag alone changes nothing for the current consumer shape.
  expect(baselineOn).toEqual({ ...baselineOff, parallel: true })
  // Two-slot consumer without the flag: the channel defers the second
  // concurrent request, so the backend still never sees an overlapped arrival.
  expect(twoSlotsOff.deferredDispatches).toBeGreaterThan(0)
  expect(twoSlotsOff.busyArrivals).toBe(0)
  // Two-slot consumer + flag on feeds the backend queue: the second request
  // arrives while the compiler is busy and idle bubbles collapse to the
  // unavoidable initial priming gap.
  expect(twoSlotsOn.deferredDispatches).toBe(0)
  expect(twoSlotsOn.busyArrivals).toBeGreaterThan(0)
  expect(twoSlotsOn.idleGaps).toBeLessThanOrEqual(1)
  expect(twoSlotsOn.idleMs).toBeLessThan(twoSlotsOff.idleMs)
  expect(twoSlotsOn.makespan).toBeLessThan(baselineOff.makespan)
})

afterAll(() => vi.unstubAllEnvs())
