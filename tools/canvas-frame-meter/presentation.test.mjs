import test from 'node:test'
import assert from 'node:assert/strict'
import { collectPresentation } from './presentation.mjs'

function stream() {
  return ['Display::FrameDisplayed','ExternalBeginFrameSourceMac::OnDisplayLinkCallback',
    'Display::DrawAndSwap','CommitPresentedFrameToCA'].flatMap(name =>
    [3000,1000,5000,2000,3000,4000,900].map(ts => ({
      name, ts, ph: name === 'Display::FrameDisplayed' ? 'I' : 'X', dur:200,
      args:{ payload:'not-for-export' },
    })))
}

test('windowed Chromium feedback sorts timestamps, excludes boundaries and separates batched acknowledgements',()=>{
  const c = collectPresentation()
  c.receive({value:[...stream(), {name:'Display::FrameDisplayed',ph:'X',ts:1350}]})
  const r = c.finish(1000,5000)
  assert.equal(r.durationMs,4)
  assert.equal(r.display.events,5)
  assert.deepEqual(r.display.times,[0,1,2,3])
  assert.deepEqual(r.draw.cpuMs,[.2,.2,.2,.2,.2])
  assert.ok(!JSON.stringify(r).includes('not-for-export'))
})

test('missing or excessive feedback cannot pass a presentation run',()=>{
  const c = collectPresentation()
  c.receive({value:stream().filter(e=>e.name!=='Display::FrameDisplayed')})
  assert.throws(()=>c.finish(1000,5000),/missing Chromium/)
  c.receive({value:Array(4097).fill(stream()[0])})
  assert.throws(()=>c.finish(1000,5000),/invalid presentation/)
})

test('tracing stops on a lossy run and releases its listener before a second window',async()=>{
  const {startPresentation} = await import('./presentation.mjs')
  const {EventEmitter} = await import('node:events')
  const client = new EventEmitter()
  let loss=true, first=true
  const commands=[]
  client.send=async method=>{
    commands.push(method)
    if (method === 'Performance.getMetrics') {
      first = !first
      return {metrics:[{name:'Timestamp',value:first ? .005 : .001}]}
    }
    if (method === 'Tracing.end') {
      client.emit('Tracing.dataCollected',{value:stream()})
      client.emit('Tracing.tracingComplete',{dataLossOccurred:loss})
    }
  }
  await assert.rejects((await startPresentation(client))(),/incomplete Chromium/)
  assert.equal(client.listenerCount('Tracing.dataCollected'),0)
  assert.equal(commands.at(-1),'Performance.disable')
  loss=false
  assert.equal((await (await startPresentation(client))()).display.times.length,4)
  assert.equal(client.listenerCount('Tracing.dataCollected'),0)
  assert.equal(client.listenerCount('Tracing.tracingComplete'),0)
})
