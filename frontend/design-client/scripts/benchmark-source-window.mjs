// node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-source-window.mjs
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import assert from 'node:assert/strict'
import { catalogueIndex, publishCatalogue } from '../src/source-viewport-index.ts'

function compare() {
  const items = Array.from({length:32768},(_,i) => {
    const box = { x:(i % 256) * 128, y:(i >>> 8) * 128, width:101, height:97 }
    return { key:String(i), source:box, placed:box, pageId:'page' }
  })
  const start = performance.now()
  const index = catalogueIndex(publishCatalogue(items))
  const build = performance.now()-start
  const samples = Array.from({length:1024},(_,i) => [i*71 % 31500, i*97 % 15000])
  const linear = (x,y) => {
    const found = []
    for (let index=0;index<items.length;index++) {
      const item = items[index], b = item.placed
      if (b.x+b.width>x && b.y+b.height>y && b.x<x+1280 && b.y<y+800) found.push({index,item})
    }
    return found
  }
  const selected = (x,y) => index.window(x,y,x+1280,y+800,'page')
  for (const args of samples) {
    const control=linear(...args), candidate=selected(...args)
    assert.equal(control.length,candidate.length)
    for (let j=0;j<control.length;j++) {
      assert.equal(control[j].index,candidate[j].index)
      assert.equal(control[j].item,candidate[j].item)
    }
  }
  const spans={ linear:[], selected:[] }
  for(let cycle=0; cycle<3; cycle++) for (const read of [linear,selected,selected,linear]) {
    const before=performance.now()
    let hits=0
    for (const args of samples) hits += read(...args).length
    spans[read.name].push(performance.now()-before)
    assert.ok(hits>0)
  }
  console.log(JSON.stringify({ build, items:items.length, samples:samples.length, spans }))
}
if (isMainScript(import.meta.url)) compare()
