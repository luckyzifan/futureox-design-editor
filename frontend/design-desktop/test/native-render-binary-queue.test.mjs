import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { NativeRenderProcess, NATIVE_RENDER_MAX_PENDING } from '../src/native-render.mjs'
import { DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
function fixture(t, options={}) {
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null,signalCode:null})
 const writes=[],signals=[],spawns=[];child.stdin.on('data',bytes=>writes.push(JSON.parse(bytes.toString())))
 child.kill=signal=>{signals.push(signal);queueMicrotask(()=>{child.signalCode=signal;child.emit('close')});return true}
 const bridge=new NativeRenderProcess('/owned/design-render',undefined,'cpu',{spawnProcess:(...args)=>{spawns.push(args);return child},...options});bridge.spawnProcess();t.after(()=>bridge.stop())
 const reply=(value,bytes=new Uint8Array(),override={})=>{
  const last=writes.at(-1);const metadata=Buffer.from(JSON.stringify({session:last.session,id:last.id,...value,...override}));const header=Buffer.alloc(12);header.write('FRB1');header.writeUInt32LE(metadata.length,4);header.writeUInt32LE(bytes.length,8)
  child.stdout.write(header.subarray(0,3));child.stdout.write(header.subarray(3));child.stdout.write(metadata);if(bytes.length)child.stdout.write(bytes)
 }
 return{bridge,child,writes,signals,spawns,reply}
}
test('default FRB1 is correlated and FIFO with exact owned bytes',async t=>{
 const f=fixture(t),load=f.bridge.load('{}'),frame=f.bridge.frame({width:1,height:1}),stats=f.bridge.stats()
 assert.deepEqual(f.spawns[0][1],['--serve','--backend','cpu','--serve-protocol','frb1']);assert.equal(f.writes.length,1)
 const env = f.spawns[0][2].env
 assert.equal(env.CORE_DOCUMENT_MEMORY_BYTES, String(DOCUMENT_MEMORY_BYTES))
 assert.equal(env.CORE_DOCUMENT_MEMORY_INHERITED, '1')
 if (process.platform === 'linux') {
   assert.ok(JSON.parse(env.FUTUREOX_FONT_FALLBACKS).dirs.includes('/usr/share/fonts'))
 }
 f.reply({type:'loaded'});await load
 f.reply({type:'frame',width:1,height:1,encoding:'rgba8',stats:{label:'中文'}},Uint8Array.of(0,1,254,255))
 const value=await frame;assert.deepEqual(value.rgba,Uint8Array.of(0,1,254,255));assert.equal(value.encoding,'rgba8');assert.equal(value.rgba.byteOffset,0);assert.equal(value.rgba.buffer.byteLength,4)
 f.reply({type:'stats',stats:{frames:1}});assert.deepEqual(await stats,{frames:1});assert.deepEqual(f.writes.map(m=>m.id),[1,2,3]);assert.equal(new Set(f.writes.map(m=>m.session)).size,1);assert.equal(f.bridge.pendingBytes,0)
})
test('application error keeps queue alive; foreign session/id/version closes it',async t=>{
 const f=fixture(t),bad=assert.rejects(f.bridge.frame({}),/bad options/),next=f.bridge.stats();f.reply({type:'error',message:'bad options'});await bad;f.reply({type:'stats',stats:{ok:1}});await next;assert.equal(f.bridge.closed,false)
 for(const patch of [{session:'foreign'},{id:99}]){const g=fixture(t);const fail=assert.rejects(g.bridge.stats(),/sequence mismatch/);const queued=assert.rejects(g.bridge.stats(),/sequence mismatch/);g.reply({type:'stats',stats:{}},undefined,patch);await Promise.all([fail,queued]);assert.equal(g.bridge.closed,true);assert.equal(g.bridge.pendingBytes,0)}
 const g=fixture(t);const fail=assert.rejects(g.bridge.stats(),/protocol/);g.child.stdout.write(Buffer.from('FRB2\x01\0\0\0\0\0\0\0'));await fail;assert.equal(g.bridge.closed,true)
})
test('stop cancels partial response and queued requests with no ownership left',async t=>{
 const f=fixture(t);const pending=Array.from({length:NATIVE_RENDER_MAX_PENDING},()=>assert.rejects(f.bridge.stats(),/Bridge stopped/));await assert.rejects(f.bridge.stats(),/queue full/)
 f.child.stdout.write(Buffer.from('FRB'));await f.bridge.stop();await Promise.all(pending);assert.equal(f.bridge.binaryFrame,undefined);assert.equal(f.bridge.pendingBytes,0);assert.deepEqual(f.signals,['SIGTERM'])
})
test('deadline retires incomplete response and all queued requests',async t=>{
 const f=fixture(t,{timeoutMs:20});const a=assert.rejects(f.bridge.stats(),/timed out/),b=assert.rejects(f.bridge.stats(),/timed out/);f.child.stdout.write(Buffer.from('FRB1'));await Promise.all([a,b]);assert.equal(f.bridge.binaryFrame,undefined);assert.equal(f.bridge.closed,true)
})
test('backpressure and close-after-final-response boundaries are preserved',async t=>{
 const f=fixture(t);const write=f.child.stdin.write.bind(f.child.stdin);f.child.stdin.write=(...args)=>{write(...args);return false}
 const a=f.bridge.stats(),b=f.bridge.stats();f.reply({type:'stats',stats:{seq:1}});await a;assert.equal(f.writes.length,1);f.child.stdin.emit('drain');assert.equal(f.writes.length,2)
 f.child.exitCode=0;f.child.emit('exit',0,null);f.reply({type:'stats',stats:{seq:2}});f.child.emit('close');assert.deepEqual(await b,{seq:2});assert.equal(f.bridge.closed,true)
})
test('unknown protocol selection fails closed and FRB1 is the default',()=>{
 assert.throws(()=>new NativeRenderProcess('x',undefined,'cpu',{protocol:'future'}),/Unknown/)
 const bridge=new NativeRenderProcess('x',undefined,'cpu');assert.equal(bridge.protocol,'frb1')
 assert.equal(bridge.frameShm,false)
})
test('corrupt magic and invalid UTF-8 retire the child and release all pending ownership',async t=>{
 for(const corrupt of ['magic','utf8']){
  const f=fixture(t),pattern=corrupt==='magic'?/protocol/:/encoded|encoding|UTF/i
  const active=assert.rejects(f.bridge.stats(),pattern),queued=assert.rejects(f.bridge.stats(),pattern)
  const request=f.writes[0],metadata=Buffer.from(JSON.stringify({type:'stats',session:request.session,id:request.id,stats:{label:'x'}}))
  const header=Buffer.alloc(12);header.write('FRB1');header.writeUInt32LE(metadata.length,4)
  if(corrupt==='magic')header[0]|=128
  else metadata[metadata.indexOf(Buffer.from('"x"'))+1]=0xff
  const bytes=Buffer.concat([header,metadata]);f.child.stdout.write(bytes.subarray(0,5));f.child.stdout.write(bytes.subarray(5))
  await Promise.all([active,queued]);await f.bridge.stop()
  assert.equal(f.bridge.closed,true);assert.equal(f.bridge.pending,undefined);assert.equal(f.bridge.pendingBytes,0);assert.equal(f.bridge.queue.length,0);assert.equal(f.bridge.binaryFrame,undefined)
  assert.deepEqual(f.signals,['SIGTERM']);assert.equal(f.writes.length,1)
 }
})
// Differential oracle for the default protocol: every single frame must be the
// old `JSON.stringify({...msg, session, id}) + '\n'` bytes and charge its length.
test('default FRB1 single frames are the old UTF-8 JSON line and charge the old byte count',async t=>{
 const f=fixture(t),raw=[];f.child.stdin.on('data',chunk=>raw.push(chunk))
 const corpus=[{cmd:'stats'},{cmd:'frame',options:{label:'中文🚀\ud800\u0001'},pan:0},{cmd:'load',document:'中'.repeat(200000)},{cmd:'load',document:'x'.repeat(16*1024*1024)}]
 for(const msg of corpus){const expected=Buffer.from(JSON.stringify({...msg,session:f.bridge.sessionId,id:f.bridge.nextId})+'\n','utf8')
  const written=once(f.child.stdin,'data'),pending=f.bridge.request('stats',msg);await written
  assert.ok(raw.at(-1).equals(expected));assert.equal(f.bridge.pending.bytes,expected.length);assert.equal(f.bridge.pendingBytes,expected.length)
  f.reply({type:'stats',stats:{}});await pending;assert.equal(f.bridge.pendingBytes,0)}
 assert.equal(raw.length,corpus.length)
})
