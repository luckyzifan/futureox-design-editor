import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'

/** HTML markup budget stays at 512 KiB. A self-contained UI may carry a
 * bounded set of local script/style assets (e.g. an offline formatter build)
 * with their own count and total-byte limits instead of raising the markup cap. */
export type PluginUiDocumentKind = 'html' | 'script'
export type PluginUiAssetKind = 'script' | 'style'

export type PluginUiDocumentStats = {
  totalBytes: number
  markupBytes: number
  assetBytes: number
  assetCount: number
  classified: boolean
}

export type PluginUiBudget = {
  markupBytes: number
  assetBytes: number
  assetCount: number
}

export type PluginUiAssetReference = {
  assetPath: string
  kind: PluginUiAssetKind
  start: number
  end: number
  attributes: Record<string, string>
  hasClosingTag: boolean
}

const encoder = new TextEncoder()
const htmlSpace = /[ \t\r\n\f]/

type RawTextElement = {
  tagName: 'script' | 'style'
  start: number
  end: number
  contentStart: number
  contentEnd: number
  attributes: Record<string, string>
  closed: boolean
}

type ScannedElement =
  | RawTextElement
  | {
      tagName: string
      start: number
      end: number
      attributes: Record<string, string>
      closed: boolean
    }

function utf8Bytes(value: string): number {
  return encoder.encode(value).byteLength
}

function readTagEnd(html: string, start: number): number {
  let i = start
  let quote = ''
  while (i < html.length) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i + 1
    }
    i++
  }
  return -1
}

function parseAttributes(html: string, start: number, end: number): Record<string, string> {
  const attributes: Record<string, string> = Object.create(null)
  let i = start
  while (i < end) {
    while (i < end && (htmlSpace.test(html[i]) || html[i] === '/')) i++
    if (i >= end) break
    const nameStart = i
    while (i < end && !htmlSpace.test(html[i]) && html[i] !== '=' && html[i] !== '/') i++
    if (i === nameStart) { i++; continue }
    const name = html.slice(nameStart, i).toLowerCase()
    while (i < end && htmlSpace.test(html[i])) i++
    let value = ''
    if (html[i] === '=') {
      i++
      while (i < end && htmlSpace.test(html[i])) i++
      const quote = html[i]
      if (quote === '"' || quote === "'") {
        i++
        const valueStart = i
        while (i < end && html[i] !== quote) i++
        value = html.slice(valueStart, i)
        if (i < end) i++
      } else {
        const valueStart = i
        while (i < end && !htmlSpace.test(html[i]) && html[i] !== '>') i++
        value = html.slice(valueStart, i)
      }
    }
    if (!(name in attributes)) attributes[name] = value
  }
  return attributes
}

function findRawTextClosingTag(lowerHtml: string, from: number, tagName: string): number {
  const needle = `</${tagName}`
  let index = lowerHtml.indexOf(needle, from)
  while (index >= 0) {
    const next = lowerHtml[index + needle.length] ?? ''
    if (!next || htmlSpace.test(next) || next === '>' || next === '/') return index
    index = lowerHtml.indexOf(needle, index + needle.length)
  }
  return -1
}

/** Bounded HTML prologue scanner that mirrors browser raw-text handling for
 * inline scripts/styles. Script/style content is data, never parsed as markup. */
function scanHtmlElements(html: string): ScannedElement[] {
  const elements: ScannedElement[] = []
  const limit = 4096
  let lower: string | null = null
  let i = 0
  while (i < html.length && elements.length < limit) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break
    if (html.startsWith('<!--', lt)) {
      if (html.startsWith('<!-->', lt)) { i = lt + 5; continue }
      if (html.startsWith('<!--->', lt)) { i = lt + 6; continue }
      const end = html.indexOf('-->', lt + 4)
      i = end < 0 ? html.length : end + 3
      continue
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = readTagEnd(html, lt + 2)
      i = end < 0 ? html.length : end
      continue
    }
    if (html.startsWith('</', lt)) {
      const end = readTagEnd(html, lt + 2)
      i = end < 0 ? html.length : end
      continue
    }
    const first = html[lt + 1] ?? ''
    if (!/[A-Za-z]/.test(first)) { i = lt + 1; continue }
    let nameEnd = lt + 2
    while (nameEnd < html.length && /[A-Za-z0-9:-]/.test(html[nameEnd])) nameEnd++
    const tagName = html.slice(lt + 1, nameEnd).toLowerCase()
    const tagEnd = readTagEnd(html, nameEnd)
    if (tagEnd < 0) break
    const attributes = parseAttributes(html, nameEnd, tagEnd - 1)
    if (tagName === 'script' || tagName === 'style') {
      lower ??= html.toLowerCase()
      const closeStart = findRawTextClosingTag(lower, tagEnd, tagName)
      if (closeStart < 0) {
        elements.push({
          tagName, start: lt, end: html.length,
          contentStart: tagEnd, contentEnd: html.length, attributes, closed: false,
        })
        break
      }
      const closeEnd = readTagEnd(html, closeStart + 2 + tagName.length)
      const elementEnd = closeEnd < 0 ? html.length : closeEnd
      elements.push({
        tagName, start: lt, end: elementEnd,
        contentStart: tagEnd, contentEnd: closeStart, attributes, closed: closeEnd >= 0,
      })
      i = elementEnd
      continue
    }
    elements.push({
      tagName, start: lt, end: tagEnd, attributes,
      closed: true,
    })
    i = tagEnd
  }
  return elements
}

/** Classify a local UI document into HTML markup bytes and local script/style
 * asset bytes. Small documents keep the legacy whole-file accounting. */
export function analyzePluginUiDocument(html: string, kind: PluginUiDocumentKind = 'html'): PluginUiDocumentStats {
  const totalBytes = utf8Bytes(html)
  if (totalBytes <= PLUGIN_LIMITS.uiBytes) {
    return {
      totalBytes,
      markupBytes: totalBytes,
      assetBytes: 0,
      assetCount: 0,
      classified: false,
    }
  }
  if (kind === 'script') {
    return {
      totalBytes,
      markupBytes: 0,
      assetBytes: totalBytes,
      assetCount: 1,
      classified: true,
    }
  }
  let assetBytes = 0
  let assetCount = 0
  for (const element of scanHtmlElements(html)) {
    if (!('contentStart' in element)) continue
    if (element.tagName !== 'script' && element.tagName !== 'style') continue
    const content = html.slice(element.contentStart, element.contentEnd)
    if (!content) continue
    assetBytes += utf8Bytes(content)
    assetCount += 1
  }
  return {
    totalBytes,
    markupBytes: Math.max(0, totalBytes - assetBytes),
    assetBytes,
    assetCount,
    classified: true,
  }
}

export function pluginUiDocumentError(stats: PluginUiDocumentStats, label: string): PluginApiError | null {
  if (!stats.classified) {
    if (stats.totalBytes > PLUGIN_LIMITS.uiBytes) {
      return new PluginApiError(
        'plugin_too_large',
        `${label} is too large (${stats.totalBytes} bytes; the local plugin UI panel limit is ${PLUGIN_LIMITS.uiBytes} bytes)`,
      )
    }
    return null
  }
  if (stats.markupBytes > PLUGIN_LIMITS.uiBytes) {
    return new PluginApiError(
      'plugin_too_large',
      `${label} is too large (${stats.markupBytes} bytes; the local plugin UI panel limit is ${PLUGIN_LIMITS.uiBytes} bytes)`,
    )
  }
  if (stats.assetCount > PLUGIN_LIMITS.uiAssets) {
    return new PluginApiError(
      'plugin_too_large',
      `${label} has too many local UI assets (${stats.assetCount}; the local plugin UI asset limit is ${PLUGIN_LIMITS.uiAssets})`,
    )
  }
  if (stats.assetBytes > PLUGIN_LIMITS.uiAssetBytes) {
    return new PluginApiError(
      'plugin_too_large',
      `${label} local UI assets are too large (${stats.assetBytes} bytes; the local plugin UI asset limit is ${PLUGIN_LIMITS.uiAssetBytes} bytes)`,
    )
  }
  return null
}

export function assertPluginUiDocument(
  html: string,
  label: string,
  kind: PluginUiDocumentKind = 'html',
): PluginUiDocumentStats {
  if (typeof html !== 'string') throw new PluginApiError('invalid_plugin', `${label} must be text`)
  const stats = analyzePluginUiDocument(html, kind)
  const error = pluginUiDocumentError(stats, label)
  if (error) throw error
  return stats
}

export function emptyPluginUiBudget(): PluginUiBudget {
  return { markupBytes: 0, assetBytes: 0, assetCount: 0 }
}

export function chargePluginUiBudget(budget: PluginUiBudget, stats: PluginUiDocumentStats) {
  budget.markupBytes += stats.markupBytes
  budget.assetBytes += stats.assetBytes
  budget.assetCount += stats.assetCount
  if (budget.markupBytes > PLUGIN_LIMITS.uiBytes) {
    throw new PluginApiError(
      'plugin_too_large',
      `Plugin UI files are too large (${budget.markupBytes} bytes; the local plugin UI panel limit is ${PLUGIN_LIMITS.uiBytes} bytes)`,
    )
  }
  if (budget.assetCount > PLUGIN_LIMITS.uiAssets) {
    throw new PluginApiError(
      'plugin_too_large',
      `Plugin UI files have too many local UI assets (${budget.assetCount}; the local plugin UI asset limit is ${PLUGIN_LIMITS.uiAssets})`,
    )
  }
  if (budget.assetBytes > PLUGIN_LIMITS.uiAssetBytes) {
    throw new PluginApiError(
      'plugin_too_large',
      `Plugin UI files' local UI assets are too large (${budget.assetBytes} bytes; the local plugin UI asset limit is ${PLUGIN_LIMITS.uiAssetBytes} bytes)`,
    )
  }
}

function decodeUiAssetPath(raw: string): string {
  try { return decodeURIComponent(raw) } catch {
    throw new PluginApiError('invalid_plugin', 'Plugin UI asset path is invalid')
  }
}

function resolveLocalUiAssetPath(raw: string, uiPath: string, kind: PluginUiAssetKind): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new PluginApiError('invalid_plugin', 'Plugin UI asset path contains control characters')
  }
  // Non-local URL schemes and protocol-relative URLs stay untouched for the
  // sandbox network policy to block; admission never fetches them.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) return null
  if (trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes(':')) {
    throw new PluginApiError('invalid_plugin', 'Plugin UI asset path must stay inside the plugin package')
  }
  const decoded = decodeUiAssetPath(trimmed)
  if (decoded.includes('\\') || decoded.includes(':') || decoded.startsWith('/') || /[\u0000-\u001f\u007f]/.test(decoded)) {
    throw new PluginApiError('invalid_plugin', 'Plugin UI asset path must stay inside the plugin package')
  }
  if (decoded.includes('?') || decoded.includes('#')) {
    throw new PluginApiError('invalid_plugin', 'Plugin UI asset references cannot include query or fragment')
  }
  const base = uiPath.slice(0, uiPath.lastIndexOf('/') + 1)
  const parts: string[] = []
  for (const part of `${base}${decoded}`.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      throw new PluginApiError('invalid_plugin', 'Plugin UI asset path cannot climb out of the plugin package')
    }
    if (part === '__proto__' || part === '__MACOSX' || part.startsWith('._')) {
      throw new PluginApiError('invalid_plugin', 'Plugin UI asset path is unsafe')
    }
    parts.push(part)
  }
  if (!parts.length) throw new PluginApiError('invalid_plugin', 'Plugin UI asset path is invalid')
  const assetPath = parts.join('/')
  if (assetPath === uiPath) throw new PluginApiError('invalid_plugin', 'Plugin UI asset cannot reference itself')
  const lower = assetPath.toLowerCase()
  if (kind === 'script' && !lower.endsWith('.js') && !lower.endsWith('.mjs')) {
    throw new PluginApiError('invalid_plugin', 'Plugin UI scripts must be local .js or .mjs assets')
  }
  if (kind === 'style' && !lower.endsWith('.css')) {
    throw new PluginApiError('invalid_plugin', 'Plugin UI stylesheets must be local .css assets')
  }
  return assetPath
}

/** Find bounded, relative local `<script src>` and stylesheet `<link href>`
 * references. Remote URLs are left in place and never fetched by the host. */
export function findLocalPluginUiAssetReferences(html: string, uiPath: string): PluginUiAssetReference[] {
  const references: PluginUiAssetReference[] = []
  for (const element of scanHtmlElements(html)) {
    if (element.tagName === 'script' && element.attributes.src !== undefined) {
      const assetPath = resolveLocalUiAssetPath(element.attributes.src, uiPath, 'script')
      if (!assetPath) continue
      if (references.length >= PLUGIN_LIMITS.uiAssets) {
        throw new PluginApiError(
          'plugin_too_large',
          `${uiPath} has too many local UI assets (the local plugin UI asset limit is ${PLUGIN_LIMITS.uiAssets})`,
        )
      }
      references.push({
        assetPath,
        kind: 'script',
        start: element.start,
        end: element.end,
        attributes: element.attributes,
        hasClosingTag: 'closed' in element ? element.closed : true,
      })
    } else if (element.tagName === 'link') {
      const rel = (element.attributes.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      if (!rel.includes('stylesheet') || element.attributes.href === undefined) continue
      const assetPath = resolveLocalUiAssetPath(element.attributes.href, uiPath, 'style')
      if (!assetPath) continue
      if (references.length >= PLUGIN_LIMITS.uiAssets) {
        throw new PluginApiError(
          'plugin_too_large',
          `${uiPath} has too many local UI assets (the local plugin UI asset limit is ${PLUGIN_LIMITS.uiAssets})`,
        )
      }
      references.push({
        assetPath,
        kind: 'style',
        start: element.start,
        end: element.end,
        attributes: element.attributes,
        hasClosingTag: false,
      })
    }
  }
  return references
}

function escapeHtmlAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** Inline verified local script/style assets into the admitted HTML document.
 * Missing assets, traversal paths, and unsafe closing-tag sequences fail closed. */
export function inlinePluginUiAssets(
  html: string,
  references: readonly PluginUiAssetReference[],
  contents: ReadonlyMap<string, string>,
): string {
  let result = html
  const ordered = [...references].sort((a, b) => b.start - a.start)
  for (const reference of ordered) {
    const content = contents.get(reference.assetPath)
    if (content === undefined) {
      throw new PluginApiError('missing_source', `Missing plugin UI asset ${reference.assetPath}`)
    }
    if (content.includes('\0')) {
      throw new PluginApiError('invalid_plugin', `${reference.assetPath} must be text`)
    }
    if (reference.kind === 'script') {
      if (!reference.hasClosingTag) {
        throw new PluginApiError('invalid_plugin', `${reference.assetPath} could not be safely inlined into the plugin UI`)
      }
      if (/<\/script/i.test(content)) {
        throw new PluginApiError('invalid_plugin', `${reference.assetPath} contains a closing script tag and cannot be inlined safely`)
      }
      let attrs = ''
      for (const name of Object.keys(reference.attributes).sort()) {
        if (name === 'src' || name === 'integrity' || name === 'crossorigin' || name === 'referrerpolicy') continue
        attrs += ` ${name}="${escapeHtmlAttribute(reference.attributes[name])}"`
      }
      result = `${result.slice(0, reference.start)}<script${attrs}>${content}</script>${result.slice(reference.end)}`
    } else {
      if (/<\/style/i.test(content)) {
        throw new PluginApiError('invalid_plugin', `${reference.assetPath} contains a closing style tag and cannot be inlined safely`)
      }
      const media = reference.attributes.media
      const mediaAttr = media === undefined ? '' : ` media="${escapeHtmlAttribute(media)}"`
      result = `${result.slice(0, reference.start)}<style${mediaAttr}>${content}</style>${result.slice(reference.end)}`
    }
  }
  return result
}
