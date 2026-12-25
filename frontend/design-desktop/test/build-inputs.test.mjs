import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { writeDesktopFixture } from './desktop-build-fixture.mjs'
import { appleSiliconRowEncoder, FAST_RGBA8_FEATURE, assertCurrentDesktopBuild, buildInputs, buildOutput, buildProfile, desktopElectronArch, desktopNativeFeatures, desktopPackagingArch, nativeBuildEnvironment, isCurrentDesktopBuild, pgoReleaseDir, renderExperiments, rendererSwitchEnvironment, staticDxcBuildRequested, targetDetails, UNIVERSAL_DARWIN_TARGET, validateDesktopTarget, validatePgoReleaseDir, BUILD_DIRECTORIES, BUILD_FILES, PROFILING_SIDECAR_MARKER } from '../scripts/build-inputs.mjs'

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

test('release stripping keeps target CRT configuration and caller rustflags intact', () => {
  const clean = Object.freeze({ PATH: 'tools' })
  assert.deepEqual(nativeBuildEnvironment('release', clean), { ...clean, CARGO_PROFILE_RELEASE_STRIP: 'symbols' })
  for (const env of [{ RUSTFLAGS: '-C target-feature=+crt-static' }, { CARGO_ENCODED_RUSTFLAGS: '-C\x1ftarget-feature=+crt-static' }]) {
    assert.deepEqual(nativeBuildEnvironment('release', env), { ...env, CARGO_PROFILE_RELEASE_STRIP: 'symbols' })
    for (const profile of ['debug', 'desktop-dev']) assert.equal(nativeBuildEnvironment(profile, env), env)
  }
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

test('changes to scene, text, native C++ and shader inputs reject a previously staged manifest', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'futureox-desktop-crate-inputs-'))
  try {
    const inputs = [
      'design-studio/crates/design-model/Cargo.toml',
      'design-studio/crates/design-model/src/scene_hot_soa.rs',
      'design-studio/crates/design-text/Cargo.toml',
      'design-studio/crates/design-text/src/lib.rs',
      'design-studio/crates/design-native-accel/csrc/spatial_simd.cpp',
      'design-studio/crates/design-gpu-packet/shaders/vector.wgsl',
    ]
    for (const relative of inputs) {
      const file = path.join(root, relative)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, 'original')
    }
    const { desktop, manifest } = await writeDesktopFixture(root)
    for (const relative of inputs) {
      const file = path.join(root, relative)
      await writeFile(file, 'edited')
      await assert.rejects(assertCurrentDesktopBuild(desktop), /stale relative to source/, relative)
      await writeFile(file, 'original')
      assert.deepEqual(await assertCurrentDesktopBuild(desktop), manifest, relative)
    }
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
    for (const name of ['main.mjs', 'preload.cjs']) {
      const file = path.join(output, name)
      const bytes = await readFile(file)
      const changed = Buffer.from(bytes)
      changed[0] ^= 1
      await writeFile(file, changed)
      await assert.rejects(check(), /host bundle/i)
      await writeFile(file, bytes)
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

test('isCurrentDesktopBuild enables --if-stale reuse and rejects profile, target, or experiment drift', async () => {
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

    const missingMaps = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedRendererSourceMaps: true,
      expectedInputs: inputs,
    })
    assert.equal(missingMaps.current, false)
    assert.match(missingMaps.reason, /source maps/)

    const wrongProfile = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedProfile: 'release',
      expectedInputs: inputs,
    })
    assert.equal(wrongProfile.current, false)
    assert.match(wrongProfile.reason, /profile/)

    const wrongFeatures = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedProfile: manifest.profile,
      expectedNativeFeatures: ['futureox-design-kernel/mapped-source-snapshot'],
      expectedInputs: inputs,
    })
    assert.equal(wrongFeatures.current, false)
    assert.match(wrongFeatures.reason, /feature/)

    assert.deepEqual(renderExperiments({}), [])
    assert.deepEqual(renderExperiments({ VITE_DESIGN_ADAPTIVE_PAN_TILES: 'true' }), [])
    assert.deepEqual(renderExperiments({ VITE_DESIGN_SPATIAL_SOLID_BATCH: 'true' }), [])
    assert.deepEqual(renderExperiments({ VITE_DESIGN_SPATIAL_SOLID_BATCH: '1' }), ['VITE_DESIGN_SPATIAL_SOLID_BATCH'])
    assert.deepEqual(renderExperiments({ VITE_DESIGN_RIGID_SIBLING_SELECTION: '1' }), ['VITE_DESIGN_RIGID_SIBLING_SELECTION'])
    assert.deepEqual(renderExperiments({ VITE_DESIGN_ADAPTIVE_PAN_TILES: '1', VITE_DESIGN_RIGID_SIBLING_SELECTION: '1' }),
      ['VITE_DESIGN_ADAPTIVE_PAN_TILES', 'VITE_DESIGN_RIGID_SIBLING_SELECTION'])
    const wrongExperiment = await isCurrentDesktopBuild(desktop, {
      core: root,
      expectedRenderExperiments: renderExperiments({ VITE_DESIGN_ADAPTIVE_PAN_TILES: '1' }),
      expectedInputs: inputs,
    })
    assert.equal(wrongExperiment.current, false)
    assert.match(wrongExperiment.reason, /render experiment/)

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

test('profile capture admits a completed profiling install while a normal desktop build rejects it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'futureox-profiled-build-'))
  try {
    const { desktop, output } = await writeDesktopFixture(root)
    const marker = path.join(output, PROFILING_SIDECAR_MARKER)
    await writeFile(marker, 'staging\n')
    await assert.rejects(assertCurrentDesktopBuild(desktop, { allowProfilingSidecars: true }), /unfinished profiling/)
    await writeFile(marker, 'ready\n')
    await assert.rejects(assertCurrentDesktopBuild(desktop), /profiling sidecars/)
    await assertCurrentDesktopBuild(desktop, { allowProfilingSidecars: true })
    await rm(marker)
    await assertCurrentDesktopBuild(desktop)
  } finally { await rm(root, { recursive: true, force: true }) }
})


test('static DXC is an exact target-gated trusted build opt-in recorded in native features', async () => {
  const enabled = { FUTUREOX_DX12_STATIC_DXC: '1' }
  assert.equal(staticDxcBuildRequested({}, 'x86_64-pc-windows-msvc'), false)
  assert.equal(staticDxcBuildRequested(enabled, 'x86_64-pc-windows-msvc'), true)
  assert.equal(staticDxcBuildRequested(enabled, null, 'win32', 'x64'), true)
  assert.equal(staticDxcBuildRequested(enabled, null, 'darwin', 'arm64'), false)
  for (const triple of [
    'aarch64-pc-windows-msvc',
    'i686-pc-windows-msvc',
    'x86_64-pc-windows-gnu',
    'x86_64-pc-windows-gnullvm',
    'x86_64-apple-darwin',
    'aarch64-apple-darwin',
    'x86_64-unknown-linux-gnu',
    'aarch64-unknown-linux-gnu',
    UNIVERSAL_DARWIN_TARGET,
  ]) assert.equal(staticDxcBuildRequested(enabled, triple), false, triple)
  for (const value of ['', '0', 'true', 'yes', 'on', ' 1 ', '01', '10']) {
    assert.equal(staticDxcBuildRequested({ FUTUREOX_DX12_STATIC_DXC: value }, 'x86_64-pc-windows-msvc'), false, JSON.stringify(value))
  }

  assert.deepEqual(desktopNativeFeatures(), ['futureox-design-desktop-backend/multi-call'])
  assert.deepEqual(desktopNativeFeatures({ separateBinaries: true }), [])
  assert.deepEqual(desktopNativeFeatures({ mappedSourceSnapshot: true }), [
    'futureox-design-desktop-backend/multi-call',
    'futureox-design-kernel/mapped-source-snapshot',
    'futureox-design-desktop-backend/mapped-source-snapshot',
  ])
  assert.deepEqual(desktopNativeFeatures({ staticDxc: true }), [
    'futureox-design-desktop-backend/multi-call',
    'futureox-design-gpu/static-dxc',
  ])
  assert.deepEqual(desktopNativeFeatures({ separateBinaries: true, mappedSourceSnapshot: true, staticDxc: true }), [
    'futureox-design-kernel/mapped-source-snapshot',
    'futureox-design-desktop-backend/mapped-source-snapshot',
    'futureox-design-gpu/static-dxc',
  ])
  const buildScript = await readFile(new URL('../scripts/build.mjs', import.meta.url), 'utf8')
  assert.match(buildScript, /desktopNativeFeatures\(\{/)
  assert.match(buildScript, /staticDxc:\s*staticDxcBuildRequested\(process\.env,\s*triple\)/)
})

test('only explicit Windows MSVC accepts i686 natively, while packaging and universal macOS stay scoped', async () => {
  for (const triple of ['i686-pc-windows-gnu', 'i686-unknown-linux-gnu', 'i686-apple-darwin']) {
    assert.throws(() => targetDetails(triple), /32-bit|i686/)
  }
  assert.throws(() => targetDetails(null, 'linux', 'ia32'), /32-bit|i686/)
  assert.equal(desktopElectronArch('x86'), 'ia32')
  const target = 'i686-pc-windows-msvc'
  assert.deepEqual(targetDetails(target), { platform: 'win32', arch: 'x86', windows: true })
  assert.deepEqual(validateDesktopTarget({ platform: 'win32', arch: 'x86', target }), { platform: 'win32', arch: 'x86' })
  assert.throws(() => desktopPackagingArch('x86'), /i686 desktop packaging is unsupported/)
  assert.throws(() => desktopElectronArch('ia32'), /Unsupported desktop architecture/)
  assert.equal(desktopElectronArch('x64'), 'x64')
  assert.equal(desktopElectronArch('arm64'), 'arm64')
  assert.equal(desktopElectronArch('universal'), 'universal')
  assert.equal(desktopPackagingArch('x64'), 'x64')
  assert.equal(desktopPackagingArch('arm64'), 'arm64')
  assert.equal(desktopPackagingArch('universal'), 'universal')
  const packageScript = await readFile(new URL('../scripts/package.mjs', import.meta.url), 'utf8')
  assert.match(packageScript, /desktopPackagingArch\(targetArch\)/)
  // Native i686 uses 32-bit rkyv pointers and has its own archive contract;
  // 64-bit targets keep pointer_width_64 and the original envelope contract.
  const kernelCargo = await readFile(new URL('../../../design-studio/crates/design-kernel/Cargo.toml', import.meta.url), 'utf8')
  assert.match(kernelCargo, /target_pointer_width = "64"[\s\S]*?rkyv = \{[^\n]*"pointer_width_64"\]/)
  assert.match(kernelCargo, /target_pointer_width = "32"[\s\S]*?rkyv = \{[^\n]*"pointer_width_32"\]/)
  const envelope = await readFile(new URL('../../../design-studio/crates/design-kernel/src/scene_store/archive_envelope.rs', import.meta.url), 'utf8')
  assert.match(envelope, /target_pointer_width = "64"[\s\S]*?relative-pointers=64/)
  assert.match(envelope, /target_pointer_width = "32"[\s\S]*?relative-pointers=32/)
  const kernelLib = await readFile(new URL('../../../design-studio/crates/design-kernel/src/lib.rs', import.meta.url), 'utf8')
  assert.match(kernelLib, /target_pointer_width = "32"[\s\S]{0,200}target_arch = "x86"[\s\S]{0,100}target_env = "msvc"/)
  const gpuLib = await readFile(new URL('../../../design-studio/crates/design-gpu/src/lib.rs', import.meta.url), 'utf8')
  assert.match(gpuLib, /feature = "static-dxc"[\s\S]{0,200}target_os = "windows"[\s\S]{0,100}target_env = "msvc"[\s\S]{0,100}target_arch = "x86_64"/)

  assert.deepEqual(targetDetails(UNIVERSAL_DARWIN_TARGET), { platform: 'darwin', arch: 'universal', windows: false })
  assert.deepEqual(validateDesktopTarget({
    platform: 'darwin', arch: 'universal', target: UNIVERSAL_DARWIN_TARGET, rustTarget: UNIVERSAL_DARWIN_TARGET, crt: 'system',
  }), { platform: 'darwin', arch: 'universal' })
  assert.throws(() => validateDesktopTarget({ platform: 'linux', arch: 'universal' }), /only on macOS/)
  assert.throws(() => validateDesktopTarget({ platform: 'win32', arch: 'x86' }), /Unsupported desktop build platform or architecture/)
  assert.throws(() => validateDesktopTarget({ platform: 'darwin', arch: 'x86', target: 'x86_64-apple-darwin' }), /Unsupported desktop build platform or architecture/)
})

test('fast-rgba8 follows the Rust target and stays bound to the macOS aarch64 row-encoder cfg', async () => {
  // No triple: the host target decides. An explicit triple overrides the host.
  for (const [triple, platform, arch, expected] of [
    [null, 'darwin', 'arm64', true],
    [null, 'darwin', 'x64', false],
    [null, 'win32', 'arm64', false],
    [null, 'linux', 'arm64', false],
    ['aarch64-apple-darwin', 'win32', 'x64', true],
    ['x86_64-apple-darwin', 'darwin', 'arm64', false],
    ['aarch64-pc-windows-msvc', 'darwin', 'arm64', false],
    ['aarch64-unknown-linux-gnu', 'darwin', 'arm64', false],
    [UNIVERSAL_DARWIN_TARGET, 'win32', 'x64', true],
  ]) assert.equal(appleSiliconRowEncoder(triple, platform, arch), expected, `${triple} on ${platform}-${arch}`)
  assert.equal(FAST_RGBA8_FEATURE, 'futureox-design-kernel/fast-rgba8')
  assert.deepEqual(desktopNativeFeatures({ fastRgba8: true }), ['futureox-design-desktop-backend/multi-call', FAST_RGBA8_FEATURE])
  assert.deepEqual(desktopNativeFeatures({ separateBinaries: true, fastRgba8: true }), [FAST_RGBA8_FEATURE])
  assert.deepEqual(desktopNativeFeatures({ fastRgba8: true, mappedSourceSnapshot: true, staticDxc: true }), [
    'futureox-design-desktop-backend/multi-call',
    FAST_RGBA8_FEATURE,
    'futureox-design-kernel/mapped-source-snapshot',
    'futureox-design-desktop-backend/mapped-source-snapshot',
    'futureox-design-gpu/static-dxc',
  ])
  // The kernel forwards the feature to design-color, and only that cfg replaces
  // the C++ row kernel. Any drift leaves the build flag inert or widens the target.
  const crate = name => new URL(`../../../design-studio/crates/${name}`, import.meta.url)
  assert.match(await readFile(crate('design-color/Cargo.toml'), 'utf8'), /^fast-rgba8 = \[\]$/m)
  assert.match(await readFile(crate('design-kernel/Cargo.toml'), 'utf8'), /^fast-rgba8 = \["futureox-design-color\/fast-rgba8"\]$/m)
  assert.match(await readFile(crate('design-color/src/blend.rs'), 'utf8'),
    /#\[cfg\(all\(feature = "fast-rgba8", target_os = "macos", target_arch = "aarch64"\)\)\]\s*use rgba8_rows::encode_straight_row;/)
  const buildScript = await readFile(new URL('../scripts/build.mjs', import.meta.url), 'utf8')
  assert.match(buildScript, /fastRgba8:\s*appleSiliconRowEncoder\(triple\)/)
})

test('opt-in idle-warm selection flags are not forced off by desktop switch forwarding', () => {
  const forced = rendererSwitchEnvironment(renderExperiments({}))
  for (const name of ['VITE_DESIGN_TEXT_SELECTION_WARM', 'VITE_DESIGN_VECTOR_SELECTION_WARM',
    'VITE_DESIGN_VIEWPORT_POSE_WARM']) {
    assert.equal(Object.hasOwn(forced, name), false, `${name} must pass through from the build environment`)
    assert.deepEqual(renderExperiments({ [name]: '1' }), [])
    assert.deepEqual(renderExperiments({ [name]: '0' }), [])
  }
  assert.equal(Object.hasOwn(forced, 'VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT'), false)
})

test('drag control switches pass through to Vite untouched by the opt-in switch environment', () => {
  // Promoted flags default on when absent; an explicit shell '0' must reach
  // Vite's loadEnv through the process environment rather than being
  // overwritten by the strict opt-in experiment list.
  const defaults = rendererSwitchEnvironment(renderExperiments({}))
  assert.equal('VITE_DESIGN_DEFER_DRAG_REPARENT' in defaults, false)
  const merged = { ...{ VITE_DESIGN_DEFER_DRAG_REPARENT: '0' }, ...defaults }
  assert.equal(merged.VITE_DESIGN_DEFER_DRAG_REPARENT, '0')
})

test('the presentation switches used for stale checks match the exact Vite environment', () => {
  const defaults = rendererSwitchEnvironment(renderExperiments({}))
  for (const key of ['ADAPTIVE_PAN_TILES', 'RESIDENT_VERTEX_BANKS']) {
    const name = 'VITE_DESIGN_' + key
    assert.equal(defaults[name], '0')
    assert.deepEqual(renderExperiments({ [name]: 'true' }), [])
    const enabled = renderExperiments({ [name]: '1' })
    assert.deepEqual(enabled, [name])
    assert.deepEqual(rendererSwitchEnvironment(enabled), { ...defaults, [name]: '1' })
  }
  for (const key of [
    'ADAPTIVE_TILE_BUDGET',
    'CAMERA_CADENCE',
    'CANVAS_CAMERA_FREE',
    'DOUBLE_BUFFER_PRESENT',
    'GPU_ZOOM',
    'PRESENTER_TEXTURE_POOL',
    'SOURCE_TILE_BYTES',
    'WORKER_OFFSCREEN_PRESENT',
  ]) {
    const name = 'VITE_DESIGN_' + key
    assert.equal(defaults[name], '1')
    assert.deepEqual(renderExperiments({ [name]: 'false' }), [])
    const disabled = renderExperiments({ [name]: '0' })
    assert.deepEqual(disabled, [`${name}=0`])
    assert.deepEqual(rendererSwitchEnvironment(disabled), { ...defaults, [name]: '0' })
  }
})

test('build preflight validates the manifest target rather than rejecting a cross target on the host', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-cross-target-'))
  try {
    const { desktop, output, manifest } = await writeDesktopFixture(root)
    const otherArch = process.arch === 'x64' ? 'arm64' : 'x64'
    const triple = process.platform === 'win32'
      ? (otherArch === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc')
      : process.platform === 'darwin'
        ? (otherArch === 'x64' ? 'x86_64-apple-darwin' : 'aarch64-apple-darwin')
        : (otherArch === 'x64' ? 'x86_64-unknown-linux-gnu' : 'aarch64-unknown-linux-gnu')
    const receipt = path.join(output, 'build-manifest.json')
    const cross = {
      ...manifest,
      arch: otherArch,
      target: triple,
      rustTarget: triple,
      crt: process.platform === 'win32' ? 'static-msvc' : 'system',
    }
    await writeFile(receipt, JSON.stringify(cross))
    const checked = await assertCurrentDesktopBuild(desktop, {
      expectedInputs: cross.sources,
    })
    assert.equal(checked.arch, otherArch)
    await assert.rejects(
      assertCurrentDesktopBuild(desktop, { expectedInputs: cross.sources, expectedArch: process.arch }),
      /architecture mismatch/,
    )
    await assert.rejects(
      assertCurrentDesktopBuild(desktop, {
        expectedInputs: cross.sources,
        expectedPlatform: process.platform === 'linux' ? 'darwin' : 'linux',
      }),
      /platform mismatch/,
    )
    await writeFile(receipt, JSON.stringify({ ...cross, target: 'x86_64-unknown-freebsd' }))
    await assert.rejects(assertCurrentDesktopBuild(desktop, { expectedInputs: cross.sources }), /Unsupported Rust target platform/)
    const wrongRustTarget = process.platform === 'linux' ? 'aarch64-apple-darwin' : 'aarch64-unknown-linux-gnu'
    await writeFile(receipt, JSON.stringify({ ...manifest, rustTarget: wrongRustTarget }))
    await assert.rejects(assertCurrentDesktopBuild(desktop, { expectedInputs: manifest.sources }), /target mismatch/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('pgoReleaseDir and validatePgoReleaseDir enforce fail-closed receipt verification', async () => {
  assert.equal(pgoReleaseDir([], {}), null)
  assert.equal(pgoReleaseDir([], { FUTUREOX_NATIVE_PGO_DIR: '  /tmp/pgo-out  ' }), path.resolve('/tmp/pgo-out'))
  assert.equal(pgoReleaseDir(['--pgo-dir=/tmp/cli-pgo'], { FUTUREOX_NATIVE_PGO_DIR: '/tmp/env-pgo' }), path.resolve('/tmp/cli-pgo'))
  assert.throws(() => pgoReleaseDir(['--pgo-dir=']), /nonempty/)
  assert.throws(() => pgoReleaseDir(['--pgo-dir=/a', '--pgo-dir=/b']), /one/)

  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-pgo-stage-'))
  try {
    const sha = text => createHash('sha256').update(text).digest('hex')
    await mkdir(path.join(root, 'sidecar'), { recursive: true })
    await mkdir(path.join(root, 'bin'), { recursive: true })
    const sidecarBytes = 'sidecar-pgo-binary'
    const agentBytes = 'agent-pgo-binary'
    const probeBytes = 'probe-pgo-binary'
    const lutBytes = 'noise-lut-v1-bytes'
    await writeFile(path.join(root, 'sidecar', 'futureox-design-desktop-backend'), sidecarBytes)
    await writeFile(path.join(root, 'bin', 'futureox-design-agent'), agentBytes)
    await writeFile(path.join(root, 'bin', 'design-display-probe'), probeBytes)
    await writeFile(path.join(root, 'futureox-noise-luts.v1.bin'), lutBytes)

    const validManifest = {
      profile: 'release',
      host: 'aarch64-apple-darwin',
      features: ['futureox-design-desktop-backend/multi-call', FAST_RGBA8_FEATURE],
      profileSha256: sha('profdata'),
      resourceSha256: sha(lutBytes),
      bolt: { enabled: false },
      binaries: {
        'futureox-design-desktop-backend': sha(sidecarBytes),
        'futureox-design-agent': sha(agentBytes),
        'design-display-probe': sha(probeBytes),
      },
    }
    await writeFile(path.join(root, 'pgo.json'), JSON.stringify(validManifest))

    const verified = await validatePgoReleaseDir(root, {
      expectedHost: 'aarch64-apple-darwin',
      expectedFeatures: [FAST_RGBA8_FEATURE, 'futureox-design-desktop-backend/multi-call'],
      expectedPlatform: 'darwin',
    })
    assert.equal(verified.manifest.profileSha256, validManifest.profileSha256)
    assert.equal(verified.sidecar, path.join(root, 'sidecar', 'futureox-design-desktop-backend'))

    await assert.rejects(
      validatePgoReleaseDir(root, {
        expectedHost: 'x86_64-unknown-linux-gnu',
        expectedFeatures: validManifest.features,
        expectedPlatform: 'darwin',
      }),
      /host mismatch/,
    )
    await assert.rejects(
      validatePgoReleaseDir(root, {
        expectedHost: 'aarch64-apple-darwin',
        expectedFeatures: ['futureox-design-desktop-backend/multi-call'],
        expectedPlatform: 'darwin',
      }),
      /feature mismatch/,
    )
    await writeFile(path.join(root, 'sidecar', 'futureox-design-desktop-backend'), 'tampered')
    await assert.rejects(
      validatePgoReleaseDir(root, {
        expectedHost: 'aarch64-apple-darwin',
        expectedFeatures: validManifest.features,
        expectedPlatform: 'darwin',
      }),
      /digest mismatch/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
