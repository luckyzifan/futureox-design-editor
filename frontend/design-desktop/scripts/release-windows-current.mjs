// Produce the Windows portable ZIP and its release verification record from a
// package that was just built out of the current checkout. The digests below are
// computed from the artifact on this machine; nothing is downloaded and no
// previously published hash is trusted. Fail closed on any inconsistency.
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const desktopName = 'futureox-design.exe'

export function parseArgs(argv) {
  const options = {}
  for (const arg of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(arg)
    if (match) options[match[1]] = match[2]
  }
  return options
}

export function systemTar() {
  return process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : '/usr/bin/tar'
}

function zip(tar, archive, parent, name) {
  const result = spawnSync(tar, ['--format=zip', '-c', '-f', archive, '-C', parent, name], {
    encoding: 'utf8',
    timeout: 300000,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error) throw new Error(`Unable to create the portable ZIP: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`Unable to create the portable ZIP: ${(result.stderr || 'tar failed').slice(0, 320)}`)
}

function sha256File(file) {
  const hash = createHash('sha256')
  return new Promise((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function nativeFiles(directory) {
  const out = {}
  const stack = [directory]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
        continue
      }
      if (!entry.isFile()) throw new Error(`Unexpected packaged entry: ${full}`)
      if (!/\.(?:exe|dll|node)$/i.test(entry.name)) continue
      out[path.relative(directory, full).split(path.sep).join('/')] = full
    }
  }
  return out
}

export async function buildWindowsReleaseRecord({
  packageDir,
  outDir,
  version,
  profile,
  manifestPath = path.join(desktop, 'dist', 'build-manifest.json'),
  tar = systemTar(),
  platform = process.platform,
  arch = process.arch,
}) {
  // x64 remains the only verified release host; arm64 is accepted for the build
  // chain but has not been accepted on hardware. Any other architecture is an
  // explicit refusal, not a silent fallback.
  if (platform !== 'win32' || !['x64', 'arm64'].includes(arch)) {
    throw new Error(`The Windows release artifact requires win32/x64 or win32/arm64 (this host is ${platform}/${arch})`)
  }
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(version ?? '')) throw new Error('A release version such as 0.1.0 is required')
  if (profile !== 'release') throw new Error('A current-source Windows release artifact requires the release profile')
  if (!existsSync(manifestPath)) throw new Error(`Missing desktop build manifest at ${manifestPath}; build before releasing`)
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (manifest.profile !== profile) throw new Error(`Desktop build manifest records profile "${manifest.profile}", not "${profile}"`)
  if (manifest.platform !== platform || manifest.arch !== arch) throw new Error('Desktop build manifest targets another platform')
  if (manifest.crt !== undefined && manifest.crt !== 'static-msvc') {
    throw new Error(`Desktop build manifest records crt "${manifest.crt}", expected "static-msvc"`)
  }
  const rustTarget = typeof manifest.rustTarget === 'string'
    ? manifest.rustTarget
    : (arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc')
  const crt = typeof manifest.crt === 'string' ? manifest.crt : 'static-msvc'

  const resolved = path.resolve(packageDir)
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) throw new Error(`Missing packaged application directory: ${resolved}`)
  const directoryName = path.basename(resolved)
  const triple = `win32-${arch}`
  if (!new RegExp(`^futureox-design(?: [A-Za-z]+)?-${triple}$`).test(directoryName)) {
    throw new Error(`Packaged directory must be a Windows ${arch} distribution, found ${directoryName}`)
  }
  const executable = path.join(resolved, desktopName)
  const archive = path.join(resolved, 'resources', 'app.asar')
  const sidecar = path.join(resolved, 'resources', 'sidecar', 'futureox-design-desktop-backend.exe')
  for (const file of [executable, archive, sidecar]) {
    if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`Packaged tree is missing ${path.relative(resolved, file)}`)
  }

  await mkdir(outDir, { recursive: true })
  const archiveName = `futureox-design-${version}-windows-${arch}.zip`
  const archivePath = path.join(outDir, archiveName)
  await rm(archivePath, { force: true })
  zip(tar, archivePath, path.dirname(resolved), directoryName)
  if (!existsSync(archivePath)) throw new Error('The portable ZIP was not written')

  const nativeSha256 = {}
  for (const [relative, full] of Object.entries(nativeFiles(path.join(resolved, 'resources')))) {
    nativeSha256[relative] = await sha256File(full)
  }
  const record = {
    schema: 1,
    version,
    build: { profile, platform, arch, rustTarget, crt, source: 'current_checkout' },
    packages: {
      [triple]: {
        file: archiveName,
        sha256: await sha256File(archivePath),
        appAsarSha256: await sha256File(archive),
        nativeSha256,
      },
    },
  }
  const verificationPath = path.join(outDir, 'release-verification.json')
  await writeFile(verificationPath, `${JSON.stringify(record, null, 2)}\n`)
  await writeFile(
    path.join(outDir, 'SHA256SUMS.txt'),
    `${record.packages[triple].sha256}  ${archiveName}\n${await sha256File(verificationPath)}  release-verification.json\n`,
  )
  return { archivePath, verificationPath, record, triple }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const options = parseArgs(process.argv.slice(2))
  try {
    const result = await buildWindowsReleaseRecord({
      packageDir: options['package-dir'],
      outDir: options['out-dir'],
      version: options.version,
      profile: options.profile ?? 'release',
      ...(options.arch ? { arch: options.arch } : {}),
      ...(options.manifest ? { manifestPath: options.manifest } : {}),
    })
    console.log(JSON.stringify({
      archive: result.archivePath,
      verification: result.verificationPath,
      zipSha256: result.record.packages['win32-x64'].sha256,
      appAsarSha256: result.record.packages['win32-x64'].appAsarSha256,
    }, null, 2))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exitCode = 1
  }
}