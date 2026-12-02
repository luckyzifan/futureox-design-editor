import { isRecord } from './framing.mjs'
import { buildLocalDesignContext, DESIGN_CONTEXT_NODE_LIMIT } from './figma-design-context.mjs'
import { FIGMA_COMPATIBILITY_GAPS, FIGMA_COMPATIBILITY_TOOLS, callCompatibilityTool, connectedSessionIdProblem, isCompatibilityTool } from './figma-weave-tools.mjs'
import { FIGMA_DESKTOP_TOOL_SPECS, callFigmaDesktopTool, codeConnectMappingsFor, isFigmaDesktopTool } from './figma-desktop-tools.mjs'
import { REMOTE_FIGMA_GAPS, REMOTE_FIGMA_TOOL_NAMES, REMOTE_FIGMA_TOOLS, callRemoteFigmaTool } from './figma-remote-tools.mjs'
import { TemporaryAssetStore, curlForAsset, startTemporaryAssetServer } from './figma-assets.mjs'
import { LocalWeaveRuntime, inspectMediaBytes } from './figma-weave.mjs'
import {
  FILE_KEY_PATTERN, SIMPLE_NODE_ID, fileKeyForDocument, figmaGuidSchema, isMetadataNodeId, isSimpleNodeId,
  metadataXml, normalizeNodeId, pageIdMap, spokenNodeId,
} from './figma-ids.mjs'

export { LocalWeaveRuntime, fileKeyForDocument, metadataXml, normalizeNodeId as normalizeFigmaNodeId, spokenNodeId }

/** Explicit compatibility surface for AI clients that already speak Figma MCP.
 * These names are not added to the shared Design API registry. Every call is
 * translated into that API. This module does not store a document, eval plugin
 * code, or claim Figma account, library, or pixel parity. */
export const FIGMA_MCP_INSTRUCTIONS = 'Futureox Design Figma-shaped MCP facade for the document whose desktop automation bridge is enabled. Tools call the existing Design API; this server applies document/session/revision fences itself. Loopback Streamable HTTP supports POST JSON-RPC, one GET text/event-stream per session, Mcp-Session-Id, MCP-Protocol-Version, and DELETE. The MCP endpoint and temporary asset URLs both require Authorization: Bearer; asset ids are unguessable and expire. fileKey selects the open document. get_metadata speaks connected node ids (1:2, instance ids such as I1:2, and three-part T ids such as T1:2;3:4;5:6), lists pages as Futureox canvas XML when nodeId is omitted or unknown, and has no cursor. It does not add a selection preamble or hasMotion. get_design_context returns React and Tailwind. get_screenshot returns a PNG URL (inline PNG only when enableBase64Response is true) and separates rendered size from natural size. get_variable_defs requires a node and returns the variables and styles used on it, including ones installed from a library. download_assets returns temporary URLs for up to 20 nodes in png, jpg, svg, or pdf, plus original uploaded images. use_figma runs JavaScript with the figma global on the editor Plugin API host. loadAllPagesAsync, setPluginData, and createImageAsync are unsupported. This process does not eval plugin source. upload_assets imports inline SVG or raster assets in one batch.apply because no upload-URL endpoint exists locally; a revision conflict commits none of that call. get_selection and open_document are Futureox extension tools, labeled [Futureox extension] and listed by default. Set FUTUREOX_FIGMA_STRICT_TOOLS=1 to omit those two from tools/list; calls stay available. Cancellation cannot undo a committed edit.'
export const FIGMA_ASSET_LIMIT = 20
export const FIGMA_EXTENSION_TOOLS = Object.freeze(['get_selection', 'open_document'])
export const FUTUREOX_FIGMA_STRICT_TOOLS_ENV = 'FUTUREOX_FIGMA_STRICT_TOOLS'
const EXTENSION_TOOL_NAMES = new Set(FIGMA_EXTENSION_TOOLS)
const ASSET_BATCH_BYTES = 32 * 1024 * 1024
const ASSET_MIN_SCALE = 0.01
const ASSET_ONE_X_MAX = 4096
const FIND_PAGE = 1000
const OUTLINE_LIMIT = 2000
const VARIABLE_WALK = 200
const RESOLVE_LIMIT = 64
const FILE_KEY_SCHEMA = { type: 'string', minLength: 22, maxLength: 128, pattern: '^[0-9a-zA-Z]{22,128}$', description: 'Key of the open document. A document UUID without hyphens is that key; any other document id uses the SHA-256 hex of futureox-file-key and the id. whoami returns it.' }
const SIMPLE_NODE_SCHEMA = { type: 'string', pattern: '^\\d+[:-]\\d+$', description: 'Figma node id, for example 1:2 or the URL form 1-2.' }
const METADATA_NODE_HINT = 'a Figma id such as 1:2, an instance id such as I1:2, or a three-part T id such as T1:2;3:4;5:6'
const METADATA_NODE_ERROR = `nodeId must be ${METADATA_NODE_HINT}`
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
  { id: 'upload_assets', tool: 'upload_assets', status: 'local', detail: 'Inline SVG imports as editable vectors; PNG, JPEG, GIF, and WebP become exact embedded image fills. All assets in one call share one batch.apply and one expected revision. A revision conflict commits none of them. No upload URLs or remote storage.' },
  { id: 'send_code_to_figma', tool: 'send_code_to_figma', status: 'unsupported', detail: 'Listed. Returns unsupported_remote_capability; no Figma Make or code-layer build service.' },
  { id: 'local_code_connect_map', tool: 'get_code_connect_map, get_code_connect_suggestions, add_code_connect_map, send_code_connect_mappings', status: 'partial', detail: 'Listed desktop/Dev Mode names. Reads and writes a bounded process-local Code Connect map keyed by the live document revision and validated against local component/instance identity. Not the Figma cloud Code Connect store, not durable across MCP processes, and it never modifies the design document. Requests with no local mapping return unsupported_remote_capability.' },
  { id: 'figjam', tool: 'get_figjam', status: 'unsupported', detail: 'Listed and discoverable, but Futureox has no FigJam board model or connectors. Every call returns unsupported_remote_capability.' },
  { id: 'motion_context', tool: 'get_motion_context', status: 'partial', detail: 'Reads authored local animation clips and keyframes plus authored prototype interactions, and derives a CSS snippet. Not Figma timeline playback, Motion code generation, or a rendered animation.' },
  { id: 'shaders', tool: 'get_shader, list_shaders, list_file_shaders, create_shader, update_shader', status: 'unsupported', detail: 'All five are listed and discoverable, but Futureox has no shader library or shader source model. Every call returns unsupported_remote_capability and does not call the Design API.' },
  { id: 'futureox_extension_tools', tool: 'get_selection, open_document', status: 'partial', detail: 'Futureox extension tools, not names in the Figma tools index. Descriptions are prefixed [Futureox extension] and the names are listed by default so existing clients keep working. FUTUREOX_FIGMA_STRICT_TOOLS=1 omits them from tools/list only; calls remain available.' },
  ...REMOTE_FIGMA_GAPS.filter(gap => gap.id !== 'shaders'),
  { id: 'use_figma_plugin_javascript', tool: 'use_figma', status: 'local', detail: 'Requires fileKey, code, and description. code runs on the editor QuickJS Plugin API host with the figma global. loadAllPagesAsync, setPluginData, and createImageAsync return unsupported_api. The MCP process does not eval the source. There is no operations array.' },
  { id: 'download_assets_urls_pdf_raw', tool: 'download_assets', status: 'local', detail: 'Requires fileKey and nodeId. Up to 20 comma-separated Figma ids. The connected Figma schema pattern is one id; this server also accepts the tools-and-prompts list of up to 20. Explicit defaultFormat and defaultScale each override node export settings. Omitted values use the first png, jpg, svg, pdf, or pdf-vector setting, then png at scale 1. PDF is the product CPU bitmap PDF, including when the setting is pdf-vector. Returns temporary bearer-protected URLs for those renders, for up to 20 original JPEG, PNG, GIF, or WebP fills (format and rawImagesTruncated; no Figma imageHash), and for up to 20 SVG assets chosen by the local vector-subtree rule (not Figma\'s icon classifier). A 1x render that does not use a node export scale is capped at 4096 px.' },
  { id: 'design_context_not_react', tool: 'get_design_context', status: 'local', detail: 'Requires fileKey and nodeId. Returns local React and Tailwind derived from context.get, not the Figma cloud code generator. clientFrameworks, clientLanguages, and skillNames are comma-separated strings; an array of names is still accepted. clientFrameworks filters stored Code Connect labels. Omit it, or pass unknown, to use the stored Dev Mode mappings. disableCodeConnect, excludeScreenshot, and forceCode are booleans. A screenshot is included unless excludeScreenshot is true. Image fills become URL constants when a remote URI or embedded bytes can be published. Other fields without a Tailwind equivalent stay in unmapped.' },
  { id: 'screenshot_is_cpu_export', tool: 'get_screenshot', status: 'local', detail: 'Requires fileKey and a Figma node id. PNG only. maxDimension defaults to 1024 and caps at 65536. contentsOnly defaults to false and includes overlapping page content inside the node bounds; true renders the node alone. The default result is a temporary URL and curl instructions; enableBase64Response also includes the PNG. width/height are the rendered PNG and original_width/original_height are the node bounds. Pixels are the local product CPU export, not a window, the GPU canvas, or a Figma cloud render.' },
  { id: 'file_key_ignored', tool: 'fileKey', status: 'local', detail: 'fileKey must match the open document. A different key is rejected and does not read another file. get_metadata speaks connected node ids: 1:2, instance ids such as I1:2, and three-part T ids such as T1:2;3:4;5:6. The first page that is not already one of those ids is 0:1. The outline is Futureox XML, capped at 2000 nodes, with no selection preamble and no hasMotion attribute.' },
  { id: 'team_libraries', tool: 'get_variable_defs', status: 'partial', detail: 'Requires fileKey and nodeId. Returns variables and styles used on that node, including instance overrides and alias targets, with a resolved literal when variable.resolve is available. An installed document library is named only when the id is namespaced to designSystem.libraries. teamLibraries is false: team, organization, and Community libraries are not available, and local variables are not labeled as a library. This is not the Figma name-to-value map.' },
  { id: 'streamable_http_get', tool: 'GET /mcp', status: 'partial', detail: 'POST JSON-RPC, one GET text/event-stream per session, Mcp-Session-Id, MCP-Protocol-Version and DELETE are implemented on loopback with the desktop bearer grant. There is no remote OAuth or multi-user service.' },
  { id: 'no_remote_account', tool: 'remote MCP', status: 'absent', detail: 'Loopback HTTP and stdio only. No mcp.figma.com, OAuth, or multi-user account.' },
  ...FIGMA_COMPATIBILITY_GAPS,
])

const KINDS = new Set(['slice', 'frame', 'section', 'group', 'rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector', 'text'])
const IGNORED = new Set()
const SELECTION_DETAIL = 20

let registeredBridge = null

/** Host-only registration. The facade never evaluates plugin source. */
export function registerFigmaPluginBridge(bridge) {
  if (bridge !== null && (typeof bridge !== 'object' || typeof bridge.run !== 'function')) throw new TypeError('Plugin bridge requires run()')
  registeredBridge = bridge
}
export function figmaPluginBridge() { return registeredBridge }

const tool = (name, description, properties, required = [], annotations) => ({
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
  tool('get_variable_defs', 'Variables and styles used on one node, including instance overrides: colors, spacing, and typography. Requires fileKey and nodeId. A page id uses the layers on that page. Installed document libraries are named on the entries they contributed. Team, organization, and Community libraries are not available. Resolved literals come from variable.resolve. This is not the Figma name-to-value map.', {
    fileKey: FILE_KEY_SCHEMA,
    nodeId: SIMPLE_NODE_SCHEMA,
    clientFrameworks: CLIENT_LIST_SCHEMA('Optional comma-separated frameworks, for example react or react,vue. An array of names is also accepted.'),
    clientLanguages: CLIENT_LIST_SCHEMA('Optional comma-separated languages, for example typescript. An array of names is also accepted.'),
  }, ['fileKey', 'nodeId']),
  tool('download_assets', 'Export up to 20 nodes and return temporary bearer URLs. nodeId is one Figma id or a comma-separated list of up to 20. The connected Figma schema accepts one id; this server also accepts the public tools-and-prompts list. An explicit defaultFormat overrides the node export format, and an explicit defaultScale overrides the node export scale. Omitted values use the first png, jpg, svg, pdf, or pdf-vector export setting, then png at scale 1. PDF bytes are the product CPU bitmap PDF, not a vector PDF. Each call also returns up to 20 original JPEG, PNG, GIF, or WebP fills (format is png, jpeg, gif, webp, or original; there is no Figma imageHash) and up to 20 SVG URLs for a local vector subtree: vector, ellipse, polygon, star, and line nodes, or a frame or group whose descendants are only those kinds. That selection is not Figma\'s icon classifier and is not a set returned by get_design_context. SVG asset scale is 1. Scopes the SVG exporter rejects are omitted. A 1x render that does not use a node export scale is capped at 4096 px on the longest edge. Figma marks this tool remote-only; this loopback server implements the export for the open document and is not a Figma cloud call.', {
    fileKey: FILE_KEY_SCHEMA,
    nodeId: { type: 'string', minLength: 3, maxLength: 2000, description: 'One Figma node id, or a comma-separated list of up to 20 ids (1:2 or 1-2). The connected Figma schema pattern is a single id; this server accepts the list.' },
    defaultFormat: { type: 'string', enum: ['png', 'jpg', 'svg', 'pdf'], description: 'When set, overrides the node export format. Otherwise the first png, jpg, svg, pdf, or pdf-vector export setting is used, then png. pdf and pdf-vector settings both export the product CPU bitmap PDF.' },
    defaultScale: { type: 'number', minimum: ASSET_MIN_SCALE, maximum: 4, description: 'When set, overrides the node export scale. Otherwise an in-range export-setting scale is used, then 1. Range 0.01 to 4. A 1x render that does not use a node export scale is capped at 4096 px.' },
  }, ['fileKey', 'nodeId']),
  tool('use_figma', 'Run JavaScript with the figma global against the open document. code is Plugin API JavaScript, at most 50000 characters. description is required and at most 2000 characters. loadAllPagesAsync, setPluginData, and createImageAsync are not supported. This process does not eval code; the editor Plugin API host runs it. Figma marks this tool remote-only; it is listed here so a write client can run that code on the open document.', {
    fileKey: FILE_KEY_SCHEMA,
    code: { type: 'string', minLength: 1, maxLength: 50000, description: 'JavaScript with the figma global. loadAllPagesAsync, setPluginData, and createImageAsync are unsupported.' },
    description: { type: 'string', minLength: 1, maxLength: 2000 },
  }, ['fileKey', 'code', 'description']),
  tool('open_document', '[Futureox extension] Open a saved local design through workspace.open. Requires rootHandle, documentHandle, and mutationId from a workspace grant. This is not Figma create_new_file or a Figma URL open, and it is not in the Figma MCP tools index. Listed by default and omitted from tools/list when FUTUREOX_FIGMA_STRICT_TOOLS=1. A successful open can end this automation session.', { rootHandle: { type: 'string', minLength: 1, maxLength: 512 }, documentHandle: { type: 'string', minLength: 1, maxLength: 512 }, mutationId: { type: 'string', minLength: 1, maxLength: 128 } }, ['rootHandle', 'documentHandle', 'mutationId']),
])

const failure = (method, code, message, identity = {}, details) => ({
  ok: false, method, documentId: identity.documentId ?? '', session: identity.session ?? 0, revision: identity.revision ?? 0,
  error: { code, message, ...(details === undefined ? {} : { details }) },
})
const done = (method, identity, result) => ({ ok: true, method, documentId: identity.documentId, session: identity.session, revision: identity.revision, result })

function clientList(value, key) {
  if (value === undefined) return { values: undefined }
  const items = typeof value === 'string'
    ? (value.length > 2048 ? null : value.split(',').map(part => part.trim()).filter(Boolean))
    : Array.isArray(value) ? value : null
  if (!items || items.length > 20 || items.some(item => typeof item !== 'string' || !item.trim() || item.length > 128))
    return { error: `${key} must be a comma-separated string of at most 20 names` }
  return { values: items.map(item => item.trim()) }
}

function imageConstName(assetId, used) {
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

function downloadNodeIds(value, nodeIdsArg) {
  let rawParts
  if (value === undefined && Array.isArray(nodeIdsArg)) {
    if (!nodeIdsArg.length || nodeIdsArg.length > FIGMA_ASSET_LIMIT || nodeIdsArg.some(item => typeof item !== 'string' || !item.trim())) {
      return { error: `nodeIds lists 1 to ${FIGMA_ASSET_LIMIT} node ids` }
    }
    rawParts = nodeIdsArg.map(part => part.trim())
  } else {
    if (typeof value !== 'string') return { error: 'nodeId is required' }
    rawParts = value.split(',').map(part => part.trim()).filter(Boolean)
    if (!rawParts.length || rawParts.length > FIGMA_ASSET_LIMIT) return { error: `nodeId lists 1 to ${FIGMA_ASSET_LIMIT} Figma node ids` }
  }
  const ids = []
  for (const part of rawParts) {
    const normalized = normalizeNodeId(part)
    if (SIMPLE_NODE_ID.test(normalized) || isMetadataNodeId(normalized)) {
      if (!ids.includes(normalized)) ids.push(normalized)
      continue
    }
    if (/^[A-Za-z0-9_.:-]{1,128}$/.test(part) && !/^I\d/.test(part) && !/^T\d+[:-]\d+;/.test(part)) {
      if (!ids.includes(part)) ids.push(part)
      continue
    }
    return { error: 'Each nodeId must match ^\\d+[:-]\\d+$, for example 1:2 or 1-2, or be a valid local node id' }
  }
  return { ids }
}

const EXPORT_SETTING_FORMATS = new Set(['png', 'jpg', 'jpeg', 'svg', 'pdf', 'pdf-vector'])
const SVG_LEAF_KINDS = new Set(['vector', 'ellipse', 'polygon', 'star', 'line'])
const SVG_CONTAINER_KINDS = new Set(['frame', 'group'])
const SVG_ASSET_ATTEMPTS = FIGMA_ASSET_LIMIT * 2
const RAW_IMAGE_FORMAT = Object.freeze({ 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/webp': 'webp' })

function toolExportFormat(format) {
  if (format === 'jpeg') return 'jpg'
  if (format === 'pdf-vector') return 'pdf'
  return format
}

/** Explicit arguments override one field at a time. Omitted fields use the
 * first supported export setting, then png at scale 1. pdf-vector is the
 * product's vector-PDF setting; this path still emits the CPU bitmap PDF. */
function exportPlan(node, args) {
  const settings = Array.isArray(node?.exportSettings) ? node.exportSettings : []
  const setting = settings.find(item => isRecord(item) && EXPORT_SETTING_FORMATS.has(item.format))
  const settingFormat = setting ? toolExportFormat(setting.format) : null
  const authoredScale = setting && Number.isFinite(setting.scale) ? setting.scale : null
  const settingScale = authoredScale !== null && authoredScale >= ASSET_MIN_SCALE && authoredScale <= 4 ? authoredScale : null
  const format = args.defaultFormat !== undefined ? args.defaultFormat : (settingFormat ?? 'png')
  const scale = args.defaultScale !== undefined ? args.defaultScale : (settingScale ?? 1)
  return {
    format, scale,
    scaleFromSettings: args.defaultScale === undefined && settingScale !== null,
    pdfEncoding: format === 'pdf' ? 'bitmap' : undefined,
    authoredScaleIgnored: args.defaultScale === undefined && authoredScale !== null && settingScale === null,
  }
}

function nodesInSubtree(nodes, rootId) {
  const list = (Array.isArray(nodes) ? nodes : []).filter(node => isRecord(node) && typeof node.id === 'string')
  const byId = new Map(list.map(node => [node.id, node]))
  const inside = node => {
    let current = node
    const seen = new Set()
    while (current && !seen.has(current.id)) {
      if (current.id === rootId) return true
      seen.add(current.id)
      if (typeof current.parentId !== 'string') return false
      current = byId.get(current.parentId)
    }
    return false
  }
  return list.filter(inside)
}

/** Local stand-in for "vector layers best represented as SVG". A pure frame
 * or group is one asset and its descendants are not also exported. This is
 * not Figma's icon classifier and not a set get_design_context returns. */
function selectSvgAssetNodes(nodes) {
  const list = (Array.isArray(nodes) ? nodes : []).filter(node => isRecord(node) && typeof node.id === 'string')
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
  const pure = []
  for (const node of list) {
    if (!SVG_CONTAINER_KINDS.has(node.kind)) continue
    const below = descendantIds(node.id)
    if (below.length && below.every(id => SVG_LEAF_KINDS.has(byId.get(id)?.kind))) pure.push(node)
  }
  const pureIds = new Set(pure.map(node => node.id))
  const insidePure = id => {
    let current = byId.get(id)
    const seen = new Set()
    while (current && typeof current.parentId === 'string' && !seen.has(current.id)) {
      seen.add(current.id)
      if (pureIds.has(current.parentId)) return true
      current = byId.get(current.parentId)
    }
    return false
  }
  const chosen = pure.filter(node => !insidePure(node.id))
  const covered = new Set()
  for (const node of chosen) {
    covered.add(node.id)
    for (const id of descendantIds(node.id)) covered.add(id)
  }
  for (const node of list) if (!covered.has(node.id) && SVG_LEAF_KINDS.has(node.kind)) chosen.push(node)
  return chosen
}

function bytesFromPreview(result, mime) {
  const prefix = `data:${mime};base64,`
  if (typeof result?.dataUrl === 'string' && result.dataUrl.startsWith(prefix)) return Buffer.from(result.dataUrl.slice(prefix.length), 'base64')
  if (mime === 'image/svg+xml' && typeof result?.content === 'string') return Buffer.from(result.content)
  return null
}

function libraryCatalog(document) {
  if (isRecord(document?.designSystem?.libraries)) return document.designSystem.libraries
  if (isRecord(document?.libraries)) return document.libraries
  return {}
}

function libraryFor(entryOrId, libraries) {
  const entry = isRecord(entryOrId) ? entryOrId : null
  const id = entry ? entry.id : entryOrId
  const explicitKey = entry && (typeof entry.libraryKey === 'string' && entry.libraryKey
    ? entry.libraryKey
    : typeof entry.libraryId === 'string' && entry.libraryId
      ? entry.libraryId
      : typeof entry.sourceLibraryId === 'string' && entry.sourceLibraryId ? entry.sourceLibraryId : null)
  if (explicitKey) {
    const library = libraries?.[explicitKey]
    if (isRecord(library)) return { key: explicitKey, name: typeof library.name === 'string' && library.name ? library.name : explicitKey }
    if (entry.isLibrary === true) return { key: explicitKey, name: typeof entry.libraryName === 'string' && entry.libraryName ? entry.libraryName : explicitKey }
  }
  if (typeof id !== 'string') return null
  const slash = id.indexOf('/')
  if (slash <= 0) return null
  const key = id.slice(0, slash)
  const library = libraries?.[key]
  if (!isRecord(library)) return null
  return { key, name: typeof library.name === 'string' && library.name ? library.name : key }
}

/** Authored instance overrides, token bags, and paint bindings carry variable/style references. */
function bindingRefs(source) {
  if (!isRecord(source)) return []
  const refs = [source]
  if (isRecord(source.tokens)) refs.push(source.tokens)
  for (const list of [source.fills, source.strokes]) {
    if (!Array.isArray(list)) continue
    for (const paint of list) {
      if (!isRecord(paint) || paint.visible === false) continue
      if (isRecord(paint.bindings)) refs.push(paint)
      else if (typeof paint.variableId === 'string' && paint.variableId) refs.push({ bindings: { color: paint.variableId } })
    }
  }
  const overrides = source.instance?.overrides
  if (isRecord(overrides)) for (const fields of Object.values(overrides)) if (isRecord(fields)) refs.push(fields)
  return refs
}

/** Instances and local mode maps change variable.resolve. Plain siblings do not. */
function modeSensitive(source) {
  if (!isRecord(source)) return false
  if (isRecord(source.variableModes) && Object.keys(source.variableModes).length > 0) return true
  return isRecord(source.instance) && !source.instanceOrigin
}
const identityOf = response => ({ documentId: response.documentId, session: response.session, revision: response.revision })

function unknownArguments(args, allowed) {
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
  if (typeof value !== 'string' || !value.trim() || value.length > 128) return `${label} must be a nonempty string of at most 128 characters`
}

/** Pure check of one structured use_figma operation. Position reads happen later. */
export function validateFigmaOperation(operation) {
  if (!isRecord(operation)) return 'Each operation must be an object'
  const op = operation.op
  if (op === 'create') {
    const extra = own(operation, ['op', 'kind', 'parentId', 'id', 'index', 'x', 'y', 'width', 'height', 'name', 'text', 'fontSize', 'opacity', 'visible', 'fill', 'fills'])
    if (extra.length) return `create does not accept ${extra.join(', ')}`
    if (!KINDS.has(operation.kind)) return `create kind must be one of ${[...KINDS].join(', ')}`
    if (operation.fill !== undefined && operation.fills !== undefined) return 'Pass fill or fills, not both'
    if (operation.fill !== undefined && solidFill(operation.fill).error) return solidFill(operation.fill).error
    if (operation.parentId !== undefined && asId(operation.parentId, 'parentId')) return asId(operation.parentId, 'parentId')
    return null
  }
  if (op === 'update') {
    const extra = own(operation, ['op', 'nodeId', 'name', 'text', 'fontSize', 'opacity', 'visible', 'locked', 'width', 'height', 'x', 'y', 'fill', 'fills', 'transform'])
    if (extra.length) return `update does not accept ${extra.join(', ')}`
    if (asId(operation.nodeId, 'nodeId')) return asId(operation.nodeId, 'nodeId')
    if (operation.fill !== undefined && operation.fills !== undefined) return 'Pass fill or fills, not both'
    if (operation.fill !== undefined && solidFill(operation.fill).error) return solidFill(operation.fill).error
    if (operation.transform !== undefined && (!Array.isArray(operation.transform) || operation.transform.length !== 6)) return 'transform must be [a, b, c, d, tx, ty]'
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

function patchFrom(operation) {
  const patch = {}
  for (const key of ['name', 'text', 'fontSize', 'opacity', 'visible', 'locked', 'width', 'height', 'fills']) {
    if (operation[key] !== undefined) patch[key] = operation[key]
  }
  if (operation.fill !== undefined) patch.fills = [solidFill(operation.fill).paint]
  if (operation.transform !== undefined) patch.transform = operation.transform
  return patch
}

export class FigmaFacade {
  constructor({
    execute, methods, scope = 'write', pluginBridge = undefined, target, terminalSignal,
    localSessionId, strictFigmaTools, assets, assetBaseUrl, assetRequiresBearer,
    pluginRun = false, localWeave, weaveRuntime, allowIssuedSessions = false, workspaceRootHandle,
  } = {}) {
    if (typeof execute !== 'function') throw new TypeError('FigmaFacade requires the Design API execute function')
    if (!Array.isArray(methods) || methods.some(method => !isRecord(method) || typeof method.name !== 'string')) throw new TypeError('FigmaFacade requires Design API method descriptors')
    if (!['read', 'write'].includes(scope)) throw new TypeError('FigmaFacade scope must be read or write')
    this.execute = execute
    this.methodNames = new Set(methods.map(method => method.name))
    this.scope = scope
    this.pluginBridge = pluginBridge
    this.target = target
    this.terminalSignal = terminalSignal
    this.localSessionId = localSessionId
    this.issuedSessionId = null
    this.allowIssuedSessions = allowIssuedSessions === true
    this.workspaceRootHandle = workspaceRootHandle
    this.assets = assets ?? new TemporaryAssetStore()
    this.assetBaseUrl = assetBaseUrl ?? null
    this.assetRequiresBearer = assetRequiresBearer ?? null
    this.autoAssetServer = null
    this.onTerminalAbort = () => {
      this.assets.clear?.()
      void this.close()
    }
    if (this.terminalSignal?.aborted) this.assets.clear?.()
    else this.terminalSignal?.addEventListener('abort', this.onTerminalAbort, { once: true })
    this.pluginRun = pluginRun === true
    this.nodeIndex = null
    this.weaveRuntime = weaveRuntime instanceof LocalWeaveRuntime ? weaveRuntime : new LocalWeaveRuntime()
    this.localWeave = localWeave === undefined
      ? process.env.FUTUREOX_LOCAL_WEAVE === '1' || process.env.FUTUREOX_LOCAL_WEAVE === 'true'
      : localWeave === true
    // Tools/list presentation only. Calls remain available, and the default
    // keeps the existing Futureox extension tools listed.
    this.strictFigmaTools = strictFigmaTools === undefined
      ? process.env[FUTUREOX_FIGMA_STRICT_TOOLS_ENV] === '1' || process.env[FUTUREOX_FIGMA_STRICT_TOOLS_ENV] === 'true'
      : strictFigmaTools === true
  }

  async close() {
    this.terminalSignal?.removeEventListener('abort', this.onTerminalAbort)
    this.assets.clear?.()
    if (this.autoAssetServer) {
      const server = this.autoAssetServer
      this.autoAssetServer = null
      await server.close()
    }
  }

  listTools() {
    const canWrite = this.scope === 'write' && this.methodNames.has('document.get')
    const canUseFigma = canWrite && (this.methodNames.has('batch.apply') || this.pluginHost() !== null || this.pluginRun)
    const canOpenDocument = canWrite && this.methodNames.has('workspace.open')
    const base = FIGMA_MCP_TOOLS.filter(entry =>
      entry.annotations.readOnlyHint ||
      (canUseFigma && entry.name === 'use_figma') ||
      (canOpenDocument && entry.name === 'open_document')
    )
    const desktop = FIGMA_DESKTOP_TOOL_SPECS
      .filter(spec => !spec.mutates || canWrite)
      .map(spec => tool(spec.name, spec.description, spec.properties, spec.required, spec.annotations))
    // Local and unsupported remote write tools stay visible in an editable
    // session; every handler rechecks scope and its own prerequisites.
    const remote = REMOTE_FIGMA_TOOLS.filter(entry => entry.annotations.readOnlyHint || this.scope === 'write')
    const catalog = [...base, ...desktop, ...FIGMA_COMPATIBILITY_TOOLS, ...remote]
    const listed = this.strictFigmaTools ? catalog.filter(entry => !EXTENSION_TOOL_NAMES.has(entry.name)) : catalog
    return listed.map(entry => ({ ...entry }))
  }

  sessionMatches(sessionId, context = {}) {
    if (typeof sessionId !== 'string' || !sessionId.length || sessionId.length > 256) return false
    const boundSession = context.localSessionId ?? this.localSessionId ?? this.issuedSessionId
    if (sessionId === boundSession) return true
    return this.weaveRuntime.hasBranchSession(sessionId)
  }

  async callTool(name, args, context = {}) {
    let toolArgs = args ?? {}
    try {
      if (name === 'create_branch' && isRecord(toolArgs) && Object.hasOwn(toolArgs, 'sessionId')) {
        const problem = connectedSessionIdProblem(toolArgs.sessionId)
        if (problem) return failure(name, 'invalid_params', problem)
      }
      if (name !== 'create_session' && isRecord(toolArgs) && Object.hasOwn(toolArgs, 'sessionId')) {
        const { sessionId, ...parameters } = toolArgs
        if (!this.sessionMatches(sessionId, context))
          return failure(name, 'invalid_local_session', 'Use the active Futureox transport session ID for this connection.')
        toolArgs = parameters
      }
      if (name === 'get_metadata') return await this.metadata(toolArgs, context)
      if (name === 'get_selection') return await this.selection(toolArgs, context)
      if (name === 'get_design_context') return await this.designContext(toolArgs, context)
      if (name === 'get_screenshot') return await this.screenshot(toolArgs, context)
      if (name === 'get_variable_defs') return await this.variables(toolArgs, context)
      if (name === 'download_assets') return await this.download(toolArgs, context)
      if (name === 'use_figma') return await this.useFigma(toolArgs, context)
      if (name === 'open_document') return await this.openDocument(toolArgs, context)
      if (isFigmaDesktopTool(name)) return await callFigmaDesktopTool(this, name, toolArgs, context)
      if (REMOTE_FIGMA_TOOL_NAMES.has(name)) {
        return await callRemoteFigmaTool(this, name, toolArgs, context, { failure, done, identityOf })
      }
      if (isCompatibilityTool(name)) {
        return await callCompatibilityTool({
          name, args: toolArgs,
          sessionId: context.localSessionId ?? this.localSessionId ?? this.issuedSessionId,
          call: (method, params, fences) => this.call(method, params, context, fences),
          facade: this,
          context,
          weaveRuntime: this.weaveRuntime,
          localWeave: this.localWeave,
          publishAsset: (bytes, mimeType, filename) => this.publishAsset(bytes, mimeType, filename),
          resolveNodeId: async nodeId => {
            const fences = await this.fences(context)
            if (!fences.ok) return null
            const resolved = await this.resolveNode(nodeId, context, fences, { allowLocalId: true })
            return resolved?.ok && !resolved.missing ? resolved.localId : null
          },
        })
      }
      return failure(name, 'unknown_tool', `Unknown Figma-shaped tool ${name}`)
    } catch (error) {
      return failure(name, typeof error?.code === 'string' ? error.code : 'facade_error', error?.message || 'Figma-shaped tool failed')
    }
  }

  async call(method, params, context, fences) {
    if (!this.methodNames.has(method)) return failure(method, 'method_unavailable', `${method} is not available in this Design API session`)
    const request = {
      method, params: params ?? {},
      ...(fences ? { documentId: fences.documentId, session: fences.session, expectedRevision: fences.revision } : this.target ? { documentId: this.target.documentId, session: this.target.session } : {}),
      ...(context.requestId === undefined ? {} : { id: context.requestId }),
    }
    const response = await this.execute(request, context)
    if (!isRecord(response) || typeof response.ok !== 'boolean') return failure(method, 'invalid_backend', 'Design API returned an invalid response')
    return response
  }

  async fences(context) {
    const read = await this.call('document.get', {}, context)
    if (!read.ok) return read
    return { ok: true, ...identityOf(read) }
  }

  fileKeyProblem(fileKey) {
    if (typeof fileKey !== 'string' || !FILE_KEY_PATTERN.test(fileKey)) return 'fileKey is required and must match ^[0-9a-zA-Z]{22,128}$'
  }

  async boundFile(args, context, toolName) {
    const problem = this.fileKeyProblem(args.fileKey)
    if (problem) return failure(toolName, 'invalid_params', problem)
    const branch = this.weaveRuntime.branchForFileKey(args.fileKey)
    if (branch && toolName === 'get_metadata' && args.nodeId === undefined) {
      const identity = { documentId: branch.branchId, session: 0, revision: branch.sourceRevision }
      return { ok: true, identity, fileKey: branch.fileKey, document: branch.documentSnapshot, branch }
    }
    const read = await this.call('document.get', {}, context)
    if (!read.ok) return read
    const identity = identityOf(read)
    const fileKey = fileKeyForDocument(identity.documentId)
    if (args.fileKey !== fileKey) {
      return failure(toolName, 'file_key_mismatch', 'fileKey does not select the open document.', identity, { fileKey })
    }
    return { ok: true, identity, fileKey, document: read.result }
  }

  async loadPages(context, identity) {
    const pages = await this.call('page.list', {}, context, identity)
    if (!pages.ok) return pages
    const pageList = Array.isArray(pages.result?.pages) ? pages.result.pages.filter(page => page && typeof page.id === 'string') : []
    return { ok: true, pages: pageList, map: pageIdMap(pageList), identity: identity ?? identityOf(pages) }
  }

  speak(localId, pages) {
    return spokenNodeId(localId, pages)
  }

  async collectNodes(query, context, identity) {
    const nodes = []
    let cursor
    for (let page = 0; page < 8 && nodes.length < OUTLINE_LIMIT; page += 1) {
      const found = await this.call('node.find', { ...query, limit: FIND_PAGE, ...(cursor ? { cursor } : {}) }, context, identity)
      if (!found.ok) return found
      const batch = Array.isArray(found.result?.nodes) ? found.result.nodes : []
      nodes.push(...batch)
      cursor = typeof found.result?.nextCursor === 'string' && found.result.nextCursor ? found.result.nextCursor : null
      if (!cursor) return { ok: true, nodes: nodes.slice(0, OUTLINE_LIMIT), truncated: false, identity: identityOf(found) }
    }
    return { ok: true, nodes: nodes.slice(0, OUTLINE_LIMIT), truncated: true, identity }
  }

  async resolveNode(figmaId, context, identity, { pattern = 'simple', allowLocalId = false } = {}) {
    if (typeof figmaId !== 'string' || !figmaId.trim() || figmaId.length > 128) {
      return { error: pattern === 'metadata' ? METADATA_NODE_ERROR : 'nodeId must be a Figma node id such as 1:2 or 1-2' }
    }
    const normalized = normalizeNodeId(figmaId)
    const figmaValid = pattern === 'metadata' ? isMetadataNodeId(normalized)
      : allowLocalId ? (isSimpleNodeId(normalized) || isMetadataNodeId(normalized))
      : isSimpleNodeId(normalized)
    const localCandidate = allowLocalId && !figmaValid
      && /^[A-Za-z0-9_.:-]{1,128}$/.test(figmaId)
      && !/^I\d/.test(figmaId)
      && !/^T\d+[:-]\d+;/.test(figmaId)
    if (!figmaValid && !localCandidate) {
      return { error: pattern === 'metadata' ? METADATA_NODE_ERROR : 'nodeId must be a Figma node id such as 1:2 or 1-2' }
    }
    const pages = await this.loadPages(context, identity)
    if (!pages.ok) return pages
    if (figmaValid) {
      const pageLocal = pages.map.figmaToLocal.get(normalized)
      if (pageLocal) return { ok: true, localId: pageLocal, figmaId: normalized, kind: 'page', pages: pages.pages, identity: pages.identity }
    } else {
      const directPage = pages.pages.find(page => page.id === figmaId)
      if (directPage) {
        return { ok: true, localId: directPage.id, figmaId: this.speak(directPage.id, pages.pages), kind: 'page', pages: pages.pages, identity: pages.identity }
      }
    }
    const key = `${pages.identity.documentId}:${pages.identity.session}:${pages.identity.revision}`
    if (this.nodeIndex?.key !== key) {
      let scanned = this.methodNames.has('node.find')
        ? await this.collectNodes({ allPages: true }, context, pages.identity) : { ok: true, nodes: [] }
      if (!scanned.ok && scanned.error?.code === 'not_found') scanned = { ok: true, nodes: [] }
      if (!scanned.ok) return scanned
      const figmaToLocal = new Map(pages.map.figmaToLocal)
      for (const node of scanned.nodes ?? []) {
        if (typeof node?.id !== 'string') continue
        const spoken = this.speak(node.id, pages.pages)
        if (!figmaToLocal.has(spoken)) figmaToLocal.set(spoken, node.id)
      }
      this.nodeIndex = { key, figmaToLocal, nodes: scanned.nodes ?? [], truncated: scanned.truncated === true }
    }
    if (!figmaValid) {
      const foundNode = this.nodeIndex.nodes.find(node => node?.id === figmaId)
      if (foundNode) {
        return { ok: true, localId: figmaId, figmaId: this.speak(figmaId, pages.pages), kind: 'node', pages: pages.pages, identity: pages.identity }
      }
      if (!this.methodNames.has('node.find') && this.methodNames.has('node.get')) {
        const direct = await this.call('node.get', { id: figmaId }, context, pages.identity)
        if (direct.ok) {
          return { ok: true, localId: figmaId, figmaId: this.speak(figmaId, pages.pages), kind: 'node', pages: pages.pages, identity: pages.identity }
        }
      }
      return { ok: true, missing: true, figmaId, pages: pages.pages, identity: pages.identity }
    }
    const localId = this.nodeIndex.figmaToLocal.get(normalized)
    if (!localId) return { ok: true, missing: true, figmaId: normalized, pages: pages.pages, identity: pages.identity }
    return { ok: true, localId, figmaId: normalized, kind: 'node', pages: pages.pages, identity: pages.identity }
  }

  assetBase() {
    const base = typeof this.assetBaseUrl === 'function' ? this.assetBaseUrl() : this.assetBaseUrl
    return typeof base === 'string' && base ? base.replace(/\/$/, '') : null
  }

  requiresAssetBearer() {
    if (typeof this.assetRequiresBearer === 'function') return this.assetRequiresBearer() !== false
    if (typeof this.assetRequiresBearer === 'boolean') return this.assetRequiresBearer
    return this.autoAssetServer ? this.autoAssetServer.requiresBearer : true
  }

  async ensureAssetBase() {
    if (this.terminalSignal?.aborted) return
    if (this.assetBase() || this.assetBaseUrl === false) return
    if (!this.autoAssetServer) {
      this.autoAssetServer = await startTemporaryAssetServer({
        store: this.assets,
        allowUnauthenticatedLoopback: true,
        unref: true,
        terminalSignal: this.terminalSignal,
      })
    }
    this.assetBaseUrl = this.autoAssetServer.url
  }

  publishAsset(bytes, mimeType, filename) {
    if (this.terminalSignal?.aborted) {
      return { error: 'Backend authorization session ended; export resources expired.', code: 'backend_session_ended' }
    }
    const base = this.assetBase()
    if (!base) return { error: 'Temporary asset URLs are not available on this connection.' }
    let published
    try { published = this.assets.publish({ bytes, mimeType, filename }) }
    catch (error) { return { error: error?.message || 'The export could not be published', code: error?.code || 'artifact_unavailable' } }
    const url = `${base}/assets/${published.id}`
    return { url, expiresAt: new Date(published.expiresAt).toISOString(), curl: curlForAsset(url, { requiresBearer: this.requiresAssetBearer() }) }
  }

  pageXml(pages) {
    return metadataXml(pages.map(page => ({ id: this.speak(page.id, pages), name: page.name ?? '', type: 'canvas' })))
  }

  async metadata(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId']))
    if (invalid) return failure('get_metadata', 'invalid_params', invalid)
    if (args.nodeId !== undefined && (typeof args.nodeId !== 'string' || !isMetadataNodeId(normalizeNodeId(args.nodeId))))
      return failure('get_metadata', 'invalid_params', METADATA_NODE_ERROR)
    const bound = await this.boundFile(args, context, 'get_metadata')
    if (!bound.ok) return bound
    if (bound.branch) {
      const branchPages = Array.isArray(bound.branch.pagesSnapshot) ? bound.branch.pagesSnapshot : []
      const pageRecords = branchPages.map(page => ({ id: this.speak(page.id, branchPages), name: page.name ?? '' }))
      const xml = this.pageXml(branchPages)
      return done('get_metadata', bound.identity, {
        scope: 'pages', fileKey: bound.fileKey, branchName: bound.branch.branchName, isLocalBranch: true,
        xml, pages: pageRecords, modelText: xml,
      })
    }
    const pages = await this.loadPages(context, bound.identity)
    if (!pages.ok) return pages
    const pageRecords = pages.pages.map(page => ({ id: this.speak(page.id, pages.pages), name: page.name ?? '' }))
    if (args.nodeId === undefined) {
      const xml = this.pageXml(pages.pages)
      return done('get_metadata', bound.identity, { scope: 'pages', fileKey: bound.fileKey, xml, pages: pageRecords, modelText: xml })
    }
    const resolved = await this.resolveNode(args.nodeId, context, bound.identity, { pattern: 'metadata' })
    if (resolved.error) return failure('get_metadata', 'invalid_params', resolved.error, bound.identity)
    if (!resolved.ok) return resolved
    if (resolved.missing) {
      const xml = this.pageXml(pages.pages)
      return done('get_metadata', bound.identity, {
        scope: 'pages', fileKey: bound.fileKey, xml, pages: pageRecords, unresolvedNodeId: normalizeNodeId(args.nodeId), modelText: xml,
      })
    }
    const query = resolved.kind === 'page' ? { pageId: resolved.localId } : { rootId: resolved.localId }
    const found = await this.collectNodes(query, context, bound.identity)
    if (!found.ok && found.error?.code === 'not_found') {
      const xml = this.pageXml(pages.pages)
      return done('get_metadata', bound.identity, { scope: 'pages', fileKey: bound.fileKey, xml, pages: pageRecords, unresolvedNodeId: resolved.figmaId, modelText: xml })
    }
    if (!found.ok) return found
    const source = found.nodes ?? []
    const spoken = source.map(node => ({
      ...node, id: this.speak(node.id, pages.pages),
      parentId: typeof node.parentId === 'string' ? this.speak(node.parentId, pages.pages) : undefined,
    }))
    const roots = resolved.kind === 'page'
      ? [{ id: resolved.figmaId, name: pages.pages.find(page => page.id === resolved.localId)?.name ?? '', type: 'canvas' }, ...spoken]
      : spoken
    const xml = metadataXml(roots)
    return done('get_metadata', found.identity ?? bound.identity, {
      scope: resolved.kind === 'page' ? 'page' : 'subtree', fileKey: bound.fileKey, nodeId: resolved.figmaId,
      xml, nodes: roots, truncated: found.truncated === true, modelText: xml,
    })
  }

  async selection(args, context) {
    const invalid = unknownArguments(args, new Set())
    if (invalid) return failure('get_selection', 'invalid_params', invalid)
    const selected = await this.call('selection.get', {}, context)
    if (!selected.ok) return selected
    const ids = Array.isArray(selected.result?.ids) ? selected.result.ids : []
    const detailed = []
    for (const id of ids.slice(0, SELECTION_DETAIL)) {
      const node = await this.call('node.get', { id }, context)
      if (!node.ok) return node
      detailed.push(summarize(node.result))
    }
    return done('get_selection', identityOf(selected), {
      pageId: selected.result?.pageId, ids, nodes: detailed, truncated: ids.length > SELECTION_DETAIL,
    })
  }

  async designContextAssets(snapshot, context, identity, pages) {
    const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : []
    const catalog = new Map()
    for (const asset of Array.isArray(snapshot?.assets) ? snapshot.assets : []) {
      if (isRecord(asset) && typeof asset.id === 'string') catalog.set(asset.id, asset)
    }
    const urls = {}
    const downloadUrls = {}
    const assets = []
    const usedNames = new Set()
    const embedded = []
    const seen = new Set()
    const remember = (assetId, url, extra) => {
      const constName = imageConstName(assetId, usedNames)
      urls[assetId] = { url, constName, source: extra.source }
      downloadUrls[constName] = url
      assets.push({ id: assetId, constName, url, ...extra })
    }
    for (const node of nodes) {
      if (!isRecord(node) || typeof node.id !== 'string') continue
      for (const fill of Array.isArray(node.fills) ? node.fills : []) {
        if (!isRecord(fill) || fill.kind !== 'image' || fill.visible === false || typeof fill.assetId !== 'string' || seen.has(fill.assetId)) continue
        seen.add(fill.assetId)
        const asset = catalog.get(fill.assetId)
        const spoken = this.speak(node.id, pages)
        if (asset?.source === 'remote' && typeof asset.uri === 'string' && /^https?:\/\//.test(asset.uri) && !/[\s<>"']/.test(asset.uri)) {
          remember(fill.assetId, asset.uri, { source: 'remote', nodeId: spoken })
          continue
        }
        if (asset?.source === 'embedded') embedded.push({ assetId: fill.assetId, nodeId: node.id, spoken })
      }
    }
    if (!embedded.length || embedded.length > FIGMA_ASSET_LIMIT || !this.methodNames.has('raster.sourceAssets'))
      return { ok: true, urls, downloadUrls, assets }
    const nodeIds = []
    for (const item of embedded) {
      if (!nodeIds.includes(item.nodeId) && nodeIds.length < FIGMA_ASSET_LIMIT) nodeIds.push(item.nodeId)
    }
    if (!nodeIds.length) return { ok: true, urls, downloadUrls, assets }
    const raw = await this.call('raster.sourceAssets', { nodeIds }, context, identity)
    if (!raw.ok) return { ...raw, method: 'get_design_context' }
    if (raw.revision !== identity.revision)
      return failure('get_design_context', 'stale_revision', 'Document changed while reading image fills.', identity)
    const returned = Array.isArray(raw.result?.assets) ? raw.result.assets : []
    if (returned.length !== embedded.length || raw.result?.rawImagesTruncated === true)
      return { ok: true, urls, downloadUrls, assets }
    const paired = []
    for (let index = 0; index < embedded.length; index += 1) {
      const item = returned[index]
      const target = embedded[index]
      if (!isRecord(item) || item.nodeId !== target.nodeId || typeof item.base64 !== 'string' || typeof item.mimeType !== 'string')
        return { ok: true, urls, downloadUrls, assets }
      if (item.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(item.base64))
        return { ok: true, urls, downloadUrls, assets }
      const bytes = Buffer.from(item.base64, 'base64')
      if (!bytes.length) return { ok: true, urls, downloadUrls, assets }
      paired.push({ target, item, bytes })
    }
    if (paired.length) await this.ensureAssetBase()
    for (const [index, pair] of paired.entries()) {
      const extension = pair.item.mimeType === 'image/jpeg' ? 'jpg' : pair.item.mimeType === 'image/webp' ? 'webp' : pair.item.mimeType === 'image/gif' ? 'gif' : 'png'
      const published = this.publishAsset(pair.bytes, pair.item.mimeType, `design-context-${index + 1}.${extension}`)
      if (published.error) continue
      remember(pair.target.assetId, published.url, {
        source: 'embedded', nodeId: pair.target.spoken, mimeType: pair.item.mimeType,
        expiresAt: published.expiresAt, curl: published.curl,
      })
    }
    return { ok: true, urls, downloadUrls, assets }
  }

  async designContext(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'clientFrameworks', 'clientLanguages', 'disableCodeConnect', 'excludeScreenshot', 'forceCode', 'skillNames']))
    if (invalid) return failure('get_design_context', 'invalid_params', invalid)
    if (args.nodeId === undefined || typeof args.nodeId !== 'string' || !isMetadataNodeId(normalizeNodeId(args.nodeId)))
      return failure('get_design_context', 'invalid_params', `nodeId is required and must be ${METADATA_NODE_HINT}`)
    for (const key of ['disableCodeConnect', 'excludeScreenshot', 'forceCode']) {
      if (args[key] !== undefined && typeof args[key] !== 'boolean') return failure('get_design_context', 'invalid_params', `${key} must be a boolean`)
    }
    const parsed = {}
    for (const key of ['clientFrameworks', 'clientLanguages', 'skillNames']) {
      const list = clientList(args[key], key)
      if (list.error) return failure('get_design_context', 'invalid_params', list.error)
      parsed[key] = list.values
    }
    const bound = await this.boundFile(args, context, 'get_design_context')
    if (!bound.ok) return bound
    const resolved = await this.resolveNode(args.nodeId, context, bound.identity, { pattern: 'metadata' })
    if (resolved.error) return failure('get_design_context', 'invalid_params', resolved.error, bound.identity)
    if (!resolved.ok) return resolved
    if (resolved.missing) return failure('get_design_context', 'not_found', `Node ${normalizeNodeId(args.nodeId)} is not in this document.`, bound.identity)
    const contextResult = await this.call('context.get', {
      ...(resolved.kind === 'page' ? { pageId: resolved.localId } : { nodeIds: [resolved.localId] }),
      limit: DESIGN_CONTEXT_NODE_LIMIT,
    }, context, bound.identity)
    if (!contextResult.ok) return contextResult
    const identity = identityOf(contextResult)
    let variables
    let styles
    if (this.methodNames.has('variable.list')) {
      const response = await this.call('variable.list', {}, context, identity)
      if (!response.ok) return response
      variables = response.result
    }
    if (this.methodNames.has('style.list')) {
      const response = await this.call('style.list', {}, context, identity)
      if (!response.ok) return response
      styles = response.result
    }
    const sparse = args.forceCode !== true && isRecord(contextResult.result?.pagination) && Boolean(contextResult.result.pagination.nextCursor)
    let assetUrls = {}
    let downloadUrls
    let assetRecords = []
    if (!sparse) {
      const images = await this.designContextAssets(contextResult.result, context, identity, resolved.pages)
      if (!images.ok) return images
      assetUrls = images.urls
      downloadUrls = images.downloadUrls
      assetRecords = images.assets
    }
    const result = buildLocalDesignContext({
      context: contextResult.result, variables, styles,
      options: {
        ...args,
        ...(parsed.clientFrameworks !== undefined ? { clientFrameworks: parsed.clientFrameworks } : {}),
        ...(parsed.clientLanguages !== undefined ? { clientLanguages: parsed.clientLanguages } : {}),
        ...(parsed.skillNames !== undefined ? { skillNames: parsed.skillNames } : {}),
        fileKey: bound.fileKey, nodeId: resolved.figmaId, assetUrls,
        speakId: id => this.speak(id, resolved.pages),
      },
    })
    if (assetRecords.length) {
      result.downloadUrls = downloadUrls
      result.assets = assetRecords
    }
    if (args.disableCodeConnect !== true) {
      const mappings = codeConnectMappingsFor(identity.documentId, [resolved.localId, resolved.figmaId], parsed.clientFrameworks)
      if (mappings.length && typeof result.code === 'string') {
        const block = mappings.map(mapping => `/* Code Connect ${mapping.label}: ${mapping.componentName} (${mapping.source}) */\n${mapping.snippet}`).join('\n')
        result.code = `${result.code}\n${block}`
        if (!result.sparse) result.modelText = result.code
        result.codeConnect = mappings
      }
    }
    if (args.excludeScreenshot !== true && this.methodNames.has('preview.capture')) {
      const shot = await this.capturePng(resolved, context, identity, { inline: true })
      if (shot.ok) result.screenshot = shot.shot
      else result.screenshotError = shot.error
    }
    return done('get_design_context', identity, result)
  }

  async capturePng(target, context, identity, { maxDimension = 1024, contentsOnly, inline = false, tool = 'get_screenshot' } = {}) {
    const params = {
      format: 'png', maxDimension,
      ...(contentsOnly === undefined ? {} : { contentsOnly }),
      ...(target.kind === 'page' ? { pageId: target.localId } : { nodeIds: [target.localId] }),
    }
    const captured = await this.call('preview.capture', params, context, identity)
    if (!captured.ok) return captured
    const bytes = bytesFromPreview(captured.result, 'image/png')
    if (!bytes) return failure(tool, 'invalid_backend', 'The export did not return PNG bytes', identity)
    await this.ensureAssetBase()
    const published = this.publishAsset(bytes, 'image/png', `${String(target.figmaId).replace(/[^0-9A-Za-z_-]+/g, '-')}.png`)
    if (published.error) return failure(tool, published.code || 'artifact_unavailable', published.error, identity)
    const pngDims = inspectMediaBytes(bytes, 'image/png')
    const renderedSize = {
      width: captured.result?.width ?? pngDims.width ?? null,
      height: captured.result?.height ?? pngDims.height ?? null,
    }
    const naturalSize = {
      width: captured.result?.naturalWidth ?? renderedSize.width,
      height: captured.result?.naturalHeight ?? renderedSize.height,
    }
    const longestNatural = Number.isFinite(naturalSize.width) && Number.isFinite(naturalSize.height)
      ? Math.max(naturalSize.width, naturalSize.height)
      : 0
    const computedScale = Number.isFinite(captured.result?.scale)
      ? captured.result.scale
      : (longestNatural > 0 && Number.isFinite(renderedSize.width) && naturalSize.width > 0
        ? Number((renderedSize.width / naturalSize.width).toFixed(6))
        : (longestNatural > 0 ? Number(Math.min(1, maxDimension / longestNatural).toFixed(6)) : 1))
    const usedContentsOnly = typeof captured.result?.contentsOnly === 'boolean' ? captured.result.contentsOnly : contentsOnly !== false
    const shot = {
      url: published.url, expiresAt: published.expiresAt, curl: published.curl, mimeType: 'image/png',
      width: renderedSize.width, height: renderedSize.height,
      original_width: naturalSize.width, original_height: naturalSize.height,
      renderedSize, naturalSize, scale: computedScale, nodeId: target.figmaId,
      contentsOnly: usedContentsOnly, pixelSource: 'product-cpu-export',
      ...(inline ? {
        format: 'futureox.design-preview.v1', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
        naturalWidth: naturalSize.width, naturalHeight: naturalSize.height,
      } : { inlineImage: false }),
    }
    return { ok: true, identity: identityOf(captured), shot }
  }

  async screenshot(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'maxDimension', 'contentsOnly', 'enableBase64Response']))
    if (invalid) return failure('get_screenshot', 'invalid_params', invalid)
    if (args.nodeId === undefined) return failure('get_screenshot', 'invalid_params', 'nodeId is required')
    const { maxDimension, contentsOnly, enableBase64Response } = args
    if (maxDimension !== undefined && (!Number.isSafeInteger(maxDimension) || maxDimension < 1 || maxDimension > 65536))
      return failure('get_screenshot', 'invalid_params', 'maxDimension must be an integer from 1 to 65536')
    if ([contentsOnly, enableBase64Response].some(value => value !== undefined && typeof value !== 'boolean'))
      return failure('get_screenshot', 'invalid_params', 'contentsOnly and enableBase64Response must be booleans')
    const bound = await this.boundFile(args, context, 'get_screenshot')
    if (!bound.ok) return bound
    const resolved = await this.resolveNode(args.nodeId, context, bound.identity, { allowLocalId: true })
    if (resolved.error) return failure('get_screenshot', 'invalid_params', resolved.error, bound.identity)
    if (!resolved.ok) return resolved
    if (resolved.missing) return failure('get_screenshot', 'not_found', `Node ${normalizeNodeId(args.nodeId)} is not in this document.`, bound.identity)
    const shot = await this.capturePng(resolved, context, bound.identity, {
      maxDimension: maxDimension ?? 1024, contentsOnly: contentsOnly === true, inline: enableBase64Response === true,
    })
    if (!shot.ok) return shot
    const { url, curl, width, height, original_width, original_height } = shot.shot
    const text = `${url}\n${curl}\nwidth ${width} height ${height}\noriginal_width ${original_width} original_height ${original_height}`
    return done('get_screenshot', shot.identity, { ...shot.shot, fileKey: bound.fileKey, maxDimension: maxDimension ?? 1024, modelText: text })
  }

  async variables(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'clientFrameworks', 'clientLanguages']))
    if (invalid) return failure('get_variable_defs', 'invalid_params', invalid)
    if (args.nodeId === undefined) return failure('get_variable_defs', 'invalid_params', 'nodeId is required')
    const parsedLists = {}
    for (const key of ['clientFrameworks', 'clientLanguages']) {
      const list = clientList(args[key], key)
      if (list.error) return failure('get_variable_defs', 'invalid_params', list.error)
      parsedLists[key] = list.values
    }
    const bound = await this.boundFile(args, context, 'get_variable_defs')
    if (!bound.ok) return bound
    const located = await this.resolveNode(args.nodeId, context, bound.identity, { allowLocalId: true })
    if (located.error) return failure('get_variable_defs', 'invalid_params', located.error, bound.identity)
    if (!located.ok) return located
    if (located.missing) return failure('get_variable_defs', 'not_found', `Node ${normalizeNodeId(args.nodeId)} is not in this document.`, bound.identity)
    const variables = await this.call('variable.list', {}, context, bound.identity)
    if (!variables.ok) return variables
    const identity = bound.identity
    const styles = await this.call('style.list', {}, context, identity)
    if (!styles.ok) return styles
    const usedVariables = new Set()
    const usedStyles = new Set()
    const sites = []
    const seenSites = new Set()
    const noteBinding = (variableId, nodeId, parentId, sensitive) => {
      if (typeof variableId !== 'string' || !variableId) return
      usedVariables.add(variableId)
      const key = `${sensitive ? 'node' : 'parent'}\0${sensitive ? nodeId : parentId}\0${variableId}`
      if (seenSites.has(key)) return
      seenSites.add(key)
      sites.push({ variableId, nodeId, parentId, sensitive })
    }
    const take = (source, nodeId, parentId, sensitive) => {
      for (const ref of bindingRefs(source)) {
        if (isRecord(ref.bindings)) for (const value of Object.values(ref.bindings)) noteBinding(value, nodeId, parentId, sensitive)
        if (isRecord(ref.styleRefs)) for (const value of Object.values(ref.styleRefs)) if (typeof value === 'string' && value) usedStyles.add(value)
      }
    }
    let ids = []
    if (located.kind === 'page') {
      if (!this.methodNames.has('node.find')) return failure('get_variable_defs', 'method_unavailable', 'node.find is not available, so variables used on a page cannot be collected.', identity)
      const found = await this.collectNodes({ pageId: located.localId }, context, identity)
      if (!found.ok) return found
      for (const node of found.nodes ?? []) if (typeof node?.id === 'string') ids.push(node.id)
    } else {
      ids = [located.localId]
      if (this.methodNames.has('node.find')) {
        const found = await this.collectNodes({ rootId: located.localId }, context, identity)
        if (found.ok) for (const node of found.nodes) if (typeof node?.id === 'string' && !ids.includes(node.id)) ids.push(node.id)
      }
    }
    const walked = ids.slice(0, VARIABLE_WALK)
    for (const id of walked) {
      const node = await this.call('node.get', { id }, context, identity)
      if (!node.ok) return node
      const source = node.result?.node ?? node.result ?? {}
      const parentId = typeof node.result?.parentId === 'string' ? node.result.parentId : ''
      take(source, id, parentId, modeSensitive(source))
    }
    const variableList = asList(variables.result)
    const styleList = asList(styles.result)
    const byId = new Map(variableList.map(variable => [variable.id, variable]))
    const pending = [...usedVariables]
    const seen = new Set()
    while (pending.length && seen.size < 200) {
      const id = pending.pop()
      if (seen.has(id)) continue
      seen.add(id)
      usedVariables.add(id)
      for (const value of Object.values(byId.get(id)?.values ?? {})) {
        if (isRecord(value) && typeof value.alias === 'string' && !seen.has(value.alias)) pending.push(value.alias)
      }
    }
    const resolutions = new Map()
    let resolutionTruncated = false
    let resolutionIncomplete = false
    if (this.methodNames.has('variable.resolve')) {
      const chosen = sites.filter(site => byId.has(site.variableId)).slice(0, RESOLVE_LIMIT)
      resolutionTruncated = sites.filter(site => byId.has(site.variableId)).length > chosen.length
      for (const site of chosen) {
        const literal = await this.call('variable.resolve', { variableId: site.variableId, nodeId: site.nodeId }, context, identity)
        if (!literal.ok) {
          if (literal.error?.code === 'stale_revision') return literal
          resolutionIncomplete = true
          continue
        }
        if (literal.revision !== identity.revision) return failure('get_variable_defs', 'stale_revision', 'Document changed while resolving variables. Read the node again.', identity)
        const value = literal.result?.value
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          resolutionIncomplete = true
          continue
        }
        const variable = byId.get(site.variableId)
        const modes = isRecord(literal.result?.modes) ? literal.result.modes : {}
        const mode = variable?.collection && typeof modes[variable.collection] === 'string' ? modes[variable.collection] : undefined
        const hit = { nodeId: this.speak(site.nodeId, located.pages), value, ...(mode ? { mode } : {}) }
        const list = resolutions.get(site.variableId) ?? []
        list.push(hit)
        resolutions.set(site.variableId, list)
      }
    }
    const libraries = libraryCatalog(bound.document)
    const label = entry => {
      const library = libraryFor(entry, libraries)
      return library ? { ...entry, libraryKey: library.key, libraryName: library.name, isLibrary: true } : entry
    }
    const withResolution = entry => {
      const hits = resolutions.get(entry?.id) ?? []
      if (!hits.length) return entry
      const distinct = []
      for (const hit of hits) {
        if (!distinct.some(item => item.value === hit.value && item.mode === hit.mode)) distinct.push(hit)
      }
      if (distinct.length > 8) resolutionTruncated = true
      if (distinct.length === 1) {
        const hit = distinct[0]
        const nodes = [...new Set(hits.map(item => item.nodeId))]
        return {
          ...entry, resolvedValue: hit.value, ...(hit.mode ? { resolvedMode: hit.mode } : {}),
          ...(nodes.length === 1 ? { resolvedNodeId: nodes[0] } : {}),
        }
      }
      return { ...entry, resolvedValues: distinct.slice(0, 8) }
    }
    const selectedVariables = variableList.filter(entry => usedVariables.has(entry.id)).map(entry => withResolution(label(entry)))
    const selectedStyles = styleList.filter(entry => usedStyles.has(entry.id)).map(label)
    const usedLibraries = []
    for (const entry of [...selectedVariables, ...selectedStyles]) {
      if (typeof entry.libraryKey === 'string' && !usedLibraries.some(library => library.key === entry.libraryKey)) usedLibraries.push({ key: entry.libraryKey, name: entry.libraryName })
    }
    const variableDefs = {}
    for (const entry of selectedVariables) {
      const key = typeof entry.name === 'string' && entry.name ? entry.name : entry.id
      if (entry.resolvedValue !== undefined) variableDefs[key] = entry.resolvedValue
      else if (isRecord(entry.values)) {
        const firstVal = Object.values(entry.values)[0]
        if (firstVal !== undefined) variableDefs[key] = firstVal
      }
    }
    return done('get_variable_defs', identityOf(styles), {
      format: 'futureox.variable-defs.v1',
      provenance: 'local-document-design-system',
      nodeId: located.figmaId, fileKey: bound.fileKey,
      variables: selectedVariables, styles: selectedStyles, libraries: usedLibraries,
      variableDefs,
      teamLibraries: false,
      truncated: ids.length > walked.length,
      ...(parsedLists.clientFrameworks !== undefined ? { clientFrameworks: parsedLists.clientFrameworks } : {}),
      ...(parsedLists.clientLanguages !== undefined ? { clientLanguages: parsedLists.clientLanguages } : {}),
      ...(resolutionTruncated ? { resolutionTruncated: true } : {}),
      ...(resolutionIncomplete ? { resolutionIncomplete: true } : {}),
    })
  }

  async download(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'nodeIds', 'defaultFormat', 'defaultScale']))
    if (invalid) return failure('download_assets', 'invalid_params', invalid)
    const parsed = downloadNodeIds(args.nodeId, args.nodeIds)
    if (parsed.error) return failure('download_assets', 'invalid_params', parsed.error)
    const normalizedFormat = args.defaultFormat === 'jpeg' ? 'jpg' : args.defaultFormat
    const formatProblem = normalizedFormat !== undefined && !['png', 'jpg', 'svg', 'pdf'].includes(normalizedFormat)
    if (formatProblem) return failure('download_assets', 'invalid_params', 'defaultFormat must be png, jpg, svg, or pdf')
    if (args.defaultScale !== undefined && (!Number.isFinite(args.defaultScale) || args.defaultScale < ASSET_MIN_SCALE || args.defaultScale > 4))
      return failure('download_assets', 'invalid_params', `defaultScale must be a number from ${ASSET_MIN_SCALE} to 4`)
    const normalizedArgs = normalizedFormat === args.defaultFormat ? args : { ...args, defaultFormat: normalizedFormat }
    const bound = await this.boundFile(normalizedArgs, context, 'download_assets')
    if (!bound.ok) return bound
    const targets = []
    for (const figmaId of parsed.ids) {
      const resolved = await this.resolveNode(figmaId, context, bound.identity, { allowLocalId: true })
      if (resolved.error) return failure('download_assets', 'invalid_params', resolved.error, bound.identity)
      if (!resolved.ok) return resolved
      if (resolved.missing || resolved.kind === 'page') return failure('download_assets', 'not_found', `Node ${figmaId} is not in this document.`, bound.identity)
      targets.push(resolved)
    }
    await this.ensureAssetBase()
    const exports = []
    const fetchedNodes = []
    const svgRoots = new Set()
    let exportBytes = 0
    for (const target of targets) {
      context.signal?.throwIfAborted()
      const node = await this.call('node.get', { id: target.localId }, context, bound.identity)
      if (!node.ok) return node
      if (node.revision !== bound.identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', bound.identity)
      const nodeRecord = node.result?.node ?? node.result
      fetchedNodes.push({ target, nodeRecord })
      const plan = exportPlan(nodeRecord, normalizedArgs)
      const rendered = await this.renderAsset(target, plan, context, bound.identity)
      if (!rendered.ok) return rendered
      exportBytes += rendered.bytes.length
      if (exportBytes > ASSET_BATCH_BYTES) return failure('download_assets', 'artifact_unavailable', 'The batch exceeds the export byte budget. Use fewer nodes or a smaller scale.', bound.identity)
      const extension = plan.format === 'jpg' ? 'jpg' : plan.format
      const mimeType = plan.format === 'svg' ? 'image/svg+xml' : plan.format === 'pdf' ? 'application/pdf' : plan.format === 'jpg' ? 'image/jpeg' : 'image/png'
      const published = this.publishAsset(rendered.bytes, mimeType, `${target.figmaId.replace(/[^0-9A-Za-z_-]+/g, '-')}.${extension}`)
      if (published.error) return failure('download_assets', published.code || 'artifact_unavailable', published.error, bound.identity)
      if (plan.format === 'svg') svgRoots.add(target.localId)
      exports.push({
        nodeId: target.figmaId, format: plan.format, scale: plan.scale, url: published.url, expiresAt: published.expiresAt, curl: published.curl,
        renderedSize: rendered.renderedSize, naturalSize: rendered.naturalSize,
        ...(plan.pdfEncoding ? { pdfEncoding: plan.pdfEncoding } : {}),
        ...(plan.authoredScaleIgnored ? { authoredScaleIgnored: true } : {}),
      })
    }
    let rawImages = []
    let rawImagesTruncated = false
    if (this.methodNames.has('raster.sourceAssets')) {
      const raw = await this.call('raster.sourceAssets', { nodeIds: targets.map(target => target.localId) }, context, bound.identity)
      if (!raw.ok) return raw
      if (raw.revision !== bound.identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', bound.identity)
      const reported = Array.isArray(raw.result?.assets) ? raw.result.assets : []
      rawImagesTruncated = raw.result?.rawImagesTruncated === true || reported.length > FIGMA_ASSET_LIMIT
      const assets = reported.slice(0, FIGMA_ASSET_LIMIT)
      for (const [index, asset] of assets.entries()) {
        if (typeof asset?.base64 !== 'string' || typeof asset.mimeType !== 'string') continue
        const bytes = Buffer.from(asset.base64, 'base64')
        const extension = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : asset.mimeType === 'image/gif' ? 'gif' : 'png'
        const published = this.publishAsset(bytes, asset.mimeType, `raw-${index + 1}.${extension}`)
        if (published.error) return failure('download_assets', published.code || 'artifact_unavailable', published.error, bound.identity)
        rawImages.push({
          nodeId: this.speak(asset.nodeId, targets[0].pages), url: published.url, expiresAt: published.expiresAt, curl: published.curl,
          mimeType: asset.mimeType, format: RAW_IMAGE_FORMAT[asset.mimeType] ?? 'original',
        })
      }
    } else {
      const inlineFills = []
      for (const { target, nodeRecord } of fetchedNodes) {
        for (const fill of Array.isArray(nodeRecord?.fills) ? nodeRecord.fills : []) {
          if (!isRecord(fill) || fill.visible === false || typeof fill.dataUrl !== 'string') continue
          const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(fill.dataUrl)
          if (match) inlineFills.push({ nodeId: target.figmaId, mimeType: match[1].toLowerCase(), base64: match[2] })
        }
      }
      rawImagesTruncated = inlineFills.length > FIGMA_ASSET_LIMIT
      for (const [index, fill] of inlineFills.slice(0, FIGMA_ASSET_LIMIT).entries()) {
        const bytes = Buffer.from(fill.base64, 'base64')
        const extension = fill.mimeType === 'image/jpeg' ? 'jpg' : fill.mimeType === 'image/webp' ? 'webp' : fill.mimeType === 'image/gif' ? 'gif' : 'png'
        const published = this.publishAsset(bytes, fill.mimeType, `raw-${index + 1}.${extension}`)
        if (published.error) return failure('download_assets', published.code || 'artifact_unavailable', published.error, bound.identity)
        rawImages.push({
          nodeId: fill.nodeId, url: published.url, expiresAt: published.expiresAt, curl: published.curl,
          mimeType: fill.mimeType, format: RAW_IMAGE_FORMAT[fill.mimeType] ?? 'original',
        })
      }
    }
    const vectors = await this.vectorAssetUrls(targets, svgRoots, context, bound.identity, exportBytes)
    if (!vectors.ok) return vectors
    const { svgAssets, svgAssetsTruncated, svgAssetsStatus } = vectors
    const lines = [
      ...exports.map(item => `${item.nodeId} ${item.format} ${item.url}`),
      ...rawImages.map(item => `raw ${item.nodeId} ${item.format} ${item.url}`),
      ...svgAssets.map(item => `svg ${item.nodeId} ${item.url}`),
    ]
    return done('download_assets', bound.identity, {
      fileKey: bound.fileKey, temporaryUrls: true, exports, rawImages, rawImagesTruncated,
      svgAssets, svgAssetsTruncated, svgAssetsStatus, svgAssetRule: 'futureox-vector-subtree',
      modelText: `${lines.join('\n')}${lines.length ? '\n' : ''}${exports[0]?.curl ?? ''}`.trim(),
    })
  }

  async svgSubtree(target, context, identity) {
    const key = `${identity.documentId}:${identity.session}:${identity.revision}`
    const index = this.nodeIndex
    if (index?.key === key && index.truncated !== true && Array.isArray(index.nodes) && index.nodes.some(node => node?.id === target.localId))
      return { ok: true, nodes: nodesInSubtree(index.nodes, target.localId), truncated: false }
    const found = await this.collectNodes({ rootId: target.localId }, context, identity)
    if (!found.ok) return found
    if (found.identity && found.identity.revision !== identity.revision)
      return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', identity)
    return { ok: true, nodes: found.nodes, truncated: found.truncated === true }
  }

  /** SVG URLs for the local vector subtree. A rejected exporter scope is omitted.
   * Running out of the attempt cap, the 20-asset cap, or the byte budget sets
   * svgAssetsTruncated and keeps the renders and raw images already published. */
  async vectorAssetUrls(targets, svgRoots, context, identity, exportBytes) {
    if (!this.methodNames.has('vector.export') || !this.methodNames.has('node.find'))
      return { ok: true, svgAssets: [], svgAssetsTruncated: false, svgAssetsStatus: 'method_unavailable' }
    const selected = []
    const seen = new Set()
    let svgAssetsTruncated = false
    for (const target of targets) {
      const subtree = await this.svgSubtree(target, context, identity)
      if (!subtree.ok) {
        if (subtree.error?.code === 'stale_revision') return subtree
        svgAssetsTruncated = true
        continue
      }
      if (subtree.truncated) svgAssetsTruncated = true
      for (const node of selectSvgAssetNodes(subtree.nodes)) {
        if (svgRoots.has(node.id) || seen.has(node.id)) continue
        seen.add(node.id)
        selected.push({ node, pages: target.pages })
      }
    }
    if (selected.length > FIGMA_ASSET_LIMIT) svgAssetsTruncated = true
    const svgAssets = []
    let attempts = 0
    for (const item of selected) {
      if (svgAssets.length >= FIGMA_ASSET_LIMIT || attempts >= SVG_ASSET_ATTEMPTS) {
        svgAssetsTruncated = true
        break
      }
      attempts += 1
      context.signal?.throwIfAborted()
      const rendered = await this.renderAsset(
        { localId: item.node.id, figmaId: this.speak(item.node.id, item.pages) },
        { format: 'svg', scale: 1, scaleFromSettings: false },
        context, identity,
      )
      if (!rendered.ok) {
        if (rendered.error?.code === 'stale_revision') return rendered
        continue
      }
      if (!rendered.bytes?.length) continue
      exportBytes += rendered.bytes.length
      if (exportBytes > ASSET_BATCH_BYTES) {
        svgAssetsTruncated = true
        break
      }
      const spoken = this.speak(item.node.id, item.pages)
      const published = this.publishAsset(rendered.bytes, 'image/svg+xml', `${spoken.replace(/[^0-9A-Za-z_-]+/g, '-')}.svg`)
      if (published.error) {
        svgAssetsTruncated = true
        break
      }
      svgAssets.push({
        nodeId: spoken, format: 'svg', scale: 1, url: published.url, expiresAt: published.expiresAt, curl: published.curl,
        ...(typeof item.node.name === 'string' && item.node.name ? { name: item.node.name } : {}),
      })
    }
    return { ok: true, svgAssets, svgAssetsTruncated, svgAssetsStatus: 'local' }
  }

  async renderAsset(target, plan, context, identity) {
    if (plan.format === 'svg') {
      const captured = await this.call('vector.export', { nodeIds: [target.localId], scale: plan.scale }, context, identity)
      if (!captured.ok) return captured
      if (captured.revision !== identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', identity)
      if (typeof captured.result?.content !== 'string') return failure('download_assets', 'invalid_backend', 'The export did not return SVG', identity)
      return { ok: true, bytes: Buffer.from(captured.result.content), renderedSize: null, naturalSize: null }
    }
    const format = plan.format === 'jpg' ? 'jpeg' : plan.format
    const params = {
      format, nodeIds: [target.localId], scale: plan.scale,
      ...(!plan.scaleFromSettings && plan.scale === 1 ? { maxDimension: ASSET_ONE_X_MAX } : {}),
    }
    const captured = await this.call('preview.capture', params, context, identity)
    if (!captured.ok) return captured
    if (captured.revision !== identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', identity)
    const mime = format === 'pdf' ? 'application/pdf' : `image/${format}`
    const bytes = bytesFromPreview(captured.result, mime)
    if (!bytes) return failure('download_assets', 'invalid_backend', 'The export did not return media bytes', identity)
    return {
      ok: true, bytes,
      renderedSize: { width: captured.result?.width ?? null, height: captured.result?.height ?? null },
      naturalSize: { width: captured.result?.naturalWidth ?? null, height: captured.result?.naturalHeight ?? null },
    }
  }

  async useFigma(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'code', 'description']))
    if (invalid) return failure('use_figma', 'invalid_params', invalid)
    if (typeof args.description !== 'string' || !args.description.trim() || args.description.length > 2000)
      return failure('use_figma', 'invalid_params', 'description is required and must be at most 2000 characters')
    if (typeof args.code !== 'string' || !args.code.trim() || args.code.length > 50000)
      return failure('use_figma', 'invalid_params', 'code is required and must be Plugin API JavaScript of at most 50000 characters')
    const keyProblem = this.fileKeyProblem(args.fileKey)
    if (keyProblem) return failure('use_figma', 'invalid_params', keyProblem)
    if (this.scope !== 'write') return failure('use_figma', 'read_only', 'This connection is read-only. Enable read and edit access to write.')
    const bound = await this.boundFile(args, context, 'use_figma')
    if (!bound.ok) return bound
    const bridge = this.pluginHost()
    if (bridge) {
      const result = await bridge.run({ code: args.code, description: args.description, fileKey: args.fileKey, ...bound.identity }, context)
      if (!isRecord(result) || typeof result.ok !== 'boolean') return failure('use_figma', 'invalid_plugin_bridge', 'Plugin bridge returned an invalid response', bound.identity)
      return result
    }
    if (!this.pluginRun) return failure('use_figma', 'plugin_host_unavailable', 'No plugin host is registered. use_figma did not evaluate code.', bound.identity)
    try {
      const response = await this.execute({
        method: 'plugin.run', params: { code: args.code, description: args.description, fileKey: args.fileKey },
        documentId: bound.identity.documentId, session: bound.identity.session, expectedRevision: bound.identity.revision,
      }, context)
      if (!isRecord(response) || typeof response.ok !== 'boolean') return failure('use_figma', 'invalid_plugin_bridge', 'Plugin host returned an invalid response', bound.identity)
      return response.method ? response : { ...response, method: 'use_figma' }
    } catch (error) {
      const unavailable = error?.code === 'METHOD_NOT_FOUND'
      return failure('use_figma', unavailable ? 'plugin_host_unavailable' : (typeof error?.code === 'string' ? error.code : 'plugin_failed'),
        unavailable ? 'No plugin host is registered. use_figma did not evaluate code.' : (error?.message || 'Plugin code failed'), bound.identity)
    }
  }

  compile(operation) {
    if (operation.op === 'create') {
      const params = { kind: operation.kind }
      for (const key of ['parentId', 'id', 'index', 'x', 'y', 'width', 'height']) if (operation[key] !== undefined) params[key] = operation[key]
      const patch = patchFrom(operation)
      if (Object.keys(patch).length) params.patch = patch
      return { method: 'node.create', params }
    }
    if (operation.op === 'update') {
      const ids = [operation.nodeId], patch = patchFrom(operation)
      const xy = {}
      if (operation.x !== undefined) xy.x = operation.x
      if (operation.y !== undefined) xy.y = operation.y
      return [
        ...(Object.keys(xy).length ? [{ method: 'node.patch', params: { ids, patch: { transform: xy } } }] : []),
        ...(Object.keys(patch).length ? [{ method: 'node.update', params: { ids, patch } }] : []),
      ]
    }
    if (operation.op === 'delete') return { method: 'node.delete', params: { ids: operation.nodeIds ?? [operation.nodeId] } }
    if (operation.op === 'select') return { method: 'selection.set', params: { ids: operation.nodeIds, ...(operation.pageId === undefined ? {} : { pageId: operation.pageId }) } }
    return { method: 'node.move', params: { ids: operation.nodeIds ?? [operation.nodeId], parentId: operation.parentId, ...(operation.index === undefined ? {} : { index: operation.index }) } }
  }

  pluginHost() {
    const bridge = this.pluginBridge === undefined ? figmaPluginBridge() : this.pluginBridge
    return typeof bridge?.run === 'function' ? bridge : null
  }

  async openDocument(args, context) {
    const invalid = unknownArguments(args, new Set(['rootHandle', 'documentHandle', 'mutationId', 'cursor']))
    if (invalid) return failure('open_document', 'invalid_params', invalid)
    for (const key of ['rootHandle', 'documentHandle']) {
      if (typeof args[key] !== 'string' || !args[key].trim() || args[key].length > 512) return failure('open_document', 'invalid_params', `${key} must be a nonempty string`)
    }
    if (typeof args.mutationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args.mutationId)) return failure('open_document', 'invalid_params', 'mutationId must be 1–128 ASCII letters, digits, hyphens, or underscores')
    if (this.scope !== 'write') return failure('open_document', 'read_only', 'Opening a document requires read and edit access plus a workspace grant.')
    if (!this.methodNames.has('workspace.open')) return failure('open_document', 'open_unavailable', 'workspace.open is not available. Enable the desktop workspace grant, then open the saved design from the app. This tool does not create a Figma cloud file.')
    const fences = await this.fences(context)
    if (!fences.ok) return fences
    const opened = await this.call('workspace.open', { rootHandle: args.rootHandle, documentHandle: args.documentHandle, mutationId: args.mutationId }, context, fences)
    if (!opened.ok) return opened
    return done('open_document', identityOf(opened), { ...opened.result, note: 'A successful open can end this automation session. Read the new document before another call.' })
  }
}

function summarize(result) {
  const node = isRecord(result?.node) ? result.node : {}
  const summary = isRecord(result) ? result : {}
  return {
    id: summary.id ?? node.id, name: summary.name ?? node.name, kind: summary.kind ?? node.kind,
    width: summary.width ?? node.width, height: summary.height ?? node.height, worldBounds: summary.worldBounds,
  }
}

function asList(result) {
  if (Array.isArray(result)) return result
  if (Array.isArray(result?.variables)) return result.variables
  if (Array.isArray(result?.styles)) return result.styles
  if (Array.isArray(result?.items)) return result.items
  return []
}
