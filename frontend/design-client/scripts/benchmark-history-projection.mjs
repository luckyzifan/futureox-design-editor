// node --expose-gc --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-history-projection.mjs
// Isolate the JS projection retained across moves. This does not include
// Rust's own op log, WASM memory, Electron or the rendering surface.
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { freezeOwnedDocument } from '../src/immutable-document.ts'
import { documentPatch, produceNodeTransformsDraft } from '../src/document-patch.ts'
import { historyProjection, materializeHistory } from '../src/kernel/history-projection.ts'

async function heap() {
  // A WeakRef target is protected at least through the current turn.
  await setImmediate()
  global.gc()
  await setImmediate()
  global.gc()
  return process.memoryUsage().heapUsed
}

function fixture(count) {
  const nodes = {}
  for (let i = 0; i < count; i++) {
    const id = 'layer-' + i
    nodes[id] = { id, kind:'rectangle', width:10, height:10, children:[], transform:[1,0,0,1,i,0] }
  }
  const document = { id:'fixture', pages:[{id:'root', children:Object.keys(nodes)}], nodes }
  assert.equal(freezeOwnedDocument(document),true)
  return document
}

async function measure(count, depth, sparse) {
  let current = fixture(count)
  const history = []
  const start = await heap()
  for (let i = 0; i < depth; i++) {
    const next = produceNodeTransformsDraft(current, { 'layer-0':[1,0,0,1,i+1,0] })
    const patch = documentPatch(current,next)
    const entry = sparse ? historyProjection(current,next,patch) : { full:current }
    if (sparse) assert.equal(entry.rows.size,1)
    history.push(entry)
    current = next
  }
  const retained = await heap() - start
  const expired = history.filter(item => item.exact && !item.exact.deref()).length
  while (history.length) {
    const other = current.nodes['layer-1']
    current = materializeHistory(history.pop(),current)
    assert.equal(current.nodes['layer-0'].transform[4],history.length)
    assert.equal(current.nodes['layer-1'],other)
    assert.equal(Object.keys(current.nodes).length,count)
  }
  return {retained,expired}
}

if (isMainScript(import.meta.url)) {
  assert.equal(typeof global.gc,'function','Run with --expose-gc')
  for (const sparse of [false,true]) await measure(256,4,sparse)
  const samples = []
  for (const sparse of [false,true,true,false]) samples.push({sparse,...await measure(8192,64,sparse)})
  console.log(JSON.stringify({node:process.version,units:'V8 heapUsed delta in bytes',samples}))
}
