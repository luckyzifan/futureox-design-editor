import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { NativePreparation } from '../../src/preparation.mjs'
import { decodeFrameValue } from '../../../design-client/src/kernel/gpu/frame-wire.ts'
const bindings=process.env.DESIGN_WASM_BINDINGS
  ?pathToFileURL(process.env.DESIGN_WASM_BINDINGS+'/design_kernel.js')
  :new URL('../../../design-client/src/generated/design-kernel/design_kernel.js',import.meta.url)
const {default:initialize,VectorEngine,unpack_native_pose_packet}=await import(bindings)
const core=new URL('../../../../',import.meta.url)
const executable=process.platform==='win32'?'design-prepare.exe':'design-prepare'
const binary=process.env.DESIGN_PREPARE_BINARY||fileURLToPath(new URL(`design-studio/target/debug/${executable}`,core))
const fontPath=fileURLToPath(new URL('frontend/design-client/public/fonts/NotoSansSC.ttf',core))
const wasm=await readFile(process.env.DESIGN_WASM_BINDINGS
  ?process.env.DESIGN_WASM_BINDINGS+'/design_kernel_bg.wasm'
  :new URL('../../../design-client/public/kernel/design_kernel_bg.wasm',import.meta.url))
await initialize({module_or_path:await WebAssembly.compile(wasm)})

function comparableScene(bytes, lane) {
  assert.ok(bytes.byteLength>=24)
  assert.equal(Buffer.from(bytes.subarray(0,4)).toString('ascii'),'FGSC')
  const header=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  assert.equal(header.getUint32(4,true),1)
  const metadataEnd=24+header.getUint32(8,true)
  const geometryStart=Math.ceil(metadataEnd/4)*4
  const resourceStart=geometryStart+4*(header.getUint32(12,true)+header.getUint32(16,true))
  assert.equal(resourceStart+header.getUint32(20,true),bytes.length)
  const {frameSequence,resourceScope,nodeResources,scenePlan,...metadata}=decodeFrameValue(bytes.subarray(24,metadataEnd))
  assert.ok(Number.isSafeInteger(frameSequence)&&frameSequence>0)
  // The native adapter binds packet resources to its live session and lane.
  // The direct WASM reference has no transport owner.
  if(lane){
    const owner=JSON.parse(resourceScope)
    assert.equal(owner.protocol,1)
    assert.equal(owner.lane,lane)
  }else assert.equal(resourceScope,'')
  assert.deepEqual(metadata.roots,['r'])
  const resources=new Map()
  for(let cursor=resourceStart;cursor<bytes.length;){
    assert.ok(bytes.length-cursor>=9)
    const id=header.getUint32(cursor,true),kind=bytes[cursor+4],size=header.getUint32(cursor+5,true)
    cursor+=9
    assert.ok(size<=bytes.length-cursor&&!resources.has(id))
    resources.set(id,{kind,value:decodeFrameValue(bytes.subarray(cursor,cursor+size))})
    cursor+=size
  }
  const plan=resources.get(scenePlan)
  assert.equal(plan?.kind,3)
  assert.equal(resources.size,nodeResources.length+1)
  const nodes=nodeResources.map(([id,resourceId])=>{
    const entry=resources.get(resourceId)
    assert.equal(entry?.kind,2)
    const {node}=entry.value
    assert.equal(node.id,id)
    // Coverage hints hash a platform-sized Rust usize. All geometry bytes
    // and other scene fields must match between native64 and wasm32.
    for(const path of [node.fill,...node.strokes.map(stroke=>stroke.path)])
      if(path.area)delete path.area.fingerprint
    return node
  })
  return {metadata,nodes,plan:plan.value,geometry:bytes.slice(geometryStart,resourceStart)}
}

function nonUniformIccPngDataUri() {
  // Minimal valid ICC v2 RGB matrix+gamma (gamma = 563/256 ≈ 2.19921875, AdobeRGB-like D50-adapted primaries)
  const tags = [
    ['desc', (() => { const b = Buffer.alloc(98); b.write('desc', 0, 'ascii'); b.writeUInt32BE(8, 8); b.write('NonUnif\0', 12, 'ascii'); return b })()],
    ['wtpt', (() => { const b = Buffer.alloc(20); b.write('XYZ ', 0, 'ascii'); b.writeInt32BE(0x0000f6d6, 8); b.writeInt32BE(0x00010000, 12); b.writeInt32BE(0x0000d32d, 16); return b })()],
    ['rXYZ', (() => { const b = Buffer.alloc(20); b.write('XYZ ', 0, 'ascii'); b.writeInt32BE(0x00009c18, 8); b.writeInt32BE(0x00004fa5, 12); b.writeInt32BE(0x000004fc, 16); return b })()],
    ['gXYZ', (() => { const b = Buffer.alloc(20); b.write('XYZ ', 0, 'ascii'); b.writeInt32BE(0x0000348d, 8); b.writeInt32BE(0x0000a02c, 12); b.writeInt32BE(0x00000f95, 16); return b })()],
    ['bXYZ', (() => { const b = Buffer.alloc(20); b.write('XYZ ', 0, 'ascii'); b.writeInt32BE(0x00002631, 8); b.writeInt32BE(0x0000102f, 12); b.writeInt32BE(0x0000be9c, 16); return b })()],
    ['rTRC', (() => { const b = Buffer.alloc(14); b.write('curv', 0, 'ascii'); b.writeUInt32BE(1, 8); b.writeUInt16BE(563, 12); return b })()],
  ]
  const tableSize = 4 + (tags.length + 2) * 12
  let offset = (128 + tableSize + 3) & ~3
  const entries = []
  const payloads = []
  let trcOffset = 0, trcSize = 0
  for (const [sig, data] of tags) {
    const padded = Buffer.alloc((data.length + 3) & ~3)
    data.copy(padded)
    entries.push([sig, offset, data.length])
    if (sig === 'rTRC') { trcOffset = offset; trcSize = data.length }
    payloads.push(padded)
    offset += padded.length
  }
  entries.push(['gTRC', trcOffset, trcSize], ['bTRC', trcOffset, trcSize])
  const icc = Buffer.alloc(offset)
  icc.writeUInt32BE(offset, 0)
  icc.writeUInt32BE(0x02400000, 8)
  icc.write('mntr', 12, 'ascii')
  icc.write('RGB ', 16, 'ascii')
  icc.write('XYZ ', 20, 'ascii')
  icc.writeUInt16BE(2026, 24); icc.writeUInt16BE(1, 26); icc.writeUInt16BE(1, 28)
  icc.write('acsp', 36, 'ascii')
  icc.writeInt32BE(0x0000f6d6, 68); icc.writeInt32BE(0x00010000, 72); icc.writeInt32BE(0x0000d32d, 76)
  icc.writeUInt32BE(entries.length, 128)
  entries.forEach(([sig, off, sz], idx) => {
    const at = 132 + idx * 12
    icc.write(sig, at, 'ascii')
    icc.writeUInt32BE(off, at + 4)
    icc.writeUInt32BE(sz, at + 8)
  })
  let cursor = (128 + tableSize + 3) & ~3
  for (const p of payloads) { p.copy(icc, cursor); cursor += p.length }

  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length)
    out.writeUInt32BE(body.length, 0)
    out.write(type, 4, 'ascii')
    body.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(4, 4); ihdr[8] = 8; ihdr[9] = 6 // 4x4 RGBA8
  const iccpPrefix = Buffer.from('TestICC\0\0', 'latin1')
  const iccp = Buffer.concat([iccpPrefix, deflateSync(icc)])
  const raw = Buffer.alloc(4 * (1 + 4 * 4))
  for (let y = 0; y < 4; y++) {
    const row = y * 17
    raw[row] = 0
    for (let x = 0; x < 4; x++) {
      const px = row + 1 + x * 4
      raw[px] = (17 + x * 67 + y * 29) & 255
      raw[px + 1] = (93 + x * 41 + y * 53) & 255
      raw[px + 2] = (211 - x * 37 - y * 43) & 255
      raw[px + 3] = 255
    }
  }
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('iCCP', iccp),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}

test('native host binary matches WASM packets, edits and pixels; queues and retires owned work',async()=>{
 const host=new NativePreparation(binary,fontPath),reference=new VectorEngine()
 const call=(method,args=[],lane='canvas')=>host.request({lane,method,args})
 const options=JSON.stringify({pageId:'p',width:64,height:64,view:{x:.375,y:-.125,zoom:1},grid:false})
 const document={schemaVersion:1,id:'native-preparation',name:'Isolated',pages:[{id:'p',name:'Page',children:['r'],background:'#ffffff'}],nodes:{r:{id:'r',kind:'rectangle',width:30,height:25,transform:[1,0,0,1,10,11],fills:[{kind:'solid',color:'#3b7adc'}]}}}
 try{
  assert.equal((await call('serialize',[document])).value,JSON.stringify(document))
  reference.load_font(await readFile(fontPath));reference.load_document(JSON.stringify(document))
  await call('initialize',[false]);await call('initialize',[false],'interaction')
  // Force the large-string encoder through the real Windows child pipes.
  // Leading whitespace is legal JSON and leaves the reference scene intact.
  const wireDocument = (process.platform === 'win32' ? ' '.repeat(4 * 1024 * 1024) : '') + JSON.stringify(document)
  assert.equal((await call('load_document',[wireDocument])).settings,'null')
  const [packet,pixels,linear]=await Promise.all([call('compile_gpu_packet',[options]),call('render_cpu_frame',[options]),call('render_linear',[options])])
  const baseline=comparableScene(packet.value,'canvas')
  assert.deepEqual(baseline,comparableScene(reference.compile_gpu_packet(options)))
  assert.deepEqual(pixels.value,reference.render_rgba(options))
  assert.match(linear.error,/requires document color management/)
  for(const value of [packet.value,pixels.value]){
   assert.equal(value.byteOffset,0)
   assert.equal(value.buffer.byteLength,value.byteLength)
  }
  assert.equal((await call('load_document',[wireDocument],'interaction')).documentFork,true)
  const moved=JSON.stringify({r:[1,0,0,1,17.375,11]})
  assert.equal((await call('apply_interaction_transforms',[moved],'interaction')).value,true)
  reference.apply_interaction_transforms(moved)
  const translated=comparableScene((await call('compile_gpu_packet',[options],'interaction')).value,'interaction')
  assert.notDeepEqual(translated,baseline)
  assert.deepEqual(translated,comparableScene(reference.compile_gpu_packet(options)))
  assert.deepEqual((await call('compile_gpu_packet',[options])).value,packet.value)
  assert.match((await call('reset_interaction_document')).error,/Invalid interaction reset/)
  const retired=await call('reset_interaction_document',[],'interaction')
  assert.equal(retired.error,undefined)
  assert.equal(retired.stateReceipt,null)
  assert.ok((await call('compile_gpu_packet',[options],'interaction')).error)
  assert.deepEqual((await call('render_cpu_frame',[options])).value,pixels.value)
  assert.equal((await call('load_document',[wireDocument],'interaction')).documentFork,true)
  assert.deepEqual(comparableScene((await call('compile_gpu_packet',[options],'interaction')).value,'interaction'),baseline)
  assert.match((await call('apply_interaction_transforms',[moved])).error,/Invalid interaction/)
  const invalid=await call('load_document',['{}']);assert.ok(invalid.error)
  await call('load_document',[JSON.stringify(document)])
  assert.deepEqual(comparableScene((await call('compile_gpu_packet',[options])).value,'canvas'),baseline)
  const managed=JSON.stringify({...document,schemaVersion:3,colorManagement:{documentSpace:'srgb',referenceWhiteNits:203,peakLuminanceNits:1000}})
  await call('load_document',[managed]);reference.load_document(managed)
  const floatOptions=JSON.stringify({...JSON.parse(options),width:128,height:128})
  const floats=await call('render_linear',[floatOptions])
  assert.equal(floats.error,undefined)
  assert.ok(floats.value instanceof Float32Array)
  assert.deepEqual(floats.value,reference.render_linear(floatOptions))
  assert.equal(floats.value.byteOffset,0)
  assert.equal(floats.value.buffer.byteLength,128*128*4*4)
  // Non-uniform embedded-ICC PNG must decode and transform to identical binary32 linear floats on native64 and wasm32.
  const iccUri=nonUniformIccPngDataUri()
  const iccDoc=JSON.stringify({...document,schemaVersion:3,colorManagement:{documentSpace:'display-p3',referenceWhiteNits:203,peakLuminanceNits:1000},nodes:{r:{id:'r',kind:'rectangle',width:32,height:32,transform:[1,0,0,1,4,4],fills:[{kind:'image',color:'#ffffff',image:iccUri,fit:'stretch'}]}}})
  await call('load_document',[iccDoc]);reference.load_document(iccDoc)
  const iccOptions=JSON.stringify({pageId:'p',width:40,height:40,view:{x:0,y:0,zoom:1},grid:false})
  const iccFloats=await call('render_linear',[iccOptions])
  assert.equal(iccFloats.error,undefined)
  assert.deepEqual(iccFloats.value,reference.render_linear(iccOptions))
  await assert.rejects(call('not-a-method'),/Invalid native preparation/)
 }finally{reference.free();await host.close()}
 await assert.rejects(call('stats'),/closed/)
})
test('closing a native session rejects queued work and waits for its child to exit',async()=>{
 const host=new NativePreparation(binary,fontPath)
 const pending=host.request({lane:'canvas',method:'warm_resources',args:[]})
 const rejected=assert.rejects(pending,/closed/)
 await host.close();await rejected
 assert.equal(host.pending.size,0)
})
test('missing native executable fails promptly and retires the host worker',async()=>{
 const host=new NativePreparation(binary+'-missing',fontPath)
 try{
  await assert.rejects(host.request({lane:'canvas',method:'warm_resources',args:[]}),error=>{
   assert.equal(error.code,'NATIVE_BINARY_MISSING')
   assert.equal(error.message,'NATIVE_BINARY_MISSING: Native preparation failed')
   assert.equal(error.message.includes(binary+'-missing'),false)
   return true
  })
 }finally{await host.close()}
})

test('large native pose blocks decode to the legacy packet and reject invalid boundaries', {
  skip: process.platform !== 'darwin' || availableParallelism() < 4,
}, async () => {
  const host = new NativePreparation(binary, fontPath)
  const call = (method, args) => host.request({ lane: 'interaction', method, args })
  const nodes = Object.fromEntries(Array.from({ length: 48 }, (_, index) => {
    const id = 'ellipse-' + index
    return [id, {
      id, kind: 'ellipse', width: 120 + index * .7, height: 420 + index * .3,
      transform: [1, 0, 0, 1, 15 + index * .43, 10 + index * .21],
      fills: [{ kind: 'solid', color: '#3159a1' }],
    }]
  }))
  const document = {
    schemaVersion: 1, id: 'large-pose', name: 'Large pose', nodes,
    pages: [{ id: 'p', name: 'Page', children: Object.keys(nodes), background: '#ffffff' }],
  }
  const options = JSON.stringify({
    pageId: 'p', width: 600, height: 770, view: { x: .375, y: -.125, zoom: 1.6 },
    captureViewport: { x: 0, y: 0, w: 600, h: 770 }, rasterProfile: 'analytic',
    frameResources: { clippedPoseTransport: true, ranges: [] },
  })
  try {
    const loaded = await call('load_document', [JSON.stringify(document)])
    assert.equal(loaded.error, undefined)
    const single = await call('compile_gpu_packet', [options])
    assert.equal(single.error, undefined)
    assert.ok(single.unpackedPoseBytes >= 8 * 1024 * 1024)
    assert.equal(single.packedPoseSplit, undefined)
    const two = await call('compile_gpu_packet', [options, 2])
    assert.equal(two.error, undefined)
    assert.equal(two.unpackedPoseBytes, single.unpackedPoseBytes)
    assert.ok(two.packedPoseSplit > 0 && two.packedPoseSplit < two.value.length)
    const legacy = unpack_native_pose_packet(single.value, single.unpackedPoseBytes)
    const decoded = unpack_native_pose_packet(two.value, two.unpackedPoseBytes, two.packedPoseSplit)
    assert.equal(Buffer.compare(legacy, decoded), 0)
    for (const split of [0, two.value.length, two.packedPoseSplit - 1, two.packedPoseSplit + 1]) {
      assert.throws(() => unpack_native_pose_packet(two.value, two.unpackedPoseBytes, split))
    }
  } finally { await host.close() }
})
