import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { Sidecar } from '../src/sidecar.mjs'

test('real delta head preserves the canonical digest across equal-length, shifted, and whole-node writes',
  {skip: !process.env.FUTUREOX_BACKEND_TEST_BINARY}, async t => {
    const root = await createTestScratch('delta-image-')
    const store = new Sidecar(process.env.FUTUREOX_BACKEND_TEST_BINARY, path.join(root.root,'recovery'), {
      workspaceDb:path.join(root.root,'workspace.sqlite3'), catalogDb:path.join(root.root,'catalog.sqlite3') })
    t.after(async () => { await store.stop(); await root.remove() })
    const id = randomUUID(), nodes = {}, children = []
    for (let i = 0; i < 4096; i++) {
      const key = '50000000-0000-4000-8000-' + String(i).padStart(12,'0')
      children.push(key)
      nodes[key] = {id:key,kind:'rectangle',width:10,height:10,name:'layer-A',opaque:'x'.repeat(384)}
    }
    const key = children.at(-1)
    const document = {id,schemaVersion:6,name:'scene',pages:[{ id:randomUUID(), name:'p', background:'#ffffff', children }],nodes}
    let head = await store.request('workspace.commit',{document,expectedRevision:null,mutationId:randomUUID()})
    const before = head.hash
    const write = async delta => {
      const payload = {id, expectedRevision:head.revision, mutationId:randomUUID(), delta}
      const start = performance.now()
      const next = await store.request('workspace.commitDelta',payload)
      const ms = performance.now()-start
      assert.equal(next.revision,head.revision+1)
      head = next
      return ms
    }
    const delta = name => ({nodes:{[key]:{name}}})
    await write(delta('layer-B'))
    const after = head.hash
    assert.notEqual(before, after)
    await write(delta('layer-A'))
    const samples = { upsert:[], properties:[] }
    for (let pass=0;pass<4;pass++) {
      for (const kind of ['upsert','properties','properties','upsert']) {
        const name = head.hash === before ? 'layer-B' : 'layer-A'
        const request = kind === 'properties' ? delta(name) : {nodes:{},upsertedNodes:{[key]:{...nodes[key],name}}}
        samples[kind].push(await write(request))
        assert.equal(head.hash, name === 'layer-B' ? after : before)
      }
    }
    await write(delta('编辑后的名称'))
    const batch = await store.request('workspace.nodes',{id,revision:head.revision,nodeIds:[key]})
    assert.equal(batch.nodes[key].name,'编辑后的名称')
    await write(delta('layer-A'))
    const opened=await store.request('workspace.open',{id})
    assert.equal(opened.hash,before)
    assert.deepEqual(opened.document,document)
    if (process.env.FUTUREOX_MEASURE_INCREMENTAL === '1') t.diagnostic(JSON.stringify(samples))
  })

test('warm multi-row edits keep public asset bytes and private node spans aligned after shifted header fields',
  {skip: !process.env.FUTUREOX_BACKEND_TEST_BINARY}, async t => {
    const { readFile } = await import('node:fs/promises')
    const root = await createTestScratch('delta-assets-')
    const store = new Sidecar(process.env.FUTUREOX_BACKEND_TEST_BINARY, path.join(root.root,'recovery'), {
      workspaceDb:path.join(root.root,'workspace.sqlite3'), catalogDb:path.join(root.root,'catalog.sqlite3') })
    t.after(async () => { await store.stop(); await root.remove() })
    const image = 'data:image/png;base64,' + (await readFile(new URL('../../design-client/public/branding/apple-touch-icon.png',import.meta.url))).toString('base64')
    const id = randomUUID(), a = randomUUID(), b = randomUUID()
    // Start with a fractional width. The typed delta writes an f64, and
    // canonical JSON distinguishes an integer token from its .0 encoding.
    const make = key => ({id:key,kind:'rectangle',width:18.25,height:20,name:'original',
      fills:[{kind:'image',color:'#ff0000',image}], opaque:{extra:'保留'}})
    const doc = {id,schemaVersion:6,name:'asset test',pages:[{id:randomUUID(),name:'page',background:'#ffffff',children:[a,b]}],
      nodes:{[a]:make(a),[b]:make(b)}, data:'X'.repeat(1100000)}
    let head = await store.request('workspace.commit',{document:doc,expectedRevision:null,mutationId:randomUUID()})
    const original = head.hash
    const write = delta => store.request('workspace.commitDelta',{id,expectedRevision:head.revision,mutationId:randomUUID(),delta})
    for (let step=0;step<6;step++) {
      const reset = step%2===1
      const pages = reset ? doc.pages : [{ ...doc.pages[0], name:'另一个画板',children:[b,a] }]
      head = await write({name:reset?doc.name:'file',pages,nodes:{
        [a]:{name:reset?'original':'多语言', width:reset?18.25:18.75}, [b]:{name:reset?'original':'one'}
      }})
      const selected = await store.request('workspace.nodes',{id,revision:head.revision,nodeIds:[a,b]})
      for (const key of [a,b]) assert.equal(selected.nodes[key].fills[0].image,image)
      if(reset) assert.equal(head.hash,original)
      if(step===2) {
        const prior = head.hash
        await assert.rejects(write({nodes:{[a]:{width:-1}}}))
        assert.equal((await store.request('workspace.head',{id})).hash,prior)
      }
    }
    assert.deepEqual((await store.request('workspace.open',{id})).document,doc)
  })
