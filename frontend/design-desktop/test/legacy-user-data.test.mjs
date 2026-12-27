import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  LEGACY_MIGRATION_MARKER,
  planLegacyUserDataMigration,
  runLegacyUserDataMigration,
} from '../src/legacy-user-data.mjs'

// macOS tmpdir is a /private symlink; the appData/userData pair uses real paths.
function sandbox() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forma-legacy-'))
  return { root, appData: path.join(root, 'Application Support'), cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function legacyProfile(appData, name, { workspace = true, catalog = true, wal = false, recovery = false, windowState = false, caches = false, mtime } = {}) {
  const dir = path.join(appData, name)
  mkdirSync(dir, { recursive: true })
  const touch = (file, content) => {
    writeFileSync(file, content)
    if (mtime) utimesSync(file, mtime, mtime)
  }
  if (workspace) touch(path.join(dir, 'workspace-v1.sqlite3'), `ws:${name}`)
  if (wal) touch(path.join(dir, 'workspace-v1.sqlite3-wal'), `wal:${name}`)
  if (catalog) touch(path.join(dir, 'catalog-v1.sqlite3'), `cat:${name}`)
  if (recovery) {
    mkdirSync(path.join(dir, 'recovery-v1'))
    touch(path.join(dir, 'recovery-v1', 'r1.json'), '{}')
  }
  if (windowState) touch(path.join(dir, 'window-state-v1.json'), '{}')
  if (caches) {
    mkdirSync(path.join(dir, 'GPUPersistentCache'))
    touch(path.join(dir, 'Local State'), '{}')
  }
  return dir
}

test('first run under the new name carries durable stores forward and leaves caches behind', () => {
  const { appData, cleanup } = sandbox()
  try {
    const source = legacyProfile(appData, 'Forma Local', { wal: true, recovery: true, windowState: true, caches: true })
    const userData = path.join(appData, 'futureox-desgin')
    const result = runLegacyUserDataMigration(planLegacyUserDataMigration({ appData, userData }))
    assert.ok(result, 'a legacy profile with durable stores must migrate')
    assert.equal(result.source, source)
    assert.deepEqual(result.copied.sort(), [
      'catalog-v1.sqlite3',
      'recovery-v1',
      'window-state-v1.json',
      'workspace-v1.sqlite3',
      'workspace-v1.sqlite3-wal',
    ])
    assert.equal(readFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'utf8'), 'ws:Forma Local')
    assert.ok(existsSync(path.join(userData, 'recovery-v1', 'r1.json')))
    assert.ok(!existsSync(path.join(userData, 'GPUPersistentCache')), 'caches must not follow the rename')
    assert.ok(!existsSync(path.join(userData, 'Local State')), 'electron session state must not follow the rename')
    assert.ok(existsSync(path.join(userData, LEGACY_MIGRATION_MARKER)))
    assert.equal(
      planLegacyUserDataMigration({ appData, userData }),
      null,
      'the marker makes migration one-shot',
    )
    // The old profile is copied, never deleted.
    assert.ok(existsSync(path.join(source, 'workspace-v1.sqlite3')))
  } finally {
    cleanup()
  }
})

test('a live database in the new profile is never joined by a foreign WAL', () => {
  const { appData, cleanup } = sandbox()
  try {
    legacyProfile(appData, 'Forma', { wal: true, catalog: false })
    const userData = path.join(appData, 'futureox-desgin')
    mkdirSync(userData, { recursive: true })
    writeFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'new-profile')
    const result = runLegacyUserDataMigration(planLegacyUserDataMigration({ appData, userData }))
    assert.equal(result, null, 'nothing durable is missing, so nothing migrates')
    assert.equal(readFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'utf8'), 'new-profile')
    assert.ok(!existsSync(path.join(userData, 'workspace-v1.sqlite3-wal')), 'a WAL from another profile must never land beside a foreign database')
  } finally {
    cleanup()
  }
})

test('the most recently active legacy profile wins when several exist', () => {
  const { appData, cleanup } = sandbox()
  try {
    legacyProfile(appData, 'Forma', { mtime: new Date('2026-10-08T00:00:00Z') })
    const newest = legacyProfile(appData, 'Forma Local', { mtime: new Date('2026-10-12T00:00:00Z') })
    const userData = path.join(appData, 'futureox-desgin')
    const result = runLegacyUserDataMigration(planLegacyUserDataMigration({ appData, userData }))
    assert.equal(result.source, newest)
    assert.equal(readFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'utf8'), 'ws:Forma Local')
  } finally {
    cleanup()
  }
})

test('failed migration rolls back published files and rejects symlinked sources', () => {
  const { root, appData, cleanup } = sandbox()
  try {
    const source = legacyProfile(appData, 'Forma Local', { wal: true })
    const userData = path.join(appData, 'futureox-desgin')
    const plan = planLegacyUserDataMigration({ appData, userData })
    mkdirSync(userData, { recursive: true })
    writeFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'racing-target')
    assert.throws(() => runLegacyUserDataMigration(plan), err => err.code === 'EEXIST')
    assert.equal(readFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'utf8'), 'racing-target')
    assert.equal(existsSync(path.join(userData, 'catalog-v1.sqlite3')), false)
    assert.equal(existsSync(path.join(userData, LEGACY_MIGRATION_MARKER)), false)
    assert.equal(readdirSync(userData).some(name => name.endsWith('.tmp')), false)

    const linkedTarget = path.join(appData, 'futureox-desgin-linked')
    const victim = path.join(root, 'victim')
    writeFileSync(victim, 'must-not-copy')
    const linkedPlan = planLegacyUserDataMigration({ appData, userData: linkedTarget, productNames: ['Forma Local'] })
    rmSync(path.join(source, 'workspace-v1.sqlite3-wal'))
    symlinkSync(victim, path.join(source, 'workspace-v1.sqlite3-wal'))
    assert.throws(() => planLegacyUserDataMigration({ appData, userData: linkedTarget, productNames: ['Forma Local'] }), { code: 'ELOOP' })
    assert.throws(() => runLegacyUserDataMigration(linkedPlan), err => err.code === 'ELOOP')
    assert.equal(existsSync(path.join(linkedTarget, 'workspace-v1.sqlite3')), false)
    assert.equal(existsSync(path.join(linkedTarget, LEGACY_MIGRATION_MARKER)), false)
  } finally {
    cleanup()
  }
})

test('profiles without durable stores, markers in the target, and missing sources plan nothing', () => {
  const { appData, cleanup } = sandbox()
  try {
    legacyProfile(appData, 'Forma', { workspace: false, catalog: false, caches: true })
    const userData = path.join(appData, 'futureox-desgin')
    assert.equal(planLegacyUserDataMigration({ appData, userData }), null)
    mkdirSync(userData, { recursive: true })
    writeFileSync(path.join(userData, LEGACY_MIGRATION_MARKER), '{}')
    legacyProfile(appData, 'Forma Local')
    assert.equal(planLegacyUserDataMigration({ appData, userData }), null, 'a completed migration never re-runs')
    assert.equal(planLegacyUserDataMigration({ appData: userData, userData }), null)
  } finally {
    cleanup()
  }
})

test('migration skips a non-directory, rejects a dangling state and rejects nested recovery links atomically', t => {
  const { appData, cleanup } = sandbox()
  t.after(cleanup)
  const userData = path.join(appData, 'target')
  mkdirSync(appData)
  writeFileSync(path.join(appData, 'Forma Local'), 'file')
  const bad = legacyProfile(appData, 'Forma', { workspace: false, catalog: false })
  symlinkSync(path.join(appData, 'missing'), path.join(bad, 'window-state-v1.json'))
  assert.throws(() => planLegacyUserDataMigration({ appData, userData }), { code: 'ELOOP' })
  const source = legacyProfile(appData, 'Forma Preview', { recovery: true })
  const sub = path.join(source, 'recovery-v1', 'sub')
  mkdirSync(sub)
  const plan = planLegacyUserDataMigration({ appData, userData })
  symlinkSync(path.join(source, 'catalog-v1.sqlite3'), path.join(sub, 'leak.link'))
  assert.throws(() => planLegacyUserDataMigration({ appData, userData }), { code: 'ELOOP' })
  assert.throws(() => runLegacyUserDataMigration(plan), { code: 'ELOOP' })
  assert.equal(existsSync(userData), false)
})

test('newer linked window state cannot prevent migration of an intact older profile', () => {
  const { root, appData, cleanup } = sandbox()
  try {
    const valid = legacyProfile(appData, 'Forma Local', { mtime: new Date(1_600_000_000_000), windowState: true })
    const newer = legacyProfile(appData, 'Forma')
    const external = path.join(root, 'outside')
    writeFileSync(external, 'must-not-copy')
    symlinkSync(external, path.join(newer, 'window-state-v1.json'))
    const userData = path.join(appData, 'new')
    const plan = planLegacyUserDataMigration({ appData, userData })
    assert.equal(plan.source, valid)
    runLegacyUserDataMigration(plan)
    assert.equal(readFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'utf8'), 'ws:Forma Local')
    assert.equal(readFileSync(path.join(userData, 'window-state-v1.json'), 'utf8'), '{}')
  } finally { cleanup() }
})
