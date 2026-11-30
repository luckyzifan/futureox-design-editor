import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  canonicalStatement,
  generateSigningKey,
  packSignedSidecar,
  signStatement,
  verifySignedSidecarPackage,
} from '../scripts/signed-package-autosave.mjs'

test('a signed linux sidecar package verifies only the bytes named by its statement', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-signed-package-'))
  try {
    const keys = generateSigningKey()
    const sidecar = path.join(root, 'backend')
    writeFileSync(sidecar, 'release-sidecar-bytes')
    const sourceCommit = 'a'.repeat(40)
    const packed = packSignedSidecar({
      sidecarPath: sidecar,
      outputDirectory: root,
      sourceCommit,
      privateKeyPem: keys.privateKey,
      publicKeyPem: keys.publicKey,
    })
    const verified = verifySignedSidecarPackage({
      packageFile: packed.packageFile,
      statementFile: packed.statementFile,
      signatureFile: packed.signatureFile,
      publicKeyFile: packed.publicKeyFile,
      extractDirectory: path.join(root, 'extract'),
      platform: 'linux',
      arch: 'x64',
    })
    assert.equal(verified.status, 'passed')
    assert.equal(verified.identity.formalRelease, false)
    assert.equal(verified.identity.sourceCommit, sourceCommit)
    assert.equal(verified.identity.packageSha256, packed.packageSha256)
    assert.equal(readFileSync(verified.sidecarPath, 'utf8'), 'release-sidecar-bytes')

    const statement = readFileSync(packed.statementFile)
    const flipped = Buffer.from(statement)
    flipped[flipped.length - 3] ^= 1
    writeFileSync(packed.statementFile, flipped)
    assert.throws(() => verifySignedSidecarPackage({
      packageFile: packed.packageFile,
      statementFile: packed.statementFile,
      signatureFile: packed.signatureFile,
      publicKeyFile: packed.publicKeyFile,
      extractDirectory: path.join(root, 'extract-bad-signature'),
      platform: 'linux',
      arch: 'x64',
    }), /signature did not verify/)
    writeFileSync(packed.statementFile, statement)

    const packageBytes = readFileSync(packed.packageFile)
    const tampered = Buffer.concat([packageBytes, Buffer.from('x')])
    const tamperedPackage = path.join(root, 'tampered.tar')
    writeFileSync(tamperedPackage, tampered)
    assert.throws(() => verifySignedSidecarPackage({
      packageFile: tamperedPackage,
      statementFile: packed.statementFile,
      signatureFile: packed.signatureFile,
      publicKeyFile: packed.publicKeyFile,
      extractDirectory: path.join(root, 'extract-tampered'),
      platform: 'linux',
      arch: 'x64',
    }), /do not match the statement/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a formally marked or non-linux statement cannot pass verification', () => {
  const keys = generateSigningKey()
  const fields = {
    arch: 'x64',
    sourceCommit: 'b'.repeat(40),
    packageSha256: 'c'.repeat(64),
    sidecarSha256: 'd'.repeat(64),
  }
  const formal = canonicalStatement(fields).replace('"formalRelease": false', '"formalRelease": true')
  const signature = signStatement(keys.privateKey, Buffer.from(formal))
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-signed-reject-'))
  try {
    const statementFile = path.join(root, 'statement.json')
    const signatureFile = path.join(root, 'statement.sig')
    const publicKeyFile = path.join(root, 'public.pem')
    const packageFile = path.join(root, 'package.tar')
    writeFileSync(statementFile, formal)
    writeFileSync(signatureFile, signature)
    writeFileSync(publicKeyFile, keys.publicKey)
    writeFileSync(packageFile, 'not-used')
    assert.throws(() => verifySignedSidecarPackage({
      packageFile,
      statementFile,
      signatureFile,
      publicKeyFile,
      extractDirectory: path.join(root, 'extract'),
      platform: 'linux',
      arch: 'x64',
    }), /non-formal linux/)
    const darwin = canonicalStatement({ ...fields, arch: 'x64' }).replace('"platform": "linux"', '"platform": "darwin"')
    writeFileSync(statementFile, darwin)
    writeFileSync(signatureFile, signStatement(keys.privateKey, Buffer.from(darwin)))
    assert.throws(() => verifySignedSidecarPackage({
      packageFile,
      statementFile,
      signatureFile,
      publicKeyFile,
      extractDirectory: path.join(root, 'extract-darwin'),
      platform: 'linux',
      arch: 'x64',
    }), /non-formal linux|not recognized|canonical/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
