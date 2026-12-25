import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fetchWindowsFfmpeg, ffmpegResolution, readFfmpegSource } from '../scripts/ffmpeg-fetch.mjs'

const archiveBytes = Buffer.from('pinned ffmpeg archive bytes')
const archiveSha256 = createHash('sha256').update(archiveBytes).digest('hex')

function peBinary(machine = 0x8664) {
  const header = Buffer.alloc(4096)
  header.writeUInt16LE(0x5a4d, 0)
  header.writeUInt32LE(0x80, 60)
  header.writeUInt32LE(0x4550, 0x80)
  header.writeUInt16LE(machine, 0x84)
  return header
}

async function vendor(t, overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-ffmpeg-fetch-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const vendorDir = path.join(root, 'win32-x64')
  await mkdir(vendorDir, { recursive: true })
  await writeFile(path.join(vendorDir, 'source.json'), JSON.stringify({
    version: '9.1',
    url: 'https://example.invalid/ffmpeg-9.1.zip',
    archiveSha256,
    archiveBytes: archiveBytes.length,
    license: 'GPL-3.0-or-later',
    ...overrides,
  }))
  return { root, vendorDir }
}

test('the source record is validated before any download is attempted', async t => {
  const { vendorDir } = await vendor(t)
  const source = readFfmpegSource(path.join(vendorDir, 'source.json'))
  assert.equal(source.version, '9.1')
  await writeFile(path.join(vendorDir, 'source.json'), JSON.stringify({
    version: '9.1', url: 'http://example.invalid/ffmpeg.zip', archiveSha256, archiveBytes: 1, license: 'GPL-3.0-or-later',
  }))
  assert.throws(() => readFfmpegSource(path.join(vendorDir, 'source.json')), /HTTPS/)
  await writeFile(path.join(vendorDir, 'source.json'), JSON.stringify({
    version: '9.1', url: 'https://example.invalid/ffmpeg.zip', archiveSha256: 'nope', archiveBytes: 1, license: 'GPL-3.0-or-later',
  }))
  assert.throws(() => readFfmpegSource(path.join(vendorDir, 'source.json')), /SHA256/)
  await writeFile(path.join(vendorDir, 'source.json'), JSON.stringify({
    version: '9.1', url: 'https://example.invalid/ffmpeg-9.1.zip', archiveSha256, archiveBytes: archiveBytes.length, license: 'GPL-3.0-or-later',
  }))
  const resolution = ffmpegResolution({ vendorDir })
  assert.equal(resolution.present, false)
  assert.match(resolution.instruction, /ffmpeg-fetch\.mjs --download/)
})

test('default host resolution reports each triple without borrowing the Windows x64 archive', () => {
  const mac = ffmpegResolution({ platform: 'darwin', arch: 'arm64' })
  assert.equal(mac.triple, 'darwin-arm64')
  assert.equal(mac.binary, 'ffmpeg')
  assert.equal(Object.hasOwn(mac, 'archiveSha256'), false)
  assert.match(mac.instruction, /Homebrew/)

  const linux = ffmpegResolution({ platform: 'linux', arch: 'arm64' })
  assert.equal(linux.triple, 'linux-arm64')
  assert.equal(linux.binary, 'ffmpeg')
  assert.equal(Object.hasOwn(linux, 'archiveSha256'), false)
  assert.match(linux.instruction, /vendor linux-x64|package manager/)

  const windowsArm = ffmpegResolution({ platform: 'win32', arch: 'arm64' })
  assert.equal(windowsArm.triple, 'win32-arm64')
  assert.equal(windowsArm.binary, 'ffmpeg.exe')
  assert.equal(windowsArm.present, false)
  assert.equal(Object.hasOwn(windowsArm, 'archiveSha256'), false)
  assert.match(windowsArm.instruction, /no pinned FFmpeg archive|vendor/)
})

test('a downloaded archive is verified and its executable lands in the vendor directory', async t => {
  const { vendorDir } = await vendor(t)
  const observed = await fetchWindowsFfmpeg({
    vendorDir,
    platform: 'win32',
    proxy: undefined,
    fetchArchive: (url, file) => {
      assert.equal(url, 'https://example.invalid/ffmpeg-9.1.zip')
      writeFileSync(file, archiveBytes)
      return { status: 0 }
    },
    extract: (target) => {
      const bin = path.join(target, 'ffmpeg-9.1-essentials_build', 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(path.join(bin, 'ffmpeg.exe'), peBinary(0x8664))
      writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'LICENSE.txt'), 'license')
      writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'COPYING.GPLv3'), 'gpl')
      return { status: 0 }
    },
  })
  assert.equal(observed.archiveSha256, archiveSha256)
  assert.match(observed.extractedExeSha256, /^[a-f0-9]{64}$/)
  const fetched = JSON.parse(await readFile(path.join(vendorDir, 'fetched.json'), 'utf8'))
  assert.equal(fetched.archiveSha256, archiveSha256)
  assert.equal(await readFile(path.join(vendorDir, 'LICENSE.txt'), 'utf8'), 'license')
  assert.equal(await readFile(path.join(vendorDir, 'COPYING.GPLv3'), 'utf8'), 'gpl')
})

test('the single LICENSE.txt in Windows essentials supplies both names only with its pinned GPLv3 digest', async t => {
  const license = 'pinned license bytes'
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  const { vendorDir } = await vendor(t, { gplv3Sha256: digest(license), exeSha256: digest(peBinary()) })
  const fetch = text => fetchWindowsFfmpeg({
    vendorDir, platform: 'win32',
    fetchArchive(_url, file) { writeFileSync(file, archiveBytes) },
    extract(target) {
      const root = path.join(target, 'essentials')
      mkdirSync(path.join(root, 'bin'), { recursive: true })
      writeFileSync(path.join(root, 'bin', 'ffmpeg.exe'), peBinary())
      writeFileSync(path.join(root, 'LICENSE.txt'), text)
    },
  })
  await writeFile(path.join(vendorDir, 'COPYING.GPLv3'), 'stale')
  await assert.rejects(fetch('different text'), /gplv3Sha256/)
  await assert.rejects(readFile(path.join(vendorDir, 'ffmpeg.exe')), { code: 'ENOENT' })
  await fetch(license)
  for (const name of ['LICENSE.txt', 'COPYING.GPLv3'])
    assert.equal(await readFile(path.join(vendorDir, name), 'utf8'), license)
})

test('wrong-architecture binaries and missing notices fail closed instead of being vendored', async t => {
  const { vendorDir } = await vendor(t)
  const extract = binary => target => {
    const bin = path.join(target, 'ffmpeg-9.1-essentials_build', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(path.join(bin, 'ffmpeg.exe'), binary)
    writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'LICENSE.txt'), 'license')
    writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'COPYING.GPLv3'), 'gpl')
    return { status: 0 }
  }
  const fetchArchive = (_url, file) => {
    writeFileSync(file, archiveBytes)
    return { status: 0 }
  }
  await assert.rejects(fetchWindowsFfmpeg({
    vendorDir, platform: 'win32', proxy: undefined, fetchArchive,
    extract: extract(peBinary(0xaa64)),
  }), /is a arm64 image, expected x64/)
  await assert.rejects(fetchWindowsFfmpeg({
    vendorDir, platform: 'win32', proxy: undefined, fetchArchive,
    extract: extract(Buffer.from('not a PE image at all')),
  }), /not a valid PE image/)
  await assert.rejects(fetchWindowsFfmpeg({
    vendorDir, platform: 'win32', proxy: undefined, fetchArchive,
    extract: (target) => {
      const bin = path.join(target, 'ffmpeg-9.1-essentials_build', 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(path.join(bin, 'ffmpeg.exe'), peBinary(0x8664))
      writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'LICENSE.txt'), 'license')
      return { status: 0 }
    },
  }), /missing required notice COPYING\.GPLv3/)
})

test('win32-arm64 requires its own pinned source record and validates PE arm64', async t => {
  const { root, vendorDir } = await vendor(t)
  // A win32-x64 source record (or one without a matching triple) is never
  // borrowed for ARM64, and rejection happens before any download.
  const neverDownload = () => { throw new Error('must not download') }
  await assert.rejects(fetchWindowsFfmpeg({
    vendorDir, platform: 'win32', arch: 'arm64', fetchArchive: neverDownload,
  }), /only recorded for win32-x64/)
  const armDir = path.join(root, 'win32-arm64')
  await mkdir(armDir, { recursive: true })
  await writeFile(path.join(armDir, 'source.json'), JSON.stringify({
    triple: 'win32-arm64',
    version: '9.1',
    url: 'https://example.invalid/ffmpeg-9.1-arm64.zip',
    archiveSha256,
    archiveBytes: archiveBytes.length,
    license: 'GPL-3.0-or-later',
  }))
  const observed = await fetchWindowsFfmpeg({
    vendorDir: armDir,
    platform: 'win32',
    arch: 'arm64',
    proxy: undefined,
    fetchArchive: (_url, file) => { writeFileSync(file, archiveBytes); return { status: 0 } },
    extract: (target) => {
      const bin = path.join(target, 'ffmpeg-9.1-essentials_build', 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(path.join(bin, 'ffmpeg.exe'), peBinary(0xaa64))
      writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'LICENSE.txt'), 'license')
      writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'COPYING.GPLv3'), 'gpl')
      return { status: 0 }
    },
  })
  assert.equal(observed.triple, 'win32-arm64')
  assert.equal((await readFile(path.join(armDir, 'ffmpeg.exe'))).subarray(0, 2).toString('ascii'), 'MZ')
  // A declared mismatched triple fails closed before download.
  await writeFile(path.join(armDir, 'source.json'), JSON.stringify({
    triple: 'win32-x64',
    version: '9.1',
    url: 'https://example.invalid/ffmpeg-9.1-arm64.zip',
    archiveSha256,
    archiveBytes: archiveBytes.length,
    license: 'GPL-3.0-or-later',
  }))
  await assert.rejects(fetchWindowsFfmpeg({
    vendorDir: armDir, platform: 'win32', arch: 'arm64', fetchArchive: neverDownload,
  }), /does not match win32-arm64/)
})

test('a changed upstream archive fails closed instead of being vendored', async t => {
  const { vendorDir } = await vendor(t)
  await assert.rejects(fetchWindowsFfmpeg({
    vendorDir,
    platform: 'win32',
    proxy: undefined,
    fetchArchive: (_url, file) => {
      writeFileSync(file, Buffer.from('different bytes with other length'))
      return { status: 0 }
    },
  }), /does not match the pinned/)
  await assert.rejects(fetchWindowsFfmpeg({ vendorDir, platform: 'linux' }), /win32 hosts/)
  await assert.rejects(fetchWindowsFfmpeg({ vendorDir, platform: 'win32', arch: 'arm64' }), /only recorded for win32-x64/)
})
