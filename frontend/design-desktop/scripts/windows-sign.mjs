// Authenticode signing for a Windows package. The host provides the
// certificate through environment variables; without one the result is
// explicitly unsigned and nothing claims otherwise. Every signature this module
// reports was verified with `signtool verify /pa`.
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_TIMESTAMP_URL = 'http://timestamp.digicert.com'

/** Every executable that ships inside a packaged Windows tree. */
export function signableFiles(root) {
  const out = []
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile() && /\.(?:exe|dll|node)$/i.test(entry.name)) {
        out.push(full)
      }
    }
  }
  return out.sort()
}

/** The signing configuration only ever comes from host environment variables. */
export function signingConfiguration(env = process.env) {
  const pfxBase64 = env.WINDOWS_CERT_PFX_BASE64?.trim() ?? ''
  const thumbprint = env.WINDOWS_CERT_SHA1?.trim() ?? ''
  const timestampUrl = (env.WINDOWS_TIMESTAMP_URL?.trim() || DEFAULT_TIMESTAMP_URL)
  if (!/^https?:\/\/[^\s/]+\/?$/.test(timestampUrl)) {
    throw new Error('WINDOWS_TIMESTAMP_URL must be an http(s) timestamp authority URL')
  }
  if (!pfxBase64 && !thumbprint) {
    return { status: 'unsigned', reason: 'no_certificate', timestampUrl }
  }
  if (pfxBase64 && thumbprint) {
    throw new Error('Provide either WINDOWS_CERT_PFX_BASE64 or WINDOWS_CERT_SHA1, not both')
  }
  if (pfxBase64 && !env.WINDOWS_CERT_PASSWORD) {
    throw new Error('WINDOWS_CERT_PFX_BASE64 requires WINDOWS_CERT_PASSWORD')
  }
  return thumbprint
    ? { status: 'certificate', selector: { kind: 'sha1', value: thumbprint }, timestampUrl }
    : { status: 'certificate', selector: { kind: 'pfx', pfx: Buffer.from(pfxBase64, 'base64') }, timestampUrl }
}

export function findSigntool({ env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new Error('Authenticode signing requires Windows')
  const explicit = env.SIGNTOOL?.trim()
  if (explicit) {
    if (!path.isAbsolute(explicit) || !existsSync(explicit)) throw new Error('SIGNTOOL must name an existing absolute signtool executable')
    return explicit
  }
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean)
  for (const base of roots) {
    const kits = path.join(base, 'Windows Kits', '10', 'bin')
    if (!existsSync(kits)) continue
    const versions = readdirSync(kits).filter(name => /^\d+\.\d+\.\d+\.\d+$/.test(name)).sort().reverse()
    for (const version of versions) {
      for (const host of ['x64', 'x86']) {
        const candidate = path.join(kits, version, host, 'signtool.exe')
        if (existsSync(candidate)) return candidate
      }
    }
  }
  throw new Error('signtool.exe is unavailable; install the Windows SDK or set SIGNTOOL')
}

function digest(file) {
  const hash = createHash('sha256')
  return new Promise((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * Sign and verify every executable below `root`.
 * `run` is injectable so tests can drive a mock signtool; the default spawns the
 * real tool. Any non-zero exit is a hard error: a partial signature is a failed
 * release, not an unsigned one.
 */
export async function signWindowsPackage({
  root,
  env = process.env,
  platform = process.platform,
  run = (command, args) => spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 600000 }),
  writeReport = true,
  reportPath,
  requireSigned = false,
  findTool = findSigntool,
}) {
  if (!root || !existsSync(root) || !statSync(root).isDirectory()) throw new Error('A packaged Windows directory is required')
  const configuration = signingConfiguration(env)
  const files = signableFiles(root)
  if (files.length === 0) throw new Error('The package contains no executables to sign')
  const relative = files.map(file => path.relative(root, file).split(path.sep).join('/'))
  const report = {
    schema: 1,
    status: configuration.status === 'certificate' ? 'signed' : 'unsigned',
    reason: configuration.status === 'certificate' ? undefined : configuration.reason,
    timestampUrl: configuration.status === 'certificate' ? configuration.timestampUrl : undefined,
    executables: relative.length,
  }
  if (configuration.status !== 'certificate') {
    if (requireSigned) throw new Error('A signature is required but no Authenticode certificate was provided')
    if (writeReport) {
      await writeFile(reportPath ?? path.join(path.dirname(path.resolve(root)), 'sign-report.json'),
        `${JSON.stringify({ ...report, files: relative }, null, 2)}\n`)
    }
    return { ...report, files: relative }
  }

  const tool = findTool({ env, platform })
  const directory = await mkdtemp(path.join(tmpdir(), 'futureox-sign-'))
  try {
    const select = configuration.selector.kind === 'pfx'
      ? ['/f', path.join(directory, 'certificate.pfx'), '/p', env.WINDOWS_CERT_PASSWORD]
      : ['/sha1', configuration.selector.value]
    if (configuration.selector.kind === 'pfx') {
      await writeFile(path.join(directory, 'certificate.pfx'), configuration.selector.pfx, { mode: 0o600 })
    }
    for (const [index, file] of files.entries()) {
      const signed = run(tool, ['sign', '/fd', 'sha256', '/td', 'sha256', '/tr', configuration.timestampUrl, ...select, file])
      if (signed.error) throw new Error(`Unable to run signtool: ${signed.error.message}`)
      if (signed.status !== 0) throw new Error(`signtool sign failed for ${relative[index]} (exit ${signed.status ?? signed.signal})`)
      const verified = run(tool, ['verify', '/pa', '/all', file])
      if (verified.error) throw new Error(`Unable to run signtool verify: ${verified.error.message}`)
      if (verified.status !== 0) throw new Error(`signtool verify rejected ${relative[index]} (exit ${verified.status ?? verified.signal})`)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
  const verified = {
    ...report,
    tool: 'signtool',
    verified: files.length,
    digests: Object.fromEntries(await Promise.all(relative.map(async (name, index) => [name, await digest(files[index])]))),
  }
  if (writeReport) {
    await writeFile(reportPath ?? path.join(path.dirname(path.resolve(root)), 'sign-report.json'),
      `${JSON.stringify({ ...verified, files: relative }, null, 2)}\n`)
  }
  return verified
}

function parseArgs(argv) {
  const options = {}
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match) options[match[1]] = match[2] ?? true
  }
  return options
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const options = parseArgs(process.argv.slice(2))
  try {
    const result = await signWindowsPackage({
      root: options.root,
      requireSigned: options['require-signed'] === true,
      ...(options.report ? { reportPath: options.report } : {}),
    })
    console.log(JSON.stringify({ status: result.status, reason: result.reason, executables: result.executables, verified: result.verified ?? 0 }, null, 2))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exitCode = 1
  }
}

// Kept for callers that want to record the observation without the report file.
export function writeSigningObservation(file, observation) {
  writeFileSync(file, `${JSON.stringify(observation, null, 2)}\n`)
}