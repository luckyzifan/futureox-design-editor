// Capture build provenance without claiming byte-reproducibility. Generated bindings,
// WASM and renderer output are artifact hashes, not compiler source inputs.
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { nativeArtifactHashes, onlyRendererChanged } from './build-native-reuse.mjs'
import { hashFiles, sha256Hex } from '../../../scripts/fastscan.mjs'
import { RENDERER_DOCUMENTS } from './package-source.mjs'
import { expectedNativeInstallPaths } from './release-package-resources.mjs'

export const BUILD_DIRECTORIES = [
  'frontend/design-desktop/src',
  'frontend/design-mcp/src',
  'frontend/design-desktop/assets',
  'frontend/design-desktop/scripts',
  'frontend/design-client/src',
  'frontend/design-client/public',
  'design-studio/crates/design-foundation/src',
  'design-studio/crates/design-noise/src',
  'design-studio/crates/design-geometry/src',
  'design-studio/crates/design-color/src',
  'design-studio/crates/design-raster/src',
  'design-studio/crates/design-native-accel/src',
  'design-studio/crates/design-native-accel/csrc',
  'design-studio/crates/design-runtime/src',
  'design-studio/crates/design-formats/src',
  'design-studio/crates/design-gpu-packet/src',
  'design-studio/crates/design-model/src',
  'design-studio/crates/design-text/src',
  'design-studio/crates/design-kernel/src',
  'design-studio/crates/splash-glyph/src',
  'design-studio/crates/design-desktop-backend/src',
  'design-studio/crates/design-desktop-napi/src',
  'design-studio/crates/design-gpu/src',
  'design-studio/crates/design-agent/src',
  'design-studio/crates/design-display-probe/src',
  'design-studio/crates/design-gpu-packet/shaders',
  'vendor/moxcms/src',
  'vendor/flo_curves/src',
  'vendor/ttf-parser/src',
]
export const BUILD_FILES = [
  'frontend/design-client/bun.lock',
  'frontend/design-desktop/bun.lock',
  'frontend/design-client/package.json',
  'frontend/design-client/vite.config.ts',
  'frontend/design-client/scripts/production-public.mjs',
  'THIRD_PARTY_NOTICES.md',
  'frontend/design-client/tsconfig.json',
  'frontend/design-client/tsconfig.build.json',
  ...RENDERER_DOCUMENTS.map(file => 'frontend/design-client/' + file),
  'frontend/design-desktop/package.json',
  'docs/ELECTRON_LOCAL_MCP.md',
  'design-studio/Cargo.toml',
  'design-studio/Cargo.lock',
  'design-studio/crates/design-foundation/Cargo.toml',
  'design-studio/crates/design-noise/Cargo.toml',
  'design-studio/crates/design-noise/build.rs',
  'design-studio/crates/design-geometry/Cargo.toml',
  'design-studio/crates/design-color/Cargo.toml',
  'design-studio/crates/design-raster/Cargo.toml',
  'design-studio/crates/design-native-accel/Cargo.toml',
  'design-studio/crates/design-native-accel/build.rs',
  'design-studio/crates/design-runtime/Cargo.toml',
  'design-studio/crates/design-formats/Cargo.toml',
  'design-studio/crates/design-gpu-packet/Cargo.toml',
  'design-studio/crates/design-model/Cargo.toml',
  'design-studio/crates/design-text/Cargo.toml',
  'design-studio/crates/design-kernel/Cargo.toml',
  'design-studio/crates/design-kernel/build.rs',
  'design-studio/crates/splash-glyph/Cargo.toml',
  'design-studio/crates/design-desktop-backend/Cargo.toml',
  'design-studio/crates/design-desktop-napi/Cargo.toml',
  'design-studio/crates/design-desktop-napi/build.rs',
  'design-studio/crates/design-gpu/Cargo.toml',
  'design-studio/crates/design-agent/Cargo.toml',
  'design-studio/crates/design-display-probe/Cargo.toml',
  'design-studio/scripts/build-web.py',
  'rust-toolchain.toml',
  '.cargo/config.toml',
  'vendor/moxcms/Cargo.toml',
  'vendor/flo_curves/Cargo.toml',
  'vendor/flo_curves/LICENSE',
  'vendor/flo_curves/PATCHES.md',
  'vendor/ttf-parser/Cargo.toml',
  'vendor/ttf-parser/LICENSE-APACHE',
  'vendor/ttf-parser/LICENSE-MIT',
  'vendor/ttf-parser/PATCHES.md',
  'frontend/design-desktop/vendor/ffmpeg/README.md',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/ffmpeg',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/LICENSE.txt',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/BUILD.txt',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/rebuild.sh',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.GPLv2',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.GPLv3',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.LGPLv2.1',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.LGPLv3',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/x264-COPYING',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/libvpx-LICENSE',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/source.json',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/sources/ffmpeg-n7.0.2.tar.gz',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/sources/libvpx-1.15.2.tar.gz',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/sources/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz',
  'frontend/design-desktop/vendor/ffmpeg/darwin-arm64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/darwin-x64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/linux-arm64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/win32-arm64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/win32-x64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/win32-x64/source.json',
]

// Cargo chooses RUSTFLAGS before target-specific rustflags, which would
// discard the repository's +crt-static on MSVC. Only set the profile key.
export function nativeBuildEnvironment(profile, env = process.env) {
  return profile === 'release' ? { ...env, CARGO_PROFILE_RELEASE_STRIP: 'symbols' } : env
}

export function buildProfile(args) {
  const chosen = ['--debug', '--fast', '--release'].filter((flag) => args.includes(flag))
  if (chosen.length > 1) throw Error(`Choose one of --debug, --fast or --release (got ${chosen.join(' + ')})`)
  if (chosen[0] === '--debug') return 'debug'
  if (chosen[0] === '--fast') return 'desktop-dev'
  return 'release'
}

/**
 * The Rust target selected for the native build: `--target <triple>`,
 * `--target=<triple>`, or CARGO_BUILD_TARGET. No triple keeps the host target,
 * which is the byte-identical default every existing caller gets.
 */
export function buildTarget(args, env = process.env) {
  const values = []
  for (const [index, arg] of args.entries()) {
    if (arg === '--target') {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) throw Error('--target requires a Rust target triple')
      values.push(value)
    } else if (arg.startsWith('--target=')) {
      const value = arg.slice('--target='.length)
      if (!value) throw Error('--target requires a Rust target triple')
      values.push(value)
    }
  }
  const fromEnv = env.CARGO_BUILD_TARGET?.trim() ?? ''
  if (values.length > 1) throw Error(`Choose one --target (got ${values.join(', ')})`)
  // One triple only: the host target and an explicit cross target cannot both apply.
  if (values.length && fromEnv) throw Error('Provide either --target or CARGO_BUILD_TARGET, not both')
  const triple = values[0] ?? fromEnv
  if (!triple) return null
  if (!/^[a-z0-9_]+(?:-[a-z0-9_]+)+$/.test(triple)) throw Error(`Unsupported Rust target triple: ${triple}`)
  if (triple === UNIVERSAL_DARWIN_TARGET) {
    throw Error(`${triple} is a packaging target; build the x86_64 and aarch64 macOS targets separately`)
  }
  if (/^i686-/.test(triple) && triple !== 'i686-pc-windows-msvc') {
    throw Error(`Unsupported 32-bit desktop target ${triple}; only the explicit Windows MSVC i686 target has a supported 32-bit ABI`)
  }
  return triple
}

export const UNIVERSAL_DARWIN_TARGET = 'universal-apple-darwin'

/** The platform, architecture, and .exe-ness of one target triple. */
export function targetDetails(triple, hostPlatform = process.platform, hostArch = process.arch) {
  if (!triple) {
    if (hostArch === 'ia32' || hostArch === 'x86') {
      throw Error(`Unsupported 32-bit desktop host ${hostPlatform}/${hostArch}; use a 64-bit host and the explicit i686-pc-windows-msvc native target if needed`)
    }
    if (!DESKTOP_TARGET_PLATFORMS.includes(hostPlatform) || !['x64', 'arm64'].includes(hostArch)) {
      throw Error(`Unsupported desktop target platform or architecture: ${hostPlatform}/${hostArch}`)
    }
    return { platform: hostPlatform, arch: hostArch, windows: hostPlatform === 'win32' }
  }
  if (triple === UNIVERSAL_DARWIN_TARGET) {
    return { platform: 'darwin', arch: 'universal', windows: false }
  }
  const platform = /-windows-/.test(triple) ? 'win32' : /-apple-darwin$/.test(triple) ? 'darwin' : /-linux-/.test(triple) ? 'linux' : null
  if (!platform) throw Error(`Unsupported Rust target platform: ${triple}`)
  if (/^i686-/.test(triple) && triple !== 'i686-pc-windows-msvc') {
    throw Error(`Unsupported Rust target architecture: ${triple} (unsupported i686 ABI)`)
  }
  const arch = /^x86_64-/.test(triple) ? 'x64' : /^aarch64-/.test(triple) ? 'arm64' : triple === 'i686-pc-windows-msvc' ? 'x86' : null
  if (!arch) throw Error(`Unsupported Rust target architecture: ${triple}`)
  return { platform, arch, windows: platform === 'win32' }
}

const DEFAULT_RUST_TARGETS = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
}

export const DESKTOP_TARGET_PLATFORMS = Object.freeze(['linux', 'darwin', 'win32'])
export const DESKTOP_TARGET_ARCHES = Object.freeze(['x64', 'arm64', 'x86', 'universal'])

/** Electron packager names Node's x86 architecture "ia32". */
export function desktopElectronArch(arch) {
  if (!DESKTOP_TARGET_ARCHES.includes(arch)) throw Error(`Unsupported desktop architecture: ${arch}`)
  return arch === 'x86' ? 'ia32' : arch
}

/**
 * Electron architecture admitted by the desktop packager. i686 is a
 * native-components-only target: Electron 44 dropped win32/ia32 binaries, so
 * packaging fails closed instead of requesting an archive that does not exist.
 */
export function desktopPackagingArch(arch) {
  if (arch === 'x86') {
    throw Error('i686 desktop packaging is unsupported: Electron 44 dropped win32/ia32 binaries; i686-pc-windows-msvc is a native-components-only target')
  }
  return desktopElectronArch(arch)
}

/**
 * Validate a build manifest's target platform/architecture and optional explicit
 * target. Cross-target manifests are accepted when their fields agree; callers
 * that need the host target can pass expectedPlatform/expectedArch.
 */
export function validateDesktopTarget(manifest, { expectedPlatform, expectedArch } = {}) {
  if (!manifest || typeof manifest !== 'object' ||
      !DESKTOP_TARGET_PLATFORMS.includes(manifest.platform) ||
      !DESKTOP_TARGET_ARCHES.includes(manifest.arch) ||
      (manifest.arch === 'x86' && (manifest.platform !== 'win32' || manifest.target !== 'i686-pc-windows-msvc'))) {
    throw new Error('Unsupported desktop build platform or architecture')
  }
  if (expectedPlatform !== undefined && manifest.platform !== expectedPlatform) {
    throw new Error(`Desktop build platform mismatch: ${manifest.platform} != ${expectedPlatform}`)
  }
  if (expectedArch !== undefined && manifest.arch !== expectedArch) {
    throw new Error(`Desktop build architecture mismatch: ${manifest.arch} != ${expectedArch}`)
  }
  if (manifest.arch === 'universal' && manifest.platform !== 'darwin') {
    throw new Error('Universal desktop builds are supported only on macOS')
  }
  if (manifest.target !== undefined && manifest.target !== null) {
    const details = targetDetails(manifest.target)
    if (details.platform !== manifest.platform || details.arch !== manifest.arch) {
      throw new Error('Desktop build target mismatch')
    }
  }
  if (typeof manifest.rustTarget === 'string' && manifest.rustTarget) {
    const details = targetDetails(manifest.rustTarget)
    if (details.platform !== manifest.platform || details.arch !== manifest.arch) {
      throw new Error('Desktop build target mismatch')
    }
    const contract = targetCrtContract(manifest.rustTarget)
    if (manifest.crt !== undefined && manifest.crt !== contract.crt) {
      throw new Error('Desktop build CRT contract mismatch')
    }
  }
  return { platform: manifest.platform, arch: manifest.arch }
}

/** Resolve the effective Rust target triple and CRT linkage contract for build manifests. */
export function targetCrtContract(triple, hostPlatform = process.platform, hostArch = process.arch) {
  const details = targetDetails(triple, hostPlatform, hostArch)
  const rustTarget = triple ?? DEFAULT_RUST_TARGETS[`${details.platform}-${details.arch}`] ?? null
  if (!details.windows) return { rustTarget, crt: 'system' }
  if (rustTarget?.endsWith('-pc-windows-msvc')) return { rustTarget, crt: 'static-msvc' }
  if (rustTarget?.endsWith('-windows-gnullvm')) return { rustTarget, crt: 'gnullvm' }
  if (rustTarget?.endsWith('-windows-gnu')) return { rustTarget, crt: 'gnu' }
  return { rustTarget, crt: 'unknown' }
}

/** Cargo writes `target/<triple>/<profile>/` for a cross build and `target/<profile>/` otherwise. */
export function cargoArtifactDirectory(base, triple, profile) {
  return triple ? path.join(base, triple, profile) : path.join(base, profile)
}

/** Explicit isolated build output must be fresh: Vite empties renderer/. */
export async function buildOutput(desktop, args) {
  const selected = args.filter(arg => arg.startsWith('--out-dir='))
  if (selected.length > 1 || selected[0] === '--out-dir=') throw Error('Choose one nonempty --out-dir=PATH')
  if (!selected.length) return path.join(desktop, 'dist')
  const output = path.resolve(selected[0].slice('--out-dir='.length))
  await mkdir(output) // Existing directories, including symlinks, reject.
  return output
}

function isExcludedBuildInput(name) {
  return (
    name === 'frontend/design-client/src/generated' ||
    name === 'frontend/design-client/public/kernel' ||
    name === 'frontend/design-client/public/fidelity' ||
    /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(name)
  )
}

// These are compile-time host switches. Always forward explicit defaults so
// neither Vite defaults nor a previously bundled experiment leak into a run.
const renderSwitches = [
  'VITE_DESIGN_ADAPTIVE_PAN_TILES',
  'VITE_DESIGN_CANVAS_CAMERA_FREE',
  'VITE_DESIGN_GPU_DRIVEN_BINS',
  'VITE_DESIGN_SHARED_MOTION',
  'VITE_DESIGN_RECYCLE_PROGRAMS',
  'VITE_DESIGN_RESIDENT_VERTEX_BANKS',
  'VITE_DESIGN_RIGID_SIBLING_SELECTION',
  'VITE_DESIGN_SPATIAL_SOLID_BATCH',
  'VITE_DESIGN_VIEWPORT_SOLIDS',
  'VITE_DESIGN_WASM_THREADS',
  'VITE_DESIGN_WORKER_OFFSCREEN_PRESENT',
]

// Promoted high-refresh / large-file presentation switches: default on ('1'),
// with explicit '0' kill switches recorded in the build manifest so negative
// controls stay isolated from normal builds.
const promotedRenderSwitches = [
  'VITE_DESIGN_ADAPTIVE_TILE_BUDGET',
  'VITE_DESIGN_CAMERA_CADENCE',
  'VITE_DESIGN_DOUBLE_BUFFER_PRESENT',
  'VITE_DESIGN_GPU_ZOOM',
  'VITE_DESIGN_PRESENTER_TEXTURE_POOL',
  'VITE_DESIGN_SOURCE_TILE_BYTES',
]

export function renderExperiments(env = process.env) {
  return [
    ...renderSwitches.filter(name => env[name] === '1'),
    ...promotedRenderSwitches.filter(name => env[name] === '0').map(name => `${name}=0`),
  ]
}

export function rendererSwitchEnvironment(experiments) {
  return Object.fromEntries([
    ...renderSwitches.map(name => [name, experiments.includes(name) ? '1' : '0']),
    ...promotedRenderSwitches.map(name => [name, experiments.includes(`${name}=0`) ? '0' : '1']),
  ])
}

export const STATIC_DXC_FEATURE = 'futureox-design-gpu/static-dxc'

// Linking DXC into the sidecar (Windows MSVC x86_64 only, downloads DXC at
// build time) is an explicit trusted-build opt-in. Only the exact value "1"
// enables it, and the selected target must be one where wgpu-hal links DXC.
export function staticDxcBuildRequested(env = process.env, triple = null, hostPlatform = process.platform, hostArch = process.arch) {
  if (env.FUTUREOX_DX12_STATIC_DXC !== '1') return false
  const { platform, arch } = targetDetails(triple, hostPlatform, hostArch)
  if (platform !== 'win32' || arch !== 'x64') return false
  return targetCrtContract(triple, hostPlatform, hostArch).rustTarget === 'x86_64-pc-windows-msvc'
}

export const FAST_RGBA8_FEATURE = 'futureox-design-kernel/fast-rgba8'

/** The `fast-rgba8` row encoder is compiled only under `target_os = "macos"` +
 * `target_arch = "aarch64"`, so the feature follows the Rust target (an explicit
 * cross triple, else the host). A cross build keeps the C++ kernel elsewhere. */
export function appleSiliconRowEncoder(triple, hostPlatform = process.platform, hostArch = process.arch) {
  const { platform, arch } = targetDetails(triple, hostPlatform, hostArch)
  return platform === 'darwin' && (arch === 'arm64' || arch === 'universal')
}

export function desktopNativeFeatures({ separateBinaries = false, mappedSourceSnapshot = false, staticDxc = false, fastRgba8 = false } = {}) {
  return [
    ...(separateBinaries ? [] : ['futureox-design-desktop-backend/multi-call']),
    ...(fastRgba8 ? [FAST_RGBA8_FEATURE] : []),
    ...(mappedSourceSnapshot
      ? ['futureox-design-kernel/mapped-source-snapshot', 'futureox-design-desktop-backend/mapped-source-snapshot']
      : []),
    ...(staticDxc ? [STATIC_DXC_FEATURE] : []),
  ]
}

export async function buildInputs(core) {
  async function visit(relative) {
    if (isExcludedBuildInput(relative)) return []
    const entries = await readdir(path.join(core, relative), { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const groups = await Promise.all(entries.map(entry => {
      const name = `${relative}/${entry.name}`
      if (entry.isDirectory()) return visit(name)
      if (entry.isFile()) return isExcludedBuildInput(name) ? [] : [name]
      throw new Error(`Unexpected build input: ${name}`)
    }))
    return groups.flat()
  }
  const groups = await Promise.all(BUILD_DIRECTORIES.map(visit))
  const files = [...groups.flat(), ...BUILD_FILES]

  // Hash with bounded concurrency, preserving deterministic key order. The Node
  // path is the byte-identical default; FUTUREOX_FASTSCAN=1 delegates to the
  // parallel Go scanner (scripts/fastscan.test.mjs proves digest equality).
  return hashFiles(core, files)
}

// Read-only preflight for a local desktop build. This checks its compiler
// inputs and mandatory runtime files. Package signature/byte verification is
// a separate step; optional FFmpeg can be absent on an unvendored host.
export const BUNDLED_HOST_ENTRIES = ['main.mjs', 'preload.cjs']

export function hostBundleHashes(directory) {
  return hashFiles(directory, BUNDLED_HOST_ENTRIES)
}

export function desktopRuntimeFiles(platform = process.platform) {
  return [
    // Bundled host startup artifacts consumed by package.mjs staging.
    ...BUNDLED_HOST_ENTRIES,
    ...RENDERER_DOCUMENTS.map(file => 'renderer/' + file),
    'renderer/kernel/design_kernel_bg.wasm',
    'renderer/fonts/NotoSansSC.ttf',
    'fonts/NotoSansSC.ttf',
    'fonts/OFL.txt',
    'fonts/source.json',
    ...expectedNativeInstallPaths(platform).filter(p => !p.startsWith('bin/ffmpeg')),
  ]
}

export const PROFILING_SIDECAR_MARKER = '.profiling-sidecars'

async function inspectDesktopBuild(
  desktop,
  {
    core = path.resolve(desktop, '../..'),
    output = path.join(desktop, 'dist'),
    expectedProfile,
    expectedTarget,
    expectedPlatform,
    expectedArch,
    expectedNativeFeatures,
    expectedRenderExperiments,
    expectedRendererSourceMaps,
    expectedInputs,
    allowProfilingSidecars = false,
  } = {},
  nativeContext,
) {
  const reject = reason => { throw new Error(`${reason} in ${output}. Rebuild the desktop app first.`) }
  const directories = new Set()
  async function check(relative) {
    let directory = output
    for (const part of ['', ...relative.split('/').slice(0, -1)]) {
      directory = path.join(directory, part)
      if (directories.has(directory)) continue
      const info = await lstat(directory).catch(error => {
        if (error.code === 'ENOENT') reject(`Missing desktop ${relative}`)
        throw error
      })
      if (!info.isDirectory()) reject(`Expected a regular directory for ${relative}`)
      directories.add(directory)
    }
    const info = await lstat(path.join(output, relative)).catch(error => {
      if (error.code === 'ENOENT') reject(`Missing desktop ${relative}`)
      throw error
    })
    if (!info.isFile() || !info.size) reject(`Expected a non-empty regular file for ${relative}`)
  }
  const marker = path.join(output, PROFILING_SIDECAR_MARKER)
  const profiling = await lstat(marker).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (profiling && (!allowProfilingSidecars || !profiling.isFile() || profiling.size !== 6 ||
      await readFile(marker, 'utf8') !== 'ready\n')) {
    reject('Desktop has profiling sidecars or an unfinished profiling install')
  }
  await check('build-manifest.json')
  const manifest = JSON.parse(await readFile(path.join(output, 'build-manifest.json'), 'utf8'))
  if (manifest?.format !== 1) reject('Unsupported desktop build manifest')
  try {
    validateDesktopTarget(manifest, { expectedPlatform, expectedArch })
  } catch (error) {
    reject(error.message)
  }
  if (!['debug', 'desktop-dev', 'release'].includes(manifest.profile) ||
      (expectedProfile !== undefined && manifest.profile !== expectedProfile)) reject('Desktop build profile mismatch')
  if (expectedTarget !== undefined && (manifest.target ?? null) !== expectedTarget)
    reject('Desktop build target mismatch')
  if (expectedNativeFeatures !== undefined && !isDeepStrictEqual(manifest.nativeFeatures ?? [], expectedNativeFeatures))
    reject('Desktop build native feature mismatch')
  if (expectedRenderExperiments !== undefined && !isDeepStrictEqual(manifest.renderExperiments ?? [], expectedRenderExperiments))
    reject('Desktop build render experiment mismatch')
  if (expectedRendererSourceMaps !== undefined && manifest.rendererSourceMaps !== expectedRendererSourceMaps)
    reject('Desktop build renderer source maps mismatch')
  for (const file of desktopRuntimeFiles(manifest.platform)) await check(file)
  if (!isDeepStrictEqual(manifest.hostBundles, await hostBundleHashes(output))) reject('Desktop host bundle hash mismatch')
  const inputs = expectedInputs ?? await buildInputs(core)
  const sameSources = isDeepStrictEqual(manifest.sources, inputs)
  // An ordinary launch, package preflight or explicit target cannot opt into
  // a partial rebuild. The build runner supplies a context only for --fast.
  if (nativeContext && expectedProfile === 'desktop-dev' && expectedTarget === null &&
      !allowProfilingSidecars && (sameSources || onlyRendererChanged(manifest.sources, inputs))) {
    if (manifest.nativeReuse?.context !== nativeContext) reject('Desktop native build context changed')
    if (!isDeepStrictEqual(manifest.nativeReuse.files, nativeArtifactHashes(output, manifest.platform)))
      reject('Desktop native artifact hash mismatch')
    if (!sameSources) return { current: false, reason: 'Renderer sources changed', nativeReuse: manifest.nativeReuse }
  }
  if (!sameSources) reject('Desktop build is stale relative to source')
  return { current: true, manifest }
}

export async function assertCurrentDesktopBuild(desktop, options = {}) {
  const { manifest } = await inspectDesktopBuild(desktop, options)
  return manifest
}

export async function isCurrentDesktopBuild(desktop, options = {}, nativeContext) {
  try {
    return await inspectDesktopBuild(desktop, options, nativeContext)
  } catch (error) {
    return { current: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/** Explicit opt-in path to a verified `scripts/build-native-pgo.mjs` release directory. */
export function pgoReleaseDir(args = [], env = process.env) {
  const flags = args.filter(arg => arg.startsWith('--pgo-dir='))
  if (flags.length > 1 || flags[0] === '--pgo-dir=') {
    throw new Error('Choose one nonempty --pgo-dir=PATH')
  }
  const value = flags[0] ? flags[0].slice('--pgo-dir='.length) : (env.FUTUREOX_NATIVE_PGO_DIR || '').trim()
  return value ? path.resolve(value) : null
}

/**
 * Fail-closed verification of a prebuilt PGO (and optional Linux BOLT) release
 * directory produced by `scripts/build-native-pgo.mjs` before staging it into
 * a production desktop build.
 */
export async function validatePgoReleaseDir(
  pgoDir,
  { expectedHost, expectedFeatures, expectedPlatform = process.platform },
) {
  const manifestPath = path.join(pgoDir, 'pgo.json')
  let manifest
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  } catch {
    throw new Error(`Missing or unreadable PGO manifest at ${manifestPath}`)
  }
  if (manifest.profile !== 'release') {
    throw new Error(`PGO release manifest profile must be release, got ${manifest.profile}`)
  }
  if (expectedHost && manifest.host !== expectedHost) {
    throw new Error(`PGO release host mismatch: ${manifest.host} != ${expectedHost}`)
  }
  const actualFeatures = [...(manifest.features ?? [])].sort()
  const wantedFeatures = [...(expectedFeatures ?? [])].sort()
  if (!isDeepStrictEqual(actualFeatures, wantedFeatures)) {
    throw new Error(`PGO release feature mismatch: ${actualFeatures.join(',')} != ${wantedFeatures.join(',')}`)
  }
  if (!/^[a-f0-9]{64}$/.test(manifest.profileSha256 || '') || !/^[a-f0-9]{64}$/.test(manifest.resourceSha256 || '')) {
    throw new Error('PGO release manifest is missing required SHA-256 receipts')
  }
  const ext = expectedPlatform === 'win32' ? '.exe' : ''
  const requiredFiles = [
    ['sidecar/futureox-design-desktop-backend' + ext, manifest.binaries?.['futureox-design-desktop-backend']],
    ['bin/futureox-design-agent' + ext, manifest.binaries?.['futureox-design-agent']],
    ['bin/design-display-probe' + ext, manifest.binaries?.['design-display-probe']],
    ['futureox-noise-luts.v1.bin', manifest.resourceSha256],
  ]
  for (const [rel, expectedSha] of requiredFiles) {
    if (!/^[a-f0-9]{64}$/.test(expectedSha || '')) {
      throw new Error(`PGO release manifest missing digest for ${rel}`)
    }
    const filePath = path.join(pgoDir, rel)
    const bytes = await readFile(filePath)
    if (sha256Hex(bytes) !== expectedSha) {
      throw new Error(`PGO release artifact digest mismatch for ${rel}`)
    }
  }
  return {
    manifest,
    sidecar: path.join(pgoDir, 'sidecar', 'futureox-design-desktop-backend' + ext),
    agent: path.join(pgoDir, 'bin', 'futureox-design-agent' + ext),
    displayProbe: path.join(pgoDir, 'bin', 'design-display-probe' + ext),
    noiseLut: path.join(pgoDir, 'futureox-noise-luts.v1.bin'),
  }
}
