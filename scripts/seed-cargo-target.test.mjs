import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parseSeedArgs, seedCargoTarget, syncSeededMtimes } from './seed-cargo-target.mjs'

test('parseSeedArgs validates profile and rejects unknown flags', () => {
  assert.deepEqual(parseSeedArgs(['--profile=desktop-dev', '--source=/a', '--dest=/b']), {
    source: '/a',
    dest: '/b',
    profile: 'desktop-dev',
    help: false,
  })
  assert.throws(() => parseSeedArgs(['--profile=invalid']), /Invalid --profile/)
  assert.throws(() => parseSeedArgs(['--unknown']), /Unknown argument/)
})

test('seedCargoTarget clones only deps/build/.fingerprint without copying .cargo-lock and is idempotent', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'seed-cargo-test-'))
  try {
    const src = path.join(root, 'warm-target')
    const dst = path.join(root, 'wt-target')
    mkdirSync(path.join(src, 'desktop-dev', 'deps'), { recursive: true })
    mkdirSync(path.join(src, 'desktop-dev', 'build'), { recursive: true })
    mkdirSync(path.join(src, 'wasm32-unknown-unknown', 'desktop-dev', 'deps'), { recursive: true })
    writeFileSync(path.join(src, 'desktop-dev', '.cargo-lock'), 'locked')
    writeFileSync(path.join(src, 'desktop-dev', 'deps', 'libfoo.rlib'), 'rlib-bytes')
    writeFileSync(path.join(src, 'wasm32-unknown-unknown', 'desktop-dev', 'deps', 'libbar.rlib'), 'wasm-bytes')

    const calls = []
    const fakeClone = (from, to) => {
      calls.push([from, to])
      mkdirSync(to, { recursive: true })
      for (const file of ['libfoo.rlib', 'libbar.rlib']) {
        const candidate = path.join(from, file)
        try {
          writeFileSync(path.join(to, file), readFileSync(candidate))
          utimesSync(path.join(to, file), new Date(0), new Date(0))
        } catch {}
      }
      return 'test-cow'
    }

    const syncedAt = Date.UTC(2026, 11, 19, 8, 0, 0)
    const first = seedCargoTarget({ source: src, dest: dst, profile: 'desktop-dev', cloneImpl: fakeClone, mtimeNow: syncedAt })
    assert.equal(first.seeded, true)
    assert.equal(first.strategy, 'test-cow')
    assert.equal(calls.length, 3)
    assert.ok(first.syncedMtimes >= 2)
    assert.equal(statSync(path.join(dst, 'desktop-dev', 'deps', 'libfoo.rlib')).mtimeMs, syncedAt)
    assert.equal(readFileSync(path.join(dst, 'desktop-dev', 'deps', 'libfoo.rlib'), 'utf8'), 'rlib-bytes')
    assert.throws(() => readFileSync(path.join(dst, 'desktop-dev', '.cargo-lock')), /ENOENT/)

    // Second invocation skips already-seeded subdirectories
    const second = seedCargoTarget({ source: src, dest: dst, profile: 'desktop-dev', cloneImpl: fakeClone })
    assert.equal(second.seeded, false)
    assert.equal(calls.length, 3)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


test('syncSeededMtimes advances cloned files without following symlinks', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'seed-mtime-test-'))
  try {
    mkdirSync(path.join(root, 'nested'), { recursive: true })
    writeFileSync(path.join(root, 'nested', 'artifact'), 'x')
    utimesSync(path.join(root, 'nested', 'artifact'), new Date(0), new Date(0))
    const now = Date.UTC(2026, 11, 19, 9, 0, 0)
    assert.equal(syncSeededMtimes(root, now), 1)
    assert.equal(statSync(path.join(root, 'nested', 'artifact')).mtimeMs, now)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
