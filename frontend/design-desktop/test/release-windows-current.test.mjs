import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildWindowsReleaseRecord } from '../scripts/release-windows-current.mjs'

const windowsOnly = process.platform === 'win32' ? null : 'The Windows release record is produced on the win32/x64 host that built the package'

async function fixture(t, { profile = 'release', arch = 'x64' } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-win-release-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const packageDir = path.join(root, 'release', `futureox-design-win32-${arch}`)
  await mkdir(path.join(packageDir, 'resources', 'sidecar'), { recursive: true })
  await mkdir(path.join(packageDir, 'resources', 'bin'), { recursive: true })
  await writeFile(path.join(packageDir, 'futureox-design.exe'), 'portable executable')
  await writeFile(path.join(packageDir, 'resources', 'app.asar'), 'application archive bytes')
  await writeFile(path.join(packageDir, 'resources', 'sidecar', 'futureox-design-desktop-backend.exe'), 'backend')
  await writeFile(path.join(packageDir, 'resources', 'bin', 'design-render.exe'), 'renderer')
  const manifestPath = path.join(root, 'build-manifest.json')
  await writeFile(manifestPath, JSON.stringify({ format: 1, profile, platform: 'win32', arch }))
  return { root, packageDir, manifestPath, outDir: path.join(root, 'out') }
}

test('a current-source package yields a ZIP and a verification record with computed digests', { skip: windowsOnly === null ? false : windowsOnly }, async t => {
  const f = await fixture(t)
  const result = await buildWindowsReleaseRecord({
    packageDir: f.packageDir,
    outDir: f.outDir,
    version: '0.1.0',
    profile: 'release',
    manifestPath: f.manifestPath,
  })
  assert.equal(path.basename(result.archivePath), 'futureox-design-0.1.0-windows-x64.zip')
  const record = JSON.parse(await readFile(result.verificationPath, 'utf8'))
  assert.equal(record.build.profile, 'release')
  assert.equal(record.build.source, 'current_checkout')
  const pkg = record.packages['win32-x64']
  assert.match(pkg.sha256, /^[a-f0-9]{64}$/)
  assert.match(pkg.appAsarSha256, /^[a-f0-9]{64}$/)
  assert.equal(pkg.nativeSha256['sidecar/futureox-design-desktop-backend.exe'].length, 64)
  assert.equal(pkg.nativeSha256['bin/design-render.exe'].length, 64)
  const sums = await readFile(path.join(f.outDir, 'SHA256SUMS.txt'), 'utf8')
  assert.match(sums, /futureox-design-0\.1\.0-windows-x64\.zip/)
})

test('the record refuses a build profile or directory that does not match the artifact', { skip: windowsOnly === null ? false : windowsOnly }, async t => {
  const f = await fixture(t)
  const dev = await fixture(t, { profile: 'desktop-dev' })
  await assert.rejects(buildWindowsReleaseRecord({
    packageDir: dev.packageDir,
    outDir: dev.outDir,
    version: '0.1.0',
    profile: 'release',
    manifestPath: dev.manifestPath,
  }), /records profile "desktop-dev"/)
  await assert.rejects(buildWindowsReleaseRecord({
    packageDir: path.join(f.root, 'other'),
    outDir: f.outDir,
    version: '0.1.0',
    profile: 'release',
    manifestPath: f.manifestPath,
  }), /Missing packaged application directory/)
  const stray = path.join(f.root, 'futureox-design-win32-arm64')
  await mkdir(stray, { recursive: true })
  await assert.rejects(buildWindowsReleaseRecord({
    packageDir: stray,
    outDir: f.outDir,
    version: '0.1.0',
    profile: 'release',
    manifestPath: f.manifestPath,
  }), /Windows x64 distribution/)
  await assert.rejects(buildWindowsReleaseRecord({
    packageDir: f.packageDir,
    outDir: f.outDir,
    version: 'not-a-version',
    profile: 'release',
    manifestPath: f.manifestPath,
  }), /release version/)
})

test('the record keeps the x64 default and accepts an arm64 package under its own key', { skip: windowsOnly === null ? false : windowsOnly }, async t => {
  const arm = await fixture(t, { arch: 'arm64' })
  const result = await buildWindowsReleaseRecord({
    packageDir: arm.packageDir,
    outDir: arm.outDir,
    version: '0.2.0',
    profile: 'release',
    manifestPath: arm.manifestPath,
    arch: 'arm64',
  })
  assert.equal(result.triple, 'win32-arm64')
  assert.equal(path.basename(result.archivePath), 'futureox-design-0.2.0-windows-arm64.zip')
  const record = JSON.parse(await readFile(result.verificationPath, 'utf8'))
  assert.deepEqual(Object.keys(record.packages), ['win32-arm64'])
  assert.equal(record.build.arch, 'arm64')
  const sums = await readFile(path.join(arm.outDir, 'SHA256SUMS.txt'), 'utf8')
  assert.match(sums, /futureox-design-0\.2\.0-windows-arm64\.zip/)

  // x64 stays the default: the same arm64 tree is refused unless arch is named.
  await assert.rejects(buildWindowsReleaseRecord({
    packageDir: arm.packageDir,
    outDir: arm.outDir,
    version: '0.2.0',
    profile: 'release',
    manifestPath: arm.manifestPath,
  }), /manifest targets another platform/)
  for (const [arch, platform, expected] of [['ia32', 'win32', /requires win32\/x64 or win32\/arm64/], ['arm64', 'linux', /requires win32/]]) {
    await assert.rejects(buildWindowsReleaseRecord({
      packageDir: arm.packageDir,
      outDir: arm.outDir,
      version: '0.2.0',
      profile: 'release',
      manifestPath: arm.manifestPath,
      arch,
      platform,
    }), expected)
  }
})
