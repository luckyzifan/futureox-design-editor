// Package-component inventory for issue 88.
// Cargo.lock names and an Electron version string are build inputs.
// When an Electron packager directory is supplied, the distributed inventory is
// read from those bytes. Lockfiles only attribute version, source, and license.
// A missing signed installer stays not_closed.
import { projectTerms } from '../../../scripts/lib/project-license.mjs'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, copyFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describePackage, verifyPublishedInstallerFile } from './release-package-resources.mjs'
import { packageSourceFilter } from './package-source.mjs'
import { assessColorFixtures, buildThirdPartyNoticesTrace, inventoryFromPackageBytes, locateDesktopBundle, locateElectronPackage, readOpenTypeVersion, stagedDesktopBundleLayout, verifyBundleComponentTraceability, verifyPackageByteInventory } from './release-package-bytes.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(desktop, '../..')
const NOTICE_ROOT = 'frontend/design-desktop/third-party-notices/cargo'
const CARGO_BUNDLED_LICENSES = { 'libdeflate-sys': ['libdeflate/COPYING'] }
const UI_LICENSE_INVENTORY = 'frontend/design-client/public/licenses/inventory.json'

const SHIPPED_CRATES = [
  'futureox-design-desktop-backend',
  'futureox-design-gpu',
  'futureox-design-kernel',
  'futureox-design-agent',
  'design-display-probe',
]
const WASM_TREE = { id: 'wasm32-unknown-unknown', target: 'wasm32-unknown-unknown', crates: ['futureox-design-kernel'] }
const PLATFORM_TREES = [
  { id: 'x86_64-unknown-linux-gnu', target: 'x86_64-unknown-linux-gnu', crates: SHIPPED_CRATES },
  { id: 'aarch64-unknown-linux-gnu', target: 'aarch64-unknown-linux-gnu', crates: SHIPPED_CRATES },
  { id: 'aarch64-apple-darwin', target: 'aarch64-apple-darwin', crates: SHIPPED_CRATES },
  { id: 'x86_64-apple-darwin', target: 'x86_64-apple-darwin', crates: SHIPPED_CRATES },
  { id: 'x86_64-pc-windows-msvc', target: 'x86_64-pc-windows-msvc', crates: SHIPPED_CRATES },
  // The arm64 Windows build chain ships the same crates; i686 is a native-only
  // target with no Electron desktop package, so it is deliberately absent and
  // an x86 package cannot be described by this inventory.
  { id: 'aarch64-pc-windows-msvc', target: 'aarch64-pc-windows-msvc', crates: SHIPPED_CRATES },
  WASM_TREE,
]
const NATIVE_BINARIES = [
  { path: 'sidecar/futureox-design-desktop-backend', crate: 'futureox-design-desktop-backend' },
  { path: 'bin/design-render', crate: 'futureox-design-gpu' },
  { path: 'bin/design-prepare', crate: 'futureox-design-kernel' },
  { path: 'bin/futureox-design-agent', crate: 'futureox-design-agent' },
  { path: 'bin/design-display-probe', crate: 'design-display-probe' },
]
const PRODUCTION_EXCLUDED = new Set(['fidelity', 'figma-blur-verify.html', 'canvas-chrome-verify.html', 'sdf-shadow-verify.html'])
const WITHHELD_PUBLIC = [
  ['frontend/design-client/public/figma-blur-verify.html', 'experimental_verification_page_excluded'],
  ['frontend/design-client/public/canvas-chrome-verify.html', 'figma_shader_transcription_without_redistribution_license'],
  ['frontend/design-client/public/sdf-shadow-verify.html', 'figma_shader_transcription_without_redistribution_license'],
]
const LICENSE_FILE = /^(license|licence|copying|notice|unlicense|copyright)(\b|[._-]|$)/i

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function sha256File(file) {
  const fd = openSync(file, 'r')
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new Error(`not a regular file: ${file}`)
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(1024 * 1024)
    let offset = 0
    while (offset < info.size) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, info.size - offset), offset)
      if (read <= 0) throw new Error(`short read: ${file}`)
      hash.update(buffer.subarray(0, read))
      offset += read
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

function walk(directory) {
  if (!existsSync(directory)) return []
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...walk(full))
    else if (entry.isFile()) files.push(full)
  }
  return files.sort()
}

function parseJsonLoose(text) {
  return JSON.parse(text.replace(/,\s*([}\]])/g, '$1'))
}

function parseCargoLock(text) {
  const packages = []
  for (const block of text.split('[[package]]').slice(1)) {
    const name = block.match(/^name = "([^"]+)"/m)?.[1]
    const version = block.match(/^version = "([^"]+)"/m)?.[1]
    if (!name || !version) continue
    packages.push({
      name,
      version,
      id: `${name}@${version}`,
      source: block.match(/^source = "([^"]+)"/m)?.[1] ?? 'path',
      checksum: block.match(/^checksum = "([^"]+)"/m)?.[1] ?? null,
    })
  }
  return packages
}

export function parseTreeLine(line) {
  let text = line.trim()
  if (!text || text.startsWith('error:')) return null
  const tab = text.indexOf('\t')
  let spec = tab === -1 ? text : text.slice(0, tab)
  // cargo appends " (*)" to a later duplicate line. The map keeps the last
  // line, so that marker would otherwise replace the SPDX expression.
  let license = tab === -1 ? '' : text.slice(tab + 1).trim()
  if (license.endsWith(' (*)')) license = license.slice(0, -' (*)'.length).trim()
  if (spec.endsWith(' (*)')) spec = spec.slice(0, -4)
  let procMacro = false
  if (spec.endsWith(' (proc-macro)')) {
    procMacro = true
    spec = spec.slice(0, -' (proc-macro)'.length)
  }
  let manifestDir = null
  const pathAt = spec.match(/^(.*) \(((?:\/|[a-zA-Z]:[\\/]|\\\\).*)\)$/)
  if (pathAt) {
    spec = pathAt[1]
    manifestDir = pathAt[2]
  }
  const versionAt = spec.lastIndexOf(' v')
  if (versionAt <= 0) return null
  const name = spec.slice(0, versionAt)
  const version = spec.slice(versionAt + 2)
  return { name, version, id: `${name}@${version}`, license: license || null, procMacro, manifestDir }
}

function cargoTree(root, platform) {
  const args = [
    'tree', '--locked', '--offline',
    '--manifest-path', path.join(root, 'design-studio/Cargo.toml'),
    ...platform.crates.flatMap(name => ['-p', name]),
    '--edges', 'normal',
    '--prefix', 'none',
    '--format', '{p}\t{l}',
  ]
  if (platform.target) args.push('--target', platform.target)
  const run = offline => spawnSync('cargo', offline ? args : args.filter(arg => arg !== '--offline'), {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  let child = run(true)
  if (child.status !== 0) child = run(false)
  if (child.status !== 0) {
    return { ok: false, error: `${child.stderr || child.stdout || 'cargo tree failed'}`.trim() }
  }
  const crates = new Map()
  for (const line of child.stdout.split('\n')) {
    const item = parseTreeLine(line)
    if (!item) continue
    crates.set(item.id, item)
  }
  return { ok: true, crates }
}

let treeCache = null
function loadCargoTrees(root, nativeTargets) {
  const trees = nativeTargets
    ? [...nativeTargets.map(target => ({ id: target, target, crates: SHIPPED_CRATES })), WASM_TREE]
    : PLATFORM_TREES
  const key = JSON.stringify([root, trees.map(tree => tree.target)])
  if (treeCache?.key === key) return treeCache.value
  const platforms = {}
  const errors = []
  for (const platform of trees) {
    const tree = cargoTree(root, platform)
    if (!tree.ok) errors.push({ platform: platform.id, error: tree.error })
    platforms[platform.id] = tree.ok ? [...tree.crates.values()] : []
  }
  const value = { platforms, errors }
  treeCache = { key, value }
  return value
}

function registryCrateDir(name, version) {
  const home = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo')
  const src = path.join(home, 'registry/src')
  if (!existsSync(src)) return null
  for (const host of readdirSync(src)) {
    const dir = path.join(src, host, `${name}-${version}`)
    if (existsSync(dir)) return dir
  }
  return null
}

function collectLicenseFiles(dir, bundled = []) {
  if (!dir || !existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory() && /^(licenses|licences)$/i.test(entry.name)) {
      for (const child of readdirSync(full, { withFileTypes: true })) {
        if (!child.isFile() || child.name.startsWith('.')) continue
        out.push({ relative: `${entry.name}/${child.name}`, full: path.join(full, child.name) })
      }
      continue
    }
    if (entry.isFile() && LICENSE_FILE.test(entry.name)) out.push({ relative: entry.name, full })
  }
  for (const relative of bundled) {
    const full = path.join(dir, relative)
    if (existsSync(full) && statSync(full).isFile()) out.push({ relative, full })
  }
  return out.sort((a, b) => a.relative.localeCompare(b.relative))
}

function noticeRecord(root, relative) {
  const full = path.join(root, relative)
  return { path: relative, sha256: sha256File(full), bytes: statSync(full).size }
}

export function materializeCargoNotices(root = repo) {
  const { platforms, errors } = loadCargoTrees(root)
  const written = []
  const seen = new Set()
  for (const crates of Object.values(platforms)) {
    for (const crate of crates) {
      if (seen.has(crate.id) || crate.manifestDir) continue
      seen.add(crate.id)
      const sourceDir = registryCrateDir(crate.name, crate.version)
      const files = collectLicenseFiles(sourceDir, CARGO_BUNDLED_LICENSES[crate.name])
      for (const file of files) {
        const relative = path.join(NOTICE_ROOT, crate.name, crate.version, file.relative)
        const destination = path.join(root, relative)
        mkdirSync(path.dirname(destination), { recursive: true })
        copyFileSync(file.full, destination)
        written.push(relative.split(path.sep).join('/'))
      }
    }
  }
  return { written, errors }
}

function shippedCargoNotices(root, crate) {
  const stored = path.join(root, NOTICE_ROOT, crate.name, crate.version)
  return collectLicenseFiles(stored, CARGO_BUNDLED_LICENSES[crate.name]).map(file => noticeRecord(
    root,
    path.join(NOTICE_ROOT, crate.name, crate.version, file.relative).split(path.sep).join('/'),
  ))
}

function isFirstPartyCrate(crate) {
  return crate.name.startsWith('futureox-design-') || crate.name === 'splash-glyph' || crate.name === 'design-display-probe'
}

function projectAttribution(root) {
  const license = noticeRecord(root, 'LICENSE')
  const terms = projectTerms(license.sha256)
  return { license: terms.license, notices: terms.paths.map(name => name === 'LICENSE' ? license : noticeRecord(root, name)) }
}

function crateNotices(root, crate) {
  if (isFirstPartyCrate(crate)) {
    return projectAttribution(root).notices
  }
  // The release package copies third-party-notices, not the vendor tree.
  // A version directory is the notice for that version. Identical text in
  // another version, or a renderer license with the same hash, is not it.
  const shipped = shippedCargoNotices(root, crate)
  if (shipped.length) return shipped
  if (crate.manifestDir) {
    const relativeDir = path.relative(root, crate.manifestDir)
    return collectLicenseFiles(crate.manifestDir).map(file => noticeRecord(root, path.join(relativeDir, file.relative).split(path.sep).join('/')))
  }
  return []
}

function buildRust(root, nativeTargets) {
  const lock = parseCargoLock(readFileSync(path.join(root, 'design-studio/Cargo.lock'), 'utf8'))
  const lockById = new Map(lock.map(item => [item.id, item]))
  const { platforms, errors } = loadCargoTrees(root, nativeTargets)
  const merged = new Map()
  for (const [platform, crates] of Object.entries(platforms)) {
    for (const crate of crates) {
      const current = merged.get(crate.id) ?? { ...crate, platforms: [] }
      current.platforms.push(platform)
      if (!current.manifestDir && crate.manifestDir) current.manifestDir = crate.manifestDir
      if (!current.license && crate.license) current.license = crate.license
      merged.set(crate.id, current)
    }
  }
  const crates = [...merged.values()].sort((a, b) => a.id.localeCompare(b.id)).map(crate => {
    const locked = lockById.get(crate.id)
    const notices = crateNotices(root, crate)
    const thirdParty = !isFirstPartyCrate(crate)
    const traceable = Boolean(crate.license && notices.length && locked)
    return {
      id: crate.id,
      name: crate.name,
      version: crate.version,
      license: crate.license,
      checksum: locked?.checksum ?? null,
      source: locked?.source ?? (crate.manifestDir ? path.relative(root, crate.manifestDir) : null),
      procMacro: crate.procMacro,
      platforms: crate.platforms,
      notices,
      thirdParty,
      distribution: 'cargo_tree_normal_dependency',
      binaryHash: null,
      binaryStatus: 'not_built',
      traceable,
      gap: traceable ? null : (notices.length ? 'missing_lock_identity_or_license' : 'license_text_not_in_crate_or_repo'),
    }
  })
  const distributedIds = new Set(crates.map(crate => crate.id))
  return {
    status: errors.length ? 'partial' : 'cargo_tree',
    errors,
    crates,
    notDistributed: lock.filter(item => !distributedIds.has(item.id)).map(item => item.id).sort(),
    lockfilePackages: lock.length,
  }
}

function packageName(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || specifier === 'electron') return null
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/')
    return name ? `${scope}/${name}` : null
  }
  return specifier.split('/')[0]
}

// Read actual import/export declarations with the renderer's own TSX parser.
// A string shown in the editor can contain words such as `from "example"`.
export function runtimeModuleSpecifiers(source, file, parseAst) {
  if (!/\.[cm]?[jt]sx?$/.test(file)) return []
  const found = []
  const lang = path.extname(file).slice(1).replace(/^[mc](ts|js)$/, '$1')
  const pending = [parseAst(source, { lang }, file)]
  while (pending.length) {
    const node = pending.pop()
    if (node.type === 'ImportExpression') {
      if (typeof node.source?.value === 'string') found.push(node.source.value)
    } else if (node.type === 'NewExpression' && ['Worker','SharedWorker'].includes(node.callee?.name)) {
      const url = node.arguments[0]
      const [resource, base] = url?.type === 'NewExpression' && url.callee?.name === 'URL' ? url.arguments : []
      if (typeof resource?.value === 'string' && base?.object?.type === 'MetaProperty' &&
          base.object.meta.name === 'import' && base.property?.name === 'url') found.push(resource.value)
    } else if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) {
      const typeOnly = node.importKind === 'type' || node.exportKind === 'type' ||
        (node.specifiers?.length > 0 && node.specifiers.every(item => item.importKind === 'type' || item.exportKind === 'type'))
      if (!typeOnly) found.push(node.source.value)
      continue
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) if (item?.type) pending.push(item)
      } else if (value?.type) pending.push(value)
    }
  }
  return found.map(specifier => specifier.replace(/[?#].*$/, ''))
}

function resolveRelative(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier)
  const extensions = ['', '.ts', '.tsx', '.mjs', '.js', '.jsx', '.css', '.json']
  const candidates = [
    ...extensions.map(extension => base + extension),
    ...extensions.map(extension => path.join(base, `index${extension}`)),
  ]
  return candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile()) ?? null
}

function importedPackages(root) {
  const resolveTool = createRequire(path.join(repo, 'frontend/design-client/package.json'))
  let parserPath
  try { parserPath = resolveTool.resolve('vite') } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    const manifest = JSON.parse(readFileSync(path.join(root, 'frontend/design-client/package.json'), 'utf8'))
    return { packages: Object.keys(manifest.dependencies ?? {}).sort(), files: 0, unresolved: [],
      generatedBindings: [], generatedBindingsStatus: 'not_scanned', method: 'declared_dependencies' }
  }
  const { parseAst } = resolveTool(parserPath)
  const entry = path.join(root, 'frontend/design-client/src/main.tsx')
  const seen = new Set()
  const packages = new Set()
  const unresolved = []
  const generatedBindings = []
  const missingGeneratedBindings = []
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()
    if (!file || seen.has(file)) continue
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    for (const specifier of runtimeModuleSpecifiers(source, file, parseAst)) {
      const imported = packageName(specifier)
      if (imported) {
        packages.add(imported)
        continue
      }
      if (!specifier.startsWith('.')) continue
      if (specifier.includes('/generated/design-kernel/')) {
        generatedBindings.push(specifier)
        if (!resolveRelative(file, specifier)) missingGeneratedBindings.push(specifier)
        continue
      }
      const next = resolveRelative(file, specifier)
      if (next) queue.push(next)
      else unresolved.push(`${path.relative(root, file)} -> ${specifier}`)
    }
  }
  return {
    method: 'module_syntax',
    packages: [...packages].sort(),
    files: seen.size,
    unresolved: [...new Set(unresolved)],
    generatedBindings: [...new Set(generatedBindings)],
    generatedBindingsStatus: missingGeneratedBindings.length ? 'not_in_checkout' : 'present',
  }
}

export function parseBunLock(file) {
  return parseJsonLoose(readFileSync(file, 'utf8'))
}

function lockClosure(lock, roots, followOptional = false) {
  const seen = new Set()
  const queue = [...roots]
  while (queue.length) {
    const name = queue.pop()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const meta = lock.packages?.[name]?.[2] ?? {}
    for (const dep of Object.keys(meta.dependencies ?? {})) queue.push(dep)
    if (followOptional) for (const dep of Object.keys(meta.optionalDependencies ?? {})) queue.push(dep)
  }
  return seen
}

function lockIdentity(lock, name) {
  const entry = lock.packages?.[name]
  if (!entry) return null
  const spec = String(entry[0] ?? '')
  const version = spec.includes('@') ? spec.slice(spec.lastIndexOf('@') + 1) : null
  return {
    version,
    tarball: entry[1] || null,
    integrity: typeof entry[3] === 'string' ? entry[3] : null,
  }
}

function buildJavaScript(root) {
  const clientLock = parseBunLock(path.join(root, 'frontend/design-client/bun.lock'))
  const desktopLock = parseBunLock(path.join(root, 'frontend/design-desktop/bun.lock'))
  const imported = importedPackages(root)
  const production = lockClosure(clientLock, imported.packages, false)
  const versions = new Map()
  for (const [spec] of Object.values(clientLock.packages ?? {})) {
    if (typeof spec !== 'string') continue
    const at = spec.lastIndexOf('@')
    if (at < 1) continue
    const name = spec.slice(0, at)
    if (!versions.has(name)) versions.set(name, new Set())
    versions.get(name).add(spec.slice(at + 1))
  }
  const clientDev = lockClosure(clientLock, Object.keys(clientLock.workspaces?.['']?.devDependencies ?? {}), true)
  const desktopDev = lockClosure(desktopLock, Object.keys(desktopLock.workspaces?.['']?.devDependencies ?? {}), true)
  const inventory = JSON.parse(readFileSync(path.join(root, UI_LICENSE_INVENTORY), 'utf8'))
  const notices = new Map(inventory.packages.map(item => [item.package, item]))
  const distributed = [...production].sort().map(name => {
    const identity = lockIdentity(clientLock, name)
    const notice = notices.get(name)
    const noticePath = notice ? `frontend/design-client/public/licenses/${notice.file}` : null
    const present = noticePath && existsSync(path.join(root, noticePath))
    const noticeSha = present ? sha256File(path.join(root, noticePath)) : null
    const traceable = Boolean(identity?.version && notice && present && noticeSha === notice.sha256)
    return {
      package: name,
      version: identity?.version ?? notice?.version ?? null,
      source: notice?.source ?? identity?.tarball ?? 'frontend/design-client/bun.lock',
      integrity: identity?.integrity ?? null,
      ...(versions.get(name)?.size > 1 ? { lockedVersions: [...versions.get(name)].sort() } : {}),
      license: notice?.license ?? null,
      notices: present ? [{ path: noticePath, sha256: noticeSha }] : [],
      distribution: 'production_import_or_lock_dependency',
      bundleHash: null,
      bundleStatus: 'renderer_not_built',
      traceable,
      gap: traceable ? null : 'notice_text_missing',
    }
  })
  const developmentOnly = [...new Set([...clientDev, ...desktopDev])].filter(name => !production.has(name) && name !== 'electron').sort()
  return {
    imported: imported.packages,
    importBasis: imported.method,
    importFiles: imported.files,
    unresolvedImports: imported.unresolved,
    generatedBindings: imported.generatedBindings,
    generatedBindingsStatus: imported.generatedBindingsStatus,
    distributed,
    developmentOnly,
    electronNpmPackageDistributed: false,
  }
}

function fontLicense(root, relative) {
  if (relative.startsWith('fonts/poppins/')) return { license: 'OFL-1.1', notice: 'frontend/design-client/public/fonts/poppins/OFL.txt' }
  if (relative.startsWith('fonts/inter/v3.19/')) return { license: 'OFL-1.1', notice: 'frontend/design-client/public/fonts/inter/v3.19/LICENSE.txt' }
  if (relative.startsWith('fonts/inter/')) return { license: 'OFL-1.1', notice: 'frontend/design-client/public/fonts/inter/LICENSE.txt' }
  if (relative.startsWith('fonts/dejavu/')) return { license: 'Bitstream Vera', notice: 'frontend/design-client/public/fonts/dejavu/COPYRIGHT.txt' }
  if (relative.startsWith('fonts/abeezee/')) return { license: 'OFL-1.1', notice: 'frontend/design-client/public/fonts/abeezee/OFL.txt' }
  if (relative === 'fonts/NotoSansSC.ttf' || relative === 'fonts/OFL.txt' || relative === 'fonts/source.json') {
    return { license: 'OFL-1.1', notice: 'frontend/design-client/public/fonts/OFL.txt' }
  }
  const dir = path.posix.dirname(relative)
  for (const [file, fallbackLicense] of [['OFL.txt', 'OFL-1.1'], ['LICENSE.txt', 'OFL-1.1'], ['COPYRIGHT.txt', 'Bitstream Vera']]) {
    const noticeRel = `frontend/design-client/public/${dir}/${file}`
    if (existsSync(path.join(root, noticeRel))) {
      return { license: fallbackLicense, notice: noticeRel }
    }
  }
  return null
}

function sourceHashes(root) {
  const expected = new Map()
  const fontsRoot = path.join(root, 'frontend/design-client/public/fonts')
  const manifests = existsSync(fontsRoot)
    ? walk(fontsRoot)
        .filter(file => path.basename(file) === 'sources.json')
        .map(file => path.relative(fontsRoot, file).split(path.sep).join('/'))
        .sort()
    : []
  for (const manifestRelative of manifests) {
    const manifestPath = path.join(fontsRoot, manifestRelative)
    if (!existsSync(manifestPath)) continue
    const prefix = `fonts/${path.posix.dirname(manifestRelative)}`
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const entryName = item?.name ?? item?.file
        if (!entryName || !item?.sha256) continue
        expected.set(`${prefix}/${entryName}`, {
          sha256: item.sha256,
          version: item.version ?? null,
          source: item.url ?? item.source ?? `frontend/design-client/public/fonts/${manifestRelative}`,
          license: item.license ?? null,
        })
      }
    } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.files)) {
      for (const item of parsed.files) {
        const entryName = item?.file ?? item?.name
        if (!entryName || !item?.sha256) continue
        expected.set(`${prefix}/${entryName}`, {
          sha256: item.sha256,
          version: item.version ?? parsed.version ?? null,
          source: item.url ?? item.source ?? parsed.source ?? `frontend/design-client/public/fonts/${manifestRelative}`,
          license: item.license ?? parsed.license ?? null,
        })
      }
    }
  }
  const notoPath = path.join(fontsRoot, 'source.json')
  if (existsSync(notoPath)) {
    const noto = JSON.parse(readFileSync(notoPath, 'utf8'))
    if (noto.sha256) {
      expected.set('fonts/NotoSansSC.ttf', {
        sha256: noto.sha256,
        version: noto.version ?? null,
        source: noto.source ?? 'frontend/design-client/public/fonts/source.json',
        license: noto.license ?? null,
      })
    }
  }
  return expected
}

function buildFontsAndPublic(root) {
  const publicDir = path.join(root, 'frontend/design-client/public')
  const expected = sourceHashes(root)
  const attribution = projectAttribution(root)
  const projectVersion = JSON.parse(readFileSync(path.join(root, 'frontend/design-desktop/package.json'), 'utf8')).version ?? null
  const fonts = []
  const icons = []
  const other = []
  let fidelityFilesExcluded = 0
  const fidelityDir = path.join(publicDir, 'fidelity')
  if (existsSync(fidelityDir)) fidelityFilesExcluded = walk(fidelityDir).length
  for (const file of walk(publicDir)) {
    const relative = path.relative(publicDir, file).split(path.sep).join('/')
    const top = relative.split('/')[0]
    if (PRODUCTION_EXCLUDED.has(top) || PRODUCTION_EXCLUDED.has(relative)) continue
    const repoPath = `frontend/design-client/public/${relative}`
    const digest = sha256File(file)
    if (relative.startsWith('fonts/') && relative.endsWith('.ttf')) {
      const terms = fontLicense(root, relative)
      const recorded = expected.get(relative)
      const notice = terms ? noticeRecord(root, terms.notice) : null
      const hashAgrees = recorded ? recorded.sha256 === digest : true
      const version = recorded?.version ?? readOpenTypeVersion(readFileSync(file))
      const source = recorded?.source ?? null
      const license = recorded?.license ?? terms?.license ?? null
      const gap = !license ? 'font_license_unmapped'
        : !notice ? 'font_notice_not_in_package'
          : !hashAgrees ? 'source_hash_mismatch'
            : !version ? 'font_version_unmapped'
              : !source ? 'font_source_unmapped' : null
      fonts.push({
        path: repoPath,
        version,
        sha256: digest,
        source,
        recordedSha256: recorded?.sha256 ?? null,
        license,
        notices: notice ? [notice] : [],
        distribution: 'renderer_package_input',
        traceable: gap === null,
        gap,
      })
      continue
    }
    if (relative.startsWith('branding/')) {
      icons.push({
        path: repoPath,
        version: projectVersion,
        sha256: digest,
        source: 'docs/BRANDING.md',
        ...attribution,
        distribution: 'renderer_package_input',
        traceable: true,
        thirdParty: false,
      })
      continue
    }
    if (relative.startsWith('color-fixtures/')) {
      other.push({ path: repoPath, sha256: digest, bytes: statSync(file).size, text: () => readFileSync(file, 'utf8') })
    }
  }
  for (const file of walk(path.join(root, 'frontend/design-desktop/assets/branding'))) {
    const relative = path.relative(root, file).split(path.sep).join('/')
    icons.push({
      path: relative,
      version: projectVersion,
      sha256: sha256File(file),
      source: 'docs/BRANDING.md',
      ...attribution,
      distribution: 'asar_asset_input',
      traceable: true,
      thirdParty: false,
    })
  }
  const licenseInputs = [
    ...attribution.notices.map(({path: name}) => ({ path: name, full: path.join(root, name) })),
    { path: 'frontend/design-desktop/third-party-notices/cargo/moxcms/0.8.1/LICENSE.md', full: path.join(root, 'frontend/design-desktop/third-party-notices/cargo/moxcms/0.8.1/LICENSE.md') },
    { path: 'frontend/design-desktop/third-party-notices/cargo/moxcms/0.8.1/LICENSE-APACHE.md', full: path.join(root, 'frontend/design-desktop/third-party-notices/cargo/moxcms/0.8.1/LICENSE-APACHE.md') },
  ].filter(item => existsSync(item.full)).map(item => ({
    path: item.path,
    sha256: sha256File(item.full),
    bytes: statSync(item.full).size,
    text: () => readFileSync(item.full, 'utf8'),
  }))
  const provenance = other.find(item => item.path.endsWith('/PROVENANCE.json'))
  const colorFixtures = assessColorFixtures([...other, ...licenseInputs], {
    provenanceSha256: provenance?.sha256 ?? null,
    version: projectVersion,
  }).map(item => ({ ...item, distribution: 'renderer_package_input' }))
  const unresolvedPackageInputs = colorFixtures.filter(item => !item.traceable)
  return { fonts, icons, colorFixtures, unresolvedPackageInputs, fidelityFilesExcluded }
}

function buildFfmpeg(root) {
  const base = 'frontend/design-desktop/vendor/ffmpeg/linux-x64'
  const binary = path.join(root, base, 'ffmpeg')
  const sourcePath = path.join(root, base, 'source.json')
  if (!existsSync(binary) || !existsSync(sourcePath)) {
    return { traceable: false, gap: 'linux_ffmpeg_missing' }
  }
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'))
  const notices = []
  for (const name of ['LICENSE.txt', 'BUILD.txt', 'COPYING.GPLv2', 'COPYING.GPLv3', 'COPYING.LGPLv2.1', 'COPYING.LGPLv3', 'x264-COPYING', 'libvpx-LICENSE', 'source.json']) {
    notices.push(noticeRecord(root, `${base}/${name}`))
  }
  const sources = (source.sources ?? []).map(item => {
    const relative = `${base}/${item.file}`
    const digest = sha256File(path.join(root, relative))
    return { path: relative, version: item.version, sha256: digest, recordedSha256: item.sha256, matchesRecord: digest === item.sha256 }
  })
  const binarySha = sha256File(binary)
  return {
    path: `${base}/ffmpeg`,
    version: source.version,
    sha256: binarySha,
    recordedSha256: source.sha256,
    license: source.license,
    source: `${base}/source.json`,
    notices,
    correspondingSource: sources,
    otherPlatforms: ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'win32-x64', 'win32-arm64'].map(triple => ({
      triple,
      binary: null,
      status: 'not_vendored_readme_only',
    })),
    distribution: 'extra_resource_bin',
    traceable: binarySha === source.sha256 && sources.every(item => item.matchesRecord) && notices.length === 9,
    gap: null,
  }
}

function hashElectronDist(directory) {
  if (!directory || !existsSync(directory)) return null
  const files = walk(directory).map(file => ({
    path: path.relative(directory, file).split(path.sep).join('/'),
    sha256: sha256File(file),
    bytes: statSync(file).size,
  }))
  const license = files.find(file => file.path === 'LICENSE')
  const chromium = files.find(file => file.path === 'LICENSES.chromium.html')
  const binary = files.find(file => file.path === 'electron' || file.path === 'electron.exe' || file.path === 'Electron.app/Contents/MacOS/Electron')
  const versionFile = files.find(file => file.path === 'version')
  const version = versionFile ? readFileSync(path.join(directory, 'version'), 'utf8').trim() : null
  const chromiumFfmpeg = files.find(file => file.path === 'libffmpeg.so' || file.path.endsWith('/libffmpeg.so') || file.path.endsWith('/Libraries/libffmpeg.dylib') || file.path === 'ffmpeg.dll') ?? null
  return {
    directory,
    version,
    files,
    binary,
    notices: [license, chromium].filter(Boolean),
    chromiumFfmpeg,
    chromiumFfmpegNote: 'Electron Chromium FFmpeg is a runtime distribution component, separate from the vendored GPL command-line ffmpeg under frontend/design-desktop/vendor/ffmpeg.',
    traceable: Boolean(binary && license && chromium && version),
    distribution: 'electron_runtime_zip_unpacked',
    signedFutureoxPackage: false,
  }
}

function align(value, alignment) {
  return value + (alignment - (value % alignment)) % alignment
}

export function asarFromFiles(files) {
  const header = { files: {} }
  let cursor = 0
  for (const file of files) {
    const parts = file.path.split('/')
    let node = header
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} }
      node = node.files[part]
    }
    node.files[parts.at(-1)] = { offset: String(cursor), size: file.bytes.length }
    cursor += file.bytes.length
  }
  const json = Buffer.from(JSON.stringify(header))
  const payload = align(4 + json.length, 4)
  const headerPickle = Buffer.alloc(4 + payload)
  headerPickle.writeUInt32LE(payload, 0)
  headerPickle.writeInt32LE(json.length, 4)
  json.copy(headerPickle, 8)
  const sizePickle = Buffer.alloc(8)
  sizePickle.writeUInt32LE(4, 0)
  sizePickle.writeUInt32LE(headerPickle.length, 4)
  return Buffer.concat([sizePickle, headerPickle, ...files.map(file => file.bytes)])
}

export function openAsar(buffer) {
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
      if (info.files) visit(info, relative)
      else if (info.unpacked) entries.push({ path: relative, unpacked: true, sha256: null, bytes: null, offset: null, size: null })
      else {
        const size = Number(info.size)
        const offset = Number(info.offset)
        const start = dataStart + offset
        const slice = buffer.subarray(start, start + size)
        entries.push({
          path: relative,
          unpacked: false,
          sha256: sha256(slice),
          bytes: size,
          offset,
          size,
          invalid: !Number.isSafeInteger(size) || !Number.isSafeInteger(offset) || size < 0 || offset < 0 || start + size > buffer.length,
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
      const start = dataStart + entry.offset
      return buffer.subarray(start, start + entry.size)
    },
  }
}

export function readAsarEntries(buffer) {
  const opened = openAsar(buffer)
  if (!opened) return null
  return opened.entries.map(entry => (
    entry.unpacked
      ? { path: entry.path, unpacked: true, sha256: null }
      : { path: entry.path, unpacked: false, sha256: entry.sha256, bytes: entry.bytes }
  ))
}

function classifyRelease(root, releaseDir, knownHashes) {
  if (!releaseDir || !existsSync(releaseDir)) {
    return { present: false, files: [], unmapped: [], note: 'no release bundle to map' }
  }
  const files = []
  for (const file of walk(releaseDir)) {
    const relative = path.relative(releaseDir, file).split(path.sep).join('/')
    const isAsar = relative.endsWith('app.asar') || path.basename(relative) === 'app.asar'
    // Stream ordinary files (notably the 200+ MiB Electron framework) instead
    // of keeping one full buffer alive while hashing the bundle.
    const bytes = isAsar ? readFileSync(file) : null
    const digest = bytes ? sha256(bytes) : sha256File(file)
    const size = bytes ? bytes.length : statSync(file).size
    const record = { path: relative, sha256: digest, bytes: size, matchesPackageInput: knownHashes.get(digest) ?? null }
    if (bytes) {
      const entries = readAsarEntries(bytes)
      record.asarEntries = entries?.map(entry => ({ ...entry, matchesPackageInput: knownHashes.get(entry.sha256) ?? null })) ?? null
    }
    files.push(record)
  }
  const unmapped = []
  for (const file of files) {
    if (file.asarEntries) {
      for (const entry of file.asarEntries) if (!entry.unpacked && !entry.matchesPackageInput) unmapped.push(`${file.path}:${entry.path}`)
      continue
    }
    if (!file.matchesPackageInput) unmapped.push(file.path)
  }
  return {
    present: files.length > 0,
    files,
    unmapped,
    note: files.length ? 'release_directory_hashed' : 'release_directory_empty',
  }
}

function publishedNativeTargets(root, verification) {
  const git = args => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    if (result.status !== 0) throw new Error('Cannot read Git identity for the release source')
    return result.stdout.trim()
  }
  const [commit, tree] = git(['rev-parse', 'HEAD', 'HEAD^{tree}']).split(/\r?\n/)
  if (commit !== verification.sourceCommit || tree !== verification.sourceGitTree ||
      git(['status', '--porcelain=v1', '--untracked-files=no'])) {
    throw new Error('Release source must match the recorded Git commit and tree with clean tracked files')
  }
  const targets = verification.build?.nativeTargets
  if (!Array.isArray(targets) || targets.length === 0 ||
      targets.some(target => typeof target !== 'string' ||
        !/^[a-z0-9_]+-[a-z0-9_-]+(?:\.\d+)*$/.test(target) || target.startsWith('wasm32-'))) {
    throw new Error('Invalid native targets in the release verification record')
  }
  // cargo-zigbuild appends a glibc version to a Rust target triple.
  return [...new Set(targets.map(target => target.replace(/(?:\.\d+)+$/, '')))]
}

export function verifyPublishedRuntime(packageReport, verification, installerPath = null) {
  const item = verification.packages?.[packageReport?.triple]
  if (packageReport?.producedFrom !== 'release_package_bytes' || !item) {
    throw new Error('No published runtime record matches the package')
  }
  const recordedHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  if (typeof item.filename !== 'string' || !item.filename || !recordedHash(item.sha256)) {
    throw new Error('Invalid installer identity in the release verification record')
  }
  const verify = (file, hash, name) => {
    if (!recordedHash(hash) || !file || file.sha256 !== hash) {
      throw new Error(`Published runtime hash mismatch for ${name}`)
    }
    return file.path
  }
  const files = packageReport.census.files
  const archive = files.find(file => file.role === 'app-asar' && file.origin === 'file')
  const matchedFiles = [verify(archive, item.appAsarSha256, 'app.asar')]
  const kernels = files.filter(file => file.kind === 'wasm' && file.path.startsWith(`${archive.path}/renderer/`) &&
    /^design_kernel_bg(?:-[a-zA-Z0-9_-]+)?\.wasm$/.test(path.posix.basename(file.path)))
  if (!kernels.length) throw new Error('Published runtime is missing the design kernel WASM')
  for (const kernel of kernels) matchedFiles.push(verify(kernel, item.kernelWasmSha256, kernel.path))

  const resourcePrefix = path.posix.dirname(archive.path) + '/'
  const expectedNative = Object.entries(item.nativeSha256 ?? {})
  if (!expectedNative.length || expectedNative.some(([name]) => !/^(?:bin|sidecar)\/[a-zA-Z0-9._-]+$/.test(name))) {
    throw new Error('Invalid native paths in the release verification record')
  }
  for (const [name, digest] of expectedNative) {
    const packaged = files.find(file => file.path === resourcePrefix + name && file.role === 'binary')
    matchedFiles.push(verify(packaged, digest, name))
  }
  for (const binary of packageReport.native) {
    if (!matchedFiles.includes(binary.packagePath)) throw new Error(`Published runtime record omits ${binary.packagePath}`)
  }
  return {
    version: verification.version,
    sourceCommit: verification.sourceCommit,
    sourceGitTree: verification.sourceGitTree,
    platform: packageReport.triple,
    rustTarget: packageReport.target,
    recordedInstaller: { filename: item.filename, sha256: item.sha256 },
    ...(installerPath ? { verifiedInstaller: verifyPublishedInstallerFile(installerPath, verification, packageReport.triple) } : {}),
    matchedFiles,
  }
}

export function buildComponentInventory({
  root = repo,
  releaseDir = path.join(desktop, 'release'),
  bundleDir = null,
  electronDist = process.env.FUTUREOX_ELECTRON_DIST || null,
  skipCargo = false,
  releaseVerification = null,
  installerPath = null,
} = {}) {
  if (installerPath && !releaseVerification) throw new Error('--installer requires --release-verification')
  const inspectDir = bundleDir ?? releaseDir
  const nativeTargets = releaseVerification ? publishedNativeTargets(root, releaseVerification) : null
  const licenseInventory = JSON.parse(readFileSync(path.join(root, UI_LICENSE_INVENTORY), 'utf8'))
  const notices = licenseInventory.packages.map(item => {
    const file = path.join(root, 'frontend/design-client/public/licenses', item.file)
    const present = existsSync(file)
    const digest = present ? sha256File(file) : null
    return { package: item.package, version: item.version, license: item.license, file: item.file, sha256: digest, matchesInventory: present && digest === item.sha256 }
  })
  const referenceNotices = (licenseInventory.referenceImplementations ?? []).map(item => {
    const file = path.join(root, 'frontend/design-client/public/licenses', item.file)
    const present = existsSync(file)
    const digest = present ? sha256File(file) : null
    return { project: item.project, version: item.commit, source: item.source, license: item.license, file: item.file, sha256: digest, matchesInventory: present && digest === item.sha256 }
  })
  const mcpFiles = walk(path.join(root, 'frontend/design-mcp/src'))
    .filter(file => file.endsWith('.mjs'))
    .map(file => ({ path: path.relative(root, file).split(path.sep).join('/'), sha256: sha256File(file) }))
  const javascript = buildJavaScript(root)
  const rust = skipCargo ? { status: 'not_run', errors: [], crates: [], notDistributed: [], lockfilePackages: parseCargoLock(readFileSync(path.join(root, 'design-studio/Cargo.lock'), 'utf8')).length } : buildRust(root, nativeTargets)
  const assets = buildFontsAndPublic(root)
  const ffmpeg = buildFfmpeg(root)
  const electronVersion = JSON.parse(readFileSync(path.join(root, 'frontend/design-desktop/package.json'), 'utf8')).devDependencies.electron
  const electronDistReport = hashElectronDist(electronDist)
  const attribution = projectAttribution(root)
  const hostRoot = path.join(root, 'frontend/design-desktop/src')
  const shipHost = packageSourceFilter(hostRoot)
  const hostFiles = walk(hostRoot).filter(shipHost).map(file => ({
    path: path.relative(root, file).split(path.sep).join('/'),
    sha256: sha256File(file),
    ...attribution,
    distribution: 'asar_source_input',
    traceable: true,
    thirdParty: false,
  }))
  const knownHashes = new Map()
  function remember(component) {
    if (component?.sha256) knownHashes.set(component.sha256, component.path ?? component.package ?? component.id ?? null)
    for (const notice of component?.notices ?? []) knownHashes.set(notice.sha256, notice.path)
  }
  for (const component of [...assets.fonts, ...assets.icons, ...hostFiles, ...mcpFiles, ...assets.unresolvedPackageInputs]) remember(component)
  remember(ffmpeg)
  for (const source of ffmpeg.correspondingSource ?? []) knownHashes.set(source.sha256, source.path)
  const release = classifyRelease(root, inspectDir, knownHashes)
  const described = release.present ? describePackage(inspectDir) : null
  const nativeBinaries = NATIVE_BINARIES.map(binary => {
    const candidates = [
      bundleDir ? path.join(bundleDir, binary.path) : null,
      path.join(root, 'frontend/design-desktop/dist', binary.path),
      inspectDir ? path.join(inspectDir, 'resources', binary.path) : null,
    ].filter(Boolean)
    const present = candidates.find(candidate => existsSync(candidate))
    return {
      ...binary,
      sha256: present ? sha256File(present) : null,
      status: present ? 'hashed_build_output' : 'not_built',
      traceable: false,
    }
  })
  const located = bundleDir
    ? locateDesktopBundle(bundleDir, { root, electronDist })
    : locateElectronPackage(releaseDir)
  const fromPackage = located?.packageDir
    ? inventoryFromPackageBytes({
      root,
      layout: located,
      openAsar,
      rust,
      javascript,
      sourceFonts: assets.fonts,
      declaredElectronVersion: electronVersion,
      nativeTargets,
      supplementalLicenses: releaseVerification && root !== repo
        ? JSON.parse(readFileSync(path.join(repo, UI_LICENSE_INVENTORY), 'utf8')).packages
        : [],
    })
    : located?.rejected
      ? {
        producedFrom: 'rejected',
        reason: located.rejected,
        releaseAcceptance: 'not_closed',
        formalSignedPackage: 'not_supplied',
        signature: 'not_run',
      }
      : null
  const traceableThirdPartyComponents = [
    ...rust.crates.filter(crate => crate.thirdParty && crate.traceable),
    ...javascript.distributed.filter(item => item.traceable),
    ...assets.fonts.filter(item => item.traceable),
    ...(ffmpeg.traceable ? [ffmpeg] : []),
  ].length
  const gaps = [
    ...rust.crates.filter(crate => crate.thirdParty && !crate.traceable).map(crate => ({ kind: 'rust', id: crate.id, gap: crate.gap, platforms: crate.platforms })),
    ...javascript.distributed.filter(item => !item.traceable).map(item => ({ kind: 'javascript', id: item.package, gap: item.gap })),
    ...assets.fonts.filter(item => !item.traceable).map(item => ({ kind: 'font', id: item.path, gap: item.gap })),
    ...assets.unresolvedPackageInputs.map(item => ({ kind: 'package_input', id: item.path, gap: item.gap })),
    ...nativeBinaries.map(item => ({ kind: 'native_binary', id: item.path, gap: item.status })),
    { kind: 'signed_release', id: 'formal-installer', gap: 'not_supplied' },
    electronDistReport?.traceable ? null : { kind: 'electron', id: electronVersion, gap: electronDist ? 'electron_dist_untraceable' : 'chromium_binary_not_in_checkout' },
  ].filter(Boolean)
  const producedFrom = fromPackage?.producedFrom === 'release_package_bytes'
    ? 'release_package_bytes'
    : fromPackage?.producedFrom === 'staged_bundle_bytes'
      ? 'staged_bundle_bytes'
      : (fromPackage?.producedFrom ?? 'packaging_inputs')
  const scope = producedFrom === 'release_package_bytes'
    ? 'unsigned_release_package_bytes'
    : producedFrom === 'staged_bundle_bytes'
      ? 'staged_desktop_bundle_bytes_not_a_signed_installer'
      : (release.present ? 'release_directory_hashed_not_a_signed_installer' : 'packaging_inputs_not_a_signed_release')
  const thirdPartyNoticesDocument = buildThirdPartyNoticesTrace(root)
  return {
    schema: 3,
    issue: 88,
    classification: 'release_prep',
    confirmedRuntimeFault: false,
    producedFrom,
    scope,
    fromPackage,
    thirdPartyNoticesDocument: {
      path: thirdPartyNoticesDocument.path,
      present: thirdPartyNoticesDocument.present,
      sha256: thirdPartyNoticesDocument.sha256,
      bytes: thirdPartyNoticesDocument.bytes,
      sections: thirdPartyNoticesDocument.sections,
    },
    ...(releaseVerification ? { publishedRuntime: verifyPublishedRuntime(fromPackage, releaseVerification, installerPath) } : {}),
    releaseAcceptance: 'not_closed',
    formalSignedPackage: 'not_supplied',
    macElectronMetal: 'not_run',
    releaseDirectory: release.present ? path.relative(root, inspectDir) : null,
    notDistribution: {
      cargoLockNameEntries: rust.lockfilePackages,
      note: 'Cargo.lock name entries are build inputs. They are not the files inside a release package.',
      notDistributedLockPackages: rust.notDistributed?.length ?? null,
    },
    electron: {
      version: electronVersion,
      chromiumBinaryHashed: Boolean(electronDistReport?.binary),
      declaredIn: 'devDependencies',
      npmPackageDistributed: false,
      note: electronDistReport
        ? 'Unpacked Electron distribution hashed. This is not a signed Futureox installer.'
        : 'package.json names the Electron version. This checkout did not hash a packaged Chromium binary.',
      distribution: electronDistReport,
    },
    notices,
    referenceNotices,
    designMcpSourceCount: mcpFiles.length,
    designMcpSources: mcpFiles,
    packageResources: described
      ? {
          status: described.resources.status,
          evidenceKind: described.evidence.kind,
          formalRelease: false,
          signature: 'not_run',
          profile: described.evidence.profile,
          packageSha256: described.identity.sha256,
          installRoot: described.resources.installRoot,
          counts: described.resources.counts,
          entries: described.resources.entries,
          declaredVersusBytes: described.resources.declaredVersusBytes.status,
        }
      : { status: 'not_run', reason: 'no release bundle to map', formalRelease: false, entries: [] },
    designMcpLicense: attribution.notices[0],
    designMcpNotices: attribution.notices,
    ffmpeg,
    javascript,
    rust,
    fonts: assets.fonts,
    icons: assets.icons,
    colorFixtures: assets.colorFixtures,
    withheldFromPackage: WITHHELD_PUBLIC.map(([relative, reason]) => ({
      path: relative,
      reason,
      sha256: existsSync(path.join(root, relative)) ? sha256File(path.join(root, relative)) : null,
      distribution: 'withheld_from_package',
      traceable: false,
    })),
    hostSourceInputs: hostFiles.length,
    unresolvedPackageInputs: assets.unresolvedPackageInputs,
    fidelityFilesExcluded: assets.fidelityFilesExcluded,
    nativeBinaries,
    releaseFiles: release,
    unmappedReleaseFiles: release.present ? release.unmapped : 'no release bundle to map',
    measurement: {
      environment: `${process.platform}/${process.arch}`,
      traceableThirdPartyComponents,
      distributedRustCrates: rust.crates.filter(crate => crate.thirdParty).length,
      distributedRustCratesWithNoticeText: rust.crates.filter(crate => crate.thirdParty && crate.traceable).length,
      lockfilePackages: rust.lockfilePackages,
      javascriptDistributed: javascript.distributed.length,
      javascriptDistributedWithNotice: javascript.distributed.filter(item => item.traceable).length,
      javascriptDevelopmentOnly: javascript.developmentOnly.length,
      fontsTraceable: assets.fonts.filter(item => item.traceable).length,
      iconsTraceable: assets.icons.filter(item => item.traceable).length,
      electronDistributionFiles: electronDistReport?.files.length ?? 0,
      nativeBinariesHashed: nativeBinaries.filter(item => item.sha256).length,
      gaps: gaps.length,
    },
    gaps,
  }
}

export function supplementalNoticeProblems(packageReport) {
  if (!packageReport || (packageReport.producedFrom !== 'release_package_bytes' && packageReport.producedFrom !== 'staged_bundle_bytes')) {
    return ['inventory was not produced from package bytes']
  }
  const problems = []
  const crates = [...(packageReport.rust?.distributed ?? []), ...(packageReport.rust?.buildOnly ?? [])]
  for (const crate of crates) {
    const marker = `/cargo/${crate.name}/${crate.version}/source.json`
    const listed = (packageReport.census?.files ?? []).find(file => file.path.includes(marker))
    if (!listed) continue
    const full = listed.diskPath ?? path.join(packageReport.packageDir, listed.path)
    if (!existsSync(full)) {
      problems.push(`${crate.id} source.json missing on disk`)
      continue
    }
    const raw = readFileSync(full)
    if (sha256(raw) !== listed.sha256) problems.push(`${crate.id} source.json hash`)
    let source
    try {
      source = JSON.parse(raw.toString('utf8'))
    } catch {
      problems.push(`${crate.id} source.json unreadable`)
      continue
    }
    if (source.spdx !== crate.license) problems.push(`${crate.id} spdx`)
    for (const entry of source.files ?? []) {
      const notice = (crate.notices ?? []).find(item => item.packagePath?.endsWith(`/${entry.file}`))
      if (!notice || notice.sha256 !== entry.sha256) problems.push(`${crate.id} ${entry.file}`)
    }
  }
  return problems
}

export function auditReleasePackageProblems(report, { releaseVerification = null, allowStagedBundle = false, root = null } = {}) {
  const packageProblems = []
  const validSource = report?.producedFrom === 'release_package_bytes' ||
    (allowStagedBundle && report?.producedFrom === 'staged_bundle_bytes')
  if (!validSource) {
    packageProblems.push('inventory was not read from release package bytes')
    return packageProblems
  }
  const verified = verifyPackageByteInventory(report.fromPackage, openAsar)
  if (!verified.ok) packageProblems.push(`package byte verification failed (${verified.mismatches?.length ?? 0})`)
  const traceability = verifyBundleComponentTraceability(report.fromPackage, openAsar, { root, bytesVerified: verified })
  if (!traceability.ok) {
    packageProblems.push(`component notice traceability failed (${traceability.problems.length}): ${traceability.problems.slice(0, 8).map(item => `${item.id}:${item.reason}`).join('; ')}`)
  }
  const supplemental = supplementalNoticeProblems(report.fromPackage)
  if (supplemental.length) packageProblems.push(`supplemental license record mismatch: ${supplemental.slice(0, 8).join('; ')}`)
  if (releaseVerification) {
    const requiredCargo = new Set([report.fromPackage.target, WASM_TREE.target])
    for (const error of report.rust?.errors ?? []) {
      if (requiredCargo.has(error.platform)) packageProblems.push(`could not resolve the recorded Cargo target ${error.platform}`)
    }
  }
  const unclassified = report.fromPackage.census?.unclassified ?? []
  if (unclassified.length) {
    packageProblems.push(`unclassified or excluded files in package (${unclassified.length}): ${unclassified.slice(0, 8).map(item => item.path).join('; ')}`)
  }
  const blocking = (report.fromPackage.gaps ?? []).filter(gap => gap.kind !== 'signature' && gap.kind !== 'platform')
  if (blocking.length) {
    packageProblems.push(`license or classification gaps remain (${blocking.length}): ${blocking.slice(0, 12).map(item => `${item.kind}:${item.id}:${item.gap}`).join('; ')}`)
  }
  const summary = report.fromPackage.summary
  if (!summary.electronBinary) packageProblems.push('electron binary')
  if (summary.electronNotices < 2) packageProblems.push('electron notices')
  if (summary.javascriptBundles < 1) packageProblems.push('javascript bundles')
  if (summary.javascriptPackagesWithNotice < 1) packageProblems.push('javascript notices')
  if (summary.javascriptDevelopmentOnly < 1) packageProblems.push('development dependency list')
  if (summary.javascriptDevelopmentLeaked > 0) packageProblems.push('development dependency leaked into the package')
  if (summary.rustDistributedWithNotice < 1) packageProblems.push('rust notices')
  if (summary.lockPackagesNotInPackage < 1) packageProblems.push('lockfile names were not distinguished from the package')
  if (summary.nativeBinaries < 1) packageProblems.push('native binaries')
  if (summary.wasmFiles < 1) packageProblems.push('wasm')
  if (summary.fonts < 1) packageProblems.push('fonts')
  if (summary.icons < 1) packageProblems.push('icons')
  if (report.fromPackage.platform === 'linux' && report.fromPackage.arch === 'x64' && summary.vendorFfmpeg !== 'traceable') packageProblems.push('vendored ffmpeg')
  return packageProblems
}

export { buildThirdPartyNoticesTrace, locateDesktopBundle, stagedDesktopBundleLayout, verifyBundleComponentTraceability }

export function runComponentInventoryCli(argv = process.argv) {
  const option = name => {
    const prefix = `${name}=`
    const value = argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
    if (value === '') throw new Error(`Missing path for ${name}`)
    return value
  }
  const root = path.resolve(option('--source-root') ?? repo)
  const bundleDirOpt = option('--bundle-dir')
  const releaseDirOpt = option('--release-dir')
  const verificationPath = option('--release-verification')
  const installerPath = option('--installer')
  const verificationBytes = verificationPath ? readFileSync(verificationPath) : null
  const releaseVerification = verificationBytes ? JSON.parse(verificationBytes.toString('utf8')) : null
  if (verificationPath && (!releaseVerification || typeof releaseVerification !== 'object' || Array.isArray(releaseVerification))) {
    throw new Error('Expected a release verification record object')
  }
  if (argv.includes('--write-notices')) {
    if (verificationPath || installerPath) throw new Error('Cannot write notices during published release verification')
    const result = materializeCargoNotices(root)
    console.log(JSON.stringify({ wrote: result.written.length, errors: result.errors }, null, 2))
    if (result.errors.length) process.exit(1)
  }
  const report = buildComponentInventory({
    root,
    bundleDir: bundleDirOpt ? path.resolve(bundleDirOpt) : null,
    releaseDir: releaseDirOpt ? path.resolve(releaseDirOpt) : path.join(root, 'frontend/design-desktop/release'),
    electronDist: option('--electron-dist') ?? process.env.FUTUREOX_ELECTRON_DIST ?? null,
    releaseVerification,
    installerPath,
  })
  if (report.publishedRuntime && verificationBytes) {
    report.publishedRuntime.verificationRecordSha256 = sha256(verificationBytes)
  }
  const writeReport = option('--write-report')
  if (writeReport) writeFileSync(writeReport, `${JSON.stringify(report, null, 2)}\n`)
  const broken = [...report.notices, ...(report.referenceNotices ?? [])].filter(item => !item.matchesInventory)
  const requirePackage = argv.includes('--require-package') || argv.includes('--require-bundle')
  const packageProblems = requirePackage
    ? auditReleasePackageProblems(report, { releaseVerification, allowStagedBundle: Boolean(bundleDirOpt), root })
    : []
  const output = {
    producedFrom: report.producedFrom,
    scope: report.scope,
    releaseAcceptance: report.releaseAcceptance,
    formalSignedPackage: report.formalSignedPackage,
    publishedRuntime: report.publishedRuntime,
    macElectronMetal: report.macElectronMetal,
    signature: report.fromPackage?.signature ?? 'not_run',
    thirdPartyNoticesDocument: report.thirdPartyNoticesDocument,
    otherPlatformBinaries: report.fromPackage?.otherPlatformBinaries ?? null,
    measurement: report.measurement,
    fromPackage: report.fromPackage?.summary ?? null,
    notDistribution: report.fromPackage?.notDistribution?.note ?? report.notDistribution,
    electron: report.fromPackage?.electron
      ? { version: report.fromPackage.electron.version, binary: report.fromPackage.electron.binary, notices: report.fromPackage.electron.notices, chromiumFfmpeg: report.fromPackage.electron.chromiumFfmpeg }
      : { version: report.electron.version, chromiumBinaryHashed: report.electron.chromiumBinaryHashed, note: report.electron.note },
    ffmpeg: report.fromPackage?.vendor?.ffmpeg
      ? { version: report.fromPackage.vendor.ffmpeg.version, sha256: report.fromPackage.vendor.ffmpeg.binary?.sha256 ?? null, license: report.fromPackage.vendor.ffmpeg.license, traceable: report.fromPackage.vendor.ffmpeg.traceable }
      : { version: report.ffmpeg.version, sha256: report.ffmpeg.sha256, license: report.ffmpeg.license, traceable: report.ffmpeg.traceable },
    javascriptDistributed: (report.fromPackage?.javascript.packages ?? report.javascript.distributed).map(item => ({ package: item.package, version: item.version, license: item.license, traceable: item.traceable })),
    javascriptDevelopmentOnly: report.fromPackage?.javascript.developmentOnly ?? report.javascript.developmentOnly,
    rustGaps: (report.fromPackage?.rust.distributed ?? report.rust.crates).filter(crate => crate.thirdParty && !crate.traceable).map(crate => crate.id),
    notices: report.notices.map(item => ({ package: item.package, version: item.version, license: item.license, matchesInventory: item.matchesInventory })),
    referenceNotices: (report.fromPackage?.referenceNotices ?? report.referenceNotices ?? []).map(item => ({
      project: item.id ?? item.project,
      version: item.version,
      license: item.license,
      traceable: item.traceable ?? item.matchesInventory,
    })),
    gaps: report.fromPackage?.gaps?.length ?? report.gaps.length,
    packageProblems,
  }
  console.log(JSON.stringify(output, null, 2))
  return { exitCode: broken.length || packageProblems.length ? 1 : 0, report, output }
}

const invoked = isMainScript(import.meta.url)
if (invoked) {
  const { exitCode } = runComponentInventoryCli(process.argv)
  process.exit(exitCode)
}
