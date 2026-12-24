import assert from 'node:assert/strict'
import test from 'node:test'
import { createDiagnosticStore } from '../src/diagnostic-store.mjs'

test('#6135 transient BUSY diagnostic flush remains pending and retries without losing the first row', async () => {
  let writes=0, persisted
  const store=createDiagnosticStore({now:()=>1_700_000_000_000,random:()=>new Uint32Array([1,2]),delay:1000,adapter:{
    read:()=>null,
    write:raw=>{
      writes++
      if(writes===1)throw Object.assign(new Error('busy'),{code:'BUSY'})
      persisted=JSON.parse(raw)
    },
  }})
  await store.ready
  const id=store.record({component:'workspace',code:'STORAGE_ERROR'})
  await store.flush()
  assert.equal(store.snapshot().status,'pending')
  assert.equal(store.snapshot().records.length,1)
  assert.equal(writes,1)
  await store.flush()
  assert.equal(writes,2)
  assert.equal(store.snapshot().status,'saved')
  assert.equal(persisted.records.length,1)
  assert.equal(persisted.records[0].requestId,id)
})

test('#6135 a BUSY delayed retry includes rows recorded during the first in-flight write', async () => {
  let writes=0, persisted, rejectFirst, firstWrite
  const started=new Promise(resolve=>{firstWrite=resolve})
  const store=createDiagnosticStore({now:()=>1_700_000_000_000,random:()=>new Uint32Array([1,2]),delay:5,adapter:{
    read:()=>null,
    write:raw=>{
      writes++
      if(writes===1)return new Promise((_,reject)=>{rejectFirst=reject;firstWrite()})
      persisted=JSON.parse(raw)
    },
  }})
  await store.ready
  const first=store.record({component:'workspace',code:'STORAGE_ERROR'})
  const flushing=store.flush()
  await started
  const second=store.record({component:'runtime',code:'UNCAUGHT_ERROR'})
  rejectFirst(Object.assign(new Error('busy'),{code:'BUSY'}))
  await flushing
  assert.equal(store.snapshot().status,'pending')
  const end=Date.now()+500
  while(store.snapshot().status!=='saved'&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,5))
  assert.equal(store.snapshot().status,'saved')
  assert.deepEqual(persisted.records.map(row=>row.requestId),[first,second])
  assert.equal(writes,2)
})

test('#6135 repeated BUSY retries are bounded while explicit later flush can still save', async () => {
  let writes=0, persisted, busy=true
  const store=createDiagnosticStore({now:()=>1_700_000_000_000,random:()=>new Uint32Array([1,2]),delay:5,adapter:{
    read:()=>null,
    write:raw=>{
      writes++
      if(busy)throw Object.assign(new Error('busy'),{code:'BUSY'})
      persisted=JSON.parse(raw)
    },
  }})
  await store.ready
  store.record({component:'workspace',code:'STORAGE_ERROR'})
  await store.flush()
  const end=Date.now()+500
  while(writes<3&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,5))
  await new Promise(resolve=>setTimeout(resolve,30))
  assert.equal(writes,3)
  assert.equal(store.snapshot().status,'pending')
  busy=false
  await store.flush()
  assert.equal(writes,4)
  assert.equal(store.snapshot().status,'saved')
  assert.equal(persisted.records.length,1)
})

test('#6135 permanent storage failure does not masquerade as BUSY or loop', async () => {
  let writes=0
  const store=createDiagnosticStore({now:()=>1_700_000_000_000,random:()=>new Uint32Array([1,2]),delay:5,adapter:{
    read:()=>null,write:()=>{writes++;throw new Error('unavailable')},
  }})
  await store.ready
  store.record({component:'workspace',code:'STORAGE_ERROR'})
  await store.flush()
  await new Promise(resolve=>setTimeout(resolve,30))
  assert.equal(store.snapshot().status,'session-only')
  assert.equal(writes,1)
  assert.equal(store.snapshot().records.length,1)
})
