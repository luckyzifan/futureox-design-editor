// Copy the vendored FFmpeg for this OS/CPU into dist/bin. The packager already
// publishes dist/bin as an extraResource, which lands at Resources/bin outside
// app.asar. Linux x64 is required; Mac and Windows stay stubs until a binary
// is added under vendor/ffmpeg/<triple>/.
import { constants } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { sha256File } from './lib/hash-file.mjs'

export function ffmpegVendorTriple(platform = process.platform, arch = process.arch) {
  const osName = platform === 'win32' ? 'win32' : platform
  const cpu = arch === 'x64' || arch === 'arm64' ? arch : arch
  return `${osName}-${cpu}`
}

export function ffmpegExecutableName(platform = process.platform) {
  return platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

export function requiresBundledFfmpeg(platform, arch, env = process.env) {
  if ((platform === 'win32' || platform === 'darwin') && (env.FUTUREOX_FFMPEG_REQUIRED === '1' || env.FUTUREOX_RELEASE_PACKAGING === '1')) {
    return platform === 'win32' || env.FUTUREOX_FFMPEG_REQUIRED === '1'
  }
  return platform === 'linux' && arch === 'x64'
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
  if (typeof record.exeSha256 !== 'string') return null
  const binary = path.join(directory, ffmpegExecutableName(triple.split('-')[0]))
  if (!existsSync(binary)) return null
  if ((await sha256File(binary)) !== record.exeSha256) {
    throw new Error(`Vendored FFmpeg at ${binary} does not match source.json exeSha256`)
  }
  return record.exeSha256
}

// Packaged names stay beside the binary. The source tarballs are the
// corresponding source for this GPL executable, not optional documentation.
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
  if (!existsSync(source)) {
    if (requiresBundledFfmpeg(platform, arch, env)) {
      throw new Error(`Bundled FFmpeg is required at ${source}; run node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download`)
    }
    // A previous build (often another target or the vendored win32-x64 host)
    // may have left an ffmpeg beside this target's binaries. The packager
    // copies dist/bin wholesale, so remove it rather than ship the wrong one.
    for (const name of [exe, ...FFMPEG_PACKAGE_NOTICES.map(([, packaged]) => packaged)]) {
      await rm(path.join(destDir, name), { force: true })
    }
    return { installed: false, triple, source }
  }
  if (platform === 'win32' || platform === 'darwin') await vendoredFfmpegDigest(desktop, triple)
  const dest = path.join(destDir, exe)
  await copyFile(source, dest, constants.COPYFILE_FICLONE)
  if (platform !== 'win32') await chmod(dest, 0o755)
  for (const [fromName, toName] of FFMPEG_PACKAGE_NOTICES) {
    const from = path.join(sourceDir, fromName)
    if (!existsSync(from)) {
      if (requiresBundledFfmpeg(platform, arch, env)) {
        throw new Error(`Bundled FFmpeg notice is required at ${from}`)
      }
      continue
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
  if (platform === 'linux' && packaged.subarray(0, 4).toString('hex') !== '7f454c46') {
    throw new Error('bundled ffmpeg must be an ELF executable')
  }
  if (platform === 'win32' && packaged.subarray(0, 2).toString('ascii') !== 'MZ') {
    throw new Error('bundled ffmpeg.exe must be a PE executable')
  }
  if (platform === 'darwin') {
    const magic = packaged.subarray(0, 4).toString('hex')
    if (!['feedfacf', 'cffaedfe', 'feedface', 'cefaedfe', 'cafebabe', 'bebafeca'].includes(magic)) {
      throw new Error('bundled darwin ffmpeg must be a Mach-O executable')
    }
  }
  if (required) {
    for (const name of LINUX_NOTICES) {
      const packagedNotice = await read(path.join(resourcesBin, name))
      const builtNotice = await read(path.join(distBin, name))
      if (!packagedNotice.length || Buffer.compare(packagedNotice, builtNotice) !== 0) {
        throw new Error(`resources/bin/${name} must match the build output`)
      }
    }
  }
  return { present: true, bytes: packaged }
}
