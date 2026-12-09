import { afterEach, expect, test, vi } from 'vitest'
import { PreparationChannel, type PreparationMethod } from './preparation-channel'
import { preparationProtocol } from '../../../design-desktop/src/preparation-methods-v1'

type Assert<T extends true> = T
type Includes<U, T> = [T] extends [U] ? true : false
type _admitsPose = Assert<Includes<PreparationMethod, 'interaction_pose_damage'>>
type _rejectsUnknown = Assert<Includes<PreparationMethod, 'not-a-method'> extends false ? true : false>

const close: (() => void)[] = []
afterEach(() => close.splice(0).forEach(fn => fn()))
function fixture() {
  const pair = new MessageChannel(), client = new PreparationChannel(pair.port1)
  close.push(() => { client.close(); pair.port2.close() })
  return { client, server: pair.port2 }
}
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
  const first = new AbortController(), second = new AbortController()
  const old = client.request('canvas', 'compile_gpu_packet', ['old'], first.signal)
  const rejectedOld = expect(old).rejects.toThrow('PREVIEW_CANCELLED')
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(received.map(x => x.args[0])).toEqual(['old'])
  first.abort(); await rejectedOld
  const obsolete = client.request('canvas', 'compile_gpu_packet', ['obsolete'], second.signal)
  const rejectedObsolete = expect(obsolete).rejects.toThrow('PREVIEW_CANCELLED')
  second.abort(); await rejectedObsolete
  const latest = client.request('interaction', 'compile_gpu_packet', ['latest'])
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(received.map(x => x.args[0])).toEqual(['old'])
  server.postMessage({ id: received[0].id, value: new Uint8Array([1]) })
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(received.map(x => x.args[0])).toEqual(['old', 'latest'])
  server.postMessage({ id: received[1].id, value: new Uint8Array([2]) })
  expect((await latest).value).toEqual(new Uint8Array([2]))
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
  await expect(client.request('canvas', 'apply_document_patch_with_damage', ['patch', { wrong: true }])).rejects.toThrow('PATCH_GUARD_SCHEMA')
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
