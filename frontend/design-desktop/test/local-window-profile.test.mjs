import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import {
  LOCAL_WINDOW_OWNER_MARKER,
  cleanupLocalWindowProfile,
  createLocalWindowProfile,
  resolveContainedLocalWindowProfile,
  sweepOrphanedLocalWindowProfiles,
} from '../src/local-window-profile.mjs'

function makeScratch(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'futureox-local-window-profile-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('createLocalWindowProfile writes owner marker and cleanupLocalWindowProfile removes it cleanly (#2316)', t => {
  const workspace = makeScratch(t)
  const { root, profile } = createLocalWindowProfile(workspace, { pid: process.pid, now: 123456 })
  assert.equal(root, workspace)
  assert.equal(path.dirname(profile), workspace)
  assert.match(path.basename(profile), /^local-window-/)
  const marker = JSON.parse(readFileSync(path.join(profile, LOCAL_WINDOW_OWNER_MARKER), 'utf8'))
  assert.equal(marker.pid, process.pid)
  assert.equal(marker.createdAt, 123456)

  // Simulate Chromium cache directories left inside the temp profile.
  mkdirSync(path.join(profile, 'GPUPersistentCache'), { recursive: true })
  writeFileSync(path.join(profile, 'GPUPersistentCache', 'cache.bin'), 'bytes')

  assert.equal(cleanupLocalWindowProfile(workspace, profile), true)
  assert.equal(existsSync(profile), false)
})

test('resolveContainedLocalWindowProfile and cleanup fail closed against symlinks, escapes, and non-profile paths (#2316)', t => {
  const outer = makeScratch(t)
  const workspace = path.join(outer, 'workspace')
  const external = path.join(outer, 'external-sensitive')
  mkdirSync(workspace)
  mkdirSync(external)
  writeFileSync(path.join(external, 'keep.txt'), 'precious')
  const normalSubdir = path.join(workspace, 'recovery')
  mkdirSync(normalSubdir)
  const { profile } = createLocalWindowProfile(workspace, { pid: 999999 })
  const nested = path.join(profile, 'local-window-nested')
  mkdirSync(nested)

  // Symlink named `local-window-evil` pointing outside workspace must NEVER be deleted.
  const evilLink = path.join(workspace, 'local-window-evil')
  symlinkSync(external, evilLink)
  assert.equal(resolveContainedLocalWindowProfile(workspace, evilLink), null)
  assert.equal(cleanupLocalWindowProfile(workspace, evilLink), false)
  assert.equal(existsSync(path.join(external, 'keep.txt')), true)

  // Traversal, workspace root itself, unrelated dir, and nested dir are all rejected.
  assert.equal(resolveContainedLocalWindowProfile(workspace, workspace), null)
  assert.equal(cleanupLocalWindowProfile(workspace, workspace), false)
  assert.equal(cleanupLocalWindowProfile(workspace, normalSubdir), false)
  assert.equal(cleanupLocalWindowProfile(workspace, nested), false)
  assert.equal(cleanupLocalWindowProfile(workspace, path.join(workspace, '..', 'external-sensitive')), false)
  assert.equal(existsSync(normalSubdir), true)
  assert.equal(existsSync(nested), true)
  assert.equal(existsSync(path.join(external, 'keep.txt')), true)

  // Symlinked workspace root itself fails closed.
  const rootLink = path.join(outer, 'workspace-link')
  symlinkSync(workspace, rootLink)
  assert.equal(resolveContainedLocalWindowProfile(rootLink, profile), null)
  assert.equal(cleanupLocalWindowProfile(rootLink, profile), false)
  assert.equal(existsSync(profile), true)
})

test('sweepOrphanedLocalWindowProfiles removes dead and stale profiles while keeping live, current, fresh, and symlink entries (#2316)', t => {
  const outer = makeScratch(t)
  const workspace = path.join(outer, 'workspace')
  const external = path.join(outer, 'external')
  mkdirSync(workspace)
  mkdirSync(external)
  writeFileSync(path.join(external, 'keep.txt'), 'keep')
  writeFileSync(path.join(workspace, 'workspace.sqlite3'), 'db')

  const now = 1_700_000_010_000
  const liveOther = createLocalWindowProfile(workspace, { pid: 4242, now })
  const deadPeer = createLocalWindowProfile(workspace, { pid: 987654, now })
  const current = createLocalWindowProfile(workspace, { pid: 1111, now })

  // Legacy unmarked directory left from an earlier session (older than grace window).
  const legacyOld = path.join(workspace, 'local-window-legacy1')
  mkdirSync(legacyOld)
  const oldTime = new Date(now - 60_000)
  utimesSync(legacyOld, oldTime, oldTime)

  // Unmarked directory created moments ago (within grace window) must be spared.
  const unmarkedFresh = path.join(workspace, 'local-window-fresh1')
  mkdirSync(unmarkedFresh)
  const freshTime = new Date(now - 100)
  utimesSync(unmarkedFresh, freshTime, freshTime)

  // Symlink masquerading as local-window-* must be ignored and target untouched.
  const evilLink = path.join(workspace, 'local-window-link1')
  symlinkSync(external, evilLink)

  const result = sweepOrphanedLocalWindowProfiles(workspace, {
    currentProfile: current.profile,
    selfPid: 1111,
    isAlive: pid => pid === 4242,
    now,
    unmarkedGraceMs: 2000,
  })

  assert.deepEqual(result.removed.sort(), [path.basename(deadPeer.profile), 'local-window-legacy1'].sort())
  assert.equal(existsSync(deadPeer.profile), false)
  assert.equal(existsSync(legacyOld), false)
  assert.equal(existsSync(liveOther.profile), true)
  assert.equal(existsSync(current.profile), true)
  assert.equal(existsSync(unmarkedFresh), true)
  assert.equal(existsSync(path.join(external, 'keep.txt')), true)
  assert.equal(existsSync(path.join(workspace, 'workspace.sqlite3')), true)
})

test('main.mjs wires peer profile creation, darwin window-all-closed shutdown, child exit sweep, and startup/shutdown sweep (#2316)', () => {
  const mainSource = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(mainSource, /createLocalWindowProfile\(process\.env\.FORMA_LOCAL_WORKSPACE_ROOT\)/)
  assert.match(mainSource, /window-all-closed.*peerWindowId !== undefined/)
  assert.match(mainSource, /child\.once\('exit',[\s\S]*sweepOrphanedLocalWindowProfiles\(workspaceRoot\)/)
  assert.match(mainSource, /workspaceRoot = selected\.storagePath\s+sweepOrphanedLocalWindowProfiles\(workspaceRoot\)/)
  assert.match(mainSource, /if \(peerProfilePath\) cleanupLocalWindowProfile\(workspaceRoot, peerProfilePath\)\s+else sweepOrphanedLocalWindowProfiles\(workspaceRoot\)/)
})
