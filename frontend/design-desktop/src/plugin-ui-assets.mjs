// Bounded local plugin UI asset policy shared by the desktop package host and
// sandbox window wrapper. Mirrors the renderer's ui-assets.ts classification:
// HTML markup stays capped at 512 KiB while verified local script/style assets
// get an explicit bounded budget instead of globally raising the UI cap.

export const PLUGIN_UI_BYTES = 512 * 1024
export const PLUGIN_UI_ASSET_BYTES = 2 * 1024 * 1024
export const PLUGIN_UI_ASSETS = 16
export const PLUGIN_UI_DOCUMENT_BYTES = PLUGIN_UI_BYTES + PLUGIN_UI_ASSET_BYTES

const encoder = new TextEncoder()
const htmlSpace = /[ \t\r\n\f]/

function utf8Bytes(value) {
  return encoder.encode(value).byteLength
}

function readTagEnd(html, start) {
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

function parseAttributes(html, start, end) {
  const attributes = Object.create(null)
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

function findRawTextClosingTag(lowerHtml, from, tagName) {
  const needle = `</${tagName}`
  let index = lowerHtml.indexOf(needle, from)
  while (index >= 0) {
    const next = lowerHtml[index + needle.length] ?? ''
    if (!next || htmlSpace.test(next) || next === '>' || next === '/') return index
    index = lowerHtml.indexOf(needle, index + needle.length)
  }
  return -1
}

function scanHtmlElements(html) {
  const elements = []
  const limit = 4096
  let lower = null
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
    elements.push({ tagName, start: lt, end: tagEnd, attributes, closed: true })
    i = tagEnd
  }
  return elements
}

export function analyzePluginUiDocument(html, kind = 'html') {
  const totalBytes = utf8Bytes(html)
  if (totalBytes <= PLUGIN_UI_BYTES) {
    return { totalBytes, markupBytes: totalBytes, assetBytes: 0, assetCount: 0, classified: false }
  }
  if (kind === 'script') {
    return { totalBytes, markupBytes: 0, assetBytes: totalBytes, assetCount: 1, classified: true }
  }
  let assetBytes = 0
  let assetCount = 0
  for (const element of scanHtmlElements(html)) {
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

export function pluginUiDocumentFailure(stats) {
  if (!stats.classified) return null
  if (stats.markupBytes > PLUGIN_UI_BYTES) return 'markup'
  if (stats.assetCount > PLUGIN_UI_ASSETS) return 'count'
  if (stats.assetBytes > PLUGIN_UI_ASSET_BYTES) return 'assets'
  return null
}

function decodeUiAssetPath(raw) {
  try { return decodeURIComponent(raw) } catch {
    throw Object.assign(new Error('Plugin UI asset path is invalid'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  }
}

function resolveLocalUiAssetPath(raw, uiPath, kind) {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw Object.assign(new Error('Plugin UI asset path contains control characters'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) return null
  if (trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes(':')) {
    throw Object.assign(new Error('Plugin UI asset path must stay inside the plugin package'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  }
  const decoded = decodeUiAssetPath(trimmed)
  if (decoded.includes('\\') || decoded.includes(':') || decoded.startsWith('/') || /[\u0000-\u001f\u007f]/.test(decoded)) {
    throw Object.assign(new Error('Plugin UI asset path must stay inside the plugin package'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  }
  if (decoded.includes('?') || decoded.includes('#')) {
    throw Object.assign(new Error('Plugin UI asset references cannot include query or fragment'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  }
  const base = uiPath.slice(0, uiPath.lastIndexOf('/') + 1)
  const parts = []
  for (const part of `${base}${decoded}`.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      throw Object.assign(new Error('Plugin UI asset path cannot climb out of the plugin package'), { code: 'PLUGIN_UI_ASSET_INVALID' })
    }
    if (part === '__proto__' || part === '__MACOSX' || part.startsWith('._')) {
      throw Object.assign(new Error('Plugin UI asset path is unsafe'), { code: 'PLUGIN_UI_ASSET_INVALID' })
    }
    parts.push(part)
  }
  if (!parts.length) throw Object.assign(new Error('Plugin UI asset path is invalid'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  const assetPath = parts.join('/')
  if (assetPath === uiPath) throw Object.assign(new Error('Plugin UI asset cannot reference itself'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  const lower = assetPath.toLowerCase()
  if (kind === 'script' && !lower.endsWith('.js') && !lower.endsWith('.mjs')) {
    throw Object.assign(new Error('Plugin UI scripts must be local .js or .mjs assets'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  }
  if (kind === 'style' && !lower.endsWith('.css')) {
    throw Object.assign(new Error('Plugin UI stylesheets must be local .css assets'), { code: 'PLUGIN_UI_ASSET_INVALID' })
  }
  return assetPath
}

export function findLocalPluginUiAssetReferences(html, uiPath) {
  const references = []
  for (const element of scanHtmlElements(html)) {
    if (element.tagName === 'script' && element.attributes.src !== undefined) {
      const assetPath = resolveLocalUiAssetPath(element.attributes.src, uiPath, 'script')
      if (!assetPath) continue
      if (references.length >= PLUGIN_UI_ASSETS) {
        throw Object.assign(new Error(`Plugin UI has too many local UI assets (limit is ${PLUGIN_UI_ASSETS})`), { code: 'PLUGIN_UI_TOO_LARGE' })
      }
      references.push({
        assetPath,
        kind: 'script',
        start: element.start,
        end: element.end,
        attributes: element.attributes,
        hasClosingTag: element.closed,
      })
    } else if (element.tagName === 'link') {
      const rel = (element.attributes.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      if (!rel.includes('stylesheet') || element.attributes.href === undefined) continue
      const assetPath = resolveLocalUiAssetPath(element.attributes.href, uiPath, 'style')
      if (!assetPath) continue
      if (references.length >= PLUGIN_UI_ASSETS) {
        throw Object.assign(new Error(`Plugin UI has too many local UI assets (limit is ${PLUGIN_UI_ASSETS})`), { code: 'PLUGIN_UI_TOO_LARGE' })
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

function escapeHtmlAttribute(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function inlinePluginUiAssets(html, references, contents) {
  let result = html
  const ordered = [...references].sort((a, b) => b.start - a.start)
  for (const reference of ordered) {
    const content = contents.get(reference.assetPath)
    if (content === undefined) {
      throw Object.assign(new Error(`Missing plugin UI asset ${reference.assetPath}`), { code: 'PLUGIN_FILE_MISSING' })
    }
    if (content.includes('\0')) {
      throw Object.assign(new Error(`${reference.assetPath} must be text`), { code: 'PLUGIN_UI_ASSET_INVALID' })
    }
    if (reference.kind === 'script') {
      if (!reference.hasClosingTag || /<\/script/i.test(content)) {
        throw Object.assign(new Error(`${reference.assetPath} could not be safely inlined into the plugin UI`), { code: 'PLUGIN_UI_ASSET_INVALID' })
      }
      let attrs = ''
      for (const name of Object.keys(reference.attributes).sort()) {
        if (name === 'src' || name === 'integrity' || name === 'crossorigin' || name === 'referrerpolicy') continue
        attrs += ` ${name}="${escapeHtmlAttribute(reference.attributes[name])}"`
      }
      result = `${result.slice(0, reference.start)}<script${attrs}>${content}</script>${result.slice(reference.end)}`
    } else {
      if (/<\/style/i.test(content)) {
        throw Object.assign(new Error(`${reference.assetPath} could not be safely inlined into the plugin UI`), { code: 'PLUGIN_UI_ASSET_INVALID' })
      }
      const media = reference.attributes.media
      const mediaAttr = media === undefined ? '' : ` media="${escapeHtmlAttribute(media)}"`
      result = `${result.slice(0, reference.start)}<style${mediaAttr}>${content}</style>${result.slice(reference.end)}`
    }
  }
  return result
}
