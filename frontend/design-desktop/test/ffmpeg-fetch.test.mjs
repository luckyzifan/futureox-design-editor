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

test('default macOS resolution reports the host binary instead of the Windows archive', () => {
  const resolution = ffmpegResolution({ platform: 'darwin', arch: 'arm64' })
  assert.equal(resolution.triple, 'darwin-arm64')
  assert.equal(resolution.binary, 'ffmpeg')
  assert.equal(Object.hasOwn(resolution, 'archiveSha256'), false)
  assert.match(resolution.instruction, /Homebrew/)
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
      writeFileSync(path.join(bin, 'ffmpeg.exe'), 'MZ ffmpeg')
      writeFileSync(path.join(target, 'ffmpeg-9.1-essentials_build', 'LICENSE.txt'), 'license')
      return { status: 0 }
    },
  })
  assert.equal(observed.archiveSha256, archiveSha256)
  assert.match(observed.extractedExeSha256, /^[a-f0-9]{64}$/)
  const fetched = JSON.parse(await readFile(path.join(vendorDir, 'fetched.json'), 'utf8'))
  assert.equal(fetched.archiveSha256, archiveSha256)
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
})