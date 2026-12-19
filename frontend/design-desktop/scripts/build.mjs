import assert from 'node:assert/strict'
import { buildInputs, buildOutput, buildProfile, buildTarget, cargoArtifactDirectory, hostBundleHashes, isCurrentDesktopBuild, PROFILING_SIDECAR_MARKER, renderExperiments, targetCrtContract, targetDetails } from './build-inputs.mjs'
import { installBundledFfmpeg } from './ffmpeg-bundle.mjs'
import { installSidecar, installSidecarLink } from './install-sidecar.mjs'
import { assertStaticMsvcCrtFile } from './pe-imports.mjs'
import { stageCheckedRenderer } from './renderer-staging.mjs'
import { renderDiagnosticBuildIdentity } from './render-diagnostic-build.mjs'
import { runBuildCommandAsync } from './lib/run-command.mjs'
import { constants } from 'node:fs'
import { mkdir, writeFile, copyFile, mkdtemp, rename, rm, readdir, stat } from 'node:fs/promises'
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
const nativeFeatures = [
  ...(separateBinaries ? [] : ['futureox-design-desktop-backend/multi-call']),
  ...(process.argv.includes('--mapped-source-snapshot')
    ? ['futureox-design-kernel/mapped-source-snapshot', 'futureox-design-desktop-backend/mapped-source-snapshot']
    : []),
]
const experiments = renderExperiments()
const ifStale = process.argv.includes('--if-stale')
// A preview inventory needs JS module provenance even with fast Rust binaries.
const rendererSourceMaps = process.argv.includes('--with-source-maps') ||
  (profile === 'release' && process.env.VITE_SOURCEMAP !== '0')
const hasExplicitOutDir = process.argv.some(arg => arg.startsWith('--out-dir='))
const bun = process.env.BUN_EXECUTABLE || 'bun'
const inputs = await buildInputs(core)
if (ifStale && !triple && !hasExplicitOutDir) {
  const reusable = await isCurrentDesktopBuild(desktop, {
    core,
    output,
    expectedProfile: profile,
    expectedRendererSourceMaps: rendererSourceMaps,
    expectedTarget: null,
    expectedNativeFeatures: nativeFeatures,
    expectedRenderExperiments: experiments,
    expectedInputs: inputs,
  })
  if (reusable.current) {
    console.log(`Desktop build in ${output} is already current (${profile}); skipping rebuild (--if-stale)`)
    process.exit(0)
  }
}
// A Windows rebuild must start with a clean payload for the target machine.
// The freshness check above needs access to the previously staged binaries.
if (targetHost.platform === 'win32') {
  await rm(path.join(output, 'bin'), { recursive: true, force: true })
  await rm(path.join(output, 'sidecar'), { recursive: true, force: true })
}
const bundledFfmpeg = await installBundledFfmpeg({ desktop, output, platform: targetHost.platform, arch: targetHost.arch })
if (bundledFfmpeg.installed) console.log(`Bundled FFmpeg (${bundledFfmpeg.triple}) -> ${bundledFfmpeg.dest}`)
else console.warn(`FFmpeg is not vendored for ${bundledFfmpeg.triple}; motion video export stays unavailable (only win32-x64 vendors a binary: run scripts/ffmpeg-fetch.mjs --download on a win32/x64 host)`)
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
const kernelBuildFlags = [
  ...(wasmProfile === 'release' ? [] : ['--profile', wasmProfile]),
  ...(ifStale ? ['--if-stale'] : []),
]
const kernelBuildArgs = kernelBuildFlags.length
  ? ['run', 'build:kernel', '--', ...kernelBuildFlags]
  : ['run', 'build:kernel']
// The kernel can replace an older, valid WASM in this checkout. Capture
// the public asset only after its producer succeeds, before Vite copies it.
const kernelBuild = runBuildCommandAsync(bun, kernelBuildArgs, path.join(core, 'frontend/design-client'))
const identity = renderDiagnosticBuildIdentity(core, 'build', {
  sources: async () => inputs,
  kernelReady: kernelBuild,
})
// 'debug' needs no flag (cargo dev profile); 'desktop-dev' and 'release' are
// selected explicitly. Artifacts land in target/<profile>/ for all three, or
// target/<triple>/<profile>/ for an explicit cross target.
const cargoProfileFlags =
  profile === 'release'
    ? ['--release']
    : profile === 'desktop-dev'
      ? ['--profile', 'desktop-dev']
      : []
const nativeCargoEnv = (() => {
  if (profile !== 'release') return process.env
  const env = { ...process.env }
  if (env.CARGO_ENCODED_RUSTFLAGS) {
    env.CARGO_ENCODED_RUSTFLAGS = `${env.CARGO_ENCODED_RUSTFLAGS}\x1f-C\x1fstrip=symbols`
  } else {
    env.RUSTFLAGS = [env.RUSTFLAGS, '-C', 'strip=symbols'].filter(Boolean).join(' ')
  }
  return env
})()
// Run frontend typecheck + Vite bundle, the host entry bundling, and native
// Cargo builds in parallel, once the WASM kernel build has produced the current
// generated bindings/public WASM. Typecheck and Vite run concurrently inside
// stageRendererBuild so a typecheck failure still aborts before the staged
// renderer is swapped into output/renderer.
await Promise.all([
  identity.then(renderIdentity => stageCheckedRenderer(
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
        VITE_DESIGN_ADAPTIVE_PAN_TILES: experiments.includes('VITE_DESIGN_ADAPTIVE_PAN_TILES') ? '1' : '0',
        VITE_DESIGN_CAMERA_CADENCE: experiments.includes('VITE_DESIGN_CAMERA_CADENCE') ? '1' : '0',
        VITE_DESIGN_RECYCLE_PROGRAMS: experiments.includes('VITE_DESIGN_RECYCLE_PROGRAMS') ? '1' : '0',
        VITE_DESIGN_SOURCE_TILE_BYTES: experiments.includes('VITE_DESIGN_SOURCE_TILE_BYTES') ? '1' : '0',
        VITE_DESIGN_RIGID_SIBLING_SELECTION: experiments.includes('VITE_DESIGN_RIGID_SIBLING_SELECTION') ? '1' : '0',
        VITE_DESIGN_GPU_ZOOM: experiments.includes('VITE_DESIGN_GPU_ZOOM') ? '1' : '0',
        VITE_DESIGN_VIEWPORT_SOLIDS: experiments.includes('VITE_DESIGN_VIEWPORT_SOLIDS') ? '1' : '0',
        VITE_DESIGN_SPATIAL_SOLID_BATCH: experiments.includes('VITE_DESIGN_SPATIAL_SOLID_BATCH') ? '1' : '0',
        VITE_SOURCEMAP: rendererSourceMaps ? '1' : '0' } },
    ),
  )),
  // Single-file host startup artifacts (dist/main.mjs, dist/preload.cjs).
  // Packaging stages these over the raw entry copies; worker entries and
  // runtime-read data files keep their standalone src layout.
  runBuildCommandAsync(bun, ['scripts/bundle-host.mjs', `--out-dir=${output}`], desktop),
  runBuildCommandAsync(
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
      ...cargoProfileFlags,
      ...(triple ? ['--target', triple] : []),
      ...(nativeFeatures.length ? ['--features', nativeFeatures.join(',')] : []),
    ],
    design,
    { env: nativeCargoEnv },
  ),
])
const targetRoot = process.env.CARGO_TARGET_DIR
  ? path.resolve(design, process.env.CARGO_TARGET_DIR)
  : path.join(design, 'target')
const nativeDir = cargoArtifactDirectory(targetRoot, triple, profile)
const executable = targetHost.windows ? '.exe' : ''
// A cross target builds another architecture; every PE image we stage must carry
// that architecture, and the manifest records it rather than the host's.
const expectedArch = targetHost.windows ? targetHost.arch : null
const binary = `futureox-design-desktop-backend${executable}`
const installedSidecar = path.join(output, 'sidecar', binary)
await mkdir(path.join(output, 'sidecar'), { recursive: true })
await installSidecar(path.join(nativeDir, binary), installedSidecar, { expectedArch })
// Native render loop (item ④): the design-render serve-mode binary and the
// CJK text font land where the main process resolves them (dist in dev,
// process.resourcesPath when packaged — see src/native-render.mjs).
// In default multi-call mode, design-render and design-prepare are hardlinked
// to the primary sidecar executable and dispatch by argv[0] (`multi_call.rs`).
const renderBinary = `design-render${executable}`
await mkdir(path.join(output, 'bin'), { recursive: true })
if (separateBinaries) {
  await installSidecar(path.join(nativeDir, renderBinary), path.join(output, 'bin', renderBinary), { expectedArch })
} else {
  await installSidecarLink(installedSidecar, path.join(output, 'bin', renderBinary), { expectedArch })
}
const prepareBinary = `design-prepare${executable}`
if (separateBinaries) {
  await installSidecar(path.join(nativeDir, prepareBinary), path.join(output, 'bin', prepareBinary), { expectedArch })
} else {
  await installSidecarLink(installedSidecar, path.join(output, 'bin', prepareBinary), { expectedArch })
}
// The design-noise build script packages the 11 numeric LUTs into one
// read-only resource file with a SHA-256 manifest. Every native role maps this
// single file (shared OS page cache) instead of decompressing private heap
// copies. Stage one copy at the runtime root so sidecar/ and bin/ children
// resolve the same inode; runtime lookup checks <exe dir> then <exe dir>/.. .
const lutResource = 'futureox-noise-luts.v1.bin'
const lutSource = await findNoiseLutResource(targetRoot, triple, profile)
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
await installSidecar(path.join(nativeDir, agentBinary), path.join(output, 'bin', agentBinary), { expectedArch })
// Trusted display capability probe (issue #2237). The host runs it once at
// startup; it is non-Windows too (a completed "unsupported" report) so the host
// never branches on a missing resource.
const displayProbeBinary = `design-display-probe${executable}`
await installSidecar(path.join(nativeDir, displayProbeBinary), path.join(output, 'bin', displayProbeBinary), { expectedArch })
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
