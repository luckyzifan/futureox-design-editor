// Linux release-sidecar package signature for autosave fault acceptance.
// The signature is an RSA-SHA256 statement over a tar that contains the
// release sidecar. It is not macOS codesign, notarization, or Windows
// Authenticode, and it does not close formal release acceptance.
import { createHash, createSign, createVerify, generateKeyPairSync } from 'node:crypto'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashReadonlyFile } from './release-package-resources.mjs'

export const SIGNED_SIDECAR_INSTALL_PATH = 'sidecar/futureox-design-desktop-backend'
export const SIGNED_STATEMENT_KIND = 'futureox-linux-sidecar-package-signature-v1'

export const SIGNED_PACKAGE_CASES = [
  {
    test: 'autosave_recovery_killed_process_reopens_last_commit',
    id: 'signed_package_exit_during_save',
    evidence: 'The signed release sidecar is killed while the next SQLite commit is held, then reopens revision 1 and leaves the import bytes unchanged.',
  },
  {
    test: 'autosave_recovery_signed_package_volume_reopens_revision_and_commits_after_space',
    id: 'signed_package_storage_full',
    evidence: 'On a tmpfs with zero available bytes and no reopen reserve, the signed sidecar reads revision 2, rejects the next commit with WORKSPACE_STORAGE_FULL, and commits revision 3 after space is freed. The import bytes stay unchanged.',
  },
  {
    test: 'autosave_recovery_signed_package_uncheckpointed_journal_is_not_applied',
    id: 'signed_package_uncheckpointed_journal',
    evidence: 'A full volume with an uncheckpointed journal and no reserve makes the signed sidecar report WORKSPACE_STORAGE_FULL without changing the database or journal bytes. Removing the journal and freeing space reopens revision 1.',
  },
  {
    test: 'autosave_recovery_signed_package_source_exit_adopts_synced_temp',
    id: 'signed_package_source_exit',
    evidence: 'A synced recovery temp left by an exit is adopted by the signed sidecar. A partial temp is left in place and does not replace the published snapshot. The import bytes stay unchanged.',
  },
  {
    test: 'autosave_recovery_signed_package_recovery_write_denied_keeps_import',
    id: 'signed_package_source_write_failure',
    evidence: 'A read-only recovery directory makes the signed sidecar return IO_ERROR for the next recovery write. The published snapshot and import bytes stay unchanged.',
  },
  {
    test: 'autosave_recovery_signed_package_failed_upgrade_keeps_prior_schema',
    id: 'signed_package_upgrade_migration',
    evidence: 'A blocked schema upgrade makes the signed sidecar report WORKSPACE_MIGRATION and keeps user_version 5. Dropping the blocker lets the same binary finish the upgrade and reopen the document.',
  },
]

export const SIGNED_PACKAGE_GAPS = [
  {
    id: 'signed_package_electron_gui',
    scope: 'electron_gui',
    evidence: 'Save-fault injection was not run inside the Electron window.',
  },
  {
    id: 'macos_installer_autosave_fault',
    scope: 'macos_installer',
    evidence: 'A signed, notarized macOS installer was not built or launched on this host.',
  },
  {
    id: 'windows_installer_autosave_fault',
    scope: 'windows_installer',
    evidence: 'A Windows Authenticode installer was not built or launched on this host.',
  },
]

const HEX64 = /^[0-9a-f]{64}$/
const COMMIT = /^[0-9a-f]{40}$/

export function canonicalStatement(fields) {
  const ordered = {
    schema: 1,
    kind: SIGNED_STATEMENT_KIND,
    platform: 'linux',
    arch: fields.arch,
    profile: 'release',
    sourceCommit: fields.sourceCommit,
    packageSha256: fields.packageSha256,
    sidecarInstallPath: SIGNED_SIDECAR_INSTALL_PATH,
    sidecarSha256: fields.sidecarSha256,
    formalRelease: false,
    signature: 'detached-rsa-sha256',
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

export function generateSigningKey() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
}

export function signStatement(privateKeyPem, statementBytes) {
  return createSign('RSA-SHA256').update(statementBytes).sign(privateKeyPem)
}

export function statementSignatureMatches(publicKeyPem, statementBytes, signature) {
  return createVerify('RSA-SHA256').update(statementBytes).verify(publicKeyPem, signature)
}

function sha256Text(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function requireRegularFile(file) {
  const info = lstatSync(file)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`not a regular file: ${file}`)
}

export function packSignedSidecar({ sidecarPath, outputDirectory, sourceCommit, privateKeyPem, publicKeyPem }) {
  if (!COMMIT.test(sourceCommit)) throw new Error('sourceCommit must be 40 lowercase hex characters')
  if (!path.isAbsolute(sidecarPath) || !path.isAbsolute(outputDirectory)) throw new Error('pack paths must be absolute')
  requireRegularFile(sidecarPath)
  const staging = path.join(outputDirectory, 'staging')
  const sidecarDir = path.join(staging, 'sidecar')
  mkdirSync(sidecarDir, { recursive: true, mode: 0o700 })
  const staged = path.join(sidecarDir, 'futureox-design-desktop-backend')
  copyFileSync(sidecarPath, staged)
  chmodSync(staged, 0o755)
  const packageFile = path.join(outputDirectory, 'futureox-design-linux-x64-sidecar.tar')
  const packed = spawnSync('tar', ['-cf', packageFile, '-C', staging, 'sidecar'], { encoding: 'utf8' })
  if (packed.status !== 0) throw new Error(`tar failed: ${packed.stderr || packed.stdout}`)
  const packageSha256 = hashReadonlyFile(packageFile).sha256
  const sidecarSha256 = hashReadonlyFile(staged).sha256
  const statement = canonicalStatement({ arch: 'x64', sourceCommit, packageSha256, sidecarSha256 })
  const statementFile = path.join(outputDirectory, 'statement.json')
  const signatureFile = path.join(outputDirectory, 'statement.sig')
  const publicKeyFile = path.join(outputDirectory, 'public.pem')
  writeFileSync(statementFile, statement)
  writeFileSync(signatureFile, signStatement(privateKeyPem, Buffer.from(statement)))
  writeFileSync(publicKeyFile, publicKeyPem)
  chmodSync(publicKeyFile, 0o644)
  return { packageFile, statementFile, signatureFile, publicKeyFile, packageSha256, sidecarSha256 }
}

export function verifySignedSidecarPackage({
  packageFile,
  statementFile,
  signatureFile,
  publicKeyFile,
  extractDirectory,
  platform = process.platform,
  arch = process.arch,
}) {
  for (const file of [packageFile, statementFile, signatureFile, publicKeyFile]) {
    if (!path.isAbsolute(file)) throw new Error('signed package inputs must be absolute paths')
    requireRegularFile(file)
  }
  if (!path.isAbsolute(extractDirectory)) throw new Error('extract directory must be absolute')
  const statementBytes = readFileSync(statementFile)
  const signature = readFileSync(signatureFile)
  const publicKeyPem = readFileSync(publicKeyFile)
  if (!statementSignatureMatches(publicKeyPem, statementBytes, signature)) {
    throw new Error('Signed package statement signature did not verify')
  }
  let fields
  try {
    fields = JSON.parse(statementBytes.toString('utf8'))
  } catch {
    throw new Error('Signed package statement is not JSON')
  }
  if (fields.platform !== 'linux' || fields.arch !== 'x64' || fields.profile !== 'release' || fields.formalRelease !== false) {
    throw new Error('Signed package statement is not a non-formal linux x64 release sidecar')
  }
  if (fields.kind !== SIGNED_STATEMENT_KIND || fields.schema !== 1 || fields.signature !== 'detached-rsa-sha256') {
    throw new Error('Signed package statement kind is not recognized')
  }
  if (!COMMIT.test(fields.sourceCommit) || !HEX64.test(fields.packageSha256) || !HEX64.test(fields.sidecarSha256)) {
    throw new Error('Signed package statement identity is incomplete')
  }
  if (fields.sidecarInstallPath !== SIGNED_SIDECAR_INSTALL_PATH) {
    throw new Error('Signed package sidecar path is not the release sidecar')
  }
  const canonical = canonicalStatement(fields)
  if (statementBytes.toString('utf8') !== canonical) {
    throw new Error('Signed package statement is not in canonical form')
  }
  if (platform !== 'linux' || arch !== 'x64') {
    throw new Error(`This host cannot execute the signed linux x64 sidecar (${platform}-${arch})`)
  }
  const packageSha256 = hashReadonlyFile(packageFile).sha256
  if (packageSha256 !== fields.packageSha256) throw new Error('Signed package bytes do not match the statement')
  mkdirSync(extractDirectory, { recursive: true, mode: 0o700 })
  const extracted = spawnSync('tar', ['-xf', packageFile, '-C', extractDirectory, SIGNED_SIDECAR_INSTALL_PATH], { encoding: 'utf8' })
  if (extracted.status !== 0) throw new Error(`Cannot extract the signed sidecar: ${extracted.stderr || extracted.stdout}`)
  const sidecarPath = path.join(extractDirectory, SIGNED_SIDECAR_INSTALL_PATH)
  requireRegularFile(sidecarPath)
  const sidecarSha256 = hashReadonlyFile(sidecarPath).sha256
  if (sidecarSha256 !== fields.sidecarSha256) throw new Error('Extracted sidecar bytes do not match the statement')
  chmodSync(sidecarPath, 0o755)
  const identity = {
    tool: 'node:crypto',
    algorithm: 'RSA-SHA256',
    publicKeySha256: sha256Text(publicKeyPem),
    statementSha256: sha256Text(statementBytes),
    packageSha256,
    sidecarSha256,
    sourceCommit: fields.sourceCommit,
    platform: 'linux',
    arch: 'x64',
    profile: 'release',
    formalRelease: false,
    sidecarInstallPath: SIGNED_SIDECAR_INSTALL_PATH,
  }
  return { status: 'passed', sidecarPath, identity }
}

const usage = 'Usage: signed-package-autosave.mjs keygen --output=/abs | pack --sidecar=/abs --output=/abs --source-commit=<sha> --private-key=/abs --public-key=/abs | verify --package=/abs --statement=/abs --signature=/abs --public-key=/abs --extract=/abs'

function flag(args, key) {
  return args.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3)
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const [command, ...args] = process.argv.slice(2)
  try {
    if (command === 'keygen') {
      const output = flag(args, 'output')
      if (!output || !path.isAbsolute(output)) throw new Error(usage)
      mkdirSync(output, { recursive: true, mode: 0o700 })
      const keys = generateSigningKey()
      const privateKey = path.join(output, 'private.pem')
      writeFileSync(privateKey, keys.privateKey, { mode: 0o600 })
      chmodSync(privateKey, 0o600)
      writeFileSync(path.join(output, 'public.pem'), keys.publicKey)
      console.log(JSON.stringify({ publicKey: path.join(output, 'public.pem'), privateKey }))
    } else if (command === 'pack') {
      const sidecar = flag(args, 'sidecar')
      const output = flag(args, 'output')
      const sourceCommit = flag(args, 'source-commit')
      const privateKey = flag(args, 'private-key')
      const publicKey = flag(args, 'public-key')
      if ([sidecar, output, sourceCommit, privateKey, publicKey].some(value => !value) || [sidecar, output, privateKey, publicKey].some(value => !path.isAbsolute(value))) {
        throw new Error(usage)
      }
      const packed = packSignedSidecar({
        sidecarPath: sidecar,
        outputDirectory: output,
        sourceCommit,
        privateKeyPem: readFileSync(privateKey),
        publicKeyPem: readFileSync(publicKey, 'utf8'),
      })
      console.log(JSON.stringify(packed))
    } else if (command === 'verify') {
      const verified = verifySignedSidecarPackage({
        packageFile: flag(args, 'package'),
        statementFile: flag(args, 'statement'),
        signatureFile: flag(args, 'signature'),
        publicKeyFile: flag(args, 'public-key'),
        extractDirectory: flag(args, 'extract'),
      })
      console.log(JSON.stringify({ status: verified.status, identity: verified.identity, sidecarPath: verified.sidecarPath }))
    } else {
      throw new Error(usage)
    }
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
