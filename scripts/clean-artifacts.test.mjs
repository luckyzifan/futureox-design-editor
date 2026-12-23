import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  cleanRepositoryArtifacts,
  DEFAULT_ARTIFACT_PATHS,
  discoverCargoIncrementalTargets,
  GENERATED_KERNEL_PATHS,
  resolveContainedArtifactPath,
} from './clean-artifacts.mjs'

const scriptPath = fileURLToPath(new URL('./clean-artifacts.mjs', import.meta.url))

async function makeTempRepo(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'futureox-clean-artifacts-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const repo = path.join(base, 'repo')
  const outside = path.join(base, 'outside')
  await mkdir(repo, { recursive: true })
  await mkdir(outside, { recursive: true })
  await writeFile(path.join(outside, 'keep.txt'), 'do-not-delete')
  return { base, repo, outside }
}

test('cleanRepositoryArtifacts supports --dry-run without deleting files and removes only configured paths on real run', async t => {
  const { repo } = await makeTempRepo(t)
  const defaultTargets = ['test-results/out.log', 'frontend/design-desktop/dist/index.js', 'frontend/design-client/dist/app.js']
  const kernelTargets = ['frontend/design-client/public/kernel/design_kernel_bg.wasm', 'frontend/design-client/src/generated/design-kernel/index.js']
  const keepFile = path.join(repo, 'src/keep.ts')

  for (const rel of [...defaultTargets, ...kernelTargets, 'design-studio/Cargo.toml']) {
    const full = path.join(repo, rel)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, 'artifact')
  }
  await mkdir(path.dirname(keepFile), { recursive: true })
  await writeFile(keepFile, 'export const keep = true\n')

  const dry = await cleanRepositoryArtifacts(repo, { kernel: true, cargo: true, dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.equal(dry.cargoCleaned, true)
  assert.deepEqual(dry.removed, [
    'test-results',
    'frontend/design-client/dist',
    'frontend/design-desktop/dist',
    ...GENERATED_KERNEL_PATHS,
  ])
  // Dry-run leaves every file intact.
  for (const rel of [...defaultTargets, ...kernelTargets]) {
    await access(path.join(repo, rel))
  }

  // Default run removes default artifact dirs but preserves generated kernel outputs and source files.
  const defaultRun = await cleanRepositoryArtifacts(repo)
  assert.equal(defaultRun.dryRun, false)
  assert.equal(defaultRun.cargoCleaned, false)
  assert.deepEqual(defaultRun.removed, [
    'test-results',
    'frontend/design-client/dist',
    'frontend/design-desktop/dist',
  ])
  for (const rel of defaultTargets) {
    await assert.rejects(access(path.join(repo, rel)), { code: 'ENOENT' })
  }
  for (const rel of kernelTargets) {
    await access(path.join(repo, rel))
  }
  assert.equal(await readFile(keepFile, 'utf8'), 'export const keep = true\n')

  // Kernel run cleans generated kernel directories while keeping source files intact.
  const kernelRun = await cleanRepositoryArtifacts(repo, { kernel: true })
  assert.deepEqual(kernelRun.removed, [...GENERATED_KERNEL_PATHS])
  for (const rel of kernelTargets) {
    await assert.rejects(access(path.join(repo, rel)), { code: 'ENOENT' })
  }
  assert.equal(await readFile(keepFile, 'utf8'), 'export const keep = true\n')
})

test('resolveContainedArtifactPath and cleanRepositoryArtifacts enforce strict repo-root containment and reject symlinks', async t => {
  const { repo, outside } = await makeTempRepo(t)

  for (const badPath of ['', '   ', '..', '../outside', 'a/../../outside', '/etc/passwd', 'C:\\Windows\\System32', 'test-results\0bad', '.']) {
    await assert.rejects(resolveContainedArtifactPath(repo, badPath), /Invalid artifact path|relative to repo root|traverse|escapes/)
  }

  // A symlinked artifact directory pointing outside the repo root must fail closed without touching outside files.
  await symlink(outside, path.join(repo, 'test-results'))
  await assert.rejects(
    cleanRepositoryArtifacts(repo),
    /symbolic link/,
  )
  assert.equal(await readFile(path.join(outside, 'keep.txt'), 'utf8'), 'do-not-delete')

  // Even a symlinked intermediate directory must fail closed.
  await rm(path.join(repo, 'test-results'))
  await mkdir(path.join(repo, 'frontend'), { recursive: true })
  await symlink(outside, path.join(repo, 'frontend/design-client'))
  await assert.rejects(
    cleanRepositoryArtifacts(repo),
    /symbolic link/,
  )
  assert.equal(await readFile(path.join(outside, 'keep.txt'), 'utf8'), 'do-not-delete')
})

test('incremental cleanup removes only cargo incremental caches and preserves compiled dependencies', async t => {
  const { repo, outside } = await makeTempRepo(t)
  const cached = [
    'design-studio/target/desktop-dev/incremental/crate/cache.bin',
    'design-studio/target/wasm32-unknown-unknown/desktop-dev/incremental/kernel/cache.bin',
    'design-studio/target/aarch64-apple-darwin/desktop-dev/incremental/cross/cache.bin',
  ]
  const keep = [
    'design-studio/target/desktop-dev/deps/libfutureox.rlib',
    'design-studio/target/wasm32-unknown-unknown/desktop-dev/deps/libkernel.rlib',
    'design-studio/target/aarch64-apple-darwin/desktop-dev/deps/libcross.rlib',
  ]
  for (const rel of [...cached, ...keep]) {
    const full = path.join(repo, rel)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, 'cache')
  }
  const expected = [
    'design-studio/target/aarch64-apple-darwin/desktop-dev/incremental',
    'design-studio/target/desktop-dev/incremental',
    'design-studio/target/wasm32-unknown-unknown/desktop-dev/incremental',
  ]
  assert.deepEqual(await discoverCargoIncrementalTargets(repo), expected)
  const dry = await cleanRepositoryArtifacts(repo, { incremental: true, dryRun: true })
  assert.deepEqual(dry.removed, expected)
  for (const rel of cached) await access(path.join(repo, rel))
  const run = await cleanRepositoryArtifacts(repo, { incremental: true })
  assert.deepEqual(run.removed, expected)
  for (const rel of cached) await assert.rejects(access(path.join(repo, rel)), { code: 'ENOENT' })
  for (const rel of keep) await access(path.join(repo, rel))
  assert.deepEqual(await discoverCargoIncrementalTargets(repo), [])

  await mkdir(path.join(repo, 'design-studio/target/desktop-dev'), { recursive: true })
  await symlink(outside, path.join(repo, 'design-studio/target/desktop-dev/incremental'))
  await assert.rejects(cleanRepositoryArtifacts(repo, { incremental: true, dryRun: true }), /symbolic link/)
  assert.equal(await readFile(path.join(outside, 'keep.txt'), 'utf8'), 'do-not-delete')
})

test('CLI supports --help and --dry-run and rejects unknown flags fail-closed', () => {
  assert.equal(Object.isFrozen(DEFAULT_ARTIFACT_PATHS), true)
  assert.equal(Object.isFrozen(GENERATED_KERNEL_PATHS), true)

  const help = spawnSync(process.execPath, [scriptPath, '--help'], { encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /clean-artifacts\.mjs/)

  const dry = spawnSync(process.execPath, [scriptPath, '--dry-run'], { encoding: 'utf8' })
  assert.equal(dry.status, 0, dry.stderr)
  const parsed = JSON.parse(dry.stdout.trim())
  assert.equal(parsed.dryRun, true)
  assert.equal(Array.isArray(parsed.removed), true)

  const bad = spawnSync(process.execPath, [scriptPath, '--unknown-flag'], { encoding: 'utf8' })
  assert.notEqual(bad.status, 0)
  assert.match(bad.stderr, /Unknown clean-artifacts option/)
})
