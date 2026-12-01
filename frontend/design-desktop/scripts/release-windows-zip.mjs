// Stage the published portable Windows distribution, without launching it.
import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, cp, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { hashPackageIdentity, hashReadonlyFile, verifyPublishedInstallerFile } from './release-package-resources.mjs'
import { assertProductName, bundleLaunchContract, readAsarFile, readAsarJson } from './release-deb-install.mjs'

export function portableWindowsBundleRoot(names, types) {
  if (types.length !== names.length || types.some(line => !/^[-d]/.test(line))) {
    throw new Error('Portable ZIP must contain regular files and directories')
  }
  const roots = new Set()
  const paths = new Set()
  for (const entry of names) {
    const name = entry.replace(/\/$/, '')
    const components = name.split('/')
    if (components.some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part) || /[. ]$/.test(part))) {
      throw new Error('Invalid portable ZIP entry name')
    }
    const folded = name.toLowerCase()
    if (paths.has(folded)) throw new Error('Duplicate portable ZIP entry')
    paths.add(folded)
    roots.add(components[0])
  }
  if (roots.size !== 1) throw new Error('Portable ZIP must have one distribution directory')
  return [...roots][0]
}

export async function stageWindowsZip(zip, output, verification, arch = process.arch) {
  const triple = 'win32-' + arch
  const manifest = verification.packages?.[triple]
  const { sha256 } = verifyPublishedInstallerFile(zip, verification, triple)
  const prefix = await mkdtemp(path.join(output, 'zip-install-'))
  const source = path.join(prefix, 'release.zip')
  const destination = path.join(prefix, 'payload')
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
  const extract = args => {
    const result = spawnSync(tar, args, { encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024 })
    if (result.status !== 0) throw new Error('Unable to inspect or extract the verified portable ZIP: ' + (result.error?.message || result.stderr || 'system tar failed').slice(0, 320))
    return result.stdout
  }
  try {
    await copyFile(zip, source, constants.COPYFILE_EXCL)
    if (hashReadonlyFile(source).sha256 !== sha256) throw new Error('Private copy differs from the verified portable ZIP')
    const names = extract(['-tf', source]).trimEnd().split(/\r?\n/)
    const types = extract(['-tvf', source]).trimEnd().split(/\r?\n/)
    const root = portableWindowsBundleRoot(names, types)
    const directory = path.join(destination, root)
    const resources = path.join(directory, 'resources')
    const executable = path.join(directory, 'futureox-desgin.exe')
    if (!names.includes(root + '/futureox-desgin.exe') || !names.includes(root + '/resources/app.asar')) {
      throw new Error('Windows executable or application archive is absent from the portable ZIP')
    }
    await mkdir(destination, { mode: 0o700 })
    extract(['-xf', source, '-C', destination])
    if (!(await lstat(executable)).isFile()) throw new Error('Missing installed Windows executable')
    const archive = path.join(resources, 'app.asar')
    const sidecar = 'sidecar/futureox-design-desktop-backend.exe'
    if (hashReadonlyFile(archive).sha256 !== manifest.appAsarSha256 ||
        hashReadonlyFile(path.join(resources, sidecar)).sha256 !== manifest.nativeSha256?.[sidecar]) {
      throw new Error('Extracted Windows runtime differs from the release verification')
    }
    const pkg = readAsarJson(archive, 'package.json')
    const productName = assertProductName(pkg.productName || pkg.name)
    const contract = bundleLaunchContract(readAsarFile(archive, pkg.main))
    const tree = hashPackageIdentity(directory)
    return { directory, resources, executable, tree, productName, contract, zipSha256: sha256, entries: names.length }
  } catch (error) {
    await rm(prefix, { recursive: true, force: true })
    throw error
  } finally {
    await rm(source, { force: true })
  }
}

export async function stageWindowsSidecarCandidate(published, replacement, output) {
  if (!path.isAbsolute(replacement) || !(await lstat(replacement)).isFile()) throw new Error('Expected an absolute candidate sidecar file')
  const parent = await mkdtemp(path.join(output, 'sidecar-candidate-'))
  const directory = path.join(parent, path.basename(published.directory))
  await cp(published.directory, directory, { recursive: true, verbatimSymlinks: true })
  if (hashPackageIdentity(directory).sha256 !== published.tree.sha256) throw new Error('Candidate starting tree differs from the published tree')
  const resources = path.join(directory, 'resources')
  const binary = path.join(resources, 'sidecar', 'futureox-design-desktop-backend.exe')
  const publishedSidecarSha256 = hashReadonlyFile(binary).sha256
  const candidateSidecarSha256 = hashReadonlyFile(replacement).sha256
  if (publishedSidecarSha256 === candidateSidecarSha256) throw new Error('Candidate sidecar is identical to the release')
  await copyFile(replacement, binary)
  if (hashReadonlyFile(binary).sha256 !== candidateSidecarSha256) throw new Error('Candidate sidecar copy failed verification')
  const tree = hashPackageIdentity(directory)
  return { ...published, directory, resources, executable: path.join(directory, path.basename(published.executable)), tree,
    candidate: { publishedZipSha256: published.zipSha256, publishedTreeSha256: published.tree.sha256,
      publishedSidecarSha256, candidateSidecarSha256, candidateTreeSha256: tree.sha256 } }
}
