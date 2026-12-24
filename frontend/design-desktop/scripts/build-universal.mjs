// Build both macOS Rust slices and merge the native sidecars into one
// universal Mach-O runtime tree for packaging (arch: universal). The renderer,
// host bundles and resource files come from the same source inputs; only the
// five native executables (and optional FFmpeg) are lipo-merged and validated.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { assertBinaryFileTarget } from './install-sidecar.mjs'
import { ffmpegNoticeManifest } from './ffmpeg-bundle.mjs'
import { buildInputs, hostBundleHashes, UNIVERSAL_DARWIN_TARGET, validateDesktopTarget } from './build-inputs.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const UNIVERSAL_NATIVE_BINARIES = Object.freeze([
  'sidecar/futureox-design-desktop-backend',
  'bin/design-render',
  'bin/design-prepare',
  'bin/futureox-design-agent',
  'bin/design-display-probe',
])

export function parseUniversalBuildArgs(args) {
  const outDirs = args.filter(arg => arg.startsWith('--out-dir'))
  if (outDirs.length > 1 || outDirs.some(arg => arg === '--out-dir' || arg === '--out-dir=')) throw Error('Choose one nonempty --out-dir=PATH')
  for (const arg of args) {
    if (arg === '--target' || arg.startsWith('--target=')) {
      throw Error('Universal builds choose their own x86_64 and aarch64 Rust targets; do not pass --target')
    }
    if (arg === '--if-stale') throw Error('Universal builds cannot reuse one architecture build as another; do not pass --if-stale')
  }
  const explicitOutput = outDirs.length ? path.resolve(outDirs[0].slice('--out-dir='.length)) : null
  return {
    output: explicitOutput,
    forwarded: args.filter(arg => !arg.startsWith('--out-dir')),
  }
}

export function mergeUniversalManifest({ x64, arm64, hostBundles, builtAt = new Date().toISOString() }) {
  validateDesktopTarget(x64, { expectedPlatform: 'darwin', expectedArch: 'x64' })
  validateDesktopTarget(arm64, { expectedPlatform: 'darwin', expectedArch: 'arm64' })
  if (x64.target !== 'x86_64-apple-darwin' || x64.rustTarget !== 'x86_64-apple-darwin' ||
      arm64.target !== 'aarch64-apple-darwin' || arm64.rustTarget !== 'aarch64-apple-darwin') {
    throw Error('Universal macOS builds require x86_64-apple-darwin and aarch64-apple-darwin slice manifests')
  }
  for (const field of ['profile', 'crt', 'rendererSourceMaps', 'renderExperiments', 'hostBundles']) {
    try {
      assert.deepStrictEqual(x64[field], arm64[field], `slice ${field} mismatch`)
    } catch (error) {
      throw Error(`Universal macOS ${field} differs between slices: ${error.message}`)
    }
  }
  assert.deepStrictEqual(x64.sources, arm64.sources, 'Universal macOS slices were built from different source inputs')
  assert.deepStrictEqual(hostBundles, arm64.hostBundles, 'Universal macOS host bundle hashes differ from the slice manifests')
  const nativeFeatures = [...new Set([...(arm64.nativeFeatures ?? []), ...(x64.nativeFeatures ?? [])])]
  return {
    format: 1,
    builtAt,
    platform: 'darwin',
    arch: 'universal',
    target: UNIVERSAL_DARWIN_TARGET,
    rustTarget: UNIVERSAL_DARWIN_TARGET,
    crt: 'system',
    profile: arm64.profile,
    nativeFeatures,
    renderExperiments: arm64.renderExperiments ?? [],
    rendererSourceMaps: arm64.rendererSourceMaps,
    sources: arm64.sources,
    hostBundles,
    slices: {
      x64: {
        target: x64.target ?? null,
        rustTarget: x64.rustTarget ?? null,
        builtAt: x64.builtAt ?? null,
        nativeFeatures: x64.nativeFeatures ?? [],
      },
      arm64: {
        target: arm64.target ?? null,
        rustTarget: arm64.rustTarget ?? null,
        builtAt: arm64.builtAt ?? null,
        nativeFeatures: arm64.nativeFeatures ?? [],
      },
    },
  }
}

function lipoCreate(inputs, output, label) {
  const result = spawnSync('lipo', ['-create', ...inputs, '-output', output], { encoding: 'utf8' })
  if (result.error) throw Error(`Unable to run lipo for ${label}: ${result.error.message}`)
  if (result.status !== 0) throw Error(`lipo failed for ${label}: ${(result.stderr || result.stdout || 'unknown error').trim()}`)
}

async function pathExists(file) {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

export async function buildUniversal(desktopRoot = desktop, argv = process.argv.slice(2)) {
  if (process.platform !== 'darwin') throw Error('macOS universal packaging requires a darwin host with lipo')
  const { output: explicitOutput, forwarded } = parseUniversalBuildArgs(argv)
  const output = explicitOutput ?? path.join(desktopRoot, 'dist')
  if (explicitOutput && await pathExists(output)) throw Error(`Universal output already exists: ${output}`)
  const coreRoot = path.resolve(desktopRoot, '../..')
  const buildScript = path.join(desktopRoot, 'scripts/build.mjs')
  const work = await mkdtemp(path.join(desktopRoot, '.universal-build-'))
  const finalParent = path.dirname(output)
  await mkdir(finalParent, { recursive: true })
  const staging = await mkdtemp(path.join(finalParent, `.${path.basename(output)}.universal-`))
  try {
    const slices = { x64: 'x86_64-apple-darwin', arm64: 'aarch64-apple-darwin' }
    const roots = {}
    for (const [key, triple] of Object.entries(slices)) {
      roots[key] = path.join(work, `slice-${key}`)
      const result = spawnSync(process.execPath, [buildScript, ...forwarded, `--target=${triple}`, `--out-dir=${roots[key]}`], {
        cwd: desktopRoot,
        stdio: 'inherit',
      })
      if (result.error) throw result.error
      if (result.status !== 0) throw Error(`Native ${triple} slice build failed (${result.status})`)
    }
    const x64Manifest = JSON.parse(await readFile(path.join(roots.x64, 'build-manifest.json'), 'utf8'))
    const arm64Manifest = JSON.parse(await readFile(path.join(roots.arm64, 'build-manifest.json'), 'utf8'))
    await cp(roots.arm64, staging, { recursive: true, verbatimSymlinks: true, force: true })
    await rm(path.join(staging, 'build-manifest.json'), { force: true })
    for (const relative of UNIVERSAL_NATIVE_BINARIES) {
      const x64 = path.join(roots.x64, relative)
      const arm64 = path.join(roots.arm64, relative)
      const target = path.join(staging, relative)
      await assertBinaryFileTarget(x64, { platform: 'darwin', arch: 'x64', label: `x64/${relative}` })
      await assertBinaryFileTarget(arm64, { platform: 'darwin', arch: 'arm64', label: `arm64/${relative}` })
      const temporary = `${target}.universal-merge`
      lipoCreate([x64, arm64], temporary, relative)
      await chmod(temporary, 0o755)
      await rename(temporary, target)
      await assertBinaryFileTarget(target, { platform: 'darwin', arch: 'universal', label: relative })
    }
    const ffmpegX64 = path.join(roots.x64, 'bin/ffmpeg')
    const ffmpegArm64 = path.join(roots.arm64, 'bin/ffmpeg')
    const hasX64 = await pathExists(ffmpegX64)
    const hasArm64 = await pathExists(ffmpegArm64)
    if (hasX64 !== hasArm64) throw Error('Universal FFmpeg requires verified binaries for both darwin-x64 and darwin-arm64 slices')
    if (hasX64) {
      for (const [, packaged] of ffmpegNoticeManifest('darwin')) {
        const left = await readFile(path.join(roots.x64, 'bin', packaged))
        const right = await readFile(path.join(roots.arm64, 'bin', packaged))
        if (Buffer.compare(left, right) !== 0) throw Error(`Universal FFmpeg notice differs between slices: ${packaged}`)
      }
      await assertBinaryFileTarget(ffmpegX64, { platform: 'darwin', arch: 'x64', label: 'x64/bin/ffmpeg' })
      await assertBinaryFileTarget(ffmpegArm64, { platform: 'darwin', arch: 'arm64', label: 'arm64/bin/ffmpeg' })
      const target = path.join(staging, 'bin/ffmpeg')
      lipoCreate([ffmpegX64, ffmpegArm64], `${target}.universal-merge`, 'bin/ffmpeg')
      await chmod(`${target}.universal-merge`, 0o755)
      await rename(`${target}.universal-merge`, target)
      await assertBinaryFileTarget(target, { platform: 'darwin', arch: 'universal', label: 'bin/ffmpeg' })
    }
    const manifest = mergeUniversalManifest({
      x64: x64Manifest,
      arm64: arm64Manifest,
      hostBundles: await hostBundleHashes(staging),
    })
    await writeFile(path.join(staging, 'build-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    const currentInputs = await buildInputs(coreRoot)
    assert.deepStrictEqual(currentInputs, manifest.sources, 'Source changed during the universal macOS build; rebuild before packaging')
    if (await pathExists(output)) await rm(output, { recursive: true, force: true })
    await rename(staging, output)
    return { output, slices, manifest }
  } finally {
    await rm(work, { recursive: true, force: true })
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

if (isMainScript(import.meta.url)) {
  try {
    const result = await buildUniversal(desktop, process.argv.slice(2))
    console.log(JSON.stringify({ output: result.output, arch: result.manifest.arch, target: result.manifest.target, nativeFeatures: result.manifest.nativeFeatures }, null, 2))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exitCode = 1
  }
}
