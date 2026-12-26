import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { registerNativeRender } from '../src/native-render.mjs'

async function fixture(t, stubborn = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-render-owner-'))
  await mkdir(path.join(root, 'bin'))
  const binary = path.join(root, 'bin', `design-render${process.platform === 'win32' ? '.exe' : ''}`)
  const previous = process.env.CORE_NATIVE_RENDER_PROTOCOL
  delete process.env.CORE_NATIVE_RENDER_PROTOCOL
  t.after(() => {
    if (previous !== undefined) process.env.CORE_NATIVE_RENDER_PROTOCOL = previous
  })
  const fixtureScript = path.join(root, 'render.mjs')
  await writeFile(binary, '')
  await writeFile(fixtureScript, `
import readline from 'node:readline'
${stubborn ? "process.on('SIGTERM',()=>{})" : ''}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { cmd, session, id, options } = JSON.parse(line)
  const reply = (metadata, pixels = Buffer.alloc(0)) => {
    const body = Buffer.from(JSON.stringify({ session, id, ...metadata }))
    const header = Buffer.alloc(12)
    header.write('FRB1')
    header.writeUInt32LE(body.length, 4)
    header.writeUInt32LE(pixels.length, 8)
    process.stdout.write(Buffer.concat([header, body, pixels]))
  }
  if (cmd === 'load') reply({ type: 'loaded' })
  if (cmd === 'stats') reply({ type: 'stats', stats: { pid: process.pid } })
  if (cmd === 'frame' && !options.hang)
    reply({ type: 'frame', width: 1, height: 1, encoding: 'rgba8', stats: {} }, Buffer.alloc(4))
})
`)
  let child
  const handlers = new Map(), sender = Object.assign(new EventEmitter(), {id:7})
  const stop = registerNativeRender({handle:(name,fn)=>handlers.set(name,fn)}, {
    spawnProcess: (file, args, options) => {
      assert.equal(file, binary)
      child = spawn(process.execPath, [fixtureScript, ...args], options)
      return child
    },
    resourcesRoot:root, assertSender:event=>assert.equal(event.sender,sender),
  })
  t.after(async()=>{await stop();await rm(root,{recursive:true,force:true})})
  const call=(method,...args)=>handlers.get(`native-render:${method}`)({sender},...args)
  const load=async()=>{assert.equal((await call('load','{"id":"owned"}')).ok,true);return (await call('stats')).stats.pid}
  return {sender,call,load,stop,closed:()=>once(child,'close')}
}
const alive=pid=>{try{process.kill(pid,0);return true}catch{return false}}
async function exited(pid) {
  for(let i=0;i<100&&alive(pid);i++)await new Promise(r=>setTimeout(r,25))
  assert.equal(alive(pid),false,'window-owned render child must exit')
}
test('navigation and owner destruction retire native render children and pending frames',async t=>{
  const f=await fixture(t), first=await f.load()
  const frame = await f.call('frame', { protocol: 'json', width: 1, height: 1 })
  assert.equal(frame.encoding, 'rgba8')
  assert.deepEqual(frame.rgba, new Uint8Array(4))
  f.sender.emit('did-start-navigation',{},'design-app://app/#same',true,true)
  assert.equal((await f.call('stats')).stats.pid,first,'same-document navigation keeps the owner')
  f.sender.emit('did-start-navigation',{},'design-app://app/index.html',false,true)
  await exited(first)
  const second=await f.load();assert.notEqual(second,first)
  const pending=f.call('frame',{hang:true},0)
  f.sender.emit('destroyed')
  assert.match((await pending).error,/Bridge stopped/)
  await exited(second)
  await f.stop();await f.stop()
})
test('shutdown reaps a child which ignores graceful termination',async t=>{
  const f=await fixture(t,true), pid=await f.load()
  await f.stop();await exited(pid)
})
test('a failed child can be explicitly reloaded with window ownership preserved',async t=>{
  const f=await fixture(t), first=await f.load()
  // Windows may drop the PID before stdout is drained and the bridge sees close.
  const closed=f.closed()
  process.kill(first,'SIGTERM');await closed;await exited(first)
  const second=await f.load();assert.notEqual(second,first)
  f.sender.emit('destroyed')
  await exited(second)
})
