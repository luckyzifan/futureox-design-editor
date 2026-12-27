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
 * That page names the fields and the numberOfRuns range. The connected argument shapes below
 * are validated locally. Well-formed calls stop at the unsupported capability
 * boundary before any catalog lookup or remote operation.
 *
 * create_session accepts the connected fileKey and description pair and returns
 * the active local automation transport session. fileKey must be the open
 * document; a different key is file_key_mismatch and does not issue a session.
 * The returned sessionId is the value the facade accepts on later tools. The
 * call does not create a Figma cloud file session and does not contact Figma.
 * create_branch accepts the connected fileKey, branchName, and optional
 * sessionId, then returns unsupported_remote_capability. Futureox has no
 * branch or merge model; open_document opens a saved local copy instead. */

import { randomUUID } from 'node:crypto'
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

// Connected Figma MCP schema for weave_request_report, observed from that
// server. The public tools-and-prompts index does not list this name.
const REPORT_DATE_PATTERN = String.raw`^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))$`
const REPORT_ID_PATTERN = String.raw`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$`
const REPORT_DATE = new RegExp(REPORT_DATE_PATTERN)
const REPORT_ID = new RegExp(REPORT_ID_PATTERN)
const reportDate = description => ({ type: 'string', format: 'date', pattern: REPORT_DATE_PATTERN, description })
const REPORT_PROPERTIES = {
  action: {
    type: 'string', enum: ['request', 'status'],
    description: 'Use "request" to create a report. For "status", pass only action, the same reportType, and the returned reportId.',
  },
  reportType: { type: 'string', const: 'credit_usage', description: 'Report to request. Currently only credit_usage is supported.' },
  startDate: reportDate('First UTC calendar day to include, YYYY-MM-DD. Omit for all history.'),
  endDate: reportDate('Last UTC calendar day to include, YYYY-MM-DD, inclusive. Omit for today.'),
  sendEmail: {
    type: 'boolean',
    description: 'Email the requester\u2019s account when ready. Defaults to false for polling; set true when the user asks for email.',
  },
  reportId: { type: 'string', format: 'uuid', pattern: REPORT_ID_PATTERN, description: 'The id returned when the report was requested.' },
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
    readOnlyHint: options.readOnlyHint ?? true,
    destructiveHint: options.destructiveHint ?? false,
    idempotentHint: options.idempotentHint ?? (options.readOnlyHint ?? true),
    openWorldHint: options.openWorldHint ?? true,
  },
})

export const FIGMA_COMPATIBILITY_TOOLS = Object.freeze([
  tool('weave_list_tools', 'Compatibility name for the connected Figma weave_list_tools call. The connected server takes an optional search string, a case-insensitive substring against Weave workflow names. Futureox has no Weave account or hosted recipe catalog, so a valid call returns unsupported_remote_capability, searches nothing, and returns no tool name, creator, date, or link. search must be a string when present; any other field is rejected. sessionId is only the local transport assertion. Read the local document with get_metadata instead.', {
    search: { type: 'string', description: 'Optional case-insensitive substring against Weave workflow names on the connected Figma server. Validated here and not searched.' },
  }, [], { additionalProperties: false }),
  tool('weave_get_tool_inputs', 'Compatibility name for one Figma Weave recipe input contract. Accepts the call shape a client already sends: required recipeId and an optional integer version. Futureox has no Weave recipe catalog, so a well-formed call returns unsupported_remote_capability and does not invent inputs, defaults, enums, ranges, outputs, or a version lock. recipeId is 1 to 256 characters. version, when present, is a safe integer; omit it to ask for the latest. Unknown fields are rejected. sessionId is a Futureox transport assertion, not a Weave field, and this call does not contact Figma or Weave.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Weave tool id the client already has. Required here. Accepted and not resolved; this session has no recipe catalog.' },
    version: {
      type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER,
      description: 'Integer tool version. Omit for the latest. Not a commit SHA and not the string "latest". Accepted and not resolved.',
    },
  }, ['recipeId'], { additionalProperties: false }),
  tool('weave_upload_asset', 'Compatibility name for a Figma Weave asset upload ticket. The public tools page lists recipeId. Futureox has no remote asset store, so the call returns unsupported_remote_capability and issues no upload URL or token. recipeId is advertised and not interpreted. Import local images or SVG in the app; the design_* catalog also exposes svg.import.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Public Weave tool id the file would be for. Advertised and not interpreted.' },
  }, ['recipeId'], { additionalProperties: true, readOnlyHint: false }),
  tool('weave_run_tool', 'Compatibility name for a Figma Weave recipe run. Argument types match the connected tool: string recipeId, integer version, inputs of { nodeId, optional value }, numberOfRuns from 1 to 10, and numeric acknowledgedCost. Futureox has no Weave account, quote, or run queue, so a schema-valid call returns unsupported_remote_capability and does not start a run, spend credits, or return runIds. Use use_figma for local edits.', {
    recipeId: { type: 'string', description: 'Connected Weave tool id. Checked as a string, then not resolved. The connected schema sets no length bound.' },
    version: {
      type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER,
      description: 'Connected tool version integer. Omit it for latest. Checked, then not resolved.',
    },
    inputs: {
      type: 'array', default: [],
      description: 'Connected list of { nodeId, value }. value may be any JSON value and may be omitted. Checked, then not applied.',
      items: {
        type: 'object', additionalProperties: false, required: ['nodeId'],
        properties: {
          nodeId: { type: 'string', description: 'Connected input nodeId. Checked as a string, then not resolved.' },
          value: { description: 'Any JSON value. The connected schema does not constrain this type, and omitting it is valid. Futureox does not apply it.' },
        },
      },
    },
    numberOfRuns: {
      type: 'integer', minimum: 1, maximum: 10, default: 1,
      description: 'Connected range is 1 to 10, default 1. Checked, then not executed.',
    },
    acknowledgedCost: { type: 'number', description: 'Connected cost acknowledgement, a finite number including -1. Checked, then not charged.' },
  }, ['recipeId'], { additionalProperties: false, readOnlyHint: false }),
  tool('weave_get_tool_run_output', 'Compatibility name for Figma Weave recipe run status and outputs. Futureox has no local Weave run queue, so the call returns unsupported_remote_capability instead of inventing run states. Public arguments are not interpreted.', {
    recipeId: { type: 'string', minLength: 1, maxLength: 256, description: 'Public Weave tool id. Advertised and not interpreted.' },
    runIds: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 256 }, description: 'Public run ids. Omit to ask for the most recent runs. Not interpreted.' },
  }, ['recipeId'], { additionalProperties: true }),
  tool('weave_cancel_tool_run', 'Compatibility name for the connected weave_cancel_tool_run contract. Pass recipeId and optional runIds; omit runIds to address every current run of that tool. An empty runIds array is invalid. Figma cancellation cannot be undone. Futureox has no Weave run queue, so a schema-valid call returns unsupported_remote_capability and cancels nothing.', {
    recipeId: { type: 'string', description: 'The id of the Weave tool whose runs to cancel (from weave_list_tools). Futureox does not look up a catalog.' },
    runIds: {
      type: 'array', minItems: 1, items: { type: 'string' },
      description: 'The run ids to cancel (from weave_run_tool). Omit to address every current run of that tool. Futureox cancels nothing.',
    },
  }, ['recipeId'], { additionalProperties: false, readOnlyHint: false }),
  tool('weave_find_model', 'Compatibility name for a Figma Weave model lookup. The connected input is a required query string of at least 3 characters and no other Weave fields. This document session exposes no Weave model catalog, pricing, or credits, so a valid query returns unsupported_remote_capability and no candidates. The query is checked and not searched. sessionId is only the local transport assertion.', {
    query: { type: 'string', minLength: 3, description: 'Model name supplied by the caller. Must be a string of at least 3 characters. Checked, then not searched.' },
  }, ['query'], { openWorldHint: false }),
  tool('weave_run_model', 'Compatibility name for a direct paid Figma Weave model prediction. This document session exposes no Weave-compatible model gateway, so the call returns unsupported_remote_capability and starts no prediction. Public arguments are not interpreted. Use use_figma for local edits.', {
    id: { type: 'string', minLength: 1, maxLength: 256, description: 'Public model id. Advertised and not interpreted.' },
    input: { description: 'Public model input. Type is not published; not interpreted.' },
    acknowledgedCost: { description: 'Cost acknowledgement from a Weave quote. Type is not published; not interpreted.' },
  }, ['id', 'input'], { additionalProperties: true, readOnlyHint: false }),
  tool('weave_get_model_run_output', 'Read status for direct model prediction ids. The connected Weave server requires predictionIds and can return run output with download links. This Futureox session has no Weave account and no prediction queue, so it checks that array and then returns unsupported_remote_capability. Each id is status unknown with output null. No media, download URL, credit charge, or remote request is produced. Recipe runs use weave_get_tool_run_output; this name does not read them. sessionId is the local transport assertion, not a Weave field.', {
    predictionIds: {
      type: 'array', minItems: 1, items: { type: 'string' },
      description: 'Prediction ids to read. Required array of strings, as on the connected server: no maxItems and no per-id length cap. Checked, then each id is reported unknown.',
    },
  }, ['predictionIds']),
  tool('weave_request_report', 'Connected Figma MCP name for a Weave credit-usage report. It is not in the public tools-and-prompts index. Futureox has no Weave account, credit ledger, or report pipeline, so a schema-valid call returns unsupported_remote_capability, creates no report, sends no email, and contacts no remote service. sessionId is the local Futureox transport assertion and is not part of the connected report contract.', REPORT_PROPERTIES, ['action', 'reportType'], { additionalProperties: false, readOnlyHint: false }),
  tool('create_session', 'Issue the active Futureox local automation session for the open document. Requires fileKey (the open document key; whoami returns it) and description (1–2000 characters). Returns that fileKey and sessionId, the transport id later facade tools accept. A different fileKey is file_key_mismatch and does not open another file. This is not a Figma cloud file session and does not contact Figma.', {
    fileKey: connectedFileKey('Key of the open document. whoami returns it. A different key is rejected and does not select another file.'),
    description: SESSION_DESCRIPTION,
  }, ['fileKey', 'description'], { sessionAssertion: false, openWorldHint: false }),
  tool('create_branch', 'Connected Figma name for a cloud branch of a main design file. It is not in the public tools-and-prompts index. Requires fileKey and branchName, and may include sessionId. Futureox has no cloud branch or merge model: a well-formed call returns unsupported_remote_capability and creates nothing. Save a copy of the design and open it with open_document. This is not create_new_file.', {
    fileKey: connectedFileKey('Checked for the connected 22–128 character shape. It does not select a file to branch, and no branch is created.'),
    branchName: BRANCH_NAME,
  }, ['fileKey', 'branchName'], { additionalProperties: false, openWorldHint: false, readOnlyHint: false, sessionSchema: CONNECTED_SESSION_ID }),
])

export const FIGMA_COMPATIBILITY_WRITE_TOOLS = Object.freeze(new Set(FIGMA_COMPATIBILITY_TOOLS
  .filter(entry => !entry.annotations.readOnlyHint)
  .map(entry => entry.name)))

export const FIGMA_WEAVE_TOOL_NAMES = Object.freeze(FIGMA_COMPATIBILITY_TOOLS
  .map(entry => entry.name)
  .filter(name => name.startsWith('weave_') && name !== 'weave_request_report'))

export const FIGMA_COMPATIBILITY_GAPS = Object.freeze([
  {
    id: 'weave_recipes', tool: 'weave_list_tools, weave_get_tool_inputs, weave_run_tool, weave_get_tool_run_output, weave_cancel_tool_run, weave_upload_asset', status: 'unsupported',
    detail: 'Validates connected inputs for listing, tool inputs, running, and cancellation. All recipe calls return unsupported_remote_capability without making a remote request.',
  },
  {
    id: 'weave_models', tool: 'weave_find_model, weave_run_model, weave_get_model_run_output', status: 'unsupported',
    detail: 'Validates connected model search and output lookup. There is no local model catalog or prediction service. Well-formed prediction IDs report unknown status.',
  },
  {
    id: 'weave_request_report', tool: 'weave_request_report', status: 'unsupported',
    detail: 'Validates connected credit_usage requests and status lookups. No report or email is created.',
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
  weave_get_tool_inputs: { capability: 'figma.weave.catalog', hint: 'No input contract was returned. recipeId and version were not resolved. use_figma is the local editing surface and is not a Weave tool.' },
  weave_upload_asset: { capability: 'figma.weave.assets', hint: 'Import images or SVG in the app, or use svg.import on the design_* catalog; use_figma creates local nodes.' },
  weave_run_tool: { capability: 'figma.weave.recipes', hint: 'Nothing was queued. Use use_figma for local edits.' },
  weave_get_tool_run_output: { capability: 'figma.weave.recipes', hint: 'This session has no Weave run to report on.' },
  weave_cancel_tool_run: { capability: 'figma.weave.recipes', hint: 'This session has no Weave run to cancel.' },
  weave_find_model: { capability: 'figma.weave.models', hint: 'This session exposes no Weave model catalog or pricing.' },
  weave_run_model: { capability: 'figma.weave.models', hint: 'No prediction was started. Use use_figma for local edits.' },
  weave_get_model_run_output: { capability: 'figma.weave.models', hint: 'This session has no Weave prediction to read.' },
  weave_request_report: { capability: 'figma.weave.report', hint: 'No credit_usage report was requested, no report id was issued, and no email was sent.' },
  create_branch: { capability: 'figma.branch', hint: 'No branch was created. Save a copy of the design and open it with open_document.' },
}

const MODEL_OUTPUT_DETAIL_BUDGET = 32768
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

async function createSession(args, sessionId, call, facade, localWeave) {
  const problem = compatibilityArgumentsProblem('create_session', args)
  if (problem) return failure('create_session', 'invalid_params', problem)
  if (facade?.terminalSignal?.aborted) return failure('create_session','backend_session_ended','Backend session ended.')
  let activeSessionId = sessionId
  let issue = false
  if ((typeof activeSessionId !== 'string' || !activeSessionId.length || activeSessionId.length > 256) && (localWeave || facade?.allowIssuedSessions)) {
    activeSessionId = facade?.issuedSessionId ?? randomUUID()
    issue = !!facade && typeof facade === 'object'
  }
  if (typeof activeSessionId !== 'string' || !activeSessionId.length || activeSessionId.length > 256) {
    return failure('create_session', 'session_unavailable', 'This transport does not bind a local session assertion, so there is no sessionId to issue. Omit sessionId on facade calls, or connect through the desktop automation grant or HTTP listener, which supply one.', { docs: FIGMA_COMPATIBILITY_DOC })
  }
  const read = await call('document.get', {})
  if (!isRecord(read) || typeof read.ok !== 'boolean') return failure('create_session', 'invalid_backend', 'Design API returned an invalid response')
  if (!read.ok) return { ...read, method: 'create_session' }
  if (typeof read.documentId !== 'string' || !read.documentId.trim()) {
    return failure('create_session', 'invalid_backend', 'Design API returned an invalid document identifier')
  }
  const fileKey = fileKeyForDocument(read.documentId)
  if (args.fileKey !== fileKey) {
    return {
      ok: false, method: 'create_session', documentId: read.documentId, session: read.session, revision: read.revision,
      error: { code: 'file_key_mismatch', message: 'fileKey does not select the open document.', details: { fileKey } },
    }
  }
  if (facade?.terminalSignal?.aborted) return failure('create_session','backend_session_ended','Backend session ended.')
  if (issue) {
    // Concurrent validated opens share the first completed session.
    activeSessionId = facade.issuedSessionId ?? activeSessionId
    facade.issuedSessionId = activeSessionId
  }
  return {
    ok: true, method: 'create_session', documentId: read.documentId, session: read.session, revision: read.revision,
    result: {
      sessionId: activeSessionId, fileKey, documentId: read.documentId, revision: read.revision, description: args.description,
      isLocalFirst: true,
      note: 'Active local automation session for this open document, not a Figma cloud file session. Pass this sessionId and fileKey to later facade tools. description is a label for this request and does not change authentication, document ownership, or session lifetime. It ends when this MCP connection or the desktop grant ends.',
    },
  }
}

function weaveGetToolInputsProblem(args) {
  const definition = COMPATIBILITY.get('weave_get_tool_inputs')
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const properties = definition.inputSchema.properties
  const extra = Object.keys(args).filter(key => !Object.hasOwn(properties, key))
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  for (const key of definition.inputSchema.required) if (args[key] === undefined) return `${key} is required`
  for (const [key, schema] of Object.entries(properties)) {
    if (args[key] === undefined) continue
    if (schema.type === 'string') {
      if (typeof args[key] !== 'string') return `${key} must be a string`
      if (schema.minLength !== undefined && args[key].length < schema.minLength) return `${key} must be a string of ${schema.minLength} to ${schema.maxLength} characters`
      if (schema.maxLength !== undefined && args[key].length > schema.maxLength) return `${key} must be a string of at most ${schema.maxLength} characters`
      continue
    }
    if (schema.type === 'integer') {
      if (!Number.isSafeInteger(args[key]) || args[key] < schema.minimum || args[key] > schema.maximum) {
        return `${key} must be an integer from ${schema.minimum} to ${schema.maximum}; omit it to ask for the latest`
      }
    }
  }
  return null
}

function sessionAssertionProblem(args) {
  if (args.sessionId === undefined) return null
  if (typeof args.sessionId !== 'string' || args.sessionId.length < 1 || args.sessionId.length > 256) {
    return 'sessionId must be a string of 1 to 256 characters'
  }
  return null
}

function weaveListToolsArgumentProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => key !== 'search' && key !== 'sessionId')
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  const sessionProblem = sessionAssertionProblem(args)
  if (sessionProblem) return sessionProblem
  if (Object.hasOwn(args, 'search') && typeof args.search !== 'string') return 'search must be a string'
  return null
}

function reportArgumentsProblem(args, local = false) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => key !== 'sessionId' && !Object.hasOwn(REPORT_PROPERTIES, key))
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  const sessionProblem = sessionAssertionProblem(args)
  if (sessionProblem) return sessionProblem
  if (args.action === undefined) return 'action is required'
  if (args.reportType === undefined) return 'reportType is required'
  if (typeof args.action !== 'string' || !REPORT_PROPERTIES.action.enum.includes(args.action)) return 'action must be one of request, status'
  if (args.reportType !== REPORT_PROPERTIES.reportType.const && !(local && args.reportType === 'local_diagnostics')) {
    return local ? 'reportType must be credit_usage or local_diagnostics' : 'reportType must be credit_usage'
  }
  if (args.action === 'request' && Object.hasOwn(args, 'reportId')) return 'reportId is not allowed when action is request'
  if (args.startDate !== undefined && (typeof args.startDate !== 'string' || !REPORT_DATE.test(args.startDate))) return 'startDate has an invalid format'
  if (args.endDate !== undefined && (typeof args.endDate !== 'string' || !REPORT_DATE.test(args.endDate))) return 'endDate has an invalid format'
  if (args.startDate !== undefined && args.endDate !== undefined && args.startDate > args.endDate) return 'startDate must not be after endDate'
  if (args.sendEmail !== undefined && typeof args.sendEmail !== 'boolean') return 'sendEmail must be a boolean'
  if (args.reportId !== undefined && (typeof args.reportId !== 'string' || !REPORT_ID.test(args.reportId))) return 'reportId has an invalid format'
  if (args.action === 'status') {
    if (args.reportId === undefined) return 'reportId is required when action is status'
    if (args.startDate !== undefined || args.endDate !== undefined || args.sendEmail !== undefined) {
      return 'status requests cannot include startDate, endDate, or sendEmail'
    }
  }
  return null
}

function findModelArgumentsProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => key !== 'query' && key !== 'sessionId')
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  const sessionProblem = sessionAssertionProblem(args)
  if (sessionProblem) return sessionProblem
  if (args.query === undefined) return 'query is required'
  if (typeof args.query !== 'string') return 'query must be a string'
  if (args.query.length < 3) return 'query must be a string of at least 3 characters'
  return null
}

function weaveUploadAssetProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  return objectProblem(args, COMPATIBILITY.get('weave_upload_asset').inputSchema, 'arguments')
}

function weaveGetToolRunOutputProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  return objectProblem(args, COMPATIBILITY.get('weave_get_tool_run_output').inputSchema, 'arguments')
}

function weaveRunModelProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  return objectProblem(args, COMPATIBILITY.get('weave_run_model').inputSchema, 'arguments')
}

function valueProblem(value, schema, label) {
  if (!isRecord(schema) || schema.type === undefined) return null
  if (schema.type === 'string') {
    if (typeof value !== 'string') return `${label} must be a string`
    if (schema.minLength !== undefined && value.length < schema.minLength) return `${label} must be at least ${schema.minLength} characters`
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${label} must be at most ${schema.maxLength} characters`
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
    return null
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${label} must be an array`
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${label} must contain at least ${schema.minItems} items`
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${label} must contain at most ${schema.maxItems} items`
    for (let index = 0; index < value.length; index += 1) {
      const problem = valueProblem(value[index], schema.items, `${label}[${index}]`)
      if (problem) return problem
    }
    return null
  }
  if (schema.type === 'object') return objectProblem(value, schema, label)
  return null
}

function objectProblem(value, schema, label) {
  if (!isRecord(value)) return `${label} must be an object`
  const properties = isRecord(schema.properties) ? schema.properties : {}
  if (schema.additionalProperties === false) {
    const extra = Object.keys(value).filter(key => !Object.hasOwn(properties, key))
    if (extra.length) return label === 'arguments' ? `Unknown arguments: ${extra.join(', ')}` : `${label} does not accept ${extra.join(', ')}`
  }
  for (const key of schema.required ?? []) {
    if (value[key] === undefined) return label === 'arguments' ? `${key} is required` : `${label}.${key} is required`
  }
  for (const [key, child] of Object.entries(properties)) {
    if (value[key] === undefined) continue
    const problem = valueProblem(value[key], child, label === 'arguments' ? key : `${label}.${key}`)
    if (problem) return problem
  }
  return null
}

export function weaveRunToolArgumentsProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  return objectProblem(args, COMPATIBILITY.get('weave_run_tool').inputSchema, 'arguments')
}

function weaveCancelArgumentsProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => key !== 'recipeId' && key !== 'runIds' && key !== 'sessionId')
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  const sessionProblem = sessionAssertionProblem(args)
  if (sessionProblem) return sessionProblem
  if (!Object.hasOwn(args, 'recipeId')) return 'recipeId is required'
  if (typeof args.recipeId !== 'string') return 'recipeId must be a string'
  if (args.runIds === undefined) return null
  if (!Array.isArray(args.runIds)) return 'runIds must be an array'
  if (args.runIds.length < 1) return 'runIds must contain at least 1 item'
  for (let index = 0; index < args.runIds.length; index += 1) {
    if (typeof args.runIds[index] !== 'string') return `runIds[${index}] must be a string`
  }
  return null
}

function modelRunOutputProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => key !== 'predictionIds' && key !== 'sessionId')
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  if (args.sessionId !== undefined && (typeof args.sessionId !== 'string' || args.sessionId.length < 1 || args.sessionId.length > 256))
    return 'sessionId must be a string of 1 to 256 characters'
  if (args.predictionIds === undefined) return 'predictionIds is required'
  if (!Array.isArray(args.predictionIds)) return 'predictionIds must be an array'
  if (args.predictionIds.length < 1) return 'predictionIds must contain at least 1 item'
  for (let index = 0; index < args.predictionIds.length; index++) {
    if (typeof args.predictionIds[index] !== 'string') return `predictionIds[${index}] must be a string`
  }
  return null
}

function predictionReport(ids) {
  const predictions = []
  let bytes = 128
  for (const predictionId of ids) {
    const entryBytes = Buffer.byteLength(predictionId) + 96
    if (bytes + entryBytes > MODEL_OUTPUT_DETAIL_BUDGET) {
      return { predictionCount: ids.length, predictionsOmitted: true, status: 'unknown', output: null }
    }
    predictions.push({ predictionId, status: 'unknown', output: null })
    bytes += entryBytes
  }
  return { predictionCount: ids.length, predictions }
}

function modelRunOutput(args) {
  const problem = modelRunOutputProblem(args)
  if (problem) return failure('weave_get_model_run_output', 'invalid_params', problem)
  const boundary = UNSUPPORTED.weave_get_model_run_output
  const count = args.predictionIds.length
  const noun = count === 1 ? 'prediction id is' : 'prediction ids are'
  return failure('weave_get_model_run_output', UNSUPPORTED_REMOTE_CAPABILITY, `weave_get_model_run_output was not executed. ${WEAVE_BOUNDARY} ${boundary.hint} ${count} ${noun} unknown in this session. No output and no download URL were produced.`, {
    capability: boundary.capability, docs: FIGMA_COMPATIBILITY_DOC, ...predictionReport(args.predictionIds),
  })
}

function createBranch(args) {
  const problem = compatibilityArgumentsProblem('create_branch', args)
  if (problem) return failure('create_branch', 'invalid_params', problem)
  return failure('create_branch', UNSUPPORTED_REMOTE_CAPABILITY, 'create_branch was not executed. Futureox has no cloud branch or merge model, so no branch file or URL was created. This is not create_new_file. Save a copy of the design and open it with open_document.', {
    capability: 'figma.branch', docs: FIGMA_COMPATIBILITY_DOC,
  })
}

/** Resolve one compatibility name. Execution against LocalWeaveRuntime is gated
 * strictly by host-owned `localWeave === true` (and `facade.scope === 'write'`
 * for state-mutating/execution tools) — never by caller-supplied `local:*` IDs.
 * Otherwise unsupported remote names answer with a typed error before any Design API read. */
const localFields = new Map([
  ['weave_get_tool_inputs', ['toolId','version']],
  ['weave_upload_asset', ['toolId','recipeId','fileName','mimeType','dataUrl','assetData','content']],
  ['weave_run_tool', ['toolId','recipeId','inputs','version','numberOfRuns','acknowledgedCost','async','deferMs']],
  ['weave_get_tool_run_output', ['toolId','recipeId','runId','runIds']],
  ['weave_cancel_tool_run', ['toolId','recipeId','runId','runIds']],
  ['weave_run_model', ['modelId','input','acknowledgedCost','parameters']],
  ['weave_get_model_run_output', ['runId']],
  ['weave_request_report', [...Object.keys(REPORT_PROPERTIES), 'reason', 'message']],
])

function localAliasProblem(name,args) {
  const allowed = localFields.get(name)
  if (!allowed) return null
  const alias = ['toolId','modelId','runId','async','deferMs'].some(key=>Object.hasOwn(args,key)) ||
    (name === 'weave_run_tool' && isRecord(args.inputs)) ||
    name === 'weave_request_report' || name === 'weave_upload_asset' || name === 'weave_cancel_tool_run'
  if (name === 'weave_run_model') {
    if (!isRecord(args.input)) return 'Model input must be an object'
    if (args.parameters !== undefined && !isRecord(args.parameters)) return 'Model parameters must be an object'
    if (args.acknowledgedCost !== undefined && !Number.isFinite(args.acknowledgedCost)) return 'Expected a finite cost'
  }
  if (!alias) return null
  if (Object.keys(args).some(key=>key !== 'sessionId' && !allowed.includes(key))) return 'Unknown local tool argument'
  const id = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256
  for (const key of ['recipeId','toolId','modelId','runId','reportId']) {
    if (Object.hasOwn(args,key) && !id(args[key])) return key + ' must be a non-empty local identifier'
  }
  if ((args.toolId !== undefined && args.recipeId !== undefined) || (args.runId !== undefined && args.runIds !== undefined)) return 'Conflicting local identifiers'
  if (args.runIds !== undefined && (!Array.isArray(args.runIds) || !args.runIds.length ||
      args.runIds.length > 256 || !Array.from(args.runIds).every(id))) return 'Invalid local run identifiers'
  if (args.version !== undefined && !Number.isSafeInteger(args.version)) return 'Expected an integer version'
  if (args.async !== undefined && typeof args.async !== 'boolean') return 'Expected a boolean async flag'
  if (args.deferMs !== undefined && (!Number.isSafeInteger(args.deferMs) || args.deferMs < 0 || args.deferMs > 5000)) return 'Invalid local delay'
  if (args.numberOfRuns !== undefined && (!Number.isSafeInteger(args.numberOfRuns) || args.numberOfRuns < 1 || args.numberOfRuns > 10)) return 'Invalid run count'
  if (args.acknowledgedCost !== undefined && (typeof args.acknowledgedCost !== 'number' || !Number.isFinite(args.acknowledgedCost))) return 'Expected a finite cost'
  if ((name === 'weave_run_tool' || name === 'weave_cancel_tool_run') && !id(args.toolId ?? args.recipeId)) {
    return 'A local tool identifier is required'
  }
  if (name === 'weave_run_tool') {
    if (args.inputs !== undefined && !isRecord(args.inputs)) {
      const schema = COMPATIBILITY.get(name).inputSchema.properties.inputs
      const problem = valueProblem(args.inputs,schema,'inputs')
      if (problem) return problem
    }
  }
  if ([args.assetData, args.dataUrl, args.content].filter(value => value !== undefined).length > 1) return 'Conflicting asset sources'
  for (const key of ['fileName','mimeType','assetData','dataUrl','content','reason','message','action','reportType','startDate','endDate']) {
    if (args[key] !== undefined && typeof args[key] !== 'string') return key + ' must be a string'
  }
  return null
}

export async function callCompatibilityTool({
  name, args = {}, sessionId, call, facade, context, weaveRuntime, localWeave = false,
  publishAsset, resolveNodeId,
}) {
  if (!isCompatibilityTool(name)) return failure(name, 'unknown_tool', `Unknown Figma-shaped tool ${name}`)
  if (!isRecord(args)) return failure(name, 'invalid_params', 'Tool arguments must be an object')
  if (name === 'create_session') return createSession(args, sessionId, call, facade, localWeave)

  const localWeaveEnabled = localWeave === true && !!weaveRuntime
  const isMutating = FIGMA_COMPATIBILITY_WRITE_TOOLS.has(name)
  if (localWeaveEnabled && facade?.terminalSignal?.aborted) {
    return failure(name, 'backend_session_ended', 'Backend authorization session ended; local Weave runtime is closed.')
  }
  if (localWeaveEnabled && isMutating && facade?.scope !== 'write') {
    return failure(name, 'read_only', 'This connection is read-only. Enable read and edit access to write.')
  }

  if (localWeaveEnabled) {
    const problem = sessionAssertionProblem(args) || localAliasProblem(name,args)
    if (problem) return failure(name, 'invalid_params', problem)
    const boundSession = sessionId ?? facade?.issuedSessionId
    if (args.sessionId !== undefined && args.sessionId !== boundSession)
      return failure(name, 'session_mismatch', 'The requested session is not the active session.')
  }

  const runtimeCtx = {
    call,
    publishAsset,
    resolveNodeId,
    identity: facade?.target ? { documentId: facade.target.documentId, session: facade.target.session, revision: 0 } : {},
  }

  if (name === 'create_branch') {
    const problem = compatibilityArgumentsProblem('create_branch', args)
    if (problem) return failure('create_branch', 'invalid_params', problem)
    if (localWeaveEnabled) {
      return weaveRuntime.createBranch(args, { facade, context })
    }
    return createBranch(args)
  }

  if (name === 'weave_list_tools') {
    const problem = weaveListToolsArgumentProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) return weaveRuntime.listTools(args, runtimeCtx.identity)
  }

  if (name === 'weave_get_tool_inputs') {
    if (localWeaveEnabled && args.toolId !== undefined && args.recipeId === undefined) {
      return weaveRuntime.getToolInputs(args, runtimeCtx.identity)
    }
    const problem = weaveGetToolInputsProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) {
      return weaveRuntime.getToolInputs(args, runtimeCtx.identity)
    }
    const boundary = UNSUPPORTED[name]
    return failure(name, UNSUPPORTED_REMOTE_CAPABILITY, `${name} was not executed. ${WEAVE_BOUNDARY} ${boundary.hint}`, {
      capability: boundary.capability, docs: FIGMA_COMPATIBILITY_DOC,
      resolved: false, version: Object.hasOwn(args, 'version') ? args.version : null,
    })
  }

  if (name === 'weave_upload_asset') {
    if (localWeaveEnabled && args.toolId !== undefined && args.recipeId === undefined) {
      if (typeof publishAsset === 'function' && typeof facade?.ensureAssetBase === 'function') await facade.ensureAssetBase()
      return weaveRuntime.uploadAsset(args, runtimeCtx)
    }
    const problem = weaveUploadAssetProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) {
      if (typeof publishAsset === 'function' && typeof facade?.ensureAssetBase === 'function') await facade.ensureAssetBase()
      return weaveRuntime.uploadAsset(args, runtimeCtx)
    }
  }

  if (name === 'weave_run_tool') {
    if (localWeaveEnabled && (args.toolId !== undefined || isRecord(args.inputs) || args.async !== undefined || args.deferMs !== undefined)) {
      if (typeof publishAsset === 'function' && typeof facade?.ensureAssetBase === 'function') await facade.ensureAssetBase()
      return weaveRuntime.runTool(args, runtimeCtx)
    }
    const problem = weaveRunToolArgumentsProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) {
      if (typeof publishAsset === 'function' && typeof facade?.ensureAssetBase === 'function') await facade.ensureAssetBase()
      return weaveRuntime.runTool(args, runtimeCtx)
    }
  }

  if (name === 'weave_get_tool_run_output') {
    if (localWeaveEnabled && (args.runId !== undefined || args.toolId !== undefined) && args.recipeId === undefined) {
      return weaveRuntime.getToolRunOutput(args, runtimeCtx.identity)
    }
    const problem = weaveGetToolRunOutputProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) {
      return weaveRuntime.getToolRunOutput(args, runtimeCtx.identity)
    }
  }

  if (name === 'weave_cancel_tool_run') {
    if (localWeaveEnabled && (args.toolId !== undefined || args.runId !== undefined)) {
      return weaveRuntime.cancelToolRun(args, runtimeCtx.identity)
    }
    const problem = weaveCancelArgumentsProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) {
      return weaveRuntime.cancelToolRun(args, runtimeCtx.identity)
    }
  }

  if (name === 'weave_find_model') {
    const problem = findModelArgumentsProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) {
      return weaveRuntime.findModel(args, runtimeCtx.identity)
    }
  }

  if (name === 'weave_run_model') {
    if (localWeaveEnabled && args.modelId !== undefined && args.id === undefined) {
      if (typeof publishAsset === 'function' && typeof facade?.ensureAssetBase === 'function') await facade.ensureAssetBase()
      return weaveRuntime.runModel(args, runtimeCtx)
    }
    const problem = weaveRunModelProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) {
      if (typeof publishAsset === 'function' && typeof facade?.ensureAssetBase === 'function') await facade.ensureAssetBase()
      return weaveRuntime.runModel(args, runtimeCtx)
    }
  }

  if (name === 'weave_get_model_run_output') {
    if (localWeaveEnabled && args.runId !== undefined && args.predictionIds === undefined) {
      return weaveRuntime.getModelRunOutput(args, runtimeCtx.identity)
    }
    const problem = modelRunOutputProblem(args)
    if (problem) return failure('weave_get_model_run_output', 'invalid_params', problem)
    if (localWeaveEnabled) {
      return weaveRuntime.getModelRunOutput(args, runtimeCtx.identity)
    }
    return modelRunOutput(args)
  }

  if (name === 'weave_request_report') {
    const fields = { ...args }
    if (localWeaveEnabled) {
      delete fields.reason
      delete fields.message
    }
    const problem = reportArgumentsProblem(fields, localWeaveEnabled)
    if (problem) return failure(name, 'invalid_params', problem)
    if (localWeaveEnabled) return weaveRuntime.requestReport(args, runtimeCtx.identity)
  }

  const boundary = UNSUPPORTED[name]
  const hint = name === 'weave_request_report' && args.action === 'status'
    ? 'No report was looked up and no status was invented.'
    : boundary.hint
  return failure(name, UNSUPPORTED_REMOTE_CAPABILITY, `${name} was not executed. ${WEAVE_BOUNDARY} ${hint}`, {
    capability: boundary.capability, docs: FIGMA_COMPATIBILITY_DOC,
    ...(name === 'weave_request_report' ? { action: args.action, reportType: args.reportType, reportCreated: false, emailSent: false } : {}),
  })
}