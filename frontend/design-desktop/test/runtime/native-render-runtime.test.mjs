import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { NativeRenderProcess } from '../../src/native-render.mjs'
const binary=process.env.DESIGN_RENDER_BINARY
// Uses only the explicit CPU backend. No adapter/device/GPU setup is attempted.
const document=JSON.stringify({schemaVersion:1,id:'d',name:'transport-cpu-parity',pages:[{id:'p',name:'p',children:['a','b'],background:'#ffffff'}],nodes:{a:{id:'a',kind:'rectangle',width:64,height:48,fills:[{kind:'solid',color:'#3777e8'}]},b:{id:'b',kind:'ellipse',width:40,height:40,transform:[1,0,0,1,12,4],fills:[{kind:'solid',color:'#c070e0',opacity:.5}]}}})
const stableStats=stats=>Object.fromEntries(Object.entries(stats).filter(([key])=>!['render_ms','last_render_ms'].includes(key)))
test('same-source design-render CPU JSON and FRB1 outputs preserve pixels and stable stats',{skip:!binary&&'Set DESIGN_RENDER_BINARY to the same-source design-render'},async t=>{
 const legacy=new NativeRenderProcess(binary,undefined,'cpu',{protocol:'json'}),raw=new NativeRenderProcess(binary,undefined,'cpu')
 t.after(()=>Promise.all([legacy.stop(),raw.stop()]))
 await Promise.all([legacy.load(document),raw.load(document)])
 for(const[width,height,pan]of[[96,64,0],[96,64,0],[137,93,11],[137,93,-3]]){
  const options={pageId:'p',width,height,view:{x:0,y:0,zoom:1},transparent:true}
  const old=await legacy.frame(options,pan),next=await raw.frame(options,pan)
  assert.equal(next.width,old.width);assert.equal(next.height,old.height);assert.equal(next.encoding,'rgba8');assert.equal(next.stats.backend,'cpu')
  assert.deepEqual(next.rgba,new Uint8Array(Buffer.from(old.rgba,'base64')));assert.deepEqual(stableStats(next.stats),stableStats(old.stats));assert.ok(next.rgba.some(byte=>byte!==0))
 }
 await assert.rejects(raw.frame({}),/options|pageId|field/i)
 await assert.rejects(raw.frame({pageId:'p',width:4096,height:3073,view:{x:0,y:0,zoom:1}}),/pixel size/)
 assert.deepEqual(await raw.stats(),await legacy.stats())
 await Promise.all([legacy.load(document),raw.load(document)])
 const options={pageId:'p',width:33,height:31,view:{x:0,y:0,zoom:1},transparent:true}
 const a=await legacy.frame(options),b=await raw.frame(options);assert.deepEqual(b.rgba,new Uint8Array(Buffer.from(a.rgba,'base64')))
})
test('actual binary rejects unknown protocol before any GPU initialization',{skip:!binary&&'Set DESIGN_RENDER_BINARY'},()=>{
 const result=spawnSync(binary,['--serve','--backend','cpu','--serve-protocol','frb2'],{encoding:'utf8',input:''});assert.notEqual(result.status,0);assert.match(result.stderr,/Unknown native render protocol/);assert.equal(result.stdout,'')
})

test('bare --serve writes correlated FRB1 metadata and raw RGBA without Base64', {
  skip: !binary && 'Set DESIGN_RENDER_BINARY',
}, () => {
  const requests = [
    { cmd: 'load', document },
    { cmd: 'frame', options: { pageId: 'p', width: 1, height: 1, view: { x: 0, y: 0, zoom: 1 } } },
    { cmd: 'stop' },
  ]
  const input = requests.map((request, i) => JSON.stringify({ ...request, session: 'wire', id: i + 1 }) + '\n').join('')
  const result = spawnSync(binary, ['--serve', '--backend', 'cpu'], { input, timeout: 30000 })
  assert.equal(result.status, 0, result.stderr.toString())
  const wire = result.stdout
  let at = 0
  for (const [id, type, bytes] of [[1, 'loaded', 0], [2, 'frame', 4]]) {
    assert.equal(wire.subarray(at, at + 4).toString(), 'FRB1')
    const length = wire.readUInt32LE(at + 4)
    assert.equal(wire.readUInt32LE(at + 8), bytes)
    at += 12
    const metadata = JSON.parse(wire.subarray(at, at + length))
    assert.equal(metadata.session, 'wire')
    assert.equal(metadata.id, id)
    assert.equal(metadata.type, type)
    assert.equal(metadata.rgba, undefined)
    if (bytes) assert.equal(metadata.encoding, 'rgba8')
    at += length + bytes
  }
  assert.equal(wire.length, at)
})
