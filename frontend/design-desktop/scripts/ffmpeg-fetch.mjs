// Resolve and fetch the Windows x64 FFmpeg that `ffmpeg-bundle.mjs` copies into
// dist/bin. The archive is pinned by version URL, byte length, and SHA256 in
// vendor/ffmpeg/win32-x64/source.json; a changed upstream is a hard error, not a
// silent upgrade. The binary is never committed: this script writes it into the
// vendor directory on demand so the working tree stays small.
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256File } from './lib/hash-file.mjs'
import { assertBinaryTargetBuffer, readBinaryHeader } from './install-sidecar.mjs'
import { ffmpegNoticeManifest } from './ffmpeg-bundle.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const VENDOR_DIR = path.join(desktop, 'vendor/ffmpeg/win32-x64')
export const SOURCE_PATH = path.join(VENDOR_DIR, 'source.json')

export function systemTar() {
  return process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar'
}

export function readFfmpegSource(sourcePath = SOURCE_PATH) {
  if (!existsSync(sourcePath)) throw new Error(`Missing FFmpeg source record at ${sourcePath}`)
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'))
  for (const key of ['version', 'url', 'archiveSha256', 'archiveBytes', 'license']) {
    if (source[key] === undefined || source[key] === null || source[key] === '') throw new Error(`FFmpeg source record is missing ${key}`)
  }
  if (!/^https:\/\/[^\s]+$/.test(source.url)) throw new Error('The FFmpeg archive URL must be HTTPS')
  if (!/^[a-f0-9]{64}$/.test(source.archiveSha256)) throw new Error('archiveSha256 must be a SHA256 digest')
  for (const field of ['exeSha256', 'gplv3Sha256']) {
    if (source[field] !== undefined && !/^[a-f0-9]{64}$/.test(source[field]))
      throw new Error(`${field} must be a SHA256 digest`)
  }
  if (!Number.isSafeInteger(source.archiveBytes) || source.archiveBytes <= 0) throw new Error('archiveBytes must be a positive integer')
  if (source.license !== 'GPL-3.0-or-later' && source.license !== 'GPL-2.0-or-later') {
    throw new Error('The Windows FFmpeg build must record its GPL license')
  }
  return source
}

export function ffmpegState({ vendorDir = VENDOR_DIR, binaryName = 'ffmpeg.exe' } = {}) {
  const binary = path.join(vendorDir, binaryName)
  return { binary, present: existsSync(binary), bytes: existsSync(binary) ? statSync(binary).size : 0 }
}

/**
 * Download, verify, and extract the pinned archive into the vendor directory.
 * `fetchArchive` and `extract` are injectable; the defaults use curl and bsdtar.
 */
export async function fetchWindowsFfmpeg({
  vendorDir = VENDOR_DIR,
  proxy = process.env.HTTPS_PROXY || process.env.https_proxy,
  run = (command, args, options) => spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 1800000, ...options }),
  fetchArchive,
  extract,
  platform = process.platform,
  arch = 'x64',
} = {}) {
  if (platform !== 'win32') throw new Error('The Windows FFmpeg archive only applies to win32 hosts')
  if (arch !== 'x64') throw new Error('The pinned Windows FFmpeg archive is only recorded for win32-x64')
  const source = readFfmpegSource(path.join(vendorDir, 'source.json'))
  const work = await mkdtemp(path.join(tmpdir(), 'futureox-ffmpeg-'))
  const archive = path.join(work, 'ffmpeg.zip')
  try {
    const download = fetchArchive ?? ((url, file) => {
      const args = ['-sSL', '--fail', '--retry', '2', '-o', file]
      if (proxy) args.push('-x', proxy)
      args.push(url)
      return run('curl', args)
    })
    const fetched = download(source.url, archive)
    if (fetched && (fetched.error || fetched.status !== 0)) {
      throw new Error(`Unable to download the pinned FFmpeg archive: ${fetched.error?.message ?? fetched.status}`)
    }
    if (!existsSync(archive)) throw new Error('The FFmpeg download produced no archive')
    if (statSync(archive).size !== source.archiveBytes) {
      throw new Error(`FFmpeg archive length ${statSync(archive).size} does not match the pinned ${source.archiveBytes}`)
    }
    const digest = await sha256File(archive)
    if (digest !== source.archiveSha256) throw new Error('FFmpeg archive SHA256 does not match the pinned record')
    const payload = path.join(work, 'payload')
    await mkdir(payload)
    const unpack = extract ?? ((target) => run(systemTar(), ['-xf', archive, '-C', target]))
    const unpacked = unpack(payload, archive)
    if (unpacked && (unpacked.error || unpacked.status !== 0)) throw new Error('Unable to extract the FFmpeg archive')
    const root = listDirectories(payload)[0]
    if (!root) throw new Error('The FFmpeg archive contains no build directory')
    const binary = path.join(payload, root, 'bin', 'ffmpeg.exe')
    if (!existsSync(binary)) throw new Error('The FFmpeg archive does not contain bin/ffmpeg.exe')
    assertBinaryTargetBuffer(await readBinaryHeader(binary), {
      platform: 'win32',
      arch,
      label: 'ffmpeg.exe',
    })
    const exeDigest = await sha256File(binary)
    if (source.exeSha256 && exeDigest !== source.exeSha256)
      throw new Error('Extracted ffmpeg.exe does not match exeSha256 in the source record')
    // Gyan's essentials build ships the full GPLv3 as LICENSE.txt only.
    // Reuse it for both packaged names only when its exact bytes are pinned.
    const findNotice = (...names) => names.map(name => path.join(payload, root, name)).find(file => existsSync(file) && statSync(file).isFile())
    const license = findNotice('LICENSE.txt', 'LICENSE')
    const gpl = findNotice('COPYING.GPLv3', 'GPLv3.txt') ?? (source.gplv3Sha256 ? license : undefined)
    const notices = new Map([['LICENSE.txt', license], ['COPYING.GPLv3', gpl], ['source.json', path.join(vendorDir, 'source.json')]])
    for (const [fromName] of ffmpegNoticeManifest('win32')) {
      if (!notices.get(fromName)) {
        throw new Error(`The FFmpeg archive is missing required notice ${fromName}`)
      }
    }
    if (source.gplv3Sha256 && await sha256File(gpl) !== source.gplv3Sha256)
      throw new Error('Extracted GPLv3 text does not match gplv3Sha256 in the source record')
    await cp(license, path.join(vendorDir, 'LICENSE.txt'))
    await cp(gpl, path.join(vendorDir, 'COPYING.GPLv3'))
    await cp(binary, path.join(vendorDir, 'ffmpeg.exe'))
    const observed = {
      version: source.version,
      url: source.url,
      archiveSha256: digest,
      archiveBytes: source.archiveBytes,
      extractedExeSha256: exeDigest,
      license: source.license,
      fetchedAt: new Date().toISOString(),
    }
    await writeFile(path.join(vendorDir, 'fetched.json'), `${JSON.stringify(observed, null, 2)}\n`)
    return observed
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

function listDirectories(directory) {
  return readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
}

export function ffmpegResolution({ vendorDir, platform = process.platform, arch = process.arch } = {}) {
  const triple = `${platform}-${arch}`
  const binary = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const explicitDirectory = vendorDir ? path.resolve(vendorDir) : null
  if (explicitDirectory) {
    const sourcePath = path.join(explicitDirectory, 'source.json')
    if (!existsSync(sourcePath)) {
      return {
        triple,
        binary,
        present: existsSync(path.join(explicitDirectory, binary)),
        instruction: 'vendor a verified GPL FFmpeg binary with its license notices under vendor/ffmpeg/<triple>',
      }
    }
    const source = readFfmpegSource(sourcePath)
    const state = ffmpegState({ vendorDir: explicitDirectory, binaryName: binary })
    return {
      triple,
      version: source.version,
      url: source.url,
      archiveSha256: source.archiveSha256,
      archiveBytes: source.archiveBytes,
      license: source.license,
      binary,
      present: state.present,
      binaryBytes: state.bytes,
      instruction: state.present ? 'already vendored' : 'run: node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download',
    }
  }
  if (platform === 'win32' && arch === 'x64') {
    const source = readFfmpegSource(SOURCE_PATH)
    const state = ffmpegState({ vendorDir: VENDOR_DIR })
    return {
      triple,
      version: source.version,
      url: source.url,
      archiveSha256: source.archiveSha256,
      archiveBytes: source.archiveBytes,
      license: source.license,
      binary: 'ffmpeg.exe',
      present: state.present,
      binaryBytes: state.bytes,
      instruction: state.present ? 'already vendored' : 'run: node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download',
    }
  }
  const directory = path.join(desktop, 'vendor/ffmpeg', triple)
  if (platform === 'darwin') {
    return {
      triple,
      binary: 'ffmpeg',
      present: existsSync(path.join(directory, 'ffmpeg')),
      standardHostPaths: ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'],
      instruction: 'install Homebrew ffmpeg (`brew install ffmpeg`) or set trusted host env FUTUREOX_FFMPEG_PATH; for release packaging vendor darwin/arm64 or darwin/x64 ffmpeg with LICENSE.txt, COPYING.GPLv3 and source.json',
    }
  }
  if (platform === 'linux') {
    return {
      triple,
      binary: 'ffmpeg',
      present: existsSync(path.join(directory, 'ffmpeg')),
      standardHostPaths: ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'],
      instruction: 'install ffmpeg from your package manager or set trusted host env FUTUREOX_FFMPEG_PATH; vendor linux-x64 from the checked-in source tarballs',
    }
  }
  return {
    triple,
    binary,
    present: existsSync(path.join(directory, binary)),
    instruction: `no pinned FFmpeg archive or committed binary exists for ${triple}; vendor a verified GPL build with its license notices under vendor/ffmpeg/${triple}`,
  }
}

const invoked = isMainScript(import.meta.url)
if (invoked) {
  const download = process.argv.includes('--download')
  try {
    if (download) console.log(JSON.stringify(await fetchWindowsFfmpeg(), null, 2))
    else console.log(JSON.stringify(ffmpegResolution(), null, 2))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exitCode = 1
  }
}
