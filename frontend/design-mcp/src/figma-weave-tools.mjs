/** Figma Weave, session, and branch names for the Figma-shaped facade.
 *
 * These names exist on the connected Figma MCP server. Futureox hosts none of
 * the remote services behind them: Weave runs recipes and models on a Figma
 * account with credits, and cloud branches are a hosted file feature. The
 * facade lists the names anyway so a client that already speaks Figma can
 * discover the boundary from tools/list instead of failing on an unknown tool,
 * and every call answers with an explicit typed result.
 *
 * The nine public weave_* inputs follow the tools-and-prompts parameter list.
 * That page names the fields and the numberOfRuns range; it does not publish
 * the connected server's JSON schema. Those arguments are advertised for
 * client planning and are not validated or interpreted here.
 *
 * weave_request_report is not on that page. Its input schema is the connected
 * server's credit_usage contract, and those arguments are validated. A valid
 * call still returns unsupported_remote_capability. Futureox has no credit
 * ledger, report pipeline, or account, and the call does not contact Figma.
 * sessionId is the local transport assertion, not a connected report field.
 *
 * create_session is the one supported mapping: it returns the active local
 * automation transport session, which is exactly the value the facade accepts
 * as sessionId. An official description is a 1–2000 character label returned
 * with that session. It does not create a Figma cloud file session and does not
 * contact Figma. create_branch stays unsupported because Futureox has no
 * branch or merge model; open_document opens a saved local copy instead. */

import { isRecord } from './framing.mjs'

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
  tool('weave_request_report', 'Connected Figma MCP name for a Weave credit-usage report. It is not in the public tools-and-prompts index. Futureox has no Weave account, credit ledger, or report pipeline, so a schema-valid call returns unsupported_remote_capability, creates no report, sends no email, and contacts no remote service. sessionId is the local Futureox transport assertion and is not part of the connected report contract.', REPORT_PROPERTIES, ['action', 'reportType'], { additionalProperties: false }),
  tool('create_session', 'Issue the active Futureox local automation session for this connection. The official request may include fileKey and description; description is a 1–2000 character label and is returned with the session. The returned sessionId is the value other facade tools accept as sessionId. This is not a Figma cloud file session and does not contact Figma; fileKey is accepted and ignored.', { fileKey: FILE_KEY, description: SESSION_DESCRIPTION }, [], { sessionAssertion: false, openWorldHint: false }),
  tool('create_branch', 'Compatibility name that appears on the connected Figma MCP server but not in the public tools-and-prompts index. Futureox has no cloud branch or merge model, so the call returns unsupported_remote_capability and creates nothing. Save a copy of the design and open it with open_document. Unknown arguments are accepted because the connected schema is not published.', { fileKey: FILE_KEY }, [], { additionalProperties: true }),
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
    detail: 'Connected Figma server only; the public tools-and-prompts index does not list it. The connected credit_usage schema is validated: action is request or status, reportType is credit_usage, dates are UTC calendar days, sendEmail is a boolean, and reportId is a UUID. A valid call returns unsupported_remote_capability. No report is created, no email is sent, and no report id is issued.',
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

function reportArgumentsProblem(args) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => !Object.hasOwn(REPORT_PROPERTIES, key))
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  if (args.action === undefined) return 'action is required'
  if (args.reportType === undefined) return 'reportType is required'
  if (typeof args.action !== 'string' || !REPORT_PROPERTIES.action.enum.includes(args.action)) return 'action must be one of request, status'
  if (args.reportType !== REPORT_PROPERTIES.reportType.const) return 'reportType must be credit_usage'
  if (args.startDate !== undefined && (typeof args.startDate !== 'string' || !REPORT_DATE.test(args.startDate))) return 'startDate has an invalid format'
  if (args.endDate !== undefined && (typeof args.endDate !== 'string' || !REPORT_DATE.test(args.endDate))) return 'endDate has an invalid format'
  if (args.sendEmail !== undefined && typeof args.sendEmail !== 'boolean') return 'sendEmail must be a boolean'
  if (args.reportId !== undefined && (typeof args.reportId !== 'string' || !REPORT_ID.test(args.reportId))) return 'reportId has an invalid format'
  return null
}

/** Resolve one compatibility name. Unsupported names answer with a typed error
 * before any Design API read, so a client never mistakes an empty or invented
 * result for a real Weave, model, report, or branch outcome. */
export async function callCompatibilityTool({ name, args = {}, sessionId, call }) {
  if (!isCompatibilityTool(name)) return failure(name, 'unknown_tool', `Unknown Figma-shaped tool ${name}`)
  if (name === 'create_session') return createSession(args, sessionId, call)
  if (name === 'weave_request_report') {
    const problem = reportArgumentsProblem(args)
    if (problem) return failure(name, 'invalid_params', problem)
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