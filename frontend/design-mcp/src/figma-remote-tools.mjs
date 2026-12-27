import { randomUUID } from 'node:crypto'
import { inspectMediaDimensions, isValidSvgMarkup } from './figma-shared.mjs'
import { isRecord } from './framing.mjs'
import { protectedPageIds } from './protected-pages.mjs'
import { fileKeyForDocument, isMetadataNodeId, isSimpleNodeId, normalizeNodeId } from './figma-ids.mjs'

/** Figma remote/catalog tool names that the core Figma-shaped facade did not
 * list. Every entry keeps the public Figma tool name and the documented input
 * schema shape. Tools that map to a real local Design API capability implement
 * honest local semantics: local application identity, local reviews, local
 * collections/variables/styles/components, blank local file saving, inline
 * SVG/raster import, and local component metadata.
 *
 * Tools that need a vendor-hosted service (video rendering, AI generation,
 * live-site capture, HTML->design conversion, Make code layers, generative
 * plugin and shader build platforms) stay visible in tools/list and return the
 * typed unsupported_remote_capability error with a capability name, a hint, and
 * a documentation pointer. They return before any Design API call and never
 * fabricate a job, file, layer, credit charge, or resource URI.
 *
 * This module never evaluates code, fetches URLs, or stores a second document.
 * All reads and writes go through FigmaFacade -> the enabled local Design API.
 */

export const UNSUPPORTED_REMOTE_CAPABILITY = 'unsupported_remote_capability'
export const UPLOAD_ASSET_LIMIT = 60
/** Single inline asset raw/UTF-8 byte ceiling (512 KiB -> <= ~699 KiB base64),
 * aligned with the 1 MiB loopback HTTP body cap (MAX_BODY in figma-http.mjs). */
export const UPLOAD_ASSET_BYTES = 512 * 1024
export const UPLOAD_ASSET_DATA_URL_MAX_LENGTH = 700_000
/** Combined encoded payload ceiling across all inline assets in one request,
 * leaving headroom for the JSON-RPC envelope inside the 1 MiB HTTP body cap. */
export const UPLOAD_BATCH_ENCODED_BYTES = 896 * 1024
export const UPLOAD_ASSET_MAX_DIMENSION = 8192
export const UPLOAD_ASSET_MAX_PIXELS = 16_777_216
export const SCALE_MODE_TO_FIT = Object.freeze({ FILL: 'cover', FIT: 'contain', STRETCH: 'stretch' })
export const FIGMA_REMOTE_DOC = 'docs/FIGMA_MCP_FACADE.md#listed-remote-only-tools'
const COMMENT_SCAN_LIMIT = 2000
const COMMENT_PAGE_LIMIT = 100
const COMMENT_SCAN_MAX_PAGES = 100
const COMMENT_MESSAGE_LIMIT = 50
const COMMENT_REPLY_LIMIT = 20
const COMMENT_TEXT_LIMIT = 2000
const MATCH_LIMIT = 20

const FILE_KEY = {
  type: 'string', minLength: 1, maxLength: 256,
  description: 'Accepted and ignored for document selection. This server is bound to the enabled local document.',
}
const SESSION_ID = {
  type: 'string', minLength: 1, maxLength: 256,
  description: 'Optional Futureox session assertion. Use the current HTTP Mcp-Session-Id or the packaged Figma stdio desktop grant session.',
}
const READ_ONLY = 'This connection is read-only. Enable read and edit access to write.'
const ID = { type: 'string', minLength: 1, maxLength: 128 }
const CURSOR = { type: 'string', minLength: 1, maxLength: 512 }
const VERSION_SHA = { type: 'string', minLength: 40, maxLength: 40, pattern: '^[0-9a-f]{40}$', description: 'A 40-character lowercase commit SHA. Omit for the latest built version.' }

const tool = (name, description, properties, required = [], { readOnly = true, destructive = false, idempotent = readOnly } = {}) => ({
  name,
  description,
  inputSchema: { type: 'object', additionalProperties: false, properties: { ...properties, fileKey: FILE_KEY, sessionId: SESSION_ID }, required },
  annotations: { readOnlyHint: readOnly, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: false },
})

export const REMOTE_FIGMA_TOOLS = Object.freeze([
  tool('whoami', 'Local Futureox application identity for this session: a local handle, the bound document, one local plan key, and the local owner seat. It is not a Figma account: email is null and there are no remote plans, teams, seats, or OAuth grants. planKey local::0 is accepted by create_new_file.', {}),
  tool('create_new_file', 'Create a blank local Futureox design and save it in the granted local workspace through workspace.importCopy. Returns an opaque documentHandle and does not switch the editor; open it with open_document. Only editorType design is supported; figjam, slides, and figmake return unsupported_editor_type. planKey and projectId are accepted for schema compatibility and do not select a remote plan or project.', {
    editorType: { type: 'string', enum: ['design', 'figjam', 'slides', 'figmake'] },
    fileName: { type: 'string', minLength: 1, maxLength: 200 },
    planKey: { type: 'string', minLength: 1, maxLength: 256, description: 'Accepted for schema compatibility. Local identity exposes local::0; no remote plan is selected.' },
    projectId: { type: 'string', minLength: 1, maxLength: 256, description: 'Accepted and ignored. Local storage has no projects or team folders.' },
    rootHandle: { type: 'string', minLength: 1, maxLength: 512, description: 'Local extension: the opaque workspace root from the current desktop grant. Required locally.' },
    mutationId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$', description: 'Local extension: idempotency key for workspace.importCopy. Generated when omitted.' },
  }, ['editorType', 'fileName', 'planKey'], { readOnly: false, destructive: true }),
  tool('get_comments', 'Read local document comments and annotations through review.list. Returns thread-starter comments with replies, canvas positions, and resolved state. Figma feedback, reactions, mentions, unread state, and image attachments do not exist locally; author, mentionedUser, unread, and threadStarterOnly return unsupported_filter instead of being ignored.', {
    pageId: ID,
    nodeId: ID,
    resolved: { type: 'boolean' },
    offset: { type: 'integer', minimum: 0, maximum: 1000000 },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    author: { type: 'string', minLength: 1, maxLength: 200 },
    mentionedUser: { type: 'string', minLength: 1, maxLength: 200 },
    unread: { type: 'boolean' },
    threadId: ID,
    threadStarterOnly: { type: 'boolean' },
  }, ['fileKey']),
  tool('get_libraries', 'List the local design-system library for the enabled document: variable collections, variables, main components, and shared paint/text/effect/grid styles. offset paginates the local library list. Team, organization, and Community libraries do not exist locally.', {
    offset: { type: 'integer', minimum: 0, maximum: 1000000 },
  }, ['fileKey']),
  tool('search_design_system', 'Search the local design system for components, variables, and shared styles. queries are answered in order, with at most 20 matches each. includeLibraryKeys adds libraryKey local-document to matches; disableCodeConnect is accepted for schema compatibility and has no effect, because this search does not consult the local Code Connect map.', {
    queries: {
      type: 'array', minItems: 1, maxItems: 20,
      items: {
        type: 'object', additionalProperties: false, required: ['entity', 'query'],
        properties: {
          entity: { type: 'string', enum: ['component', 'variable', 'style'] },
          query: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
    },
    includeLibraryKeys: { type: 'boolean' },
    disableCodeConnect: { type: 'boolean' },
  }, ['fileKey', 'queries']),
  tool('get_context_for_code_connect', 'Read local component metadata for the given node, including variant, slot, instance, and template keys and a bounded descendant outline. Read stored mappings separately with get_code_connect_map.', {
    nodeId: ID,
  }, ['fileKey', 'nodeId']),
  tool('export_video', 'Export an animated frame as MP4. Video export is not exposed through this MCP session (the desktop application bakes timeline frames and encodes MP4/WebM with its bundled FFmpeg outside MCP), so every start or poll request returns unsupported_remote_capability and creates no job. fps, quality, constraint, and ttlSeconds are validated against the documented ranges before the typed error is returned.', {
    nodeId: ID,
    jobId: { type: 'string', minLength: 1, maxLength: 256 },
    fps: { type: 'integer', minimum: 5, maximum: 60 },
    quality: { type: 'string', enum: ['low', 'medium', 'high'] },
    constraint: {
      type: 'object', additionalProperties: false, required: ['type', 'value'],
      properties: {
        type: { type: 'string', enum: ['SCALE', 'WIDTH', 'HEIGHT'] },
        value: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    ttlSeconds: { type: 'integer', minimum: 30, maximum: 604800 },
  }, ['fileKey']),
  tool('upload_assets', 'Import up to 60 inline assets (at most 512 KiB each, 896 KiB combined encoded payload per call to fit within the 1 MiB loopback HTTP request body limit) into the local document. This local server has no upload-URL endpoint: pass assets inline with dataUrl (PNG, JPEG, GIF, WebP with valid image headers and bounded dimensions) or SVG content. SVG becomes editable vector layers through svg.import; raster becomes a rectangle with the exact embedded image fill. Every asset in the call is staged in one batch.apply against the revision read before the call, so a revision conflict commits none of them. nodeId or nodeIds select a parent container, not an existing fill. scaleMode maps FILL to cover, FIT to contain, and STRETCH to stretch; CROP is rejected with unsupported_scale_mode. batchCommit does not split the upload into separate commits.', {
    count: { type: 'integer', minimum: 1, maximum: UPLOAD_ASSET_LIMIT },
    currentPageId: ID,
    nodeId: ID,
    nodeIds: { type: 'array', minItems: 1, maxItems: UPLOAD_ASSET_LIMIT, items: ID },
    scaleMode: { type: 'string', enum: ['FILL', 'FIT', 'STRETCH', 'CROP'] },
    batchCommit: { type: 'boolean' },
    assets: {
      type: 'array', minItems: 1, maxItems: UPLOAD_ASSET_LIMIT,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          mimeType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'] },
          dataUrl: { type: 'string', minLength: 1, maxLength: UPLOAD_ASSET_DATA_URL_MAX_LENGTH, pattern: '^data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$' },
          content: { type: 'string', minLength: 1, maxLength: UPLOAD_ASSET_BYTES },
        },
      },
    },
  }, ['fileKey'], { readOnly: false }),
  tool('generate_figma_design', 'Capture live web UI into design layers. This local build has no browser capture service or remote layer conversion, so the tool returns unsupported_remote_capability and creates nothing. fileKey, captureId, and nodeId are schema-compatible only.', {
    captureId: { type: 'string', minLength: 1, maxLength: 256 },
    nodeId: ID,
  }, ['fileKey'], { readOnly: false }),
  tool('generate_diagram', 'Generate a FigJam diagram from Mermaid syntax. This local editor has no FigJam document type or diagram layout service, so the tool returns unsupported_remote_capability and creates no file or board.', {
    mermaidSyntax: { type: 'string', minLength: 1, maxLength: 100000 },
    name: { type: 'string', minLength: 1, maxLength: 200 },
    planKey: { type: 'string', minLength: 1, maxLength: 256 },
  }, ['mermaidSyntax', 'name'], { readOnly: false }),
  tool('generate_image', 'Generate an image and place it. This local build has no image model or AI-credit service, so the tool returns unsupported_remote_capability and places nothing. Import an existing image with upload_assets instead.', {
    prompt: { type: 'string', minLength: 1, maxLength: 4000 },
    width: { type: 'integer', minimum: 16, maximum: 8192 },
    height: { type: 'integer', minimum: 16, maximum: 8192 },
    model: { type: 'string', minLength: 1, maxLength: 200 },
    nodeId: ID,
    planKey: { type: 'string', minLength: 1, maxLength: 256 },
  }, ['prompt'], { readOnly: false }),
  tool('generate_vector_illustration', 'Generate editable vector graphics and place them. This local build has no vector generation model or AI-credit service, so the tool returns unsupported_remote_capability and places nothing. Import an existing SVG with upload_assets instead.', {
    prompt: { type: 'string', minLength: 1, maxLength: 4000 },
    kind: { type: 'string', enum: ['icon', 'illustration'] },
    width: { type: 'integer', minimum: 16, maximum: 2048 },
    height: { type: 'integer', minimum: 16, maximum: 2048 },
    currentPageId: ID,
    parentNodeId: ID,
  }, ['fileKey', 'prompt'], { readOnly: false }),
  tool('html_to_figma', 'Convert a self-contained HTML document into design layers. The shared local Design API document.import explicitly does not accept HTML, so the tool returns unsupported_remote_capability and creates no layers. Use svg.import or upload_assets for vector artwork.', {
    html: { type: 'string', minLength: 1, maxLength: 52428800 },
    name: { type: 'string', minLength: 1, maxLength: 200 },
    pageId: ID,
    parentId: ID,
    selector: { type: 'string', minLength: 1, maxLength: 512 },
  }, ['fileKey', 'html'], { readOnly: false }),
  tool('send_code_to_figma', 'Import a local project as a Figma Make file or code layer. This local build has no code-layer or project build pipeline, so the tool returns unsupported_remote_capability and imports nothing. workspace.importCopy imports native, Sketch, and FIG documents, not code projects.', {
    pageId: ID,
    repairFrom: { type: 'string', minLength: 1, maxLength: 1024 },
    upload: {
      type: 'object', additionalProperties: false,
      properties: { archivePath: { type: 'string', minLength: 1, maxLength: 1024 } },
    },
  }, ['fileKey'], { readOnly: false }),
  tool('list_generative_plugins', 'List generative plugins in the account library. This local application has no generative-plugin library or account, so the tool returns unsupported_remote_capability instead of a fabricated empty catalog.', {
    cursor: CURSOR,
  }, []),
  tool('get_generative_plugin', 'Read a generative plugin and its source files. No local plugin source store exists, so the tool returns unsupported_remote_capability and no resource URI.', {
    id: ID,
    version: VERSION_SHA,
    includeSource: { type: 'boolean' },
  }, ['id']),
  tool('create_generative_plugin', 'Create a generative plugin starter. This local build has no plugin platform or build service, so the tool returns unsupported_remote_capability and creates no starter. planKey is validated for schema compatibility only.', {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', minLength: 1, maxLength: 2000 },
    planKey: { type: 'string', minLength: 1, maxLength: 256 },
  }, ['name', 'description', 'planKey'], { readOnly: false }),
  tool('update_generative_plugin', 'Replace whole generative plugin source files and metadata. No local plugin source store or build service exists, so the tool returns unsupported_remote_capability and writes nothing.', {
    id: ID,
    commitMessage: { type: 'string', minLength: 1, maxLength: 500 },
    files: {
      type: 'array', maxItems: 100,
      items: {
        type: 'object', additionalProperties: false, required: ['path', 'content'],
        properties: {
          path: { type: 'string', enum: ['code.ts', 'ui.html'] },
          content: { type: 'string', minLength: 1, maxLength: 1000000 },
        },
      },
    },
    metadata: {
      type: 'object', additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200 },
        description: { type: 'string', minLength: 1, maxLength: 2000 },
      },
    },
  }, ['id', 'commitMessage'], { readOnly: false }),
  // list_shaders and get_shader are owned by figma-desktop-tools.mjs (the
  // desktop catalog names) so the facade never advertises a duplicate name.
  tool('list_file_shaders', 'List shader effects and fills used in a file. Local documents have no shader fills or effects and no shader registry, so the tool returns unsupported_remote_capability. This is not an empty successful list.', {}, ['fileKey']),
  tool('create_shader', 'Create a shader effect or fill starter. This local build has no shader platform or build service, so the tool returns unsupported_remote_capability and creates no starter. planKey is validated for schema compatibility only.', {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', minLength: 1, maxLength: 2000 },
    planKey: { type: 'string', minLength: 1, maxLength: 256 },
    kind: { type: 'string', enum: ['effect', 'fill'] },
  }, ['name', 'description', 'planKey', 'kind'], { readOnly: false }),
  tool('update_shader', 'Replace the whole main.ts shader source and metadata. No local shader source store or build service exists, so the tool returns unsupported_remote_capability and writes nothing.', {
    id: ID,
    kind: { type: 'string', enum: ['effect', 'fill'] },
    commitMessage: { type: 'string', minLength: 1, maxLength: 500 },
    files: {
      type: 'array', maxItems: 100,
      items: {
        type: 'object', additionalProperties: false, required: ['path', 'content'],
        properties: {
          path: { type: 'string', enum: ['main.ts'] },
          content: { type: 'string', minLength: 1, maxLength: 1000000 },
        },
      },
    },
    metadata: {
      type: 'object', additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200 },
        description: { type: 'string', minLength: 1, maxLength: 2000 },
        isAnimated: { type: 'boolean' },
        usesMouse: { type: 'boolean' },
      },
    },
  }, ['id', 'kind', 'commitMessage'], { readOnly: false }),
])

const TOOLS_BY_NAME = new Map(REMOTE_FIGMA_TOOLS.map(entry => [entry.name, entry]))
export const REMOTE_FIGMA_TOOL_NAMES = new Set(TOOLS_BY_NAME.keys())

/** Additive gap rows for docs/FIGMA_MCP_FACADE.md consumers. Remote-only
 * capabilities are listed instead of silently absent. */
export const REMOTE_FIGMA_GAPS = Object.freeze([
  { id: 'export_video', tool: 'export_video', status: 'unsupported', detail: 'Listed with the documented fps, quality, constraint, and ttlSeconds schema. Returns unsupported_remote_capability; no MCP video job queue exists, and the bundled FFmpeg encoder in the desktop application is not reachable from this session.' },
  { id: 'get_comments', tool: 'get_comments', status: 'local', detail: 'Reads local document reviews through review.list, including replies, positions, and resolved state. No Figma reactions, mentions, unread state, or image attachments.' },
  { id: 'get_libraries', tool: 'get_libraries', status: 'local', detail: 'Returns the single local-document library with collections, variables, main components, and shared styles, paged by offset. No team, organization, Community, or cross-file library.' },
  { id: 'get_context_for_code_connect', tool: 'get_context_for_code_connect', status: 'local', detail: 'Returns local component variants, properties, slots, template keys, instance ids, and a bounded descendant outline. Read stored mappings separately with get_code_connect_map.' },
  { id: 'search_design_system', tool: 'search_design_system', status: 'local', detail: 'Searches local components, variables, and shared styles in query order. This search does not consult the local Code Connect map.' },
  { id: 'generate_vector_illustration', tool: 'generate_vector_illustration', status: 'unsupported', detail: 'Listed. Returns unsupported_remote_capability; no vector generation model or AI credits exist locally. Import SVG with upload_assets instead.' },
  { id: 'generative_plugins', tool: 'list_generative_plugins, get_generative_plugin, create_generative_plugin, update_generative_plugin', status: 'unsupported', detail: 'All four are listed. Every call returns unsupported_remote_capability; no account plugin library, source store, or build service exists locally.' },
  { id: 'shaders', tool: 'list_shaders, get_shader, list_file_shaders, create_shader, update_shader', status: 'unsupported', detail: 'All five are listed. Every call returns unsupported_remote_capability; the local document model has no shader fills, effects, source store, or build service.' },
])

const UNSUPPORTED = {
  export_video: { capability: 'figma.export.video', hint: 'Use download_assets or vector.export for still assets; no video job was created and nothing was rendered.' },
  generate_figma_design: { capability: 'figma.capture.live_site', hint: 'Nothing was captured or created. Use document.import or upload_assets for assets you already have.' },
  generate_diagram: { capability: 'figma.figjam.diagram', hint: 'No board or file was created. Create local shapes with use_figma instead.' },
  generate_image: { capability: 'figma.ai.image', hint: 'Nothing was generated or placed. Import an existing image with upload_assets.' },
  generate_vector_illustration: { capability: 'figma.ai.vector', hint: 'Nothing was generated or placed. Import an existing SVG with upload_assets.' },
  html_to_figma: { capability: 'figma.import.html', hint: 'No layers were created. document.import rejects HTML; use svg.import or upload_assets for vector artwork.' },
  send_code_to_figma: { capability: 'figma.make.code_layer', hint: 'Nothing was imported. workspace.importCopy accepts native, Sketch, and FIG documents only.' },
  list_generative_plugins: { capability: 'figma.generative_plugins.catalog', hint: 'No plugin catalog is fabricated.' },
  get_generative_plugin: { capability: 'figma.generative_plugins.source', hint: 'No plugin source or resource URI is fabricated.' },
  create_generative_plugin: { capability: 'figma.generative_plugins.create', hint: 'No plugin starter was created.' },
  update_generative_plugin: { capability: 'figma.generative_plugins.update', hint: 'No plugin source or metadata was changed.' },
  list_shaders: { capability: 'figma.shaders.catalog', hint: 'No shader catalog is fabricated.' },
  get_shader: { capability: 'figma.shaders.source', hint: 'No shader source or resource URI is fabricated.' },
  list_file_shaders: { capability: 'figma.shaders.file', hint: 'No empty successful shader list is fabricated.' },
  create_shader: { capability: 'figma.shaders.create', hint: 'No shader starter was created.' },
  update_shader: { capability: 'figma.shaders.update', hint: 'No shader source or metadata was changed.' },
}

const PATTERN_CACHE_LIMIT = 64
const patternCache = new Map()

function matchesPattern(pattern, value) {
  let compiled = patternCache.get(pattern)
  if (!compiled) {
    compiled = new RegExp(pattern)
    if (patternCache.size >= PATTERN_CACHE_LIMIT) patternCache.delete(patternCache.keys().next().value)
    patternCache.set(pattern, compiled)
  }
  return compiled.test(value)
}

function scalarProblems(value, schema, label) {
  if (schema.enum !== undefined && !schema.enum.includes(value)) return `${label} must be one of ${schema.enum.join(', ')}`
  if (schema.type === 'string') {
    if (typeof value !== 'string') return `${label} must be a string`
    if (schema.minLength !== undefined && value.length < schema.minLength) return `${label} must be at least ${schema.minLength} characters`
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${label} must be at most ${schema.maxLength} characters`
    if (schema.pattern !== undefined && !matchesPattern(schema.pattern, value)) return `${label} has an invalid format`
    return null
  }
  if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value)) return `${label} must be an integer`
    if (schema.minimum !== undefined && value < schema.minimum) return `${label} must be at least ${schema.minimum}`
    if (schema.maximum !== undefined && value > schema.maximum) return `${label} must be at most ${schema.maximum}`
    return null
  }
  if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${label} must be a finite number`
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) return `${label} must be greater than ${schema.exclusiveMinimum}`
    if (schema.minimum !== undefined && value < schema.minimum) return `${label} must be at least ${schema.minimum}`
    if (schema.maximum !== undefined && value > schema.maximum) return `${label} must be at most ${schema.maximum}`
    return null
  }
  if (schema.type === 'boolean') return typeof value === 'boolean' ? null : `${label} must be a boolean`
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${label} must be an array`
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${label} must contain at least ${schema.minItems} items`
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${label} must contain at most ${schema.maxItems} items`
    for (let index = 0; index < value.length; index++) {
      const problem = schema.items === undefined ? null : valueProblems(value[index], schema.items, `${label}[${index}]`)
      if (problem) return problem
    }
    return null
  }
  if (schema.type === 'object') {
    if (!isRecord(value)) return `${label} must be an object`
    const properties = isRecord(schema.properties) ? schema.properties : {}
    if (schema.additionalProperties === false) {
      const extra = Object.keys(value).filter(key => !Object.hasOwn(properties, key))
      if (extra.length) return `${label} does not accept ${extra.join(', ')}`
    }
    for (const key of schema.required ?? []) if (value[key] === undefined) return `${label}.${key} is required`
    for (const [key, child] of Object.entries(properties)) {
      if (value[key] === undefined) continue
      const problem = valueProblems(value[key], child, `${label}.${key}`)
      if (problem) return problem
    }
    return null
  }
  return null
}

function valueProblems(value, schema, label) {
  return isRecord(schema) ? scalarProblems(value, schema, label) : null
}

/** Validate one tool call against the same schema advertised in tools/list.
 * The MCP server forwards arguments without schema enforcement, so this is the
 * authoritative input check for this module. Unknown arguments are rejected
 * before any Design API read or write. */
export function remoteToolArgumentsProblem(name, args) {
  const definition = TOOLS_BY_NAME.get(name)
  if (!definition) return 'Unknown tool'
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const properties = definition.inputSchema.properties
  const extra = Object.keys(args).filter(key => !Object.hasOwn(properties, key))
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  for (const key of definition.inputSchema.required) if (args[key] === undefined) return `${key} is required`
  for (const [key, schema] of Object.entries(properties)) {
    if (args[key] === undefined) continue
    const problem = valueProblems(args[key], schema, key)
    if (problem) return problem
  }
  return null
}

const imageDataUrl = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]*={0,2})$/

function rasterInfo(dataUrl) {
  const match = imageDataUrl.exec(dataUrl)
  if (!match || !match[2] || match[2].length % 4 !== 0) return null
  const mime = `image/${match[1]}`
  const bytes = Buffer.from(match[2], 'base64')
  const { width, height } = inspectMediaDimensions(bytes, mime, { strictSignatures: true })
  return { mime, bytes, width, height }
}

function blankDocument(fileName) {
  return {
    schemaVersion: 2,
    rasterProfile: 'analytic',
    id: randomUUID(),
    name: fileName,
    pages: [{ id: randomUUID(), name: 'Page 1', children: [], background: '#f5f5f5' }],
    nodes: {},
  }
}

async function whoami(facade, args, context, { failure, done, identityOf }) {
  const problem = remoteToolArgumentsProblem('whoami', args)
  if (problem) return failure('whoami', 'invalid_params', problem)
  let identity = { documentId: '', session: 0, revision: 0 }
  let document = null
  if (facade.methodNames.has('document.get')) {
    const read = await facade.call('document.get', {}, context)
    if (!read.ok) return read
    identity = identityOf(read)
    document = { documentId: read.documentId, name: typeof read.result?.name === 'string' ? read.result.name : null, fileKey: fileKeyForDocument(read.documentId) }
  }
  return done('whoami', identity, {
    format: 'futureox.local-identity.v1',
    account: { kind: 'local-application', authenticated: true, remote: false },
    handle: 'futureox-local',
    email: null,
    plans: [{ key: 'local::0', name: 'Futureox Design local workspace', role: 'owner', seat: 'owner' }],
    seat: 'owner',
    document,
    note: 'This is the local Futureox application identity, not a Figma account. email is null and there are no remote plans, teams, seats, OAuth grants, or AI credits.',
  })
}

async function createNewFile(facade, args, context, { failure, done, identityOf }) {
  const problem = remoteToolArgumentsProblem('create_new_file', args)
  if (problem) return failure('create_new_file', 'invalid_params', problem)
  if (facade.scope !== 'write') return failure('create_new_file', 'read_only', READ_ONLY)
  if (args.editorType !== 'design')
    return failure('create_new_file', 'unsupported_editor_type', `This local editor only creates Design documents. ${args.editorType} files need a Figma FigJam, Slides, or Make workspace; nothing was created.`)
  if (!facade.methodNames.has('workspace.importCopy'))
    return failure('create_new_file', 'create_file_unavailable', 'workspace.importCopy is not available in this session. Enable the desktop workspace write grant to save a new local design. No Figma cloud file was created.')
  if (typeof args.rootHandle !== 'string' || !args.rootHandle.trim() || args.rootHandle.length > 512)
    return failure('create_new_file', 'workspace_grant_required', 'Pass rootHandle from the current desktop workspace grant. This local tool saves into that local workspace and has no cloud drafts folder.')
  const mutationId = args.mutationId ?? randomUUID()
  const fences = await facade.fences(context)
  if (!fences.ok) return fences
  const draft = blankDocument(args.fileName)
  const created = await facade.call('workspace.importCopy', {
    rootHandle: args.rootHandle,
    format: 'native-json',
    content: JSON.stringify(draft),
    mutationId,
  }, context, fences)
  if (!created.ok) return created
  return done('create_new_file', identityOf(created), {
    format: 'futureox.local-file.v1',
    editorType: 'design',
    fileName: args.fileName,
    opened: false,
    planKeyIgnored: args.planKey !== undefined,
    projectIdIgnored: args.projectId !== undefined,
    ...created.result,
    note: 'Saved a blank local design. It is not active; call open_document with the same rootHandle and the returned documentHandle to switch. No Figma cloud file or URL was created.',
  })
}

function commentText(value) {
  const text = String(value ?? '')
  return text.length > COMMENT_TEXT_LIMIT
    ? { message: text.slice(0, COMMENT_TEXT_LIMIT), messageTruncated: true }
    : { message: text, messageTruncated: false }
}

function commentThread(review) {
  const messages = Array.isArray(review.messages) ? review.messages : []
  const shown = messages.slice(0, COMMENT_MESSAGE_LIMIT)
  const first = shown[0] ?? {}
  const replies = shown.slice(1, COMMENT_REPLY_LIMIT + 1).map(message => ({
    id: message.id, parentId: review.id, author: message.author, createdAt: message.createdAt, ...commentText(message.text),
  }))
  return {
    id: review.id,
    threadId: review.id,
    parentId: null,
    kind: review.kind,
    resolved: review.resolved,
    pageId: review.pageId,
    nodeId: review.nodeId ?? null,
    position: review.position,
    author: first.author ?? null,
    createdAt: first.createdAt ?? null,
    ...commentText(first.text),
    totalMessages: messages.length,
    replies,
    repliesTruncated: messages.length - 1 > replies.length,
    messagesTruncated: messages.length > shown.length,
  }
}

function isFigmaShapedId(value) {
  if (typeof value !== 'string') return false
  const normalized = normalizeNodeId(value)
  return isSimpleNodeId(normalized) || isMetadataNodeId(normalized)
}

async function resolveRemoteId(facade, rawId, context, identity, toolName, failure) {
  if (rawId === undefined || !isFigmaShapedId(rawId) || typeof facade?.resolveNode !== 'function') {
    return { ok: true, localId: rawId }
  }
  const resolved = await facade.resolveNode(rawId, context, identity, { allowLocalId: true })
  if (typeof resolved.error === 'string') return { ok: false, response: failure(toolName, 'invalid_params', resolved.error, identity) }
  if (!resolved.ok) return { ok: false, response: { ...resolved, method: toolName } }
  if (resolved.missing) {
    return { ok: false, response: failure(toolName, 'not_found', `Node ${normalizeNodeId(rawId)} is not in this document.`, identity ?? resolved.identity) }
  }
  return { ok: true, localId: resolved.localId, identity: resolved.identity }
}

async function getComments(facade, args, context, { failure, done, identityOf }) {
  const problem = remoteToolArgumentsProblem('get_comments', args)
  if (problem) return failure('get_comments', 'invalid_params', problem)
  for (const key of ['author', 'mentionedUser', 'unread', 'threadStarterOnly'])
    if (args[key] !== undefined) return failure('get_comments', 'unsupported_filter', `${key} has no local equivalent. Local reviews store a fixed author label, no mentions, no read/unread state, and no separate thread-starter records. Filter by pageId, nodeId, resolved, or threadId instead.`)
  if (!facade.methodNames.has('review.list'))
    return failure('get_comments', 'comments_unavailable', 'review.list is not available in this Design API session. This local document has no readable comment model in the current grant.')
  const resolvedPage = await resolveRemoteId(facade, args.pageId, context, undefined, 'get_comments', failure)
  if (!resolvedPage.ok) return resolvedPage.response
  const resolvedNode = await resolveRemoteId(facade, args.nodeId, context, resolvedPage.identity, 'get_comments', failure)
  if (!resolvedNode.ok) return resolvedNode.response
  const pageId = resolvedPage.localId
  const nodeId = resolvedNode.localId
  const offset = args.offset ?? 0
  const limit = args.limit ?? 50
  const scan = nodeId !== undefined || args.resolved !== undefined || args.threadId !== undefined
  let identity = resolvedNode.identity ?? resolvedPage.identity ?? null
  let rows = []
  if (scan) {
    let at = 0
    let pages = 0
    while (at < COMMENT_SCAN_LIMIT && pages < COMMENT_SCAN_MAX_PAGES && rows.length < COMMENT_SCAN_LIMIT) {
      context.signal?.throwIfAborted()
      pages += 1
      const listed = await facade.call('review.list', { ...(pageId ? { pageId } : {}), offset: at, limit: COMMENT_PAGE_LIMIT }, context, identity ?? undefined)
      if (!listed.ok) return listed
      identity = identity ?? identityOf(listed)
      const items = Array.isArray(listed.result?.items) ? listed.result.items : []
      rows.push(...items)
      const next = listed.result?.nextOffset
      if (next === null || next === undefined || !items.length) break
      if (!Number.isSafeInteger(next) || next <= at) {
        return failure('get_comments', 'invalid_backend', 'Design API review.list returned a non-advancing nextOffset.', identity)
      }
      at = next
    }
    rows = rows.filter(review =>
      (nodeId === undefined || review.nodeId === nodeId) &&
      (args.resolved === undefined || review.resolved === args.resolved) &&
      (args.threadId === undefined || review.id === args.threadId))
    if (rows.length > COMMENT_SCAN_LIMIT) rows = rows.slice(0, COMMENT_SCAN_LIMIT)
  } else {
    const listed = await facade.call('review.list', { ...(pageId ? { pageId } : {}), offset, limit }, context, identity ?? undefined)
    if (!listed.ok) return listed
    identity = identityOf(listed)
    rows = Array.isArray(listed.result?.items) ? listed.result.items : []
    const total = Number.isSafeInteger(listed.result?.total) ? listed.result.total : rows.length
    return done('get_comments', identity, {
      format: 'futureox.local-comments.v1',
      comments: rows.map(commentThread),
      total,
      offset,
      limit,
      nextOffset: Number.isSafeInteger(listed.result?.nextOffset) ? listed.result.nextOffset : null,
      resolvedFilterApplied: false,
      note: 'Local document reviews only. No Figma feedback threads, reactions, mentions, unread state, image attachments, or remote publishing.',
    })
  }
  const total = rows.length
  const page = rows.slice(offset, offset + limit)
  return done('get_comments', identity, {
    format: 'futureox.local-comments.v1',
    comments: page.map(commentThread),
    total,
    offset,
    limit,
    nextOffset: offset + limit < total ? offset + limit : null,
    resolvedFilterApplied: args.resolved !== undefined,
    note: 'Local document reviews only. Filters are applied across at most 2000 local reviews. No Figma feedback threads, reactions, mentions, unread state, image attachments, or remote publishing.',
  })
}

const listOf = result => Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : []

async function getLibraries(facade, args, context, { failure, done, identityOf }) {
  const problem = remoteToolArgumentsProblem('get_libraries', args)
  if (problem) return failure('get_libraries', 'invalid_params', problem)
  const offset = args.offset ?? 0
  const document = await facade.call('document.get', {}, context)
  if (!document.ok) return document
  const identity = identityOf(document)
  const collections = facade.methodNames.has('collection.list')
    ? await facade.call('collection.list', {}, context, identity) : null
  if (collections && !collections.ok) return collections
  const variables = facade.methodNames.has('variable.list')
    ? await facade.call('variable.list', {}, context, identity) : null
  if (variables && !variables.ok) return variables
  const styles = facade.methodNames.has('style.list')
    ? await facade.call('style.list', {}, context, identity) : null
  if (styles && !styles.ok) return styles
  const components = facade.methodNames.has('component.list')
    ? await facade.call('component.list', {}, context, identity) : null
  if (components && !components.ok) return components
  const variableList = listOf(variables?.result)
  const styleList = listOf(styles?.result)
  const collectionList = listOf(collections?.result)
  const componentList = listOf(components?.result)
  const library = {
    key: 'local-document',
    name: typeof document.result?.name === 'string' && document.result.name ? document.result.name : 'Local document',
    description: 'Local Futureox variable collections, variables, components, and shared styles in the enabled document.',
    source: 'local',
    added: true,
    collections: collectionList.map(collection => ({
      id: collection.id, name: collection.name, modes: collection.modes, defaultMode: collection.defaultMode, activeMode: collection.activeMode,
    })),
    variableCount: variableList.length,
    componentCount: componentList.length,
    styleCount: styleList.length,
  }
  return done('get_libraries', identity, {
    format: 'futureox.local-libraries.v1',
    libraries: offset === 0 ? [library] : [],
    offset,
    total: 1,
    nextOffset: null,
    note: 'Only the local document library exists. Team, organization, Community, and cross-file libraries are unavailable; variables, components, and styles are the local library assets.',
  })
}

async function searchDesignSystem(facade, args, context, { failure, done, identityOf }) {
  const problem = remoteToolArgumentsProblem('search_design_system', args)
  if (problem) return failure('search_design_system', 'invalid_params', problem)
  const needsVariables = args.queries.some(entry => entry.entity === 'variable')
  const needsStyles = args.queries.some(entry => entry.entity === 'style')
  const wantsComponents = args.queries.some(entry => entry.entity === 'component')
  if (needsVariables && !facade.methodNames.has('variable.list'))
    return failure('search_design_system', 'method_unavailable', 'variable.list is not available in this Design API session, so variable queries cannot be answered honestly.')
  if (needsStyles && !facade.methodNames.has('style.list'))
    return failure('search_design_system', 'method_unavailable', 'style.list is not available in this Design API session, so style queries cannot be answered honestly.')
  const document = await facade.call('document.get', {}, context)
  if (!document.ok) return document
  const identity = identityOf(document)
  const variables = needsVariables ? await facade.call('variable.list', {}, context, identity) : null
  if (variables && !variables.ok) return variables
  const styles = needsStyles ? await facade.call('style.list', {}, context, identity) : null
  if (styles && !styles.ok) return styles
  const componentIndexed = wantsComponents && facade.methodNames.has('component.list')
  const components = componentIndexed ? await facade.call('component.list', {}, context, identity) : null
  if (components && !components.ok) return components
  const variableList = listOf(variables?.result)
  const styleList = listOf(styles?.result)
  const componentList = listOf(components?.result)
  const lowerNamesBySource = new Map()
  const lowerNameAt = (source, index, item) => {
    let names = lowerNamesBySource.get(source)
    if (!names) {
      names = new Array(source.length)
      lowerNamesBySource.set(source, names)
    }
    let name = names[index]
    if (name === undefined) {
      name = String(item.name ?? '').toLowerCase()
      names[index] = name
    }
    return name
  }
  const results = args.queries.map(entry => {
    const query = entry.query.toLowerCase()
    if (entry.entity === 'component' && !componentIndexed) {
      return {
        entity: 'component', query: entry.query, status: 'unsupported', matches: [],
        note: 'component.list is not available in this Design API session. No matches are fabricated.',
      }
    }
    const source = entry.entity === 'component' ? componentList : entry.entity === 'variable' ? variableList : styleList
    const matches = []
    for (let index = 0; index < source.length && matches.length < MATCH_LIMIT; index += 1) {
      const item = source[index]
      if (!lowerNameAt(source, index, item).includes(query)) continue
      matches.push({
        id: item.id,
        name: item.name,
        kind: entry.entity === 'component' ? (item.componentSet ? 'component-set' : 'component') : item.kind,
        ...(entry.entity === 'variable' ? { collectionId: item.collection, values: item.values } : {}),
        ...(entry.entity === 'component' ? {
          componentSet: item.componentSet === true,
          variants: isRecord(item.variants) ? item.variants : {},
          propertyKeys: isRecord(item.properties) ? Object.keys(item.properties) : [],
          slotIds: isRecord(item.slots) ? Object.keys(item.slots) : [],
        } : {}),
        ...(args.includeLibraryKeys ? { libraryKey: 'local-document' } : {}),
      })
    }
    return { entity: entry.entity, query: entry.query, status: 'ok', matches }
  })
  return done('search_design_system', identity, {
    format: 'futureox.design-system-search.v1',
    results,
    libraries: [{ key: 'local-document', name: 'Local document', source: 'local' }],
    disableCodeConnectIgnored: args.disableCodeConnect !== undefined,
    note: 'Searches components, variables, and shared styles in the enabled document. Read stored mappings separately with get_code_connect_map.',
  })
}

async function getContextForCodeConnect(facade, args, context, { failure, done, identityOf }) {
  const problem = remoteToolArgumentsProblem('get_context_for_code_connect', args)
  if (problem) return failure('get_context_for_code_connect', 'invalid_params', problem)
  const resolved = await resolveRemoteId(facade, args.nodeId, context, undefined, 'get_context_for_code_connect', failure)
  if (!resolved.ok) return resolved.response
  const targetId = resolved.localId
  const node = await facade.call('node.get', { id: targetId }, context, resolved.identity)
  if (!node.ok) return node
  const identity = identityOf(node)
  const source = isRecord(node.result?.node) ? node.result.node : {}
  const component = isRecord(source.component) ? source.component : null
  let template = {}
  let instanceIds = []
  if (component && facade.methodNames.has('component.get')) {
    const detail = await facade.call('component.get', { componentId: targetId }, context, identity)
    if (!detail.ok) return detail
    template = isRecord(detail.result?.template) ? detail.result.template : {}
    instanceIds = Array.isArray(detail.result?.instanceIds) ? detail.result.instanceIds.slice(0, 100) : []
  }
  let descendants = []
  let descendantsTruncated = false
  if (facade.methodNames.has('node.find')) {
    const found = await facade.call('node.find', { rootId: targetId, limit: 100 }, context, identity)
    if (!found.ok) return found
    const nodes = Array.isArray(found.result?.nodes) ? found.result.nodes : []
    descendants = nodes.filter(entry => entry.id !== targetId).slice(0, 100).map(entry => ({
      id: entry.id, name: entry.name, kind: entry.kind, parentId: entry.parentId ?? null,
    }))
    descendantsTruncated = found.result?.nextCursor !== null && found.result?.nextCursor !== undefined
  }
  return done('get_context_for_code_connect', identity, {
    format: 'futureox.component-context.v1',
    fileKeyIgnored: args.fileKey !== undefined,
    node: {
      id: node.result?.id ?? targetId, name: node.result?.name, kind: node.result?.kind,
      width: node.result?.width, height: node.result?.height, childCount: node.result?.childCount,
    },
    isComponent: component !== null,
    componentSet: source.componentSet === true,
    componentKey: typeof source.componentKey === 'string' ? source.componentKey : null,
    variants: isRecord(component?.variants) ? component.variants : {},
    properties: isRecord(component?.properties) ? Object.fromEntries(Object.entries(component.properties).map(([key, property]) => [key, {
      name: property?.name, kind: property?.kind, targetKey: property?.targetKey,
      defaultValue: property?.defaultValue, alsoTargets: property?.alsoTargets ?? [], unbound: property?.unbound === true,
    }])) : {},
    slots: isRecord(component?.slots) ? component.slots : {},
    template,
    instanceIds,
    instance: isRecord(source.instance) ? { componentId: source.instance.componentId, slotContents: source.instance.slotContents ?? {}, propertyValues: source.instance.propertyValues ?? {} } : null,
    descendants,
    descendantsTruncated,
    codeConnect: {
      available: false, mappings: [],
      note: 'Read stored Code Connect mappings separately with get_code_connect_map.',
    },
    note: 'Local Futureox component metadata for the enabled document.',
  })
}

async function exportVideo(facade, args, context, { failure }) {
  const problem = remoteToolArgumentsProblem('export_video', args)
  if (problem) return failure('export_video', 'invalid_params', problem)
  if ((args.nodeId === undefined) === (args.jobId === undefined))
    return failure('export_video', 'invalid_params', 'Provide either nodeId to start an export or jobId to poll an existing job, not both and not neither. Nothing was rendered.')
  if (args.constraint !== undefined) {
    const { type, value } = args.constraint
    if (type === 'SCALE' && value > 10) return failure('export_video', 'invalid_params', 'constraint.value for SCALE must be at most 10')
    if (type !== 'SCALE' && value > 4096) return failure('export_video', 'invalid_params', `constraint.value for ${type} must be at most 4096 pixels`)
  }
  const boundary = UNSUPPORTED.export_video
  return failure('export_video', UNSUPPORTED_REMOTE_CAPABILITY, args.jobId === undefined
    ? `export_video was not executed. ${boundary.hint}`
    : `export_video was not executed. No video job exists locally because this server cannot start MP4 exports, so polling cannot succeed. ${boundary.hint}`, undefined, {
    capability: boundary.capability, hint: boundary.hint, docs: FIGMA_REMOTE_DOC,
  })
}

const assetName = (asset, index) => asset.name ?? `Asset ${index + 1}`

/** Validate every asset before the first Design API call. A malformed later
 * item must not leave earlier items committed. */
function prepareAsset(asset, index) {
  const hasDataUrl = asset.dataUrl !== undefined
  const hasContent = asset.content !== undefined
  if (hasDataUrl === hasContent) return { error: `assets[${index}] requires exactly one of dataUrl or content` }
  // `content` is SVG text by contract. Treat it as SVG when mimeType is omitted
  // instead of rejecting a schema-valid inline SVG.
  const isSvg = asset.mimeType === 'image/svg+xml' || (hasContent && asset.mimeType === undefined)
  if (isSvg) {
    if (!hasContent || hasDataUrl) return { error: `assets[${index}] is SVG and requires content text, not dataUrl` }
    const contentBytes = Buffer.byteLength(asset.content, 'utf8')
    if (contentBytes > UPLOAD_ASSET_BYTES) return { error: `assets[${index}] exceeds 512 KiB`, code: 'asset_too_large' }
    if (!isValidSvgMarkup(asset.content)) return { error: `assets[${index}].content must be valid static SVG markup without scripts or external references` }
    return { kind: 'svg', name: assetName(asset, index), content: asset.content, encodedBytes: Buffer.byteLength(JSON.stringify(asset.content), 'utf8') }
  }
  if (!hasDataUrl || hasContent) return { error: `assets[${index}] is raster and requires a base64 dataUrl, not content` }
  const info = rasterInfo(asset.dataUrl)
  if (!info) return { error: `assets[${index}].dataUrl must be a PNG, JPEG, GIF, or WebP base64 data URL` }
  if (!info.bytes.byteLength) return { error: `assets[${index}].dataUrl is empty` }
  if (info.bytes.byteLength > UPLOAD_ASSET_BYTES) return { error: `assets[${index}] exceeds 512 KiB`, code: 'asset_too_large' }
  if (asset.mimeType !== undefined && asset.mimeType !== info.mime) return { error: `assets[${index}].mimeType ${asset.mimeType} does not match ${info.mime}` }
  if (!Number.isSafeInteger(info.width) || !Number.isSafeInteger(info.height) || info.width < 1 || info.height < 1) {
    return { error: `assets[${index}].dataUrl does not contain valid ${info.mime} signature bytes and dimensions` }
  }
  if (info.width > UPLOAD_ASSET_MAX_DIMENSION || info.height > UPLOAD_ASSET_MAX_DIMENSION || info.width * info.height > UPLOAD_ASSET_MAX_PIXELS) {
    return { error: `assets[${index}] dimensions ${info.width}x${info.height} exceed the ${UPLOAD_ASSET_MAX_DIMENSION}px side or ${UPLOAD_ASSET_MAX_PIXELS} pixel limit` }
  }
  return {
    kind: 'raster', name: assetName(asset, index), mime: info.mime, dataUrl: asset.dataUrl,
    encodedBytes: Buffer.byteLength(asset.dataUrl, 'utf8'),
    width: info.width,
    height: info.height,
  }
}

const uploadParentId = (args, index) => Array.isArray(args.nodeIds) ? args.nodeIds[index] : args.nodeId

/** One Design API operation per asset. The caller submits the whole list
 * through batch.apply so the editor either commits every asset or none. */
function assetOperation(asset, index, args, fit) {
  const parentId = uploadParentId(args, index)
  if (asset.kind === 'svg') {
    return {
      method: 'svg.import',
      params: {
        format: 'svg', content: asset.content, name: asset.name,
        ...(args.currentPageId ? { pageId: args.currentPageId } : {}),
      },
    }
  }
  return {
    method: 'node.create',
    params: {
      kind: 'rectangle',
      ...(parentId ? { parentId } : args.currentPageId ? { parentId: args.currentPageId } : {}),
      x: index * 24, y: index * 24, width: asset.width, height: asset.height,
      patch: {
        name: asset.name,
        fills: [{ kind: 'image', color: '#000000', opacity: 1, visible: true, angle: 0, stops: [], image: asset.dataUrl, fit }],
      },
    },
  }
}

function importedAsset(asset, operation, index, args) {
  const parentId = uploadParentId(args, index)
  const result = isRecord(operation?.result) ? operation.result : isRecord(operation) ? operation : {}
  if (asset.kind === 'svg') {
    return {
      index, name: asset.name, mimeType: 'image/svg+xml', kind: 'svg',
      nodeId: Array.isArray(result.rootIds) ? result.rootIds[0] : undefined,
      rootIds: result.rootIds, warnings: result.warnings,
      ...(parentId ? { parentIdIgnored: parentId } : {}),
    }
  }
  return { index, name: asset.name, mimeType: asset.mime, kind: 'raster', nodeId: result.id, width: asset.width, height: asset.height }
}

function rejectedUpload(result, fences) {
  const prior = isRecord(result.error?.details) ? result.error.details : {}
  return {
    ...result,
    method: 'upload_assets',
    documentId: result.documentId || fences.documentId,
    session: result.session || fences.session,
    revision: Number.isSafeInteger(result.revision) ? result.revision : fences.revision,
    error: {
      ...result.error,
      details: { ...prior, committed: false, imported: [] },
    },
  }
}

function isProtectedUploadTarget(doc, hiddenPages, targetId, pageId) {
  if (!hiddenPages || hiddenPages.size === 0) return false
  if (typeof pageId === 'string' && pageId && hiddenPages.has(pageId)) return true
  if (typeof targetId === 'string' && targetId && hiddenPages.has(targetId)) return true
  if (!pageId && typeof targetId === 'string' && targetId && isRecord(doc) && Array.isArray(doc.pages)) {
    const nodes = isRecord(doc.nodes) ? doc.nodes : null
    for (const page of doc.pages) {
      if (!isRecord(page) || typeof page.id !== 'string' || !hiddenPages.has(page.id) || !Array.isArray(page.children)) continue
      const stack = [...page.children]
      const seen = new Set()
      while (stack.length) {
        const cur = stack.pop()
        if (typeof cur !== 'string' || seen.has(cur)) continue
        seen.add(cur)
        if (cur === targetId) return true
        if (nodes && Object.hasOwn(nodes, cur) && Array.isArray(nodes[cur]?.children)) {
          for (const child of nodes[cur].children) stack.push(child)
        }
      }
    }
  }
  return false
}

async function uploadAssets(facade, args, context, { failure, done, identityOf }) {
  const problem = remoteToolArgumentsProblem('upload_assets', args)
  if (problem) return failure('upload_assets', 'invalid_params', problem)
  if (facade.scope !== 'write') return failure('upload_assets', 'read_only', READ_ONLY)
  if (args.nodeId !== undefined && args.nodeIds !== undefined) {
    return failure('upload_assets', 'invalid_params', 'Provide either nodeId or nodeIds, not both. Nothing was uploaded.')
  }
  if (args.scaleMode === 'CROP') {
    return failure('upload_assets', 'unsupported_scale_mode', 'scaleMode CROP is not supported locally because cropping requires an explicit image transform; use FILL, FIT, or STRETCH instead.')
  }
  const scaleMode = args.scaleMode ?? 'FILL'
  const fit = SCALE_MODE_TO_FIT[scaleMode]
  if (!Array.isArray(args.assets) || !args.assets.length)
    return failure('upload_assets', 'inline_assets_required', 'This local server has no upload-URL endpoint. Send up to 60 assets inline with assets[] entries: dataUrl for PNG, JPEG, GIF, or WebP, or content for SVG. Nothing was uploaded.')
  if (args.count !== undefined && args.count !== args.assets.length)
    return failure('upload_assets', 'invalid_params', 'count must equal the number of inline assets')
  if (args.nodeIds !== undefined && args.nodeIds.length !== args.assets.length)
    return failure('upload_assets', 'invalid_params', 'nodeIds length must equal the number of inline assets. Nothing was uploaded.')
  const prepared = []
  let totalEncodedBytes = 0
  for (let index = 0; index < args.assets.length; index++) {
    const asset = prepareAsset(args.assets[index], index)
    if (asset.error) return failure('upload_assets', asset.code ?? 'invalid_params', asset.error)
    totalEncodedBytes += asset.encodedBytes
    if (totalEncodedBytes > UPLOAD_BATCH_ENCODED_BYTES) {
      return failure('upload_assets', 'asset_too_large', 'Combined inline assets exceed 896 KiB (within the 1 MiB HTTP request body limit). Split into smaller batches.')
    }
    prepared.push(asset)
  }
  const requiredMethods = ['batch.apply']
  if (prepared.some(asset => asset.kind === 'svg')) requiredMethods.push('svg.import')
  if (prepared.some(asset => asset.kind === 'raster')) requiredMethods.push('node.create')
  const missing = requiredMethods.find(method => !facade.methodNames.has(method))
  if (missing) return failure('upload_assets', 'method_unavailable', `${missing} is not available in this Design API session, so the upload was not started. Nothing was imported.`)
  const fences = await facade.fences(context)
  if (!fences.ok) return fences
  const resolvedPage = await resolveRemoteId(facade, args.currentPageId, context, fences, 'upload_assets', failure)
  if (!resolvedPage.ok) return resolvedPage.response
  const resolvedParent = await resolveRemoteId(facade, args.nodeId, context, fences, 'upload_assets', failure)
  if (!resolvedParent.ok) return resolvedParent.response
  let resolvedNodeIds
  if (Array.isArray(args.nodeIds)) {
    resolvedNodeIds = []
    for (const rawNodeId of args.nodeIds) {
      const resolved = await resolveRemoteId(facade, rawNodeId, context, fences, 'upload_assets', failure)
      if (!resolved.ok) return resolved.response
      resolvedNodeIds.push(resolved.localId)
    }
  }
  const resolvedArgs = {
    ...args,
    ...(resolvedPage.localId !== undefined ? { currentPageId: resolvedPage.localId } : {}),
    ...(resolvedParent.localId !== undefined ? { nodeId: resolvedParent.localId } : {}),
    ...(resolvedNodeIds !== undefined ? { nodeIds: resolvedNodeIds } : {}),
  }
  const hiddenPages = protectedPageIds(fences.document, { strict: false }).hidden
  if (hiddenPages.size > 0) {
    if (resolvedPage.localId !== undefined && hiddenPages.has(resolvedPage.localId)) {
      return failure('upload_assets', 'not_found', 'Protected external library, internal, or auxiliary pages cannot be targeted for asset uploads.', fences)
    }
    const targetIds = []
    if (resolvedParent.localId !== undefined) targetIds.push(resolvedParent.localId)
    if (Array.isArray(resolvedNodeIds)) {
      for (const id of resolvedNodeIds) if (!targetIds.includes(id)) targetIds.push(id)
    }
    if (!targetIds.length && resolvedPage.localId === undefined &&
        typeof fences.document?.activePageId === 'string' && hiddenPages.has(fences.document.activePageId)) {
      return failure('upload_assets', 'not_found', 'Protected external library, internal, or auxiliary pages cannot be targeted for asset uploads.', fences)
    }
    for (const targetId of targetIds) {
      if (isProtectedUploadTarget(fences.document, hiddenPages, targetId)) {
        return failure('upload_assets', 'not_found', 'Protected external library, internal, or auxiliary pages cannot be targeted for asset uploads.', fences)
      }
      if (facade.methodNames.has('node.get')) {
        const read = await facade.call('node.get', { id: targetId }, context, fences)
        if (!read.ok && read.error?.code === 'stale_revision') return rejectedUpload(read, fences)
        const nodePageId = typeof read.result?.pageId === 'string'
          ? read.result.pageId
          : (typeof read.result?.node?.pageId === 'string' ? read.result.node.pageId : undefined)
        if (read.ok && isProtectedUploadTarget(fences.document, hiddenPages, targetId, nodePageId)) {
          return failure('upload_assets', 'not_found', 'Protected external library, internal, or auxiliary pages cannot be targeted for asset uploads.', fences)
        }
      }
    }
  }
  context.signal?.throwIfAborted()
  const operations = prepared.map((asset, index) => assetOperation(asset, index, resolvedArgs, fit))
  // One expectedRevision for the whole call. batch.apply stages every
  // operation and publishes one undo entry, or publishes nothing. A later
  // item must not observe a revision the previous item already advanced.
  const result = await facade.call('batch.apply', { operations, label: 'Upload inline assets' }, context, fences)
  if (!result.ok) return rejectedUpload(result, fences)
  if (result.documentId !== fences.documentId || result.session !== fences.session)
    return failure('upload_assets', 'stale_session', 'The document or editor session changed during the asset import. Read the document before another upload.', identityOf(result), { committed: true, imported: [] })
  if (!Number.isSafeInteger(result.revision) || result.revision <= fences.revision)
    return failure('upload_assets', 'invalid_backend', 'Design API acknowledged the upload without advancing the document revision. Read the document before another upload.', identityOf(result), { acknowledged: true, revisionAdvanced: false, imported: [] })
  const staged = Array.isArray(result.result?.operations) ? result.result.operations : null
  if (!staged || staged.length !== prepared.length)
    return failure('upload_assets', 'invalid_backend', 'Design API committed the upload without one result per asset. Read the document before another upload.', identityOf(result), { committed: true, imported: [] })
  const imported = prepared.map((asset, index) => importedAsset(asset, staged[index], index, resolvedArgs))
  return done('upload_assets', identityOf(result), {
    format: 'futureox.local-upload.v1',
    assets: imported,
    imported: imported.length,
    atomic: true,
    scaleMode,
    fit,
    scaleModeIgnored: false,
    batchCommitIgnored: args.batchCommit !== undefined,
    note: 'Inline local import only. SVG content becomes editable vector layers; raster data becomes a rectangle with the exact embedded image bytes and mapped scaleMode fit (FILL->cover, FIT->contain, STRETCH->stretch). Every asset was submitted in one batch.apply against the revision read before the call. A revision conflict commits none of them. nodeId/nodeIds select a parent container, not an existing fill. No upload URL, temporary URL, or remote storage was created.',
  })
}

const unsupported = (name, { readOnly = true } = {}) => async (facade, args, context, { failure }) => {
  const problem = remoteToolArgumentsProblem(name, args)
  if (problem) return failure(name, 'invalid_params', problem)
  if (!readOnly && facade.scope !== 'write') return failure(name, 'read_only', READ_ONLY)
  const boundary = UNSUPPORTED[name]
  return failure(name, UNSUPPORTED_REMOTE_CAPABILITY, `${name} was not executed. ${boundary.hint}`, undefined, {
    capability: boundary.capability, hint: boundary.hint, docs: FIGMA_REMOTE_DOC,
  })
}

const HANDLERS = new Map([
  ['whoami', whoami],
  ['create_new_file', createNewFile],
  ['get_comments', getComments],
  ['get_libraries', getLibraries],
  ['search_design_system', searchDesignSystem],
  ['get_context_for_code_connect', getContextForCodeConnect],
  ['export_video', exportVideo],
  ['upload_assets', uploadAssets],
  ['generate_figma_design', unsupported('generate_figma_design', { readOnly: false })],
  ['generate_diagram', unsupported('generate_diagram', { readOnly: false })],
  ['generate_image', unsupported('generate_image', { readOnly: false })],
  ['generate_vector_illustration', unsupported('generate_vector_illustration', { readOnly: false })],
  ['html_to_figma', unsupported('html_to_figma', { readOnly: false })],
  ['send_code_to_figma', unsupported('send_code_to_figma', { readOnly: false })],
  ['list_generative_plugins', unsupported('list_generative_plugins')],
  ['get_generative_plugin', unsupported('get_generative_plugin')],
  ['create_generative_plugin', unsupported('create_generative_plugin', { readOnly: false })],
  ['update_generative_plugin', unsupported('update_generative_plugin', { readOnly: false })],
  ['list_file_shaders', unsupported('list_file_shaders')],
  ['create_shader', unsupported('create_shader', { readOnly: false })],
  ['update_shader', unsupported('update_shader', { readOnly: false })],
])

/** Dispatch one Figma remote/catalog tool through the enabled local Design API.
 * The caller supplies the facade and its response builders so both modules
 * produce the same { ok, method, documentId, session, revision } envelope. */
export async function callRemoteFigmaTool(facade, name, args, context, helpers) {
  const handler = HANDLERS.get(name)
  if (!handler) return helpers.failure(name, 'unknown_tool', `Unknown Figma-shaped tool ${name}`)
  // The facade failure builder keys the fourth argument as response identity.
  // Add an explicit fifth argument for typed error details without changing
  // the core facade envelope.
  const withDetails = {
    ...helpers,
    failure: (method, code, message, identity, details) => {
      const response = helpers.failure(method, code, message, identity)
      if (details !== undefined) response.error = { ...response.error, details }
      return response
    },
  }
  const toolArgs = args === undefined ? {} : args
  if (!isRecord(toolArgs)) return withDetails.failure(name, 'invalid_params', 'Tool arguments must be an object')
  return handler(facade, toolArgs, context, withDetails)
}
