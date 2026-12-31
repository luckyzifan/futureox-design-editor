import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import { blank } from '../model'
import { connectNativePreparation } from './native-preparation'
import { PreparationChannel, type PreparationReply } from './preparation-channel'
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules() })
test('pending native replies release renderer inputs without mutating delayed requests (#8067, #8080)', () => {
  execFileSync(process.execPath, [
    '--expose-gc', '--import', new URL('../../scripts/node-ts-local-resolver.mjs', import.meta.url).href,
    fileURLToPath(new URL('../../test-fixtures/native-preparation-lifetime.mjs', import.meta.url)),
  ], { timeout: 15_000, stdio: 'pipe' })
})

test('a failed native transport is retired and an explicit render retry reloads the full document', async () => {
  let sequence = 0
  const native = { open: vi.fn(async () => String(++sequence)), close: vi.fn(async () => {}),
    request: vi.fn(async (id: string, request: any) => {
      if (id === '1') throw Error('Native preparation worker exited')
      return { id: 1, value: JSON.stringify(request.args[0]) }
    }) }
  class WorkerStub {
    static instances: WorkerStub[] = []
    messages: any[] = []; onmessage?: (event: any) => void
    terminated = false
    constructor() { WorkerStub.instances.push(this) }
    postMessage(value: any) { this.messages.push(value) }
    terminate() { this.terminated = true }
  }
  vi.stubGlobal('window', { coreDesktop: { version: 1, renderPolicy: { cpuOnly: true }, preparation: native } })
  vi.stubGlobal('Worker', WorkerStub)
  const { KernelClient } = await import('./client')
  const client = new KernelClient(), doc = blank()
  const options = { pageId: doc.pages[0].id, width: 20, height: 20, view: { x: 0, y: 0, zoom: 1 }, grid: false, transparent: false }
  try {
    await expect(client.render(doc, options, false, 'cpu')).rejects.toThrow('worker exited')
    expect(WorkerStub.instances[0].terminated).toBe(true)
    expect(native.open).toHaveBeenCalledTimes(1)
    expect(native.request).toHaveBeenCalledTimes(1)
    const retry = client.render(doc, options, false, 'cpu')
    await vi.waitFor(() => expect(WorkerStub.instances[1].messages.filter(m => m.id)).toHaveLength(1))
    const message = WorkerStub.instances[1].messages.find(m => m.id)
    expect(message.document).toBe(JSON.stringify(doc))
    expect(message.documentPatch).toBeUndefined()
    WorkerStub.instances[1].onmessage?.({ data: { id: message.id, backend: 'cpu', milliseconds: 0, stats: { nodes: 0 } } })
    await retry
    expect(native.close).toHaveBeenCalledWith('1')
  } finally { client.dispose() }
})
test('native transport preserves request IDs and binary replies and closes an opening session', async () => {
  const pair = new MessageChannel(), channel = new PreparationChannel(pair.port2)
  const close = vi.fn(async () => {})
  const bridge = { open: async () => 'owned', close, request: vi.fn(async (_session, request) => ({ id: 99,
    value: request.method === 'serialize' ? JSON.stringify(request.args[0]) : new Uint8Array([70,71,80,75]) })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  try {
    expect((await channel.request('canvas','compile_gpu_packet',['{}'])).value).toEqual(new Uint8Array([70,71,80,75]))
    const input = { name: '中文', nodes: {} }
    expect(await connection.serialize(input)).toBe(JSON.stringify(input))
    expect(bridge.request.mock.calls.at(-1)![1].args[0]).toBe(input)
  } finally { connection.close(); channel.close() }
  await vi.waitFor(() => expect(close).toHaveBeenCalledWith('owned'))
})

test('closing resolved native sessions frees the host budget before replacement surfaces open', async () => {
  const active = new Set<string>()
  let next = 0, peak = 0
  const bridge = {
    open: vi.fn(async () => {
      if (active.size >= 4) throw Error('Native preparation session limit exceeded')
      const owner = `owner-${++next}`
      active.add(owner)
      peak = Math.max(peak, active.size)
      return owner
    }),
    close: vi.fn(async (owner: string) => { active.delete(owner) }),
    request: vi.fn(async (_owner: string, request: { args?: unknown[] }) => ({
      id: 1, value: JSON.stringify(request.args?.[0] ?? null),
    })),
  }
  const opened: {
    connection: ReturnType<typeof connectNativePreparation>
    channel: PreparationChannel
    pair: MessageChannel
  }[] = []
  const openConnection = () => {
    const pair = new MessageChannel()
    const connection = connectNativePreparation(bridge, pair.port1)
    const channel = new PreparationChannel(pair.port2)
    opened.push({ connection, channel, pair })
    return connection
  }
  try {
    // One main canvas plus two history surfaces already occupy three of the
    // host's four session slots. Their normal close must be visible to the
    // replacement overlay's open calls in the same commit.
    const main = openConnection()
    const oldBase = openConnection()
    const oldTarget = openConnection()
    expect(await main.serialize({ role: 'main' })).toBe('{"role":"main"}')
    expect(await oldBase.serialize({ role: 'old-base' })).toBe('{"role":"old-base"}')
    expect(await oldTarget.serialize({ role: 'old-target' })).toBe('{"role":"old-target"}')
    expect(active.size).toBe(3)

    const base = opened[1], target = opened[2]
    base.connection.close(); base.channel.close()
    target.connection.close(); target.channel.close()
    expect(bridge.close.mock.calls.map(([owner]) => owner)).toEqual(['owner-2', 'owner-3'])

    const overlayBase = openConnection()
    const overlayTarget = openConnection()
    expect(await overlayBase.serialize({ role: 'overlay-base' })).toBe('{"role":"overlay-base"}')
    expect(await overlayTarget.serialize({ role: 'overlay-target' })).toBe('{"role":"overlay-target"}')
    expect(active.size).toBe(3)
    expect(peak).toBe(3)
  } finally {
    for (const entry of opened) {
      entry.connection.close()
      entry.channel.close()
      entry.pair.port1.close()
      entry.pair.port2.close()
    }
  }
  await vi.waitFor(() => expect(active.size).toBe(0))
})
test('native transport moves exact replies and copies a subview without detaching its pool', async () => {
  const pair = new MessageChannel(), channel = new PreparationChannel(pair.port2)
  const pool = new Uint8Array(64).fill(3)
  let pooled = true
  const bridge = { open: async () => 'owned', close: async () => {}, request: vi.fn(async () => pooled
    ? { id: 5, value: pool.subarray(8, 16) }
    : { id: 6, value: new Uint8Array([9, 8, 7, 6]) }) }
  const connection = connectNativePreparation(bridge, pair.port1)
  try {
    expect((await channel.request('canvas', 'compile_gpu_packet', ['{}'])).value).toEqual(new Uint8Array([3, 3, 3, 3, 3, 3, 3, 3]))
    expect(pool.byteLength).toBe(64)
    expect(pool[8]).toBe(3)
    pooled = false
    expect((await channel.request('canvas', 'compile_gpu_packet', ['{}'])).value).toEqual(new Uint8Array([9, 8, 7, 6]))
  } finally { connection.close(); channel.close() }
})
test('desktop serialization cannot reorder document revisions or wait for rendering to complete', async () => {
  let firstResolve!: (value: string) => void
  let first = true
  const native = { open: async () => 'owned', close: vi.fn(async () => {}), request: vi.fn(async (_id, request) => {
    if (request.method !== 'serialize') return { id: 1 }
    const value = first ? await new Promise<string>(resolve => { firstResolve=resolve }) : JSON.stringify(request.args[0])
    first=false;return { id:1,value }
  }) }
  class WorkerStub {
    static instance: WorkerStub
    messages: any[]=[]; onmessage?: (event:any)=>void
    constructor(){WorkerStub.instance=this}
    postMessage(value:any){this.messages.push(value)}
    terminate(){}
  }
  vi.stubGlobal('window',{coreDesktop:{version:1,renderPolicy:{cpuOnly:true},preparation:native}})
  vi.stubGlobal('Worker',WorkerStub)
  const {KernelClient}=await import('./client')
  const client=new KernelClient(), doc=blank(), next={...doc,name:'Next'}
  const options={pageId:doc.pages[0].id,width:20,height:20,view:{x:0,y:0,zoom:1},grid:false,transparent:false}
  try {
    const a=client.render(doc,options,false,'cpu'), b=client.render(next,options,false,'cpu')
    await vi.waitFor(()=>expect(firstResolve).toBeTypeOf('function'))
    expect(WorkerStub.instance.messages.filter(m=>m.id)).toHaveLength(0)
    firstResolve(JSON.stringify(doc))
    await vi.waitFor(()=>expect(WorkerStub.instance.messages.filter(m=>m.id)).toHaveLength(2))
    const [one,two]=WorkerStub.instance.messages.filter(m=>m.id)
    expect(one.document).toBe(JSON.stringify(doc));expect(two.documentPatch).toBeTruthy()
    expect(two.baseDocumentRevision).toBe(one.documentRevision)
    for(const message of [one,two])WorkerStub.instance.onmessage?.({data:{id:message.id,backend:'cpu',milliseconds:0,stats:{nodes:0}}})
    await Promise.all([a,b])
    let finishEncoding!: (value:any)=>void
    native.request.mockImplementationOnce(async()=>await new Promise(resolve=>{finishEncoding=resolve}))
    const stale={...next,name:'Cancelled before dispatch'}
    const cancelled=client.render(stale,{...options,livePreview:true},false,'cpu')
    const rejection=expect(cancelled).rejects.toThrow('PREVIEW_CANCELLED')
    await vi.waitFor(()=>expect(finishEncoding).toBeTypeOf('function'))
    client.cancelPreview()
    finishEncoding({id:3,value:JSON.stringify(stale)})
    await rejection
    expect(WorkerStub.instance.messages.filter(m=>m.id)).toHaveLength(2)
    const current=client.render(next,options,false,'cpu')
    await vi.waitFor(()=>expect(WorkerStub.instance.messages.filter(m=>m.id)).toHaveLength(3))
    const last=WorkerStub.instance.messages.filter(m=>m.id).at(-1)
    expect(last.documentRevision).toBe(two.documentRevision)
    WorkerStub.instance.onmessage?.({data:{id:last.id,backend:'cpu',milliseconds:0,stats:{nodes:0}}})
    await current
  }finally{client.dispose()}
})
test('cancellable jobs wake on the cancel message without a polling interval', async () => {
  const pair = new MessageChannel()
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn(async (_session: string, request: { cancellationId?: number }) => {
      await new Promise(resolve => setTimeout(resolve, 200))
      return { id: request.cancellationId ?? 0, value: 'ok' }
    }) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval')
  try {
    pair.port2.postMessage({ id: 1, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true })
    pair.port2.postMessage({ cancel: 1 })
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 1))
    // The whole 200ms wait ran without waking a 4ms poll timer: the cancel
    // message itself is the wake-up, so it beat the still-pending reply.
    expect(intervals.mock.calls.filter(([, delay]) => delay === 4)).toHaveLength(0)
    // Non-cancellable jobs still ignore cancel messages.
    pair.port2.postMessage({ id: 11, lane: 'canvas', method: 'serialize', args: ['{}'] })
    pair.port2.postMessage({ cancel: 11 })
    await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledTimes(2))
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(bridge.cancel).toHaveBeenCalledTimes(1)
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
test('cancellation before the native session opens still reaches the bridge exactly once', async () => {
  const pair = new MessageChannel()
  const boundaries: number[] = []
  pair.port2.onmessage = event => { if (event.data?.progress) boundaries.push(event.data.progress.boundaryCode) }
  let openSession: ((owner: string) => void) | undefined
  const bridge = { open: () => new Promise<string>(resolve => { openSession = resolve }), close: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}), request: vi.fn(async () => ({ id: 9, value: 'ok' })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  try {
    pair.port2.postMessage({ id: 9, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true,
      diagnostics: { originChannelId: 1, requestId: 2 } })
    pair.port2.postMessage({ cancel: 9 })
    // Boundary 1 proves the job message arrived and the handler is parked on
    // the still-unresolved session, so the cancel below lands before opening.
    await vi.waitFor(() => expect(boundaries).toContain(1))
    expect(bridge.request).not.toHaveBeenCalled()
    expect(openSession).toBeTypeOf('function')
    openSession?.('owned')
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 9))
    expect(bridge.cancel).toHaveBeenCalledTimes(1)
    // The host drops cancels for jobs it has not registered yet, so the cancel
    // must trail the request even when it arrives while the session is opening.
    expect(bridge.request.mock.invocationCallOrder[0]).toBeLessThan(bridge.cancel.mock.invocationCallOrder[0])
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
/** Atomics.waitAsync is ES2024 and this project's lib stops at ES2022: read it untyped. */
const waitAsyncType = () => typeof Reflect.get(Atomics, 'waitAsync')
test('shared-flag cancellation wakes through Atomics.waitAsync, cancels before the reply, and arms no interval', async () => {
  expect(waitAsyncType()).toBe('function')
  const pair = new MessageChannel()
  const replies: { id?: number }[] = []
  pair.port2.onmessage = event => replies.push(event.data)
  let release!: () => void
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, request: { cancellationId?: number }) => request.cancellationId === 7
      ? new Promise<{ id: number; value: string }>(resolve => { release = () => resolve({ id: 7, value: 'ok' }) })
      : Promise.resolve({ id: request.cancellationId ?? 0, value: 'ok' })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval')
  try {
    const flag = new Int32Array(new SharedArrayBuffer(4))
    pair.port2.postMessage({ id: 7, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true, cancellation: flag.buffer })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(intervals).not.toHaveBeenCalled()
    // The writer stores then notifies. The waiter the transport registered is
    // the only wake-up: notify reports that one agent, and no poll ever ran.
    Atomics.store(flag, 0, 1)
    expect(Atomics.notify(flag, 0)).toBe(1)
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 7))
    // The waiter woke while the request is still unresolved: the cancel keeps
    // beating the reply, preserving the transport fence.
    expect(replies.some(reply => reply.id === 7)).toBe(false)
    expect(bridge.request.mock.invocationCallOrder[0]).toBeLessThan(bridge.cancel.mock.invocationCallOrder[0])
    release()
    await vi.waitFor(() => expect(replies.some(reply => reply.id === 7)).toBe(true))
    // A second store+notify after the reply causes no further cancel.
    Atomics.store(flag, 0, 1); Atomics.notify(flag, 0)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(bridge.cancel).toHaveBeenCalledTimes(1)
    expect(intervals).not.toHaveBeenCalled()
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
test('a shared flag set before the job message cancels exactly once on the not-equal path with no interval', async () => {
  expect(waitAsyncType()).toBe('function')
  const pair = new MessageChannel()
  const replies: { id?: number }[] = []
  pair.port2.onmessage = event => replies.push(event.data)
  let release!: () => void
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, request: { cancellationId?: number }) => request.cancellationId === 8
      ? new Promise<{ id: number; value: string }>(resolve => { release = () => resolve({ id: 8, value: 'ok' }) })
      : Promise.resolve({ id: request.cancellationId ?? 0, value: 'ok' })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval')
  try {
    const flag = new Int32Array(new SharedArrayBuffer(4))
    Atomics.store(flag, 0, 1)
    pair.port2.postMessage({ id: 8, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true, cancellation: flag.buffer })
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 8))
    // waitAsync found the flag set when the request was issued: the cancel is
    // immediate, trails the request, and no waiter is left parked on the flag.
    expect(bridge.request.mock.invocationCallOrder[0]).toBeLessThan(bridge.cancel.mock.invocationCallOrder[0])
    expect(replies.some(reply => reply.id === 8)).toBe(false)
    expect(Atomics.notify(flag, 0)).toBe(0)
    release()
    await vi.waitFor(() => expect(replies.some(reply => reply.id === 8)).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(bridge.cancel).toHaveBeenCalledTimes(1)
    expect(intervals).not.toHaveBeenCalled()
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
/** Swap Atomics.waitAsync for one test; the original descriptor returns even when the test throws. */
function replaceWaitAsync(value: unknown) {
  const original = Object.getOwnPropertyDescriptor(Atomics, 'waitAsync')
  Object.defineProperty(Atomics, 'waitAsync', { value, writable: true, enumerable: false, configurable: true })
  return () => {
    if (original) Object.defineProperty(Atomics, 'waitAsync', original)
    else Reflect.deleteProperty(Atomics, 'waitAsync')
  }
}
const unusableWaitAsync: [string, unknown][] = [
  ['missing', undefined],
  ['throwing', () => { throw new RangeError('too many async waiters') }],
  ['rejecting', () => ({ async: true, value: Promise.reject(new RangeError('too many async waiters')) })],
]
test.each(unusableWaitAsync)('a %s Atomics.waitAsync keeps one 4ms poll, cancels before the reply, and retires the interval', async (_case, waitAsync) => {
  const restore = replaceWaitAsync(waitAsync)
  const pair = new MessageChannel()
  const replies: { id?: number }[] = []
  pair.port2.onmessage = event => replies.push(event.data)
  let release!: () => void
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, request: { cancellationId?: number }) => request.cancellationId === 7
      ? new Promise<{ id: number; value: string }>(resolve => { release = () => resolve({ id: 7, value: 'ok' }) })
      : Promise.resolve({ id: request.cancellationId ?? 0, value: 'ok' })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval'), cleared = vi.spyOn(globalThis, 'clearInterval')
  try {
    const flag = new SharedArrayBuffer(4)
    pair.port2.postMessage({ id: 7, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true, cancellation: flag })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    // Negative control: without a usable waitAsync the previous behaviour returns,
    // so the job stays cancellable by the poll while the request is pending.
    const poll = intervals.mock.calls.findIndex(([, delay]) => delay === 4)
    expect(poll).toBeGreaterThanOrEqual(0)
    expect(intervals.mock.calls.filter(([, delay]) => delay === 4)).toHaveLength(1)
    Atomics.store(new Int32Array(flag), 0, 1)
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 7))
    // The poll woke for the flag while the request is still unresolved: the
    // cancel keeps beating the reply, preserving the transport fence.
    expect(bridge.request.mock.invocationCallOrder[0]).toBeLessThan(bridge.cancel.mock.invocationCallOrder[0])
    release()
    await vi.waitFor(() => expect(replies.some(reply => reply.id === 7)).toBe(true))
    expect(cleared).toHaveBeenCalledWith(intervals.mock.results[poll]?.value)
  } finally { connection.close(); pair.port1.close(); pair.port2.close(); restore() }
})
test('a notify that lands after the real reply settled never reaches the bridge', async () => {
  expect(waitAsyncType()).toBe('function')
  const pair = new MessageChannel()
  const replies: { id?: number }[] = []
  pair.port2.onmessage = event => replies.push(event.data)
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn(async (_session: string, request: { cancellationId?: number }) => ({ id: request.cancellationId ?? 0, value: 'ok' })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  try {
    const flag = new Int32Array(new SharedArrayBuffer(4))
    pair.port2.postMessage({ id: 6, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true, cancellation: flag.buffer })
    await vi.waitFor(() => expect(replies.some(reply => reply.id === 6)).toBe(true))
    // The reply retired the job while its waiter was still registered: the late
    // wake is real (one agent woken) and must stop at the settled job.
    Atomics.store(flag, 0, 1)
    expect(Atomics.notify(flag, 0)).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(bridge.cancel).not.toHaveBeenCalled()
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
test('a spurious notify re-arms the waiter without cancelling, so the real cancel still wakes it', async () => {
  expect(waitAsyncType()).toBe('function')
  const pair = new MessageChannel()
  const replies: { id?: number }[] = []
  pair.port2.onmessage = event => replies.push(event.data)
  let release!: () => void
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, request: { cancellationId?: number }) => request.cancellationId === 5
      ? new Promise<{ id: number; value: string }>(resolve => { release = () => resolve({ id: 5, value: 'ok' }) })
      : Promise.resolve({ id: request.cancellationId ?? 0, value: 'ok' })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval')
  try {
    const flag = new Int32Array(new SharedArrayBuffer(4))
    pair.port2.postMessage({ id: 5, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true, cancellation: flag.buffer })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    // A notify while the flag is still zero carries no cancel: the flag is the
    // truth, not the wake.
    expect(Atomics.notify(flag, 0)).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(bridge.cancel).not.toHaveBeenCalled()
    // The second notify wakes one waiter again, so the spurious wake re-armed it.
    Atomics.store(flag, 0, 1)
    expect(Atomics.notify(flag, 0)).toBe(1)
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 5))
    expect(bridge.request.mock.invocationCallOrder[0]).toBeLessThan(bridge.cancel.mock.invocationCallOrder[0])
    release()
    await vi.waitFor(() => expect(replies.some(reply => reply.id === 5)).toBe(true))
    expect(bridge.cancel).toHaveBeenCalledTimes(1)
    expect(intervals).not.toHaveBeenCalled()
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
test('aborting a channel request wakes the native transport through the shared flag with no polling interval', async () => {
  expect(waitAsyncType()).toBe('function')
  const pair = new MessageChannel(), channel = new PreparationChannel(pair.port2)
  let release!: () => void
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, request: { cancellationId?: number }) => new Promise<{ id: number; value: Uint8Array }>(resolve => {
      release = () => resolve({ id: request.cancellationId ?? 0, value: new Uint8Array([1]) })
    })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval')
  const controller = new AbortController()
  try {
    const cancelled = expect(channel.request('canvas', 'compile_gpu_packet', ['{}'], controller.signal)).rejects.toThrow('PREVIEW_CANCELLED')
    await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledTimes(1))
    expect(bridge.request.mock.calls[0]![1].cancellationId).toBe(1)
    controller.abort(); await cancelled
    // The channel stored and notified its own shared flag: that wake-up reached
    // the transport without any 4ms interval, and the fence held on both sides.
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 1))
    expect(bridge.request.mock.invocationCallOrder[0]).toBeLessThan(bridge.cancel.mock.invocationCallOrder[0])
    expect(intervals).not.toHaveBeenCalled()
    // The cancelled job still fences the physical slot until its real reply.
    release()
    await vi.waitFor(() => expect(channel.idle).toBe(true))
    expect(bridge.cancel).toHaveBeenCalledTimes(1)
  } finally { connection.close(); channel.close() }
})
test('a flag-less cancellable channel request still cancels through the {cancel} message with no timer', async () => {
  vi.stubGlobal('SharedArrayBuffer', undefined)
  const pair = new MessageChannel(), channel = new PreparationChannel(pair.port2)
  // The transport owns the far end's onmessage, so the channel's own port is the
  // witness of the control message it owes.
  const sent = vi.spyOn(pair.port2, 'postMessage')
  let release!: () => void
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, request: { cancellationId?: number }) => new Promise<{ id: number; value: Uint8Array }>(resolve => {
      release = () => resolve({ id: request.cancellationId ?? 0, value: new Uint8Array([1]) })
    })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval')
  const controller = new AbortController()
  try {
    const cancelled = expect(channel.request('canvas', 'compile_gpu_packet', ['{}'], controller.signal)).rejects.toThrow('PREVIEW_CANCELLED')
    await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledTimes(1))
    // Without shared memory the request carries no flag at all.
    expect(sent).toHaveBeenCalledWith({ id: 1, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true })
    controller.abort(); await cancelled
    expect(sent).toHaveBeenCalledWith({ cancel: 1 })
    await vi.waitFor(() => expect(bridge.cancel).toHaveBeenCalledWith('owned', 1))
    expect(intervals).not.toHaveBeenCalled()
    release()
    await vi.waitFor(() => expect(channel.idle).toBe(true))
    expect(bridge.cancel).toHaveBeenCalledTimes(1)
  } finally { connection.close(); channel.close(); vi.unstubAllGlobals() }
})
test.skipIf(!('waitAsync' in Atomics))('closing the native transport retires pending cancellable jobs without late cancels or replies', async () => {
  const pair = new MessageChannel()
  const replies: { id?: number }[] = []
  pair.port2.onmessage = event => replies.push(event.data)
  let release: ((reply: PreparationReply) => void) | undefined
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, _request: unknown) => new Promise<PreparationReply>(resolve => { release = resolve })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const intervals = vi.spyOn(globalThis, 'setInterval')
  try {
    const flag = new SharedArrayBuffer(4)
    pair.port2.postMessage({ id: 3, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true, cancellation: flag })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    connection.close()
    // The job's waiter is still registered: a real late wake, then the message path.
    Atomics.store(new Int32Array(flag), 0, 1); Atomics.notify(new Int32Array(flag), 0)
    pair.port2.postMessage({ cancel: 3 })
    release?.({ id: 3, value: 'ok' })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(bridge.cancel).not.toHaveBeenCalled()
    expect(replies.some(reply => reply.id === 3)).toBe(false)
    expect(intervals).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(bridge.close).toHaveBeenCalledWith('owned'))
  } finally { pair.port1.close(); pair.port2.close() }
})
test('Electron IPC rejection wrappers never leak into preparation transport failures', async () => {
  const pair = new MessageChannel(), replies: any[] = [], failure = vi.fn()
  pair.port2.onmessage = event => replies.push(event.data)
  const bridge = { open: vi.fn(async () => {
    throw Error("Error invoking remote method 'native-preparation:open': Error: Native preparation session limit exceeded")
  }), close: vi.fn(async () => {}), request: vi.fn(async () => ({ id: 1 })) }
  const connection = connectNativePreparation(bridge, pair.port1, failure)
  try {
    await vi.waitFor(() => expect(failure).toHaveBeenCalledTimes(1))
    expect(failure.mock.calls[0][0].message).toBe('Native preparation session limit exceeded')
    await vi.waitFor(() => expect(replies.some(reply => reply.fatal)).toBe(true))
    expect(replies.find(reply => reply.fatal).fatal).toBe('Native preparation session limit exceeded')
    expect(JSON.stringify(replies)).not.toContain('Error invoking remote method')
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
test('unsupported read-only capability negotiation is nonfatal and cached; mutation uncertainty still retires', async () => {
  const pair = new MessageChannel(), channel = new PreparationChannel(pair.port2), failure = vi.fn()
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), request: vi.fn(async (_id: string, request: any) => {
    if (request.method === 'preparation_capabilities_v1') throw Error('Unknown preparation method')
    if (request.method === 'load_document') throw Error('IPC outcome uncertain')
    return { id: 1, value: 'still alive' }
  }) }
  const connection = connectNativePreparation(bridge, pair.port1, failure)
  try {
    expect(await channel.supportsDerivation()).toBe(false); expect(await channel.supportsDerivation()).toBe(false)
    expect(bridge.request).toHaveBeenCalledTimes(1); expect(failure).not.toHaveBeenCalled()
    expect((await channel.request('canvas', 'stats')).value).toBe('still alive')
    await expect(channel.request('canvas', 'load_document', ['captured'])).rejects.toThrow('IPC outcome uncertain')
    expect(failure).toHaveBeenCalledTimes(1)
  } finally { connection.close(); channel.close() }
})
