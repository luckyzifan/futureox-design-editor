import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { appleSiliconRowEncoder, assertCurrentDesktopBuild, buildInputs, desktopNativeFeatures, isCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { nativeArtifactHashes, nativeBuildContext, onlyRendererChanged } from '../scripts/build-native-reuse.mjs'
import { writeDesktopFixture } from './desktop-build-fixture.mjs'

const run = promisify(execFile)
const renderer = 'frontend/design-client/src/Canvas.tsx'
const request = { expectedProfile: 'desktop-dev', expectedTarget: null,
  expectedPlatform: process.platform, expectedArch: process.arch, expectedRenderExperiments: [],
  expectedRendererSourceMaps: false, expectedNativeFeatures: desktopNativeFeatures({ fastRgba8: appleSiliconRowEncoder(null) }) }

test('only renderer sources may change, including additions and deletions', () => {
  const input = { [renderer]: 'changed' }
  assert.equal(onlyRendererChanged(input, {}), true)
  assert.equal(onlyRendererChanged({}, input), true)
  for (const file of ['design-studio/Cargo.lock', 'rust-toolchain.toml', '.cargo/config.toml',
    'design-studio/crates/design-native-accel/csrc/row.cpp', 'design-studio/crates/design-gpu-packet/shaders/byte.wgsl',
    'frontend/design-desktop/src/preparation-methods-v1.ts', 'frontend/design-client/public/fonts/Inter.ttf',
    'frontend/design-desktop/assets/branding/futureox-desgin-32.png', 'frontend/design-desktop/scripts/build.mjs',
    'frontend/design-client/src/unknown.rs', 'vendor/new/input.ts']) {
    const changed = { [file]: 'new' }
    assert.equal(onlyRendererChanged(input, changed), false, file)
    assert.equal(onlyRendererChanged(changed, input), false, file)
  }
  assert.notEqual(nativeBuildContext({ RUSTFLAGS: 'old' }), nativeBuildContext({ RUSTFLAGS: 'new' }))
  assert.notEqual(nativeBuildContext({ CARGO_TARGET_DIR: 'old' }), nativeBuildContext({ CARGO_TARGET_DIR: 'new' }))
})

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-reuse-'))
  // Windows can retain the runner's working directory briefly after exit.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const { desktop, output, files, manifest } = await writeDesktopFixture(root)
  const source = path.join(root, renderer)
  await writeFile(source, '1')
  const binaries = files.filter(name => /^(bin|sidecar)\//.test(name))
  for (const file of binaries) await chmod(path.join(output, file), 0o755)
  const primary = path.join(output, binaries.find(name => name.startsWith('sidecar/')))
  const alias = path.join(output, binaries.find(name => name.startsWith('bin/design-render')))
  await rm(alias)
  await link(primary, alias)
  const save = async (env = process.env) => {
    Object.assign(manifest, { profile: 'desktop-dev', target: null, nativeFeatures: request.expectedNativeFeatures,
      rendererSourceMaps: false, renderExperiments: [], sources: await buildInputs(root),
      nativeReuse: { context: nativeBuildContext(env), files: nativeArtifactHashes(output) } })
    await writeFile(path.join(output, 'build-manifest.json'), JSON.stringify(manifest))
  }
  return { root, output, desktop, primary, alias, source, save }
}

test('native reuse cannot certify a stale desktop, mismatched settings or a corrupted hardlink', async t => {
  const { desktop, primary, alias, source, save } = await fixture(t)
  await save()
  const probe = (options = {}, context = nativeBuildContext()) =>
    isCurrentDesktopBuild(desktop, { ...request, ...options }, context)
  assert.equal((await probe()).current, true)
  await writeFile(source, '2')
  const result = await probe()
  assert.equal(result.current, false)
  assert.ok(result.nativeReuse)
  await assert.rejects(assertCurrentDesktopBuild(desktop, request), /stale/)
  for (const changed of [{ expectedNativeFeatures: ['other'] }, { expectedProfile: 'release' },
    { expectedTarget: 'aarch64-apple-darwin' }, { expectedRendererSourceMaps: true },
    { expectedRenderExperiments: ['new'] }, { allowProfilingSidecars: true }])
    assert.equal((await probe(changed)).nativeReuse, undefined)
  assert.equal((await probe({}, nativeBuildContext({ RUSTFLAGS: 'changed' }))).nativeReuse, undefined)
  await writeFile(alias, 'generated fixturX')
  assert.equal(await readFile(primary, 'utf8'), 'generated fixturX')
  assert.equal((await probe()).nativeReuse, undefined)
  await writeFile(source, '1')
  assert.equal((await probe()).current, false)
})

test('fast runner calls kernel, typecheck, Vite and host only after renderer edits', async t => {
  const { root, desktop, output, source, save } = await fixture(t)
  const scripts = path.join(desktop, 'scripts')
  const runner = path.join(scripts, 'build.mjs')
  const log = path.join(root, 'commands.log')
  await mkdir(path.join(scripts, 'lib'), { recursive: true })
  await copyFile(new URL('../scripts/build.mjs', import.meta.url), runner)
  for (const name of ['build-inputs', 'build-native-reuse', 'renderer-staging', 'render-diagnostic-build', 'install-sidecar', 'pe-imports', 'lib/windows-cargo-jobs']) {
    const url = new URL(`../scripts/${name}.mjs`, import.meta.url)
    await writeFile(path.join(scripts, name + '.mjs'), `export * from ${JSON.stringify(url.href)}\n`)
  }
  await writeFile(path.join(scripts, 'ffmpeg-bundle.mjs'), 'export async function installBundledFfmpeg(){ return {} }')
  await writeFile(path.join(scripts, 'lib/run-command.mjs'), `
    import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
    import path from 'node:path'
    import { REQUIRED_RENDERER_ASSETS } from '../renderer-staging.mjs'
    export async function runBuildCommandAsync(cmd, args) {
      const job = cmd === 'cargo' ? cmd : args[0] === 'run' ? args[1] : 'host'
      appendFileSync(${JSON.stringify(log)}, job + '\\n')
      if (job === 'cargo') throw Error('Native build requested')
      if (job === 'vite') {
        for (const file of REQUIRED_RENDERER_ASSETS) {
          const target = path.join(args[args.indexOf('--outDir') + 1], file)
          mkdirSync(path.dirname(target), { recursive: true })
          writeFileSync(target, 'fixture')
        }
        if (process.env.TEST_MUTATE) writeFileSync(process.env.TEST_MUTATE, 'overwritten')
      }
    }
  `)
  const fonts = path.join(root, 'frontend/design-client/public/fonts')
  await mkdir(fonts, { recursive: true })
  for (const file of ['NotoSansSC.ttf', 'OFL.txt', 'source.json']) await writeFile(path.join(fonts, file), 'font')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VITE_|FUTUREOX_|CARGO_BUILD_TARGET|TEST_MUTATE)/.test(key)))
  await save(env)
  const build = (extra = {}) => run(process.execPath, [runner, '--fast', '--if-stale'], { env: { ...env, ...extra }, cwd: desktop })
  await writeFile(source, '2')
  await build()
  const jobs = ['build:kernel', 'host', 'typecheck:build', 'vite']
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n').sort(), jobs)
  await assertCurrentDesktopBuild(desktop, request)
  await build()
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n').sort(), jobs)
  await writeFile(source, '3')
  await assert.rejects(build({ TEST_MUTATE: path.join(output, 'futureox-noise-luts.v1.bin') }), /Native artifacts changed/)
  await assert.rejects(assertCurrentDesktopBuild(desktop, request), /stale/)
  await assert.rejects(build(), /Native build requested/)
})
