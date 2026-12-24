import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir,mkdtemp,readFile,readdir,rm,symlink,stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHostErrorReporter,HOST_ERROR_LOG_FILENAME } from '../src/host-error-log.mjs'
test('opt-in host log recovers after transient destination failure and preserves bounded events',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'futureox-hostlog-5436-'));t.after(()=>rm(root,{recursive:true,force:true}))
 const directory=path.join(root,'log'),file=path.join(directory,HOST_ERROR_LOG_FILENAME)
 await mkdir(directory,{mode:0o700});await mkdir(file,{mode:0o700})
 const sinkCalls=[];let now=100
 const report=createHostErrorReporter({enabled:true,directory,now:()=>now,sink:{warn:v=>sinkCalls.push(v),error:v=>sinkCalls.push(v)}})
 report('startup');assert.deepEqual(await readdir(directory),[HOST_ERROR_LOG_FILENAME]);assert.equal(sinkCalls.length,1)
 await rm(file,{recursive:true})
 now=101;report('window-open');assert.deepEqual(await readdir(directory),[])
 now=6000;report('plugin-scan')
 assert.equal(sinkCalls.length,3)
 const data=JSON.parse(await readFile(file,'utf8'))
 assert.deepEqual(data.entries.map(e=>e.operation),['startup','window-open','plugin-scan'])
 assert.deepEqual(await readdir(directory),[HOST_ERROR_LOG_FILENAME])
 const info = await stat(file)
 assert.ok(info.isFile())
 if (process.platform !== 'win32') assert.equal(info.mode&0o777,0o600)
})
test('default-off and unsafe linked destination remain fail closed', {skip:process.platform==='win32'},async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'futureox-hostlog-unsafe-'));t.after(()=>rm(root,{recursive:true,force:true}))
 const real=path.join(root,'real'),link=path.join(root,'link');await mkdir(real,{mode:0o700});await symlink(real,link)
 let now=100;const sink={warn(){},error(){}}
 const report=createHostErrorReporter({enabled:true,directory:link,now:()=>now,sink});report('startup');now=10000;report('window-open');assert.deepEqual(await readdir(real),[])
 await rm(link);await mkdir(link,{mode:0o700});now=20000;report('shutdown');assert.deepEqual(await readdir(link),[])
 const disabled=createHostErrorReporter({enabled:false,directory:real,now:()=>now,sink});disabled('startup');assert.deepEqual(await readdir(real),[])
})
