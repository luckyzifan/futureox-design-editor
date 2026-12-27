import test from 'node:test'
import { writeDesktopFixture } from './desktop-build-fixture.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

test('desktop package staging includes the preparation worker and its frame decoder',async()=>{
 const temporary=await mkdtemp(path.join(tmpdir(),'preparation-package-'))
 const root=path.join(temporary,'frontend/design-desktop')
 try{
  for(const directory of ['scripts','src','assets/branding','dist/renderer','node_modules/@electron/packager'])
   await mkdir(path.join(root,directory),{recursive:true})
  await cp(new URL('../../../scripts/fastscan.mjs',import.meta.url),path.join(temporary,'scripts/fastscan.mjs'))
  await cp(new URL('../scripts/build-inputs.mjs',import.meta.url),path.join(root,'scripts/build-inputs.mjs'))
  await cp(new URL('../scripts/build-native-reuse.mjs',import.meta.url),path.join(root,'scripts/build-native-reuse.mjs'))
  // build-inputs hashes through the shared repo-root scanner; the synthetic
  // checkout needs it too (self-contained, Node builtins only).
  await mkdir(path.join(temporary,'scripts'),{recursive:true})
  await cp(new URL('../../../scripts/fastscan.mjs',import.meta.url),path.join(temporary,'scripts/fastscan.mjs'))
  await cp(new URL('../scripts/package.mjs',import.meta.url),path.join(root,'scripts/package.mjs'))
  await cp(new URL('../scripts/install-sidecar.mjs',import.meta.url),path.join(root,'scripts/install-sidecar.mjs'))
  await cp(new URL('../scripts/package-source.mjs',import.meta.url),path.join(root,'scripts/package-source.mjs'))
  await cp(new URL('../scripts/mcp-bundle.mjs',import.meta.url),path.join(root,'scripts/mcp-bundle.mjs'))
  await cp(new URL('../scripts/release-package-resources.mjs',import.meta.url),path.join(root,'scripts/release-package-resources.mjs'))
  await cp(new URL('../../design-mcp/src',import.meta.url),path.join(temporary,'frontend/design-mcp/src'),{recursive:true})
  for (const name of ['LICENSE', 'NOTICE', 'LICENSES/MIT.txt','scripts/lib/project-license.mjs'])
   await cp(new URL('../../../'+name,import.meta.url),path.join(temporary,name))
  await mkdir(path.join(temporary,'docs'),{recursive:true})
  await cp(new URL('../../../docs/ELECTRON_LOCAL_MCP.md',import.meta.url),path.join(temporary,'docs/ELECTRON_LOCAL_MCP.md'))
  await cp(new URL('../package.json',import.meta.url),path.join(root,'package.json'))
   for(const name of ['preparation-worker.mjs','preparation-frame.mjs','app-identity.mjs','offline-font-pack.mjs','renderer-resources.mjs'])
   await cp(new URL('../src/'+name,import.meta.url),path.join(root,'src',name))
  const icon = 'branding/futureox-desgin.png'
  await cp(new URL('../assets/'+icon,import.meta.url),path.join(root,'assets',icon))
  // Execute the real staging script with only the external Electron packager
  // stubbed. No Electron download, native bundle or GUI is involved.
  await writeFile(path.join(root,'node_modules/@electron/packager/package.json'),JSON.stringify({type:'module',exports:'./index.mjs'}))
  await writeFile(path.join(root,'node_modules/@electron/packager/index.mjs'),'export async function packager(){return []}\n')
  const env={...process.env};delete env.ELECTRON_ZIP_DIR
  const stage = () => spawnSync(process.execPath, [path.join(root, 'scripts/package.mjs')], { encoding: 'utf8', env, timeout: 10000 })
  const sentinel = path.join(root, 'dist/package-app/keep')
  await mkdir(path.dirname(sentinel), { recursive: true })
  await writeFile(sentinel, 'prior staging')
  const unbuilt = stage()
  assert.notEqual(unbuilt.status, 0)
  assert.match(unbuilt.stderr, /Missing desktop build-manifest\.json/)
  const { files } = await writeDesktopFixture(temporary)
  const entry = path.join(temporary, 'frontend/design-client/prototype.html')
  await writeFile(entry, 'changed after build')
  const stale = stage()
  assert.notEqual(stale.status, 0)
  assert.match(stale.stderr, /stale/)
  assert.equal(await readFile(sentinel, 'utf8'), 'prior staging')
  await writeFile(entry, 'source')
  const result = stage()
  assert.equal(result.status,0,result.stderr||result.error?.message)
  for(const name of ['LICENSE','NOTICE','LICENSES/MIT.txt'])
   assert.deepEqual(await readFile(path.join(root,'dist/project-license',name)),await readFile(new URL('../../../'+name,import.meta.url)))
  assert.deepEqual(await readFile(path.join(root,'dist/package-app/assets',icon)),
   await readFile(new URL('../assets/'+icon,import.meta.url)))
  const staged=path.join(root,'dist/package-app/src')
  for(const name of ['preparation-worker.mjs','preparation-frame.mjs'])
   assert.deepEqual(await readFile(path.join(staged,name)),await readFile(path.join(root,'src',name)))
  const {NativePreparationFrame}=await import(pathToFileURL(path.join(staged,'preparation-frame.mjs')).href)
  assert.equal(new NativePreparationFrame().append(Buffer.from('FPR')),false)
  const list=JSON.parse(await readFile(path.join(root,'dist/package-app/resource-list.json'),'utf8'))
  assert.equal(list.formalRelease,false)
  assert.equal(list.signature,'not_run')
  assert.equal(list.role,'unsigned_development_bundle_inputs')
  assert.equal(list.profile,'debug')
  assert.equal(list.platform,process.platform)
  assert.equal(list.arch,process.arch)
  const worker=list.entries.find(entry=>entry.installPath==='app.asar/src/preparation-worker.mjs')
  assert.equal(worker.present,true)
  assert.equal(worker.kind,'js')
  assert.equal(worker.sha256,createHash('sha256').update(await readFile(path.join(staged,'preparation-worker.mjs'))).digest('hex'))
  const native = list.entries.filter(entry => entry.kind === 'native')
  const required = files.filter(name => name.startsWith('bin/') || name.startsWith('sidecar/') || name === 'futureox-noise-luts.v1.bin')
  assert.deepEqual(native.filter(entry => entry.present).map(entry => entry.installPath).sort(), required.sort())
  const suffix = process.platform === 'win32' ? '.exe' : ''
  assert.deepEqual(native.filter(entry => !entry.present).map(entry => entry.installPath), ['bin/ffmpeg' + suffix])
  assert.equal(await readFile(path.join(root,'dist/package-app/renderer/prototype.html'),'utf8'), 'generated fixture')
  const mcp=list.entries.find(entry=>entry.installPath==='design-mcp/src/server.mjs')
  assert.equal(mcp.present,true)
  assert.equal(mcp.sha256,createHash('sha256').update(await readFile(path.join(root,'dist/design-mcp/src/server.mjs'))).digest('hex'))
 }finally{await rm(temporary,{recursive:true,force:true})}
})
