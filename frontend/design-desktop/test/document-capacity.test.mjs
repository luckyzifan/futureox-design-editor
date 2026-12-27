import './fixtures/pinned-document-allowance.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { useFileBackedSource, selectDocumentMemoryBytes, DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES, documentChildEnvironment, macosAvailableMemoryBytes, sampleMacosAvailableMemory } from '../src/document-capacity.mjs'
import { documentFromString } from '../src/security.mjs'
import { documentFrames, documentWrites, DocumentFrameAssembler, DOCUMENT_CHUNK_BYTES } from '../src/document-transport.mjs'
const MIB=1024*1024
test('macOS counts reclaimable inactive memory without double-counting other queues',()=>{
 const sample='Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\nPages inactive: 200.\nPages speculative: 75.\nPages occupied by compressor: 999999.\n'
 assert.equal(macosAvailableMemoryBytes(sample),300*16384)
 assert.equal(macosAvailableMemoryBytes(sample.replace('16384','4096')),300*4096)
 assert.equal(macosAvailableMemoryBytes(sample.replace('200.','18446744073709551615.')),undefined)
 assert.equal(macosAvailableMemoryBytes(sample.replace('Pages inactive:','absent:')),undefined)
 assert.equal(macosAvailableMemoryBytes(sample.replace('16384','5000')),undefined)
 assert.equal(macosAvailableMemoryBytes('unavailable'),undefined)
})
test('async macOS sampler keeps free+inactive accounting and declines unavailable/timeout/invalid samples',async()=>{
 const sample='Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\nPages inactive: 200.\nPages speculative: 75.\nPages purgeable: 9.\nPages occupied by compressor: 999999.\n'
 // Identical accounting to the former synchronous spawn and capacity.rs:
 // speculative/purgeable stay excluded, so async sampling never widens admission.
 assert.equal(await sampleMacosAvailableMemory(async()=>sample),300*16384)
 assert.equal(await sampleMacosAvailableMemory(async()=>{throw Object.assign(new Error('spawn vm_stat ENOENT'),{code:'ENOENT'})}),undefined)
 assert.equal(await sampleMacosAvailableMemory(async()=>{throw Object.assign(new Error('vm_stat timed out'),{killed:true,signal:'SIGTERM'})}),undefined)
 assert.equal(await sampleMacosAvailableMemory(async()=>'unavailable'),undefined)
 // The real fixed utility is bounded (1 s / 16 KiB); a parseable sample is a
 // positive safe integer, and an unavailable/timed-out utility declines.
 if(process.platform==='darwin'){
  const available=await sampleMacosAvailableMemory()
  assert.ok(available===undefined||(Number.isSafeInteger(available)&&available>0))
 }
})
test('ordinary stream writes borrow the whole payload instead of copying it to add a newline',()=>{
 for(const length of [0,1,4096,MIB]){
  const bytes=Buffer.alloc(length,42)
  const writes=documentWrites(bytes,'ordinary',MIB)
  assert.equal(writes.next().value,bytes)
  assert.deepEqual(writes.next().value,Buffer.from('\n'))
  assert.equal(writes.next().done,true)
 }
})
test('stream writes keep multipart wire bytes and sequence unchanged beyond the frame boundary',()=>{
 const bytes=Buffer.alloc(MIB+19,42)
 assert.deepEqual([...documentWrites(bytes,'chunked',MIB)],[...documentFrames(bytes,'chunked',MIB)])
})
test('startup capacity reflects available memory and cgroup constraints, not a document business quota',()=>{
 assert.equal(selectDocumentMemoryBytes({total:16*1024*MIB,available:3*1024*MIB}),2048*MIB)
 assert.equal(selectDocumentMemoryBytes({total:16*1024*MIB,available:2560*MIB}),1536*MIB)
 assert.equal(selectDocumentMemoryBytes({total:16*1024*MIB,available:8*1024*MIB}),4096*MIB)
 assert.equal(selectDocumentMemoryBytes({total:16*1024*MIB,available:8*1024*MIB,configured:String(3072*MIB)}),3072*MIB)
 assert.equal(selectDocumentMemoryBytes({total:16*1024*MIB,available:3*1024*MIB,constrained:1024*MIB}),512*MIB)
 assert.throws(()=>selectDocumentMemoryBytes({total:16*1024*MIB,available:8*1024*MIB,configured:String(4096*MIB+1)}))
 assert.equal(selectDocumentMemoryBytes({}),512*MIB)
 assert.throws(()=>selectDocumentMemoryBytes({total:1024*MIB,available:512*MIB,configured:String(512*MIB)}))
 assert.throws(()=>selectDocumentMemoryBytes({configured:'Infinity'}))
})
test('the desktop parser accepts a valid document above the former 32 MiB product cap',()=>{
 assert.ok(DOCUMENT_BYTE_LIMIT>33*MIB,'test requires at least 528 MiB admitted working memory')
 const text=JSON.stringify({payload:'x'.repeat(33*MIB)})
 assert.equal(documentFromString(text).payload.length,33*MIB)
})
test('multipart wire chunks roundtrip beyond an independent frame boundary, including split UTF-8',()=>{
 const bytes=Buffer.from('雪\\"'.repeat(300000))
 const frames=[...documentFrames(bytes,'document-one',MIB)]
 assert.ok(frames.length>1)
 const assembler=new DocumentFrameAssembler(bytes.length)
 let result
 for(const frame of frames){assert.ok(frame.length<2*MIB);result=assembler.accept(frame)}
 assert.deepEqual(result,bytes)
 assert.equal(assembler.active,undefined)
})
test('oversized totals, reordered/replayed chunks, interruption and noncanonical encodings fail before publication',()=>{
 const bytes=Buffer.alloc(DOCUMENT_CHUNK_BYTES+19,42)
 const frames=[...documentFrames(bytes,'one',MIB)]
 const assembler=new DocumentFrameAssembler(bytes.length)
 assert.throws(()=>new DocumentFrameAssembler(bytes.length-1).accept(frames[0]))
 assert.equal(assembler.accept(frames[0]),undefined)
 assert.throws(()=>assembler.accept(frames[0]))
 assert.equal(assembler.active,undefined)
 assert.equal(assembler.accept(frames[0]),undefined)
 assert.throws(()=>assembler.accept(Buffer.from('{"id":"interrupted"}')))
 assert.equal(assembler.active,undefined)
 assert.throws(()=>assembler.accept(frames[1]))
 const malformed=JSON.parse(frames[0]);malformed.desktopChunk.data='AAAA!'
 assert.throws(()=>new DocumentFrameAssembler(bytes.length).accept(Buffer.from(JSON.stringify(malformed))))
})

test('plain JSON preflight counts escaping/UTF-8 exactly and rejects oversize before serialization',async()=>{
 const {assertDocumentSerialization}=await import('../src/document-capacity.mjs')
 const shared={unicode:'雪𐐀\ud800\udc00\ud800\udfff\n\t\u0001\\"',number:-0}
 for(const value of [{a:shared,b:shared,omit:undefined},[null,undefined,false,NaN,1e30],{}]){
  const expected=Buffer.byteLength(JSON.stringify(value))
  assert.equal(assertDocumentSerialization(value,expected),expected)
  assert.throws(()=>assertDocumentSerialization(value,expected-1))
 }
 const cyclic={};cyclic.self=cyclic;assert.throws(()=>assertDocumentSerialization(cyclic))
})

test('documentChildEnvironment activates sonic-rs and mapped source snapshots by default while honoring host overrides',()=>{
 const defaults=documentChildEnvironment({})
 assert.equal(defaults.CORE_NATIVE_JSON_DECODER,'sonic')
 assert.equal(defaults.CORE_SOURCE_SNAPSHOT_FORMAT,'mapped')
 assert.equal(defaults.CORE_DOCUMENT_MEMORY_BYTES,String(DOCUMENT_MEMORY_BYTES))
 assert.equal(defaults.CORE_DOCUMENT_MEMORY_INHERITED,'1')

 const overridden=documentChildEnvironment({
  CORE_NATIVE_JSON_DECODER:'serde',
  CORE_SOURCE_SNAPSHOT_FORMAT:'legacy',
  CORE_DOCUMENT_MEMORY_BYTES:'1',
 })
 assert.equal(overridden.CORE_NATIVE_JSON_DECODER,'serde')
 assert.equal(overridden.CORE_SOURCE_SNAPSHOT_FORMAT,'legacy')
 assert.equal(overridden.CORE_DOCUMENT_MEMORY_BYTES,String(DOCUMENT_MEMORY_BYTES))
 assert.equal(overridden.CORE_DOCUMENT_MEMORY_INHERITED,'1')
})

test('jsonStringBytes handles 4096*k high surrogate pairs without 32-bit shift wraparound (#2664)', async () => {
  const { jsonStringBytes, assertDocumentSerialization } = await import('../src/document-capacity.mjs')
  for (const count of [4095, 4096, 4097, 8192, 16384]) {
    const emoji = '😀'.repeat(count)
    const expected = Buffer.byteLength(JSON.stringify(emoji), 'utf8')
    assert.equal(jsonStringBytes(emoji, 1e9), expected, `count=${count}`)
  }
  const largeDoc = JSON.stringify({ text: '😀'.repeat(4096), pad: 'a'.repeat(4 * 1024 * 1024) })
  const request = { id: 1, lane: 'canvas', method: 'load_document', args: [largeDoc] }
  const expectedWire = Buffer.byteLength(JSON.stringify(request), 'utf8')
  assert.equal(assertDocumentSerialization(request, expectedWire + 1024), expectedWire)
})

test('Sketch routes increasing input sizes to disk instead of refusing the file (#2900, #2904)', () => {
  const mib = 1024 ** 2
  assert.equal(useFileBackedSource('.sketch', 5 * mib, 512 * mib), false)
  for (const bytes of [118272240, 119392711, 239179555, 9 * 1024 ** 3, Number.MAX_SAFE_INTEGER]) {
    assert.equal(useFileBackedSource('.sketch', bytes, 512 * mib), true)
  }
  assert.equal(useFileBackedSource('.json', 512 * mib, 512 * mib), false)
  assert.equal(useFileBackedSource('.json', 513 * mib, 512 * mib), true)
  assert.equal(useFileBackedSource('.fd', 513 * mib, 512 * mib), false)
})

test('file-backed routing and serialization limits are invariant under case and reject malformed budgets', async () => {
  const { sanitizeChildEnvironment, assertDocumentSerialization, jsonStringBytes } = await import('../src/document-capacity.mjs')
  for (const ext of ['.SKETCH', '.JsOn']) assert.equal(useFileBackedSource(ext, 2048, 1024), true)
  for (const limit of [NaN, Infinity, -1, 1.2, '1024', null]) {
    assert.throws(() => jsonStringBytes('x', limit))
    assert.throws(() => assertDocumentSerialization({ a: 'x' }, limit))
  }
  assert.deepEqual(sanitizeChildEnvironment({ LD_AUDIT: 'x', OpenSSL_Conf: 'y', NODE_EXTRA_CA_CERTS: 'z', LANG: 'en' }), { LANG: 'en' })
})
