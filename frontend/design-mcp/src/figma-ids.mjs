import { createHash } from 'node:crypto'

/** Connected Figma file keys are 22–128 unreserved alphanumeric characters. */
export const FILE_KEY_PATTERN = /^[0-9a-zA-Z]{22,128}$/
/** Connected get_screenshot / get_variable_defs / download node id. */
export const SIMPLE_NODE_ID = /^\d+[:-]\d+$/
/**
 * Node id accepted by get_metadata and get_design_context.
 * Connected forms: `1:2`, `I1:2`, `I1:2;3:4`, and `T1:2;3:4;5:6` (hyphens or colons).
 * Forms this server already speaks are kept: `1:2;3:4` and `T1:2:3`.
 */
export const FIGMA_GUID_PATTERNS = Object.freeze([
  String.raw`^\d+[:-]\d+$`,
  String.raw`^I\d+[:-]\d+(?:;\d+[:-]\d+)*$`,
  String.raw`^T\d+[:-]\d+(?:;\d+[:-]\d+){2}$`,
  String.raw`^T\d+[:-]\d+[:-]\d+$`,
  String.raw`^\d+[:-]\d+(?:;\d+[:-]\d+)+$`,
])
const GUID_BODIES = FIGMA_GUID_PATTERNS.map(pattern => {
  if (!pattern.startsWith('^') || !pattern.endsWith('$')) throw new Error('Figma guid patterns must be anchored')
  return pattern.slice(1, -1)
})
export const METADATA_NODE_ID = new RegExp(`^(?:${GUID_BODIES.join('|')})$`)

/** Advertised nodeId schema. The patterns are the connected ones; the description is Futureox's. */
export function figmaGuidSchema(description) {
  return {
    description,
    anyOf: FIGMA_GUID_PATTERNS.map(pattern => ({ type: 'string', minLength: 1, pattern })),
  }
}

export function fileKeyForDocument(documentId) {
  const raw = String(documentId ?? '')
  if (FILE_KEY_PATTERN.test(raw)) return raw
  return createHash('sha256').update(`futureox-file-key\0${raw}`).digest('hex')
}

/** Rewrite URL hyphens (`1-23`, `I1-2;3-4`, `T1-2-3`) to the colon form the rest of the API uses. */
export function normalizeNodeId(value) {
  return typeof value === 'string' ? value.replace(/(?<=\d)-(?=\d)/g, ':') : value
}

export function isSimpleNodeId(value) {
  return typeof value === 'string' && SIMPLE_NODE_ID.test(value)
}

export function isMetadataNodeId(value) {
  return typeof value === 'string' && METADATA_NODE_ID.test(value)
}

const SYNTHETIC_ID_CACHE_LIMIT = 8192
// Keep arbitrary-length local ids valid without retaining their backing strings.
const SYNTHETIC_ID_CACHE_MAX_UNITS = 256
const syntheticIdCache = new Map()

/** Stable non-page id for a local id that is not already a Figma guid. Session 0 is reserved for pages. */
export function syntheticNodeId(localId) {
  const key = String(localId)
  const cached = key.length <= SYNTHETIC_ID_CACHE_MAX_UNITS ? syntheticIdCache.get(key) : undefined
  if (cached !== undefined) return cached
  const hash = createHash('sha256').update(`futureox-node\0${key}`).digest()
  const session = hash.readUInt32BE(0) || 1
  const local = hash.readUInt32BE(4) || 1
  const id = `${session}:${local}`
  if (key.length > SYNTHETIC_ID_CACHE_MAX_UNITS) return id
  if (syntheticIdCache.size >= SYNTHETIC_ID_CACHE_LIMIT) {
    const oldest = syntheticIdCache.keys().next().value
    if (oldest !== undefined) syntheticIdCache.delete(oldest)
  }
  syntheticIdCache.set(key, id)
  return id
}

/** First page that is not already a Figma guid is `0:1`, then `0:2`, skipping ids a page already owns. */
export function pageIdMap(pages) {
  const localToFigma = new Map()
  const figmaToLocal = new Map()
  const list = Array.isArray(pages) ? pages : []
  for (const page of list) {
    if (!page || typeof page.id !== 'string' || !isSimpleNodeId(page.id)) continue
    const figmaId = normalizeNodeId(page.id)
    if (figmaToLocal.has(figmaId)) continue
    localToFigma.set(page.id, figmaId)
    figmaToLocal.set(figmaId, page.id)
  }
  let ordinal = 1
  for (const page of list) {
    if (!page || typeof page.id !== 'string' || localToFigma.has(page.id)) continue
    while (figmaToLocal.has(`0:${ordinal}`)) ordinal += 1
    const figmaId = `0:${ordinal}`
    ordinal += 1
    localToFigma.set(page.id, figmaId)
    figmaToLocal.set(figmaId, page.id)
  }
  return { localToFigma, figmaToLocal }
}

const pageMapCache = new WeakMap()

/** Id a Figma client should send back. Pages use the `0:n` map; existing Figma guids pass through. */
export function spokenNodeId(localId, pages) {
  if (typeof localId !== 'string' || !localId) return localId
  let pagesOnly
  if (pages && pages.localToFigma instanceof Map) pagesOnly = pages
  else if (Array.isArray(pages)) {
    // A live array can be reordered or retain a page whose ID changed.
    // Only the ordered IDs affect the ordinal mapping.
    let cached = pageMapCache.get(pages)
    if (!cached || cached.ids.length !== pages.length ||
        !cached.ids.every((id, i) => id === pages[i]?.id)) {
      cached = { ids: Array.from(pages, page => page?.id), map: pageIdMap(pages) }
      pageMapCache.set(pages, cached)
    }
    pagesOnly = cached.map
  } else pagesOnly = pageIdMap(pages)
  if (pagesOnly.localToFigma.has(localId)) return pagesOnly.localToFigma.get(localId)
  if (isSimpleNodeId(localId) || isMetadataNodeId(localId)) {
    const normalized = normalizeNodeId(localId)
    if (!pagesOnly.figmaToLocal.has(normalized)) return normalized
  }
  let candidate = syntheticNodeId(localId)
  for (let attempt = 1; pagesOnly.figmaToLocal.has(candidate); attempt += 1) {
    candidate = syntheticNodeId(`${localId}\0${attempt}`)
  }
  return candidate
}

// Strip XML 1.0 illegal control chars, noncharacters (U+FFFE/U+FFFF), and lone surrogates.
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const XML_SPECIAL = /[&<>"]/
function xmlEscape(value) {
  const text = String(value ?? '').replace(XML_ILLEGAL, '')
  return XML_SPECIAL.test(text)
    ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    : text
}

const TAGS = new Set(['canvas', 'frame', 'rectangle', 'ellipse', 'text', 'group', 'section', 'vector', 'line', 'star', 'polygon', 'slice', 'component', 'instance'])

function tagFor(node) {
  if (node?.type === 'instance' || node?.instance) return 'instance'
  if (node?.type === 'component' || node?.component || node?.componentSet) return 'component'
  const kind = node?.type || node?.kind
  if (kind === 'page' || kind === 'canvas') return 'canvas'
  return typeof kind === 'string' && TAGS.has(kind) ? kind : 'frame'
}

function finiteNumber(...candidates) {
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value)) return Object.is(value, -0) ? 0 : value
  }
  return undefined
}

function nonNegativeFiniteNumber(...candidates) {
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Object.is(value, -0) ? 0 : value
  }
  return undefined
}

function positionAttrs(node) {
  const transform = Array.isArray(node?.transform) && node.transform.length === 6 ? node.transform : null
  const bounds = node?.worldBounds && typeof node.worldBounds === 'object' ? node.worldBounds : null
  const x = finiteNumber(node?.x, transform?.[4], bounds?.x)
  const y = finiteNumber(node?.y, transform?.[5], bounds?.y)
  const width = nonNegativeFiniteNumber(node?.width, bounds?.width)
  const height = nonNegativeFiniteNumber(node?.height, bounds?.height)
  return `${x === undefined ? '' : ` x="${x}"`}${y === undefined ? '' : ` y="${y}"`}${width === undefined ? '' : ` width="${width}"`}${height === undefined ? '' : ` height="${height}"`}`
}

/** Lightweight Figma metadata XML. The root elements are the nodes themselves; a page is a `<canvas>`. */
export function metadataXml(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  const invalidTree = () => Object.assign(new Error('Invalid node hierarchy in metadata'), { code: 'invalid_document_snapshot' })
  const ids = new Set()
  const cleanIds = new Set()
  const escapedIds = new Map()
  for (const node of list) {
    if (typeof node?.id !== 'string' || !node.id || ids.has(node.id)) throw invalidTree()
    const clean = node.id.replace(XML_ILLEGAL, '')
    if (!clean || cleanIds.has(clean)) throw invalidTree()
    ids.add(node.id)
    cleanIds.add(clean)
    escapedIds.set(node.id, xmlEscape(clean))
  }
  const children = new Map()
  const roots = []
  for (const node of list) {
    if (!ids.has(node.parentId)) roots.push(node)
    else {
      if (!children.has(node.parentId)) children.set(node.parentId, [])
      children.get(node.parentId).push(node)
    }
  }
  // Each unique node has at most one parent. Cyclic components have no root.
  const stack = roots.reverse()
  const parts = []
  let rendered = 0
  while (stack.length) {
    const node = stack.pop()
    if (typeof node === 'string') {
      parts.push(node)
      continue
    }
    rendered++
    const tag = tagFor(node)
    const kids = children.get(node.id)
    const open = `<${tag} id="${escapedIds.get(node.id)}" name="${xmlEscape(node.name)}"${positionAttrs(node)}`
    if (!kids) parts.push(open + ' />')
    else {
      parts.push(open + '>')
      stack.push('</' + tag + '>')
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
    }
  }
  if (rendered !== list.length) throw invalidTree()
  return parts.join('')
}
