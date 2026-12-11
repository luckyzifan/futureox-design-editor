import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parsePrepareWorktreeArgs, prepareIsolatedWorktree } from './prepare-worktree.mjs'

test('parsePrepareWorktreeArgs parses flags and rejects unknown options', () => {
  const parsed = parsePrepareWorktreeArgs(['--worktree=/tmp/wt', '--repo=/tmp/repo', '--profile=release', '--skip-cargo'])
  assert.equal(parsed.worktree, path.resolve('/tmp/wt'))
  assert.equal(parsed.repo, '/tmp/repo')
  assert.equal(parsed.profile, 'release')
  assert.equal(parsed.skipCargo, true)
  assert.throws(() => parsePrepareWorktreeArgs(['--bogus']), /Unknown argument/)
})

test('prepareIsolatedWorktree symlinks node_modules to main repo, hydrates WASM, seeds Cargo CoW, and refuses main repo self-target', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'prepare-wt-test-'))
  try {
    const mainRepo = path.join(root, 'main')
    const wt = path.join(root, 'wt-slot-1')
    for (const pkg of ['design-client', 'design-desktop', 'design-mcp']) {
      mkdirSync(path.join(mainRepo, 'frontend', pkg, 'node_modules', '.marker'), { recursive: true })
      mkdirSync(path.join(wt, 'frontend', pkg), { recursive: true })
    }
    mkdirSync(path.join(mainRepo, 'frontend/design-client/src/generated/design-kernel'), { recursive: true })
    writeFileSync(path.join(mainRepo, 'frontend/design-client/src/generated/design-kernel/design_kernel.js'), 'export {}')
    mkdirSync(path.join(mainRepo, 'frontend/design-client/public/kernel'), { recursive: true })
    writeFileSync(path.join(mainRepo, 'frontend/design-client/public/kernel/design_kernel_bg.wasm'), 'wasm')

    assert.throws(() => prepareIsolatedWorktree({ worktree: mainRepo, repo: mainRepo }), /Refusing to prepare primary repository/)

    const cloned = []
    let seedArgs = null
    const res = prepareIsolatedWorktree({
      worktree: wt,
      repo: mainRepo,
      profile: 'desktop-dev',
      cloneImpl: (src, dst) => {
        cloned.push([src, dst])
        mkdirSync(dst, { recursive: true })
        return 'fake-cow'
      },
      seedImpl: (args) => {
        seedArgs = args
        return { seeded: true, strategy: 'fake-cow' }
      },
    })

    assert.equal(res.linkedNodeModules.length, 3)
    for (const pkg of ['design-client', 'design-desktop', 'design-mcp']) {
      const link = path.join(wt, 'frontend', pkg, 'node_modules')
      assert.equal(lstatSync(link).isSymbolicLink(), true)
      assert.equal(readlinkSync(link), path.join(mainRepo, 'frontend', pkg, 'node_modules'))
    }
    assert.equal(res.hydratedWasm.length, 2)
    assert.equal(cloned.length, 2)
    assert.equal(seedArgs.dest, path.join(wt, 'design-studio', 'target'))
    assert.equal(res.cargo.seeded, true)

    // Idempotent second run does not re-link or re-clone
    const second = prepareIsolatedWorktree({
      worktree: wt,
      repo: mainRepo,
      skipCargo: true,
      cloneImpl: () => { throw new Error('should not re-clone') },
    })
    assert.deepEqual(second.linkedNodeModules, [])
    assert.deepEqual(second.hydratedWasm, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
