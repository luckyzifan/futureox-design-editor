import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {createPluginStorageHost} from '../src/plugin-storage-host.mjs'
const scopes = ['a', 'b', 'c', 'd'].map(ch => ch.repeat(64))
const snapshot=d=>[...d].sort()
for(const [older,newer] of [[[1],[2]],[[1,2],[3]],[[1],[1,2]],[[1,2],[2]],[[1,2],[]],[[1],[1]]]) {
 test('overlapping ordinary catalog rescans '+JSON.stringify({older,newer}),async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'futureox-catalog-reconcile-'))
  const registryPath=path.join(root,'registry.json'); let release, started
  const firstRead=new Promise(r=>{started=r});let first=true;const log=[]
  const host=createPluginStorageHost({folderScope:x=>x,registryPath,maxScopes:64,async request(m,p){
    if(m==='plugin.storage.read'&&p.operation.kind==='keys'){
      log.push(['purge',p.scope[0]])
      if(first&&p.scope===scopes[0]){first=false;started();await new Promise(r=>{release=r})}
      return []
    }
    return null
  }})
  try{
   await host.reconcileDeclaredScopes([scopes[0]])
   const old=host.reconcileDeclaredScopes(older.map(i=>scopes[i]))
   await firstRead
   const recent=host.reconcileDeclaredScopes(newer.map(i=>scopes[i]))
   // Let the second scan overlap, even when a fixed host deliberately serializes it.
   await new Promise(resolve => setImmediate(resolve)); release()
   await Promise.all([old,recent])
   const data=JSON.parse(await readFile(registryPath,'utf8'))
   assert.deepEqual(snapshot(data.declared),snapshot(newer.map(i=>scopes[i])))
   assert.deepEqual(snapshot(data.known),snapshot(newer.map(i=>scopes[i])))
   assert.deepEqual(log.map(([, id]) => id), ['a', ...older.filter(i => !newer.includes(i)).map(i => scopes[i][0])])
  }finally{await rm(root,{recursive:true,force:true})}
 })
}

test('a failed old cleanup is retried by the queued catalog scan', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-catalog-retry-'))
  const registryPath = path.join(root, 'registry.json')
  const reports = []
  let first = true, release, started
  const entered = new Promise(resolve => { started = resolve })
  const host = createPluginStorageHost({
    folderScope: value => value, registryPath,
    reportError: operation => reports.push(operation),
    async request(method, params) {
      if (method === 'plugin.storage.read' && params.scope === scopes[0] && first) {
        first = false; started()
        await new Promise(resolve => { release = resolve })
        throw Error('temporarily unavailable')
      }
      return []
    },
  })
  try {
    await host.reconcileDeclaredScopes([scopes[0]])
    const old = host.reconcileDeclaredScopes([scopes[1]])
    await entered
    const recent = host.reconcileDeclaredScopes([scopes[2]])
    await new Promise(resolve => setImmediate(resolve))
    release()
    assert.deepEqual(await old, [])
    assert.deepEqual(await recent, [scopes[0], scopes[1]])
    const saved = JSON.parse(await readFile(registryPath, 'utf8'))
    assert.deepEqual(saved.declared, [scopes[2]])
    assert.deepEqual(saved.known, [scopes[2]])
    assert.deepEqual(reports, ['plugin-storage-reconcile'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('queued catalog scans await LRU eviction cleanup before persisting the latest scope set', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-catalog-lru-'))
  const registryPath = path.join(root, 'registry.json')
  const requests = []
  let release, started
  const entered = new Promise(resolve => { started = resolve })
  let block = true
  const host = createPluginStorageHost({
    folderScope: value => value, registryPath, maxScopes: 2,
    async request(method, params) {
      if (method === 'plugin.storage.read' && params.operation.kind === 'keys') {
        requests.push(params.scope[0])
        if (block && params.scope === scopes[0]) {
          block = false
          started()
          await new Promise(resolve => { release = resolve })
        }
        return []
      }
      return null
    },
  })
  try {
    await host.reconcileDeclaredScopes([scopes[0]])
    const adHoc = host.begin({ folderGrant: scopes[1] })
    host.end(adHoc)
    const old = host.reconcileDeclaredScopes([])
    await entered
    const recent = host.reconcileDeclaredScopes([scopes[2], scopes[3]])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(requests, ['a'])
    release()
    await Promise.all([old, recent])
    const saved = JSON.parse(await readFile(registryPath, 'utf8'))
    assert.deepEqual(snapshot(saved.declared), snapshot([scopes[2], scopes[3]]))
    assert.deepEqual(snapshot(saved.known), snapshot([scopes[2], scopes[3]]))
    assert.deepEqual(requests, ['a', 'b'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('#5374 terminal storage drain waits for queued reconcile and registry persistence', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-drain-'))
  const registryPath = path.join(root, 'registry.json')
  let release, started
  const entered = new Promise(resolve => { started = resolve })
  const host = createPluginStorageHost({
    folderScope: value => value, registryPath,
    async request(method, params) {
      if (method === 'plugin.storage.read' && params.scope === scopes[0]) {
        started()
        await new Promise(resolve => { release = resolve })
      }
      return []
    },
  })
  try {
    await host.reconcileDeclaredScopes([scopes[0]])
    const next = host.reconcileDeclaredScopes([scopes[1]])
    await entered
    let finished = false
    const draining = host.flush().then(() => { finished = true })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(finished, false)
    release()
    await next
    await draining
    const saved = JSON.parse(await readFile(registryPath, 'utf8'))
    assert.deepEqual(saved.declared, [scopes[1]])
    assert.deepEqual(saved.known, [scopes[1]])
    assert.equal(finished, true)
  } finally { await rm(root, { recursive: true, force: true }) }
})
