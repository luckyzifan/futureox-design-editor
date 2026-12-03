import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assertCurrentDesktopBuild, buildInputs, buildOutput, buildProfile, BUILD_DIRECTORIES, BUILD_FILES } from '../scripts/build-inputs.mjs'
import { cleanRepositoryArtifacts } from '../../../scripts/clean-artifacts.mjs'

test('isolated desktop output is explicit and cannot erase an existing directory or symlink', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-build-output-'))
  try {
    assert.equal(await buildOutput(root, []), path.join(root, 'dist'))
    const output = path.join(root, 'owned'), sentinel = path.join(output, 'renderer', 'keep.txt')
    assert.equal(await buildOutput(root, ['--out-dir=' + output]), output)
    await mkdir(path.dirname(sentinel)); await writeFile(sentinel, 'untouched')
    await assert.rejects(buildOutput(root, ['--out-dir=' + output]), { code: 'EEXIST' })
    const link = path.join(root, 'link'); await symlink(output, link, 'dir')
    await assert.rejects(buildOutput(root, ['--out-dir=' + link]), { code: 'EEXIST' })
    await assert.rejects(buildOutput(root, ['--out-dir=']), /nonempty/)
    await assert.rejects(buildOutput(root, ['--out-dir=a', '--out-dir=b']), /one/)
    assert.equal(await readFile(sentinel, 'utf8'), 'untouched')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('local desktop defaults to optimized native products and records GPU sources', () => {
  assert.equal(buildProfile([]), 'release')
  assert.equal(buildProfile(['--release']), 'release')
  assert.equal(buildProfile(['--debug']), 'debug')
  assert.throws(() => buildProfile(['--debug', '--release']), /Choose/)
  assert.ok(BUILD_DIRECTORIES.includes('design-studio/crates/design-gpu/src'))
  assert.ok(BUILD_FILES.includes('design-studio/crates/design-gpu/Cargo.toml'))
  assert.ok(BUILD_DIRECTORIES.includes('design-studio/crates/design-agent/src'))
  assert.ok(BUILD_FILES.includes('design-studio/crates/design-agent/Cargo.toml'))
})

test('build provenance detects edited/deleted inputs while generated artifacts do not self-invalidate', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-build-inputs-'))
  try {
    for (const directory of BUILD_DIRECTORIES)
      await mkdir(path.join(root, directory), { recursive: true })
    for (const name of BUILD_FILES) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true })
      await writeFile(path.join(root, name), 'original')
    }
    const source = 'frontend/design-client/src/editor.ts'
    await writeFile(path.join(root, source), 'original')
    const baseline = await buildInputs(root)
    assert.match(baseline[source], /^[0-9a-f]{64}$/)
    for (const directory of [
      'frontend/design-client/src/generated',
      'frontend/design-client/public/kernel',
    ]) {
      await mkdir(path.join(root, directory), { recursive: true })
      await writeFile(path.join(root, directory, 'kernel.wasm'), 'generated')
    }
    assert.deepEqual(await buildInputs(root), baseline)
    await writeFile(path.join(root, source), 'changed')
    assert.notDeepEqual(await buildInputs(root), baseline)
    await rm(path.join(root, source))
    assert.notDeepEqual(await buildInputs(root), baseline)
    await rm(path.join(root, BUILD_FILES[0]))
    await assert.rejects(buildInputs(root), { code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('build provenance detects vendored compiler source and manifest changes, excluding unrelated vendor files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-vendor-inputs-'))
  try {
    for (const directory of BUILD_DIRECTORIES)
      await mkdir(path.join(root, directory), { recursive: true })
    for (const name of BUILD_FILES) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true })
      await writeFile(path.join(root, name), 'original')
    }
    const source = path.join(root, 'vendor/moxcms/src/lib.rs')
    await mkdir(path.dirname(source), { recursive: true })
    await writeFile(source, 'original')
    const baseline = await buildInputs(root)
    assert.match(baseline['vendor/moxcms/src/lib.rs'] || '', /^[0-9a-f]{64}$/)
    for (const directory of ['vendor/moxcms/target', 'vendor/moxcms/.git']) {
      await mkdir(path.join(root, directory), { recursive: true })
      await writeFile(path.join(root, directory, 'unrelated'), 'ignored')
    }
    assert.deepEqual(await buildInputs(root), baseline)
    await writeFile(source, 'changed')
    assert.notDeepEqual(await buildInputs(root), baseline)
    await writeFile(source, 'original')
    await writeFile(path.join(root, 'vendor/moxcms/Cargo.toml'), 'changed manifest')
    assert.notDeepEqual(await buildInputs(root), baseline)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('assertCurrentDesktopBuild accepts fresh desktop artifacts and rejects missing or stale outputs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-assert-build-'))
  try {
    for (const directory of BUILD_DIRECTORIES) {
      await mkdir(path.join(root, directory), { recursive: true })
    }
    for (const name of BUILD_FILES) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true })
      await writeFile(path.join(root, name), 'original')
    }
    const desktop = path.join(root, 'frontend/design-desktop')
    const dist = path.join(desktop, 'dist')
    await assert.rejects(assertCurrentDesktopBuild(desktop, { core: root }), /Missing desktop build-manifest\.json/)

    const suffix = process.platform === 'win32' ? '.exe' : ''
    const required = [
      'renderer/index.html',
      'renderer/kernel/design_kernel_bg.wasm',
      `sidecar/futureox-design-desktop-backend${suffix}`,
      `bin/design-render${suffix}`,
      `bin/design-prepare${suffix}`,
      `bin/futureox-design-agent${suffix}`,
      'fonts/NotoSansSC.ttf',
      'fonts/OFL.txt',
      'fonts/source.json',
      ...(process.platform === 'darwin' ? ['bin/futureox-sketch-font-outlines'] : []),
    ]
    for (const relative of required) {
      await mkdir(path.dirname(path.join(dist, relative)), { recursive: true })
      await writeFile(path.join(dist, relative), 'built')
    }
    const sources = await buildInputs(root)
    await writeFile(
      path.join(dist, 'build-manifest.json'),
      JSON.stringify({
        format: 1,
        builtAt: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        profile: 'desktop-dev',
        nativeFeatures: [],
        sources,
      }),
    )

    const accepted = await assertCurrentDesktopBuild(desktop, { core: root, expectedProfile: 'desktop-dev' })
    assert.equal(accepted.profile, 'desktop-dev')
    await assert.rejects(
      assertCurrentDesktopBuild(desktop, { core: root, expectedProfile: 'release' }),
      /expected release/,
    )

    await writeFile(path.join(root, 'frontend/design-client/src/edited.ts'), 'new source')
    await assert.rejects(assertCurrentDesktopBuild(desktop, { core: root }), /stale relative to current source/)
    await rm(path.join(root, 'frontend/design-client/src/edited.ts'))

    await rm(path.join(dist, 'renderer/index.html'))
    await assert.rejects(assertCurrentDesktopBuild(desktop, { core: root }), /missing renderer\/index\.html/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('cleanRepositoryArtifacts removes stale build and test outputs without touching tracked sources', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-clean-artifacts-'))
  try {
    const disposable = [
      'test-results/run-1/result.json',
      'playwright-report/index.html',
      'frontend/design-client/test-results/trace.zip',
      'frontend/design-client/dist/index.html',
      'frontend/design-desktop/dist/build-manifest.json',
      'frontend/design-desktop/release/local/app',
      'frontend/design-client/public/kernel/design_kernel_bg.wasm',
      'frontend/design-client/src/generated/design-kernel/design_kernel.js',
    ]
    for (const relative of disposable) {
      await mkdir(path.dirname(path.join(root, relative)), { recursive: true })
      await writeFile(path.join(root, relative), 'stale')
    }
    const trackedSource = path.join(root, 'frontend/design-client/src/App.tsx')
    await mkdir(path.dirname(trackedSource), { recursive: true })
    await writeFile(trackedSource, 'export const App = () => null\n')

    const dry = await cleanRepositoryArtifacts(root, { dryRun: true })
    assert.ok(dry.removed.includes('test-results'))
    assert.ok(dry.removed.includes('frontend/design-desktop/dist'))
    assert.equal(await readFile(path.join(root, 'test-results/run-1/result.json'), 'utf8'), 'stale')

    const first = await cleanRepositoryArtifacts(root)
    assert.ok(first.removed.includes('frontend/design-desktop/release'))
    assert.equal(
      await readFile(path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm'), 'utf8'),
      'stale',
    )

    const second = await cleanRepositoryArtifacts(root, { kernel: true })
    assert.deepEqual(
      second.removed.sort(),
      ['frontend/design-client/public/kernel', 'frontend/design-client/src/generated'],
    )
    assert.equal(await readFile(trackedSource, 'utf8'), 'export const App = () => null\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
