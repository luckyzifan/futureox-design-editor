// Copy the vendored FFmpeg for this OS/CPU into dist/bin. The packager already
// publishes dist/bin as an extraResource, which lands at Resources/bin outside
// app.asar. Linux x64 is required; Windows x64 can be fetched with
// ffmpeg-fetch.mjs and is required for Windows release packaging; other triples
// stay optional until a verified binary and its notices exist under
// vendor/ffmpeg/<triple>/, and an explicit FUTUREOX_FFMPEG_REQUIRED=1 still
// requires one on every target.
import { constants } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { sha256File } from './lib/hash-file.mjs'
import { assertBinaryFileTarget, assertBinaryTargetBuffer } from './install-sidecar.mjs'

export function ffmpegVendorTriple(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`
}

export function ffmpegExecutableName(platform = process.platform) {
  return platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

export function pinnedFfmpegFetchAvailable(platform, arch) {
  return platform === 'win32' && arch === 'x64'
}

// A triple is mandatory only when this repository has a verified delivery chain
// for it (Linux x64 committed source build, Windows x64 pinned fetch), or when
// the caller explicitly requires a vendored binary on every target. Windows
// ARM64 has no pinned archive, so release packaging keeps it optional and
// warns instead of deadlocking the Rust build before packaging.
export function requiresBundledFfmpeg(platform, arch, env = process.env) {
  if (env.FUTUREOX_FFMPEG_REQUIRED === '1') return true
  if (platform === 'linux' && arch === 'x64') return true
  if (platform === 'win32' && arch === 'x64' && env.FUTUREOX_RELEASE_PACKAGING === '1') return true
  return false
}

/** Compare a vendored binary with the digest recorded beside it, when present. */
export async function vendoredFfmpegDigest(desktop, triple = ffmpegVendorTriple()) {
  const directory = path.join(desktop, 'vendor/ffmpeg', triple)
  const source = path.join(directory, 'source.json')
  if (!existsSync(source)) return null
  let record
  try {
    record = JSON.parse(await readFile(source, 'utf8'))
  } catch {
    // A GPL notice may share the name in fixture trees; only a parsed record pins a digest.
    return null
  }
  const expected = typeof record.exeSha256 === 'string'
    ? record.exeSha256
    : (typeof record.sha256 === 'string' ? record.sha256 : null)
  if (!expected) return null
  const binary = path.join(directory, ffmpegExecutableName(triple.split('-')[0]))
  if (!existsSync(binary)) return null
  if ((await sha256File(binary)) !== expected) {
    throw new Error(`Vendored FFmpeg at ${binary} does not match source.json digest`)
  }
  return expected
}

// Packaged names stay beside the binary. The source tarballs are the
// corresponding source for this GPL executable, not optional documentation.
// Linux source builds carry the complete source/notice set; Windows and macOS
// vendored binaries carry the pinned license texts and source record.
export const FFMPEG_PACKAGE_NOTICES = [
  ['LICENSE.txt', 'ffmpeg-LICENSE.txt'],
  ['BUILD.txt', 'ffmpeg-BUILD.txt'],
  ['rebuild.sh', 'ffmpeg-rebuild.sh'],
  ['COPYING.GPLv2', 'ffmpeg-COPYING.GPLv2'],
  ['COPYING.GPLv3', 'ffmpeg-COPYING.GPLv3'],
  ['COPYING.LGPLv2.1', 'ffmpeg-COPYING.LGPLv2.1'],
  ['COPYING.LGPLv3', 'ffmpeg-COPYING.LGPLv3'],
  ['x264-COPYING', 'ffmpeg-x264-COPYING'],
  ['libvpx-LICENSE', 'ffmpeg-libvpx-LICENSE'],
  ['source.json', 'ffmpeg-source.json'],
  ['sources/ffmpeg-n7.0.2.tar.gz', 'ffmpeg-source-ffmpeg-n7.0.2.tar.gz'],
  ['sources/libvpx-1.15.2.tar.gz', 'ffmpeg-source-libvpx-1.15.2.tar.gz'],
  ['sources/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz', 'ffmpeg-source-x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz'],
]

export const LINUX_NOTICES = FFMPEG_PACKAGE_NOTICES.map(([, packaged]) => packaged)
export const WINDOWS_SOURCE_NOTICES = ['LICENSE.txt', 'COPYING.GPLv3', 'source.json']
export const WINDOWS_NOTICES = FFMPEG_PACKAGE_NOTICES
  .filter(([sourceName]) => WINDOWS_SOURCE_NOTICES.includes(sourceName))
  .map(([, packaged]) => packaged)
export const DARWIN_NOTICES = [...WINDOWS_NOTICES]

/** Notices required beside one triple's FFmpeg binary. */
export function ffmpegNoticeManifest(platform) {
  if (platform === 'linux') return [...FFMPEG_PACKAGE_NOTICES]
  if (platform === 'win32' || platform === 'darwin') {
    return FFMPEG_PACKAGE_NOTICES.filter(([sourceName]) => WINDOWS_SOURCE_NOTICES.includes(sourceName))
  }
  throw new Error(`Unsupported FFmpeg platform: ${platform}`)
}

export function ffmpegNoticeNames(platform) {
  return ffmpegNoticeManifest(platform).map(([, packaged]) => packaged)
}

export async function installBundledFfmpeg({
  desktop,
  output,
  platform = process.platform,
  arch = process.arch,
  env = process.env,
}) {
  const triple = ffmpegVendorTriple(platform, arch)
  const exe = ffmpegExecutableName(platform)
  const sourceDir = path.join(desktop, 'vendor/ffmpeg', triple)
  const source = path.join(sourceDir, exe)
  const destDir = path.join(output, 'bin')
  await mkdir(destDir, { recursive: true })
  const notices = ffmpegNoticeManifest(platform)
  if (!existsSync(source)) {
    if (requiresBundledFfmpeg(platform, arch, env)) {
      const delivery = pinnedFfmpegFetchAvailable(platform, arch)
        ? `run node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download or vendor a verified ${triple} binary with its license notices`
        : `vendor a verified GPL ${triple} binary with its license notices`
      throw new Error(`Bundled FFmpeg is required at ${source}; ${delivery}`)
    }
    // A previous build (often another target or the vendored win32-x64 host)
    // may have left an ffmpeg beside this target's binaries. The packager
    // copies dist/bin wholesale, so remove it rather than ship the wrong one.
    for (const name of [exe, ...notices.map(([, packaged]) => packaged)]) {
      await rm(path.join(destDir, name), { force: true })
    }
    return { installed: false, triple, source }
  }
  await assertBinaryFileTarget(source, { platform, arch, label: `${triple}/${exe}` })
  await vendoredFfmpegDigest(desktop, triple)
  const dest = path.join(destDir, exe)
  await copyFile(source, dest, constants.COPYFILE_FICLONE)
  if (platform !== 'win32') await chmod(dest, 0o755)
  for (const [fromName, toName] of notices) {
    const from = path.join(sourceDir, fromName)
    if (!existsSync(from)) {
      throw new Error(`Bundled FFmpeg notice is required at ${from}`)
    }
    const noticeDest = path.join(destDir, toName)
    await copyFile(from, noticeDest)
    if (toName.endsWith('.sh') && platform !== 'win32') await chmod(noticeDest, 0o755)
  }
  return { installed: true, triple, dest }
}

export async function assertPackagedFfmpeg({
  platform = process.platform,
  arch = process.arch,
  resourcesBin,
  distBin,
  read = readFile,
}) {
  const exe = ffmpegExecutableName(platform)
  const packagedPath = path.join(resourcesBin, exe)
  const distPath = path.join(distBin, exe)
  const required = requiresBundledFfmpeg(platform, arch)
  let packaged
  try {
    packaged = await read(packagedPath)
  } catch (error) {
    if (error?.code === 'ENOENT' && !required) return { present: false }
    throw new Error(`resources/bin/${exe} must be packaged with the desktop app`)
  }
  const built = await read(distPath)
  if (Buffer.compare(packaged, built) !== 0) {
    throw new Error(`resources/bin/${exe} does not match dist/bin/${exe}`)
  }
  assertBinaryTargetBuffer(packaged, {
    platform,
    arch,
    label: `resources/bin/${exe}`,
  })
  for (const [, name] of ffmpegNoticeManifest(platform)) {
    let packagedNotice
    try {
      packagedNotice = await read(path.join(resourcesBin, name))
    } catch {
      throw new Error(`resources/bin/${name} must be packaged with ffmpeg`)
    }
    const builtNotice = await read(path.join(distBin, name))
    if (!packagedNotice.length || Buffer.compare(packagedNotice, builtNotice) !== 0) {
      throw new Error(`resources/bin/${name} must match the build output`)
    }
  }
  return { present: true, bytes: packaged }
}
