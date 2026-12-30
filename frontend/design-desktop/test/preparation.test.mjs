import './fixtures/pinned-document-allowance.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { inflateSync } from 'node:zlib'
import { MessageChannel } from 'node:worker_threads'
import { MAX_PREPARATION_SESSIONS, NativePreparation, PreparationAdmission, registerNativePreparation, bindPosePreparationPort, bindCanvasPatchPort, bindCanvasCompilePort, poseReplyTransfers } from '../src/preparation.mjs'
import { createHostPoster } from '../src/preparation-post.mjs'
import { DOCUMENT_BYTE_LIMIT } from '../src/document-capacity.mjs'

test('host admits the shared interaction pose query without admitting unknown methods or private snapshots', async () => {
 const messages=[]
 const owner=Object.assign(Object.create(NativePreparation.prototype),{
  pending:new Map(),sequence:0,closed:false,admission:new PreparationAdmission(),reservations:new Set(),diagnostics:{enabled:false},
  worker:{postMessage:message=>messages.push(message)}
 })
 const pose=owner.request({lane:'interaction',method:'interaction_pose_damage',args:['{"n":[1,0,0,1,2,3]}']})
 assert.equal(messages[0].method,'interaction_pose_damage')
 assert.equal(messages[0].lane,'interaction')
 assert.equal(owner.sequence,1)
 const pending=owner.pending.get(1)
 clearTimeout(pending.timer);owner.pending.delete(1);owner.release(pending.release);pending.resolve({id:1,value:'{"full":false}'})
 assert.equal((await pose).value,'{"full":false}')
 await assert.rejects(owner.request({lane:'interaction',method:'not-a-method',args:[]}),/Invalid native preparation request/)
 await assert.rejects(owner.request({lane:'untrusted-lane',method:'interaction_pose_damage',args:['{}']}),/Invalid native preparation request/)
 await assert.rejects(owner.request({lane:'canvas',method:'load_source_snapshot',args:[{}]}),/Invalid native preparation request/)
 assert.equal(messages.length,1)
 assert.equal(owner.sequence,1)
 assert.equal(owner.pending.size,0)
 assert.equal(owner.reservations.size,0)
})

test('native transport admits negotiated derivation methods without weakening the method allowlist', async () => {
 const messages=[]
 // Exercise the real request validator and queue bookkeeping without spawning
 // a child. Application errors stay ordinary replies; IPC failure is separate.
 const owner=Object.assign(Object.create(NativePreparation.prototype),{
  pending:new Map(),sequence:0,closed:false,admission:new PreparationAdmission(),reservations:new Set(),diagnostics:{enabled:false},
  worker:{postMessage:message=>messages.push(message)}
 })
 const finish=(id,reply)=>{
  const pending=owner.pending.get(id)
  clearTimeout(pending.timer);owner.pending.delete(id);owner.release(pending.release);pending.resolve(reply)
 }
 const capability=owner.request({lane:'canvas',method:'preparation_capabilities_v1',args:[]})
 assert.equal(messages[0].method,'preparation_capabilities_v1')
 finish(1,{id:1,error:'Unknown preparation method'})
 assert.equal((await capability).error,'Unknown preparation method')
 assert.equal(owner.closed,false)
 const request={operationId:1,baseReceipt:{protocol:1},target:'interaction',expectedTarget:null,delta:[]}
 const derive=owner.request({lane:'interaction',method:'derive_document_v1',args:[request]})
 assert.deepEqual(messages[1].args,[request])
 const receipt={protocol:1,nonce:'opaque'}
 finish(2,{id:2,value:null,stateReceipt:receipt,documentFork:true})
 assert.deepEqual(await derive,{id:2,value:null,stateReceipt:receipt,documentFork:true})
 await assert.rejects(owner.request({lane:'interaction',method:'arbitrary_method',args:[]}),/Invalid native preparation request/)
 assert.equal(owner.pending.size,0)
})

test('source file descriptors enter preparation only through a private host request',async()=>{
 const messages=[]
 const owner=Object.assign(Object.create(NativePreparation.prototype),{pending:new Map(),sequence:0,closed:false,
  admission:new PreparationAdmission(),reservations:new Set(),diagnostics:{enabled:false},worker:{postMessage:message=>messages.push(message)}})
 const descriptor={path:'/owned/cache/canvas-native-0.scene',store:{generation:'source:1:0',documentId:'source',bytes:600*1024**2,nodes:124447,footerHash:Array(32).fill(42)},documentId:'source',pageId:'page',stageId:'stage',nodes:124447}
 await assert.rejects(owner.request({lane:'canvas',method:'load_source_snapshot',args:[descriptor]}),/Invalid native preparation request/)
 assert.equal(messages.length,0)
 const pending=owner.loadSourceSnapshot(descriptor)
 assert.equal(messages[0].method,'load_source_snapshot');assert.deepEqual(messages[0].args,[descriptor])
 assert.equal(owner.pending.get(1).timer,undefined)
 const job=owner.pending.get(1);clearTimeout(job.timer);owner.pending.delete(1);owner.release(job.release);job.resolve({id:1,stateReceipt:{nonce:'owned'}})
 assert.deepEqual(await pending,{id:1,stateReceipt:{nonce:'owned'}})
 const compile=owner.request({lane:'canvas',method:'compile_gpu_packet',args:['{}']})
 const compilation=owner.pending.get(2);assert.equal(compilation.timer,undefined)
 owner.pending.delete(2);owner.release(compilation.release);compilation.resolve({id:2,value:'packet'});await compile
 const ordinary=owner.request({lane:'canvas',method:'load_document',args:['{}']})
 const loaded=owner.pending.get(3);assert.notEqual(loaded.timer,undefined);clearTimeout(loaded.timer)
 owner.pending.delete(3);owner.release(loaded.release);loaded.resolve({id:3,value:null});await ordinary
 assert.equal(owner.sourceLanes.has('canvas'),false)
 await assert.rejects(owner.request({lane:'canvas',method:'load_source_snapshot',args:[descriptor]}),/Invalid/)
})

test('local document codec roundtrips UTF-8 and rejects oversized/invalid input without poisoning later jobs',async()=>{
 const codec=new NativePreparation(undefined,undefined,true)
 const call=(method,value)=>codec.request({lane:'canvas',method,args:[value]})
 try{
  const document={id:'d',name:'中文 😀',text:'\n"\\',values:[-0,1e-20],nodes:{}}
  const encoded=(await call('serialize',document)).value
  assert.equal(encoded,JSON.stringify(document))
  assert.deepEqual((await call('parse',encoded)).value,JSON.parse(JSON.stringify(document)))
  assert.ok((await call('parse','{')).error)
  assert.match((await call('serialize','\u0000'.repeat(Math.ceil(DOCUMENT_BYTE_LIMIT / 6)))).error,/working-memory/)
  assert.deepEqual((await call('parse','{"name":"still usable"}')).value,{name:'still usable'})
 }finally{await codec.close()}
})

test('large incremental codec receipts carry compact exact JSON', async () => {
 const codec = new NativePreparation(undefined, undefined, true)
 const document = { name: '画板😀', data: '带引号"\ud800'.repeat(160_000), nodes: {} }
 const receipt = { owner: 'fixture', base: 0, sequence: 1, install: true,
  fieldOrder: Object.keys(document), nodeOrder: [], fields: Object.entries(document).filter(([key]) => key !== 'nodes'), nodes: [] }
 try {
  const reply = await codec.request({ lane: 'canvas', method: 'serialize_delta', args: [receipt] })
  assert.equal(reply.error, undefined)
  assert.equal(reply.value.json, undefined)
  assert.ok(reply.value.documentDeflate instanceof Uint8Array)
  assert.equal(inflateSync(reply.value.documentDeflate).toString('utf8'), JSON.stringify(document))
  assert.equal(reply.value.owner, 'fixture')
  assert.equal(reply.value.sequence, 1)
 } finally {
  await codec.close()
 }
})

test('native document IPC validates the sender and retires codec workers on navigation',async()=>{
 const handlers=new Map(),sender=Object.assign(new EventEmitter(),{id:11})
 const event={sender,allowed:true}
 const stop=registerNativePreparation({handle:(name,fn)=>handlers.set(name,fn)},
  {resourcesRoot:'/unused-in-codec-test',assertSender:e=>{if(!e.allowed)throw Error('Foreign sender')}})
 try{
  await assert.rejects(handlers.get('native-document:encode')({...event,allowed:false},{}),/Foreign sender/)
  assert.equal(await handlers.get('native-document:encode')(event,{name:'owned'}),'{"name":"owned"}')
  sender.emit('did-start-navigation',{},'design-app://index.html',false,true)
  assert.deepEqual(await handlers.get('native-document:decode')(event,'{"name":"new session"}'),{name:'new session'})
  sender.emit('destroyed')
 }finally{await stop()}
})


for (const stage of ['host', 'codec', 'utility']) {
  test(`#8080 ${stage} can release document inputs before the native reply`, () => {
    const probe = fileURLToPath(new URL('./fixtures/preparation-lifetime.mjs', import.meta.url))
    execFileSync(process.execPath, ['--expose-gc', probe, stage], { timeout: 20000, stdio: 'pipe' })
  })
}

test('host admission rejects before posting a clone and releases exactly once after replies or send failure',async()=>{
 const admission=new PreparationAdmission(170),messages=[]
 const owner=Object.assign(Object.create(NativePreparation.prototype),{
  pending:new Map(),sequence:0,closed:false,admission,reservations:new Set(),diagnostics:{enabled:false},
  worker:{postMessage:message=>messages.push(message)}
 })
 const call=()=>owner.request({lane:'canvas',method:'serialize',args:['x'.repeat(50)]})
 const first=call();assert.equal(messages.length,1);assert.equal(admission.bytes,Buffer.byteLength(JSON.stringify(messages[0])))
 await assert.rejects(call(),/budget exceeded/);assert.equal(messages.length,1)
 const pending=owner.pending.get(1);clearTimeout(pending.timer);owner.pending.delete(1)
 owner.release(pending.release);owner.release(pending.release);pending.resolve({value:'ok'})
 await first;assert.equal(admission.bytes,0)
 owner.worker.postMessage=()=>{throw Error('clone failed')}
 await assert.rejects(call(),/clone failed/);assert.equal(admission.bytes,0);assert.equal(owner.reservations.size,0)
})

test('host admission is shared across sessions and cancellation retains clones until worker exit',async()=>{
 const admission=new PreparationAdmission(170)
 const codec=new NativePreparation(undefined,undefined,true,admission)
 const second=new NativePreparation(undefined,undefined,true,admission)
 try{
  const first=codec.request({lane:'canvas',method:'serialize',args:['x'.repeat(50)]})
  const rejected=assert.rejects(first,/closed/)
  const exited=codec.close()
  assert.ok(admission.bytes>0)
  await assert.rejects(second.request({lane:'canvas',method:'serialize',args:['x'.repeat(50)]}),/budget exceeded/)
  await rejected;await exited;assert.equal(admission.bytes,0)
  assert.equal((await second.request({lane:'canvas',method:'serialize',args:['usable']})).value,'"usable"')
  assert.equal(admission.bytes,0)
 }finally{await codec.close();await second.close()}
})

test('pose transport binds one native interaction owner and retains the physical cancellation fence',async()=>{
 const port=new EventEmitter(),sent=[],transfers=[],jobs=[],cancels=[]
 let resolve,valid=true,retired=0
 Object.assign(port,{start(){},close(){this.emit('close')},postMessage(value,transfer){if(transfer?.some(item=>item instanceof ArrayBuffer))throw new TypeError('Port at index 0 is not a valid port');sent.push(structuredClone(value));transfers.push(transfer||[])}})
 const worker={request(request){jobs.push(request);return new Promise(done=>{resolve=done})},cancel:id=>cancels.push(id)}
 bindPosePreparationPort(port,worker,()=>valid,()=>{retired++;valid=false})
 const send=data=>port.emit('message',{data})
 send({id:1,lane:'canvas',method:'compile_gpu_packet',args:['{}']});assert.match(sent.at(-1).error,/Invalid/)
 send({id:2,lane:'interaction',method:'load_document',args:['x']});assert.equal(jobs.length,0)
 const packet={id:3,lane:'interaction',method:'compile_gpu_packet',args:['{}',2],cancellable:true}
 send({...packet,args:['{}',1]});assert.match(sent.at(-1).error,/Invalid/)
 send({...packet,method:'apply_interaction_transforms'});assert.match(sent.at(-1).error,/Invalid/)
 assert.equal(jobs.length,0)
 send(packet);assert.deepEqual(jobs.at(-1).args,packet.args)
 send({...packet,id:4});assert.equal(jobs.length,1);send({cancel:2});send({cancel:3});assert.deepEqual(cancels,[3])
 const packetBytes=new Uint8Array([3,4]);resolve({value:packetBytes,unpackedPoseBytes:8*1024*1024,packedPoseSplit:1})
 await new Promise(done=>setImmediate(done));assert.equal(sent.at(-1).value[0],3)
 assert.equal(sent.at(-1).unpackedPoseBytes,8*1024*1024);assert.equal(sent.at(-1).packedPoseSplit,1)
 assert.deepEqual(transfers.at(-1),[]);assert.deepEqual(sent.at(-1).value,new Uint8Array([3,4]));assert.equal(packetBytes.byteLength,0)
 send(packet);assert.match(sent.at(-1).error,/Invalid/);assert.equal(jobs.length,1)
 const patch={id:5,lane:'interaction',method:'apply_document_patch_with_damage',args:['{"fields":{},"nodes":{}}']}
 send({...patch,lane:'canvas'});assert.match(sent.at(-1).error,/Invalid/)
 send({...patch,args:[patch.args[0],{expectedBaseReceipt:{}}]});assert.match(sent.at(-1).error,/Invalid/)
 send(patch);assert.equal(jobs.length,2);assert.equal(jobs.at(-1).method,patch.method)
 resolve({value:'paint damage'});await new Promise(done=>setImmediate(done));assert.equal(sent.at(-1).value,'paint damage');assert.deepEqual(transfers.at(-1),[])
 send({...packet,id:6,args:['{}']});port.close();assert.equal(retired,1)
 const count=sent.length;resolve({value:new Uint8Array([6])});await new Promise(done=>setImmediate(done));assert.equal(sent.length,count)
})

test('an event-target pose port moves an exact buffer and keeps a pooled subview', async () => {
  const { port1, port2 } = new MessageChannel()
  const port = new EventEmitter()
  const received = []
  port2.on('message', value => received.push(value))
  Object.assign(port, {
    addEventListener: port1.addEventListener.bind(port1),
    start() { port1.start() },
    close() { this.emit('close'); port1.close(); port2.close() },
    postMessage(value, transfer) { port1.postMessage(value, transfer) },
  })
  port1.on('message', data => port.emit('message', { data }))
  let resolve
  let requested
  const worker = {
    closed: false,
    request() { requested(); return new Promise(done => { resolve = done }) },
    cancel() {},
  }
  try {
    bindPosePreparationPort(port, worker, () => true, () => {})
    await new Promise(done => {
      const check = () => received.length > 0 ? done() : setImmediate(check)
      check()
    })
    assert.equal(received.shift().terminalReady, true)
    const send = async (data, value) => {
      const untilRequested = new Promise(done => { requested = done })
      port2.postMessage(data)
      await untilRequested
      resolve({ value, compileStats: { compilations: 1 } })
      await new Promise(done => {
        const check = () => received.length > 0 ? done() : setImmediate(check)
        check()
      })
      return received.shift()
    }
    const packet = new Uint8Array(256 * 1024)
    packet[0] = 9
    packet[packet.length - 1] = 8
    const owned = packet.buffer
    const reply = await send({ id: 1, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] }, packet)
    assert.equal(reply.value[0], 9)
    assert.equal(reply.value[reply.value.byteLength - 1], 8)
    assert.equal(reply.value.byteLength, 256 * 1024)
    assert.equal(reply.compileStats.compilations, 1)
    assert.equal(owned.byteLength, 0)
    const slab = new Uint8Array(128)
    slab[10] = 3
    const view = slab.subarray(8, 12)
    const copied = await send({ id: 2, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] }, view)
    assert.deepEqual([...copied.value], [0, 0, 3, 0])
    assert.equal(copied.value.byteOffset, 0)
    assert.equal(copied.value.buffer.byteLength, 4)
    assert.equal(slab.buffer.byteLength, 128)
    assert.equal(slab[10], 3)
    const pool = Buffer.alloc(32, 17)
    const pooled = await send({ id: 3, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] }, pool.subarray(5, 8))
    assert.deepEqual(pooled.value, new Uint8Array([17, 17, 17]))
    assert.equal(pooled.value.buffer.byteLength, 3)
    assert.equal(pool.buffer.byteLength, 32)
    const floats = new Float32Array([0, 1.25, -2.5, 0])
    const floatReply = await send({ id: 4, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] }, floats.subarray(1, 3))
    assert.deepEqual(floatReply.value, new Float32Array([1.25, -2.5]))
    assert.equal(floatReply.value.buffer.byteLength, 8)
    assert.equal(floats.buffer.byteLength, 16)
    const text = await send({ id: 5, lane: 'interaction', method: 'apply_document_patch_with_damage', args: ['{"fields":{},"nodes":{}}'] }, 'paint damage')
    assert.equal(text.value, 'paint damage')
    const exactBuffer = Buffer.allocUnsafeSlow(8)
    exactBuffer.set([1, 2, 3, 4, 5, 6, 7, 8])
    const bufferReply = await send({ id: 6, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] }, exactBuffer)
    assert.deepEqual(bufferReply.value, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
    assert.equal(exactBuffer.byteLength, 0)
    const exactFloats = new Float32Array([1.5, -3])
    const exactFloatReply = await send({ id: 7, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] }, exactFloats)
    assert.deepEqual(exactFloatReply.value, new Float32Array([1.5, -3]))
    assert.equal(exactFloats.byteLength, 0)
  } finally { port.close() }
})

test('a desktop pose port delivers an exact buffer when ArrayBuffer transfer is rejected', async () => {
  const port = new EventEmitter()
  const sent = []
  let retired = 0
  Object.assign(port, {
    start() {},
    close() { this.emit('close') },
    postMessage(value, transfer) {
      if (transfer?.some(item => item instanceof ArrayBuffer)) throw new TypeError('Port at index 0 is not a valid port')
      sent.push(structuredClone(value))
    },
  })
  let resolve
  const worker = { closed: false, request() { return new Promise(done => { resolve = done }) }, cancel() {} }
  bindPosePreparationPort(port, worker, () => true, () => { retired++ })
  const packet = new Uint8Array(256 * 1024)
  packet[0] = 9
  packet[packet.length - 1] = 8
  port.emit('message', { data: { id: 1, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] } })
  resolve({ value: packet, compileStats: { compilations: 1 } })
  await new Promise(done => setImmediate(done))
  assert.equal(retired, 0)
  assert.equal(sent.some(message => message.fatal), false)
  const reply = sent.at(-1)
  assert.equal(reply.value[0], 9)
  assert.equal(reply.value[reply.value.byteLength - 1], 8)
  assert.equal(reply.value.byteLength, 256 * 1024)
  assert.equal(reply.compileStats.compilations, 1)
  assert.equal(packet.byteLength, 0)
  assert.notEqual(reply.value.buffer, packet.buffer)
})

test('a rejecting port pays one transfer throw and still sends exact pooled bytes', async () => {
  const port = new EventEmitter()
  const sent = []
  const thrown = []
  let attempts = 0
  Object.assign(port, {
    start() {},
    close() { this.emit('close') },
    postMessage(value, transfer) {
      if (transfer?.some(item => item instanceof ArrayBuffer)) {
        attempts++
        thrown.push(transfer[0].byteLength)
        throw new TypeError('Port at index 0 is not a valid port')
      }
      sent.push(structuredClone(value))
    },
  })
  let resolve
  const worker = { closed: false, request() { return new Promise(done => { resolve = done }) }, cancel() {} }
  let retired = 0
  bindPosePreparationPort(port, worker, () => true, () => { retired++ })
  const pool = new Uint8Array(64).fill(7)
  for (const id of [1, 2]) {
    port.emit('message', { data: { id, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] } })
    resolve({ value: pool.subarray(4, 12), compileStats: { compilations: 1 } })
    await new Promise(done => setImmediate(done))
  }
  assert.equal(retired, 0)
  assert.equal(attempts, 1)
  assert.deepEqual(thrown, [1])
  assert.deepEqual(sent.at(-1).value, new Uint8Array([7, 7, 7, 7, 7, 7, 7, 7]))
  assert.equal(sent.at(-1).value.byteOffset, 0)
  assert.equal(sent.at(-1).value.buffer.byteLength, 8)
  assert.equal(pool.byteLength, 64)
  assert.equal(pool[4], 7)
})

test('pose packet buffers move across a message port without a second byte copy', async () => {
  const { port1, port2 } = new MessageChannel()
  const received = new Promise(resolve => port2.once('message', resolve))
  const value = new Uint8Array([9, 8, 7, 6, 5, 4])
  const reply = { id: 7, value }
  port1.postMessage({ ...reply, id: reply.id }, poseReplyTransfers(reply))
  const message = await received
  assert.deepEqual([...message.value], [9, 8, 7, 6, 5, 4])
  assert.equal(value.byteLength, 0)
  const exact = Buffer.allocUnsafeSlow(4)
  exact.set([1, 2, 3, 4])
  assert.deepEqual(poseReplyTransfers({ value: exact }), [exact.buffer])
  assert.deepEqual(poseReplyTransfers({ value: Buffer.allocUnsafe(64).subarray(8, 16) }), [])
  assert.deepEqual(poseReplyTransfers({ value: 'paint damage' }), [])
  port1.close(); port2.close()
})

test('chunked preparation request encoding matches JSON.stringify across >4 MiB strings and surrogate boundaries', async () => {
  const { encodePreparationRequest, DocumentFrameAssembler, documentFrames } = await import('../src/document-transport.mjs')
  const { assertDocumentSerialization } = await import('../src/document-capacity.mjs')
  // Exercise a pair straddling the slice boundary, a lone surrogate and JSON escaping.
  const block = 'a'.repeat(65535) + '😀"\\\n\ud800'
  const payload = block.repeat(70)
  for (const input of [payload, JSON.stringify({ id: 'big', payload })]) {
    assert.ok(input.length > 4 * 1024 * 1024)
    const request = { id: 1, lane: 'canvas', method: 'load_document', args: [input] }
    const expected = Buffer.from(JSON.stringify(request))
    const bytes = encodePreparationRequest(request, assertDocumentSerialization(request))
    assert.ok(bytes.equals(expected))
    const assembler = new DocumentFrameAssembler(expected.length)
    let assembled
    for (const line of documentFrames(bytes, String(request.id), 2 * 1024 * 1024)) {
      assert.equal(assembled, undefined)
      assembled = assembler.accept(line.subarray(0, -1))
    }
    assert.ok(assembled?.equals(expected))
  }
})

test('canvas patch port admits only single-flight monotonic canvas patch calls and rejects disallowed lanes, methods or options', async () => {
  const { port1, port2 } = new MessageChannel()
  const received = []
  port2.on('message', message => received.push(message))
  port2.start()
  const nextMessage = () => new Promise(resolve => {
    const poll = () => (received.length > 0 ? resolve(received.shift()) : setImmediate(poll))
    poll()
  })
  let resolveJob
  let requestedCount = 0
  let onRequested
  const worker = {
    closed: false,
    request() {
      requestedCount++
      if (!onRequested) return Promise.resolve({ value: 'unexpected' })
      onRequested()
      return new Promise(resolve => { resolveJob = resolve })
    },
  }
  try {
    bindCanvasPatchPort(port1, worker, () => true, () => {})
    assert.deepEqual(await nextMessage(), { canvasPatchReady: true })

    const receipt = { protocol: 1, sessionGeneration: 'host-1', canvasOwner: 'host-1',
      lane: 'canvas', documentIncarnation: '1', synchronizedRevision: '2', resourceEpoch: '2', nonce: '2' }
    // Reject disallowed lane, method, extra keys in options, non-string patch, and extra args.
    for (const invalid of [
      { id: 1, lane: 'interaction', method: 'apply_document_patch_with_damage', args: ['{}'] },
      { id: 1, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'] },
      { id: 1, lane: 'canvas', method: 'load_document', args: ['{}'] },
      { id: 1, lane: 'canvas', method: 'apply_document_patch_with_damage', args: [123] },
      { id: 1, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}', { unknownKey: true }] },
      { id: 1, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}', { bitmapRotation: 'yes' }] },
      { id: 1, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}', { analyticDisplayDamage: 0 }] },
      { id: 1, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}', {}, 'extra'] },
      ...[
        {}, { bitmapRotation: false }, { bitmapRotation: true, analyticDisplayDamage: 1 },
        ...[1e308, 64.1, 0.49, NaN].map(analyticDisplayDamage => ({ analyticDisplayDamage })),
        ...[null, 'r1', {}, { ...receipt, protocol: 2 }, { ...receipt, nonce: 2 }, { ...receipt, nonce: '' },
          { ...receipt, lane: 'interaction' }, { ...receipt, extra: 'unexpected' },
          { ...receipt, sessionGeneration: 's'.repeat(8193) }].map(expectedBaseReceipt => ({ expectedBaseReceipt })),
      ].map(options => ({ id: 1, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}', options] })),
    ]) {
      port2.postMessage(invalid)
      const reply = await nextMessage()
      assert.match(reply.error, /Invalid canvas patch preparation request/)
    }
    assert.equal(requestedCount, 0)

    // Admit valid single-flight canvas patch with valid options and reject concurrent or non-monotonic IDs.
    const started = new Promise(resolve => { onRequested = resolve })
    port2.postMessage({
      id: 2, lane: 'canvas', method: 'apply_document_patch_with_damage',
      args: ['{"fields":{},"nodes":{}}', { expectedBaseReceipt: receipt, analyticDisplayDamage: 1 }],
    })
    await started
    port2.postMessage({ id: 3, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}'] })
    const concurrentReply = await nextMessage()
    assert.equal(concurrentReply.id, 3)
    assert.match(concurrentReply.error, /Invalid canvas patch preparation request/)

    resolveJob({ value: '{"full":false,"rects":[[0,0,10,10]]}' })
    const okReply = await nextMessage()
    assert.equal(okReply.id, 2)
    assert.equal(okReply.value, '{"full":false,"rects":[[0,0,10,10]]}')
    assert.equal(requestedCount, 1)

    // Reject non-monotonic ID <= last (2).
    port2.postMessage({ id: 2, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}'] })
    const nonMonotonic = await nextMessage()
    assert.match(nonMonotonic.error, /Invalid canvas patch preparation request/)
    assert.equal(requestedCount, 1)

    for (const options of [{ analyticDisplayDamage: 0.5 }, { analyticDisplayDamage: 64 }, { bitmapRotation: true, expectedBaseReceipt: receipt }]) {
      const started = new Promise(resolve => { onRequested = resolve })
      const id = requestedCount + 3
      port2.postMessage({ id, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}', options] })
      await started
      resolveJob({ value: 'ok' })
      assert.deepEqual(await nextMessage(), { id, value: 'ok' })
    }
  } finally {
    port1.close()
    port2.close()
  }
})

test('canvas compile port admits only single-flight monotonic canvas compile_gpu_packet calls with cancellation and zero-copy transfer', async () => {
  const { port1, port2 } = new MessageChannel()
  const received = []
  port2.on('message', message => received.push(message))
  port2.start()
  const nextMessage = () => new Promise(resolve => {
    const poll = () => (received.length > 0 ? resolve(received.shift()) : setImmediate(poll))
    poll()
  })
  let resolveJob
  let requestedCount = 0
  const cancels = []
  let onRequested
  const worker = {
    closed: false,
    request() {
      requestedCount++
      onRequested?.()
      return new Promise(resolve => { resolveJob = resolve })
    },
    cancel(id) { cancels.push(id) },
  }
  try {
    bindCanvasCompilePort(port1, worker, () => true, () => {})
    assert.deepEqual(await nextMessage(), { canvasCompileReady: true })

    for (const invalid of [
      { id: 1, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] },
      { id: 1, lane: 'canvas', method: 'apply_document_patch_with_damage', args: ['{}'] },
      { id: 1, lane: 'canvas', method: 'load_document', args: ['{}'] },
      { id: 1, lane: 'canvas', method: 'compile_gpu_packet', args: [123] },
      { id: 1, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}', 1] },
      { id: 1, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}', 2, 'extra'] },
    ]) {
      port2.postMessage(invalid)
      const reply = await nextMessage()
      assert.match(reply.error, /Invalid canvas compile preparation request/)
    }
    assert.equal(requestedCount, 0)

    const started = new Promise(resolve => { onRequested = resolve })
    port2.postMessage({ id: 2, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}', 3], cancellable: true })
    await started
    port2.postMessage({ cancel: 2 })
    port2.postMessage({ id: 3, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'] })
    const concurrentReply = await nextMessage()
    assert.equal(concurrentReply.id, 3)
    assert.match(concurrentReply.error, /Invalid canvas compile preparation request/)

    const packet = new Uint8Array([0x46, 0x47, 0x53, 0x43])
    const buf = packet.buffer
    resolveJob({ value: packet })
    const okReply = await nextMessage()
    assert.equal(okReply.id, 2)
    assert.equal(buf.byteLength, 0)
    assert.deepEqual([...okReply.value], [0x46, 0x47, 0x53, 0x43])
    assert.deepEqual(cancels, [2])
    assert.equal(requestedCount, 1)
  } finally {
    port1.close()
    port2.close()
  }
})

test('preparation utilityPort poster moves ArrayBuffers zero-copy when supported and detaches cloned slabs otherwise', () => {
  const movedCalls = []
  const movablePort = {
    postMessage(message, transfers) {
      movedCalls.push({ message, hasTransfers: Array.isArray(transfers) && transfers.length > 0 })
      if (Array.isArray(transfers)) {
        for (const buf of transfers) buf.transfer(0)
      }
    },
  }
  const postMovable = createHostPoster(null, movablePort)
  const payload1 = new Uint8Array([1, 2, 3, 4])
  postMovable({ id: 1, reply: { value: payload1 } }, [payload1.buffer])
  assert.equal(payload1.buffer.byteLength, 0)
  assert.equal(movedCalls.length, 2) // 1-byte probe + zero-copy payload
  assert.equal(movedCalls[1].hasTransfers, true)

  const cloneOnlyCalls = []
  const cloneOnlyPort = {
    postMessage(message, transfers) {
      if (Array.isArray(transfers) && transfers.length > 0) {
        throw new TypeError('Invalid value for transfer')
      }
      cloneOnlyCalls.push(message)
    },
  }
  const postCloneOnly = createHostPoster(null, cloneOnlyPort)
  const payload2 = new Uint8Array(64)
  const payload3 = new Uint8Array(64)
  postCloneOnly({ id: 2, reply: { value: payload2 } }, [payload2.buffer])
  postCloneOnly({ id: 3, reply: { value: payload3 } }, [payload3.buffer])
  // Source slabs are detached synchronously after posting even when cloned.
  assert.equal(payload2.buffer.byteLength, 0)
  assert.equal(payload3.buffer.byteLength, 0)
  assert.equal(cloneOnlyCalls.length, 2)
})

test('registerNativePreparation admits prototype multi-surface sessions beyond 4 and enforces the bounded host ceiling (#6542)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const dir = mkdtempSync(path.join(tmpdir(), 'prep-sessions-6542-'))
  mkdirSync(path.join(dir, 'bin'), { recursive: true })
  mkdirSync(path.join(dir, 'fonts'), { recursive: true })
  const binName = `design-prepare${process.platform === 'win32' ? '.exe' : ''}`
  const binPath = path.join(dir, 'bin', binName)
  writeFileSync(binPath, '#!/usr/bin/env node\nprocess.stdin.resume()\n')
  chmodSync(binPath, 0o755)
  writeFileSync(path.join(dir, 'fonts', 'NotoSansSC.ttf'), '')
  assert.ok(MAX_PREPARATION_SESSIONS >= 8, `expected default host cap >= 8, got ${MAX_PREPARATION_SESSIONS}`)

  const handlers = new Map()
  const sender = Object.assign(new EventEmitter(), { id: 77 })
  const event = { sender, allowed: true }
  const stop = registerNativePreparation(
    { handle: (name, fn) => handlers.set(name, fn) },
    { resourcesRoot: dir, assertSender: e => { if (!e.allowed) throw Error('Foreign sender') }, maxSessions: 6 },
  )
  try {
    const open = handlers.get('native-preparation:open')
    const close = handlers.get('native-preparation:close')
    // Main canvas + prototype screen + fixed layer + sticky layer + overlay + nested overlay (6 sessions > old cap of 4).
    const ids = []
    for (let i = 0; i < 6; i++) ids.push(await open(event))
    assert.equal(new Set(ids).size, 6)
    await assert.rejects(async () => open(event), /Native preparation session limit exceeded/)
    await close(event, ids.pop())
    const replacement = await open(event)
    assert.equal(typeof replacement, 'string')
    ids.push(replacement)
    await assert.rejects(async () => open(event), /Native preparation session limit exceeded/)
    for (const id of ids) await close(event, id)
  } finally {
    await stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
