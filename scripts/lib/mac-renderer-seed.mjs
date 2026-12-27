// Explicit, local-only fast path for a new renderer worktree. The source
// manifest stays intact: a renderer delta still requires the normal build.
import { execFileSync } from 'node:child_process'
import { deepStrictEqual } from 'node:assert'
import { lstat, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { isCurrentDesktopBuild } from '../../frontend/design-desktop/scripts/build-inputs.mjs'
import { nativeBuildContext } from '../../frontend/design-desktop/scripts/build-native-reuse.mjs'
import { hashReadonlyFile } from '../../frontend/design-desktop/scripts/release-package-resources.mjs'

const desktop = 'frontend/design-desktop'
function common(root) {
  const [worktree, shared] = execFileSync('git',
    ['-C', root, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'],
    { encoding: 'utf8' }).trimEnd().split('\n')
  if (worktree !== root || !shared) throw new Error('Expected a Git worktree root')
  return shared
}

async function absent(file) {
  try { await lstat(file) } catch (error) {
    if (error.code === 'ENOENT') return true
    throw error
  }
  return false
}

export async function seedMacRenderer({ source, worktree }) {
  if (process.platform !== 'darwin') throw new Error('Mac renderer reuse requires macOS')
  const [from, to] = await Promise.all([realpath(source), realpath(worktree)])
  if (from === to || common(from) !== common(to)) throw new Error('Expected distinct worktrees of the same repository')
  const src = path.join(from, desktop, 'dist'), dest = path.join(to, desktop, 'dist')
  if (!(await absent(dest))) throw new Error('Refusing to replace an existing desktop output')
  if (await realpath(src) !== src || await realpath(path.dirname(dest)) !== path.dirname(dest))
    throw new Error('Expected regular desktop build directories')
  const options = { expectedProfile:'desktop-dev', expectedPlatform:'darwin', expectedArch:process.arch, expectedTarget:null }
  const context = nativeBuildContext()
  const donor = await isCurrentDesktopBuild(path.join(from, desktop), options, context)
  if (!donor.current || !donor.manifest?.nativeReuse) throw new Error('A current local desktop-dev build is required')
  const tmp = await mkdtemp(path.join(path.dirname(dest), '.renderer-seed-'))
  const staged = path.join(tmp, 'dist')
  try {
    execFileSync('/bin/cp', ['-cR',src,staged], {stdio:'pipe'})
    // Reject links, devices and FIFOs. Nothing in the clone can redirect a
    // subsequent build back into the donor or out of the destination.
    if (execFileSync('/usr/bin/find', [staged,'!', '-type','d','!', '-type','f','-print','-quit']).length)
      throw new Error('Unexpected desktop build entry')
    const clone = await isCurrentDesktopBuild(path.join(to, desktop), {...options,output:staged}, context)
    const reuse = clone.current ? clone.manifest.nativeReuse : clone.nativeReuse
    if (!reuse) throw new Error('Native inputs differ; prepare a regular worktree instead')
    deepStrictEqual(reuse,donor.manifest.nativeReuse)
    // The optional local development addon is outside the packaged file list.
    const addon = path.join(staged,'bin','design-desktop-napi.node')
    if (!await absent(addon)) deepStrictEqual(hashReadonlyFile(addon),
      hashReadonlyFile(path.join(from,'design-studio/target/desktop-dev/libfutureox_design_desktop_napi.dylib')))
    if (!await absent(dest)) throw new Error('Desktop output changed during preparation')
    await rename(staged,dest)
    return {nativeReused:true, rendererBuildRequired:!clone.current}
  } finally {
    await rm(tmp,{recursive:true,force:true})
  }
}
