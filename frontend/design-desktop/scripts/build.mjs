import assert from 'node:assert/strict'
import { appleSiliconRowEncoder, buildInputs, buildOutput, buildProfile, buildTarget, desktopNativeFeatures, nativeBuildEnvironment, cargoArtifactDirectory, hostBundleHashes, isCurrentDesktopBuild, pgoReleaseDir, PROFILING_SIDECAR_MARKER, renderExperiments, rendererSwitchEnvironment, staticDxcBuildRequested, targetCrtContract, targetDetails, validatePgoReleaseDir } from './build-inputs.mjs'
import { nativeArtifactHashes, nativeBuildContext } from './build-native-reuse.mjs'
import { installBundledFfmpeg } from './ffmpeg-bundle.mjs'
import { installSidecar, installSidecarLink } from './install-sidecar.mjs'
import { assertStaticMsvcCrtFile } from './pe-imports.mjs'
import { stageCheckedRenderer } from './renderer-staging.mjs'
import { renderDiagnosticBuildIdentity } from './render-diagnostic-build.mjs'
import { runBuildCommandAsync } from './lib/run-command.mjs'
import { windowsCargoJobs, windowsNativeJobs } from './lib/windows-cargo-jobs.mjs'
import { constants } from 'node:fs'
import { mkdir, writeFile, copyFile, mkdtemp, rename, rm, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const core = path.resolve(desktop, '../..')
const design = path.join(core, 'design-studio')
const output = await buildOutput(desktop, process.argv.slice(2))
// An explicit cross target (`--target <triple>` or CARGO_BUILD_TARGET) redirects
// cargo's artifacts to target/<triple>/<profile>/. Without one the build stays on
// the host target and every path and artifact is unchanged.
const triple = buildTarget(process.argv.slice(2))
const targetHost = targetDetails(triple)
const crtContract = targetCrtContract(triple)
const profile = buildProfile(process.argv.slice(2))
// Default to the single multi-call native executable so `sidecar/futureox-design-desktop-backend`,
// `bin/design-render`, and `bin/design-prepare` share one compiled image and OS code-page mapping
// (opt out via `--separate-binaries` or `FUTUREOX_SEPARATE_BINARIES=1`).
const separateBinaries = process.argv.includes('--separate-binaries') || process.env.FUTUREOX_SEPARATE_BINARIES === '1'
const buildNativeAddon = process.argv.includes('--native-addon') || process.env.FUTUREOX_NATIVE_ADDON === '1'
const parallelRequested = process.argv.includes('--parallel-cargo') || process.env.FUTUREOX_PARALLEL_CARGO === '1'
const windowsJobs = process.platform === 'win32' && parallelRequested
  ? windowsCargoJobs(process.env.CARGO_BUILD_JOBS, os.availableParallelism(), os.freemem()) : undefined
const parallelCargo = parallelRequested && windowsJobs?.parallel !== false
const nativeFeatures = desktopNativeFeatures({
  separateBinaries,
  mappedSourceSnapshot: process.argv.includes('--mapped-source-snapshot'),
  staticDxc: staticDxcBuildRequested(process.env, triple),
  // Same bytes as the C++ row kernel (docs/zh/verification/FAST_RGBA8_M4_20261222.zh-CN.md);
  // the Rust encoder spent less CPU on translucent rows when measured on an Apple M4.
  fastRgba8: appleSiliconRowEncoder(triple),
})
const experiments = renderExperiments()
const ifStale = process.argv.includes('--if-stale')
// A preview inventory needs JS module provenance even with fast Rust binaries.
const rendererSourceMaps = process.argv.includes('--with-source-maps') ||
  (profile === 'release' && process.env.VITE_SOURCEMAP !== '0')
const hasExplicitOutDir = process.argv.some(arg => arg.startsWith('--out-dir='))
const requestedPgoDir = pgoReleaseDir(process.argv.slice(2), process.env)
let verifiedPgo = null
if (requestedPgoDir) {
  if (profile !== 'release') throw new Error('--pgo-dir requires --profile=release (default production build)')
  if (separateBinaries) throw new Error('--pgo-dir requires default multi-call native binaries')
  verifiedPgo = await validatePgoReleaseDir(requestedPgoDir, {
    expectedHost: crtContract.rustTarget,
    expectedFeatures: nativeFeatures,
    expectedPlatform: targetHost.platform,
  })
}
const bun = process.env.BUN_EXECUTABLE || 'bun'
const nativeContext = profile === 'desktop-dev' && !triple && !hasExplicitOutDir ? nativeBuildContext() : undefined
let reuseNative
const inputs = await buildInputs(core)
if (ifStale && !triple && !hasExplicitOutDir) {
  const reusable = await isCurrentDesktopBuild(desktop, {
    core,
    output,
    expectedProfile: profile,
    expectedRendererSourceMaps: rendererSourceMaps,
    expectedTarget: null,
    expectedPlatform: process.platform,
    expectedArch: process.arch,
    expectedNativeFeatures: nativeFeatures,
    expectedRenderExperiments: experiments,
    expectedInputs: inputs,
  }, nativeContext)
  if (reusable.current) {
    console.log(`Desktop build in ${output} is already current (${profile}); skipping rebuild (--if-stale)`)
    process.exit(0)
  }
  reuseNative = reusable.nativeReuse
  if (reuseNative) console.log('Renderer-only change: reusing verified native desktop artifacts')
}
// A Windows rebuild must start with a clean payload for the target machine.
// The freshness check above needs access to the previously staged binaries.
if (!reuseNative && targetHost.platform === 'win32') {
  await rm(path.join(output, 'bin'), { recursive: true, force: true })
  await rm(path.join(output, 'sidecar'), { recursive: true, force: true })
}
const bundledFfmpeg = await installBundledFfmpeg({ desktop, output, platform: targetHost.platform, arch: targetHost.arch })
if (bundledFfmpeg.installed) console.log(`Bundled FFmpeg (${bundledFfmpeg.triple}) -> ${bundledFfmpeg.dest}`)
else console.warn(`FFmpeg is not vendored for ${bundledFfmpeg.triple}; motion video export stays unavailable (vendor a verified binary under vendor/ffmpeg/${bundledFfmpeg.triple} with its license notices; win32-x64 can run frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download)`)
// Locate the design-noise LUT resource in cargo's build-script output. Build
// scripts run for the host, but cargo files their OUT_DIR under the active
// target's profile directory; search both the host and cross-target roots and
// take the freshest non-empty file (the bytes are target-independent).
async function findNoiseLutResource(targetRoot, triple, profile) {
  const roots = [path.join(targetRoot, profile, 'build')]
  if (triple) roots.push(path.join(targetRoot, triple, profile, 'build'))
  let best = null
  for (const root of roots) {
    let entries = []
    try {
      entries = await readdir(root)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.startsWith('futureox-design-noise-')) continue
      const candidate = path.join(root, entry, 'out', 'texture_noise', 'futureox-noise-luts.v1.bin')
      const info = await stat(candidate).catch(() => null)
      if (!info || !info.isFile() || info.size <= 0) continue
      if (!best || info.mtimeMs > best.mtimeMs) best = { file: candidate, mtimeMs: info.mtimeMs }
    }
  }
  return best?.file ?? null
}
// Build the existing React client and its real Rust/WASM kernel, not a second renderer.
// Forward `--fast` (`desktop-dev`) and `--debug` (`dev`) to build-web.py so dev
// iterations avoid full Thin LTO / single-CGU release WASM compilation.
const wasmProfile = profile === 'debug' ? 'dev' : profile
// build:kernel always verifies the input fingerprint/output stamp and reuses
// current bindings; the outer --if-stale flag still controls skipping the whole
// desktop build above.
const kernelBuildFlags = wasmProfile === 'release' ? [] : ['--profile', wasmProfile]
const kernelBuildArgs = kernelBuildFlags.length
  ? ['run', 'build:kernel', '--', ...kernelBuildFlags]
  : ['run', 'build:kernel']
const targetRoot = process.env.CARGO_TARGET_DIR
  ? path.resolve(design, process.env.CARGO_TARGET_DIR)
  : path.join(design, 'target')
// 'debug' needs no flag (cargo dev profile); 'desktop-dev' and 'release' are
// selected explicitly. Artifacts land in target/<profile>/ for all three, or
// target/<triple>/<profile>/ for an explicit cross target.
const cargoProfileFlags =
  profile === 'release'
    ? ['--release']
    : profile === 'desktop-dev'
      ? ['--profile', 'desktop-dev']
      : []
const splitJobs = Math.max(2, Math.floor((os.availableParallelism?.() ?? os.cpus().length ?? 4) / 2))
const runNativeCargo = (nativeJobs = windowsJobs?.native) => {
  if (reuseNative || verifiedPgo) return Promise.resolve()
  const baseEnv = nativeBuildEnvironment(profile)
  const env = windowsJobs || (parallelCargo && !baseEnv.CARGO_BUILD_JOBS)
    ? { ...baseEnv, CARGO_BUILD_JOBS: nativeJobs ?? String(splitJobs) }
    : baseEnv
  return runBuildCommandAsync(
    'cargo',
    [
      'build',
      '--locked',
      '--manifest-path',
      path.join(design, 'Cargo.toml'),
      '-p',
      'futureox-design-desktop-backend',
      '--bin',
      'futureox-design-desktop-backend',
      ...(separateBinaries
        ? [
            '-p',
            'futureox-design-gpu',
            '--bin',
            'design-render',
            '-p',
            'futureox-design-kernel',
            '--bin',
            'design-prepare',
          ]
        : []),
      '-p',
      'futureox-design-agent',
      '--bin',
      'futureox-design-agent',
      '-p',
      'design-display-probe',
      '--bin',
      'design-display-probe',
      ...(buildNativeAddon
        ? ['-p', 'futureox-design-desktop-napi', '--lib']
        : []),
      ...cargoProfileFlags,
      ...(triple ? ['--target', triple] : []),
      ...(nativeFeatures.length ? ['--features', nativeFeatures.join(',')] : []),
    ],
    design,
    { env },
  )
}
const kernelEnv = parallelCargo && !reuseNative && !verifiedPgo
  ? {
      ...process.env,
      FUTUREOX_WASM_CARGO_TARGET_DIR: process.env.FUTUREOX_WASM_CARGO_TARGET_DIR || `${targetRoot}-wasm`,
      ...(!windowsJobs && process.env.CARGO_BUILD_JOBS ? {} : { CARGO_BUILD_JOBS: windowsJobs?.wasm ?? String(splitJobs) }),
    }
  : windowsJobs?.parallel === false ? { ...process.env, CARGO_BUILD_JOBS: windowsJobs.wasm } : process.env
const buildRendererAfterKernel = () =>
  renderDiagnosticBuildIdentity(core, 'build', { sources: async () => inputs }).then(renderIdentity =>
    stageCheckedRenderer(
      output,
      () => runBuildCommandAsync(bun, ['run', 'typecheck:build'], path.join(core, 'frontend/design-client')),
      stagedRenderer => runBuildCommandAsync(
        bun,
        [
          'run',
          'vite',
          'build',
          '--base',
          './',
          '--outDir',
          stagedRenderer,
          '--emptyOutDir',
        ],
        path.join(core, 'frontend/design-client'),
        { env: { ...process.env,
          FUTUREOX_RENDER_DIAGNOSTIC_BUILD_IDENTITY: JSON.stringify(renderIdentity),
          ...rendererSwitchEnvironment(experiments),
          VITE_SOURCEMAP: rendererSourceMaps ? '1' : '0' } },
      ),
    ),
  )
if (parallelCargo && !reuseNative && !verifiedPgo) {
  // With an isolated WASM target dir, WASM + renderer and native Cargo compile concurrently.
  const kernel = runBuildCommandAsync(bun, kernelBuildArgs, path.join(core, 'frontend/design-client'), { env: kernelEnv })
  await Promise.all([
    kernel.then(buildRendererAfterKernel),
    runBuildCommandAsync(bun, ['scripts/bundle-host.mjs', `--out-dir=${output}`], desktop),
    windowsJobs?.parallel && profile === 'desktop-dev'
      ? windowsNativeJobs(windowsJobs, kernel).then(runNativeCargo)
      : runNativeCargo(),
  ])
} else {
  // Host bundling reads neither the generated bindings nor the Cargo target
  // directory. Overlap it with WASM, leaving more cores free for Vite and MSVC.
  // Vite still waits for the current kernel and the two Cargo builds never
  // compete for the shared target lock.
  await Promise.all([
    runBuildCommandAsync(bun, kernelBuildArgs, path.join(core, 'frontend/design-client'), { env: kernelEnv }),
    runBuildCommandAsync(bun, ['scripts/bundle-host.mjs', `--out-dir=${output}`], desktop),
  ])
  await Promise.all([
    buildRendererAfterKernel(),
    runNativeCargo(),
  ])
}
const nativeDir = cargoArtifactDirectory(targetRoot, triple, profile)
const executable = targetHost.windows ? '.exe' : ''
// A cross target builds another platform or architecture; every staged native
// image must carry that target's format and architecture, and the manifest
// records it rather than the host's.
const expectedArch = targetHost.arch
const expectedPlatform = targetHost.platform
if (!reuseNative) {
  const sidecarTarget = { expectedArch, expectedPlatform }
  const binary = `futureox-design-desktop-backend${executable}`
  const installedSidecar = path.join(output, 'sidecar', binary)
  await mkdir(path.join(output, 'sidecar'), { recursive: true })
  await installSidecar(verifiedPgo ? verifiedPgo.sidecar : path.join(nativeDir, binary), installedSidecar, sidecarTarget)
  // Native render loop (item ④): the design-render serve-mode binary and the
  // CJK text font land where the main process resolves them (dist in dev,
  // process.resourcesPath when packaged — see src/native-render.mjs).
  // In default multi-call mode, design-render and design-prepare are hardlinked
  // to the primary sidecar executable and dispatch by argv[0] (`multi_call.rs`).
  const renderBinary = `design-render${executable}`
  await mkdir(path.join(output, 'bin'), { recursive: true })
  if (separateBinaries) {
    await installSidecar(path.join(nativeDir, renderBinary), path.join(output, 'bin', renderBinary), sidecarTarget)
  } else {
    await installSidecarLink(installedSidecar, path.join(output, 'bin', renderBinary), sidecarTarget)
  }
  const prepareBinary = `design-prepare${executable}`
  if (separateBinaries) {
    await installSidecar(path.join(nativeDir, prepareBinary), path.join(output, 'bin', prepareBinary), sidecarTarget)
  } else {
    await installSidecarLink(installedSidecar, path.join(output, 'bin', prepareBinary), sidecarTarget)
  }
  // The design-noise build script packages the 11 numeric LUTs into one
  // read-only resource file with a SHA-256 manifest. Every native role maps this
  // single file (shared OS page cache) instead of decompressing private heap
  // copies. Stage one copy at the runtime root so sidecar/ and bin/ children
  // resolve the same inode; runtime lookup checks <exe dir> then <exe dir>/.. .
  const lutResource = 'futureox-noise-luts.v1.bin'
  const lutSource = verifiedPgo ? verifiedPgo.noiseLut : await findNoiseLutResource(targetRoot, triple, profile)
  if (!lutSource) {
    throw new Error(`design-noise build output is missing ${lutResource}; rebuild the native workspace`)
  }
  const lutStage = await mkdtemp(path.join(output, '.noise-luts-'))
  try {
    const staged = path.join(lutStage, lutResource)
    await copyFile(lutSource, staged, constants.COPYFILE_FICLONE)
    await rename(staged, path.join(output, lutResource))
  } finally {
    await rm(lutStage, { recursive: true, force: true })
  }
  const agentBinary = `futureox-design-agent${executable}`
  await installSidecar(verifiedPgo ? verifiedPgo.agent : path.join(nativeDir, agentBinary), path.join(output, 'bin', agentBinary), sidecarTarget)
  // Trusted display capability probe (issue #2237). The host runs it once at
  // startup; it is non-Windows too (a completed "unsupported" report) so the host
  // never branches on a missing resource.
  const displayProbeBinary = `design-display-probe${executable}`
  await installSidecar(verifiedPgo ? verifiedPgo.displayProbe : path.join(nativeDir, displayProbeBinary), path.join(output, 'bin', displayProbeBinary), sidecarTarget)
  if (buildNativeAddon) {
    const addonCdylib = targetHost.platform === 'darwin'
      ? 'libfutureox_design_desktop_napi.dylib'
      : targetHost.windows
        ? 'futureox_design_desktop_napi.dll'
        : 'libfutureox_design_desktop_napi.so'
    await copyFile(
      path.join(nativeDir, addonCdylib),
      path.join(output, 'bin', 'design-desktop-napi.node'),
      constants.COPYFILE_FICLONE,
    )
  }
  if (targetHost.windows && crtContract.crt === 'static-msvc') {
    for (const relative of [
      `sidecar/${binary}`,
      `bin/${renderBinary}`,
      `bin/${prepareBinary}`,
      `bin/${agentBinary}`,
      `bin/${displayProbeBinary}`,
    ]) {
      await assertStaticMsvcCrtFile(path.join(output, ...relative.split('/')), {
        label: relative,
        expectedArch,
      })
    }
  }
}
const font = path.join(core, 'frontend/design-client/public/fonts/NotoSansSC.ttf')
await mkdir(path.join(output, 'fonts'), { recursive: true })
await copyFile(font, path.join(output, 'fonts', 'NotoSansSC.ttf'), constants.COPYFILE_FICLONE)
for (const notice of ['OFL.txt', 'source.json']) {
  await copyFile(path.join(path.dirname(font), notice), path.join(output, 'fonts', notice), constants.COPYFILE_FICLONE)
}
console.log(
  `Built ${targetHost.platform}/${targetHost.arch} desktop renderer, Rust sidecar, and design agent in ${output}` +
    `${triple ? ` (target ${triple})` : ''}`,
)

assert.deepEqual(
  await buildInputs(core),
  inputs,
  'Source changed during desktop build; rebuild before packaging',
)
// Never bless a binary that changed while the renderer was compiling.
const nativeReuse = nativeContext ? { context: nativeContext, files: nativeArtifactHashes(output) } : undefined
if (reuseNative) assert.deepEqual(nativeReuse, reuseNative, 'Native artifacts changed during desktop build')
await writeFile(
  path.join(output, 'build-manifest.json'),
  `${JSON.stringify(
    {
      format: 1,
      builtAt: new Date().toISOString(),
      // The platform and architecture of the staged binaries, which differ from
      // the host for a cross target; packaging then refuses an unverified tree.
      platform: targetHost.platform,
      arch: targetHost.arch,
      target: triple,
      rustTarget: crtContract.rustTarget,
      crt: crtContract.crt,
      profile,
      nativeFeatures,
      nativeReuse,
      pgo: verifiedPgo
        ? { profileSha256: verifiedPgo.manifest.profileSha256, bolt: verifiedPgo.manifest.bolt ?? { enabled: false } }
        : undefined,
      renderExperiments: experiments,
      rendererSourceMaps,
      sources: inputs,
      hostBundles: await hostBundleHashes(output),
    },
    null,
    2,
  )}\n`,
)

await rm(path.join(output, PROFILING_SIDECAR_MARKER), { force: true })
