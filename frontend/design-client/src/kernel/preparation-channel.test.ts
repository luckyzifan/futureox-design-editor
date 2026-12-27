import { createHash } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import { PreparationChannel, type PreparationMethod } from './preparation-channel'
import { preparationProtocol } from '../../../design-desktop/src/preparation-methods-v1'

type Assert<T extends true> = T
type Includes<U, T> = [T] extends [U] ? true : false
type _admitsPose = Assert<Includes<PreparationMethod, 'interaction_pose_damage'>>
type _rejectsUnknown = Assert<Includes<PreparationMethod, 'not-a-method'> extends false ? true : false>

const close: (() => void)[] = []
afterEach(() => { close.splice(0).forEach(fn => fn()); vi.unstubAllEnvs() })
function fixture() {
  const pair = new MessageChannel(), client = new PreparationChannel(pair.port1)
  close.push(() => { client.close(); pair.port2.close() })
  return { client, server: pair.port2 }
}
/** Fresh channel class whose VITE_DESIGN_PARALLEL_TILE_COMPILE reads exactly the
 * given value ('' models an unset variable). The static import above stays the
 * flag-off instance for the pre-existing negative-control coverage. */
async function channelFor(flag?: string): Promise<typeof PreparationChannel> {
  if (flag === undefined) vi.stubEnv('VITE_DESIGN_PARALLEL_TILE_COMPILE', undefined as unknown as string)
  else vi.stubEnv('VITE_DESIGN_PARALLEL_TILE_COMPILE', flag)
  vi.resetModules()
  const mod = await import('./preparation-channel') as { PreparationChannel: typeof PreparationChannel }
  return mod.PreparationChannel
}
function fixtureFor(Channel: typeof PreparationChannel) {
  const pair = new MessageChannel(), client = new Channel(pair.port1)
  close.push(() => { client.close(); pair.port2.close() })
  return { client, server: pair.port2 }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10))
test('preparation routes lane and payload without sharing GPU handles', async () => {
  const { client, server } = fixture()
  server.onmessage = event => {
    expect(event.data.lane).toBe('interaction'); expect(event.data.method).toBe('compile_gpu_packet')
    expect(event.data.args).toEqual(['options'])
    const bytes = new Uint8Array([70, 71, 80, 75])
    server.postMessage({ id: event.data.id, value: bytes }, [bytes.buffer])
    expect(bytes.byteLength).toBe(0)
  }
  const reply = await client.request('interaction', 'compile_gpu_packet', ['options'])
  expect(reply.value).toEqual(new Uint8Array([70, 71, 80, 75]))
})
test('a failed preparation does not resolve or poison a later request', async () => {
  const { client, server } = fixture()
  server.onmessage = event => server.postMessage(event.data.id === 1
    ? { id: 1, error: 'Invalid document' } : { id: event.data.id, value: 'valid' })
  await expect(client.request('canvas', 'load_document', ['invalid'])).rejects.toThrow('Invalid document')
  expect((await client.request('canvas', 'stats')).value).toBe('valid')
})
test('closing preparation rejects outstanding work and future work', async () => {
  const { client } = fixture(), request = client.request('canvas', 'compile_gpu_packet', ['options'])
  const rejected = expect(request).rejects.toThrow('CPU preparation closed')
  client.close(); await rejected
  await expect(client.request('canvas', 'stats')).rejects.toThrow('CPU preparation closed')
})

test('cancelled in-flight packet releases its consumer but fences physical preparation; only latest queued packet is sent', async () => {
  const { client, server } = fixture(), received: any[] = []
  server.onmessage = event => { received.push(event.data) }
  const nextDelivery = () => new Promise<MessageEvent>(resolve => server.addEventListener('message', resolve, { once: true }))
  const first = new AbortController(), second = new AbortController()
  const dispatched = nextDelivery()
  const old = client.request('canvas', 'compile_gpu_packet', ['old'], first.signal)
  await dispatched
  expect(received.map(x => x.args[0])).toEqual(['old'])
  first.abort()
  await expect(old).rejects.toThrow('PREVIEW_CANCELLED')
  const obsolete = client.request('canvas', 'compile_gpu_packet', ['obsolete'], second.signal)
  const rejectedObsolete = expect(obsolete).rejects.toThrow('PREVIEW_CANCELLED')
  second.abort(); await rejectedObsolete
  const latest = client.request('interaction', 'compile_gpu_packet', ['latest'])
  await settle()
  expect(received.map(x => x.args[0])).toEqual(['old'])
  const resumed = nextDelivery()
  server.postMessage({ id: received[0].id, value: new Uint8Array([1]) })
  await resumed
  expect(received.map(x => x.args[0])).toEqual(['old', 'latest'])
  server.postMessage({ id: received[1].id, value: new Uint8Array([2]) })
  expect((await latest).value).toEqual(new Uint8Array([2]))
})

test('dispatched preparation releases its argument references while awaiting the physical reply', async () => {
  const { client, server } = fixture(), received: any[] = []
  server.onmessage = event => { received.push(event.data) }
  const payload = '{"large":"' + 'x'.repeat(1024 * 1024) + '"}'
  const pending = client.request('canvas', 'compile_gpu_packet', [payload], new AbortController().signal)
  await vi.waitFor(() => expect(received).toHaveLength(1))
  expect(received[0].args).toEqual([payload])
  const inFlight = Reflect.get(client, 'inFlight') as Map<number, { args: unknown[] }>
  expect([...inFlight.values()][0].args).toEqual([])
  server.postMessage({ id: received[0].id, value: new Uint8Array([9]) })
  expect((await pending).value).toEqual(new Uint8Array([9]))
})

test('cancelled preview preserves adjacent ordered mutation, export and readback preparation', async () => {
  const { client, server } = fixture(), events: string[] = []
  let release!: () => void
  server.onmessage = event => {
    const { id, method } = event.data; events.push(method)
    if (events.length === 1) release = () => server.postMessage({ id, value: new Uint8Array([1]) })
    else server.postMessage({ id, value: method })
  }
  const controller = new AbortController()
  const preview = client.request('canvas', 'compile_gpu_packet', ['old'], controller.signal)
  const rejected = expect(preview).rejects.toThrow('PREVIEW_CANCELLED')
  const patch = client.request('canvas', 'apply_document_patch_with_damage', ['patch'])
  const exported = client.request('canvas', 'render_png', ['export'])
  const readback = client.request('canvas', 'render_linear', ['readback'])
  await new Promise(resolve => setTimeout(resolve, 10))
  controller.abort(); await rejected; release()
  await Promise.all([patch, exported, readback])
  expect(events).toEqual(['compile_gpu_packet', 'apply_document_patch_with_damage', 'render_png', 'render_linear'])
  await expect(client.request('canvas', 'load_document', [], new AbortController().signal)).rejects.toThrow('Only stateless')
})

test('latest packet burst dispatches at most the executing obsolete compile and the final packet', async () => {
  const { client, server } = fixture(), received: string[] = []
  let chain = Promise.resolve(), release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  server.onmessage = event => {
    const request = event.data
    received.push(request.args[0])
    chain = chain.then(async () => {
      await gate
      // Synthetic serial compiler, not a claim about real document CPU cost.
      await new Promise(resolve => setTimeout(resolve, 20))
      server.postMessage({ id: request.id, value: new Uint8Array([1]) })
    })
  }
  const obsolete: Promise<unknown>[] = []
  for (let i = 0; i < 16; i++) {
    const controller = new AbortController()
    obsolete.push(client.request('canvas', 'compile_gpu_packet', [`obsolete-${i}`], controller.signal).catch(() => undefined))
    controller.abort()
  }
  const latest = client.request('canvas', 'compile_gpu_packet', ['latest'])
  const at = performance.now(); release(); await latest
  console.info('PREPARATION_BURST_RESULT', JSON.stringify({ latestMs: performance.now() - at, dispatched: received.length, syntheticCompileMs: 20, obsoleteRequests: 16 }))
  await Promise.all(obsolete)
  expect(received).toEqual(['obsolete-0', 'latest'])
})

test('physical preparation telemetry keeps original owner after cancellation and separates local queue wait', async () => {
  const pair = new MessageChannel(), rows: any[] = [], received: any[] = []
  let owner = 10
  const client = new PreparationChannel(pair.port1, { enabled: () => true, owner: () => owner, record: (event, fields) => rows.push({ event, ...fields }) })
  close.push(() => { client.close(); pair.port2.close() })
  pair.port2.onmessage = event => received.push(event.data)
  const controller = new AbortController()
  const packet = client.request('canvas', 'compile_gpu_packet', [], controller.signal).catch(() => undefined)
  owner = 11
  const load = client.request('interaction', 'load_document', ['doc'])
  await new Promise(resolve => setTimeout(resolve, 10)); controller.abort(); await packet
  expect(rows.find(r => r.phase === 3)).toMatchObject({ requestId: 10, methodCode: 6, superseded: true })
  pair.port2.postMessage({ id: received[0].id, value: new Uint8Array() })
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(rows.find(r => r.phase === 4)).toMatchObject({ requestId: 10, methodCode: 6, superseded: true })
  const dispatch = rows.find(r => r.phase === 2 && r.requestId === 11)
  expect(dispatch.waitMs).toBeGreaterThanOrEqual(0); expect(dispatch.methodCode).toBe(3)
  pair.port2.postMessage({ id: received[1].id, documentFork: true }); await load
  expect(rows.at(-1)).toMatchObject({ phase: 4, requestId: 11, documentFork: true })
})

test('receipts certify only acknowledged lane state and pending edits suppress old proofs', async () => {
  const { client, server } = fixture(), received: any[] = []
  const receipt = (lane: 'canvas' | 'interaction', nonce: string) => ({ protocol: 1 as const, sessionGeneration: 's', canvasOwner: 'o', documentIncarnation: 'd', lane, synchronizedRevision: nonce, resourceEpoch: nonce, nonce })
  server.onmessage = event => { received.push(event.data) }
  const one = client.request('canvas', 'load_document', ['doc'])
  expect(client.currentReceipt('canvas')).toBeUndefined()
  await new Promise(resolve => setTimeout(resolve, 10))
  server.postMessage({ id: received[0].id, stateReceipt: receipt('canvas', '1') }); await one
  expect(client.currentReceipt('canvas')).toEqual(receipt('canvas', '1'))
  const warm = client.request('interaction', 'warm_resources')
  expect(client.currentReceipt('canvas')).toEqual(receipt('canvas', '1'))
  await new Promise(resolve => setTimeout(resolve, 10)); server.postMessage({ id: received[1].id }); await warm
  const init = client.request('interaction', 'initialize', [false])
  expect(client.currentReceipt('canvas')).toEqual(receipt('canvas', '1'))
  await new Promise(resolve => setTimeout(resolve, 10)); server.postMessage({ id: received[2].id, stateReceipt: null }); await init
  const patch = client.request('canvas', 'apply_document_patch_with_damage', ['patch'])
  const second = client.request('canvas', 'load_document', ['next'])
  expect(client.currentReceipt('canvas')).toBeUndefined()
  await new Promise(resolve => setTimeout(resolve, 10)); server.postMessage({ id: received[3].id, stateReceipt: receipt('canvas', '2') }); await patch
  expect(client.currentReceipt('canvas')).toBeUndefined()
  await new Promise(resolve => setTimeout(resolve, 10)); server.postMessage({ id: received[4].id, stateReceipt: receipt('canvas', '3') }); await second
  expect(client.currentReceipt('canvas')).toEqual(receipt('canvas', '3'))
  client.close(); expect(client.currentReceipt('canvas')).toBeUndefined()
})
test('failed atomic derive preserves target receipt but failed mutation revokes it', async () => {
  const { client, server } = fixture()
  const receipt = { protocol: 1 as const, sessionGeneration: 's', canvasOwner: 'o', documentIncarnation: 'd', lane: 'interaction' as const, synchronizedRevision: '1', resourceEpoch: '1', nonce: '1' }
  server.onmessage = event => server.postMessage(event.data.method === 'load_document'
    ? { id: event.data.id, stateReceipt: receipt } : { id: event.data.id, error: 'STALE_TARGET' })
  await client.request('interaction', 'load_document', ['doc'])
  await expect(client.request('interaction', 'derive_document_v1', [{}])).rejects.toThrow('STALE_TARGET')
  expect(client.currentReceipt('interaction')).toEqual(receipt)
  await expect(client.request('interaction', 'apply_document_patch_with_damage', ['bad'])).rejects.toThrow()
  expect(client.currentReceipt('interaction')).toBeUndefined()
})

test('guarded patch support is separately negotiated and definite CAS rejection preserves lane receipt', async () => {
  const { client, server } = fixture()
  const receipt = { protocol: 1 as const, sessionGeneration: 's', canvasOwner: 'o', documentIncarnation: 'd', lane: 'canvas' as const, synchronizedRevision: '1', resourceEpoch: '1', nonce: '1' }
  let capabilities = 0, guardError = 'STALE_BASE'
  server.onmessage = event => {
    const { id, method } = event.data
    if (method === 'preparation_capabilities_v1') { capabilities++; server.postMessage({ id, value: { protocol: 1, emptyDeltaDerivation: true, guardedPatchReceiptV1: true } }) }
    else if (method === 'load_document') server.postMessage({ id, stateReceipt: receipt })
    else server.postMessage({ id, error: guardError })
  }
  expect(await client.supportsDerivation()).toBe(true); expect(await client.supportsGuardedPatch()).toBe(true); expect(capabilities).toBe(1)
  await client.request('canvas', 'load_document', ['doc'])
  const guarded = client.request('canvas', 'apply_document_patch_with_damage', ['patch', { expectedBaseReceipt: receipt }])
  expect(client.currentReceipt('canvas')).toBeUndefined()
  await expect(guarded).rejects.toThrow('STALE_BASE'); expect(client.currentReceipt('canvas')).toEqual(receipt)
  guardError = 'PATCH_GUARD_SCHEMA'
  await expect(client.request('canvas', 'apply_document_patch_with_damage', ['patch', { expectedBaseReceipt: receipt, wrong: true }])).rejects.toThrow('PATCH_GUARD_SCHEMA')
  expect(client.currentReceipt('canvas')).toEqual(receipt)
  guardError = 'mutation validation failed'
  await expect(client.request('canvas', 'apply_document_patch_with_damage', ['patch', { expectedBaseReceipt: receipt }])).rejects.toThrow('mutation validation failed')
  expect(client.currentReceipt('canvas')).toBeUndefined()
})
test('host platform font transfer records bounded face and drop counts', async () => {
  const pair = new MessageChannel(), rows: any[] = []
  const client = new PreparationChannel(pair.port1, { enabled: () => true, owner: () => 4, record: (event, fields) => rows.push({ event, ...fields }) })
  close.push(() => { client.close(); pair.port2.close() })
  pair.port2.onmessage = event => pair.port2.postMessage({
    id: event.data.id, value: new Uint8Array([91, 93]), fontPayload: { faces: 3, dropped: 2, bytes: 4096 },
  })
  await client.request('canvas', 'host_platform_fonts_v1')
  expect(rows.find(row => row.count === 3 && row.dropped === 2)).toMatchObject({ event: 'preparation' })
})

test('empty derive capability alone never implies backend patch CAS', async () => {
  const { client, server } = fixture()
  server.onmessage = event => server.postMessage({ id: event.data.id, value: { protocol: 1, emptyDeltaDerivation: true } })
  expect(await client.supportsDerivation()).toBe(true); expect(await client.supportsGuardedPatch()).toBe(false)
})

test('interaction pose damage keeps the shared diagnostic code', async () => {
  const pair = new MessageChannel(), rows: any[] = []
  const client = new PreparationChannel(pair.port1, { enabled: () => true, owner: () => 4, record: (_event, fields) => rows.push(fields) })
  close.push(() => { client.close(); pair.port2.close() })
  pair.port2.onmessage = event => pair.port2.postMessage({ id: event.data.id, value: '{"full":false,"translationOnly":true}' })
  expect(preparationProtocol.methods.find(method => method.name === 'interaction_pose_damage')).toMatchObject({ code: 18, dispatch: 'all', browser: true, host: 'renderer' })
  expect((await client.request('interaction', 'interaction_pose_damage', ['{"n":[1,0,0,1,2,3]}'])).value).toBe('{"full":false,"translationOnly":true}')
  expect(rows.find(row => row.phase === 2)).toMatchObject({ methodCode: 18, channel: 1 })
})

test('native pose port shares the physical queue, ignores foreign replies and drains cancellation',async()=>{
  const {client,server}=fixture(), direct=new MessageChannel()
  const wait=(port:MessagePort)=>new Promise<MessageEvent>(resolve=>port.addEventListener('message',resolve,{once:true}))
  server.start();server.postMessage({terminalPort:direct.port1},[direct.port1]);direct.port2.start()
  direct.port2.postMessage({terminalReady:true})
  await vi.waitFor(()=>expect(Reflect.get(client,'terminalReady')).toBe(true))
  const request=wait(server), initial=client.request('canvas','stats')
  const initialId=(await request).data.id;server.postMessage({id:initialId,value:0});await initial
  const controller=new AbortController(), packet=wait(direct.port2)
  const aborted=expect(client.withPoseTransport(()=>client.request('interaction','compile_gpu_packet',['pose'],controller.signal))).rejects.toThrow('PREVIEW_CANCELLED')
  const id=(await packet).data.id, cancel=wait(direct.port2)
  controller.abort();expect((await cancel).data.cancel).toBe(id);await aborted
  let published=false
  server.onmessage=e=>{published=true;server.postMessage({id:e.data.id,value:'live'})}
  const next=client.request('canvas','stats');server.postMessage({id,value:'foreign'})
  await new Promise(resolve=>setTimeout(resolve,10));expect(published).toBe(false)
  direct.port2.postMessage({id,value:new Uint8Array([1])});await expect(next).resolves.toMatchObject({value:'live'})
  const patchRequest = wait(direct.port2)
  const patch = client.withPoseTransport(() => client.request(
    'interaction', 'apply_document_patch_with_damage', ['{"fields":{},"nodes":{}}'],
  ))
  const patchEnvelope = (await patchRequest).data
  expect(patchEnvelope).toMatchObject({ lane:'interaction', method:'apply_document_patch_with_damage' })
  direct.port2.postMessage({ id:patchEnvelope.id, value:'damage' })
  await expect(patch).resolves.toMatchObject({ value:'damage' })
  direct.port2.close()
})

test('direct canvas compile port routes canvas compile_gpu_packet and drains cancellation while sharing the physical queue', async () => {
  const { client, server } = fixture(), direct = new MessageChannel()
  const wait = (port: MessagePort) => new Promise<MessageEvent>(resolve => port.addEventListener('message', resolve, { once: true }))
  server.start(); server.postMessage({ canvasCompilePort: direct.port1 }, [direct.port1]); direct.port2.start()
  direct.port2.postMessage({ canvasCompileReady: true })
  await vi.waitFor(() => expect(Reflect.get(client, 'canvasCompileReady')).toBe(true))
  const compileMsg = wait(direct.port2)
  const packet = client.request('canvas', 'compile_gpu_packet', ['{"width":514}', 3])
  const envelope = (await compileMsg).data
  expect(envelope).toMatchObject({ lane: 'canvas', method: 'compile_gpu_packet', args: ['{"width":514}', 3] })
  const bytes = new Uint8Array([70, 71, 83, 67])
  direct.port2.postMessage({ id: envelope.id, value: bytes }, [bytes.buffer])
  expect((await packet).value).toEqual(new Uint8Array([70, 71, 83, 67]))
  const controller = new AbortController(), cancelCompile = wait(direct.port2)
  const aborted = expect(client.request('canvas', 'compile_gpu_packet', ['{}'], controller.signal)).rejects.toThrow('PREVIEW_CANCELLED')
  const cancelId = (await cancelCompile).data.id, cancelMsg = wait(direct.port2)
  controller.abort(); expect((await cancelMsg).data.cancel).toBe(cancelId); await aborted
  direct.port2.postMessage({ id: cancelId, value: new Uint8Array([1]) })
  const nonCompile = wait(server)
  const statsReq = client.request('canvas', 'stats')
  const statsEnv = (await nonCompile).data
  expect(statsEnv.method).toBe('stats')
  server.postMessage({ id: statsEnv.id, value: 42 })
  expect((await statsReq).value).toBe(42)
  direct.port2.close()
})


// VITE_DESIGN_PARALLEL_TILE_COMPILE overlap coverage. Both physical backends
// execute one compile at a time, so every test below models a serial server;
// the flag only changes which requests the channel has dispatched at once.
const packetBytes = (seed: string) => new Uint8Array([...seed].map((_, index) => (seed.charCodeAt(index) + index) & 0xff))
function byteDigest(value: unknown) {
  if (!(value instanceof Uint8Array)) return String(value)
  const hash = createHash('sha256')
  hash.update(value)
  return hash.digest('hex')
}

test('flag on: at most two compiles in flight, FIFO dispatch, out-of-order replies route by id', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const received: string[] = []
  const ids = new Map<string, number>()
  server.onmessage = event => { received.push(event.data.args[0]); ids.set(event.data.args[0], event.data.id) }
  const first = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  const second = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  const third = client.request('canvas', 'compile_gpu_packet', ['c'], new AbortController().signal)
  await settle()
  expect(received).toEqual(['a', 'b'])
  server.postMessage({ id: ids.get('b'), value: packetBytes('b') })
  expect(byteDigest((await second).value)).toBe(byteDigest(packetBytes('b')))
  await settle()
  expect(received).toEqual(['a', 'b', 'c'])
  server.postMessage({ id: ids.get('a'), value: packetBytes('a') })
  server.postMessage({ id: ids.get('c'), value: packetBytes('c') })
  expect(byteDigest((await first).value)).toBe(byteDigest(packetBytes('a')))
  expect(byteDigest((await third).value)).toBe(byteDigest(packetBytes('c')))
})

test('flag on: a queued compile waits out an in-flight mutation until its receipt', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const received: PreparationMethod[] = []
  const ids = new Map<PreparationMethod, number>()
  server.onmessage = event => { received.push(event.data.method); ids.set(event.data.method, event.data.id) }
  const receipt = { protocol: 1 as const, sessionGeneration: 's', canvasOwner: 'o', documentIncarnation: 'd', lane: 'canvas' as const, synchronizedRevision: '1', resourceEpoch: '1', nonce: '1' }
  const patch = client.request('canvas', 'apply_document_patch_with_damage', ['patch'])
  const compile = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  await settle()
  // The mutation is in flight; the compile must not be dispatched onto a
  // different direct port where cross-port delivery could execute it ahead
  // of the patch and compile a pre-mutation scene packet.
  expect(received).toEqual(['apply_document_patch_with_damage'])
  server.postMessage({ id: ids.get('apply_document_patch_with_damage'), stateReceipt: receipt }); await patch
  await settle()
  expect(received).toEqual(['apply_document_patch_with_damage', 'compile_gpu_packet'])
  server.postMessage({ id: ids.get('compile_gpu_packet'), value: packetBytes('a') })
  expect(byteDigest((await compile).value)).toBe(byteDigest(packetBytes('a')))
})

test('flag on: a queued compile waits out an in-flight capability probe too', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const received: PreparationMethod[] = []
  const ids = new Map<PreparationMethod, number>()
  server.onmessage = event => { received.push(event.data.method); ids.set(event.data.method, event.data.id) }
  const caps = client.request('canvas', 'preparation_capabilities_v1')
  const compile = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  await settle()
  expect(received).toEqual(['preparation_capabilities_v1'])
  server.postMessage({ id: ids.get('preparation_capabilities_v1'), value: { protocol: 1, emptyDeltaDerivation: true, guardedPatchReceiptV1: true } }); await caps
  await settle()
  expect(received).toEqual(['preparation_capabilities_v1', 'compile_gpu_packet'])
  server.postMessage({ id: ids.get('compile_gpu_packet'), value: packetBytes('a') })
  expect(byteDigest((await compile).value)).toBe(byteDigest(packetBytes('a')))
})

test('flag on: two compile_gpu_packet requests still overlap', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const received: string[] = []
  const ids = new Map<string, number>()
  server.onmessage = event => { received.push(event.data.args[0]); ids.set(event.data.args[0], event.data.id) }
  const one = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  const two = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  await settle()
  expect(received).toEqual(['a', 'b'])
  server.postMessage({ id: ids.get('b'), value: packetBytes('b') })
  server.postMessage({ id: ids.get('a'), value: packetBytes('a') })
  expect(byteDigest((await one).value)).toBe(byteDigest(packetBytes('a')))
  expect(byteDigest((await two).value)).toBe(byteDigest(packetBytes('b')))
})

async function expectSingleFlight(Channel: typeof PreparationChannel) {
  const { client, server } = fixtureFor(Channel)
  const received: string[] = []
  const ids = new Map<string, number>()
  server.onmessage = event => { received.push(event.data.args[0]); ids.set(event.data.args[0], event.data.id) }
  const requests = ['a', 'b', 'c'].map(seed => client.request('canvas', 'compile_gpu_packet', [seed], new AbortController().signal))
  await settle()
  expect(received).toEqual(['a'])
  server.postMessage({ id: ids.get('a'), value: packetBytes('a') }); await requests[0]
  await settle()
  expect(received).toEqual(['a', 'b'])
  server.postMessage({ id: ids.get('b'), value: packetBytes('b') }); await requests[1]
  await settle()
  expect(received).toEqual(['a', 'b', 'c'])
  server.postMessage({ id: ids.get('c'), value: packetBytes('c') })
  await Promise.all(requests.slice(2))
}

test.each([undefined, '0', 'true'])('negative control %s keeps single-flight dispatch', async flag => {
  await expectSingleFlight(await channelFor(flag))
})

test('flag on: mutations fence behind a drained in-flight set and later stateless jobs wait too', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const received: string[] = []
  const ids = new Map<string, number>()
  server.onmessage = event => { received.push(event.data.args[0]); ids.set(event.data.args[0], event.data.id) }
  const first = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  const second = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  const patch = client.request('canvas', 'apply_document_patch_with_damage', ['patch'])
  const fourth = client.request('canvas', 'compile_gpu_packet', ['d'], new AbortController().signal)
  await settle()
  expect(received).toEqual(['a', 'b'])
  server.postMessage({ id: ids.get('a'), value: packetBytes('a') }); await first
  await settle()
  // One compile still in flight: the mutation stays fenced.
  expect(received).toEqual(['a', 'b'])
  server.postMessage({ id: ids.get('b'), value: packetBytes('b') }); await second
  await settle()
  expect(received).toEqual(['a', 'b', 'patch'])
  server.postMessage({ id: ids.get('patch'), value: 'damage' }); await patch
  await settle()
  expect(received).toEqual(['a', 'b', 'patch', 'd'])
  server.postMessage({ id: ids.get('d'), value: packetBytes('d') }); await fourth
})

test('flag on: non-compile methods never overlap a stateless compile', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const received: PreparationMethod[] = []
  const ids = new Map<PreparationMethod, number>()
  server.onmessage = event => { received.push(event.data.method); ids.set(event.data.method, event.data.id) }
  const compile = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  const stats = client.request('canvas', 'stats')
  await settle()
  expect(received).toEqual(['compile_gpu_packet'])
  server.postMessage({ id: ids.get('compile_gpu_packet'), value: packetBytes('a') }); await compile
  await settle()
  expect(received).toEqual(['compile_gpu_packet', 'stats'])
  server.postMessage({ id: ids.get('stats'), value: 42 }); await stats
})

test('flag on: fatal closes every in-flight and queued job', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  server.onmessage = () => { /* replies never come */ }
  const requests = ['a', 'b', 'c'].map(seed => client.request('canvas', 'compile_gpu_packet', [seed], new AbortController().signal))
  const rejected = Promise.all(requests.map(promise => expect(promise).rejects.toThrow('backend gone')))
  await settle()
  server.postMessage({ fatal: 'backend gone' })
  await rejected
  await expect(client.request('canvas', 'compile_gpu_packet', ['d'], new AbortController().signal)).rejects.toThrow('backend gone')
})

test('flag on: close rejects two in-flight and queued jobs', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  server.onmessage = () => { /* replies never come */ }
  const requests = ['a', 'b', 'c'].map(seed => client.request('canvas', 'compile_gpu_packet', [seed], new AbortController().signal))
  const rejected = Promise.all(requests.map(promise => expect(promise).rejects.toThrow('CPU preparation closed')))
  await settle()
  client.close()
  await rejected
  await expect(client.request('canvas', 'compile_gpu_packet', ['d'], new AbortController().signal)).rejects.toThrow('CPU preparation closed')
})

test('flag on: currentReceipt survives stateless overlap and queued mutations still suppress it', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const receipt = { protocol: 1 as const, sessionGeneration: 's', canvasOwner: 'o', documentIncarnation: 'd', lane: 'canvas' as const, synchronizedRevision: '1', resourceEpoch: '1', nonce: '1' }
  const received: PreparationMethod[] = []
  const ids = new Map<PreparationMethod, number[]>()
  server.onmessage = event => { received.push(event.data.method); ids.set(event.data.method, [...(ids.get(event.data.method) ?? []), event.data.id]) }
  const load = client.request('canvas', 'load_document', ['doc'])
  await settle()
  server.postMessage({ id: ids.get('load_document')![0], stateReceipt: receipt }); await load
  expect(client.idle).toBe(true)
  const one = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  const two = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  await settle()
  expect(client.idle).toBe(false)
  expect(client.currentReceipt('canvas')).toEqual(receipt)
  const patch = client.request('canvas', 'apply_document_patch_with_damage', ['patch'])
  expect(client.currentReceipt('canvas')).toBeUndefined()
  server.postMessage({ id: ids.get('compile_gpu_packet')![1], value: packetBytes('b') })
  server.postMessage({ id: ids.get('compile_gpu_packet')![0], value: packetBytes('a') })
  await Promise.all([one, two])
  await settle()
  expect(received).toEqual(['load_document', 'compile_gpu_packet', 'compile_gpu_packet', 'apply_document_patch_with_damage'])
  server.postMessage({ id: ids.get('apply_document_patch_with_damage')![0], stateReceipt: { ...receipt, synchronizedRevision: '2', resourceEpoch: '2', nonce: '2' } }); await patch
  expect(client.currentReceipt('canvas')?.synchronizedRevision).toBe('2')
  expect(client.idle).toBe(true)
})

test('flag on vs off: same request sequence keeps dispatch order and byte-identical replies', async () => {
  const run = async (flag?: string) => {
    const pair = new MessageChannel(), client = new (await channelFor(flag))(pair.port1)
    close.push(() => { client.close(); pair.port2.close() })
    const order: string[] = []
    pair.port2.onmessage = event => {
      order.push(event.data.args[0])
      pair.port2.postMessage({ id: event.data.id, value: packetBytes(event.data.args[0]) })
    }
    const controllers = Array.from({ length: 5 }, () => new AbortController())
    const digests = await Promise.all(controllers.map((controller, index) =>
      client.request('canvas', 'compile_gpu_packet', [`tile-${index}`], controller.signal).then(reply => byteDigest(reply.value))))
    digests.push(await client.request('canvas', 'apply_document_patch_with_damage', ['patch']).then(reply => byteDigest(reply.value)))
    digests.push(await client.request('canvas', 'compile_gpu_packet', ['after-patch'], new AbortController().signal).then(reply => byteDigest(reply.value)))
    return { order, digests }
  }
  const off = await run(''), on = await run('1')
  expect(on.order).toEqual(off.order)
  expect(on.digests).toEqual(off.digests)
  expect(on.digests).toHaveLength(7)
})

test('flag on: overlapped compile falls back from a dedicated compile port to the generic port; cancel follows the routed port', async () => {
  const pair = new MessageChannel(), client = new (await channelFor('1'))(pair.port1)
  close.push(() => { client.close(); pair.port2.close() })
  const direct = new MessageChannel()
  pair.port2.start(); pair.port2.postMessage({ canvasCompilePort: direct.port1 }, [direct.port1]); direct.port2.start()
  direct.port2.postMessage({ canvasCompileReady: true })
  await vi.waitFor(() => expect(Reflect.get(client, 'canvasCompileReady')).toBe(true))
  const directIds: number[] = [], genericIds: number[] = [], cancels: string[] = []
  const nextDirect = () => new Promise<MessageEvent>(resolve => direct.port2.addEventListener('message', resolve, { once: true }))
  pair.port2.onmessage = event => { if (event.data.cancel) cancels.push('generic'); else genericIds.push(event.data.id) }
  direct.port2.onmessage = event => { if (event.data.cancel) cancels.push('direct'); else directIds.push(event.data.id) }
  const firstController = new AbortController()
  const first = client.request('canvas', 'compile_gpu_packet', ['a'], firstController.signal)
  const second = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  await settle()
  expect(directIds).toHaveLength(1)
  expect(genericIds).toHaveLength(1)
  pair.port2.postMessage({ id: genericIds[0], value: packetBytes('b') })
  expect(byteDigest((await second).value)).toBe(byteDigest(packetBytes('b')))
  const cancelArrival = nextDirect()
  firstController.abort()
  await expect(first).rejects.toThrow('PREVIEW_CANCELLED')
  const cancelEvent = await cancelArrival
  expect(cancels).toEqual(['direct'])
  expect(cancelEvent.data.cancel).toBe(directIds[0])
  // The cancelled fence still routes its reply only through its own port and
  // keeps occupying the dedicated compile port until that real reply, so the
  // freed consumer slot dispatches the next compile on the generic port whose
  // host queue accepts it (the dedicated port is single-flight on the host and
  // would reject a second concurrent request with an error).
  const third = client.request('canvas', 'compile_gpu_packet', ['c'], new AbortController().signal)
  await settle()
  expect(genericIds).toHaveLength(2)
  pair.port2.postMessage({ id: genericIds[1], value: packetBytes('c') })
  expect(byteDigest((await third).value)).toBe(byteDigest(packetBytes('c')))
  direct.port2.close()
})

test('flag off on a dedicated compile port keeps both compiles on that port in order', async () => {
  const pair = new MessageChannel(), client = new (await channelFor('0'))(pair.port1)
  close.push(() => { client.close(); pair.port2.close() })
  const direct = new MessageChannel()
  pair.port2.start(); pair.port2.postMessage({ canvasCompilePort: direct.port1 }, [direct.port1]); direct.port2.start()
  direct.port2.postMessage({ canvasCompileReady: true })
  await vi.waitFor(() => expect(Reflect.get(client, 'canvasCompileReady')).toBe(true))
  const ids: number[] = []
  const nextDirect = () => new Promise<MessageEvent>(resolve => direct.port2.addEventListener('message', resolve, { once: true }))
  direct.port2.onmessage = event => { if (!event.data.cancel) ids.push(event.data.id) }
  const first = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  const second = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  const firstArrival = nextDirect()
  await settle()
  expect(ids).toHaveLength(1)
  const firstEvent = await firstArrival
  direct.port2.postMessage({ id: firstEvent.data.id, value: packetBytes('a') })
  expect(byteDigest((await first).value)).toBe(byteDigest(packetBytes('a')))
  const secondEvent = await nextDirect()
  expect(ids).toHaveLength(2)
  direct.port2.postMessage({ id: secondEvent.data.id, value: packetBytes('b') })
  expect(byteDigest((await second).value)).toBe(byteDigest(packetBytes('b')))
  direct.port2.close()
})

test('flag on: cancelling a queued compile never dispatches it; cancelled in-flight packet stays a mutation fence', async () => {
  const { client, server } = fixtureFor(await channelFor('1'))
  const received: string[] = []
  const ids = new Map<string, number>()
  server.onmessage = event => { received.push(event.data.args[0]); ids.set(event.data.args[0], event.data.id) }
  const firstController = new AbortController(), queuedController = new AbortController()
  const first = client.request('canvas', 'compile_gpu_packet', ['a'], firstController.signal)
  const second = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  const queued = client.request('canvas', 'compile_gpu_packet', ['queued'], queuedController.signal).catch(error => Promise.reject(error))
  const rejectedQueued = expect(queued).rejects.toThrow('PREVIEW_CANCELLED')
  const patch = client.request('canvas', 'apply_document_patch_with_damage', ['patch'])
  await settle()
  expect(received).toEqual(['a', 'b'])
  queuedController.abort(); await rejectedQueued
  await settle()
  expect(received).toEqual(['a', 'b'])
  server.postMessage({ id: ids.get('a'), value: packetBytes('a') }); await first
  await settle()
  expect(received).toEqual(['a', 'b'])
  server.postMessage({ id: ids.get('b'), value: packetBytes('b') }); await second
  await settle()
  expect(received).toEqual(['a', 'b', 'patch'])
  server.postMessage({ id: ids.get('patch'), value: 'damage' }); await patch
})

test('flag on: preparation trace keeps content-free ids and counts overlapped dispatches', async () => {
  const rows: any[] = []
  const pair = new MessageChannel(), Channel = await channelFor('1')
  const client = new Channel(pair.port1, { enabled: () => true, owner: () => 7, record: (event, fields) => rows.push({ event, ...fields }) })
  close.push(() => { client.close(); pair.port2.close() })
  const received: number[] = []
  pair.port2.onmessage = event => received.push(event.data.id)
  const first = client.request('canvas', 'compile_gpu_packet', ['a'], new AbortController().signal)
  const second = client.request('canvas', 'compile_gpu_packet', ['b'], new AbortController().signal)
  await settle()
  expect(received).toHaveLength(2)
  expect(rows.find(row => row.phase === 2 && row.preparationId === received[0])).toMatchObject({ requestId: 7, overlappedPreparations: 0, activePreparationId: received[0] })
  expect(rows.find(row => row.phase === 2 && row.preparationId === received[1])).toMatchObject({ requestId: 7, overlappedPreparations: 1, activePreparationId: received[0], queueDepth: 0 })
  pair.port2.postMessage({ id: received[1], value: packetBytes('b') })
  pair.port2.postMessage({ id: received[0], value: packetBytes('a') })
  await Promise.all([first, second])
})

test('flag on: overlapped interaction compile falls back from terminalPort to generic port and cancel follows the routed port (#2664)', async () => {
  const pair = new MessageChannel(), client = new (await channelFor('1'))(pair.port1)
  close.push(() => { client.close(); pair.port2.close() })
  const direct = new MessageChannel()
  pair.port2.start(); pair.port2.postMessage({ terminalPort: direct.port1 }, [direct.port1]); direct.port2.start()
  direct.port2.postMessage({ terminalReady: true })
  await vi.waitFor(() => expect(Reflect.get(client, 'terminalReady')).toBe(true))
  const terminalIds: number[] = [], genericIds: number[] = [], cancels: string[] = []
  const nextTerminal = () => new Promise<MessageEvent>(resolve => direct.port2.addEventListener('message', resolve, { once: true }))
  pair.port2.onmessage = event => { if (event.data.cancel) cancels.push('generic'); else genericIds.push(event.data.id) }
  direct.port2.onmessage = event => { if (event.data.cancel) cancels.push('terminal'); else terminalIds.push(event.data.id) }
  const firstController = new AbortController()
  let first!: ReturnType<typeof client.request>, second!: ReturnType<typeof client.request>
  const scope = client.withPoseTransport(async () => {
    first = client.request('interaction', 'compile_gpu_packet', ['pose-a'], firstController.signal)
    second = client.request('interaction', 'compile_gpu_packet', ['pose-b'], new AbortController().signal)
    await Promise.allSettled([first, second])
  })
  await settle()
  // The single-flight terminalPort must hold only the first request; the overlapped second falls back to generic port.
  expect(terminalIds).toHaveLength(1)
  expect(genericIds).toHaveLength(1)
  pair.port2.postMessage({ id: genericIds[0], value: packetBytes('pose-b') })
  expect(byteDigest((await second).value)).toBe(byteDigest(packetBytes('pose-b')))
  const cancelArrival = nextTerminal()
  firstController.abort()
  await expect(first).rejects.toThrow('PREVIEW_CANCELLED')
  const cancelEvent = await cancelArrival
  expect(cancels).toEqual(['terminal'])
  expect(cancelEvent.data.cancel).toBe(terminalIds[0])
  await scope
  direct.port2.close()
})
