import assert from 'node:assert/strict'
import test from 'node:test'
import {chmod, mkdir, mkdtemp, realpath, readdir, readFile, stat, symlink, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createDiagnosticStore, browserDiagnosticAdapter, installDiagnosticHooks, isCancelledDiagnostic, DIAGNOSTIC_LIMIT, DIAGNOSTIC_BYTES, classifyDiagnostic, parseDiagnostics, parseDiagnosticExport, sanitizeDiagnostic, normalizeDiagnosticSeverity} from '../src/diagnostic-store.mjs'
import {diagnosticFileAdapter, writeDiagnosticExport} from '../src/diagnostic-file.mjs'
const opts = {random:()=>new Uint32Array([1,2]), delay:60000}

test('CPU: real local file survives store recreation and exports only approved schema', async t => {
 const dir=await mkdtemp(path.join(tmpdir(),'design-diagnostics-')); t.after(()=>rm(dir,{recursive:true,force:true}))
 const adapter=diagnosticFileAdapter(dir), store=createDiagnosticStore({...opts,adapter}); await store.ready
 const id=store.record({component:'import',code:'INVALID_DATA',message:'secret document',stack:'/home/private',token:'abc',requestId:'private-token'})
 await store.flush(); const again=createDiagnosticStore({...opts,adapter}); await again.ready
 assert.equal(again.snapshot().records[0].requestId,id); assert.equal(again.snapshot().records[0].code,'INVALID_DATA')
 const exported=again.exportJSON(); assert.ok(!exported.includes('secret'));assert.ok(!exported.includes('private'));assert.ok(!exported.includes('token'))
 assert.equal(JSON.parse(await readFile(path.join(dir,'local-errors-v1.json'),'utf8')).records.length,1)
})
test('mock browser storage: reload, storm retention, bounded serialized bytes', async()=>{
 const values=new Map();let writes=0
 const adapter=browserDiagnosticAdapter(()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>{writes++;values.set(key,value)}}))
 const store=createDiagnosticStore({...opts,adapter});await store.ready
 for(let i=0;i<2000;i++)store.record({component:'workspace',code:'STORAGE_ERROR'})
 await store.flush();assert.equal(writes,1);assert.equal(store.snapshot().records.length,DIAGNOSTIC_LIMIT);assert.equal(store.snapshot().dropped,1744)
 assert.ok([...values.values()][0].length<DIAGNOSTIC_BYTES)
 const reload=createDiagnosticStore({...opts,adapter});await reload.ready;assert.equal(reload.snapshot().dropped,1744)
 assert.equal(JSON.parse(reload.exportJSON()).records.length,256)
})
test('CPU: corrupt and oversized storage stays usable; invalid schema is rejected',async()=>{
 for(const raw of ['not json','{"schema":2,"records":[]}', 'x'.repeat(DIAGNOSTIC_BYTES+1)]){
  let saved
  const store=createDiagnosticStore({...opts,adapter:{read:()=>raw,write:value=>{saved=value}}});await store.ready
  assert.equal(store.snapshot().status,'session-only');store.record({code:'TIMEOUT'});await store.flush();assert.equal(parseDiagnostics(saved).records[0].code,'TIMEOUT')
 }
 assert.throws(()=>parseDiagnostics(JSON.stringify({schema:1,records:Array(257).fill({})})))
})
test('CPU: disk read is bounded and validates again at write boundary',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'design-diagnostics-'));t.after(()=>rm(dir,{recursive:true,force:true}))
 const adapter=diagnosticFileAdapter(dir)
 await writeFile(path.join(dir,'local-errors-v1.json'),'x'.repeat(DIAGNOSTIC_BYTES+1));await assert.rejects(adapter.read())
 await assert.rejects(adapter.write('broken'))
 await adapter.write(JSON.stringify({schema:1,records:[{code:'TIMEOUT',component:'/private/path',message:'secret',requestId:'secret'}]}))
 const text=await adapter.read();assert.ok(!text.includes('private'));assert.ok(!text.includes('secret'))
})
test('CPU: denied storage causes no retries or recursive error records',async()=>{
 let writes=0
 const store=createDiagnosticStore({...opts,delay:1,adapter:{read:()=>{throw Error('denied')},write:()=>{writes++;throw Error('quota')}}})
 await store.ready;store.record({code:'STORAGE_ERROR'});await store.flush();await new Promise(r=>setTimeout(r,15))
 assert.equal(writes,1);assert.equal(store.snapshot().records.length,1);assert.equal(store.snapshot().status,'session-only')
})
test('CPU: slow writer uses one in-flight snapshot and coalesces burst',async()=>{
 let release, writes=0,active=0,max=0
 const adapter={read:()=>null,write:async()=>{writes++;active++;max=Math.max(max,active);await new Promise(r=>{release=r});active--}}
 const store=createDiagnosticStore({...opts,adapter});await store.ready;store.record({code:'TIMEOUT'})
 const first=store.flush();await new Promise(r=>setImmediate(r))
 for(let i=0;i<1000;i++)store.record({code:'TIMEOUT'})
 assert.equal(writes,1);release();await first
 const second=store.flush();await new Promise(r=>setImmediate(r));release();await second
 assert.equal(writes,2);assert.equal(max,1);assert.equal(store.snapshot().records.length,256)
})
test('mock browser events: uncaught/rejection capture and pagehide flush; cleanup removes hooks',async()=>{
 const target=new EventTarget();let raw
 const store=createDiagnosticStore({...opts,adapter:{read:()=>null,write:value=>{raw=value}}});await store.ready
 const remove=installDiagnosticHooks(target,store)
 const error=new Event('error');error.error={name:'QuotaExceededError',message:'secret'};target.dispatchEvent(error)
 const rejection=new Event('unhandledrejection');rejection.reason='token-secret';target.dispatchEvent(rejection)
 target.dispatchEvent(new Event('pagehide'));await store.flush()
 assert.deepEqual(JSON.parse(raw).records.map(x=>x.code),['QUOTA_EXCEEDED','UNHANDLED_REJECTION'])
 const cancelled=new Event('error');cancelled.error='PREVIEW_CANCELLED';target.dispatchEvent(cancelled)
 assert.equal(store.snapshot().records.length,2)
 remove();target.dispatchEvent(new Event('error'));assert.equal(store.snapshot().records.length,2)
 assert.equal(isCancelledDiagnostic('PREVIEW_CANCELLED'),true)
 assert.equal(isCancelledDiagnostic(Object.assign(new Error('PREVIEW_CANCELLED: old frame'),{code:'PREVIEW_CANCELLED'})),true)
 assert.equal(isCancelledDiagnostic('error PREVIEW_CANCELLED elsewhere'),false)
 assert.equal(isCancelledDiagnostic(new Proxy({}, {get(){throw Error('hostile')}})),false)
 assert.equal(classifyDiagnostic({name:'SecurityError'}),'PERMISSION_DENIED')
 assert.equal(classifyDiagnostic({code:'DOCUMENT_TOO_LARGE'}),'QUOTA_EXCEEDED')
 assert.equal(classifyDiagnostic({code:'WORKSPACE_STORAGE_FULL'}),'QUOTA_EXCEEDED')
 assert.equal(classifyDiagnostic({code:'EACCES'}),'PERMISSION_DENIED')
 assert.equal(classifyDiagnostic({code:'SOURCE_UNAVAILABLE'}),'NOT_FOUND')
 assert.equal(classifyDiagnostic({code:'MEMORY_LIMIT'}),'OUT_OF_MEMORY')
})
test('CPU: errors during initial read merge with prior records, hostile error getters cannot recurse', async()=>{
 let load, raw
 const store=createDiagnosticStore({...opts,adapter:{read:()=>new Promise(resolve=>{load=resolve}),write:value=>{raw=value}}})
 await new Promise(resolve=>setImmediate(resolve))
 store.record({component:'runtime',code:'UNCAUGHT_ERROR'})
 load(JSON.stringify({schema:1,dropped:4,records:[{time:1,component:'import',code:'INVALID_DATA'}]}))
 await store.ready;await store.flush()
 assert.deepEqual(JSON.parse(raw).records.map(row=>row.code),['INVALID_DATA','UNCAUGHT_ERROR'])
 assert.equal(store.snapshot().dropped,4)
 assert.equal(classifyDiagnostic(new Proxy({}, {get(){throw Error('hostile')}})),'OPERATION_FAILED')
 assert.equal(classifyDiagnostic({name:'__proto__'}),'OPERATION_FAILED')
})
test('#4860 clear empties records, dropped count and persisted storage', async()=>{
 const values=new Map()
 const adapter=browserDiagnosticAdapter(()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)}}))
 const store=createDiagnosticStore({...opts,adapter});await store.ready
 store.record({component:'workspace',code:'STORAGE_ERROR'})
 await store.flush();assert.equal(store.snapshot().records.length,1)
 store.clear();assert.equal(store.snapshot().records.length,0);assert.equal(store.snapshot().dropped,0)
 await store.flush()
 const reload=createDiagnosticStore({...opts,adapter});await reload.ready
 assert.equal(reload.snapshot().records.length,0);assert.equal(reload.snapshot().dropped,0)
})

test('CPU: concurrent diagnostic file writes use unique temp files without ENOENT or leftover .tmp (#2635)', async t => {
 const dir = await mkdtemp(path.join(tmpdir(), 'design-diagnostics-concurrent-'))
 t.after(() => rm(dir, { recursive: true, force: true }))
 const adapter = diagnosticFileAdapter(dir)
 await Promise.all(Array.from({ length: 16 }, (_, i) =>
  adapter.write(JSON.stringify({ schema: 1, dropped: i, records: [{ time: i + 1, severity: 'error', component: 'workspace', code: 'STORAGE_ERROR' }] }))
 ))
 const text = await adapter.read()
 const parsed = JSON.parse(text)
 assert.equal(parsed.schema, 1)
 assert.equal(parsed.records.length, 1)
 assert.equal(parsed.dropped, 15)
 const files = await readdir(dir)
 assert.deepEqual(files, ['local-errors-v1.json'])
})

test('CPU: diagnostic file adapter enforces owner-only modes, rejects symlinks and read creates nothing (#5984)', { skip: process.platform === 'win32' }, async t => {
 const root = await mkdtemp(path.join(tmpdir(), 'design-diagnostics-modes-'))
 t.after(() => rm(root, { recursive: true, force: true }))
 const dir = path.join(root, 'diagnostics')
 const adapter = diagnosticFileAdapter(dir)
 assert.equal(await adapter.read(), null)
 await assert.rejects(stat(dir), { code: 'ENOENT' })
 const record = JSON.stringify({ schema: 1, dropped: 0, records: [{ time: 1, component: 'workspace', code: 'STORAGE_ERROR', severity: 'warning' }] })
 await adapter.write(record)
 const file = path.join(dir, 'local-errors-v1.json')
 assert.equal((await stat(dir)).mode & 0o777, 0o700)
 assert.equal((await stat(file)).mode & 0o777, 0o600)
 assert.deepEqual(await readdir(dir), ['local-errors-v1.json'])
 await chmod(dir, 0o755); await chmod(file, 0o644)
 await adapter.read()
 assert.equal((await stat(dir)).mode & 0o777, 0o700)
 assert.equal((await stat(file)).mode & 0o777, 0o600)
 await chmod(dir, 0o755); await chmod(file, 0o644)
 await adapter.write(await adapter.read())
 assert.equal((await stat(dir)).mode & 0o777, 0o700)
 assert.equal((await stat(file)).mode & 0o777, 0o600)
 const outside = path.join(root, 'outside'); await mkdir(outside, { mode: 0o700 })
 const linkedDir = path.join(root, 'linked'); await symlink(outside, linkedDir)
 const linkedAdapter = diagnosticFileAdapter(linkedDir)
 await assert.rejects(linkedAdapter.read())
 await assert.rejects(linkedAdapter.write(record))
 assert.deepEqual(await readdir(outside), [])
 await rm(file)
 const victim = path.join(root, 'victim.json'); await writeFile(victim, '{"keep":true}')
 await symlink(victim, file)
 await assert.rejects(adapter.read())
 await assert.rejects(adapter.write(record))
 assert.equal(await readFile(victim, 'utf8'), '{"keep":true}')
 assert.deepEqual(await readdir(dir), ['local-errors-v1.json'])
})

test('CPU: diagnostic exports preserve exportedAt, normalize warn severity and reject symlink targets (#5984)', { skip: process.platform === 'win32' }, async t => {
 const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'design-diagnostics-export-'))
 t.after(() => rm(dir, { recursive: true, force: true }))
 const now = Date.now()
 const raw = JSON.stringify({ schema: 1, exportedAt: 1700000000000, dropped: 3, records: [{ time: 1, severity: 'warn', component: 'desktop', code: 'HOST_ERROR', operation: 'window-state-save', message: 'secret', path: '/private' }] })
 const parsed = parseDiagnosticExport(raw, now)
 assert.deepEqual(Object.keys(parsed), ['schema', 'exportedAt', 'dropped', 'records'])
 assert.equal(parsed.exportedAt, 1700000000000)
 assert.equal(parsed.records[0].severity, 'warning')
 assert.ok(!JSON.stringify(parsed).includes('secret'))
 assert.equal(parseDiagnosticExport(JSON.stringify({ schema: 1, records: [] }), now).exportedAt, now)
 assert.throws(() => parseDiagnosticExport('broken'))
 assert.equal(normalizeDiagnosticSeverity('warn'), 'warning')
 assert.equal(normalizeDiagnosticSeverity('warning'), 'warning')
 assert.equal(normalizeDiagnosticSeverity('error'), 'error')
 assert.equal(sanitizeDiagnostic({ severity: 'warn' }).severity, 'warning')
 const target = path.join(dir, 'local-errors.json')
 await writeDiagnosticExport(target, raw)
 const text = await readFile(target, 'utf8')
 assert.equal(JSON.parse(text).exportedAt, 1700000000000)
 assert.ok(!text.includes('secret'))
 assert.equal((await stat(target)).mode & 0o777, 0o600)
 assert.deepEqual(await readdir(dir), ['local-errors.json'])
 const victim = path.join(dir, 'victim.json'); await writeFile(victim, 'keep')
 const link = path.join(dir, 'link.json'); await symlink(victim, link)
 await assert.rejects(writeDiagnosticExport(link, raw))
 assert.equal(await readFile(victim, 'utf8'), 'keep')
})

test('CPU: structured BUSY preserves pending dirty records and retries on the next flush (#6135)', async () => {
 let writes = 0, saved
 const adapter = { read: () => null, write: value => { writes++; if (writes === 1) throw Object.assign(new Error('busy'), { code: 'BUSY', message: 'secret /Volumes/private' }); saved = value } }
 const store = createDiagnosticStore({ ...opts, adapter, delay: 60000 })
 await store.ready
 const id = store.record({ component: 'storage', code: 'STORAGE_ERROR' })
 await store.flush()
 assert.equal(writes, 1)
 assert.equal(store.snapshot().status, 'pending')
 assert.equal(store.snapshot().records.length, 1)
 assert.equal(saved, undefined)
 await store.flush()
 assert.equal(writes, 2)
 assert.equal(store.snapshot().status, 'saved')
 assert.equal(parseDiagnostics(saved).records[0].requestId, id)
 assert.equal(saved.includes('secret'), false)
})

test('CPU: PERMISSION_DENIED is reported as host-disabled without retry storm (#6135, #7797)', async () => {
 let readDeniedWrites = 0
 const denied = Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' })
 const store = createDiagnosticStore({ ...opts, adapter: { read: () => { throw denied }, write: () => { readDeniedWrites++; throw denied } } })
 await store.ready
 assert.equal(store.snapshot().status, 'host-disabled')
 store.record({ component: 'storage', code: 'STORAGE_ERROR' })
 await store.flush()
 await new Promise(resolve => setTimeout(resolve, 15))
 assert.equal(readDeniedWrites, 0)
 assert.equal(store.snapshot().status, 'host-disabled')

 let writeDeniedWrites = 0
 const writeDeniedStore = createDiagnosticStore({ ...opts, adapter: { read: () => null, write: () => { writeDeniedWrites++; throw denied } } })
 await writeDeniedStore.ready
 writeDeniedStore.record({ component: 'storage', code: 'STORAGE_ERROR' })
 await writeDeniedStore.flush()
 assert.equal(writeDeniedWrites, 1)
 assert.equal(writeDeniedStore.snapshot().status, 'host-disabled')
 writeDeniedStore.record({ component: 'storage', code: 'TIMEOUT' })
 await writeDeniedStore.flush()
 await new Promise(resolve => setTimeout(resolve, 15))
 assert.equal(writeDeniedWrites, 1)
 assert.equal(writeDeniedStore.snapshot().status, 'host-disabled')
})

test('CPU: supplied host requestId is preserved and duplicate rows are coalesced (#5984)', async () => {
 let raw
 const store = createDiagnosticStore({ ...opts, adapter: { read: () => null, write: value => { raw = value } } })
 await store.ready
 const hostId = 'diag-0123456789abcdef-7'
 assert.equal(store.record({ time: 123, severity: 'warn', component: 'desktop', code: 'HOST_ERROR', operation: 'window-state-save', requestId: hostId }), hostId)
 assert.equal(store.record({ time: 124, severity: 'warning', component: 'desktop', code: 'HOST_ERROR', requestId: hostId }), undefined)
 const localId = store.record({ component: 'runtime', code: 'TIMEOUT', requestId: 'private-token' })
 assert.match(localId, /^diag-[a-f0-9]{16}-[0-9]+$/)
 const rows = store.snapshot().records
 assert.equal(rows.length, 2)
 assert.equal(rows[0].requestId, hostId)
 assert.equal(rows[0].severity, 'warning')
 assert.equal(rows[0].time, 123)
 assert.notEqual(rows[1].requestId, 'private-token')
 await store.flush()
})
