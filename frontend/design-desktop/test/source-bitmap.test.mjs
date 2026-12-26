import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Worker } from 'node:worker_threads'
import {closeSourceBitmapSampler,serveSourceBitmap} from '../src/source-bitmap.mjs'
test('native source reads are owner-scoped; sparse samples preserve original texels and edge neighbours',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'source-texels-')),owner='sample-1',key='a'.repeat(64)+'-4x3',dir=path.join(root,'large-documents',owner,'bitmaps')
 try{
  await mkdir(dir,{recursive:true});const pixels=Buffer.from(Array.from({length:48},(_,i)=>i))
  await writeFile(path.join(dir,key+'.rgba'),pixels);await writeFile(path.join(dir,key+'.png'),Buffer.from([1,2,3]))
  const url='design-app://app/source-image/'+owner+'/'+key+'.png',active=id=>id===owner
  assert.equal((await serveSourceBitmap(new Request(url),()=>false,root)).status,403)
  assert.equal((await serveSourceBitmap(new Request(url+'?untrusted=1'),active,root)).status,403)
  assert.deepEqual(new Uint8Array(await (await serveSourceBitmap(new Request(url),active,root)).arrayBuffer()),new Uint8Array([1,2,3]))
  const sample=async(data,pairs=false)=>new Uint8Array(await (await serveSourceBitmap(new Request(url+'?samples=1'+(pairs?'&pairs=1':''),{method:'POST',body:new Uint32Array(data)}),active,root)).arrayBuffer())
  assert.deepEqual([...await sample([2,2,3,0,2,0])], [11,8,3,0].flatMap(i=>[...pixels.subarray(i*4,i*4+4)]))
  assert.deepEqual([...await sample([2,1,0,1,3,2],true)], [4,5,11,11,8,9,11,11].flatMap(i=>[...pixels.subarray(i*4,i*4+4)]))
  const span=new Uint8Array(await (await serveSourceBitmap(new Request(url+'?samples=1&span=1',{method:'POST',body:new Uint32Array([1,1,2,2])}),active,root)).arrayBuffer())
  assert.deepEqual([...span], [5,6,9,10].flatMap(i=>[...pixels.subarray(i*4,i*4+4)]))
  assert.equal((await serveSourceBitmap(new Request(url+'?samples=1&span=1&extra=1',{method:'POST',body:new Uint32Array([0,0,1,1])}),active,root)).status,403)
  for (const [suffix, body] of [['', [1,1,4,0]], ['&span=1', [0,0,1]], ['&span=1', [0,0,5,1]], ['&pairs=1', [0]]]) {
    const result = await serveSourceBitmap(new Request(url+'?samples=1'+suffix, {method:'POST',body:new Uint32Array(body)}), active, root)
    assert.equal(result.status, 400)
    assert.equal(await result.text(), '')
  }
  const missing = await serveSourceBitmap(new Request(url.replace('4x3', '5x3')), active, root)
  assert.equal(missing.status, 404)
  assert.equal(await missing.text(), '')
 }finally{await rm(root,{recursive:true,force:true})}
})

test('the ninth pending sampler request returns HTTP 503 and the queue recovers after draining', { timeout: 10_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'source-busy-'))
  const owner = 'sample-busy', key = 'b'.repeat(64) + '-4x3'
  const dir = path.join(root, 'large-documents', owner, 'bitmaps')
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, key + '.rgba'), Buffer.alloc(48, 7))
    const url = `design-app://app/source-image/${owner}/${key}.png?samples=1&span=1`
    const active = id => id === owner
    const sample = () => serveSourceBitmap(
      new Request(url, { method: 'POST', body: new Uint32Array([0, 0, 2, 2]) }), active, root)
    const allQueued = Promise.withResolvers()
    const postMessage = Worker.prototype.postMessage
    const held = []
    // Hold worker messages only after the real handler admits them, independently of file I/O timing.
    const hold = t.mock.method(Worker.prototype, 'postMessage', function (message, ...args) {
      if (held.length === 8 || !message?.file?.endsWith(`${key}.rgba`)) {
        return postMessage.call(this, message, ...args)
      }
      held.push(() => postMessage.call(this, message, ...args))
      if (held.length === 8) allQueued.resolve()
    })
    const pending = Array.from({ length: 8 }, sample)
    try {
      await Promise.race([allQueued.promise, ...pending.map(response =>
        response.then(({ status }) => assert.fail(`request completed before all eight were admitted: ${status}`)))])
      assert.equal((await sample()).status, 503)
    } finally {
      hold.mock.restore()
      for (const send of held) send()
      await Promise.allSettled(pending)
    }
    assert.deepEqual((await Promise.all(pending)).map(response => response.status), Array(8).fill(200))
    const recovered = await sample()
    assert.equal(recovered.status, 200)
    assert.deepEqual(Buffer.from(await recovered.arrayBuffer()), Buffer.alloc(16, 7))
  } finally {
    await closeSourceBitmapSampler()
    await rm(root, { recursive: true, force: true })
  }
})
