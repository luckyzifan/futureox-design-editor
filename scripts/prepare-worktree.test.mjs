import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parsePrepareWorktreeArgs, prepareIsolatedWorktree, stacksPrimaryCargoConfig, targetRustflags } from './prepare-worktree.mjs'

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
      assert.equal(realpathSync(link), realpathSync(path.join(mainRepo, 'frontend', pkg, 'node_modules')))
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
    assert.equal(res.cargo.stackedConfig, false)
    assert.equal(res.cargo.nativeReusable, true)
    assert.equal('CARGO_ENCODED_RUSTFLAGS' in res.recommendedEnv, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const CONFIG = [
  '[net]',
  'git-fetch-with-cli = true',
  '',
  '# Skip slow dsymutil archive bundling.',
  '[target.aarch64-apple-darwin]',
  'rustflags = ["-C", "split-debuginfo=unpacked"]',
  '',
  '[target.x86_64-pc-windows-msvc]',
  'rustflags = ["-C", "target-feature=+crt-static"]',
  '',
].join('\n')

test('a worktree nested in the primary checkout pins the host rustflags so the seeded native artifacts stay reusable', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'prepare-wt-nested-'))
  try {
    const mainRepo = path.join(root, 'main')
    const nested = path.join(mainRepo, '.local', 'worktrees', 'wt')
    const sibling = path.join(root, 'sibling')
    mkdirSync(path.join(mainRepo, '.cargo'), { recursive: true })
    mkdirSync(path.join(nested, '.cargo'), { recursive: true })
    mkdirSync(sibling, { recursive: true })
    // Git checks the same file out in the primary checkout and the worktree.
    writeFileSync(path.join(mainRepo, '.cargo', 'config.toml'), CONFIG)
    writeFileSync(path.join(nested, '.cargo', 'config.toml'), CONFIG)

    assert.equal(stacksPrimaryCargoConfig(nested, mainRepo), true)
    assert.equal(stacksPrimaryCargoConfig(sibling, mainRepo), false)
    assert.deepEqual(targetRustflags(CONFIG, 'aarch64-apple-darwin'), { supported: true, flags: ['-C', 'split-debuginfo=unpacked'] })
    // A target without a table gets no flags, so nothing doubles for it.
    assert.deepEqual(targetRustflags(CONFIG, 'x86_64-unknown-linux-gnu'), { supported: true, flags: null })

    const seedImpl = () => ({ seeded: true, strategy: 'fake-cow' })
    const res = prepareIsolatedWorktree({ worktree: nested, repo: mainRepo, hostTriple: 'aarch64-apple-darwin', seedImpl })
    assert.equal(res.cargo.stackedConfig, true)
    assert.equal(res.cargo.nativeReusable, true)
    assert.deepEqual(res.cargo.rustflags, ['-C', 'split-debuginfo=unpacked'])
    assert.equal(res.recommendedEnv.CARGO_ENCODED_RUSTFLAGS, '-C\x1fsplit-debuginfo=unpacked')
    // A target the config does not decorate needs no pin even when nested.
    const linux = prepareIsolatedWorktree({ worktree: nested, repo: mainRepo, hostTriple: 'x86_64-unknown-linux-gnu', seedImpl })
    assert.equal(linux.cargo.nativeReusable, true)
    assert.equal('CARGO_ENCODED_RUSTFLAGS' in linux.recommendedEnv, false)

    const outside = prepareIsolatedWorktree({ worktree: sibling, repo: mainRepo, hostTriple: 'aarch64-apple-darwin', seedImpl })
    assert.equal(outside.cargo.stackedConfig, false)
    assert.equal(outside.cargo.nativeReusable, true)
    assert.equal('CARGO_ENCODED_RUSTFLAGS' in outside.recommendedEnv, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rustflags the pin cannot reproduce are reported instead of overridden', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'prepare-wt-unsupported-'))
  try {
    const mainRepo = path.join(root, 'main')
    const nested = path.join(mainRepo, '.local', 'worktrees', 'wt')
    mkdirSync(path.join(mainRepo, '.cargo'), { recursive: true })
    mkdirSync(path.join(nested, '.cargo'), { recursive: true })
    writeFileSync(path.join(mainRepo, '.cargo', 'config.toml'), CONFIG)
    for (const text of [
      '[build]\nrustflags = ["-C", "x"]',
      "[target.'cfg(unix)']\nrustflags = [\"-C\", \"x\"]",
      '[target.aarch64-apple-darwin]\nrustflags = [\n  "-C",\n]',
      "[target.aarch64-apple-darwin]\nrustflags = ['-C', 'x']",
    ]) {
      assert.deepEqual(targetRustflags(text, 'aarch64-apple-darwin'), { supported: false }, text)
      writeFileSync(path.join(nested, '.cargo', 'config.toml'), text)
      const res = prepareIsolatedWorktree({ worktree: nested, repo: mainRepo, hostTriple: 'aarch64-apple-darwin', seedImpl: () => ({ seeded: true }) })
      assert.equal(res.cargo.nativeReusable, false, text)
      assert.match(res.cargo.note, /unsupported rustflags/)
      assert.equal('CARGO_ENCODED_RUSTFLAGS' in res.recommendedEnv, false)
    }
    // Without a host target the flags cannot be chosen either.
    writeFileSync(path.join(nested, '.cargo', 'config.toml'), CONFIG)
    const res = prepareIsolatedWorktree({ worktree: nested, repo: mainRepo, hostTriple: null, seedImpl: () => ({ seeded: true }) })
    assert.equal(res.cargo.nativeReusable, false)
    assert.match(res.cargo.note, /host target/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Windows preparation copies generated bindings into independent Unicode paths without Unix cp', { skip: process.platform !== 'win32' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'win-工作树 117-'))
  try {
    const repo = path.join(root, 'main')
    const worktree = path.join(root, '副本 117')
    const rel = path.join('frontend', 'design-client', 'public', 'kernel')
    mkdirSync(path.join(repo, rel), { recursive: true })
    mkdirSync(worktree)
    writeFileSync(path.join(repo, rel, 'test.wasm'), 'source')
    const result = prepareIsolatedWorktree({ worktree, repo, skipCargo: true })
    assert.equal(result.hydratedWasm.length, 1)
    const isolated = path.join(worktree, rel, 'test.wasm')
    assert.equal(readFileSync(isolated, 'utf8'), 'source')
    writeFileSync(isolated, 'modified')
    assert.equal(readFileSync(path.join(repo, rel, 'test.wasm'), 'utf8'), 'source')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
