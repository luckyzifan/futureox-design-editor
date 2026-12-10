import { afterEach, expect, test, vi } from 'vitest'
import { blank } from '../model'
import { connectNativePreparation } from './native-preparation'
import { PreparationChannel, type PreparationReply } from './preparation-channel'
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules() })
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
test('shared-flag cancellation keeps one 4ms poll, cancels before the reply, and retires the interval', async () => {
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
  } finally { connection.close(); pair.port1.close(); pair.port2.close() }
})
test('closing the native transport retires pending cancellable jobs without late cancels or replies', async () => {
  const pair = new MessageChannel()
  const replies: { id?: number }[] = []
  pair.port2.onmessage = event => replies.push(event.data)
  let release: ((reply: PreparationReply) => void) | undefined
  const bridge = { open: async () => 'owned', close: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    request: vi.fn((_session: string, _request: unknown) => new Promise<PreparationReply>(resolve => { release = resolve })) }
  const connection = connectNativePreparation(bridge, pair.port1)
  const cleared = vi.spyOn(globalThis, 'clearInterval')
  try {
    const flag = new SharedArrayBuffer(4)
    pair.port2.postMessage({ id: 3, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'], cancellable: true, cancellation: flag })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    connection.close()
    Atomics.store(new Int32Array(flag), 0, 1)
    pair.port2.postMessage({ cancel: 3 })
    release?.({ id: 3, value: 'ok' })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(bridge.cancel).not.toHaveBeenCalled()
    expect(replies.some(reply => reply.id === 3)).toBe(false)
    expect(cleared).toHaveBeenCalled()
    await vi.waitFor(() => expect(bridge.close).toHaveBeenCalledWith('owned'))
  } finally { pair.port1.close(); pair.port2.close() }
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
