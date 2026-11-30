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
 * the connected server's JSON schema. Arguments are advertised for client
 * planning and are not validated or interpreted here.
 *
 * create_session accepts the connected fileKey and description pair and returns
 * the active local automation transport session. fileKey must be the open
 * document; a different key is file_key_mismatch and does not issue a session.
 * The returned sessionId is the value the facade accepts on later tools. The
 * call does not create a Figma cloud file session and does not contact Figma.
 * create_branch accepts the connected fileKey, branchName, and optional
 * sessionId, then returns unsupported_remote_capability. Futureox has no
 * branch or merge model; open_document opens a saved local copy instead. */

import { isRecord } from './framing.mjs'
import { FILE_KEY_PATTERN, fileKeyForDocument } from './figma-ids.mjs'

export const UNSUPPORTED_REMOTE_CAPABILITY = 'unsupported_remote_capability'
export const FIGMA_COMPATIBILITY_DOC = 'docs/FIGMA_MCP_FACADE.md#weave-sessions-and-branches'

/** Connected create_branch sessionId, including the nil and all-ones sentinels that schema allows. */
export const CONNECTED_SESSION_ID_PATTERN = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/

export function connectedSessionIdProblem(value) {
  if (typeof value !== 'string' || !CONNECTED_SESSION_ID_PATTERN.test(value))
    return 'sessionId must be the UUID returned by create_session'
  return null
}

const WEAVE_BOUNDARY = 'Weave runs recipes and models on a Figma account with credits. Futureox is local-first, and this document session exposes no Weave account, credit ledger, hosted recipe catalog, upload store, or hosted prediction service; this call contacted no remote service.'

const SESSION_ASSERTION = {
  type: 'string', minLength: 1, maxLength: 256,
  description: 'Optional Futureox session assertion. Use the sessionId returned by create_session, the current HTTP Mcp-Session-Id, or the packaged Figma stdio desktop grant session.',
}
const connectedFileKey = description => ({
  type: 'string', minLength: 22, maxLength: 128, pattern: FILE_KEY_PATTERN.source, description,
})
const SESSION_DESCRIPTION = {
  type: 'string', minLength: 1, maxLength: 2000,
  description: 'Required label of 1–2000 characters. Returned with the local transport session. It does not create a Figma cloud file session, select another document, or change authentication.',
}
const BRANCH_NAME = {
  type: 'string', minLength: 1,
  description: 'Connected branch name. It must contain a non-whitespace character. Futureox does not create the branch.',
}
const CONNECTED_SESSION_ID = {
  type: 'string', format: 'uuid', pattern: CONNECTED_SESSION_ID_PATTERN.source,
  description: 'Optional. Pass the sessionId returned by create_session for this connection. A different UUID is rejected.',
}

const tool = (name, description, properties = {}, required = [], options = {}) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    // Weave names follow the public parameter list, which is not the connected
    // JSON schema, and accept unknown arguments. create_session and
    // create_branch use the connected argument lists and reject unknown fields.
    additionalProperties: options.additionalProperties ?? false,
    properties: { ...properties, ...(options.sessionAssertion === false ? {} : { sessionId: options.sessionSchema ?? SESSION_ASSERTION }) },
    required,
  },
  annotations: {
    // No name here changes local state: supported create_session only reads
    // identity and unsupported names return before any Design API call. Keep
    // readOnlyHint so read-only catalogs and their contracts stay coherent.
    readOnlyHint: true, destructiveHint: false, idempotentHint: true,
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
  tool('weave_upload_asset', 'Compatibility name for a Figma Weave asset upload ticket. The public tools page lists recipeId. Futureox has no remote asset store, so the call returns unsupported_remote_capability and issues no upload URL or token. recipeId is advertised and not interpreted. Import local images or SVG in the app; the design_* catalog also exposes svg.import.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Public Weave tool id the file would be for. Advertised and not interpreted.' },
  }, ['recipeId'], { additionalProperties: true }),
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
  tool('create_session', 'Issue the active Futureox local automation session for the open document. Requires fileKey (the open document key; whoami returns it) and description (1–2000 characters). Returns that fileKey and sessionId, the transport id later facade tools accept. A different fileKey is file_key_mismatch and does not open another file. This is not a Figma cloud file session and does not contact Figma.', {
    fileKey: connectedFileKey('Key of the open document. whoami returns it. A different key is rejected and does not select another file.'),
    description: SESSION_DESCRIPTION,
  }, ['fileKey', 'description'], { sessionAssertion: false, openWorldHint: false }),
  tool('create_branch', 'Connected Figma name for a cloud branch of a main design file. It is not in the public tools-and-prompts index. Requires fileKey and branchName, and may include sessionId. Futureox has no cloud branch or merge model: a well-formed call returns unsupported_remote_capability and creates nothing. Save a copy of the design and open it with open_document. This is not create_new_file.', {
    fileKey: connectedFileKey('Checked for the connected 22–128 character shape. It does not select a file to branch, and no branch is created.'),
    branchName: BRANCH_NAME,
  }, ['fileKey', 'branchName'], { additionalProperties: false, openWorldHint: false, sessionSchema: CONNECTED_SESSION_ID }),
])

export const FIGMA_WEAVE_TOOL_NAMES = Object.freeze(FIGMA_COMPATIBILITY_TOOLS
  .map(entry => entry.name)
  .filter(name => name.startsWith('weave_') && name !== 'weave_request_report'))

export const FIGMA_COMPATIBILITY_GAPS = Object.freeze([
  {
    id: 'weave_recipes', tool: 'weave_list_tools, weave_get_tool_inputs, weave_run_tool, weave_get_tool_run_output, weave_cancel_tool_run, weave_upload_asset', status: 'unsupported',
    detail: 'Listed by name for Figma clients. Public parameters are advertised, including recipeId on weave_upload_asset and numberOfRuns 1–10 on weave_run_tool, and are not interpreted. Every call returns unsupported_remote_capability and contacts no service. This document session exposes no Weave account, credits, hosted recipes, upload tickets, or job state.',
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
    detail: 'Requires the open document fileKey and a 1–2000 character description. Returns the active local automation transport session, which other facade tools accept as sessionId, and that same fileKey. A different fileKey is file_key_mismatch. No Figma cloud file session is created and Figma is not contacted.',
  },
  {
    id: 'create_branch', tool: 'create_branch', status: 'unsupported',
    detail: 'Connected Figma server only; the public tools-and-prompts index does not list it. fileKey, branchName, and optional sessionId are validated, then the call returns unsupported_remote_capability. No cloud branch or merge model; nothing is created. Save a copy and open_document instead.',
  },
])

const UNSUPPORTED = {
  weave_list_tools: { capability: 'figma.weave.catalog', hint: 'Read the local document with get_metadata and get_variable_defs.' },
  weave_get_tool_inputs: { capability: 'figma.weave.catalog', hint: 'The local editing schema is advertised on use_figma.' },
  weave_upload_asset: { capability: 'figma.weave.assets', hint: 'Import images or SVG in the app, or use svg.import on the design_* catalog; use_figma creates local nodes.' },
  weave_run_tool: { capability: 'figma.weave.recipes', hint: 'Nothing was queued. Use use_figma for local edits.' },
  weave_get_tool_run_output: { capability: 'figma.weave.recipes', hint: 'This session has no Weave run to report on.' },
  weave_cancel_tool_run: { capability: 'figma.weave.recipes', hint: 'This session has no Weave run to cancel.' },
  weave_find_model: { capability: 'figma.weave.models', hint: 'This session exposes no Weave model catalog or pricing.' },
  weave_run_model: { capability: 'figma.weave.models', hint: 'No prediction was started. Use use_figma for local edits.' },
  weave_get_model_run_output: { capability: 'figma.weave.models', hint: 'This session has no Weave prediction to read.' },
  weave_request_report: { capability: 'figma.weave.report', hint: 'There is no local report pipeline or account.' },
}

const COMPATIBILITY = new Map(FIGMA_COMPATIBILITY_TOOLS.map(entry => [entry.name, entry]))

export function isCompatibilityTool(name) {
  return COMPATIBILITY.has(name)
}

const failure = (method, code, message, details) => ({
  ok: false, method, documentId: '', session: 0, revision: 0,
  error: { code, message, ...(details === undefined ? {} : { details }) },
})

const patternCache = new Map()

function matchesPattern(pattern, value) {
  let compiled = patternCache.get(pattern)
  if (!compiled) {
    compiled = new RegExp(pattern)
    patternCache.set(pattern, compiled)
  }
  return compiled.test(value)
}

function stringFieldProblem(value, schema, label) {
  if (schema.type !== 'string') return null
  if (label === 'description' && (typeof value !== 'string' || value.length < 1 || value.length > 2000))
    return 'description must be a string of 1 to 2000 characters'
  if (label === 'branchName' && (typeof value !== 'string' || !/\S/.test(value)))
    return 'branchName must contain a non-whitespace character'
  if (typeof value !== 'string') return `${label} must be a string`
  if (schema.minLength !== undefined && value.length < schema.minLength) return `${label} must be at least ${schema.minLength} characters`
  if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${label} must be at most ${schema.maxLength} characters`
  if (schema.pattern !== undefined && !matchesPattern(schema.pattern, value)) return `${label} must match ${schema.pattern}`
  return null
}

function compatibilityArgumentsProblem(name, args) {
  const definition = COMPATIBILITY.get(name)
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const properties = definition.inputSchema.properties
  const extra = Object.keys(args).filter(key => !Object.hasOwn(properties, key))
  if (extra.length) {
    const listed = `Unknown arguments: ${extra.join(', ')}`
    return name === 'create_session'
      ? `${listed}. create_session issues the local session; it does not accept a sessionId assertion.`
      : listed
  }
  for (const [key, schema] of Object.entries(properties)) {
    if (args[key] === undefined) continue
    const problem = stringFieldProblem(args[key], schema, key)
    if (problem) return problem
  }
  for (const key of definition.inputSchema.required) if (args[key] === undefined) return `${key} is required`
  return null
}

async function createSession(args, sessionId, call) {
  const problem = compatibilityArgumentsProblem('create_session', args)
  if (problem) return failure('create_session', 'invalid_params', problem)
  if (typeof sessionId !== 'string' || !sessionId.length || sessionId.length > 256) {
    return failure('create_session', 'session_unavailable', 'This transport does not bind a local session assertion, so there is no sessionId to issue. Omit sessionId on facade calls, or connect through the desktop automation grant or HTTP listener, which supply one.', { docs: FIGMA_COMPATIBILITY_DOC })
  }
  const read = await call('document.get', {})
  if (!isRecord(read) || typeof read.ok !== 'boolean') return failure('create_session', 'invalid_backend', 'Design API returned an invalid response')
  if (!read.ok) return { ...read, method: 'create_session' }
  const fileKey = fileKeyForDocument(read.documentId)
  if (args.fileKey !== fileKey) {
    return {
      ok: false, method: 'create_session', documentId: read.documentId, session: read.session, revision: read.revision,
      error: { code: 'file_key_mismatch', message: 'fileKey does not select the open document.', details: { fileKey } },
    }
  }
  return {
    ok: true, method: 'create_session', documentId: read.documentId, session: read.session, revision: read.revision,
    result: {
      sessionId, fileKey, documentId: read.documentId, revision: read.revision, description: args.description,
      note: 'Active local automation session for this open document, not a Figma cloud file session. Pass this sessionId and fileKey to later facade tools. description is a label for this request and does not change authentication, document ownership, or session lifetime. It ends when this MCP connection or the desktop grant ends.',
    },
  }
}

function createBranch(args) {
  const problem = compatibilityArgumentsProblem('create_branch', args)
  if (problem) return failure('create_branch', 'invalid_params', problem)
  return failure('create_branch', UNSUPPORTED_REMOTE_CAPABILITY, 'create_branch was not executed. Futureox has no cloud branch or merge model, so no branch file or URL was created. This is not create_new_file. Save a copy of the design and open it with open_document.', {
    capability: 'figma.branch', docs: FIGMA_COMPATIBILITY_DOC,
  })
}

/** Resolve one compatibility name. Unsupported names answer with a typed error
 * before any Design API read, so a client never mistakes an empty or invented
 * result for a real Weave, model, report, or branch outcome. */
export async function callCompatibilityTool({ name, args = {}, sessionId, call }) {
  if (!isCompatibilityTool(name)) return failure(name, 'unknown_tool', `Unknown Figma-shaped tool ${name}`)
  if (name === 'create_session') return createSession(args, sessionId, call)
  if (name === 'create_branch') return createBranch(args)
  const boundary = UNSUPPORTED[name]
  return failure(name, UNSUPPORTED_REMOTE_CAPABILITY, `${name} was not executed. ${WEAVE_BOUNDARY} ${boundary.hint}`, {
    capability: boundary.capability, docs: FIGMA_COMPATIBILITY_DOC,
  })
}