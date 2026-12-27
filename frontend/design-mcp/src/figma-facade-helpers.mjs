import { isRecord } from './framing.mjs'
import { base64ByteLength } from './base64.mjs'
import { FIGMA_COMPATIBILITY_GAPS } from './figma-weave-tools.mjs'
import { REMOTE_FIGMA_GAPS } from './figma-remote-tools.mjs'
import { SIMPLE_NODE_ID, figmaGuidSchema, isMetadataNodeId, normalizeNodeId } from './figma-ids.mjs'

/** Explicit compatibility surface for AI clients that already speak Figma MCP.
 * These names are not added to the shared Design API registry. Every call is
 * translated into that API. This module does not store a document, eval plugin
 * code, or claim Figma account, library, or pixel parity. */
export const FIGMA_MCP_INSTRUCTIONS = 'Futureox Design Figma-shaped MCP facade for the document whose desktop automation bridge is enabled. Tools call the existing Design API; this server applies document/session/revision fences itself. Loopback Streamable HTTP supports POST JSON-RPC, one GET text/event-stream per session, Mcp-Session-Id, MCP-Protocol-Version, and DELETE. The MCP endpoint and temporary asset URLs both require Authorization: Bearer; asset ids are unguessable and expire. fileKey selects the open document. get_metadata speaks connected node ids (1:2, instance ids such as I1:2, and three-part T ids such as T1:2;3:4;5:6), lists pages as Futureox canvas XML when nodeId is omitted or unknown by default, and has no cursor. Set FUTUREOX_FIGMA_METADATA_RECOVERY_ERRORS=1 on the facade process to return a tool error with a bounded recovery page list for an unknown node in the bound file. It does not add a selection preamble or hasMotion. get_design_context returns React and Tailwind. get_screenshot returns a PNG URL (inline PNG only when enableBase64Response is true) and separates rendered size from natural size. get_variable_defs requires a node and returns the variables and styles used on it, including ones installed from a library. download_assets returns temporary URLs for up to 20 nodes in png, jpg, svg, or pdf, plus original uploaded images. By default explicit defaultFormat and defaultScale override authored node export settings, unlike Figma remote download_assets where authored settings take precedence and these values are fallbacks only; set FUTUREOX_FIGMA_PRESET_FIRST=1 (or true) to opt into that vendor preset-first precedence locally. use_figma runs JavaScript with the figma global on the editor Plugin API host. loadAllPagesAsync, setPluginData, and createImageAsync are unsupported. This process does not eval plugin source. upload_assets imports inline SVG or raster assets in one batch.apply because no upload-URL endpoint exists locally; a revision conflict commits none of that call. get_selection and open_document are Futureox extension tools, labeled [Futureox extension] and listed by default. Set FUTUREOX_FIGMA_STRICT_TOOLS=1 to omit those two from tools/list; calls stay available. Cancellation cannot undo a committed edit.'
export const FIGMA_ASSET_LIMIT = 20
export const FIGMA_EXTENSION_TOOLS = Object.freeze(['get_selection', 'open_document'])
export const FUTUREOX_FIGMA_STRICT_TOOLS_ENV = 'FUTUREOX_FIGMA_STRICT_TOOLS'
export const FUTUREOX_FIGMA_PRESET_FIRST_ENV = 'FUTUREOX_FIGMA_PRESET_FIRST'
export const EXTENSION_TOOL_NAMES = new Set(FIGMA_EXTENSION_TOOLS)
export const ASSET_BATCH_BYTES = 32 * 1024 * 1024
export const ASSET_MIN_SCALE = 0.01
export const ASSET_ONE_X_MAX = 4096
export const FIND_PAGE = 1000
export const OUTLINE_LIMIT = 2000
export const METADATA_NODES_INLINE_LIMIT = 200
export const METADATA_RESPONSE_BUDGET = 248 * 1024
export const NODE_INDEX_MAX_NODES = 100_000
export const NODE_INDEX_MAX_PAGES = 200
export const VARIABLE_WALK = 200
export const RESOLVE_LIMIT = 64
export const SELECTION_DETAIL = 20
export const SVG_ASSET_ATTEMPTS = FIGMA_ASSET_LIMIT * 2
export const RAW_IMAGE_FORMAT = Object.freeze({ 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/webp': 'webp' })

const FILE_KEY_SCHEMA = { type: 'string', minLength: 22, maxLength: 128, pattern: '^[0-9a-zA-Z]{22,128}$', description: 'Key of the open document. A document UUID without hyphens is that key; any other document id uses the SHA-256 hex of futureox-file-key and the id. whoami returns it.' }
const SIMPLE_NODE_SCHEMA = { type: 'string', pattern: '^\\d+[:-]\\d+$', description: 'Figma node id, for example 1:2 or the URL form 1-2.' }
export const METADATA_NODE_HINT = 'a Figma id such as 1:2, an instance id such as I1:2, or a three-part T id such as T1:2;3:4;5:6'
export const METADATA_NODE_ERROR = `nodeId must be ${METADATA_NODE_HINT}`
const METADATA_NODE_SCHEMA = figmaGuidSchema('Connected node id: 1:2 or 1-2, an instance id such as I1:2 or I1:2;3:4, or a three-part T id such as T1:2;3:4;5:6. Omit it to list pages.')
const DESIGN_CONTEXT_NODE_SCHEMA = figmaGuidSchema('Connected node id: 1:2 or 1-2, an instance id such as I1:2 or I1:2;3:4, or a three-part T id such as T1:2;3:4;5:6.')
const CLIENT_LIST_SCHEMA = description => ({ type: 'string', maxLength: 2048, description })

export const FIGMA_MCP_GAPS = Object.freeze([
  { id: 'whoami', tool: 'whoami', status: 'local', detail: 'Returns the local Futureox identity, one local plan key, and the local owner seat. No Figma email, plan, team, or OAuth grant.' },
  { id: 'create_new_file', tool: 'create_new_file', status: 'local', detail: 'Creates a blank local design through workspace.importCopy and returns a documentHandle. FigJam, Slides, and Make editor types return unsupported_editor_type.' },
  { id: 'generate_figma_design', tool: 'generate_figma_design', status: 'unsupported', detail: 'Listed. Returns unsupported_remote_capability; no browser capture or live-site layer conversion.' },
  { id: 'generate_diagram', tool: 'generate_diagram', status: 'unsupported', detail: 'Listed. Returns unsupported_remote_capability; no FigJam document type or Mermaid layout service.' },
  { id: 'generate_image', tool: 'generate_image', status: 'unsupported', detail: 'Listed. Returns unsupported_remote_capability; no image model or AI-credit placement.' },
  { id: 'html_to_figma', tool: 'html_to_figma', status: 'unsupported', detail: 'Listed. Returns unsupported_remote_capability; document.import explicitly rejects HTML and no HTML layout converter exists locally.' },
  { id: 'upload_assets', tool: 'upload_assets', status: 'local', detail: 'Inline SVG imports as editable vectors; PNG, JPEG, GIF, and WebP become exact embedded image fills (up to 512 KiB per asset, 896 KiB combined encoded payload per call within the 1 MiB HTTP body limit). All assets in one call share one batch.apply and one expected revision. A revision conflict commits none of them. No upload URLs or remote storage.' },
  { id: 'send_code_to_figma', tool: 'send_code_to_figma', status: 'unsupported', detail: 'Listed. Returns unsupported_remote_capability; no Figma Make or code-layer build service.' },
  { id: 'local_code_connect_map', tool: 'get_code_connect_map, get_code_connect_suggestions, add_code_connect_map, send_code_connect_mappings', status: 'partial', detail: 'Listed desktop/Dev Mode names. Reads and writes the host-owned bounded local Code Connect store when the desktop automation bridge advertises codeConnect.* (shared with the desktop Dev Mode panel and persisted locally), with a process-local fallback when no host methods are advertised. Mappings are keyed by the live document revision and validated against live component/instance identity so stale references are never applied to another component. Not the Figma cloud Code Connect store and it never modifies the design document. Requests with no local mapping return unsupported_remote_capability.' },
  { id: 'figjam', tool: 'get_figjam', status: 'unsupported', detail: 'Listed and discoverable, but Futureox has no FigJam board model or connectors. Every call returns unsupported_remote_capability.' },
  { id: 'motion_context', tool: 'get_motion_context', status: 'partial', detail: 'Reads authored local animation clips and keyframes plus authored prototype interactions, and derives a CSS snippet. Not Figma timeline playback, Motion code generation, or a rendered animation.' },
  { id: 'shaders', tool: 'get_shader, list_shaders, list_file_shaders, create_shader, update_shader', status: 'partial', detail: 'Listed and discoverable. When the local automation session exposes shader.get/shader.list, get_shader and list_shaders read bounded local WGSL shader definitions authored in the open document; sessions without those methods return unsupported_remote_capability without calling the Design API. list_file_shaders, create_shader, and update_shader remain remote-only capability boundaries; there is no cloud shader service or build pipeline.' },
  { id: 'futureox_extension_tools', tool: 'get_selection, open_document', status: 'partial', detail: 'Futureox extension tools, not names in the Figma tools index. Descriptions are prefixed [Futureox extension] and the names are listed by default so existing clients keep working. FUTUREOX_FIGMA_STRICT_TOOLS=1 omits them from tools/list only; calls remain available.' },
  ...REMOTE_FIGMA_GAPS.filter(gap => gap.id !== 'shaders'),
  { id: 'use_figma_plugin_javascript', tool: 'use_figma', status: 'local', detail: 'Requires fileKey, code, and description. code runs on the editor QuickJS Plugin API host with the figma global. loadAllPagesAsync, setPluginData, and createImageAsync return unsupported_api. The MCP process does not eval the source. There is no operations array.' },
  { id: 'download_assets_urls_pdf_raw', tool: 'download_assets', status: 'local', detail: 'Requires fileKey and nodeId. Up to 20 comma-separated Figma ids. The connected Figma schema pattern is one id; this server also accepts the tools-and-prompts list of up to 20. By default explicit defaultFormat and defaultScale each override node export settings, whereas Figma\'s remote download_assets uses authored export settings first and treats these defaults only as fallbacks. Set FUTUREOX_FIGMA_PRESET_FIRST=1 (or true) to opt into that vendor preset-first precedence locally; it is off by default and the native design_* tools stay unchanged. Omitted values use the first png, jpg, svg, pdf, or pdf-vector setting, then png at scale 1. PDF is the product CPU bitmap PDF, including when the setting is pdf-vector. Returns temporary bearer-protected URLs for those renders, for up to 20 original JPEG, PNG, GIF, or WebP fills (format and rawImagesTruncated; no Figma imageHash), and for up to 20 SVG assets chosen by the local vector-subtree rule (not Figma\'s icon classifier). All published assets in one call share one byte and entry budget bounded by the temporary asset store so earlier URLs in the same response are never evicted; excess assets stop publishing and report truncated / rawImagesTruncated / svgAssetsTruncated. A 1x render that does not use a node export scale is capped at 4096 px.' },
  { id: 'design_context_not_react', tool: 'get_design_context', status: 'local', detail: 'Requires fileKey and nodeId. Returns local React and Tailwind derived from context.get, not the Figma cloud code generator. clientFrameworks, clientLanguages, and skillNames are comma-separated strings; an array of names is still accepted. clientFrameworks filters stored Code Connect labels. Omit it, or pass unknown, to use the stored Dev Mode mappings. disableCodeConnect, excludeScreenshot, and forceCode are booleans. A screenshot is included unless excludeScreenshot is true. Image fills become URL constants when a remote URI or embedded bytes can be published. Other fields without a Tailwind equivalent stay in unmapped.' },
  { id: 'screenshot_is_cpu_export', tool: 'get_screenshot', status: 'local', detail: 'Requires fileKey and a Figma node id. PNG only. maxDimension defaults to 1024 and caps at 65536. contentsOnly defaults to false and includes overlapping page content inside the node bounds; true renders the node alone. The default result is a temporary URL and curl instructions; enableBase64Response also includes the PNG. width/height are the rendered PNG and original_width/original_height are the node bounds. Pixels are the local product CPU export, not a window, the GPU canvas, or a Figma cloud render.' },
  { id: 'file_key_ignored', tool: 'fileKey', status: 'local', detail: 'fileKey must match the open document. A different key is rejected and does not read another file. get_metadata speaks connected node ids: 1:2, instance ids such as I1:2, and three-part T ids such as T1:2;3:4;5:6. The first page that is not already one of those ids is 0:1. The outline is Futureox XML, capped at 2000 nodes and the 256 KiB MCP tool-response budget (omitting the redundant nodes array when needed and setting truncated when capped), with no selection preamble and no hasMotion attribute.' },
  { id: 'team_libraries', tool: 'get_variable_defs', status: 'partial', detail: 'Requires fileKey and nodeId. Returns variables and styles used on that node, including instance overrides, alias targets, and style-level variable bindings on referenced shared paint, text, and effect styles, with a resolved literal when variable.resolve is available. An installed document library is named only when the id is namespaced to designSystem.libraries. teamLibraries is false: team, organization, and Community libraries are not available, and local variables are not labeled as a library. This is not the Figma name-to-value map.' },
  { id: 'streamable_http_get', tool: 'GET /mcp', status: 'partial', detail: 'POST JSON-RPC, one GET text/event-stream per session, Mcp-Session-Id, MCP-Protocol-Version and DELETE are implemented on loopback with the desktop bearer grant. There is no remote OAuth or multi-user service.' },
  { id: 'no_remote_account', tool: 'remote MCP', status: 'absent', detail: 'Loopback HTTP and stdio only. No mcp.figma.com, OAuth, or multi-user account.' },
  ...FIGMA_COMPATIBILITY_GAPS,
])

const KINDS = new Set(['slice', 'frame', 'section', 'group', 'rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector', 'text'])
const IGNORED = new Set()
const EXPORT_SETTING_FORMATS = new Set(['png', 'jpg', 'jpeg', 'svg', 'pdf', 'pdf-vector'])
const EXPORT_PLAN_FORMATS = new Set(['png', 'jpg', 'svg', 'pdf'])
const SVG_LEAF_KINDS = new Set(['vector', 'ellipse', 'polygon', 'star', 'line'])
const SVG_CONTAINER_KINDS = new Set(['frame', 'group'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const MAX_OPERATION_COORD = 1e7
const MAX_OPERATION_NAME_CHARS = 512
const MAX_OPERATION_TEXT_CHARS = 100_000
const MAX_OPERATION_FILLS = 16
const MAX_OPERATION_NODE_IDS = 500

function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function hasUnsafeChars(value) {
  return UNSAFE_TEXT_RE.test(value) || hasLoneSurrogate(value)
}

export const tool = (name, description, properties, required = [], annotations) => ({
  name,
  description,
  inputSchema: { type: 'object', additionalProperties: false, properties: { ...properties,
    sessionId: { type: 'string', minLength: 1, maxLength: 256, description: 'Optional local session assertion. Use the current HTTP Mcp-Session-Id or the packaged stdio session. A different value is rejected.' },
  }, required },
  annotations: annotations ?? { readOnlyHint: name !== 'use_figma' && name !== 'open_document', destructiveHint: name === 'use_figma' || name === 'open_document', idempotentHint: name !== 'use_figma' && name !== 'open_document', openWorldHint: false },
})

export const FIGMA_MCP_TOOLS = Object.freeze([
  tool('get_metadata', 'Lightweight XML outline of ids, names, types, positions, and sizes. Omit nodeId to list top-level pages as canvas elements. The first page that is not already a connected guid is 0:1. nodeId is 1:2, an instance id such as I1:2 or I1:2;3:4, or a three-part T id such as T1:2;3:4;5:6. An unknown id in that form returns the page list. There is no cursor. This outline has no selection preamble and no hasMotion attribute.', {
    fileKey: FILE_KEY_SCHEMA,
    nodeId: METADATA_NODE_SCHEMA,
  }, ['fileKey']),
  tool('get_selection', '[Futureox extension] Read the active page and current selection. Up to 20 nodes include id, name, kind, size, and world bounds. This is not a name in the Figma MCP tools index; the Figma desktop server implies selection in other tools. Listed by default and omitted from tools/list when FUTUREOX_FIGMA_STRICT_TOOLS=1.', {}),
  tool('get_design_context', 'Local React and Tailwind for one node in the open document, plus the variables and styles it uses. This is not the Figma cloud design-to-code service. A screenshot is included unless excludeScreenshot is true. clientFrameworks is a comma-separated list such as react or react,vue and filters stored Code Connect labels; omit it, or pass unknown, to use the stored Dev Mode mappings. disableCodeConnect skips those mappings. forceCode returns React and Tailwind when the node is larger than one context page. clientLanguages and skillNames are comma-separated strings and are recorded, not executed. Image fills become URL constants when the fill has a remote URI or its embedded bytes can be published on this loopback connection.', {
    fileKey: FILE_KEY_SCHEMA,
    nodeId: DESIGN_CONTEXT_NODE_SCHEMA,
    clientFrameworks: CLIENT_LIST_SCHEMA('Comma-separated frameworks, for example react or react,vue. Filters stored Code Connect labels. Omit it, or pass unknown, to use the stored Dev Mode mappings. An array of names is also accepted.'),
    clientLanguages: CLIENT_LIST_SCHEMA('Comma-separated languages, for example typescript. Recorded with the result. The generated source stays React and Tailwind. An array of names is also accepted.'),
    disableCodeConnect: { type: 'boolean', description: 'Skip stored Code Connect snippets. Set this only when the caller asks to disable Code Connect.' },
    excludeScreenshot: { type: 'boolean', description: 'Omit the screenshot. The default includes one.' },
    forceCode: { type: 'boolean', description: 'Return React and Tailwind even when the node is larger than one context page.' },
    skillNames: CLIENT_LIST_SCHEMA('Comma-separated skill names. Recorded for this call. This document session does not load or run skills. An array of names is also accepted.'),
  }, ['fileKey', 'nodeId']),
  tool('get_screenshot', 'PNG of one node from the local product CPU exporter. This is not an application window, the GPU canvas, or a Figma cloud render. The default result is a short-lived URL and curl instructions that send the same Authorization bearer as this connection. Set enableBase64Response to also include the PNG inline when it fits the MCP response. maxDimension defaults to 1024 and must be an integer from 1 to 65536. contentsOnly defaults to false and includes overlapping page content inside the node bounds; true renders the node alone. width and height are the PNG; original_width and original_height are the node bounds.', {
    fileKey: FILE_KEY_SCHEMA,
    nodeId: SIMPLE_NODE_SCHEMA,
    maxDimension: { type: 'integer', minimum: 1, maximum: 65536, default: 1024, description: 'Longest rendered side. Default 1024. Positive integer, at most 65536.' },
    contentsOnly: { type: 'boolean', default: false, description: 'Default false. Include overlapping page content inside the node bounds. True renders the node alone.' },
    enableBase64Response: { type: 'boolean', default: false, description: 'Default false. True also includes the PNG inline when it fits the MCP response. The URL is always returned.' },
  }, ['fileKey', 'nodeId']),
  tool('get_variable_defs', 'Variables and styles used on one node, including instance overrides and style-level variable bindings on shared paint, text, and effect styles: colors, spacing, and typography. Requires fileKey and nodeId. A page id uses the layers on that page. Installed document libraries are named on the entries they contributed. Team, organization, and Community libraries are not available. Resolved literals come from variable.resolve. This is not the Figma name-to-value map.', {
    fileKey: FILE_KEY_SCHEMA,
    nodeId: SIMPLE_NODE_SCHEMA,
    clientFrameworks: CLIENT_LIST_SCHEMA('Optional comma-separated frameworks, for example react or react,vue. An array of names is also accepted.'),
    clientLanguages: CLIENT_LIST_SCHEMA('Optional comma-separated languages, for example typescript. An array of names is also accepted.'),
  }, ['fileKey', 'nodeId']),
  tool('download_assets', 'Export up to 20 nodes and return temporary bearer URLs. nodeId is one Figma id or a comma-separated list of up to 20. The connected Figma schema accepts one id; this server also accepts the public tools-and-prompts list. By default an explicit defaultFormat overrides the node export format, and an explicit defaultScale overrides the node export scale; Figma\'s remote download_assets instead uses authored export settings first and treats these values as fallbacks only. Set FUTUREOX_FIGMA_PRESET_FIRST=1 (or true) to opt into vendor preset-first precedence locally; the default behavior and native design_* tools stay unchanged. Omitted values use the first png, jpg, svg, pdf, or pdf-vector export setting, then png at scale 1. PDF bytes are the product CPU bitmap PDF, not a vector PDF. Each call also returns up to 20 original JPEG, PNG, GIF, or WebP fills (format is png, jpeg, gif, webp, or original; there is no Figma imageHash) and up to 20 SVG URLs for a local vector subtree: vector, ellipse, polygon, star, and line nodes, or a frame or group whose descendants are only those kinds. That selection is not Figma\'s icon classifier and is not a set returned by get_design_context. SVG asset scale is 1. Scopes the SVG exporter rejects are omitted. A 1x render that does not use a node export scale is capped at 4096 px on the longest edge. Figma marks this tool remote-only; this loopback server implements the export for the open document and is not a Figma cloud call.', {
    fileKey: FILE_KEY_SCHEMA,
    nodeId: { type: 'string', minLength: 3, maxLength: 2000, description: 'One Figma node id, or a comma-separated list of up to 20 ids (1:2 or 1-2). The connected Figma schema pattern is a single id; this server accepts the list.' },
    defaultFormat: { type: 'string', enum: ['png', 'jpg', 'svg', 'pdf'], description: 'When set, overrides the node export format by default. With FUTUREOX_FIGMA_PRESET_FIRST=1 it is only a fallback after authored export settings. Otherwise the first png, jpg, svg, pdf, or pdf-vector export setting is used, then png. pdf and pdf-vector settings both export the product CPU bitmap PDF.' },
    defaultScale: { type: 'number', minimum: ASSET_MIN_SCALE, maximum: 4, description: 'When set, overrides the node export scale by default. With FUTUREOX_FIGMA_PRESET_FIRST=1 it is only a fallback after an in-range authored export-setting scale. Otherwise an in-range export-setting scale is used, then 1. Range 0.01 to 4. A 1x render that does not use a node export scale is capped at 4096 px.' },
  }, ['fileKey', 'nodeId']),
  tool('use_figma', 'Run JavaScript with the figma global against the open document. code is Plugin API JavaScript, at most 50000 characters. description is required and at most 2000 characters. loadAllPagesAsync, setPluginData, and createImageAsync are not supported. This process does not eval code; the editor Plugin API host runs it. Figma marks this tool remote-only; it is listed here so a write client can run that code on the open document.', {
    fileKey: FILE_KEY_SCHEMA,
    code: { type: 'string', minLength: 1, maxLength: 50000, description: 'JavaScript with the figma global. loadAllPagesAsync, setPluginData, and createImageAsync are unsupported.' },
    description: { type: 'string', minLength: 1, maxLength: 2000 },
  }, ['fileKey', 'code', 'description']),
  tool('open_document', '[Futureox extension] Open a saved local design through workspace.open. Requires rootHandle, documentHandle, and mutationId from a workspace grant. This is not Figma create_new_file or a Figma URL open, and it is not in the Figma MCP tools index. Listed by default and omitted from tools/list when FUTUREOX_FIGMA_STRICT_TOOLS=1. A successful open can end this automation session.', { rootHandle: { type: 'string', minLength: 1, maxLength: 512 }, documentHandle: { type: 'string', minLength: 1, maxLength: 512 }, mutationId: { type: 'string', minLength: 1, maxLength: 128 } }, ['rootHandle', 'documentHandle', 'mutationId']),
])

export const failure = (method, code, message, identity = {}, details) => ({
  ok: false, method, documentId: identity.documentId ?? '', session: identity.session ?? 0, revision: identity.revision ?? 0,
  error: { code, message, ...(details === undefined ? {} : { details }) },
})
export const done = (method, identity, result) => ({ ok: true, method, documentId: identity.documentId, session: identity.session, revision: identity.revision, result })
export const identityOf = response => ({ documentId: response.documentId, session: response.session, revision: response.revision })

export function clientList(value, key) {
  if (value === undefined) return { values: undefined }
  if (typeof value === 'string' && hasUnsafeChars(value)) {
    return { error: `${key} contains invalid control or surrogate characters` }
  }
  const items = typeof value === 'string'
    ? (value.length > 2048 ? null : value.split(',').map(part => part.trim()).filter(Boolean))
    : Array.isArray(value) ? value : null
  if (!items || items.length > 20 || items.some(item => {
    if (typeof item !== 'string') return true
    const trimmed = item.trim()
    return !trimmed || item.length > 128 || hasUnsafeChars(item) || FORBIDDEN_KEYS.has(trimmed)
  }))
    return { error: `${key} must be a comma-separated string of at most 20 names` }
  return { values: items.map(item => item.trim()) }
}

export function imageConstName(assetId, used) {
  const words = String(assetId).replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  const body = words.map(word => word[0].toUpperCase() + word.slice(1)).join('').slice(0, 40)
  let base = `img${body || 'Asset'}`
  if (!/^img[A-Za-z][A-Za-z0-9]*$/.test(base)) base = 'imgAsset'
  let name = base
  let index = 2
  while (used.has(name)) {
    name = `${base}${index}`
    index += 1
  }
  used.add(name)
  return name
}

export function downloadNodeIds(value, nodeIdsArg) {
  let rawParts
  if (value === undefined && Array.isArray(nodeIdsArg)) {
    if (!nodeIdsArg.length || nodeIdsArg.length > FIGMA_ASSET_LIMIT || nodeIdsArg.some(item => typeof item !== 'string' || !item.trim())) {
      return { error: `nodeIds lists 1 to ${FIGMA_ASSET_LIMIT} node ids` }
    }
    rawParts = Array.from(nodeIdsArg, part => typeof part === 'string' ? part.trim() : '')
  } else {
    if (typeof value !== 'string') return { error: 'nodeId is required' }
    rawParts = value.split(',').map(part => part.trim()).filter(Boolean)
    if (!rawParts.length || rawParts.length > FIGMA_ASSET_LIMIT) return { error: `nodeId lists 1 to ${FIGMA_ASSET_LIMIT} Figma node ids` }
  }
  const ids = []
  for (const part of rawParts) {
    if (FORBIDDEN_KEYS.has(part) || hasUnsafeChars(part)) {
      return { error: 'Each nodeId must match ^\\d+[:-]\\d+$, for example 1:2 or 1-2, or be a valid local node id' }
    }
    const normalized = normalizeNodeId(part)
    if (SIMPLE_NODE_ID.test(normalized) || isMetadataNodeId(normalized)) {
      if (!ids.includes(normalized)) ids.push(normalized)
      continue
    }
    if (/^[A-Za-z0-9_.:-]{1,128}$/.test(part) && /[A-Za-z0-9_]/.test(part) && !/^I\d/.test(part) && !/^T\d+[:-]\d+;/.test(part)) {
      if (!ids.includes(part)) ids.push(part)
      continue
    }
    return { error: 'Each nodeId must match ^\\d+[:-]\\d+$, for example 1:2 or 1-2, or be a valid local node id' }
  }
  return { ids }
}

function toolExportFormat(format) {
  if (format === 'jpeg') return 'jpg'
  if (format === 'pdf-vector') return 'pdf'
  return format
}

/** Explicit arguments override one field at a time by default. When
 * presetFirst is enabled as a host-owned opt-in, authored export settings
 * take precedence and explicit defaults are fallbacks only, matching the
 * Figma remote download_assets rule. Omitted fields use the first supported
 * export setting, then png at scale 1. pdf-vector is the product's
 * vector-PDF setting; this path still emits the CPU bitmap PDF. */
export function exportPlan(node, args = {}, { presetFirst = false } = {}) {
  const safeArgs = isRecord(args) ? args : {}
  const explicitFormat = safeArgs.defaultFormat !== undefined
  const explicitScale = safeArgs.defaultScale !== undefined
  let normalizedDefaultFormat
  if (explicitFormat) {
    if (typeof safeArgs.defaultFormat !== 'string') {
      throw new RangeError('defaultFormat must be png, jpg, svg, or pdf')
    }
    const candidate = safeArgs.defaultFormat === 'jpeg' ? 'jpg' : safeArgs.defaultFormat
    if (!EXPORT_PLAN_FORMATS.has(candidate)) {
      throw new RangeError('defaultFormat must be png, jpg, svg, or pdf')
    }
    normalizedDefaultFormat = candidate
  }
  let normalizedDefaultScale
  if (explicitScale) {
    if (typeof safeArgs.defaultScale !== 'number' || !Number.isFinite(safeArgs.defaultScale) ||
        safeArgs.defaultScale < ASSET_MIN_SCALE || safeArgs.defaultScale > 4) {
      throw new RangeError(`defaultScale must be a finite number from ${ASSET_MIN_SCALE} to 4`)
    }
    normalizedDefaultScale = safeArgs.defaultScale
  }
  const settings = Array.isArray(node?.exportSettings) ? node.exportSettings : []
  const setting = settings.find(item => isRecord(item) && EXPORT_SETTING_FORMATS.has(item.format))
  const settingFormat = setting ? toolExportFormat(setting.format) : null
  const authoredScale = setting && Number.isFinite(setting.scale) ? setting.scale : null
  const settingScale = authoredScale !== null && authoredScale >= ASSET_MIN_SCALE && authoredScale <= 4 ? authoredScale : null
  const format = presetFirst
    ? (settingFormat ?? normalizedDefaultFormat ?? 'png')
    : (explicitFormat ? normalizedDefaultFormat : (settingFormat ?? 'png'))
  const scale = presetFirst
    ? (settingScale ?? normalizedDefaultScale ?? 1)
    : (explicitScale ? normalizedDefaultScale : (settingScale ?? 1))
  return {
    format, scale,
    scaleFromSettings: presetFirst ? settingScale !== null : !explicitScale && settingScale !== null,
    pdfEncoding: format === 'pdf' ? 'bitmap' : undefined,
    authoredScaleIgnored: presetFirst
      ? authoredScale !== null && settingScale === null
      : !explicitScale && authoredScale !== null && settingScale === null,
  }
}

export function nodesInSubtree(nodes, rootId) {
  const list = (Array.isArray(nodes) ? nodes : []).filter(node => isRecord(node) && typeof node.id === 'string')
  const byId = new Map(list.map(node => [node.id, node]))
  const cache = new Map()
  const inside = node => {
    const path = []
    const seen = new Set()
    let current = node
    let result = false
    while (current && !seen.has(current.id)) {
      const cached = cache.get(current.id)
      if (cached !== undefined) { result = cached; break }
      if (current.id === rootId) { result = true; break }
      seen.add(current.id)
      path.push(current.id)
      if (typeof current.parentId !== 'string') break
      current = byId.get(current.parentId)
    }
    for (const id of path) cache.set(id, result)
    return result
  }
  return list.filter(inside)
}

/** Local stand-in for "vector layers best represented as SVG". A pure frame
 * or group (including nested pure SVG groups/frames) is one asset and its
 * descendants are not also exported. Hidden nodes (`visible === false` or under
 * a hidden ancestor) are skipped. This is not Figma's icon classifier and not a
 * set get_design_context returns. */
export function selectSvgAssetNodes(nodes) {
  const all = (Array.isArray(nodes) ? nodes : []).filter(node => isRecord(node) && typeof node.id === 'string')
  const allById = new Map(all.map(node => [node.id, node]))
  const visibilityCache = new Map()
  const isEffectivelyVisible = id => {
    const cached = visibilityCache.get(id)
    if (cached !== undefined) return cached
    const path = []
    const seen = new Set()
    let current = allById.get(id)
    let visible = true
    while (current && !seen.has(current.id)) {
      const memo = visibilityCache.get(current.id)
      if (memo !== undefined) { visible = memo; break }
      seen.add(current.id)
      path.push(current.id)
      if (current.visible === false) { visible = false; break }
      if (typeof current.parentId !== 'string') break
      current = allById.get(current.parentId)
    }
    for (const item of path) visibilityCache.set(item, visible)
    return visible
  }
  const list = all.filter(node => isEffectivelyVisible(node.id))
  const byId = new Map(list.map(node => [node.id, node]))
  const childIds = new Map()
  for (const node of list) {
    const parent = typeof node.parentId === 'string' ? node.parentId : ''
    if (!childIds.has(parent)) childIds.set(parent, [])
    childIds.get(parent).push(node.id)
  }
  const descendantIds = (id, seen = new Set()) => {
    const out = []
    for (const child of childIds.get(id) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      out.push(child, ...descendantIds(child, seen))
    }
    return out
  }
  const pureSubtreeCache = new Map()
  const isPureSvgSubtree = (id, visiting = new Set()) => {
    const cached = pureSubtreeCache.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return false
    const node = byId.get(id)
    if (!node) return false
    if (SVG_LEAF_KINDS.has(node.kind)) {
      pureSubtreeCache.set(id, true)
      return true
    }
    if (!SVG_CONTAINER_KINDS.has(node.kind)) {
      pureSubtreeCache.set(id, false)
      return false
    }
    const children = childIds.get(id) ?? []
    if (!children.length) {
      pureSubtreeCache.set(id, false)
      return false
    }
    visiting.add(id)
    const ok = children.every(child => isPureSvgSubtree(child, visiting))
    visiting.delete(id)
    pureSubtreeCache.set(id, ok)
    return ok
  }
  const pure = []
  const pureDescendants = new Map()
  for (const node of list) {
    if (!SVG_CONTAINER_KINDS.has(node.kind)) continue
    if (isPureSvgSubtree(node.id)) {
      pure.push(node)
      pureDescendants.set(node.id, descendantIds(node.id))
    }
  }
  const pureIds = new Set(pure.map(node => node.id))
  const insideCache = new Map()
  const insidePure = id => {
    const path = []
    let current = byId.get(id)
    const seen = new Set()
    let result = false
    while (current && typeof current.parentId === 'string' && !seen.has(current.id)) {
      const cached = insideCache.get(current.id)
      if (cached !== undefined) { result = cached; break }
      seen.add(current.id)
      if (pureIds.has(current.parentId)) { result = true; break }
      path.push(current.id)
      current = byId.get(current.parentId)
    }
    for (const item of path) insideCache.set(item, result)
    return result
  }
  const chosen = pure.filter(node => !insidePure(node.id))
  const covered = new Set()
  for (const node of chosen) {
    covered.add(node.id)
    for (const id of pureDescendants.get(node.id) ?? []) covered.add(id)
  }
  for (const node of list) if (!covered.has(node.id) && SVG_LEAF_KINDS.has(node.kind)) chosen.push(node)
  return chosen
}

function isSafeSvgText(raw) {
  if (typeof raw !== 'string') return false
  let text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) return false
  for (let i = 0; i < 8; i++) {
    const next = text
      .replace(/^<\?xml\b[\s\S]*?\?>\s*/i, '')
      .replace(/^<!--[\s\S]*?-->\s*/, '')
      .replace(/^<!DOCTYPE\s+svg\b[^>]*>\s*/i, '')
      .trim()
    if (next === text) break
    text = next
  }
  if (!/^<svg(?:\s|>|\/)/i.test(text)) return false
  if (!/(?:<\/svg>|\/>)\s*$/i.test(text)) return false
  if (/<script\b/i.test(text) || /<foreignObject\b/i.test(text)) return false
  if (/\bon[a-z]+\s*=/i.test(text) || /\bjavascript\s*:/i.test(text)) return false
  return true
}

function isValidPreviewBuffer(buf, mime) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false
  if (mime === 'image/png') {
    return buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  }
  if (mime === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  }
  if (mime === 'image/gif') {
    if (buf.length < 6) return false
    const header = buf.subarray(0, 6).toString('ascii')
    return header === 'GIF87a' || header === 'GIF89a'
  }
  if (mime === 'image/webp') {
    return buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  if (mime === 'application/pdf') {
    return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-'
  }
  if (mime === 'image/svg+xml') {
    return isSafeSvgText(buf.toString('utf8'))
  }
  return true
}

export function bytesFromPreview(result, mime) {
  const prefix = `data:${mime};base64,`
  if (typeof result?.dataUrl === 'string' && result.dataUrl.startsWith(prefix)) {
    const data = result.dataUrl.slice(prefix.length)
    if (base64ByteLength(data) <= 0) return null
    const buf = Buffer.from(data, 'base64')
    return isValidPreviewBuffer(buf, mime) ? buf : null
  }
  if (mime === 'image/svg+xml' && typeof result?.content === 'string' && isSafeSvgText(result.content)) {
    return Buffer.from(result.content)
  }
  return null
}

export function libraryCatalog(document) {
  if (isRecord(document?.designSystem?.libraries)) return document.designSystem.libraries
  if (isRecord(document?.libraries)) return document.libraries
  return {}
}

export function libraryFor(entryOrId, libraries) {
  const entry = isRecord(entryOrId) ? entryOrId : null
  const id = entry ? entry.id : entryOrId
  const explicitKey = entry && (typeof entry.libraryKey === 'string' && entry.libraryKey
    ? entry.libraryKey
    : typeof entry.libraryId === 'string' && entry.libraryId
      ? entry.libraryId
      : typeof entry.sourceLibraryId === 'string' && entry.sourceLibraryId ? entry.sourceLibraryId : null)
  if (explicitKey) {
    const library = libraries && Object.hasOwn(libraries, explicitKey) ? libraries[explicitKey] : undefined
    if (isRecord(library)) return { key: explicitKey, name: typeof library.name === 'string' && library.name ? library.name : explicitKey }
    if (entry.isLibrary === true) return { key: explicitKey, name: typeof entry.libraryName === 'string' && entry.libraryName ? entry.libraryName : explicitKey }
  }
  if (typeof id !== 'string') return null
  const slash = id.indexOf('/')
  if (slash <= 0) return null
  const key = id.slice(0, slash)
  const library = libraries && Object.hasOwn(libraries, key) ? libraries[key] : undefined
  if (!isRecord(library)) return null
  return { key, name: typeof library.name === 'string' && library.name ? library.name : key }
}

function pushPaintBindingRefs(paint, refs) {
  if (!isRecord(paint) || paint.visible === false) return
  if (isRecord(paint.bindings)) refs.push(paint)
  if (typeof paint.variableId === 'string' && paint.variableId) refs.push({ bindings: { color: paint.variableId } })
  if (Array.isArray(paint.stops)) {
    for (const stop of paint.stops) {
      if (!isRecord(stop)) continue
      if (isRecord(stop.bindings)) refs.push(stop)
      if (typeof stop.variableId === 'string' && stop.variableId) refs.push({ bindings: { color: stop.variableId } })
    }
  }
}

function pushBagBindingRefs(bag, refs) {
  if (!isRecord(bag)) return
  refs.push(bag)
  if (isRecord(bag.tokens)) refs.push(bag.tokens)
  if (Array.isArray(bag.fills)) {
    for (const fill of bag.fills) pushPaintBindingRefs(fill, refs)
  }
  if (Array.isArray(bag.strokes)) {
    for (const stroke of bag.strokes) {
      if (!isRecord(stroke) || stroke.visible === false) continue
      pushPaintBindingRefs(stroke, refs)
      if (isRecord(stroke.paint)) pushPaintBindingRefs(stroke.paint, refs)
    }
  }
  if (Array.isArray(bag.effects)) {
    for (const effect of bag.effects) {
      if (!isRecord(effect) || effect.visible === false) continue
      if (isRecord(effect.bindings)) refs.push(effect)
      if (typeof effect.variableId === 'string' && effect.variableId) refs.push({ bindings: { color: effect.variableId } })
      for (const nested of [effect.glass, effect.noise]) {
        if (!isRecord(nested)) continue
        if (isRecord(nested.bindings)) refs.push(nested)
        if (typeof nested.variableId === 'string' && nested.variableId) refs.push({ bindings: { color: nested.variableId } })
      }
    }
  }
}

/** Authored instance overrides, token bags, paint/stroke/stop bindings, and effect bindings carry variable/style references. */
export function bindingRefs(source) {
  if (!isRecord(source)) return []
  const refs = []
  pushBagBindingRefs(source, refs)
  const overrides = source.instance?.overrides
  if (isRecord(overrides)) {
    for (const fields of Object.values(overrides)) pushBagBindingRefs(fields, refs)
  }
  return refs
}

/** Instances and local mode maps change variable.resolve. Plain siblings do not. */
export function modeSensitive(source) {
  if (!isRecord(source)) return false
  if (isRecord(source.variableModes) && Object.keys(source.variableModes).length > 0) return true
  return isRecord(source.instance) && !source.instanceOrigin
}

export function unknownArguments(args, allowed) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => !allowed.has(key) && !IGNORED.has(key))
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
}

function solidFill(color) {
  if (typeof color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(color)) {
    return { error: 'fill must be a #RRGGBB color. Pass a Design API paint array as fills when the paint is not a solid hex color.' }
  }
  return { paint: { kind: 'solid', color, opacity: 1, angle: 0, stops: [] } }
}

function own(object, allowed) {
  return Object.keys(object).filter(key => !allowed.includes(key))
}

function asId(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || hasUnsafeChars(value) || FORBIDDEN_KEYS.has(value.trim())) {
    return `${label} must be a nonempty safe string of at most 128 characters`
  }
}

/** Pure check of one structured use_figma operation. Position reads happen later. */
export function validateFigmaOperation(operation) {
  if (!isRecord(operation)) return 'Each operation must be an object'
  const op = operation.op
  if (op === 'create' || op === 'update') {
    for (const key of ['width', 'height', 'x', 'y', 'opacity', 'fontSize']) {
      const value = operation[key]
      if (value === undefined) continue
      if (typeof value !== 'number' || !Number.isFinite(value)) return key + ' must be a finite number'
      if ((key === 'width' || key === 'height') && (value < 0 || value > MAX_OPERATION_COORD)) return key + ` must be between 0 and ${MAX_OPERATION_COORD}`
      if ((key === 'x' || key === 'y') && Math.abs(value) > MAX_OPERATION_COORD) return key + ` must be within ±${MAX_OPERATION_COORD}`
      if (key === 'opacity' && (value < 0 || value > 1)) return 'opacity must be between 0 and 1'
      if (key === 'fontSize' && (value <= 0 || value > 10000)) return 'fontSize must be positive and at most 10000'
    }
    if (operation.name !== undefined) {
      if (typeof operation.name !== 'string' || operation.name.length > MAX_OPERATION_NAME_CHARS || hasUnsafeChars(operation.name)) {
        return `name must be a safe string of at most ${MAX_OPERATION_NAME_CHARS} characters`
      }
    }
    if (operation.text !== undefined) {
      if (typeof operation.text !== 'string' || operation.text.length > MAX_OPERATION_TEXT_CHARS || operation.text.includes('\0') || hasLoneSurrogate(operation.text)) {
        return `text must be a valid string of at most ${MAX_OPERATION_TEXT_CHARS} characters`
      }
    }
    if (operation.visible !== undefined && typeof operation.visible !== 'boolean') return 'visible must be a boolean'
    if (operation.locked !== undefined && typeof operation.locked !== 'boolean') return 'locked must be a boolean'
    if (operation.fills !== undefined && (!Array.isArray(operation.fills) || operation.fills.length > MAX_OPERATION_FILLS || !operation.fills.every(item => isRecord(item) && typeof item.kind === 'string' && item.kind.length > 0 && item.kind.length <= 32))) {
      return `fills must be an array of at most ${MAX_OPERATION_FILLS} paint objects`
    }
  }
  if ((op === 'create' || op === 'move') && operation.index !== undefined &&
      (!Number.isSafeInteger(operation.index) || operation.index < 0)) return 'index must be a nonnegative integer'
  if (op === 'delete' || op === 'move' || op === 'select') {
    if (operation.nodeId !== undefined && asId(operation.nodeId, 'nodeId')) return asId(operation.nodeId, 'nodeId')
    if (operation.nodeIds !== undefined) {
      if (!Array.isArray(operation.nodeIds) || operation.nodeIds.length > MAX_OPERATION_NODE_IDS || (op !== 'select' && !operation.nodeIds.length)) return 'Expected a node id list'
      for (const id of operation.nodeIds) if (asId(id, 'nodeIds')) return asId(id, 'nodeIds')
    }
  }
  if (op === 'create') {
    const extra = own(operation, ['op', 'kind', 'parentId', 'id', 'index', 'x', 'y', 'width', 'height', 'name', 'text', 'fontSize', 'opacity', 'visible', 'fill', 'fills'])
    if (extra.length) return `create does not accept ${extra.join(', ')}`
    if (!KINDS.has(operation.kind)) return `create kind must be one of ${[...KINDS].join(', ')}`
    if (operation.fill !== undefined && operation.fills !== undefined) return 'Pass fill or fills, not both'
    if (operation.fill !== undefined && solidFill(operation.fill).error) return solidFill(operation.fill).error
    if (operation.parentId !== undefined && asId(operation.parentId, 'parentId')) return asId(operation.parentId, 'parentId')
    if (operation.id !== undefined && asId(operation.id, 'id')) return asId(operation.id, 'id')
    return null
  }
  if (op === 'update') {
    const extra = own(operation, ['op', 'nodeId', 'name', 'text', 'fontSize', 'opacity', 'visible', 'locked', 'width', 'height', 'x', 'y', 'fill', 'fills', 'transform'])
    if (extra.length) return `update does not accept ${extra.join(', ')}`
    if (asId(operation.nodeId, 'nodeId')) return asId(operation.nodeId, 'nodeId')
    if (operation.fill !== undefined && operation.fills !== undefined) return 'Pass fill or fills, not both'
    if (operation.fill !== undefined && solidFill(operation.fill).error) return solidFill(operation.fill).error
    if (operation.transform !== undefined) {
      if (!Array.isArray(operation.transform) || operation.transform.length !== 6 ||
          !Array.from(operation.transform).every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= MAX_OPERATION_COORD)) {
        return 'transform must be [a, b, c, d, tx, ty]'
      }
      const det = operation.transform[0] * operation.transform[3] - operation.transform[1] * operation.transform[2]
      if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return 'transform must be invertible'
    }
    if ((operation.x !== undefined || operation.y !== undefined) && operation.transform !== undefined) return 'Pass x/y or transform, not both'
    if (!['name', 'text', 'fontSize', 'opacity', 'visible', 'locked', 'width', 'height', 'x', 'y', 'fill', 'fills', 'transform'].some(key => operation[key] !== undefined)) return 'update requires at least one property'
    return null
  }
  if (op === 'delete') {
    const extra = own(operation, ['op', 'nodeId', 'nodeIds'])
    if (extra.length) return `delete does not accept ${extra.join(', ')}`
    if (operation.nodeId !== undefined && operation.nodeIds !== undefined) return 'Pass nodeId or nodeIds, not both'
    if (operation.nodeId === undefined && !Array.isArray(operation.nodeIds)) return 'delete requires nodeId or nodeIds'
    return null
  }
  if (op === 'select') {
    const extra = own(operation, ['op', 'nodeIds', 'pageId'])
    if (extra.length) return `select does not accept ${extra.join(', ')}`
    if (!Array.isArray(operation.nodeIds)) return 'select requires nodeIds'
    if (operation.pageId !== undefined && asId(operation.pageId, 'pageId')) return asId(operation.pageId, 'pageId')
    return null
  }
  if (op === 'move') {
    const extra = own(operation, ['op', 'nodeId', 'nodeIds', 'parentId', 'index'])
    if (extra.length) return `move does not accept ${extra.join(', ')}`
    if (operation.nodeId !== undefined && operation.nodeIds !== undefined) return 'Pass nodeId or nodeIds, not both'
    if (asId(operation.parentId, 'parentId')) return asId(operation.parentId, 'parentId')
    if (operation.nodeId === undefined && !Array.isArray(operation.nodeIds)) return 'move requires nodeId or nodeIds'
    return null
  }
  return 'operation.op must be create, update, delete, select, or move'
}

export function summarize(result) {
  const node = isRecord(result?.node) ? result.node : {}
  const summary = isRecord(result) ? result : {}
  return {
    id: summary.id ?? node.id, name: summary.name ?? node.name, kind: summary.kind ?? node.kind,
    width: summary.width ?? node.width, height: summary.height ?? node.height, worldBounds: summary.worldBounds,
  }
}

export function asList(result) {
  if (Array.isArray(result)) return result
  if (Array.isArray(result?.variables)) return result.variables
  if (Array.isArray(result?.styles)) return result.styles
  if (Array.isArray(result?.items)) return result.items
  return []
}
