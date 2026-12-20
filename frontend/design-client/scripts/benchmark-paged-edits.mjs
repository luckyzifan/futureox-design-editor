// node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-paged-edits.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as candidate from '../src/immutable-document.ts'
import { serializeEditorDocument } from '../../design-desktop/src/document-compact-json.mjs'
import { serializeDocumentJson } from '../src/document-compact-json.ts'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'

const base = '80b07914accb6ca36799386729fd4c09eab522db'
function fixture(count) {
  const nodes = {}
  for (let i=0;i<count;i++) {
    const id='layer-'+i
    nodes[id]={id,kind:'rectangle',name:id,children:[],width:10,height:9,transform:[1,0,0,1,i,0]}
  }
  return {id:'scene',nodes,pages:[{id:'page',children:Object.keys(nodes)}]}
}
async function run() {
  const cwd=fileURLToPath(new URL('../../..',import.meta.url))
  const code = execFileSync('git',['show',base+':frontend/design-client/src/immutable-document.ts'],{cwd,encoding:'utf8'})
  const control=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(code)).toString('base64'))
  const count=8192, steps=256
  const models=[control,candidate]
  const doc=fixture(count)
  for(const api of models) assert.ok(api.freezeOwnedDocument(doc))
  const edits=Array.from({length:steps},(_,i)=>[['layer-'+(i*151%count),[1,0,0,1,i+.25,i*2]]])
  const one=(k)=>{
    const api=models[k]
    let current=doc
    let check=0
    const start=performance.now()
    for (const change of edits) {
      current=api.captureImmutableTransforms(current,change)
      const id=change[0][0]
      const row=k ? api.projectedNode(current,id) : current.nodes[id]
      check+=row.transform[4]
    }
    const ms=performance.now()-start
    if(k) assert.deepEqual(api.projectionShape(current,doc),{copiedPages:64,materialized:false})
    const from=performance.now()
    const table=current.nodes
    const expandMs=performance.now()-from
    assert.equal(Object.keys(table).length,count)
    assert.equal(check,steps*(steps-1)/2+steps*.25)
    return {ms,expandMs,table}
  }
  const expected = one(0).table
  assert.deepEqual(structuredClone(one(1).table),expected)
  const samples=[[],[]]
  for(let cycle=0;cycle<2;cycle++) for(const k of [0,1,1,0]){
    const {ms,expandMs,table}=one(k)
    assert.deepEqual(table,expected)
    samples[k].push({ms,expandMs})
  }
  // Serialize the same immutable edits with the ordinary editor codec and
  // page-aware codec. Pay any initial flattening before timing the control.
  const versions = edits.slice(0,16).map(change=>candidate.captureImmutableTransforms(doc,change))
  const controls = versions.map(v=>({...v,nodes:v.nodes}))
  const reference = controls.map(serializeEditorDocument)
  const transport = [[],[]]
  for (let cycle=0;cycle<3;cycle++) for (const k of [0,1,1,0]) {
    const at=performance.now()
    const output = k ? versions.map(serializeDocumentJson) : controls.map(serializeEditorDocument)
    const elapsed=performance.now()-at
    assert.deepEqual(output,reference)
    if (cycle) transport[k].push(elapsed)
  }
  console.log(JSON.stringify({base,count,steps,samples,transport}))
}
if(isMainScript(import.meta.url)) await run()
