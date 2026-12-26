// Host-owned Core vs Offline Extension Font Pack partitioning and SHA-256
// fail-closed runtime resolution (`design-app://app/fonts/...`).
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { cp, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const CORE_RENDERER_FONT_FAMILIES = Object.freeze([
  'inter',
  'abeezee',
  'dejavu',
])

const CORE_FAMILY_SET = new Set(CORE_RENDERER_FONT_FAMILIES)
const CORE_ROOT_FONT_FILES = new Set([
  'fonts/NotoSansSC.ttf',
  'fonts/OFL.txt',
  'fonts/README.md',
  'fonts/source.json',
])
const MAX_EXTENSION_FONT_BYTES = 20 * 1024 * 1024
const MAX_FONT_PATH_SEGMENTS = 10
const FONT_FAMILY_RE = /^[A-Za-z0-9_-]+$/
const FONT_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/

function normalizeFontRelPath(value) {
  if (typeof value !== 'string') return null
  const raw = value.replaceAll('\\', '/')
  const parts = raw.split('/').filter(segment => segment !== '' && segment !== '.')
  if (parts.includes('..')) return null
  return parts.join('/')
}

/**
 * True when a renderer-relative path (`fonts/<family>/...`) belongs to the
 * detachable offline font extension pack rather than the core UI/fallback set.
 */
export function isExtensionFontPath(relativePath) {
  const normalized = normalizeFontRelPath(String(relativePath ?? ''))
  if (!normalized || !normalized.startsWith('fonts/')) return false
  if (CORE_ROOT_FONT_FILES.has(normalized)) return false
  const parts = normalized.split('/')
  if (parts.length < 2) return false
  const family = parts[1]
  if (parts.length === 2) {
    // Only directory entries for extension families are filtered at depth 2;
    // stray top-level files (e.g. `fonts/extra.ttf`) are not family dirs.
    if (family.includes('.')) return false
    return !CORE_FAMILY_SET.has(family.toLowerCase())
  }
  return !CORE_FAMILY_SET.has(family.toLowerCase())
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function walkRegularFiles(rootDir, currentDir = rootDir) {
  if (!existsSync(currentDir)) return []
  const out = []
  for (const entry of readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(currentDir, entry.name)
    const info = lstatSync(full)
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link in font directory: ${full}`)
    }
    if (info.isDirectory()) {
      out.push(...walkRegularFiles(rootDir, full))
    } else if (info.isFile()) {
      const rel = path.relative(rootDir, full).split(path.sep).join('/')
      out.push({ full, rel: `fonts/${rel}`, bytes: info.size })
    }
  }
  return out
}

/**
 * Measure core vs extension font byte budgets in `public/fonts` and build a
 * deterministic SHA-256 manifest for the offline font extension pack.
 */
export function buildOfflineFontPackManifest(publicFontsDir) {
  const resolved = path.resolve(publicFontsDir)
  const all = walkRegularFiles(resolved)
  const entries = []
  let coreBytes = 0
  let coreFontFiles = 0
  let extensionBytes = 0
  let extensionFontFiles = 0

  for (const item of all) {
    const isTtf = item.rel.endsWith('.ttf')
    if (isSafeManifestEntryPath(item.rel)) {
      const data = readFileSync(item.full)
      const sha256 = sha256Buffer(data)
      if (isTtf) {
        extensionBytes += item.bytes
        extensionFontFiles += 1
      }
      entries.push({
        path: item.rel,
        family: item.rel.split('/')[1],
        bytes: item.bytes,
        sha256,
        kind: isTtf ? 'font' : 'notice',
      })
    } else if (isTtf && (CORE_ROOT_FONT_FILES.has(item.rel) || CORE_FAMILY_SET.has((item.rel.split('/')[1] ?? '').toLowerCase()))) {
      coreBytes += item.bytes
      coreFontFiles += 1
    }
  }

  const digestInput = entries.map(e => `${e.path}:${e.bytes}:${e.sha256}`).join('\n')
  return {
    schema: 1,
    format: 'futureox-offline-font-pack',
    coreFamilies: [...CORE_RENDERER_FONT_FAMILIES],
    summary: {
      coreFontFiles,
      coreBytes,
      extensionFontFiles,
      extensionBytes,
      totalEntries: entries.length,
    },
    packSha256: sha256Buffer(Buffer.from(digestInput, 'utf8')),
    entries,
  }
}

/**
 * Materialize an authenticated offline font extension pack directory containing
 * `manifest.json` and regular `fonts/<family>/...` files + OFL notices.
 */
export async function stageOfflineFontPack({ publicFontsDir, outputDir }) {
  const sourceRoot = path.resolve(publicFontsDir)
  const targetRoot = path.resolve(outputDir)
  if (targetRoot === sourceRoot || targetRoot.startsWith(sourceRoot + path.sep)) {
    throw new Error('Offline font pack outputDir must be separate from publicFontsDir')
  }
  const manifest = buildOfflineFontPackManifest(sourceRoot)
  await rm(targetRoot, { recursive: true, force: true })
  await mkdir(targetRoot, { recursive: true })
  for (const entry of manifest.entries) {
    const relWithinFonts = entry.path.slice('fonts/'.length)
    const src = path.join(sourceRoot, ...relWithinFonts.split('/'))
    const dst = path.join(targetRoot, ...entry.path.split('/'))
    await mkdir(path.dirname(dst), { recursive: true })
    await cp(src, dst)
  }
  await writeFile(path.join(targetRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return manifest
}

// Cache the parsed index for one manifest. A same-size rewrite can preserve
// both the inode and modification time, so always verify the source bytes.
let manifestIndex

function isSafeManifestEntryPath(value) {
  if (typeof value !== 'string' || !value || value.length > 512 || !value.startsWith('fonts/') || value.includes('\\')) {
    return false
  }
  const segments = value.split('/')
  if (segments.length < 3 || segments.length > MAX_FONT_PATH_SEGMENTS) return false
  if (segments[0] !== 'fonts' || !FONT_FAMILY_RE.test(segments[1])) return false
  for (let i = 2; i < segments.length; i++) {
    const seg = segments[i]
    if (!seg || seg === '.' || seg === '..' || !FONT_SEGMENT_RE.test(seg)) return false
  }
  return isExtensionFontPath(value)
}

function validateOfflineFontManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      manifest.schema !== 1 || manifest.format !== 'futureox-offline-font-pack' ||
      !Array.isArray(manifest.entries) || manifest.entries.length > 4096 ||
      typeof manifest.packSha256 !== 'string' || !SHA256_HEX_RE.test(manifest.packSha256)) {
    return null
  }
  const fonts = new Map()
  const seen = new Set()
  const digestInput = []
  for (const item of manifest.entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const { path: rel, family, bytes, sha256, kind } = item
    if (!isSafeManifestEntryPath(rel) || seen.has(rel)) return null
    if (typeof family !== 'string' || family !== rel.split('/')[1]) return null
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_EXTENSION_FONT_BYTES) return null
    if (typeof sha256 !== 'string' || !SHA256_HEX_RE.test(sha256)) return null
    if (kind !== (rel.endsWith('.ttf') ? 'font' : 'notice')) return null
    seen.add(rel)
    digestInput.push(`${rel}:${bytes}:${sha256}`)
    if (kind === 'font') fonts.set(rel, { path: rel, family, bytes, sha256, kind })
  }
  const expectedPackSha256 = sha256Buffer(Buffer.from(digestInput.join('\n'), 'utf8'))
  if (expectedPackSha256 !== manifest.packSha256) return null
  return fonts
}

async function loadFontManifestIndex(manifestPath) {
  let manifest, bytes
  try {
    bytes = await readFile(manifestPath)
    if (bytes.length > 4 * 1024 * 1024) return null
    if (manifestIndex?.bytes.equals(bytes)) return manifestIndex.fonts
    manifest = JSON.parse(bytes.toString('utf8'))
  } catch {
    return null
  }
  const fonts = validateOfflineFontManifest(manifest)
  if (!fonts) return null
  manifestIndex = { bytes, fonts }
  return fonts
}

/**
 * Resolve and SHA-256-authenticate a `/fonts/<family>/<file>.ttf` request from
 * a host-owned offline font pack directory. Fails closed (`null`) on missing
 * manifests, path traversal, symlinks, size mismatches, or tampered bytes.
 */
export async function resolveAuthenticatedOfflineFont({ offlineFontPackRoot, pathname }) {
  if (!offlineFontPackRoot || typeof pathname !== 'string' || pathname.includes('\\')) return null
  const normalized = pathname.replace(/^\/+/, '')
  if (!normalized.endsWith('.ttf') || !isSafeManifestEntryPath(normalized)) {
    return null
  }
  const root = path.resolve(typeof offlineFontPackRoot === 'function' ? offlineFontPackRoot() : offlineFontPackRoot)
  const rootStat = await lstat(root).catch(() => null)
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) return null
  const manifestPath = path.join(root, 'manifest.json')
  const manifestStat = await lstat(manifestPath).catch(() => null)
  if (!manifestStat || !manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.size > 4 * 1024 * 1024) {
    return null
  }
  const fonts = await loadFontManifestIndex(manifestPath)
  if (!fonts) return null
  const record = fonts.get(normalized)
  if (!record || !SHA256_HEX_RE.test(String(record.sha256 ?? '')) || !Number.isSafeInteger(record.bytes) || record.bytes <= 0 || record.bytes > MAX_EXTENSION_FONT_BYTES) {
    return null
  }

  // Walk every path segment with lstat so no intermediate directory or target
  // file may escape `root` via a symbolic link.
  const segments = normalized.split('/')
  let current = root
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (!seg || seg === '.' || seg === '..') return null
    current = path.join(current, seg)
    const info = await lstat(current).catch(() => null)
    if (!info || info.isSymbolicLink()) return null
    if (i < segments.length - 1) {
      if (!info.isDirectory()) return null
    } else if (!info.isFile() || info.size !== record.bytes) {
      return null
    }
  }
  const resolved = path.resolve(current)
  if (!resolved.startsWith(root + path.sep)) return null

  const bytes = await readFile(resolved).catch(() => null)
  if (!bytes || bytes.byteLength !== record.bytes) return null
  if (sha256Buffer(bytes) !== record.sha256) return null
  return { path: resolved, bytes, size: record.bytes, sha256: record.sha256 }
}
