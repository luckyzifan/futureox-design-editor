import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildWindowsInstaller, installerScript, treeSizeBytes } from '../scripts/windows-installer.mjs'

// Minimal asar archive: 8-byte header, JSON pickle, then file bytes.
function asar(files) {
  const entries = Object.entries(files)
  const offsets = {}
  let dataLength = 0
  for (const [name, content] of entries) {
    offsets[name] = dataLength
    dataLength += Buffer.byteLength(content)
  }
  const json = JSON.stringify({ files: { 'package.json': { size: Buffer.byteLength(files['package.json']), offset: 0 } } })
  const jsonBytes = Buffer.from(json, 'utf8')
  const padded = Buffer.alloc(Math.ceil(jsonBytes.length / 4) * 4)
  jsonBytes.copy(padded)
  const pickle = Buffer.alloc(8 + padded.length)
  pickle.writeUInt32LE(4 + padded.length, 0)
  pickle.writeUInt32LE(jsonBytes.length, 4)
  padded.copy(pickle, 8)
  const head = Buffer.alloc(8)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(pickle.length, 4)
  return Buffer.concat([head, pickle, Buffer.from(files['package.json'], 'utf8')])
}

function peImage(machine) {
  const header = Buffer.alloc(0x100)
  header.writeUInt16LE(0x5a4d, 0)
  header.writeUInt32LE(0x80, 60)
  header.writeUInt32LE(0x4550, 0x80)
  header.writeUInt16LE(machine, 0x84)
  return header
}

async function packageTree(t, arch = 'x64') {
  const machine = arch === 'arm64' ? 0xaa64 : 0x8664
  const root = await mkdtemp(path.join(tmpdir(), 'fx-win-installer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pkg = path.join(root, `futureox-design-win32-${arch}`)
  await mkdir(path.join(pkg, 'resources', 'sidecar'), { recursive: true })
  await writeFile(path.join(pkg, 'futureox-design.exe'), peImage(machine))
  await writeFile(path.join(pkg, 'resources', 'sidecar', 'futureox-design-desktop-backend.exe'), peImage(machine))
  await writeFile(path.join(pkg, 'resources', 'app.asar'),
    asar({ 'package.json': JSON.stringify({ name: 'futureox-design', productName: 'futureox-design', version: '0.1.0', main: 'src/main.mjs' }) }))
  return pkg
}

test('the generated installer registers uninstall information, associations, and the AUMID', () => {
  const script = installerScript({ packageDir: 'C:\\build\\futureox-design-win32-x64', version: '0.1.0', installBytes: 2048 })
  assert.match(script, /RequestExecutionLevel user/)
  assert.match(script, /InstallDir "\$LOCALAPPDATA\\Programs\\Futureox Design"/)
  assert.match(script, /Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FutureoxDesign/)
  for (const value of ['DisplayName', 'DisplayVersion', 'Publisher', 'DisplayIcon', 'UninstallString', 'QuietUninstallString', 'EstimatedSize', 'NoModify', 'NoRepair']) {
    assert.match(script, new RegExp(`"${value}"`), `missing uninstall value ${value}`)
  }
  assert.match(script, /WriteRegDWORD HKCU "[^"]*" "EstimatedSize" 2/)
  assert.match(script, /!define PRODUCT_ARCH "x64"/)
  assert.match(script, /OutFile "futureox-design-setup-\$\{PRODUCT_VERSION\}-\$\{PRODUCT_ARCH\}\.exe"/)
  assert.match(script, /AppUserModelId\\\$\{AUMID\}/)
  assert.match(script, /"com\.futureox\.design"/)
  for (const ext of ['.fd', '.fig', '.sketch']) {
    assert.ok(script.includes(`Software\\Classes\\${ext}\\OpenWithProgids`), `missing association ${ext}`)
  }
  assert.ok(script.includes('File /r "C:\\build\\futureox-design-win32-x64\\*"'))
  assert.match(script, /DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FutureoxDesign"/)
})

test('without makensis the artifact is explicitly script-only and never a fake installer', async t => {
  const pkg = await packageTree(t)
  assert.ok(treeSizeBytes(pkg) > 0)
  const outDir = path.join(path.dirname(pkg), 'installer')
  await assert.rejects(buildWindowsInstaller({ packageDir: pkg, outDir, makensis: null, env: {}, platform: 'win32' }), /makensis is unavailable/)
  const result = await buildWindowsInstaller({ packageDir: pkg, outDir, makensis: null, env: {}, platform: 'win32', scriptOnly: true })
  assert.equal(result.status, 'script_only')
  assert.equal(result.installerPath, null)
  const report = JSON.parse(await readFile(path.join(outDir, 'installer-report.json'), 'utf8'))
  assert.equal(report.status, 'script_only')
  assert.deepEqual(report.fileAssociations, ['fd', 'fig', 'sketch'])
  assert.equal(report.aumid, 'com.futureox.design')
  assert.match(await readFile(path.join(outDir, 'installer.nsi'), 'utf8'), /Uninstall\.exe/)
})

test('a compiled installer is hashed and a makensis failure fails closed', async t => {
  const pkg = await packageTree(t)
  const outDir = path.join(path.dirname(pkg), 'installer')
  const compiled = await buildWindowsInstaller({
    packageDir: pkg,
    outDir,
    makensis: 'C:\\NSIS\\makensis.exe',
    env: {},
    platform: 'win32',
    run: (_command, _args, options) => {
      writeFileSync(path.join(options.cwd, 'futureox-design-setup-0.1.0-x64.exe'), 'installer bytes')
      return { status: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(compiled.status, 'compiled')
  assert.match(compiled.installerSha256, /^[a-f0-9]{64}$/)
  await assert.rejects(buildWindowsInstaller({
    packageDir: pkg,
    outDir,
    makensis: 'C:\\NSIS\\makensis.exe',
    env: {},
    platform: 'win32',
    run: () => ({ status: 1, stderr: 'compile error' }),
  }), /makensis failed/)
})

test('the installer names its architecture and rejects one it cannot contain', async t => {
  const arm = installerScript({ packageDir: 'C:\build\futureox-design-win32-arm64', version: '0.1.0', installBytes: 1024, arch: 'arm64' })
  assert.match(arm, /!define PRODUCT_ARCH "arm64"/)
  assert.match(arm, /OutFile "futureox-design-setup-\$\{PRODUCT_VERSION\}-\$\{PRODUCT_ARCH\}\.exe"/)
  assert.throws(() => installerScript({ packageDir: 'C:\build', version: '0.1.0', installBytes: 1, arch: 'ia32' }), /Unsupported installer architecture/)

  const pkg = await packageTree(t, 'arm64')
  const outDir = path.join(path.dirname(pkg), 'installer-arm')
  const compiled = await buildWindowsInstaller({
    packageDir: pkg,
    outDir,
    arch: 'arm64',
    makensis: 'C:\NSIS\makensis.exe',
    env: {},
    platform: 'win32',
    run: (_command, _args, options) => {
      writeFileSync(path.join(options.cwd, 'futureox-design-setup-0.1.0-arm64.exe'), 'installer bytes')
      return { status: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(compiled.arch, 'arm64')
  assert.equal(compiled.installer, 'futureox-design-setup-0.1.0-arm64.exe')
  // The absolute path is returned to the caller; the retained record keeps the name only.
  assert.equal(compiled.installerPath, path.join(outDir, 'futureox-design-setup-0.1.0-arm64.exe'))
  const report = JSON.parse(await readFile(path.join(outDir, 'installer-report.json'), 'utf8'))
  assert.equal(report.arch, 'arm64')
  assert.equal(report.installerPath, undefined)
  await assert.rejects(buildWindowsInstaller({ packageDir: pkg, outDir, arch: 'ia32', scriptOnly: true, env: {}, platform: 'win32' }),
    /Unsupported installer architecture/)
})

test('the installer rejects payloads whose PE machine differs from the requested arch', async t => {
  const pkg = await packageTree(t, 'x64')
  const outDir = path.join(path.dirname(pkg), 'installer-mismatch')
  await assert.rejects(
    buildWindowsInstaller({ packageDir: pkg, outDir, arch: 'arm64', scriptOnly: true, env: {}, platform: 'win32' }),
    /is x64, but the arm64 installer requires arm64 payloads/,
  )
  const nonPe = await packageTree(t)
  await writeFile(path.join(nonPe, 'futureox-design.exe'), 'not-a-pe')
  await assert.rejects(
    buildWindowsInstaller({ packageDir: nonPe, outDir: path.join(outDir, 'non-pe'), scriptOnly: true, env: {}, platform: 'win32' }),
    /is a non-PE file/,
  )
})
