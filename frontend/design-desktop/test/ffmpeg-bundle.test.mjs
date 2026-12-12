import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assertPackagedFfmpeg, FFMPEG_PACKAGE_NOTICES, ffmpegExecutableName, ffmpegVendorTriple, installBundledFfmpeg, LINUX_NOTICES, requiresBundledFfmpeg } from '../scripts/ffmpeg-bundle.mjs'

test('vendor triples name the packaged executable', () => {
  assert.equal(ffmpegVendorTriple('linux', 'x64'), 'linux-x64')
  assert.equal(ffmpegVendorTriple('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(ffmpegVendorTriple('win32', 'x64'), 'win32-x64')
  assert.equal(ffmpegExecutableName('win32'), 'ffmpeg.exe')
  assert.equal(ffmpegExecutableName('linux'), 'ffmpeg')
})

test('install copies a vendored binary and linux x64 is required', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-ffmpeg-install-'))
  try {
    const desktop = path.join(root, 'desktop')
    const output = path.join(root, 'dist')
    const vendor = path.join(desktop, 'vendor/ffmpeg/linux-x64')
    await mkdir(vendor, { recursive: true })
    await writeFile(path.join(vendor, 'ffmpeg'), 'elf-bytes')
    await chmod(path.join(vendor, 'ffmpeg'), 0o755)
    for (const [fromName] of FFMPEG_PACKAGE_NOTICES) {
      const file = path.join(vendor, fromName)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, `notice:${fromName}`)
    }
    const installed = await installBundledFfmpeg({ desktop, output, platform: 'linux', arch: 'x64' })
    assert.equal(installed.installed, true)
    assert.equal(await readFile(installed.dest, 'utf8'), 'elf-bytes')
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
    await mkdir(path.join(desktop, 'vendor/ffmpeg/win32-x64'), { recursive: true })
    const skipped = await installBundledFfmpeg({ desktop, output: path.join(root, 'out'), platform: 'win32', arch: 'x64' })
    assert.equal(skipped.installed, false)
    assert.equal(skipped.triple, 'win32-x64')
    assert.equal(requiresBundledFfmpeg('win32', 'x64'), false)
    assert.equal(requiresBundledFfmpeg('win32', 'x64', { FUTUREOX_FFMPEG_REQUIRED: '1' }), true)
    await assert.rejects(
      installBundledFfmpeg({ desktop, output: path.join(root, 'out2'), platform: 'win32', arch: 'x64', env: { FUTUREOX_FFMPEG_REQUIRED: '1' } }),
      /ffmpeg-fetch\.mjs/,
    )
    const vendor = path.join(desktop, 'vendor/ffmpeg/win32-x64')
    await writeFile(path.join(vendor, 'ffmpeg.exe'), Buffer.concat([Buffer.from('MZ'), Buffer.from('pe')]))
    await writeFile(path.join(vendor, 'LICENSE.txt'), 'license')
    await writeFile(path.join(vendor, 'COPYING.GPLv3'), 'gpl')
    const installed = await installBundledFfmpeg({ desktop, output: path.join(root, 'out3'), platform: 'win32', arch: 'x64' })
    assert.equal(installed.installed, true)
    assert.equal(await readFile(path.join(root, 'out3/bin/ffmpeg-LICENSE.txt'), 'utf8'), 'license')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('package verification requires the linux binary and license to match dist', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-ffmpeg-verify-'))
  try {
    const resourcesBin = path.join(root, 'resources/bin')
    const distBin = path.join(root, 'dist/bin')
    await mkdir(resourcesBin, { recursive: true })
    await mkdir(distBin, { recursive: true })
    const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from('ffmpeg')])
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
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
