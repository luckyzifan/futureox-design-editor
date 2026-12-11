import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { writeDesktopFixture } from './desktop-build-fixture.mjs'
import { assertCurrentDesktopBuild, buildInputs, buildOutput, buildProfile, isCurrentDesktopBuild, renderExperiments, BUILD_DIRECTORIES, BUILD_FILES } from '../scripts/build-inputs.mjs'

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
  assert.ok(BUILD_DIRECTORIES.includes('design-studio/crates/design-formats/src'))
  assert.ok(BUILD_FILES.includes('design-studio/crates/design-formats/Cargo.toml'))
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

test('desktop preflight requires a current manifest, both renderer entries and non-empty runtimes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-current-build-'))
  try {
    const { desktop, output, files, manifest } = await writeDesktopFixture(root)
    const check = () => assertCurrentDesktopBuild(desktop)
    assert.deepEqual(await check(), manifest)
    await assert.rejects(assertCurrentDesktopBuild(desktop, { expectedProfile: 'release' }), /profile/)
    for (const name of ['build-manifest.json', ...files]) {
      const file = path.join(output, name), contents = await readFile(file)
      await rm(file)
      await assert.rejects(check(), error => error.message.includes('Missing') && error.message.includes(name))
      await writeFile(file, '')
      await assert.rejects(check(), /non-empty regular file/)
      await writeFile(file, contents)
    }
    const receipt = path.join(output, 'build-manifest.json')
    for (const [field, value] of Object.entries({ format: 2, arch: 'wrong', platform: 'wrong', profile: 'invalid' })) {
      await writeFile(receipt, JSON.stringify({ ...manifest, [field]: value }))
      await assert.rejects(check(), /Unsupported|mismatch/)
    }
    await writeFile(receipt, JSON.stringify(manifest))
    const prototype = path.join(root, 'frontend/design-client/prototype.html')
    const recipe = path.join(root, 'design-studio/crates/design-kernel/build.rs')
    for (const file of [prototype, recipe]) {
      await writeFile(file, 'changed source')
      await assert.rejects(check(), /stale/)
      await rm(file)
      await assert.rejects(check(), { code: 'ENOENT' })
      await writeFile(file, 'source')
      assert.deepEqual(await check(), manifest)
    }

    const target = path.join(output, 'renderer/prototype.html')
    await rm(target)
    await mkdir(target)
    await assert.rejects(check(), /regular file/)
    if (process.platform !== 'win32') {
      await rm(target, { recursive: true })
      await symlink(prototype, target)
      await assert.rejects(check(), /regular file/)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('isCurrentDesktopBuild enables --if-stale reuse and rejects profile, target, or feature drift', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-stale-check-'))
  try {
    const { desktop, manifest } = await writeDesktopFixture(root)
    const inputs = await buildInputs(root)
    const ok = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedProfile: manifest.profile,
      expectedTarget: null,
      expectedNativeFeatures: [],
      expectedInputs: inputs,
    })
    assert.equal(ok.current, true)
    assert.deepEqual(ok.manifest, manifest)

    const wrongProfile = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedProfile: 'release',
      expectedInputs: inputs,
    })
    assert.equal(wrongProfile.current, false)
    assert.match(wrongProfile.reason, /profile/)

    const wrongExperiments = await isCurrentDesktopBuild(desktop, {
      core: root, expectedInputs: inputs, expectedRenderExperiments: renderExperiments(['--render-accel'], {}).enabled,
    })
    assert.equal(wrongExperiments.current, false)
    assert.match(wrongExperiments.reason, /render experiment/)

    const wrongFeatures = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedProfile: manifest.profile,
      expectedNativeFeatures: ['futureox-design-kernel/mapped-source-snapshot'],
      expectedInputs: inputs,
    })
    assert.equal(wrongFeatures.current, false)
    assert.match(wrongFeatures.reason, /feature/)

    const stale = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedProfile: manifest.profile,
      expectedInputs: { ...inputs, 'frontend/design-client/prototype.html': '0'.repeat(64) },
    })
    assert.equal(stale.current, false)
    assert.match(stale.reason, /stale/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('render acceleration only comes from explicit build flags and honors individual controls', () => {
  const flag = 'VITE_DESIGN_SPATIAL_SOLID_BATCH'
  for (const bad of [undefined, 'true', '0', 'yes', 1])
    assert.deepEqual(renderExperiments([], { [flag]: bad }), { enabled: [], native: [], wasm: [] })
  assert.deepEqual(renderExperiments([], { [flag]: '1' }).enabled, [flag])
  const all = renderExperiments(['--render-accel'], {})
  assert.equal(all.enabled.length, 6)
  assert.deepEqual(all.wasm, ['--fast-rgba8', '--incremental-frame-plan'])
  assert.deepEqual(all.native, ['futureox-design-kernel/native-rgba8','futureox-design-kernel/incremental-frame-plan'])
  assert.equal(renderExperiments(['--render-accel'], { [flag]: '0' }).enabled.includes(flag), false)
  assert.deepEqual(renderExperiments(['--fast-rgba8'], {}).native, ['futureox-design-kernel/fast-rgba8'])
})
