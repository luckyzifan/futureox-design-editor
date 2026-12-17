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
  'fonts/source.json',
])
const MAX_EXTENSION_FONT_BYTES = 20 * 1024 * 1024
const VALID_FONT_REL_RE = /^fonts\/[a-z0-9_-]+\/(?:[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+\.(?:ttf|txt|json)$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/

function toPosix(value) {
  return String(value ?? '')
    .split(path.sep)
    .join('/')
    .replace(/^(?:\.\/|\/)+/, '')
}

/**
 * True when a renderer-relative path (`fonts/<family>/...`) belongs to the
 * detachable offline font extension pack rather than the core UI/fallback set.
 */
export function isExtensionFontPath(relativePath) {
  const normalized = toPosix(relativePath)
  if (!normalized.startsWith('fonts/')) return false
  if (CORE_ROOT_FONT_FILES.has(normalized)) return false
  const parts = normalized.split('/')
  if (parts.length < 2) return false
  if (parts.length === 2) {
    // Only directory entries for extension families are filtered at depth 2;
    // any non-core top-level file under fonts/ is treated as extension data.
    return !CORE_FAMILY_SET.has(parts[1])
  }
  return !CORE_FAMILY_SET.has(parts[1])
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
    if (isExtensionFontPath(item.rel)) {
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
    } else if (isTtf) {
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

// The manifest is re-read and re-parsed for every font request unless the
// directory entry it came from is unchanged. One entry is retained, keyed by the
// identity the admission lstat already produced, so a replaced manifest is
// always re-read and memory stays bounded.
let manifestIndex = undefined

async function loadFontManifestIndex(root, manifestPath, info) {
  const cached = manifestIndex
  if (cached && cached.root === root && cached.dev === info.dev && cached.ino === info.ino &&
      cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
    return cached.fonts
  }
  let manifest
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  } catch {
    return null
  }
  if (!manifest || manifest.schema !== 1 || manifest.format !== 'futureox-offline-font-pack' || !Array.isArray(manifest.entries)) {
    return null
  }
  const fonts = new Map()
  for (const item of manifest.entries) {
    if (item && item.kind === 'font' && typeof item.path === 'string' && !fonts.has(item.path)) fonts.set(item.path, item)
  }
  manifestIndex = { root, dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, fonts }
  return fonts
}

/**
 * Resolve and SHA-256-authenticate a `/fonts/<family>/<file>.ttf` request from
 * a host-owned offline font pack directory. Fails closed (`null`) on missing
 * manifests, path traversal, symlinks, size mismatches, or tampered bytes.
 */
export async function resolveAuthenticatedOfflineFont({ offlineFontPackRoot, pathname }) {
  if (!offlineFontPackRoot || typeof pathname !== 'string') return null
  const normalized = toPosix(pathname)
  if (!normalized.endsWith('.ttf') || !VALID_FONT_REL_RE.test(normalized) || !isExtensionFontPath(normalized)) {
    return null
  }
  const root = path.resolve(typeof offlineFontPackRoot === 'function' ? offlineFontPackRoot() : offlineFontPackRoot)
  const manifestPath = path.join(root, 'manifest.json')
  const manifestStat = await lstat(manifestPath).catch(() => null)
  if (!manifestStat || !manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.size > 4 * 1024 * 1024) {
    return null
  }
  const fonts = await loadFontManifestIndex(root, manifestPath, manifestStat)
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
