import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  assertPackagedFfmpeg,
  DARWIN_NOTICES,
  FFMPEG_PACKAGE_NOTICES,
  ffmpegExecutableName,
  ffmpegNoticeNames,
  ffmpegVendorTriple,
  installBundledFfmpeg,
  LINUX_NOTICES,
  pinnedFfmpegFetchAvailable,
  requiresBundledFfmpeg,
  WINDOWS_NOTICES,
} from '../scripts/ffmpeg-bundle.mjs'

function elfBinary(arch = 'x64') {
  const header = Buffer.alloc(64)
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0)
  header.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
  return Buffer.concat([header, Buffer.from(`elf-${arch}`)])
}

function peBinary(machine = 0x8664) {
  const header = Buffer.alloc(4096)
  header.writeUInt16LE(0x5a4d, 0)
  header.writeUInt32LE(0x80, 60)
  header.writeUInt32LE(0x4550, 0x80)
  header.writeUInt16LE(machine, 0x84)
  return header
}

function machoBinary(cpu = 0x0100000c) {
  const header = Buffer.alloc(32)
  header.writeUInt32LE(0xfeedfacf, 0)
  header.writeUInt32LE(cpu, 4)
  return header
}

test('vendor triples name the packaged executable and per-platform notice manifests', () => {
  assert.equal(ffmpegVendorTriple('linux', 'x64'), 'linux-x64')
  assert.equal(ffmpegVendorTriple('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(ffmpegVendorTriple('win32', 'x64'), 'win32-x64')
  assert.equal(ffmpegExecutableName('win32'), 'ffmpeg.exe')
  assert.equal(ffmpegExecutableName('linux'), 'ffmpeg')
  assert.equal(LINUX_NOTICES.length, 13)
  assert.deepEqual(WINDOWS_NOTICES, ['ffmpeg-LICENSE.txt', 'ffmpeg-COPYING.GPLv3', 'ffmpeg-source.json'])
  assert.deepEqual(DARWIN_NOTICES, WINDOWS_NOTICES)
  assert.deepEqual(ffmpegNoticeNames('win32'), WINDOWS_NOTICES)
  assert.deepEqual(ffmpegNoticeNames('linux'), LINUX_NOTICES)
})

test('install copies a vendored binary and linux x64 is required', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-ffmpeg-install-'))
  try {
    const desktop = path.join(root, 'desktop')
    const output = path.join(root, 'dist')
    const vendor = path.join(desktop, 'vendor/ffmpeg/linux-x64')
    await mkdir(vendor, { recursive: true })
    await writeFile(path.join(vendor, 'ffmpeg'), elfBinary('x64'))
    await chmod(path.join(vendor, 'ffmpeg'), 0o755)
    for (const [fromName] of FFMPEG_PACKAGE_NOTICES) {
      const file = path.join(vendor, fromName)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, `notice:${fromName}`)
    }
    const installed = await installBundledFfmpeg({ desktop, output, platform: 'linux', arch: 'x64' })
    assert.equal(installed.installed, true)
    assert.deepEqual(await readFile(installed.dest), elfBinary('x64'))
    // chmod mode bits are not reported for files on Windows.
    if (process.platform !== 'win32') assert.equal((await stat(installed.dest)).mode & 0o111, 0o111)
    assert.equal(await readFile(path.join(output, 'bin/ffmpeg-LICENSE.txt'), 'utf8'), 'notice:LICENSE.txt')
    assert.equal(await readFile(path.join(output, 'bin/ffmpeg-source-ffmpeg-n7.0.2.tar.gz'), 'utf8'), 'notice:sources/ffmpeg-n7.0.2.tar.gz')
    await rm(path.join(vendor, 'sources/libvpx-1.15.2.tar.gz'))
    await assert.rejects(
      installBundledFfmpeg({ desktop, output: path.join(root, 'missing-notice'), platform: 'linux', arch: 'x64' }),
      /notice is required/,
    )
    const missing = path.join(root, 'empty-desktop')
    await mkdir(missing, { recursive: true })
    await assert.rejects(
      installBundledFfmpeg({ desktop: missing, output: path.join(root, 'empty-out'), platform: 'linux', arch: 'x64' }),
      /required/,
    )
    const macOut = path.join(root, 'mac-out')
    await mkdir(path.join(macOut, 'bin'), { recursive: true })
    await writeFile(path.join(macOut, 'bin', ffmpegExecutableName('darwin')), 'stale-binary')
    await writeFile(path.join(macOut, 'bin', 'ffmpeg-LICENSE.txt'), 'stale-notice')
    const skipped = await installBundledFfmpeg({
      desktop: missing,
      output: macOut,
      platform: 'darwin',
      arch: 'arm64',
    })
    assert.equal(skipped.installed, false)
    assert.equal(skipped.triple, 'darwin-arm64')
    // A skipped target must not inherit the previous build's binary or notices.
    await assert.rejects(readFile(path.join(macOut, 'bin', 'ffmpeg')), /ENOENT/)
    await assert.rejects(readFile(path.join(macOut, 'bin', 'ffmpeg-LICENSE.txt')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a Windows host warns by default and fails closed when the build requires FFmpeg', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-ffmpeg-win-'))
  try {
    const desktop = path.join(root, 'desktop')
    const vendor = path.join(desktop, 'vendor/ffmpeg/win32-x64')
    await mkdir(vendor, { recursive: true })
    const skipped = await installBundledFfmpeg({ desktop, output: path.join(root, 'out'), platform: 'win32', arch: 'x64' })
    assert.equal(skipped.installed, false)
    assert.equal(skipped.triple, 'win32-x64')
    assert.equal(requiresBundledFfmpeg('win32', 'x64'), false)
    assert.equal(requiresBundledFfmpeg('win32', 'x64', { FUTUREOX_FFMPEG_REQUIRED: '1' }), true)
    assert.equal(requiresBundledFfmpeg('win32', 'x64', { FUTUREOX_RELEASE_PACKAGING: '1' }), true)
    assert.equal(requiresBundledFfmpeg('win32', 'arm64', { FUTUREOX_RELEASE_PACKAGING: '1' }), false)
    assert.equal(requiresBundledFfmpeg('win32', 'arm64', { FUTUREOX_FFMPEG_REQUIRED: '1' }), true)
    assert.equal(requiresBundledFfmpeg('win32', 'x86', { FUTUREOX_RELEASE_PACKAGING: '1' }), false)
    assert.equal(requiresBundledFfmpeg('win32', 'x86', { FUTUREOX_FFMPEG_REQUIRED: '1' }), true)
    assert.equal(requiresBundledFfmpeg('darwin', 'arm64', { FUTUREOX_RELEASE_PACKAGING: '1' }), false)
    assert.equal(requiresBundledFfmpeg('darwin', 'arm64', { FUTUREOX_FFMPEG_REQUIRED: '1' }), true)
    assert.equal(requiresBundledFfmpeg('linux', 'x64'), true)
    assert.equal(requiresBundledFfmpeg('linux', 'arm64'), false)
    assert.equal(pinnedFfmpegFetchAvailable('win32', 'x64'), true)
    assert.equal(pinnedFfmpegFetchAvailable('win32', 'arm64'), false)
    assert.equal(pinnedFfmpegFetchAvailable('win32', 'x86'), false)
    await assert.rejects(
      installBundledFfmpeg({ desktop, output: path.join(root, 'out2'), platform: 'win32', arch: 'x64', env: { FUTUREOX_RELEASE_PACKAGING: '1' } }),
      /ffmpeg-fetch\.mjs/,
    )
    // Windows ARM64 release packaging must not deadlock waiting for an archive
    // that only exists for x64; it warns unless explicitly required.
    const armWarning = await installBundledFfmpeg({
      desktop, output: path.join(root, 'out-arm64'), platform: 'win32', arch: 'arm64',
      env: { FUTUREOX_RELEASE_PACKAGING: '1' },
    })
    assert.equal(armWarning.installed, false)
    assert.equal(armWarning.triple, 'win32-arm64')
    await assert.rejects(
      installBundledFfmpeg({
        desktop, output: path.join(root, 'out-arm64-required'), platform: 'win32', arch: 'arm64',
        env: { FUTUREOX_FFMPEG_REQUIRED: '1' },
      }),
      /vendor a verified GPL win32-arm64/,
    )
    await writeFile(path.join(vendor, 'ffmpeg.exe'), peBinary(0x8664))
    await writeFile(path.join(vendor, 'LICENSE.txt'), 'license')
    await writeFile(path.join(vendor, 'COPYING.GPLv3'), 'gpl')
    await writeFile(path.join(vendor, 'source.json'), JSON.stringify({ version: '9.1', license: 'GPL-3.0-or-later' }))
    const installed = await installBundledFfmpeg({ desktop, output: path.join(root, 'out3'), platform: 'win32', arch: 'x64', env: { FUTUREOX_RELEASE_PACKAGING: '1' } })
    assert.equal(installed.installed, true)
    assert.equal(await readFile(path.join(root, 'out3/bin/ffmpeg-LICENSE.txt'), 'utf8'), 'license')
    assert.equal(await readFile(path.join(root, 'out3/bin/ffmpeg-COPYING.GPLv3'), 'utf8'), 'gpl')
    assert.match(await readFile(path.join(root, 'out3/bin/ffmpeg-source.json'), 'utf8'), /GPL-3\.0-or-later/)
    // A Windows target must reject a Linux ELF binary and the wrong PE machine.
    await writeFile(path.join(vendor, 'ffmpeg.exe'), elfBinary('x64'))
    await assert.rejects(
      installBundledFfmpeg({ desktop, output: path.join(root, 'out4'), platform: 'win32', arch: 'x64' }),
      /not a valid PE image/,
    )
    await writeFile(path.join(vendor, 'ffmpeg.exe'), peBinary(0xaa64))
    await assert.rejects(
      installBundledFfmpeg({ desktop, output: path.join(root, 'out5'), platform: 'win32', arch: 'x64' }),
      /is a arm64 image, expected x64/,
    )
    // A vendored PE ARM64 binary packages cleanly for Windows ARM64 release.
    const armVendor = path.join(desktop, 'vendor/ffmpeg/win32-arm64')
    await mkdir(armVendor, { recursive: true })
    await writeFile(path.join(armVendor, 'ffmpeg.exe'), peBinary(0xaa64))
    await writeFile(path.join(armVendor, 'LICENSE.txt'), 'license')
    await writeFile(path.join(armVendor, 'COPYING.GPLv3'), 'gpl')
    await writeFile(path.join(armVendor, 'source.json'), JSON.stringify({ version: '9.1', license: 'GPL-3.0-or-later' }))
    const armInstalled = await installBundledFfmpeg({
      desktop, output: path.join(root, 'out-arm64-vendored'), platform: 'win32', arch: 'arm64',
      env: { FUTUREOX_RELEASE_PACKAGING: '1' },
    })
    assert.equal(armInstalled.installed, true)
    assert.equal(armInstalled.triple, 'win32-arm64')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('darwin vendored binaries validate Mach-O architecture and notices', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-ffmpeg-mac-'))
  try {
    const desktop = path.join(root, 'desktop')
    const vendor = path.join(desktop, 'vendor/ffmpeg/darwin-arm64')
    await mkdir(vendor, { recursive: true })
    await writeFile(path.join(vendor, 'ffmpeg'), machoBinary(0x0100000c))
    await writeFile(path.join(vendor, 'LICENSE.txt'), 'license')
    await writeFile(path.join(vendor, 'COPYING.GPLv3'), 'gpl')
    await writeFile(path.join(vendor, 'source.json'), JSON.stringify({ version: '7.0.2', license: 'GPL-3.0-or-later' }))
    const installed = await installBundledFfmpeg({ desktop, output: path.join(root, 'out'), platform: 'darwin', arch: 'arm64' })
    assert.equal(installed.installed, true)
    await writeFile(path.join(vendor, 'ffmpeg'), machoBinary(0x01000007))
    await assert.rejects(
      installBundledFfmpeg({ desktop, output: path.join(root, 'out2'), platform: 'darwin', arch: 'arm64' }),
      /is a x64 image, expected arm64/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('package verification requires the target binary and platform notices to match dist', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-ffmpeg-verify-'))
  try {
    const resourcesBin = path.join(root, 'resources/bin')
    const distBin = path.join(root, 'dist/bin')
    await mkdir(resourcesBin, { recursive: true })
    await mkdir(distBin, { recursive: true })
    const elf = elfBinary('x64')
    await writeFile(path.join(resourcesBin, 'ffmpeg'), elf)
    await writeFile(path.join(distBin, 'ffmpeg'), elf)
    for (const name of LINUX_NOTICES) {
      await writeFile(path.join(resourcesBin, name), `notice:${name}`)
      await writeFile(path.join(distBin, name), `notice:${name}`)
    }
    const ok = await assertPackagedFfmpeg({ platform: 'linux', arch: 'x64', resourcesBin, distBin })
    assert.equal(ok.present, true)
    await writeFile(path.join(resourcesBin, 'ffmpeg'), Buffer.concat([elf, Buffer.from('x')]))
    await assert.rejects(assertPackagedFfmpeg({ platform: 'linux', arch: 'x64', resourcesBin, distBin }), /does not match/)
    await writeFile(path.join(resourcesBin, 'ffmpeg'), elfBinary('arm64'))
    await writeFile(path.join(distBin, 'ffmpeg'), elfBinary('arm64'))
    await assert.rejects(assertPackagedFfmpeg({ platform: 'linux', arch: 'x64', resourcesBin, distBin }), /is a arm64 image, expected x64/)
    await writeFile(path.join(resourcesBin, 'ffmpeg'), peBinary(0x8664))
    await writeFile(path.join(distBin, 'ffmpeg'), peBinary(0x8664))
    await assert.rejects(assertPackagedFfmpeg({ platform: 'linux', arch: 'x64', resourcesBin, distBin }), /not a valid ELF image/)
    await writeFile(path.join(resourcesBin, 'ffmpeg'), elf)
    await writeFile(path.join(distBin, 'ffmpeg'), elf)
    const absent = await assertPackagedFfmpeg({
      platform: 'darwin',
      arch: 'arm64',
      resourcesBin: path.join(root, 'missing'),
      distBin,
    })
    assert.equal(absent.present, false)
    await assert.rejects(assertPackagedFfmpeg({
      platform: 'linux',
      arch: 'x64',
      resourcesBin: path.join(root, 'missing'),
      distBin,
    }), /must be packaged/)
    // Windows packaging checks the Windows notice manifest, not Linux source tarballs.
    const winResources = path.join(root, 'win-resources/bin')
    const winDist = path.join(root, 'win-dist/bin')
    await mkdir(winResources, { recursive: true })
    await mkdir(winDist, { recursive: true })
    const pe = peBinary(0x8664)
    await writeFile(path.join(winResources, 'ffmpeg.exe'), pe)
    await writeFile(path.join(winDist, 'ffmpeg.exe'), pe)
    for (const name of WINDOWS_NOTICES) {
      await writeFile(path.join(winResources, name), `notice:${name}`)
      await writeFile(path.join(winDist, name), `notice:${name}`)
    }
    const winOk = await assertPackagedFfmpeg({ platform: 'win32', arch: 'x64', resourcesBin: winResources, distBin: winDist })
    assert.equal(winOk.present, true)
    await assert.rejects(
      assertPackagedFfmpeg({ platform: 'win32', arch: 'arm64', resourcesBin: winResources, distBin: winDist }),
      /is a x64 image, expected arm64/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
