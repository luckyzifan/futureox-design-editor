import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parsePrepareWorktreeArgs } from './prepare-worktree.mjs'
import { seedMacRenderer } from './lib/mac-renderer-seed.mjs'
import { writeDesktopFixture } from '../frontend/design-desktop/test/desktop-build-fixture.mjs'
import { nativeArtifactHashes, nativeBuildContext } from '../frontend/design-desktop/scripts/build-native-reuse.mjs'

test('Mac desktop seeding is explicit, skips Cargo, and rejects ambiguous requests', () => {
  const flag = '--mac-renderer-from=./mac'
  assert.equal(parsePrepareWorktreeArgs([]).skipCargo, false)
  const opts = parsePrepareWorktreeArgs([flag])
  assert.equal(opts.macRendererFrom, path.resolve('./mac'))
  assert.equal(opts.skipCargo, true)
  assert.throws(() => parsePrepareWorktreeArgs([flag, flag]), /nonempty/)
  assert.throws(() => parsePrepareWorktreeArgs(['--mac-renderer-from=']), /nonempty/)
  assert.throws(() => parsePrepareWorktreeArgs([flag, '--profile=release']), /desktop-dev/)
})

const mac = { skip: process.platform !== 'darwin' }
async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-renderer-seed-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source'), worktree = path.join(root, 'other')
  const git = (...args) => execFileSync('git', args, { stdio: 'pipe' })
  git('init', '-q', source)
  git('-C',source,'-c','user.name=fixture','-c','user.email=fixture@localhost','commit','--allow-empty','--no-gpg-sign','-qm','fixture')
  git('-C',source,'worktree','add','--detach','-q',worktree)
  const { output, files, manifest } = await writeDesktopFixture(source)
  const dest = (await writeDesktopFixture(worktree)).output
  await rm(dest,{recursive:true})
  for (const file of files.filter(f => /^(bin|sidecar)\//.test(f))) await chmod(path.join(output,file),0o755)
  manifest.profile = 'desktop-dev'
  manifest.nativeReuse = { context:nativeBuildContext(), files:nativeArtifactHashes(output) }
  await writeFile(path.join(output,'build-manifest.json'),JSON.stringify(manifest))
  const run = () => seedMacRenderer({source,worktree})
  const clean = async () => {
    await assert.rejects(lstat(dest), {code:'ENOENT'})
    assert.equal((await readdir(path.dirname(dest))).some(name=>name.startsWith('.renderer-seed-')),false)
  }
  return {source, worktree, output, dest, manifest, run, clean}
}

test('a renderer change may seed verified native files without certifying the new UI',mac,async t=>{
  const {worktree,output,dest,run}=await setup(t)
  await writeFile(path.join(worktree,'frontend/design-client/src/local.ts'),'export const local = true')
  assert.deepEqual(await run(),{nativeReused:true, rendererBuildRequired:true})
  const bytes=await readFile(path.join(output,'build-manifest.json'))
  assert.deepEqual(await readFile(path.join(dest,'build-manifest.json')),bytes)
  await writeFile(path.join(dest,'main.mjs'),'local change')
  await assert.rejects(run(),/existing/)
  assert.equal(await readFile(path.join(dest,'main.mjs'),'utf8'),'local change')
  assert.equal(await readFile(path.join(output,'main.mjs'),'utf8'),'generated fixture')
})
test('changed native inputs and unexpected links leave the destination empty',mac,async t=>{
  const {worktree,output,run,clean}=await setup(t)
  const link=path.join(output,'unexpected')
  await symlink('main.mjs',link)
  await assert.rejects(run(),/Unexpected/)
  await clean()
  await rm(link)
  await writeFile(path.join(worktree,'design-studio/Cargo.toml'),'changed')
  await assert.rejects(run(),/Native inputs/)
  await clean()
})
test('reject stale addons, changed contexts and incorrect binaries',mac,async t=>{
  const {source,output,manifest,run,clean}=await setup(t)
  const dir=path.join(source,'design-studio/target/desktop-dev')
  await mkdir(dir,{recursive:true})
  const addon=path.join(output,'bin/design-desktop-napi.node')
  await writeFile(addon,'stale')
  await writeFile(path.join(dir,'libfutureox_design_desktop_napi.dylib'),'current')
  await assert.rejects(run(),{code:'ERR_ASSERTION'})
  await clean()
  await rm(addon)
  const file=path.join(output,'build-manifest.json')
  await writeFile(file,JSON.stringify({...manifest,nativeReuse:{...manifest.nativeReuse,context:'other'}}))
  await assert.rejects(run(),/current local/)
  await writeFile(file,JSON.stringify(manifest))
  await writeFile(path.join(output,'bin/design-render'),'altered')
  await assert.rejects(run(),/current local/)
  await clean()
})

test('reject a subdirectory or the same checkout as a build source',mac,async t=>{
  const {source,worktree,clean}=await setup(t)
  await assert.rejects(seedMacRenderer({source,worktree:source}),/distinct worktrees/)
  await assert.rejects(seedMacRenderer({source:path.join(source,'frontend'),worktree}),/worktree root/)
  await clean()
})
