#!/usr/bin/env node
// Deterministic, zero-external-dependency release-bundle component & notice
// manifest generator for Issue #88.
//
// Scans an actual packaged Electron release directory (--release-dir=<path>)
// and/or repository lockfiles, Cargo metadata, vendored code, fonts, and icons.
// Strictly separates distribution/bundled artifacts from development-only
// dependencies, verifies SHA-256 digests and license notice coverage against
// THIRD_PARTY_NOTICES.md, and fails closed on unmapped files, leaked dev
// dependencies, missing notices, or hash mismatches.
//
// Historical counts are never substituted for live measurements, and a
// repository-input scan is never presented as a signed OS release clearance.

import { projectTerms } from './lib/project-license.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainScript } from './lib/invoked.mjs'

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const SHIPPED_RUST_CRATES = [
  'futureox-design-desktop-backend',
  'futureox-design-gpu',
  'futureox-design-kernel',
  'futureox-design-agent',
  'design-display-probe',
]

function projectAttribution(root) {
  const file = path.join(root, 'LICENSE')
  if (!existsSync(file)) return null
  const terms = projectTerms(sha256File(file).sha256)
  const notices = []
  for (const name of terms.paths) {
    const full = path.join(root, name)
    if (!existsSync(full)) return null
    const { sha256, bytes } = sha256File(full)
    notices.push({ path: name, exists: true, sha256, bytes })
  }
  return { license: terms.license, notices }
}

const LICENSE_FILE_RE = /^(license|licence|copying|notice|unlicense|copyright)(\b|[._-]|$)/i
const WITHHELD_PUBLIC_PATHS = new Set([
  'fidelity',
  'figma-blur-verify.html',
  'canvas-chrome-verify.html',
  'sdf-shadow-verify.html',
])
const DEV_LEAK_PACKAGE_NAMES = new Set([
  'vite',
  'vitest',
  'typescript',
  'postcss',
  'jsdom',
  'lightningcss',
  '@playwright/test',
  'playwright',
  '@electron/packager',
  'amaro',
  'esbuild',
  'rollup',
])

function toPosix(value) {
  return value.split(path.sep).join('/')
}

export function sha256Buffer(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function sha256File(filePath) {
  const fd = openSync(filePath, 'r')
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new Error(`Not a regular file: ${filePath}`)
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(1024 * 1024)
    let offset = 0
    while (offset < info.size) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, info.size - offset), offset)
      if (read <= 0) throw new Error(`Short read: ${filePath}`)
      hash.update(buffer.subarray(0, read))
      offset += read
    }
    return { sha256: hash.digest('hex'), bytes: info.size }
  } finally {
    closeSync(fd)
  }
}

function walkRegularFiles(directory, { allowFrameworkSymlinks = false } = {}) {
  if (!existsSync(directory)) return { files: [], symlinks: [] }
  const files = []
  const symlinks = []
  const stack = [directory]
  while (stack.length > 0) {
    const current = stack.pop()
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      const rel = toPosix(path.relative(directory, full))
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) {
        const insideFramework = allowFrameworkSymlinks && /(?:^|\/)[^/]+\.framework\//.test(rel)
        symlinks.push({ path: rel, insideFramework })
        continue
      }
      if (stat.isDirectory()) {
        stack.push(full)
      } else if (stat.isFile()) {
        files.push(full)
      }
    }
  }
  files.sort((a, b) => toPosix(a).localeCompare(toPosix(b)))
  symlinks.sort((a, b) => a.path.localeCompare(b.path))
  return { files, symlinks }
}

/** Parse trailing-comma JSONC (such as Bun's `bun.lock`) without external deps. */
export function parseJsonLoose(text) {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      continue
    }
    out += ch
  }
  return JSON.parse(out.replace(/,\s*([}\]])/g, '$1'))
}

/** Zero-dep ASAR archive reader (Chromium Pickle header + JSON file table). */
export function readAsarArchive(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null
  const headerPickleSize = buffer.readUInt32LE(4)
  if (headerPickleSize < 8 || 8 + headerPickleSize > buffer.length) return null
  const headerPickle = buffer.subarray(8, 8 + headerPickleSize)
  const jsonLength = headerPickle.readInt32LE(4)
  if (jsonLength < 2 || 8 + jsonLength > headerPickle.length) return null
  let header
  try {
    header = JSON.parse(headerPickle.subarray(8, 8 + jsonLength).toString('utf8'))
  } catch {
    return null
  }
  const dataStart = 8 + headerPickleSize
  const entries = []
  function visit(node, prefix) {
    for (const [name, info] of Object.entries(node?.files ?? {})) {
      const relative = prefix ? `${prefix}/${name}` : name
      if (info && typeof info === 'object' && info.files) {
        visit(info, relative)
      } else if (info?.unpacked) {
        entries.push({ path: relative, unpacked: true, sha256: null, bytes: null, invalid: false })
      } else {
        const size = Number(info?.size)
        const offset = Number(info?.offset)
        const start = dataStart + offset
        const invalid =
          !Number.isSafeInteger(size) ||
          !Number.isSafeInteger(offset) ||
          size < 0 ||
          offset < 0 ||
          start + size > buffer.length
        entries.push({
          path: relative,
          unpacked: false,
          sha256: invalid ? null : sha256Buffer(buffer.subarray(start, start + size)),
          bytes: invalid ? null : size,
          offset: invalid ? null : offset,
          invalid,
        })
      }
    }
  }
  visit(header, '')
  entries.sort((a, b) => a.path.localeCompare(b.path))
  return {
    entries,
    read(entryPath) {
      const entry = entries.find(item => item.path === entryPath)
      if (!entry || entry.unpacked || entry.invalid || entry.offset == null) return null
      return buffer.subarray(dataStart + entry.offset, dataStart + entry.offset + entry.bytes)
    },
  }
}

/** Build an ASAR buffer from `{ path, bytes }` entries (useful for testing). */
export function buildAsarArchive(files) {
  const header = { files: {} }
  let cursor = 0
  for (const file of files) {
    const parts = file.path.split('/')
    let node = header
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} }
      node = node.files[part]
    }
    node.files[parts[parts.length - 1]] = { offset: String(cursor), size: file.bytes.length }
    cursor += file.bytes.length
  }
  const json = Buffer.from(JSON.stringify(header))
  const payload = 4 + json.length + ((4 - ((4 + json.length) % 4)) % 4)
  const headerPickle = Buffer.alloc(4 + payload)
  headerPickle.writeUInt32LE(payload, 0)
  headerPickle.writeInt32LE(json.length, 4)
  json.copy(headerPickle, 8)
  const sizePickle = Buffer.alloc(8)
  sizePickle.writeUInt32LE(4, 0)
  sizePickle.writeUInt32LE(headerPickle.length, 4)
  return Buffer.concat([sizePickle, headerPickle, ...files.map(file => file.bytes)])
}

/** Parse `Cargo.lock` entries including dependency edges (zero external deps). */
export function parseCargoLock(text) {
  const packages = []
  const blocks = text.split(/^\[\[package\]\]\s*$/m).slice(1)
  for (const block of blocks) {
    const name = block.match(/^name\s*=\s*"([^"]+)"/m)?.[1]
    const version = block.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
    if (!name || !version) continue
    const source = block.match(/^source\s*=\s*"([^"]+)"/m)?.[1] ?? 'path'
    const checksum = block.match(/^checksum\s*=\s*"([^"]+)"/m)?.[1] ?? null
    const depsBlock = block.match(/^dependencies\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? ''
    const dependencies = [...depsBlock.matchAll(/"([^"]+)"/g)].map(match => match[1])
    packages.push({
      id: `${name}@${version}`,
      name,
      version,
      source,
      checksum,
      dependencies,
    })
  }
  packages.sort((a, b) => a.id.localeCompare(b.id))
  return packages
}

function parseCargoDepSpec(spec) {
  const parts = spec.trim().split(/\s+/)
  return { name: parts[0], version: parts[1] ?? null }
}

function reachableCargoLockIds(packages, seedCrateNames) {
  const byName = new Map()
  const byId = new Map()
  for (const pkg of packages) {
    byId.set(pkg.id, pkg)
    const list = byName.get(pkg.name) ?? []
    list.push(pkg)
    byName.set(pkg.name, list)
  }
  const seeds = []
  for (const name of seedCrateNames) {
    const matches = byName.get(name) ?? []
    for (const item of matches) seeds.push(item.id)
  }
  const visited = new Set()
  const queue = [...seeds]
  while (queue.length > 0) {
    const id = queue.pop()
    if (!id || visited.has(id)) continue
    visited.add(id)
    const pkg = byId.get(id)
    if (!pkg) continue
    for (const rawDep of pkg.dependencies) {
      const dep = parseCargoDepSpec(rawDep)
      if (dep.version) {
        const exact = `${dep.name}@${dep.version}`
        if (byId.has(exact)) queue.push(exact)
      } else {
        for (const candidate of byName.get(dep.name) ?? []) queue.push(candidate.id)
      }
    }
  }
  return visited
}

function parseCargoTreeLine(line) {
  let text = line.trim()
  if (!text || text.startsWith('error:')) return null
  const tab = text.indexOf('\t')
  let spec = tab === -1 ? text : text.slice(0, tab)
  let license = tab === -1 ? '' : text.slice(tab + 1).trim()
  if (license.endsWith(' (*)')) license = license.slice(0, -4).trim()
  if (spec.endsWith(' (*)')) spec = spec.slice(0, -4)
  if (spec.endsWith(' (proc-macro)')) spec = spec.slice(0, -' (proc-macro)'.length)
  const pathAt = spec.match(/^(.*) \(((?:\/|[a-zA-Z]:[\\/]|\\\\).*)\)$/)
  if (pathAt) spec = pathAt[1]
  const versionAt = spec.lastIndexOf(' v')
  if (versionAt <= 0) return null
  const name = spec.slice(0, versionAt)
  const version = spec.slice(versionAt + 2)
  return { id: `${name}@${version}`, name, version, license: license || null }
}

function queryCargoTreeNormal(repoRoot, seedCrates) {
  const manifestPath = path.join(repoRoot, 'design-studio/Cargo.toml')
  if (!existsSync(manifestPath)) return { ok: false, reason: 'missing_cargo_toml', crates: new Map() }
  const args = [
    'tree',
    '--locked',
    '--offline',
    '--manifest-path',
    manifestPath,
    ...seedCrates.flatMap(name => ['-p', name]),
    '--edges',
    'normal',
    '--prefix',
    'none',
    '--format',
    '{p}\t{l}',
  ]
  const res = spawnSync('cargo', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (res.status !== 0) {
    return { ok: false, reason: (res.stderr || res.stdout || 'cargo_tree_unavailable').trim(), crates: new Map() }
  }
  const crates = new Map()
  for (const line of res.stdout.split('\n')) {
    const parsed = parseCargoTreeLine(line)
    if (parsed) crates.set(parsed.id, parsed)
  }
  return { ok: true, reason: null, crates }
}

function readNoticesDocument(repoRoot, noticesFile) {
  const resolved = path.resolve(repoRoot, noticesFile)
  const rel = toPosix(path.relative(repoRoot, resolved))
  if (!existsSync(resolved)) {
    return {
      path: rel,
      present: false,
      sha256: null,
      bytes: 0,
      headings: [],
      referencedPaths: [],
      lowerText: '',
    }
  }
  const raw = readFileSync(resolved, 'utf8')
  const { sha256, bytes } = sha256File(resolved)
  const headings = [...raw.matchAll(/^#{1,6}\s+(.+)$/gm)].map(match => match[1].trim())
  const referencedPaths = [...new Set(
    [...raw.matchAll(/`([^`\n]+)`/g)]
      .map(match => match[1].trim())
      .filter(token => token.includes('/') || /\.(txt|md|json|html|ttf|otf)$/i.test(token)),
  )].sort()
  return {
    path: rel,
    present: true,
    sha256,
    bytes,
    headings,
    referencedPaths,
    lowerText: raw.toLowerCase(),
  }
}

function isMentionedInNotices(noticesDoc, terms) {
  if (!noticesDoc.present) return false
  return terms.some(term => typeof term === 'string' && term.trim().length > 0 && noticesDoc.lowerText.includes(term.trim().toLowerCase()))
}

function collectLicenseFilesInDir(repoRoot, dirPath) {
  if (!existsSync(dirPath)) return []
  const out = []
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory() && /^(licenses|licences)$/i.test(entry.name)) {
      for (const child of readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!child.isFile() || child.name.startsWith('.')) continue
        const childFull = path.join(full, child.name)
        const digest = sha256File(childFull)
        out.push({ path: toPosix(path.relative(repoRoot, childFull)), sha256: digest.sha256, bytes: digest.bytes, exists: true })
      }
      continue
    }
    if (entry.isFile() && LICENSE_FILE_RE.test(entry.name)) {
      const digest = sha256File(full)
      out.push({ path: toPosix(path.relative(repoRoot, full)), sha256: digest.sha256, bytes: digest.bytes, exists: true })
    }
  }
  return out
}

function lockClosure(lock, rootNames, includeOptional = false) {
  const seen = new Set()
  const queue = [...rootNames]
  while (queue.length > 0) {
    const name = queue.pop()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const meta = lock?.packages?.[name]?.[2] ?? {}
    for (const dep of Object.keys(meta.dependencies ?? {})) queue.push(dep)
    if (includeOptional) {
      for (const dep of Object.keys(meta.optionalDependencies ?? {})) queue.push(dep)
    }
  }
  return seen
}

function lockPackageIdentity(lock, name) {
  const entry = lock?.packages?.[name]
  if (!Array.isArray(entry)) return null
  const spec = String(entry[0] ?? '')
  const at = spec.lastIndexOf('@')
  return {
    version: at > 0 ? spec.slice(at + 1) : null,
    tarball: entry[1] || null,
    integrity: typeof entry[3] === 'string' ? entry[3] : null,
  }
}

function scanJavaScriptComponents(repoRoot, noticesDoc, failures) {
  const clientPkgPath = path.join(repoRoot, 'frontend/design-client/package.json')
  const desktopPkgPath = path.join(repoRoot, 'frontend/design-desktop/package.json')
  const mcpPkgPath = path.join(repoRoot, 'frontend/design-mcp/package.json')
  const clientLockPath = path.join(repoRoot, 'frontend/design-client/bun.lock')
  const desktopLockPath = path.join(repoRoot, 'frontend/design-desktop/bun.lock')
  const inventoryPath = path.join(repoRoot, 'frontend/design-client/public/licenses/inventory.json')

  const clientPkg = existsSync(clientPkgPath) ? JSON.parse(readFileSync(clientPkgPath, 'utf8')) : { dependencies: {}, devDependencies: {} }
  const desktopPkg = existsSync(desktopPkgPath) ? JSON.parse(readFileSync(desktopPkgPath, 'utf8')) : { dependencies: {}, devDependencies: {} }
  const mcpPkg = existsSync(mcpPkgPath) ? JSON.parse(readFileSync(mcpPkgPath, 'utf8')) : { dependencies: {}, devDependencies: {} }
  const clientLock = existsSync(clientLockPath) ? parseJsonLoose(readFileSync(clientLockPath, 'utf8')) : { packages: {} }
  const desktopLock = existsSync(desktopLockPath) ? parseJsonLoose(readFileSync(desktopLockPath, 'utf8')) : { packages: {} }

  const runtimeRoots = [
    ...Object.keys(clientPkg.dependencies ?? {}),
    ...Object.keys(desktopPkg.dependencies ?? {}),
    ...Object.keys(mcpPkg.dependencies ?? {}),
  ]
  const runtimeClosure = new Set([
    ...lockClosure(clientLock, Object.keys(clientPkg.dependencies ?? {}), false),
    ...lockClosure(desktopLock, Object.keys(desktopPkg.dependencies ?? {}), false),
    ...Object.keys(mcpPkg.dependencies ?? {}),
  ])
  for (const name of runtimeRoots) runtimeClosure.add(name)

  const devRoots = new Set([
    ...Object.keys(clientPkg.devDependencies ?? {}),
    ...Object.keys(desktopPkg.devDependencies ?? {}),
    ...Object.keys(mcpPkg.devDependencies ?? {}),
  ])
  const devClosure = new Set([
    ...lockClosure(clientLock, Object.keys(clientPkg.devDependencies ?? {}), true),
    ...lockClosure(desktopLock, Object.keys(desktopPkg.devDependencies ?? {}), true),
    ...devRoots,
  ])

  const inventory = existsSync(inventoryPath)
    ? JSON.parse(readFileSync(inventoryPath, 'utf8'))
    : { packages: [], referenceImplementations: [] }
  const inventoryByPkg = new Map((inventory.packages ?? []).map(item => [item.package, item]))

  const distributed = [...runtimeClosure].sort().map(name => {
    const locked = lockPackageIdentity(clientLock, name) ?? lockPackageIdentity(desktopLock, name)
    const inv = inventoryByPkg.get(name)
    const version = locked?.version ?? inv?.version ?? clientPkg.dependencies?.[name] ?? desktopPkg.dependencies?.[name] ?? null
    const license = inv?.license ?? null
    const noticeRel = inv?.file ? `frontend/design-client/public/licenses/${inv.file}` : null
    const noticeFull = noticeRel ? path.join(repoRoot, noticeRel) : null
    const noticeExists = Boolean(noticeFull && existsSync(noticeFull))
    const noticeDigest = noticeExists ? sha256File(noticeFull) : null
    const hashMatches = Boolean(noticeDigest && inv?.sha256 && noticeDigest.sha256 === inv.sha256)
    const mentionedInThirdPartyNotices = isMentionedInNotices(noticesDoc, [name, inv?.file ? `licenses/${inv.file}` : ''])

    let status = 'mapped'
    if (!noticeRel || !noticeExists) {
      status = 'missing_notice'
      failures.push({ kind: 'javascript_runtime', id: name, reason: 'missing_notice_file', detail: noticeRel ?? 'not_listed_in_inventory' })
    } else if (!hashMatches) {
      status = 'hash_mismatch'
      failures.push({ kind: 'javascript_runtime', id: name, reason: 'notice_hash_mismatch', expected: inv?.sha256 ?? null, actual: noticeDigest?.sha256 ?? null })
    } else if (!license) {
      status = 'unmapped'
      failures.push({ kind: 'javascript_runtime', id: name, reason: 'missing_license_metadata' })
    } else if (!mentionedInThirdPartyNotices) {
      status = 'unmapped'
      failures.push({ kind: 'javascript_runtime', id: name, reason: 'missing_from_third_party_notices' })
    }

    return {
      category: 'javascript_runtime',
      distribution: true,
      id: version ? `${name}@${version}` : name,
      name,
      version,
      source: inv?.source ?? locked?.tarball ?? 'frontend/design-client/bun.lock',
      integrity: locked?.integrity ?? null,
      license,
      noticeFiles: noticeRel
        ? [{ path: noticeRel, exists: noticeExists, sha256: noticeDigest?.sha256 ?? null, recordedSha256: inv?.sha256 ?? null, hashMatches }]
        : [],
      mentionedInThirdPartyNotices,
      status,
    }
  })

  const referenceImplementations = (inventory.referenceImplementations ?? [])
    .slice()
    .sort((a, b) => String(a.project).localeCompare(String(b.project)))
    .map(item => {
      const noticeRel = `frontend/design-client/public/licenses/${item.file}`
      const noticeFull = path.join(repoRoot, noticeRel)
      const noticeExists = existsSync(noticeFull)
      const noticeDigest = noticeExists ? sha256File(noticeFull) : null
      const hashMatches = Boolean(noticeDigest && item.sha256 && noticeDigest.sha256 === item.sha256)
      const mentionedInThirdPartyNotices = isMentionedInNotices(noticesDoc, [item.project, item.file])
      let status = 'mapped'
      if (!noticeExists) {
        status = 'missing_notice'
        failures.push({ kind: 'reference_implementation', id: item.project, reason: 'missing_notice_file', detail: noticeRel })
      } else if (!hashMatches) {
        status = 'hash_mismatch'
        failures.push({ kind: 'reference_implementation', id: item.project, reason: 'notice_hash_mismatch', expected: item.sha256, actual: noticeDigest.sha256 })
      } else if (!mentionedInThirdPartyNotices) {
        status = 'unmapped'
        failures.push({ kind: 'reference_implementation', id: item.project, reason: 'missing_from_third_party_notices' })
      }
      return {
        category: 'reference_implementation',
        distribution: true,
        id: `${item.project}@${item.commit}`,
        name: item.project,
        version: item.commit,
        source: item.source,
        license: item.license,
        noticeFiles: [{ path: noticeRel, exists: noticeExists, sha256: noticeDigest?.sha256 ?? null, recordedSha256: item.sha256 ?? null, hashMatches }],
        mentionedInThirdPartyNotices,
        status,
      }
    })

  const developmentOnly = [...devClosure]
    .filter(name => !runtimeClosure.has(name))
    .sort()
    .map(name => {
      const locked = lockPackageIdentity(clientLock, name) ?? lockPackageIdentity(desktopLock, name)
      return {
        name,
        version: locked?.version ?? clientPkg.devDependencies?.[name] ?? desktopPkg.devDependencies?.[name] ?? mcpPkg.devDependencies?.[name] ?? null,
        distribution: false,
        role: name === 'electron' ? 'dev_downloader_runtime_bundled_separately' : 'development_only',
      }
    })

  return {
    distributed,
    referenceImplementations,
    developmentOnly,
    declaredElectronVersion: desktopPkg.devDependencies?.electron ?? null,
  }
}

function scanRustAndVendorComponents(repoRoot, noticesDoc, { useCargoTree = true } = {}, failures) {
  const lockPath = path.join(repoRoot, 'design-studio/Cargo.lock')
  const cargoTomlPath = path.join(repoRoot, 'design-studio/Cargo.toml')
  const lockPackages = existsSync(lockPath) ? parseCargoLock(readFileSync(lockPath, 'utf8')) : []
  const workspaceText = existsSync(cargoTomlPath) ? readFileSync(cargoTomlPath, 'utf8') : ''
  const workspaceMembers = (workspaceText.match(/^members\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? '')
    .split(',')
    .map(item => item.trim().replaceAll('"', ''))
    .filter(Boolean)
  const firstPartyNames = new Set()
  for (const member of workspaceMembers) {
    const manifest = path.join(repoRoot, 'design-studio', member, 'Cargo.toml')
    if (!existsSync(manifest)) continue
    const name = readFileSync(manifest, 'utf8').match(/^name\s*=\s*"([^"]+)"/m)?.[1]
    if (name) firstPartyNames.add(name)
  }

  const seedCrates = SHIPPED_RUST_CRATES.filter(name => lockPackages.some(pkg => pkg.name === name))
  const effectiveSeeds = seedCrates.length > 0 ? seedCrates : [...firstPartyNames]

  let resolutionMethod = 'cargo_lock_graph_reachability'
  let cargoTreeError = null
  let treeCrates = null
  if (useCargoTree && effectiveSeeds.length > 0) {
    const queried = queryCargoTreeNormal(repoRoot, effectiveSeeds)
    if (queried.ok && queried.crates.size > 0) {
      resolutionMethod = 'cargo_tree_normal'
      treeCrates = queried.crates
    } else {
      cargoTreeError = queried.reason
    }
  }

  const reachableIds = treeCrates
    ? new Set(treeCrates.keys())
    : reachableCargoLockIds(lockPackages, effectiveSeeds)

  const distributedCrates = []
  const devOrUnusedCrates = []
  const project = projectAttribution(repoRoot)

  for (const pkg of lockPackages) {
    const isFirstParty = firstPartyNames.has(pkg.name) || pkg.name.startsWith('futureox-design-')
    if (!reachableIds.has(pkg.id)) {
      devOrUnusedCrates.push({
        id: pkg.id,
        name: pkg.name,
        version: pkg.version,
        source: pkg.source,
        distribution: false,
        role: isFirstParty ? 'workspace_non_shipped_crate' : 'dev_or_unlinked_lockfile_crate',
      })
      continue
    }

    const vendorDir = path.join(repoRoot, 'vendor', pkg.name)
    const isVendored = pkg.source === 'path' && existsSync(path.join(vendorDir, 'Cargo.toml'))
    const cargoNoticeDir = path.join(repoRoot, 'frontend/design-desktop/third-party-notices/cargo', pkg.name, pkg.version)
    let noticeFiles = []
    let license = treeCrates?.get(pkg.id)?.license ?? null

    if (isFirstParty) {
      license = project?.license ?? null
      noticeFiles = project?.notices ?? []
    } else {
      noticeFiles = collectLicenseFilesInDir(repoRoot, cargoNoticeDir)
      if (!noticeFiles.length && isVendored) {
        noticeFiles = collectLicenseFilesInDir(repoRoot, vendorDir)
      }
      const sourceJsonPath = path.join(cargoNoticeDir, 'source.json')
      if (existsSync(sourceJsonPath)) {
        try {
          const sourceMeta = JSON.parse(readFileSync(sourceJsonPath, 'utf8'))
          if (!license && typeof sourceMeta.spdx === 'string') license = sourceMeta.spdx
          for (const entry of sourceMeta.files ?? []) {
            const target = path.join(cargoNoticeDir, entry.file)
            if (!existsSync(target)) {
              failures.push({ kind: 'rust_crate', id: pkg.id, reason: 'missing_recorded_notice_file', detail: entry.file })
            } else if (entry.sha256 && sha256File(target).sha256 !== entry.sha256) {
              failures.push({ kind: 'rust_crate', id: pkg.id, reason: 'notice_hash_mismatch', detail: entry.file })
            }
          }
        } catch {
          failures.push({ kind: 'rust_crate', id: pkg.id, reason: 'invalid_source_json' })
        }
      }
      if (!license && isVendored) {
        const vendorCargo = readFileSync(path.join(vendorDir, 'Cargo.toml'), 'utf8')
        license = vendorCargo.match(/^license\s*=\s*"([^"]+)"/m)?.[1] ?? null
      }
    }

    const mentionedInThirdPartyNotices = isFirstParty
      ? true
      : isMentionedInNotices(noticesDoc, [pkg.name, 'third-party-notices/cargo'])

    let status = 'mapped'
    if (noticeFiles.length === 0) {
      status = 'missing_notice'
      failures.push({ kind: 'rust_crate', id: pkg.id, reason: 'missing_notice_file' })
    } else if (!isFirstParty && isVendored && !isMentionedInNotices(noticesDoc, [pkg.name])) {
      status = 'unmapped'
      failures.push({ kind: 'vendor_crate', id: pkg.id, reason: 'missing_from_third_party_notices' })
    }

    distributedCrates.push({
      category: isVendored ? 'vendor_rust_crate' : isFirstParty ? 'first_party_rust_crate' : 'third_party_rust_crate',
      distribution: true,
      thirdParty: !isFirstParty,
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      source: isVendored ? `vendor/${pkg.name}` : pkg.source,
      checksum: pkg.checksum,
      license,
      noticeFiles,
      mentionedInThirdPartyNotices,
      status,
    })
  }

  // Also scan vendored crates directory directly even if Cargo.lock is absent in minimal fixtures.
  const vendorRoot = path.join(repoRoot, 'vendor')
  const vendoredComponents = []
  if (existsSync(vendorRoot)) {
    for (const entry of readdirSync(vendorRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      const dir = path.join(vendorRoot, entry.name)
      const cargoManifest = path.join(dir, 'Cargo.toml')
      if (!existsSync(cargoManifest)) continue
      const text = readFileSync(cargoManifest, 'utf8')
      const name = text.match(/^name\s*=\s*"([^"]+)"/m)?.[1] ?? entry.name
      const version = text.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null
      const license = text.match(/^license\s*=\s*"([^"]+)"/m)?.[1] ?? null
      const noticeFiles = collectLicenseFilesInDir(repoRoot, dir)
      const mentioned = isMentionedInNotices(noticesDoc, [name, `vendor/${entry.name}`])
      let status = 'mapped'
      if (!noticeFiles.length) {
        status = 'missing_notice'
        failures.push({ kind: 'vendor', id: `vendor/${entry.name}`, reason: 'missing_notice_file' })
      } else if (!mentioned) {
        status = 'unmapped'
        failures.push({ kind: 'vendor', id: `vendor/${entry.name}`, reason: 'missing_from_third_party_notices' })
      }
      vendoredComponents.push({
        category: 'vendor',
        distribution: true,
        id: version ? `${name}@${version}` : name,
        name,
        version,
        source: `vendor/${entry.name}`,
        license,
        noticeFiles,
        mentionedInThirdPartyNotices: mentioned,
        status,
      })
    }
  }

  // Scan vendored FFmpeg platform directories.
  const ffmpegRoot = path.join(repoRoot, 'frontend/design-desktop/vendor/ffmpeg')
  const ffmpegComponents = []
  if (existsSync(ffmpegRoot)) {
    for (const entry of readdirSync(ffmpegRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      const triple = entry.name
      const dir = path.join(ffmpegRoot, triple)
      const binaryPath = path.join(dir, triple.startsWith('win32') ? 'ffmpeg.exe' : 'ffmpeg')
      const sourcePath = path.join(dir, 'source.json')
      if (!existsSync(binaryPath)) {
        ffmpegComponents.push({
          category: 'vendor_binary',
          platform: triple,
          distribution: false,
          present: false,
          status: 'not_vendored_on_platform',
        })
        continue
      }
      const binaryDigest = sha256File(binaryPath)
      const sourceMeta = existsSync(sourcePath) ? JSON.parse(readFileSync(sourcePath, 'utf8')) : null
      const hashMatches = Boolean(sourceMeta?.sha256 && sourceMeta.sha256 === binaryDigest.sha256)
      const noticeFiles = collectLicenseFilesInDir(repoRoot, dir)
      const mentioned = isMentionedInNotices(noticesDoc, ['ffmpeg', triple])
      let status = 'mapped'
      if (!sourceMeta) {
        status = 'unmapped'
        failures.push({ kind: 'vendor_binary', id: `ffmpeg:${triple}`, reason: 'missing_source_metadata' })
      } else if (!hashMatches) {
        status = 'hash_mismatch'
        failures.push({ kind: 'vendor_binary', id: `ffmpeg:${triple}`, reason: 'binary_hash_mismatch', expected: sourceMeta.sha256, actual: binaryDigest.sha256 })
      } else if (!noticeFiles.length) {
        status = 'missing_notice'
        failures.push({ kind: 'vendor_binary', id: `ffmpeg:${triple}`, reason: 'missing_notice_file' })
      } else if (!mentioned) {
        status = 'unmapped'
        failures.push({ kind: 'vendor_binary', id: `ffmpeg:${triple}`, reason: 'missing_from_third_party_notices' })
      }
      ffmpegComponents.push({
        category: 'vendor_binary',
        platform: triple,
        distribution: true,
        present: true,
        id: `ffmpeg@${sourceMeta?.version ?? 'unknown'}:${triple}`,
        name: 'ffmpeg',
        version: sourceMeta?.version ?? null,
        source: `frontend/design-desktop/vendor/ffmpeg/${triple}/source.json`,
        sha256: binaryDigest.sha256,
        bytes: binaryDigest.bytes,
        recordedSha256: sourceMeta?.sha256 ?? null,
        license: sourceMeta?.license ?? null,
        noticeFiles,
        mentionedInThirdPartyNotices: mentioned,
        status,
      })
    }
  }

  return {
    resolutionMethod,
    cargoTreeError,
    lockfileTotal: lockPackages.length,
    distributedCrates,
    devOrUnusedCrates,
    vendoredComponents,
    ffmpegComponents,
  }
}

function loadFontSourceIndex(fontsRoot) {
  const index = new Map()
  if (!existsSync(fontsRoot)) return index
  const { files } = walkRegularFiles(fontsRoot)
  for (const full of files) {
    const base = path.basename(full)
    if (base !== 'sources.json' && base !== 'source.json') continue
    const dirRel = toPosix(path.relative(fontsRoot, path.dirname(full)))
    const prefix = dirRel === '' ? '' : `${dirRel}/`
    let parsed
    try {
      parsed = JSON.parse(readFileSync(full, 'utf8'))
    } catch {
      continue
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const name = item?.file ?? item?.name
        if (!name) continue
        index.set(`${prefix}${name}`, {
          family: item.family ?? null,
          version: item.version ?? null,
          license: item.license ?? null,
          source: item.url ?? item.source ?? toPosix(path.relative(fontsRoot, full)),
          sha256: item.sha256 ?? null,
        })
      }
    } else if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.files)) {
        for (const item of parsed.files) {
          const name = item?.file ?? item?.name
          if (!name) continue
          index.set(`${prefix}${name}`, {
            family: item.family ?? parsed.family ?? null,
            version: item.version ?? parsed.version ?? null,
            license: item.license ?? parsed.license ?? null,
            source: item.url ?? item.source ?? parsed.source ?? toPosix(path.relative(fontsRoot, full)),
            sha256: item.sha256 ?? null,
          })
        }
      } else if (parsed.sha256) {
        index.set(`${prefix}NotoSansSC.ttf`, {
          family: parsed.family ?? 'Noto Sans SC',
          version: parsed.version ?? null,
          license: parsed.license ?? null,
          source: parsed.source ?? toPosix(path.relative(fontsRoot, full)),
          sha256: parsed.sha256,
        })
      }
    }
  }
  return index
}

function findFontNoticeInAncestors(repoRoot, fontFile, stopDir) {
  let current = path.dirname(fontFile)
  while (current.startsWith(stopDir)) {
    for (const candidate of ['OFL.txt', 'LICENSE.txt', 'COPYRIGHT.txt', 'NotoEmoji-OFL.txt']) {
      const full = path.join(current, candidate)
      if (existsSync(full) && statSync(full).isFile()) {
        const digest = sha256File(full)
        return {
          path: toPosix(path.relative(repoRoot, full)),
          sha256: digest.sha256,
          bytes: digest.bytes,
          exists: true,
          inferredLicense: candidate === 'COPYRIGHT.txt' ? 'Bitstream Vera' : 'OFL-1.1',
        }
      }
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

function scanFontsAndIcons(repoRoot, noticesDoc, failures, warnings) {
  const fonts = []
  const publicFontsRoot = path.join(repoRoot, 'frontend/design-client/public/fonts')
  const sourceIndex = loadFontSourceIndex(publicFontsRoot)

  if (existsSync(publicFontsRoot)) {
    const { files } = walkRegularFiles(publicFontsRoot)
    for (const file of files) {
      if (!/\.(ttf|otf|woff2?)$/i.test(file)) continue
      const relFromFonts = toPosix(path.relative(publicFontsRoot, file))
      const repoRel = toPosix(path.relative(repoRoot, file))
      const digest = sha256File(file)
      const recorded = sourceIndex.get(relFromFonts)
      const notice = findFontNoticeInAncestors(repoRoot, file, publicFontsRoot)
      const familyDir = relFromFonts.includes('/') ? relFromFonts.split('/')[0] : path.basename(relFromFonts, path.extname(relFromFonts))
      const license = recorded?.license ?? notice?.inferredLicense ?? null
      const hashMatches = recorded?.sha256 ? recorded.sha256 === digest.sha256 : null
      const mentioned = isMentionedInNotices(noticesDoc, [
        recorded?.family ?? '',
        `fonts/${familyDir}/`,
        path.basename(file, path.extname(file)),
        familyDir,
      ])

      let status = 'mapped'
      if (!notice) {
        status = 'missing_notice'
        failures.push({ kind: 'font', id: repoRel, reason: 'missing_notice_file' })
      } else if (hashMatches === false) {
        status = 'hash_mismatch'
        failures.push({ kind: 'font', id: repoRel, reason: 'source_hash_mismatch', expected: recorded.sha256, actual: digest.sha256 })
      } else if (!license) {
        status = 'unmapped'
        failures.push({ kind: 'font', id: repoRel, reason: 'missing_license_metadata' })
      } else if (!mentioned) {
        status = 'unmentioned_in_third_party_notices'
        warnings.push({ kind: 'font', id: repoRel, reason: 'on_disk_notice_present_but_not_listed_in_third_party_notices', family: recorded?.family ?? familyDir })
      }

      fonts.push({
        category: 'font',
        distribution: true,
        id: repoRel,
        name: recorded?.family ?? familyDir,
        version: recorded?.version ?? null,
        source: recorded?.source ?? null,
        sha256: digest.sha256,
        bytes: digest.bytes,
        recordedSha256: recorded?.sha256 ?? null,
        license,
        noticeFiles: notice ? [{ path: notice.path, sha256: notice.sha256, bytes: notice.bytes, exists: true }] : [],
        mentionedInThirdPartyNotices: mentioned,
        status,
      })
    }
  }

  // Embedded kernel font assets (e.g. Noto Emoji).
  const kernelFontAssets = path.join(repoRoot, 'design-studio/crates/design-kernel/src/font/assets')
  if (existsSync(kernelFontAssets)) {
    const { files } = walkRegularFiles(kernelFontAssets)
    for (const file of files) {
      if (!/\.(ttf|otf)$/i.test(file)) continue
      const repoRel = toPosix(path.relative(repoRoot, file))
      const digest = sha256File(file)
      const notice = findFontNoticeInAncestors(repoRoot, file, kernelFontAssets)
      const mentioned = isMentionedInNotices(noticesDoc, [digest.sha256, path.basename(file, path.extname(file)), 'Noto Emoji'])
      let status = 'mapped'
      if (!notice) {
        status = 'missing_notice'
        failures.push({ kind: 'embedded_font', id: repoRel, reason: 'missing_notice_file' })
      } else if (!mentioned) {
        status = 'unmapped'
        failures.push({ kind: 'embedded_font', id: repoRel, reason: 'missing_from_third_party_notices' })
      }
      fonts.push({
        category: 'embedded_font',
        distribution: true,
        id: repoRel,
        name: path.basename(file, path.extname(file)),
        version: null,
        source: repoRel,
        sha256: digest.sha256,
        bytes: digest.bytes,
        license: notice?.inferredLicense ?? null,
        noticeFiles: notice ? [{ path: notice.path, sha256: notice.sha256, bytes: notice.bytes, exists: true }] : [],
        mentionedInThirdPartyNotices: mentioned,
        status,
      })
    }
  }

  const icons = []
  const project = projectAttribution(repoRoot)
  const desktopPkgPath = path.join(repoRoot, 'frontend/design-desktop/package.json')
  const projectVersion = existsSync(desktopPkgPath) ? (JSON.parse(readFileSync(desktopPkgPath, 'utf8')).version ?? null) : null
  for (const relRoot of ['frontend/design-client/public/branding', 'frontend/design-desktop/assets/branding']) {
    const fullRoot = path.join(repoRoot, relRoot)
    if (!existsSync(fullRoot)) continue
    const { files } = walkRegularFiles(fullRoot)
    for (const file of files) {
      const repoRel = toPosix(path.relative(repoRoot, file))
      const digest = sha256File(file)
      icons.push({
        category: 'icon',
        distribution: true,
        thirdParty: false,
        id: repoRel,
        name: path.basename(file),
        version: projectVersion,
        source: 'docs/BRANDING.md',
        sha256: digest.sha256,
        bytes: digest.bytes,
        license: project?.license ?? null,
        noticeFiles: project?.notices ?? [],
        mentionedInThirdPartyNotices: true,
        status: project ? 'mapped' : 'missing_notice',
      })
      if (!project) {
        failures.push({ kind: 'icon', id: repoRel, reason: 'missing_project_license' })
      }
    }
  }

  fonts.sort((a, b) => a.id.localeCompare(b.id))
  icons.sort((a, b) => a.id.localeCompare(b.id))
  return { fonts, icons }
}

function classifyBundlePath(relPath) {
  const normalized = relPath.replace(/^\/+/, '')
  const base = path.posix.basename(normalized)
  const lower = normalized.toLowerCase()
  const parts = normalized.split('/')

  // Check for withheld verification / fidelity assets.
  if (parts.some(seg => WITHHELD_PUBLIC_PATHS.has(seg)) || WITHHELD_PUBLIC_PATHS.has(base)) {
    return { category: 'withheld', withheld: true }
  }

  // Check for dev dependency leakage inside bundle or app.asar.
  const nmIndex = parts.indexOf('node_modules')
  if (nmIndex >= 0 && nmIndex + 1 < parts.length) {
    const pkgSeg = parts[nmIndex + 1].startsWith('@') && nmIndex + 2 < parts.length
      ? `${parts[nmIndex + 1]}/${parts[nmIndex + 2]}`
      : parts[nmIndex + 1]
    if (DEV_LEAK_PACKAGE_NAMES.has(pkgSeg)) {
      return { category: 'dev_leak', devPackage: pkgSeg }
    }
  }

  if (
    base === 'LICENSE' ||
    base === 'LICENSES.chromium.html' ||
    base === 'THIRD_PARTY_NOTICES.md' ||
    LICENSE_FILE_RE.test(base) ||
    /(?:^|\/)(?:licenses|third-party-notices)\//.test(lower)
  ) {
    return { category: 'notice' }
  }

  if (/(?:^|\/)(?:ffmpeg(?:\.exe)?)$/.test(lower) || /(?:^|\/)vendor\/ffmpeg\//.test(lower)) {
    return { category: 'vendor' }
  }

  if (/\.wasm$/i.test(base)) {
    return { category: 'wasm' }
  }

  if (/\.(ttf|otf|woff2?)$/i.test(base) || /(?:^|\/)fonts\/.*\.(json|pb|txt)$/i.test(lower)) {
    return { category: 'font' }
  }

  if (/(?:^|\/)branding\//.test(lower) || /\.(icns|ico)$/i.test(base)) {
    return { category: 'icon' }
  }

  if (
    /(?:^|\/)(?:sidecar|bin)\//.test(lower) ||
    /^(?:futureox-design-desktop-backend|design-render|design-prepare|futureox-design-agent|design-display-probe)(?:\.exe)?$/i.test(base)
  ) {
    return { category: 'native_binary' }
  }

  if (
    base === 'app.asar' ||
    /\.(?:m?js|cjs|css|html)$/i.test(base) ||
    /(?:^|\/)renderer\//.test(lower) ||
    /(?:^|\/)design-mcp\//.test(lower)
  ) {
    return { category: 'javascript_bundle' }
  }

  if (
    base === 'electron' ||
    base === 'electron.exe' ||
    base === 'version' ||
    base === 'icudtl.dat' ||
    base === 'v8_context_snapshot.bin' ||
    base === 'snapshot_blob.bin' ||
    base === 'chrome_crashpad_handler' ||
    base === 'chrome-sandbox' ||
    base === 'vk_swiftshader_icd.json' ||
    base === 'libffmpeg.so' ||
    base === 'libffmpeg.dylib' ||
    base === 'ffmpeg.dll' ||
    /^lib(?:EGL|GLESv2|vk_swiftshader|vulkan)\.(?:so|dylib|dll)/i.test(base) ||
    /\.(?:pak|dat|bin|dll|so|dylib|lproj)$/i.test(base) ||
    /(?:^|\/)(?:locales|Frameworks|Contents\/Frameworks|Contents\/MacOS|swiftshader)\//.test(normalized) ||
    /^(?:futureox-desgin|futureox-design)(?:\.exe)?$/i.test(base)
  ) {
    return { category: 'electron_chromium' }
  }

  if (
    base === 'package.json' ||
    base === 'Info.plist' ||
    base === 'PkgInfo' ||
    base === 'build-manifest.json' ||
    /(?:^|\/)color-fixtures\//.test(lower)
  ) {
    return { category: 'first_party_metadata' }
  }

  return { category: 'unclassified' }
}

function scanReleaseBundle(releaseDir, knownByHash, devPackageNames, failures) {
  if (!existsSync(releaseDir)) {
    failures.push({ kind: 'release_bundle', id: releaseDir, reason: 'release_dir_not_found' })
    return { present: false, files: [], asarEntries: [], symlinks: [], unclassified: [], leakedDevDependencies: [], withheldFiles: [] }
  }
  const rootStat = lstatSync(releaseDir)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    failures.push({ kind: 'release_bundle', id: path.basename(releaseDir), reason: 'release_dir_must_be_real_directory' })
    return { present: false, files: [], asarEntries: [], symlinks: [], unclassified: [], leakedDevDependencies: [], withheldFiles: [] }
  }

  const { files, symlinks } = walkRegularFiles(releaseDir, { allowFrameworkSymlinks: true })
  if (files.length === 0) {
    failures.push({ kind: 'release_bundle', id: path.basename(releaseDir), reason: 'release_dir_empty' })
    return { present: false, files: [], asarEntries: [], symlinks, unclassified: [], leakedDevDependencies: [], withheldFiles: [] }
  }

  for (const link of symlinks) {
    if (!link.insideFramework) {
      failures.push({ kind: 'release_bundle', id: link.path, reason: 'symlink_in_release_bundle' })
    }
  }

  const records = []
  const asarRecords = []
  const unclassified = []
  const leakedDevDependencies = []
  const withheldFiles = []
  const allPaths = []

  const inspectEntry = (entryPath, digest, bytes, origin, archivePath = null) => {
    allPaths.push(entryPath)
    const classified = classifyBundlePath(entryPath)
    const matchedInput = knownByHash.get(digest) ?? null
    const record = {
      path: entryPath,
      origin,
      ...(archivePath ? { archive: archivePath } : {}),
      category: classified.category,
      sha256: digest,
      bytes,
      matchedRepoComponent: matchedInput,
    }

    // Check dev package leakage against the full discovered dev set too.
    const nmMatch = /(?:^|\/)node_modules\/(@[^/]+\/[^/]+|[^/]+)\//.exec(entryPath)
    if (classified.category === 'dev_leak' || (nmMatch && devPackageNames.has(nmMatch[1]))) {
      const pkg = classified.devPackage ?? nmMatch[1]
      leakedDevDependencies.push({ path: entryPath, package: pkg })
      failures.push({ kind: 'release_bundle', id: entryPath, reason: 'dev_dependency_leaked', package: pkg })
    } else if (classified.withheld) {
      withheldFiles.push(entryPath)
      failures.push({ kind: 'release_bundle', id: entryPath, reason: 'withheld_file_in_release' })
    } else if (classified.category === 'unclassified') {
      unclassified.push(entryPath)
      failures.push({ kind: 'release_bundle', id: entryPath, reason: 'unclassified_release_file' })
    }
    return record
  }

  for (const full of files) {
    const rel = toPosix(path.relative(releaseDir, full))
    const isAsar = path.posix.basename(rel) === 'app.asar'
    if (isAsar) {
      const buf = readFileSync(full)
      const digest = sha256Buffer(buf)
      records.push(inspectEntry(rel, digest, buf.length, 'file'))
      const parsed = readAsarArchive(buf)
      if (!parsed) {
        failures.push({ kind: 'release_bundle', id: rel, reason: 'invalid_asar_archive' })
        continue
      }
      for (const entry of parsed.entries) {
        if (entry.unpacked) continue
        if (entry.invalid || !entry.sha256) {
          failures.push({ kind: 'release_bundle', id: `${rel}:${entry.path}`, reason: 'invalid_asar_entry' })
          continue
        }
        asarRecords.push(inspectEntry(entry.path, entry.sha256, entry.bytes, 'asar', rel))
      }
    } else {
      const { sha256, bytes } = sha256File(full)
      records.push(inspectEntry(rel, sha256, bytes, 'file'))
    }
  }

  const allItems = [...records, ...asarRecords]
  const hasElectron = allItems.some(item => item.category === 'electron_chromium')
  const hasElectronLicense = allPaths.some(p => path.posix.basename(p) === 'LICENSE')
  const hasChromiumNotices = allPaths.some(p => path.posix.basename(p) === 'LICENSES.chromium.html')
  if (hasElectron && !hasElectronLicense) {
    failures.push({ kind: 'release_bundle', id: 'LICENSE', reason: 'missing_electron_notice' })
  }
  if (hasElectron && !hasChromiumNotices) {
    failures.push({ kind: 'release_bundle', id: 'LICENSES.chromium.html', reason: 'missing_chromium_notice' })
  }

  const hasRenderer = allPaths.some(p => /(?:^|\/)renderer\/.+\.(?:js|html)$/i.test(p))
  const hasRendererInventory = allPaths.some(p => /(?:^|\/)licenses\/inventory\.json$/i.test(p))
  if (hasRenderer && !hasRendererInventory) {
    failures.push({ kind: 'release_bundle', id: 'licenses/inventory.json', reason: 'missing_renderer_license_inventory' })
  }

  const hasFfmpegBinary = allPaths.some(p => /(?:^|\/)ffmpeg(?:\.exe)?$/i.test(p) && !/libffmpeg/i.test(p))
  const hasFfmpegGplNotice = allPaths.some(p => /COPYING\.GPLv3$/i.test(p))
  if (hasFfmpegBinary && !hasFfmpegGplNotice) {
    failures.push({ kind: 'release_bundle', id: 'ffmpeg', reason: 'missing_ffmpeg_gpl_notice' })
  }

  // Every bundled font binary must have a paired notice file inside the bundle.
  const bundledNoticeDirs = new Set(
    allPaths
      .filter(p => /^(?:OFL\.txt|LICENSE\.txt|COPYRIGHT\.txt)$/i.test(path.posix.basename(p)))
      .map(p => path.posix.dirname(p)),
  )
  for (const item of allItems) {
    if (item.category !== 'font' || !/\.(ttf|otf|woff2?)$/i.test(item.path)) continue
    let dir = path.posix.dirname(item.path)
    let covered = false
    while (dir && dir !== '.') {
      if (bundledNoticeDirs.has(dir)) {
        covered = true
        break
      }
      const next = path.posix.dirname(dir)
      if (next === dir) break
      dir = next
    }
    if (!covered && bundledNoticeDirs.has('.')) covered = true
    if (!covered) {
      failures.push({ kind: 'release_bundle', id: item.path, reason: 'missing_bundled_font_notice' })
    }
  }

  const byCategory = {}
  for (const item of allItems) {
    byCategory[item.category] = (byCategory[item.category] ?? 0) + 1
  }

  return {
    present: true,
    bundleName: path.basename(releaseDir),
    fileCount: records.length,
    asarEntryCount: asarRecords.length,
    categoryCounts: Object.fromEntries(Object.entries(byCategory).sort(([a], [b]) => a.localeCompare(b))),
    files: records,
    asarEntries: asarRecords,
    symlinks,
    unclassified: unclassified.sort(),
    leakedDevDependencies: leakedDevDependencies.sort((a, b) => a.path.localeCompare(b.path)),
    withheldFiles: withheldFiles.sort(),
  }
}

export function generateReleaseNoticeManifest({
  repoRoot = DEFAULT_REPO_ROOT,
  releaseDir = null,
  noticesFile = 'THIRD_PARTY_NOTICES.md',
  requireReleaseDir = false,
  useCargoTree = true,
} = {}) {
  const root = path.resolve(repoRoot)
  const failures = []
  const warnings = []

  const noticesDocument = readNoticesDocument(root, noticesFile)
  if (!noticesDocument.present) {
    failures.push({ kind: 'notices_document', id: noticesDocument.path, reason: 'missing_third_party_notices_md' })
  }

  const js = scanJavaScriptComponents(root, noticesDocument, failures)
  const rust = scanRustAndVendorComponents(root, noticesDocument, { useCargoTree }, failures)
  const assets = scanFontsAndIcons(root, noticesDocument, failures, warnings)

  // Index known repo component & notice SHA-256 digests so actual release files can be traced back.
  const knownByHash = new Map()
  const remember = (digest, label) => {
    if (digest && !knownByHash.has(digest)) knownByHash.set(digest, label)
  }
  if (noticesDocument.sha256) remember(noticesDocument.sha256, noticesDocument.path)
  for (const record of projectAttribution(root)?.notices ?? []) remember(record.sha256, record.path)
  for (const item of [...js.distributed, ...js.referenceImplementations, ...rust.distributedCrates, ...rust.vendoredComponents, ...assets.fonts, ...assets.icons]) {
    if (item.sha256) remember(item.sha256, item.id)
    for (const notice of item.noticeFiles ?? []) {
      if (notice.sha256) remember(notice.sha256, notice.path)
    }
  }
  for (const ff of rust.ffmpegComponents) {
    if (ff.sha256) remember(ff.sha256, ff.id)
    for (const notice of ff.noticeFiles ?? []) {
      if (notice.sha256) remember(notice.sha256, notice.path)
    }
  }

  const devPackageSet = new Set(js.developmentOnly.map(item => item.name))
  let releaseBundle = null
  if (releaseDir) {
    releaseBundle = scanReleaseBundle(path.resolve(releaseDir), knownByHash, devPackageSet, failures)
  } else if (requireReleaseDir) {
    failures.push({ kind: 'release_bundle', id: 'release-dir', reason: 'release_dir_required_but_not_supplied' })
  }

  const allDistributionComponents = [
    ...js.distributed,
    ...js.referenceImplementations,
    ...rust.distributedCrates.filter(item => item.thirdParty),
    ...rust.vendoredComponents,
    ...rust.ffmpegComponents.filter(item => item.distribution),
    ...assets.fonts,
    ...assets.icons,
  ]

  const unmappedComponents = allDistributionComponents
    .filter(item => item.status !== 'mapped')
    .map(item => ({ category: item.category, id: item.id, status: item.status }))
    .sort((a, b) => a.id.localeCompare(b.id))

  const notExecuted = []
  if (!releaseBundle?.present) notExecuted.push('release_bundle_byte_scan')
  notExecuted.push('formal_os_code_signature_verification')
  if (rust.resolutionMethod !== 'cargo_tree_normal') notExecuted.push('cargo_tree_normal_query')

  const sortedFailures = failures
    .slice()
    .sort((a, b) => `${a.kind}:${a.id}:${a.reason}`.localeCompare(`${b.kind}:${b.id}:${b.reason}`))
  const sortedWarnings = warnings
    .slice()
    .sort((a, b) => `${a.kind}:${a.id}:${a.reason}`.localeCompare(`${b.kind}:${b.id}:${b.reason}`))

  return {
    schemaVersion: 1,
    issue: 88,
    ok: sortedFailures.length === 0,
    evidenceScope: {
      mode: releaseBundle?.present ? 'release_bundle_and_inputs' : 'repository_inputs_only',
      historicalCountsSubstituted: false,
      formalSignedReleaseVerified: false,
      rustDependencyResolution: rust.resolutionMethod,
      ...(rust.cargoTreeError ? { cargoTreeFallbackReason: rust.cargoTreeError } : {}),
      notExecuted: notExecuted.sort(),
    },
    noticesDocument: {
      path: noticesDocument.path,
      present: noticesDocument.present,
      sha256: noticesDocument.sha256,
      bytes: noticesDocument.bytes,
      headings: noticesDocument.headings,
    },
    notDistribution: {
      cargoLockTotalPackages: rust.lockfileTotal,
      note: 'Cargo.lock lists workspace, test, dev, and multi-target build entries; it is not the shipped distribution list.',
      declaredElectronDevDownloaderVersion: js.declaredElectronVersion,
    },
    distribution: {
      releaseBundle,
      javascriptRuntime: js.distributed,
      referenceImplementations: js.referenceImplementations,
      rustCrates: rust.distributedCrates,
      vendorCrates: rust.vendoredComponents,
      vendorBinaries: rust.ffmpegComponents,
      fonts: assets.fonts,
      icons: assets.icons,
    },
    developmentOnly: {
      javascript: js.developmentOnly,
      rust: rust.devOrUnusedCrates,
    },
    noticeCoverage: {
      totalDistributionComponents: allDistributionComponents.length,
      mappedComponents: allDistributionComponents.filter(item => item.status === 'mapped').length,
      unmappedOrWarningComponents: unmappedComponents,
      unclassifiedReleaseFiles: releaseBundle?.unclassified ?? [],
      leakedDevDependencies: releaseBundle?.leakedDevDependencies ?? [],
      withheldFilesInRelease: releaseBundle?.withheldFiles ?? [],
    },
    summary: {
      javascriptRuntimeCount: js.distributed.length,
      javascriptDevOnlyCount: js.developmentOnly.length,
      rustShippedCrateCount: rust.distributedCrates.length,
      rustThirdPartyShippedCrateCount: rust.distributedCrates.filter(item => item.thirdParty).length,
      rustDevOrUnusedLockCount: rust.devOrUnusedCrates.length,
      vendorCrateCount: rust.vendoredComponents.length,
      fontFileCount: assets.fonts.length,
      iconFileCount: assets.icons.length,
      releaseFileCount: releaseBundle?.fileCount ?? 0,
      releaseAsarEntryCount: releaseBundle?.asarEntryCount ?? 0,
      failureCount: sortedFailures.length,
      warningCount: sortedWarnings.length,
    },
    failures: sortedFailures,
    warnings: sortedWarnings,
  }
}

export function runReleaseNoticeManifestCli(argv = process.argv) {
  const option = name => {
    const prefix = `${name}=`
    const found = argv.find(arg => arg.startsWith(prefix))
    if (!found) return null
    const value = found.slice(prefix.length)
    if (!value) throw new Error(`Missing value for ${name}`)
    return value
  }

  const repoRoot = option('--repo-root') ? path.resolve(option('--repo-root')) : DEFAULT_REPO_ROOT
  const releaseDir = option('--release-dir') ? path.resolve(option('--release-dir')) : null
  const noticesFile = option('--notices-file') ?? 'THIRD_PARTY_NOTICES.md'
  const outPath = option('--out') ? path.resolve(option('--out')) : null
  const requireReleaseDir = argv.includes('--require-release-dir')
  const useCargoTree = !argv.includes('--no-cargo-tree')

  const manifest = generateReleaseNoticeManifest({
    repoRoot,
    releaseDir,
    noticesFile,
    requireReleaseDir,
    useCargoTree,
  })
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`
  if (outPath) {
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, serialized, 'utf8')
  }
  if (!argv.includes('--quiet')) {
    process.stdout.write(serialized)
  }
  return { exitCode: manifest.ok ? 0 : 1, manifest }
}

if (isMainScript(import.meta.url)) {
  const { exitCode } = runReleaseNoticeManifestCli(process.argv)
  process.exit(exitCode)
}
