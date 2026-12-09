import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { findSigntool, signingConfiguration, signWindowsFile, signWindowsPackage, signableFiles } from '../scripts/windows-sign.mjs'

async function packageTree(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-win-sign-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pkg = path.join(root, 'futureox-design-win32-x64')
  await mkdir(path.join(pkg, 'resources', 'sidecar'), { recursive: true })
  await writeFile(path.join(pkg, 'futureox-design.exe'), 'executable')
  await writeFile(path.join(pkg, 'resources', 'sidecar', 'futureox-design-desktop-backend.exe'), 'backend')
  await writeFile(path.join(pkg, 'resources', 'resources.pak'), 'not signed')
  return pkg
}

test('signing configuration comes only from host variables and defaults to unsigned', () => {
  assert.deepEqual(signingConfiguration({}), {
    status: 'unsigned',
    reason: 'no_certificate',
    timestampUrl: 'http://timestamp.digicert.com',
  })
  assert.throws(() => signingConfiguration({ WINDOWS_CERT_PFX_BASE64: 'AAAA' }), /WINDOWS_CERT_PASSWORD/)
  assert.throws(() => signingConfiguration({
    WINDOWS_CERT_PFX_BASE64: 'AAAA',
    WINDOWS_CERT_PASSWORD: 'x',
    WINDOWS_CERT_SHA1: 'a'.repeat(40),
  }), /not both/)
  assert.throws(() => signingConfiguration({
    WINDOWS_CERT_SHA1: 'a'.repeat(40),
    WINDOWS_TIMESTAMP_URL: 'file:///tmp/ts',
  }), /timestamp authority/)
  const thumbprint = signingConfiguration({ WINDOWS_CERT_SHA1: 'a'.repeat(40) })
  assert.equal(thumbprint.status, 'certificate')
  assert.equal(thumbprint.selector.kind, 'sha1')
})

test('an unsigned package is reported as unsigned and cannot silently pass a signed gate', async t => {
  const pkg = await packageTree(t)
  assert.deepEqual(signableFiles(pkg).map(file => path.relative(pkg, file).split(path.sep).join('/')),
    ['futureox-design.exe', 'resources/sidecar/futureox-design-desktop-backend.exe'])
  const reportPath = path.join(path.dirname(pkg), 'sign-report.json')
  const result = await signWindowsPackage({ root: pkg, env: {}, platform: 'win32', reportPath })
  assert.equal(result.status, 'unsigned')
  assert.equal(result.reason, 'no_certificate')
  assert.equal(result.executables, 2)
  const written = JSON.parse(await readFile(reportPath, 'utf8'))
  assert.equal(written.status, 'unsigned')
  await assert.rejects(signWindowsPackage({ root: pkg, env: {}, platform: 'win32', requireSigned: true, writeReport: false }),
    /no Authenticode certificate/)
})

test('a provided certificate signs every executable, then verifies each signature', async t => {
  const pkg = await packageTree(t)
  const calls = []
  const run = (command, args) => {
    calls.push({ command, args })
    return { status: 0, stdout: '', stderr: '' }
  }
  const result = await signWindowsPackage({
    root: pkg,
    platform: 'win32',
    writeReport: false,
    run,
    findTool: () => 'C:\\fake\\signtool.exe',
    env: {
      WINDOWS_CERT_PFX_BASE64: Buffer.from('certificate').toString('base64'),
      WINDOWS_CERT_PASSWORD: 'secret',
      WINDOWS_TIMESTAMP_URL: 'https://timestamp.example.invalid',
    },
  })
  assert.equal(result.status, 'signed')
  assert.equal(result.verified, 2)
  assert.equal(calls.length, 4)
  for (const call of calls) assert.equal(call.command, 'C:\\fake\\signtool.exe')
  const sign = calls[0].args
  assert.deepEqual(sign.slice(0, 8), ['sign', '/fd', 'sha256', '/td', 'sha256', '/tr', 'https://timestamp.example.invalid', '/f'])
  assert.ok(sign.includes(path.join(pkg, 'futureox-design.exe')))
  assert.ok(!JSON.stringify(result).includes('secret'))
  assert.deepEqual(calls[1].args.slice(0, 4), ['verify', '/pa', '/all', path.join(pkg, 'futureox-design.exe')])
})

test('a failed sign or verify step fails closed instead of reporting an unsigned package', async t => {
  const pkg = await packageTree(t)
  const env = { WINDOWS_CERT_SHA1: 'b'.repeat(40) }
  const failSign = () => ({ status: 1, stderr: 'error' })
  await assert.rejects(signWindowsPackage({ root: pkg, platform: 'win32', env, writeReport: false, run: failSign, findTool: () => 'signtool' }),
    /signtool sign failed/)
  let calls = 0
  const failVerify = () => (++calls === 2 ? { status: 1 } : { status: 0 })
  await assert.rejects(signWindowsPackage({ root: pkg, platform: 'win32', env, writeReport: false, run: failVerify, findTool: () => 'signtool' }),
    /signtool verify rejected/)
})

test('the signtool lookup refuses non-Windows hosts and unvalidated paths', () => {
  assert.throws(() => findSigntool({ platform: 'linux', env: {} }), /requires Windows/)
  assert.throws(() => findSigntool({ platform: 'win32', env: { SIGNTOOL: 'signtool.exe' } }), /absolute/)
})

test('a single post-package artifact can be signed and verified on its own', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-win-installer-sign-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const installer = path.join(root, 'futureox-design-setup-0.1.0-x64.exe')
  await writeFile(installer, 'installer bytes')
  const reportPath = path.join(root, 'installer-sign.json')

  // No certificate: the record says unsigned and never claims a signature.
  const unsigned = await signWindowsFile({ file: installer, env: {}, platform: 'win32', reportPath })
  assert.equal(unsigned.status, 'unsigned')
  assert.equal(unsigned.reason, 'no_certificate')
  assert.match(unsigned.sha256, /^[a-f0-9]{64}$/)
  assert.equal(JSON.parse(await readFile(reportPath, 'utf8')).status, 'unsigned')
  await assert.rejects(signWindowsFile({ file: installer, env: {}, platform: 'win32', requireSigned: true, writeReport: false }),
    /no Authenticode certificate/)

  const calls = []
  const run = (command, args) => {
    calls.push({ command, args })
    return { status: 0, stdout: '', stderr: '' }
  }
  const signed = await signWindowsFile({
    file: installer,
    platform: 'win32',
    reportPath,
    run,
    findTool: () => 'C:\fake\signtool.exe',
    env: { WINDOWS_CERT_SHA1: 'c'.repeat(40), WINDOWS_TIMESTAMP_URL: 'https://timestamp.example.invalid' },
  })
  assert.equal(signed.status, 'signed')
  assert.equal(signed.kind, 'installer')
  assert.equal(signed.file, 'futureox-design-setup-0.1.0-x64.exe')
  assert.equal(signed.verified, 1)
  assert.deepEqual(calls.map(call => call.args[0]), ['sign', 'verify'])
  assert.equal(calls[0].args.at(-1), installer)
  assert.deepEqual(calls[1].args.slice(0, 4), ['verify', '/pa', '/all', installer])
  const written = JSON.parse(await readFile(reportPath, 'utf8'))
  assert.equal(written.status, 'signed')
  assert.equal(written.verified, 1)

  // A verify failure is a failed release, not an unsigned one.
  let count = 0
  await assert.rejects(signWindowsFile({
    file: installer,
    platform: 'win32',
    writeReport: false,
    run: () => (++count === 2 ? { status: 1 } : { status: 0 }),
    findTool: () => 'signtool',
    env: { WINDOWS_CERT_SHA1: 'c'.repeat(40) },
  }), /signtool verify rejected/)
  await assert.rejects(signWindowsFile({ file: path.join(root, 'absent.exe'), env: {}, platform: 'win32' }), /existing installer file/)
})
