/** Figma Weave, session, and branch names for the Figma-shaped facade.
 *
 * These names exist on the connected Figma MCP server. Futureox hosts none of
 * the remote services behind them: Weave runs recipes and models on a Figma
 * account with credits, and cloud branches are a hosted file feature. The
 * facade lists the names anyway so a client that already speaks Figma can
 * discover the boundary from tools/list instead of failing on an unknown tool,
 * and every call answers with an explicit typed result.
 *
 * Weave tool inputs follow the public tools-and-prompts parameter list.
 * That page names the fields and the numberOfRuns range; it does not publish
 * the connected server's JSON schema. Arguments on the unsupported names are
 * advertised for client planning and are not validated or interpreted here.
 * weave_upload_asset is the exception: it issues a loopback media ticket and
 * does not contact Figma.
 *
 * create_session is the one supported mapping: it returns the active local
 * automation transport session, which is exactly the value the facade accepts
 * as sessionId. An official description is a 1–2000 character label returned
 * with that session. It does not create a Figma cloud file session and does not
 * contact Figma. create_branch stays unsupported because Futureox has no
 * branch or merge model; open_document opens a saved local copy instead. */

import { isRecord } from './framing.mjs'
import { curlForWeaveUpload, loopbackHttpBase } from './figma-weave-upload.mjs'

export const UNSUPPORTED_REMOTE_CAPABILITY = 'unsupported_remote_capability'
export const FIGMA_COMPATIBILITY_DOC = 'docs/FIGMA_MCP_FACADE.md#weave-sessions-and-branches'

const WEAVE_BOUNDARY = 'Weave runs recipes and models on a Figma account with credits. Futureox is local-first, and this document session exposes no Weave account, credit ledger, hosted recipe catalog, upload store, or hosted prediction service; this call contacted no remote service.'

const SESSION_ASSERTION = {
  type: 'string', minLength: 1, maxLength: 256,
  description: 'Optional Futureox session assertion. Use the sessionId returned by create_session, the current HTTP Mcp-Session-Id, or the packaged Figma stdio desktop grant session.',
}
const FILE_KEY = {
  type: 'string', minLength: 1, maxLength: 512,
  description: 'Accepted and ignored. This server is bound to the enabled local document.',
}
const SESSION_DESCRIPTION = {
  type: 'string', minLength: 1, maxLength: 2000,
  description: 'Official create_session label. Returned with the local transport session. It does not create a Figma cloud file session, select another document, or change authentication.',
}

const tool = (name, description, properties = {}, required = [], options = {}) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    // The public page lists parameter names, not the connected JSON schema.
    // Unsupported names accept unknown arguments so a client is not rejected
    // for a field this summary did not copy. create_session stays closed.
    additionalProperties: options.additionalProperties ?? false,
    properties: { ...properties, ...(options.sessionAssertion === false ? {} : { sessionId: SESSION_ASSERTION }) },
    required,
  },
  annotations: {
    // No name here changes local state: supported create_session only reads
    // identity and unsupported names return before any Design API call. Keep
    // readOnlyHint so read-only catalogs and their contracts stay coherent.
    readOnlyHint: true, destructiveHint: false, idempotentHint: options.idempotentHint ?? true,
    openWorldHint: options.openWorldHint ?? true,
  },
})

export const FIGMA_COMPATIBILITY_TOOLS = Object.freeze([
  tool('weave_list_tools', 'Compatibility name for the Figma Weave workflow catalog. Futureox has no Weave account or hosted recipe catalog, so the call returns unsupported_remote_capability and makes no remote request. The public search argument is advertised and not interpreted. Read the local document with get_metadata instead.', {
    search: { type: 'string', maxLength: 512, description: 'Public catalog search text. Advertised and not interpreted.' },
  }, [], { additionalProperties: true }),
  tool('weave_get_tool_inputs', 'Compatibility name for one Figma Weave recipe input contract. Futureox has no Weave recipe catalog, so the call returns unsupported_remote_capability. recipeId and version are advertised from the public tools page and are not interpreted. The local editing schema is advertised on use_figma.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Public Weave tool id. Advertised and not interpreted.' },
    version: { type: 'string', minLength: 1, maxLength: 128, description: 'Public tool version. The Figma service defaults it to latest. Not interpreted.' },
  }, ['recipeId'], { additionalProperties: true }),
  tool('weave_upload_asset', 'Issue a single-use loopback ticket for one local image, video, audio, or 3D file. The call returns submitUrl and token. POST multipart/form-data with a file field and header X-Weave-Upload-Token. This listener also requires Authorization: Bearer with the desktop bridge token. The POST returns a futureox.local-media.v1 receipt whose url is loopback and expires in about 10 minutes. recipeId is optional and is stored as a label, not looked up. Design documents are rejected and nothing is sent to Figma. This is not a Weave hosted asset, and weave_run_tool does not accept the receipt. A connection with no loopback listener returns upload_listener_unavailable.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Optional label from the public tools page. Stored on the local ticket and not looked up in a Weave catalog.' },
  }, [], { additionalProperties: false, openWorldHint: false, idempotentHint: false }),
  tool('weave_run_tool', 'Compatibility name for a paid Figma Weave recipe run. Futureox has no run queue or credit ledger, so the call returns unsupported_remote_capability and queues nothing. Public arguments, including numberOfRuns 1 to 10, are advertised and not interpreted. Use use_figma for local edits.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Public Weave tool id. Advertised and not interpreted.' },
    version: { type: 'string', minLength: 1, maxLength: 128, description: 'Public tool version. Not interpreted.' },
    inputs: {
      type: 'array', maxItems: 100,
      description: 'Public list of { nodeId, value }. Not interpreted.',
      items: { type: 'object', additionalProperties: true, properties: { nodeId: { type: 'string', minLength: 1, maxLength: 256 }, value: {} }, required: ['nodeId', 'value'] },
    },
    numberOfRuns: { type: 'integer', minimum: 1, maximum: 10, description: 'Public range is 1 to 10. Advertised only; not validated and not executed.' },
    acknowledgedCost: { description: 'Cost acknowledgement from a Weave quote. Type is not published; not interpreted.' },
  }, ['recipeId'], { additionalProperties: true }),
  tool('weave_get_tool_run_output', 'Compatibility name for Figma Weave recipe run status and outputs. Futureox has no local Weave run queue, so the call returns unsupported_remote_capability instead of inventing run states. Public arguments are not interpreted.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Public Weave tool id. Advertised and not interpreted.' },
    runIds: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 256 }, description: 'Public run ids. Omit to ask for the most recent runs. Not interpreted.' },
  }, ['recipeId'], { additionalProperties: true }),
  tool('weave_cancel_tool_run', 'Compatibility name for cancelling Figma Weave recipe runs. Futureox has no local Weave run queue, so the call returns unsupported_remote_capability and cancels nothing. Public arguments are not interpreted.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Public Weave tool id. Advertised and not interpreted.' },
    runIds: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 256 }, description: 'Public run ids. Omit to ask for every current run of that tool. Not interpreted.' },
  }, ['recipeId'], { additionalProperties: true }),
  tool('weave_find_model', 'Compatibility name for the Figma Weave model catalog. This document session exposes no Weave-compatible model catalog, pricing, or credits, so the call returns unsupported_remote_capability with no candidates. query is advertised and not interpreted.', {
    query: { type: 'string', minLength: 1, maxLength: 512, description: 'Public model name. Advertised and not interpreted.' },
  }, ['query'], { additionalProperties: true }),
  tool('weave_run_model', 'Compatibility name for a direct paid Figma Weave model prediction. This document session exposes no Weave-compatible model gateway, so the call returns unsupported_remote_capability and starts no prediction. Public arguments are not interpreted. Use use_figma for local edits.', {
    id: { type: 'string', minLength: 1, maxLength: 256, description: 'Public model id. Advertised and not interpreted.' },
    input: { description: 'Public model input. Type is not published; not interpreted.' },
    acknowledgedCost: { description: 'Cost acknowledgement from a Weave quote. Type is not published; not interpreted.' },
  }, ['id', 'input'], { additionalProperties: true }),
  tool('weave_get_model_run_output', 'Compatibility name for Figma Weave model prediction status and outputs. Futureox has no local prediction queue, so the call returns unsupported_remote_capability instead of inventing outputs. predictionIds is advertised and not interpreted.', {
    predictionIds: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 256 }, description: 'Public prediction ids. Advertised and not interpreted.' },
  }, ['predictionIds'], { additionalProperties: true }),
  tool('weave_request_report', 'Compatibility name that appears on the connected Figma MCP server but not in the public tools-and-prompts index. Futureox has no report pipeline or account, so the call returns unsupported_remote_capability. Unknown arguments are accepted because the connected schema is not published.', {}, [], { additionalProperties: true }),
  tool('create_session', 'Issue the active Futureox local automation session for this connection. The official request may include fileKey and description; description is a 1–2000 character label and is returned with the session. The returned sessionId is the value other facade tools accept as sessionId. This is not a Figma cloud file session and does not contact Figma; fileKey is accepted and ignored.', { fileKey: FILE_KEY, description: SESSION_DESCRIPTION }, [], { sessionAssertion: false, openWorldHint: false }),
  tool('create_branch', 'Compatibility name that appears on the connected Figma MCP server but not in the public tools-and-prompts index. Futureox has no cloud branch or merge model, so the call returns unsupported_remote_capability and creates nothing. Save a copy of the design and open it with open_document. Unknown arguments are accepted because the connected schema is not published.', { fileKey: FILE_KEY }, [], { additionalProperties: true }),
])

export const FIGMA_WEAVE_TOOL_NAMES = Object.freeze(FIGMA_COMPATIBILITY_TOOLS
  .map(entry => entry.name)
  .filter(name => name.startsWith('weave_') && name !== 'weave_request_report'))

export const FIGMA_COMPATIBILITY_GAPS = Object.freeze([
  {
    id: 'weave_recipes', tool: 'weave_list_tools, weave_get_tool_inputs, weave_run_tool, weave_get_tool_run_output, weave_cancel_tool_run', status: 'unsupported',
    detail: 'Listed by name for Figma clients. Public parameters are advertised, including numberOfRuns 1–10 on weave_run_tool, and are not interpreted. Every call returns unsupported_remote_capability and contacts no service. This document session exposes no Weave account, credits, hosted recipes, or job state.',
  },
  {
    id: 'weave_upload_asset', tool: 'weave_upload_asset', status: 'local',
    detail: 'Issues a single-use loopback submitUrl and token. The POST stores one PNG, JPEG, WebP, HEIC, MP4, MOV, WebM, MP3, WAV, OGG, GLB, OBJ, FBX, or PLY file of at most 8 MiB and returns a futureox.local-media.v1 receipt. recipeId is optional and is not interpreted. Design documents are rejected. Nothing is sent to Figma. weave_run_tool does not accept the receipt. A connection without a loopback listener returns upload_listener_unavailable.',
  },
  {
    id: 'weave_models', tool: 'weave_find_model, weave_run_model, weave_get_model_run_output', status: 'unsupported',
    detail: 'Listed by name for Figma clients. Public parameters are advertised and not interpreted. Every call returns unsupported_remote_capability. This document session exposes no Weave-compatible model catalog, pricing, or prediction service.',
  },
  {
    id: 'weave_request_report', tool: 'weave_request_report', status: 'unsupported',
    detail: 'Connected Figma server only; the public tools-and-prompts index does not list it. Registered for comparison and returns unsupported_remote_capability. No report pipeline or account exists.',
  },
  {
    id: 'create_session', tool: 'create_session', status: 'partial',
    detail: 'Returns the active local automation transport session, which other facade tools accept as sessionId. The official description string is accepted (1–2000 characters) and returned as a label. No Figma cloud file session is created and Figma is not contacted.',
  },
  {
    id: 'create_branch', tool: 'create_branch', status: 'unsupported',
    detail: 'Connected Figma server only; the public tools-and-prompts index does not list it. No cloud branch or merge model. Returns unsupported_remote_capability; save a copy and open_document instead.',
  },
])

const UNSUPPORTED = {
  weave_list_tools: { capability: 'figma.weave.catalog', hint: 'Read the local document with get_metadata and get_variable_defs.' },
  weave_get_tool_inputs: { capability: 'figma.weave.catalog', hint: 'The local editing schema is advertised on use_figma.' },
  weave_run_tool: { capability: 'figma.weave.recipes', hint: 'Nothing was queued. Use use_figma for local edits.' },
  weave_get_tool_run_output: { capability: 'figma.weave.recipes', hint: 'This session has no Weave run to report on.' },
  weave_cancel_tool_run: { capability: 'figma.weave.recipes', hint: 'This session has no Weave run to cancel.' },
  weave_find_model: { capability: 'figma.weave.models', hint: 'This session exposes no Weave model catalog or pricing.' },
  weave_run_model: { capability: 'figma.weave.models', hint: 'No prediction was started. Use use_figma for local edits.' },
  weave_get_model_run_output: { capability: 'figma.weave.models', hint: 'This session has no Weave prediction to read.' },
  weave_request_report: { capability: 'figma.weave.report', hint: 'There is no local report pipeline or account.' },
  create_branch: { capability: 'figma.branch', hint: 'No branch was created. Save a copy of the design and open it with open_document.' },
}

const COMPATIBILITY = new Map(FIGMA_COMPATIBILITY_TOOLS.map(entry => [entry.name, entry]))

export function isCompatibilityTool(name) {
  return COMPATIBILITY.has(name)
}

const failure = (method, code, message, details) => ({
  ok: false, method, documentId: '', session: 0, revision: 0,
  error: { code, message, ...(details === undefined ? {} : { details }) },
})

async function createSession(args, sessionId, call) {
  if (!isRecord(args)) return failure('create_session', 'invalid_params', 'Tool arguments must be an object')
  const extra = Object.keys(args).filter(key => key !== 'fileKey' && key !== 'description')
  if (extra.length) return failure('create_session', 'invalid_params', `Unknown arguments: ${extra.join(', ')}. create_session issues the local session; it does not accept a sessionId assertion.`)
  if (args.description !== undefined && (typeof args.description !== 'string' || args.description.length < 1 || args.description.length > 2000))
    return failure('create_session', 'invalid_params', 'description must be a string of 1 to 2000 characters')
  if (typeof sessionId !== 'string' || !sessionId.length || sessionId.length > 256) {
    return failure('create_session', 'session_unavailable', 'This transport does not bind a local session assertion, so there is no sessionId to issue. Omit sessionId on facade calls, or connect through the desktop automation grant or HTTP listener, which supply one.', { docs: FIGMA_COMPATIBILITY_DOC })
  }
  const read = await call('document.get', {})
  if (!isRecord(read) || typeof read.ok !== 'boolean') return failure('create_session', 'invalid_backend', 'Design API returned an invalid response')
  if (!read.ok) return { ...read, method: 'create_session' }
  return {
    ok: true, method: 'create_session', documentId: read.documentId, session: read.session, revision: read.revision,
    result: {
      sessionId, documentId: read.documentId, revision: read.revision, fileKeyIgnored: args.fileKey !== undefined,
      ...(args.description === undefined ? {} : { description: args.description }),
      note: 'Active local automation session, not a Figma cloud file session. Other facade tools accept this value as sessionId. description is a label for this request and does not change authentication, document ownership, or session lifetime. It ends when this MCP connection or the desktop grant ends.',
    },
  }
}

function uploadAsset(args, host) {
  if (!isRecord(args)) return failure('weave_upload_asset', 'invalid_params', 'Tool arguments must be an object')
  const extra = Object.keys(args).filter(key => key !== 'recipeId')
  if (extra.length) return failure('weave_upload_asset', 'invalid_params', `Unknown arguments: ${extra.join(', ')}. The file is not a tool argument. POST it to the submitUrl from a successful call.`)
  if (args.recipeId !== undefined && (typeof args.recipeId !== 'string' || args.recipeId.length < 1 || args.recipeId.length > 256)) {
    return failure('weave_upload_asset', 'invalid_params', 'recipeId, when present, must be a string of 1 to 256 characters. It is stored as a label and is not looked up.')
  }
  const base = loopbackHttpBase(host?.baseUrl)
  if (!base || !host?.uploads) {
    return failure('weave_upload_asset', 'upload_listener_unavailable', 'This connection has no loopback listener, so no submitUrl was issued. Nothing was stored and no remote service was contacted.', {
      capability: 'futureox.local-media', docs: FIGMA_COMPATIBILITY_DOC,
    })
  }
  let ticket
  try { ticket = host.uploads.issue({ recipeId: typeof args.recipeId === 'string' ? args.recipeId : null }) }
  catch (error) {
    return failure('weave_upload_asset', typeof error?.code === 'string' ? error.code : 'upload_ticket_unavailable', error?.message || 'No upload ticket was issued.', {
      capability: 'futureox.local-media', docs: FIGMA_COMPATIBILITY_DOC,
    })
  }
  const submitUrl = `${base}/weave-upload/${ticket.id}`
  return {
    ok: true, method: 'weave_upload_asset', documentId: '', session: 0, revision: 0,
    result: {
      schema: 'futureox.weave-upload-ticket.v1',
      submitUrl, token: ticket.token, expiresAt: new Date(ticket.expiresAt).toISOString(),
      header: 'X-Weave-Upload-Token', expiresInSeconds: Math.round(host.uploads.ttlMs / 1000),
      ...(args.recipeId === undefined ? {} : { recipeId: args.recipeId, recipeIdInterpreted: false }),
      curl: curlForWeaveUpload(submitUrl, ticket.token), hosted: false,
      note: 'Loopback single-use ticket. POST multipart field file. This listener also requires Authorization: Bearer $FUTUREOX_DESIGN_BRIDGE_TOKEN. The POST returns a futureox.local-media.v1 receipt. It is not a Figma Weave asset, it is not sent off this machine, and weave_run_tool does not accept it. Design documents are rejected.',
    },
  }
}

/** Resolve one compatibility name. Unsupported names answer with a typed error
 * before any Design API read, so a client never mistakes an empty or invented
 * result for a real Weave, model, report, or branch outcome. weave_upload_asset
 * issues a loopback ticket and also makes no Design API call. */
export async function callCompatibilityTool({ name, args = {}, sessionId, call, uploadHost }) {
  if (!isCompatibilityTool(name)) return failure(name, 'unknown_tool', `Unknown Figma-shaped tool ${name}`)
  if (name === 'create_session') return createSession(args, sessionId, call)
  if (name === 'weave_upload_asset') return uploadAsset(args, uploadHost)
  const boundary = UNSUPPORTED[name]
  return failure(name, UNSUPPORTED_REMOTE_CAPABILITY, `${name} was not executed. ${WEAVE_BOUNDARY} ${boundary.hint}`, {
    capability: boundary.capability, docs: FIGMA_COMPATIBILITY_DOC,
  })
}