// Host-owned official plugin catalog: fixed public sources, bounded list
// metadata, pinned HTTPS downloads, and atomic installs into a stable folder.
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { renameWithRetry } from './atomic-replace.mjs'
import { createSketchDebugSourceMapBudget } from './sketch-debug-sourcemap.mjs'
import { SKETCH_MANIFEST_SCAN_BYTES } from './sketch-manifest-admission.mjs'
import { adaptFigmaCatalogPackage } from './figma-catalog-adaptations.mjs'
import {
  LOCAL_PLUGIN_ENABLE_LIMIT,
  PLUGIN_ZIP_BYTES,
  createPluginDirectoryHost,
  extractPluginArchiveBytes,
  materializePluginSourceFallback,
  parseDeclaredPluginManifest,
  pluginRelativeParts,
  scanDeclaredPlugins,
  selectOutermostManifest,
  sketchBundleResourceName,
} from './plugin-package.mjs'
import { declaredPluginEcosystem, parsedPluginEcosystem } from './plugin-ecosystem.mjs'
import { createPluginRuntimeNetwork, isPublicHttpsUrl } from './plugin-ui-network.mjs'
import { normalizeSafeExternalUrl } from './security.mjs'
import { applySketchCatalogAdaptation } from './sketch-catalog-adaptations.mjs'

// Catalog entries and redirects are untrusted. Each catalog request is scoped
// to the exact public HTTPS origin of the host-selected catalog/appcast/download
// URL, plus these fixed host-owned origins for GitHub sources and redirects.
const CATALOG_ORIGINS = Object.freeze([
  'https://raw.githubusercontent.com',
  'https://github.com',
  'https://codeload.github.com',
  'https://release-assets.githubusercontent.com',
])

export const PLUGIN_CATALOG_MAX_ITEMS = 600
export const PLUGIN_CATALOG_TTL_MS = 5 * 60 * 1000
const CATALOG_SOURCE_BYTES = 1024 * 1024
const APPCAST_BYTES = 64 * 1024
const RELEASE_DISCOVERY_BYTES = 512 * 1024
const RELEASE_TAG_LIMIT = 3
const RELEASE_ASSET_LIMIT = 4
const CATALOG_DOWNLOAD_TIMEOUT_MS = 20_000
const CATALOG_REDIRECT_LIMIT = 3
const FIELD_BYTES = { title: 200, description: 600, author: 120, version: 80, updated: 80, license: 120, url: 600 }

const SOURCES = Object.freeze({
  sketch: Object.freeze({
    url: 'https://raw.githubusercontent.com/sketchplugins/plugin-directory/master/plugins.json',
    parse: parseSketchPluginCatalog,
    maxBytes: CATALOG_SOURCE_BYTES,
  }),
  figma: Object.freeze({
    url: 'https://raw.githubusercontent.com/figma/community-resources/main/plugins/README.md',
    parse: parseFigmaPluginCatalog,
    maxBytes: CATALOG_SOURCE_BYTES,
  }),
})

const CATALOG_MESSAGES = Object.freeze({
  PLUGIN_CATALOG_NETWORK: 'The official plugin catalog could not be reached.',
  PLUGIN_CATALOG_NETWORK_DENIED: 'The plugin catalog request was blocked by host network policy.',
  PLUGIN_CATALOG_INVALID: 'The plugin catalog request or response was invalid.',
  PLUGIN_CATALOG_UNAVAILABLE: 'That plugin is not available in the official catalog.',
  PLUGIN_CATALOG_DOWNLOAD: 'The plugin download failed or exceeded the allowed size limit.',
  PLUGIN_CATALOG_ARCHIVE: 'The plugin archive is invalid or exceeds the allowed limits.',
  PLUGIN_CATALOG_MANIFEST: 'The plugin archive must contain one valid plugin manifest.',
  PLUGIN_CATALOG_UNUSABLE: 'The plugin package does not contain the files its manifest requires.',
  PLUGIN_CATALOG_CONFLICT: 'Another installed plugin already uses the same plugin id.',
  PLUGIN_CATALOG_BUSY: 'Stop the running plugin before updating it.',
  PLUGIN_CATALOG_LIMIT: 'The local plugin limit has been reached.',
})

export function catalogError(code, message = CATALOG_MESSAGES[code] ?? 'The plugin catalog request failed.') {
  return Object.assign(new Error(String(message).slice(0, 240)), { code })
}

function isCatalogError(error) {
  return typeof error?.code === 'string' && error.code.startsWith('PLUGIN_CATALOG_')
}

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/

function cleanText(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = String(value).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > max ? text.slice(0, max).trim() : text
}

function plainInline(value) {
  return String(value)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function safeHttpUrl(value, max = FIELD_BYTES.url) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 1000) return undefined
  const normalized = normalizeSafeExternalUrl(trimmed)
  if (!normalized) return undefined
  let url
  try { url = new URL(normalized) } catch { return undefined }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  url.hash = ''
  const href = url.href
  return href.length <= max ? href : undefined
}

function safePublicHttpsUrl(value) {
  const safe = safeHttpUrl(value, 1000)
  if (!safe) return undefined
  let url
  try { url = new URL(safe) } catch { return undefined }
  if (url.protocol !== 'https:' || !isPublicHttpsUrl(url)) return undefined
  url.hash = ''
  const href = url.href
  return href.length <= 1000 ? href : undefined
}

function parseGitHubRepo(value) {
  const safe = safeHttpUrl(value, 1000)
  if (!safe) return undefined
  let url
  try { url = new URL(safe) } catch { return undefined }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.port || url.username || url.password) return undefined
  const host = url.hostname.toLowerCase()
  if (host !== 'github.com' && host !== 'www.github.com') return undefined
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length < 2) return undefined
  let owner
  let repo
  try {
    owner = decodeURIComponent(parts[0])
    repo = decodeURIComponent(parts[1])
  } catch { return undefined }
  repo = repo.replace(/\.git$/i, '')
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return undefined
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(repo) || repo.includes('..')) return undefined
  let sourcePath
  if (parts[2]?.toLowerCase() === 'tree' && parts.length > 4) {
    let decoded
    try { decoded = parts.slice(4).map(part => decodeURIComponent(part)) } catch { return undefined }
    if (decoded.length > 0 && decoded.length <= 32 &&
        decoded.every(part => part && part !== '.' && part !== '..' && !part.includes('/') && !part.includes('\\') && !CONTROL_RE.test(part)) &&
        decoded.join('/').length <= 240) sourcePath = decoded.join('/')
  }
  return {
    owner,
    repo,
    ...(sourcePath ? { path: sourcePath } : {}),
    homepage: `https://github.com/${owner}/${repo}`,
    identity: `${owner}/${repo}`.toLowerCase(),
  }
}

function figmaCommunityId(url) {
  const safe = safeHttpUrl(url, 1000)
  if (!safe) return undefined
  let parsed
  try { parsed = new URL(safe) } catch { return undefined }
  if (parsed.protocol !== 'https:' || !/(?:^|\.)figma\.com$/i.test(parsed.hostname)) return undefined
  const match = /^\/(?:community\/plugin|c\/plugin)\/(\d+)(?:\/|$)/i.exec(parsed.pathname)
  return match ? match[1] : undefined
}

function githubArchiveUrl(repo) {
  return `https://github.com/${repo.owner}/${repo.repo}/archive/HEAD.zip`
}

function catalogId(source, identity) {
  const digest = createHash('sha256').update(`${source}\0${identity}`).digest('hex').slice(0, 16)
  return `${source}:${digest}`
}

function publicItem(fields) {
  const item = { id: fields.id, source: fields.source, title: fields.title, description: fields.description }
  if (fields.author) item.author = fields.author
  if (fields.version) item.version = fields.version
  if (fields.updated) item.updated = fields.updated
  if (fields.license) item.license = fields.license
  if (fields.homepage) item.homepage = fields.homepage
  if (fields.communityUrl) item.communityUrl = fields.communityUrl
  item.downloadable = fields.downloadable === true
  return item
}

export function parseSketchPluginCatalog(json, _source) {
  let parsed
  if (typeof json === 'string') {
    try { parsed = JSON.parse(json) } catch { throw catalogError('PLUGIN_CATALOG_INVALID') }
  } else parsed = json
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray(parsed.plugins) ? parsed.plugins : null
  if (!list) throw catalogError('PLUGIN_CATALOG_INVALID')
  const items = []
  const lookup = new Map()
  let truncated = false
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const title = cleanText(raw.title ?? raw.name, FIELD_BYTES.title)
    if (!title) continue
    const identifier = cleanText(raw.identifier, 160)
    const homepage = safeHttpUrl(raw.homepage ?? raw.homePage ?? raw.website)
    const repo = parseGitHubRepo(homepage)
    const appcast = safePublicHttpsUrl(raw.appcast ?? raw.appcastUrl ?? raw.appcastURL)
    const rawName = cleanText(raw.name, 160)
    const owner = cleanText(raw.owner, 80)
    const identity = identifier || (owner && rawName ? `${owner}/${rawName}` : '') || homepage || rawName || title
    const id = catalogId('sketch', identity)
    if (lookup.has(id)) continue
    if (items.length >= PLUGIN_CATALOG_MAX_ITEMS) { truncated = true; break }
    const description = cleanText(raw.description, FIELD_BYTES.description) ?? ''
    const author = cleanText(typeof raw.author === 'string' ? raw.author : raw.author?.name, FIELD_BYTES.author)
    const version = (typeof raw.version === 'string' || (typeof raw.version === 'number' && Number.isFinite(raw.version)))
      ? cleanText(raw.version, FIELD_BYTES.version)
      : undefined
    const updated = cleanText(raw.lastUpdated ?? raw.updated ?? raw.updatedAt ?? raw.date, FIELD_BYTES.updated)
    const license = cleanText(typeof raw.license === 'string' ? raw.license : raw.license?.name, FIELD_BYTES.license)
    const communityUrl = safeHttpUrl(raw.communityUrl ?? raw.community)
    const item = publicItem({
      id, source: 'sketch', title, description, author, version, updated, license, homepage, communityUrl,
      downloadable: Boolean(appcast || repo),
    })
    items.push(item)
    lookup.set(id, {
      id, source: 'sketch', title, description, appcast: appcast ?? null, githubRepo: repo ?? null,
    })
  }
  return { items, truncated, lookup }
}

const MD_LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g
const FIGMA_LICENSE_LINK_RE = /^(?:.*license.*|mit|apache(?: license)?(?: 2\.0)?|gplv?[23]|lgpl(?:v?[23])?|agpl(?:v?3)?|bsd(?:[- ]?[23]-clause)?|cc0(?:-1\.0)?|isc|mpl(?:-2\.0)?|unlicense)$/i

function markdownLinks(line) {
  return [...line.matchAll(MD_LINK_RE)].map(match => ({
    label: plainInline(match[1]),
    url: match[2],
  }))
}

function parseFigmaLicense(raw) {
  const text = cleanText(plainInline(raw).replace(/^license\s*[:\-]\s*/i, ''), FIELD_BYTES.license)
  if (!text || /^no\s+license$/i.test(text)) return undefined
  return text
}

function parseFigmaEntry(titleRaw, lines) {
  const titleLinks = markdownLinks(titleRaw)
  const title = cleanText(plainInline(titleRaw), FIELD_BYTES.title)
  if (!title) return null
  let sourceUrl
  let communityUrl
  let license
  let noLicense = false
  for (const link of titleLinks) {
    const safe = safeHttpUrl(link.url)
    if (safe && /(?:^|\.)figma\.com$/i.test(new URL(safe).hostname)) communityUrl ??= safe
  }
  for (const line of lines) {
    if (/^\s*#{1,6}\s/.test(line)) continue
    const trimmed = line.trim()
    if (!trimmed || /^[-*_]{3,}$/.test(trimmed)) continue
    const links = markdownLinks(trimmed)
    for (const link of links) {
      if (/^source\s*code$/i.test(link.label)) {
        sourceUrl ??= safeHttpUrl(link.url, 1000)
        continue
      }
      if (/^plugin$/i.test(link.label)) {
        communityUrl ??= safeHttpUrl(link.url)
        continue
      }
    }
    const explicit = /^\s*(?:\*\*)?license(?:\*\*)?\s*[:\-]\s*(.+?)\s*$/i.exec(trimmed)
    if (explicit) {
      const parsed = parseFigmaLicense(explicit[1])
      if (parsed) license = parsed
      else noLicense = true
    }
    const metadataLine = /\[\s*(?:source\s*code|plugin)\s*\]\(/i.test(trimmed) || explicit
    if (metadataLine && !explicit) {
      for (const link of links) {
        if (/^source\s*code$/i.test(link.label) || /^plugin$/i.test(link.label)) continue
        if (/^no\s+license$/i.test(link.label)) { noLicense = true; continue }
        if (FIGMA_LICENSE_LINK_RE.test(link.label)) license = cleanText(link.label, FIELD_BYTES.license)
      }
      const withoutLinks = trimmed.replace(MD_LINK_RE, ' ').replace(/[·•|]/g, ' ')
      if (/\bno\s+license\b/i.test(withoutLinks)) noLicense = true
      for (const part of withoutLinks.split(/[·•|]/)) {
        const text = cleanText(plainInline(part), FIELD_BYTES.license)
        if (!text) continue
        if (/^no\s+license$/i.test(text)) noLicense = true
        else if (FIGMA_LICENSE_LINK_RE.test(text) && !/source\s*code|plugin/i.test(text)) license = text
      }
    }
  }
  let description = ''
  let collecting = false
  const parts = []
  for (const line of lines) {
    if (/^\s*#{1,6}\s/.test(line)) { if (collecting) break; continue }
    const trimmed = line.trim()
    if (!trimmed || /^[-*_]{3,}$/.test(trimmed) || /Back to TOC/i.test(trimmed) || trimmed.startsWith('<!--')) {
      if (collecting) break
      continue
    }
    const links = markdownLinks(trimmed)
    const explicitLicense = /^\s*(?:\*\*)?license(?:\*\*)?\s*[:\-]\s*(.+?)\s*$/i.test(trimmed)
    const metadataLine = /\[\s*(?:source\s*code|plugin)\s*\]\(/i.test(trimmed) || explicitLicense
    const withoutLinks = trimmed.replace(MD_LINK_RE, '').replace(/[·•|]/g, '').replace(/NO\s+LICENSE/ig, '').trim()
    const linkOnly = withoutLinks === '' && links.length > 0
    if (metadataLine || linkOnly || (withoutLinks === '' && /NO\s+LICENSE/i.test(trimmed))) {
      if (collecting) break
      continue
    }
    collecting = true
    parts.push(plainInline(trimmed))
  }
  if (parts.length) description = cleanText(parts.join(' '), FIELD_BYTES.description) ?? ''
  const repo = parseGitHubRepo(sourceUrl)
  const homepage = repo ? repo.homepage : sourceUrl
  const author = repo ? cleanText(repo.owner, FIELD_BYTES.author) : undefined
  const communityId = figmaCommunityId(communityUrl)
  const identity = communityId
    ? `community:${communityId}`
    : repo ? `github:${repo.identity}${repo.path ? `/${repo.path}` : ''}` : communityUrl || title
  const id = catalogId('figma', identity)
  return {
    item: publicItem({
      id, source: 'figma', title, description, author, license,
      homepage, communityUrl, downloadable: Boolean(repo),
    }),
    internal: { id, source: 'figma', title, description, githubRepo: repo ?? null },
  }
}

export function parseFigmaPluginCatalog(markdown, _source) {
  if (typeof markdown !== 'string') throw catalogError('PLUGIN_CATALOG_INVALID')
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const start = lines.findIndex(line => /^##\s+Plugins\s*#*\s*$/i.test(line))
  if (start < 0) throw catalogError('PLUGIN_CATALOG_INVALID')
  let end = lines.length
  for (let index = start + 1; index < lines.length; index++) {
    if (/^##\s+/.test(lines[index])) { end = index; break }
  }
  const section = lines.slice(start + 1, end)
  const headings = []
  for (let index = 0; index < section.length; index++) {
    const match = /^####\s+(.+?)\s*$/.exec(section[index])
    if (match) headings.push({ index, title: match[1].replace(/\s+#+\s*$/, '') })
  }
  const items = []
  const lookup = new Map()
  let truncated = false
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index]
    const stop = index + 1 < headings.length ? headings[index + 1].index : section.length
    const entryLines = []
    for (let cursor = heading.index + 1; cursor < stop; cursor++) {
      if (/^\s*#{1,6}\s/.test(section[cursor])) break
      entryLines.push(section[cursor])
    }
    const parsed = parseFigmaEntry(heading.title, entryLines)
    if (!parsed || lookup.has(parsed.item.id)) continue
    if (items.length >= PLUGIN_CATALOG_MAX_ITEMS) { truncated = true; break }
    items.push(parsed.item)
    lookup.set(parsed.item.id, parsed.internal)
  }
  return { items, truncated, lookup }
}

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

function findJsonDownloadUrl(value, depth = 0) {
  if (depth > 3 || !value) return undefined
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) {
      const found = findJsonDownloadUrl(item, depth + 1)
      if (found) return found
    }
    return undefined
  }
  if (typeof value !== 'object') return undefined
  for (const key of ['downloadURL', 'downloadUrl', 'download_url']) {
    const field = value[key]
    if (typeof field === 'string') return field
    if (field && typeof field === 'object') {
      if (typeof field.url === 'string') return field.url
      if (typeof field.href === 'string') return field.href
    }
  }
  const enclosure = value.enclosure ?? value.enclosures
  if (typeof enclosure === 'string') return enclosure
  if (Array.isArray(enclosure)) {
    for (const entry of enclosure.slice(0, 10)) {
      if (typeof entry === 'string') return entry
      if (typeof entry?.url === 'string') return entry.url
      if (typeof entry?.href === 'string') return entry.href
    }
  } else if (enclosure && typeof enclosure === 'object') {
    if (typeof enclosure.url === 'string') return enclosure.url
    if (typeof enclosure.href === 'string') return enclosure.href
  }
  for (const key of ['items', 'versions', 'releases', 'data']) {
    if (value[key] !== undefined) {
      const found = findJsonDownloadUrl(value[key], depth + 1)
      if (found) return found
    }
  }
  return undefined
}

function extractAppcastDownloadUrl(text) {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const candidate = findJsonDownloadUrl(JSON.parse(trimmed))
      const safe = safePublicHttpsUrl(candidate)
      if (safe) return safe
    } catch { /* Fall through to XML parsing. */ }
  }
  // Strip XML comments before scanning for download enclosures so commented-out
  // or legacy URLs can never take precedence over active entries.
  const xml = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  const patterns = [
    /<enclosure\b[^>]*?\burl\s*=\s*(?:"([^"]+)"|'([^']+)')/i,
    /<link\b[^>]*?\brel\s*=\s*["']enclosure["'][^>]*?\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i,
    /<link\b[^>]*?\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*?\brel\s*=\s*["']enclosure["']/i,
    /<downloadURL\b[^>]*>\s*([^<]+?)\s*<\/downloadURL>/i,
    /<downloadUrl\b[^>]*>\s*([^<]+?)\s*<\/downloadUrl>/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(xml)
    if (!match) continue
    const safe = safePublicHttpsUrl(decodeXmlEntities(match[1] ?? match[2] ?? match[3] ?? ''))
    if (safe) return safe
  }
  return undefined
}

function releaseTagFromUrl(value, repo) {
  const safe = safePublicHttpsUrl(value, 1000)
  if (!safe) return undefined
  let url
  try { url = new URL(safe) } catch { return undefined }
  if (url.hostname.toLowerCase() !== 'github.com') return undefined
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length !== 5 || parts[2] !== 'releases' || parts[3] !== 'tag') return undefined
  let owner, name, tag
  try {
    owner = decodeURIComponent(parts[0]).toLowerCase()
    name = decodeURIComponent(parts[1]).toLowerCase()
    tag = decodeURIComponent(parts[4])
  } catch { return undefined }
  if (owner !== repo.owner.toLowerCase() || name !== repo.repo.toLowerCase()) return undefined
  if (!tag || tag.length > 200 || tag === '.' || tag === '..' || tag.includes('/') || tag.includes('\\') || CONTROL_RE.test(tag)) {
    return undefined
  }
  return tag
}

function latestReleaseTags(atom, repo) {
  const tags = []
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
  let entry
  while (tags.length < RELEASE_TAG_LIMIT && (entry = entryRe.exec(atom))) {
    const linkRe = /<link\b[^>]*>/gi
    let link
    while ((link = linkRe.exec(entry[1]))) {
      const href = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(link[0])
      if (!href) continue
      const tag = releaseTagFromUrl(decodeXmlEntities(href[1] ?? href[2] ?? ''), repo)
      if (tag && !tags.includes(tag)) {
        tags.push(tag)
        break
      }
    }
  }
  return tags
}

function releaseZipAssetUrls(html, repo, tag) {
  const urls = []
  const hrefRe = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/gi
  let match
  while (urls.length < RELEASE_ASSET_LIMIT && (match = hrefRe.exec(html))) {
    const raw = decodeXmlEntities(match[1] ?? match[2] ?? '').trim()
    if (!raw || raw.length > 1000) continue
    let url
    try {
      url = new URL(raw.startsWith('/') ? `https://github.com${raw}` : raw, `https://github.com/${repo.owner}/${repo.repo}/releases/expanded_assets/`)
    } catch { continue }
    if (url.hostname.toLowerCase() !== 'github.com') continue
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length !== 6 || parts[2] !== 'releases' || parts[3] !== 'download') continue
    let owner, name, assetTag, assetName
    try {
      owner = decodeURIComponent(parts[0]).toLowerCase()
      name = decodeURIComponent(parts[1]).toLowerCase()
      assetTag = decodeURIComponent(parts[4])
      assetName = decodeURIComponent(parts[5])
    } catch { continue }
    if (owner !== repo.owner.toLowerCase() || name !== repo.repo.toLowerCase() ||
        assetTag !== tag || !/\.zip$/i.test(assetName)) continue
    const safe = safePublicHttpsUrl(url.href, 1000)
    if (safe && !urls.includes(safe)) urls.push(safe)
  }
  return urls
}

function releaseZipAssetUrlsFromApi(value, repo) {
  const urls = []
  const releases = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []
  for (const release of releases.slice(0, RELEASE_TAG_LIMIT)) {
    if (!release || typeof release !== 'object' || Array.isArray(release)) continue
    const assets = Array.isArray(release.assets) ? release.assets : []
    for (const asset of assets) {
      if (!asset || typeof asset !== 'object' || Array.isArray(asset)) continue
      const raw = asset.browser_download_url
      if (typeof raw !== 'string' || raw.length > 1000) continue
      const safe = safePublicHttpsUrl(raw)
      if (!safe) continue
      let url
      try { url = new URL(safe) } catch { continue }
      if (url.hostname.toLowerCase() !== 'github.com') continue
      const parts = url.pathname.split('/').filter(Boolean)
      if (parts.length !== 6 || parts[2] !== 'releases' || parts[3] !== 'download' || !/\.zip$/i.test(parts[5])) continue
      let owner, name
      try {
        owner = decodeURIComponent(parts[0]).toLowerCase()
        name = decodeURIComponent(parts[1]).toLowerCase()
      } catch { continue }
      if (owner !== repo.owner.toLowerCase() || name !== repo.repo.toLowerCase()) continue
      if (!urls.includes(safe)) urls.push(safe)
      if (urls.length >= RELEASE_ASSET_LIMIT) return urls
    }
  }
  return urls
}

function pluginPackageComplete(parsed, files) {
  if (parsed.native || parsed.sketch) return true
  if (!files.has(parsed.main)) return false
  if (parsed.uiFiles) return Object.values(parsed.uiFiles).every(file => files.has(file))
  return parsed.ui === undefined || files.has(parsed.ui)
}

function validateSource(source) {
  if (source !== 'sketch' && source !== 'figma') throw catalogError('PLUGIN_CATALOG_INVALID')
  return source
}

function validateId(id) {
  if (typeof id !== 'string' || id.length < 3 || id.length > 200 || CONTROL_RE.test(id)) {
    throw catalogError('PLUGIN_CATALOG_INVALID')
  }
  return id
}

function assertNotTar(url) {
  let pathname = ''
  try { pathname = new URL(url).pathname.toLowerCase() } catch { throw catalogError('PLUGIN_CATALOG_DOWNLOAD') }
  if (pathname.endsWith('.tar.gz') || pathname.endsWith('.tgz')) throw catalogError('PLUGIN_CATALOG_ARCHIVE')
}

function selectArchiveSourcePath(entries, sourcePath) {
  if (!sourcePath) return entries
  const expected = sourcePath.split('/')
  const selected = new Map()
  for (const [key, value] of entries) {
    const parts = key.split('/')
    const starts = parts.length > expected.length && parts[0] ? [0, 1] : [0]
    const matches = starts.some(start =>
      start + expected.length < parts.length &&
      expected.every((segment, index) => parts[start + index] === segment))
    if (matches) selected.set(key, value)
  }
  return selected
}

const FIGMA_BINARY_ASSET_SUFFIXES = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'woff', 'woff2', 'ttf', 'otf', 'wasm',
])

function hasValidFigmaBinaryMagic(suffix, buf) {
  if (!Buffer.isBuffer(buf)) return false
  if (suffix === 'png') return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  if (suffix === 'jpg' || suffix === 'jpeg') return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  if (suffix === 'gif') return buf.length >= 6 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')
  if (suffix === 'webp') return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
  if (suffix === 'avif') return buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp'
  if (suffix === 'ico') return buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00
  if (suffix === 'bmp') return buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d
  if (suffix === 'woff') return buf.length >= 4 && buf.toString('ascii', 0, 4) === 'wOFF'
  if (suffix === 'woff2') return buf.length >= 4 && buf.toString('ascii', 0, 4) === 'wOF2'
  if (suffix === 'ttf') return buf.length >= 4 && ((buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) || buf.toString('ascii', 0, 4) === 'true')
  if (suffix === 'otf') return buf.length >= 4 && buf.toString('ascii', 0, 4) === 'OTTO'
  if (suffix === 'wasm') return buf.length >= 8 && buf[0] === 0x00 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d && buf[4] === 0x01 && buf[5] === 0x00 && buf[6] === 0x00 && buf[7] === 0x00
  return false
}

function figmaBinaryAssetPath(rel, buf) {
  if (typeof rel !== 'string' || rel.length < 1 || rel.length > 180) return null
  if (rel.includes('\\') || rel.includes('\0') || CONTROL_RE.test(rel) || path.isAbsolute(rel)) return null
  const parts = rel.split('/').filter(part => part !== '.')
  if (!parts.length || parts.some(part => !part || part === '..' || part === '__MACOSX' || part.startsWith('._'))) return null
  const fileName = parts.at(-1)
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return null
  const suffix = fileName.slice(dot + 1).toLowerCase()
  if (!FIGMA_BINARY_ASSET_SUFFIXES.has(suffix) || !hasValidFigmaBinaryMagic(suffix, buf)) return null
  return parts.join('/')
}

function prepareArchive(entries, sourcePath) {
  const scoped = selectArchiveSourcePath(entries, sourcePath)
  let manifestPath
  try { manifestPath = selectOutermostManifest(scoped.keys()) } catch { throw catalogError('PLUGIN_CATALOG_MANIFEST') }
  const manifestBuf = scoped.get(manifestPath)
  if (!manifestBuf || manifestBuf.length > SKETCH_MANIFEST_SCAN_BYTES || manifestBuf.includes(0)) {
    throw catalogError('PLUGIN_CATALOG_MANIFEST')
  }
  const sketchMarker = 'Contents/Sketch/manifest.json'
  const sketchLayout = manifestPath === sketchMarker || manifestPath.endsWith(`/${sketchMarker}`)
  const normalizedManifestPath = sketchLayout ? sketchMarker : 'manifest.json'
  let manifestText = manifestBuf.toString('utf8').replace(/^\uFEFF/, '')
  let rawManifest
  try { rawManifest = JSON.parse(manifestText) } catch { throw catalogError('PLUGIN_CATALOG_MANIFEST') }
  let parsed
  try {
    parsed = parseDeclaredPluginManifest(manifestText, { manifestPath: normalizedManifestPath })
  } catch { throw catalogError('PLUGIN_CATALOG_MANIFEST') }
  if (parsed.sketch && !(typeof rawManifest?.identifier === 'string' && rawManifest.identifier.trim())) {
    rawManifest = { ...rawManifest, identifier: parsed.id }
    manifestText = JSON.stringify(rawManifest)
    try {
      parsed = parseDeclaredPluginManifest(manifestText, { manifestPath: normalizedManifestPath })
    } catch { throw catalogError('PLUGIN_CATALOG_MANIFEST') }
  } else if (!parsed.sketch && !parsed.native &&
      !(Object.hasOwn(rawManifest, 'id') && String(rawManifest.id ?? '').trim())) {
    rawManifest = { ...rawManifest, id: parsed.id }
    manifestText = JSON.stringify(rawManifest)
    try {
      parsed = parseDeclaredPluginManifest(manifestText, { manifestPath: normalizedManifestPath })
    } catch { throw catalogError('PLUGIN_CATALOG_MANIFEST') }
  }
  const files = new Map()
  if (sketchLayout) {
    const archiveRoot = manifestPath.slice(0, -sketchMarker.length)
    const sketchPrefix = `${archiveRoot}${sketchMarker.slice(0, -'manifest.json'.length)}`
    const debugSourceMaps = createSketchDebugSourceMapBudget()
    files.set(sketchMarker, manifestText)
    for (const [fullPath, buf] of scoped) {
      if (fullPath === manifestPath) continue
      const resource = sketchBundleResourceName(manifestPath, fullPath)
      if (resource) {
        const resourcePath = `Contents/Resources/${resource}`
        if (files.has(resourcePath) || debugSourceMaps.has(resource)) throw catalogError('PLUGIN_CATALOG_ARCHIVE')
        let excluded = false
        try { excluded = debugSourceMaps.tryExclude(resource, buf) } catch { throw catalogError('PLUGIN_CATALOG_ARCHIVE') }
        if (excluded) continue
        files.set(resourcePath, buf)
        continue
      }
      if (!fullPath.startsWith(sketchPrefix) || buf.includes(0)) continue
      const rel = fullPath.slice(sketchPrefix.length)
      let normalized
      try { normalized = pluginRelativeParts(rel, false, true).join('/') } catch { continue }
      files.set(`Contents/Sketch/${normalized}`, buf)
    }
  } else {
    const archiveRoot = manifestPath === 'manifest.json' ? '' : manifestPath.slice(0, -'manifest.json'.length)
    files.set('manifest.json', manifestText)
    for (const [fullPath, buf] of scoped) {
      if (fullPath === manifestPath || !fullPath.startsWith(archiveRoot)) continue
      const rel = fullPath.slice(archiveRoot.length)
      if (!parsed.sketch && !parsed.native) {
        const binaryAsset = figmaBinaryAssetPath(rel, buf)
        if (binaryAsset) {
          if (files.has(binaryAsset)) throw catalogError('PLUGIN_CATALOG_ARCHIVE')
          files.set(binaryAsset, buf)
          continue
        }
      }
      if (buf.includes(0)) continue
      let normalized
      try {
        normalized = (parsed.sketch ? pluginRelativeParts(rel, false, true) : pluginRelativeParts(rel, true)).join('/')
      } catch { continue }
      files.set(normalized, buf)
    }
  }
  return { parsed, files }
}

async function checkExistingPlugins(pluginsDir, folderName, manifestId, ecosystem = null) {
  let scanned
  try {
    scanned = await scanDeclaredPlugins(pluginsDir)
  } catch {
    throw catalogError('PLUGIN_CATALOG_UNUSABLE')
  }
  let targetExists = false
  try {
    const stat = await lstat(path.join(pluginsDir, folderName))
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw catalogError('PLUGIN_CATALOG_UNUSABLE')
    targetExists = true
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      if (isCatalogError(error)) throw error
      throw catalogError('PLUGIN_CATALOG_UNUSABLE')
    }
  }
  for (const plugin of scanned.plugins) {
    if (plugin.id === manifestId &&
        (!ecosystem || declaredPluginEcosystem(plugin) === ecosystem) &&
        path.basename(plugin.root) !== folderName) {
      throw catalogError('PLUGIN_CATALOG_CONFLICT')
    }
  }
  if (!targetExists && scanned.plugins.length >= LOCAL_PLUGIN_ENABLE_LIMIT) {
    throw catalogError('PLUGIN_CATALOG_LIMIT')
  }
}

async function writeStagedPlugin(stagingRoot, folderName, files) {
  const stagedFolder = path.join(stagingRoot, folderName)
  await mkdir(stagedFolder, { recursive: true, mode: 0o700 })
  for (const [relative, content] of files) {
    const destination = path.join(stagedFolder, ...relative.split('/'))
    const rel = path.relative(stagedFolder, destination)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw catalogError('PLUGIN_CATALOG_ARCHIVE')
    }
    await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
    await writeFile(destination, content, { flag: 'wx', mode: 0o600 })
  }
  return stagedFolder
}

export function createPluginCatalog({
  profileRoot,
  network,
  lookup,
  request,
  now = Date.now,
} = {}) {
  if (typeof profileRoot !== 'string' || !profileRoot.trim()) throw new TypeError('Invalid plugin catalog profile root')
  if (typeof now !== 'function') throw new TypeError('Invalid plugin catalog clock')
  const root = path.resolve(profileRoot)
  if (!network) {
    network = createPluginRuntimeNetwork({
      ...(lookup ? { lookup } : {}),
      ...(request ? { request } : {}),
      maxBodyBytes: PLUGIN_ZIP_BYTES,
      timeoutMs: CATALOG_DOWNLOAD_TIMEOUT_MS,
      maxRedirects: CATALOG_REDIRECT_LIMIT,
    })
  }
  if (typeof network?.fetch !== 'function') throw new TypeError('Invalid plugin catalog network')

  const cache = new Map()
  const pendingLoads = new Map()

  function catalogRequestOrigins(url) {
    let host
    try { host = new URL(url).hostname.toLowerCase() } catch { host = '' }
    if (!host) return CATALOG_ORIGINS
    return [...new Set([`https://${host}`, ...CATALOG_ORIGINS])]
  }

  async function fetchBytes(url, { maxBytes, failureCode }) {
    if (typeof url !== 'string' || !isPublicHttpsUrl(url)) throw catalogError(failureCode)
    let result
    try {
      result = await network.fetch({ url, method: 'GET' }, catalogRequestOrigins(url))
    } catch (error) {
      if (isCatalogError(error)) throw error
      if (error?.code === 'PLUGIN_NETWORK_DENIED') throw catalogError('PLUGIN_CATALOG_NETWORK_DENIED')
      throw catalogError(failureCode)
    }
    if (!result || typeof result !== 'object' || !Number.isInteger(result.status) ||
        typeof result.base64 !== 'string' || result.status < 200 || result.status >= 300) {
      throw catalogError(failureCode)
    }
    if (result.base64.length > Math.ceil((maxBytes * 4) / 3) + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.base64)) {
      throw catalogError(failureCode)
    }
    const bytes = Buffer.from(result.base64, 'base64')
    if (bytes.length > maxBytes) throw catalogError(failureCode)
    return bytes
  }

  // Some Figma catalog repositories publish built bundles only as GitHub
  // release assets while HEAD contains unbuilt sources. When the archive is
  // missing its declared entry/UI, prefer a bounded release archive from the
  // same repository and manifest id. Discovery uses public github.com release
  // pages with a bounded unauthenticated API fallback; any failure stays on
  // the source tree.
  async function fetchPublishedRelease(repo, expectedId) {
    const loadAsset = async url => {
      try {
        const bytes = await fetchBytes(url, { maxBytes: PLUGIN_ZIP_BYTES, failureCode: 'PLUGIN_CATALOG_DOWNLOAD' })
        const prepared = prepareArchive(extractPluginArchiveBytes(bytes), repo.path)
        if (prepared.parsed.id !== expectedId || prepared.parsed.sketch || prepared.parsed.native) return null
        if (!pluginPackageComplete(prepared.parsed, prepared.files)) return null
        return prepared
      } catch { return null }
    }
    let tags = []
    try {
      const atom = (await fetchBytes(`https://github.com/${repo.owner}/${repo.repo}/releases.atom`, {
        maxBytes: RELEASE_DISCOVERY_BYTES,
        failureCode: 'PLUGIN_CATALOG_NETWORK',
      })).toString('utf8')
      tags = latestReleaseTags(atom, repo)
    } catch { /* Fall through to the bounded GitHub API fallback. */ }
    let attempts = 0
    for (const tag of tags) {
      if (attempts >= RELEASE_ASSET_LIMIT) break
      let html
      try {
        html = (await fetchBytes(`https://github.com/${repo.owner}/${repo.repo}/releases/expanded_assets/${encodeURIComponent(tag)}`, {
          maxBytes: RELEASE_DISCOVERY_BYTES,
          failureCode: 'PLUGIN_CATALOG_NETWORK',
        })).toString('utf8')
      } catch { continue }
      for (const url of releaseZipAssetUrls(html, repo, tag)) {
        if (attempts >= RELEASE_ASSET_LIMIT) break
        attempts += 1
        const prepared = await loadAsset(url)
        if (prepared) return prepared
      }
    }
    if (attempts >= RELEASE_ASSET_LIMIT) return null
    const apiUrls = [
      `https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/latest`,
      `https://api.github.com/repos/${repo.owner}/${repo.repo}/releases?per_page=${RELEASE_TAG_LIMIT}`,
    ]
    const seen = new Set()
    for (const apiUrl of apiUrls) {
      if (attempts >= RELEASE_ASSET_LIMIT) break
      let parsed
      try {
        parsed = JSON.parse((await fetchBytes(apiUrl, {
          maxBytes: RELEASE_DISCOVERY_BYTES,
          failureCode: 'PLUGIN_CATALOG_NETWORK',
        })).toString('utf8'))
      } catch { continue }
      for (const url of releaseZipAssetUrlsFromApi(parsed, repo)) {
        if (attempts >= RELEASE_ASSET_LIMIT) break
        if (seen.has(url)) continue
        seen.add(url)
        attempts += 1
        const prepared = await loadAsset(url)
        if (prepared) return prepared
      }
    }
    return null
  }

  async function loadSource(source) {
    const cached = cache.get(source)
    const timestamp = now()
    if (cached && timestamp - cached.fetchedAtMs < PLUGIN_CATALOG_TTL_MS) return cached
    const pending = pendingLoads.get(source)
    if (pending) return pending
    const load = (async () => {
      const config = SOURCES[source]
      const bytes = await fetchBytes(config.url, { maxBytes: config.maxBytes, failureCode: 'PLUGIN_CATALOG_NETWORK' })
      const parsed = config.parse(bytes.toString('utf8'), source)
      if (!parsed || !Array.isArray(parsed.items) || !(parsed.lookup instanceof Map) || typeof parsed.truncated !== 'boolean') {
        throw catalogError('PLUGIN_CATALOG_INVALID')
      }
      const fetchedAtMs = now()
      const entry = {
        fetchedAtMs,
        fetchedAt: new Date(fetchedAtMs).toISOString(),
        items: parsed.items,
        truncated: parsed.truncated,
        lookup: parsed.lookup,
      }
      cache.set(source, entry)
      return entry
    })()
    pendingLoads.set(source, load)
    try {
      return await load
    } finally {
      pendingLoads.delete(source)
    }
  }

  async function list(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw catalogError('PLUGIN_CATALOG_INVALID')
    const source = validateSource(input.source)
    const entry = await loadSource(source)
    return {
      source,
      items: entry.items.map(item => ({ ...item })),
      truncated: entry.truncated,
      fetchedAt: entry.fetchedAt,
    }
  }

  async function resolveDownloadUrl(entry) {
    let downloadUrl = null
    let appcastFailure = null
    if (entry.source === 'sketch' && entry.appcast) {
      try {
        const bytes = await fetchBytes(entry.appcast, { maxBytes: APPCAST_BYTES, failureCode: 'PLUGIN_CATALOG_NETWORK' })
        downloadUrl = extractAppcastDownloadUrl(bytes.toString('utf8')) ?? null
      } catch (error) {
        appcastFailure = isCatalogError(error) ? error : catalogError('PLUGIN_CATALOG_NETWORK')
      }
    }
    if (!downloadUrl && entry.source === 'sketch' && entry.githubRepo) {
      downloadUrl = githubArchiveUrl(entry.githubRepo)
    }
    if (!downloadUrl && entry.source === 'figma' && entry.githubRepo) {
      downloadUrl = githubArchiveUrl(entry.githubRepo)
    }
    if (!downloadUrl) {
      if (appcastFailure) throw appcastFailure
      throw catalogError('PLUGIN_CATALOG_UNAVAILABLE')
    }
    assertNotTar(downloadUrl)
    return downloadUrl
  }

  async function installPackage(input, { beforeCommit, expectedManifestId = null, requireSketchResources = false } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw catalogError('PLUGIN_CATALOG_INVALID')
    const source = validateSource(input.source)
    const id = validateId(input.id)
    let entry
    try {
      const loaded = await loadSource(source)
      entry = loaded.lookup.get(id)
    } catch (error) {
      if (isCatalogError(error)) throw error
      throw catalogError('PLUGIN_CATALOG_NETWORK')
    }
    if (!entry) throw catalogError('PLUGIN_CATALOG_UNAVAILABLE')
    const hash16 = id.slice(`${source}:`.length)
    if (!/^[0-9a-f]{16}$/.test(hash16)) throw catalogError('PLUGIN_CATALOG_UNAVAILABLE')
    const folderName = `catalog-${source}-${hash16}`
    const downloadUrl = await resolveDownloadUrl(entry)
    const archiveBytes = await fetchBytes(downloadUrl, { maxBytes: PLUGIN_ZIP_BYTES, failureCode: 'PLUGIN_CATALOG_DOWNLOAD' })
    if (archiveBytes.length > PLUGIN_ZIP_BYTES) throw catalogError('PLUGIN_CATALOG_DOWNLOAD')
    let entries
    try {
      entries = extractPluginArchiveBytes(archiveBytes)
    } catch {
      throw catalogError('PLUGIN_CATALOG_ARCHIVE')
    }
    let prepared = prepareArchive(entries, entry.githubRepo?.path)
    if (entry.source === 'sketch' && prepared.parsed.sketch) {
      applySketchCatalogAdaptation(prepared, { githubRepo: entry.githubRepo })
    }
    if (!pluginPackageComplete(prepared.parsed, prepared.files) && entry.source === 'figma' && entry.githubRepo) {
      const release = await fetchPublishedRelease(entry.githubRepo, prepared.parsed.id)
      if (release) prepared = release
    }
    if (entry.source === 'figma' && !prepared.parsed.sketch && !prepared.parsed.native &&
        !pluginPackageComplete(prepared.parsed, prepared.files)) {
      adaptFigmaCatalogPackage(prepared.parsed, prepared.files)
    }
    if (entry.source === 'figma' && !prepared.parsed.sketch && !prepared.parsed.native &&
        !pluginPackageComplete(prepared.parsed, prepared.files)) {
      try {
        await materializePluginSourceFallback(prepared.parsed, prepared.files)
      } catch {
        throw catalogError('PLUGIN_CATALOG_UNUSABLE')
      }
    }
    const { parsed, files } = prepared
    if (expectedManifestId !== null && parsed.id !== expectedManifestId) {
      throw catalogError('PLUGIN_CATALOG_CONFLICT')
    }
    if (requireSketchResources) {
      if (!parsed.sketch || ![...files.keys()].some(key => key.startsWith('Contents/Resources/'))) {
        return { repaired: false }
      }
    }
    return commitPreparedPackage(folderName, parsed, files, source, id, requireSketchResources, beforeCommit)
  }

  async function commitPreparedPackage(folderName, parsed, files, source, id, requireSketchResources = false, beforeCommit) {
    const pluginsDir = path.join(root, 'plugins')
    await checkExistingPlugins(pluginsDir, folderName, parsed.id, parsedPluginEcosystem(parsed))
    const targetPath = path.join(pluginsDir, folderName)
    if (typeof beforeCommit === 'function') {
      await beforeCommit({ source, id, folderName, pluginId: parsed.id, targetPath })
    }

    let stagingRoot = null
    try {
      await mkdir(root, { recursive: true, mode: 0o700 })
      stagingRoot = await mkdtemp(path.join(root, '.plugin-catalog-'))
      const stagedFolder = await writeStagedPlugin(stagingRoot, folderName, files)
      let scanned
      try {
        scanned = await scanDeclaredPlugins(stagingRoot, { scanLimit: 1, enableLimit: 1 })
      } catch {
        throw catalogError('PLUGIN_CATALOG_UNUSABLE')
      }
      if (!scanned || scanned.truncated || scanned.plugins.length !== 1 ||
          scanned.plugins[0].id !== parsed.id || path.basename(scanned.plugins[0].root) !== folderName) {
        throw catalogError('PLUGIN_CATALOG_UNUSABLE')
      }
      if (requireSketchResources && (!scanned.plugins[0].sketchResources || scanned.plugins[0].sketchResources.length === 0)) {
        return { repaired: false }
      }
      // A manifest scan can admit an unbuilt Figma source package even when
      // its controller cannot run. Validate the same bounded fallback used at
      // launch before replacing a previously installed package.
      if (source === 'figma' && !parsed.sketch && !parsed.native && !files.has(parsed.main)) {
        const host = createPluginDirectoryHost()
        try {
          const { grant } = await host.take(stagedFolder)
          await host.read(grant, [parsed.main])
        } catch {
          throw catalogError('PLUGIN_CATALOG_UNUSABLE')
        } finally {
          host.clear()
        }
      }
      const pluginId = scanned.plugins[0].id
      const name = scanned.plugins[0].name
      let backupPath = null
      let movedOld = false
      try {
        await mkdir(pluginsDir, { recursive: true })
        let exists = false
        try {
          const stat = await lstat(targetPath)
          if (stat.isSymbolicLink() || !stat.isDirectory()) throw catalogError('PLUGIN_CATALOG_UNUSABLE')
          exists = true
        } catch (error) {
          if (error?.code !== 'ENOENT') {
            if (isCatalogError(error)) throw error
            throw catalogError('PLUGIN_CATALOG_UNUSABLE')
          }
        }
        if (exists) {
          backupPath = path.join(pluginsDir, `.catalog-backup-${randomUUID()}`)
          await renameWithRetry(targetPath, backupPath)
          movedOld = true
        }
        try {
          await renameWithRetry(stagedFolder, targetPath)
        } catch (error) {
          if (movedOld && backupPath) {
            try {
              await renameWithRetry(backupPath, targetPath)
              movedOld = false
            } catch { /* Keep the hidden backup for recovery if rollback fails. */ }
          }
          throw error
        }
        if (movedOld && backupPath) {
          await rm(backupPath, { recursive: true, force: true }).catch(() => {})
          movedOld = false
        }
        const canonicalRoot = await realpath(targetPath)
        return {
          repaired: true,
          source,
          id,
          pluginId,
          name,
          plugin: { ...scanned.plugins[0], root: canonicalRoot },
        }
      } catch (error) {
        if (isCatalogError(error)) throw error
        throw catalogError('PLUGIN_CATALOG_UNUSABLE')
      }
    } catch (error) {
      if (isCatalogError(error)) throw error
      throw catalogError('PLUGIN_CATALOG_UNUSABLE')
    } finally {
      if (stagingRoot) await rm(stagingRoot, { recursive: true, force: true }).catch(() => {})
    }
  }

  async function install(input, { beforeCommit } = {}) {
    const installed = await installPackage(input, { beforeCommit })
    return {
      source: installed.source,
      id: installed.id,
      pluginId: installed.pluginId,
      name: installed.name,
    }
  }

  // Host-owned one-shot repair for legacy catalog-sketch-<hash16> installs
  // created before Contents/Resources preservation landed (#5344 #5345 #5346).
  // Strictly keyed by the host-owned folder hash and verified against the
  // already-installed manifest id before replacing on disk.
  async function repairLegacySketchResources({ id, expectedManifestId } = {}, { beforeCommit } = {}) {
    if (typeof id !== 'string' || !/^sketch:[0-9a-f]{16}$/.test(id) ||
        typeof expectedManifestId !== 'string' || !expectedManifestId.trim()) {
      return { repaired: false }
    }
    const result = await installPackage(
      { source: 'sketch', id },
      { expectedManifestId: expectedManifestId.trim(), requireSketchResources: true, beforeCommit },
    )
    if (!result.repaired) return { repaired: false }
    return { repaired: true, plugin: result.plugin }
  }

  // Host-owned one-shot repair for legacy unbuilt catalog-figma-<hash16>
  // installs (for example Include installed before published release asset
  // fetching landed, #5343). Keyed strictly by the host-owned folder hash and
  // verified against the installed manifest id before atomic replacement.
  async function repairLegacyFigmaBuiltBundle({ id, expectedManifestId } = {}, { beforeCommit } = {}) {
    if (typeof id !== 'string' || !/^figma:[0-9a-f]{16}$/.test(id) ||
        typeof expectedManifestId !== 'string' || !expectedManifestId.trim()) {
      return { repaired: false }
    }
    let entry
    try {
      const loaded = await loadSource('figma')
      entry = loaded.lookup.get(id)
    } catch {
      return { repaired: false }
    }
    if (!entry?.githubRepo) return { repaired: false }
    const expectedId = expectedManifestId.trim()
    const release = await fetchPublishedRelease(entry.githubRepo, expectedId)
    if (!release || release.parsed.id !== expectedId || !pluginPackageComplete(release.parsed, release.files)) {
      return { repaired: false }
    }
    const hash16 = id.slice('figma:'.length)
    const folderName = `catalog-figma-${hash16}`
    const committed = await commitPreparedPackage(folderName, release.parsed, release.files, 'figma', id, false, beforeCommit)
    return { repaired: true, plugin: committed.plugin }
  }

  return { list, install, repairLegacySketchResources, repairLegacyFigmaBuiltBundle }
}
