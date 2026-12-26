import test from 'node:test'
import { OperationBackend } from '../src/operation-backend.mjs'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { DesignMcpServer, PROTOCOL_VERSION } from '../src/server.mjs'
import { startLoopbackFigmaMcp } from '../src/figma-http.mjs'
import { FIGMA_MCP_GAPS, FIGMA_MCP_TOOLS, FigmaFacade } from '../src/figma-facade.mjs'
import {
  FIGMA_COMPATIBILITY_TOOLS, FIGMA_COMPATIBILITY_WRITE_TOOLS, FIGMA_WEAVE_TOOL_NAMES,
  UNSUPPORTED_REMOTE_CAPABILITY, isCompatibilityTool,
} from '../src/figma-weave-tools.mjs'
import { FIGMA_DESKTOP_TOOL_NAMES, FIGMA_DESKTOP_WRITE_TOOLS } from '../src/figma-desktop-tools.mjs'
import { REMOTE_FIGMA_TOOLS } from '../src/figma-remote-tools.mjs'
import { fileKeyForDocument } from '../src/figma-ids.mjs'

const OPEN_FILE_KEY = fileKeyForDocument('doc-1')
const OTHER_FILE_KEY = 'B'.repeat(22)
const SESSION_DESCRIPTION = 'Inspect the homepage'
const SESSION_UUID = '11111111-1111-4111-8111-111111111111'

const READ_DESKTOP_TOOL_NAMES = FIGMA_DESKTOP_TOOL_NAMES.filter(name => !FIGMA_DESKTOP_WRITE_TOOLS.has(name))

const REMOTE_READ_NAMES = REMOTE_FIGMA_TOOLS.filter(entry => entry.annotations.readOnlyHint).map(entry => entry.name)
const REMOTE_ALL_NAMES = REMOTE_FIGMA_TOOLS.map(entry => entry.name)
const COMPATIBILITY_NAMES = [
  'weave_list_tools', 'weave_get_tool_inputs', 'weave_upload_asset', 'weave_run_tool',
  'weave_get_tool_run_output', 'weave_cancel_tool_run', 'weave_find_model', 'weave_run_model',
  'weave_get_model_run_output', 'weave_request_report', 'create_session', 'create_branch',
]
const READ_COMPATIBILITY_NAMES = FIGMA_COMPATIBILITY_TOOLS
  .filter(entry => entry.annotations.readOnlyHint)
  .map(entry => entry.name)
const READ_METHODS = ['document.get', 'selection.get', 'variable.list', 'style.list']
const WRITE_METHODS = [...READ_METHODS, 'batch.apply', 'workspace.open']

function facade({ methods = READ_METHODS, scope = 'read', localSessionId } = {}) {
  const calls = []
  const execute = async request => {
    calls.push(request)
    return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4, result: { ids: [] } }
  }
  return {
    calls,
    api: new FigmaFacade({
      execute, scope, methods: methods.map(name => ({ name, description: name, inputSchema: { type: 'object' } })),
      target: { documentId: 'doc-1', session: 3 }, localSessionId,
    }),
  }
}

const compatibleArgs = {
  weave_get_tool_inputs: { recipeId: 'recipe-1' },
  weave_upload_asset: { recipeId: 'recipe-1' },
  weave_run_tool: { recipeId: 'recipe-1' },
  weave_get_tool_run_output: { recipeId: 'recipe-1' },
  weave_cancel_tool_run: { recipeId: 'recipe-1' },
  weave_find_model: { query: 'local model' },
  weave_run_model: { id: 'model-1', input: { prompt: 'hello' } },
  weave_get_model_run_output: { predictionIds: ['prediction-1'] },
  weave_request_report: { action: 'request', reportType: 'credit_usage' },
}

const byName = name => FIGMA_COMPATIBILITY_TOOLS.find(entry => entry.name === name)

test('the compatibility catalog keeps its documented order and stays separate from the base facade list', () => {
  assert.deepEqual(FIGMA_COMPATIBILITY_TOOLS.map(entry => entry.name), COMPATIBILITY_NAMES)
  assert.deepEqual(FIGMA_WEAVE_TOOL_NAMES, COMPATIBILITY_NAMES.slice(0, 9))
  assert.equal(FIGMA_MCP_TOOLS.length, 8)
  for (const name of COMPATIBILITY_NAMES) assert.equal(isCompatibilityTool(name), true, name)
  assert.equal(isCompatibilityTool('get_metadata'), false)
  assert.equal(isCompatibilityTool('weave_unknown'), false)
  // Only pure read/list/get compatibility tools carry readOnlyHint: true;
  // state-mutating / execution tools MUST carry readOnlyHint: false (#2760).
  const expectedWrite = [
    'weave_upload_asset', 'weave_run_tool', 'weave_cancel_tool_run',
    'weave_run_model', 'weave_request_report', 'create_branch',
  ]
  assert.deepEqual([...FIGMA_COMPATIBILITY_WRITE_TOOLS], expectedWrite)
  for (const entry of FIGMA_COMPATIBILITY_TOOLS) {
    const shouldBeReadOnly = !expectedWrite.includes(entry.name)
    assert.equal(entry.annotations.readOnlyHint, shouldBeReadOnly, entry.name)
  }
  assert.equal(byName('create_session').annotations.openWorldHint, false)
  assert.equal(byName('create_branch').annotations.openWorldHint, false)
  for (const name of COMPATIBILITY_NAMES.filter(name => name !== 'create_session' && name !== 'create_branch'))
    assert.equal(byName(name).annotations.openWorldHint, name !== 'weave_find_model', name)
})

test('weave schemas follow the public parameter list without inventing fileKey', () => {
  const required = {
    weave_get_tool_inputs: ['recipeId'], weave_run_tool: ['recipeId'], weave_get_tool_run_output: ['recipeId'],
    weave_cancel_tool_run: ['recipeId'], weave_find_model: ['query'], weave_run_model: ['id', 'input'],
    weave_get_model_run_output: ['predictionIds'], weave_list_tools: [], weave_upload_asset: ['recipeId'],
  }
  for (const [name, fields] of Object.entries(required)) assert.deepEqual(byName(name).inputSchema.required, fields, name)
  assert.deepEqual(Object.keys(byName('weave_list_tools').inputSchema.properties).sort(), ['search', 'sessionId'])
  assert.deepEqual(Object.keys(byName('weave_upload_asset').inputSchema.properties), ['recipeId', 'sessionId'])
  const run = byName('weave_run_tool').inputSchema
  assert.deepEqual(Object.keys(run.properties).sort(), ['acknowledgedCost', 'inputs', 'numberOfRuns', 'recipeId', 'sessionId', 'version'])
  assert.equal(run.additionalProperties, false)
  assert.equal(run.properties.recipeId.type, 'string')
  assert.equal(run.properties.recipeId.minLength, undefined)
  assert.equal(run.properties.recipeId.maxLength, undefined)
  assert.equal(run.properties.version.type, 'integer')
  assert.equal(run.properties.version.minimum, Number.MIN_SAFE_INTEGER)
  assert.equal(run.properties.version.maximum, Number.MAX_SAFE_INTEGER)
  assert.equal(run.properties.version.minLength, undefined)
  assert.equal(run.properties.numberOfRuns.type, 'integer')
  assert.equal(run.properties.numberOfRuns.minimum, 1)
  assert.equal(run.properties.numberOfRuns.maximum, 10)
  assert.equal(run.properties.numberOfRuns.default, 1)
  assert.equal(run.properties.acknowledgedCost.type, 'number')
  assert.equal(run.properties.inputs.type, 'array')
  assert.deepEqual(run.properties.inputs.default, [])
  assert.equal(run.properties.inputs.maxItems, undefined)
  assert.equal(run.properties.inputs.items.additionalProperties, false)
  assert.deepEqual(run.properties.inputs.items.required, ['nodeId'])
  assert.equal(run.properties.inputs.items.properties.nodeId.type, 'string')
  assert.equal(run.properties.inputs.items.properties.nodeId.minLength, undefined)
  assert.equal(run.properties.inputs.items.properties.value.type, undefined)
  assert.equal(byName('weave_get_tool_inputs').inputSchema.properties.version.pattern, undefined)
  assert.doesNotMatch(byName('weave_get_tool_inputs').inputSchema.properties.version.description, /40-character/)
  assert.deepEqual(Object.keys(byName('create_session').inputSchema.properties), ['fileKey', 'description'])
  assert.deepEqual(byName('create_session').inputSchema.required, ['fileKey', 'description'])
  assert.equal(byName('create_session').inputSchema.additionalProperties, false)
  assert.equal(byName('create_session').inputSchema.properties.fileKey.pattern, '^[0-9a-zA-Z]{22,128}$')
  assert.equal(byName('create_session').inputSchema.properties.fileKey.minLength, 22)
  assert.equal(byName('create_session').inputSchema.properties.fileKey.maxLength, 128)
  assert.equal(byName('create_session').inputSchema.properties.description.maxLength, 2000)
  assert.equal(byName('create_session').inputSchema.properties.description.minLength, 1)
  assert.equal(byName('create_session').inputSchema.properties.sessionId, undefined)
  for (const name of FIGMA_WEAVE_TOOL_NAMES) {
    assert.equal(byName(name).inputSchema.properties.fileKey, undefined, name)
    assert.equal(byName(name).inputSchema.additionalProperties, !['weave_list_tools', 'weave_get_tool_inputs', 'weave_run_tool', 'weave_cancel_tool_run', 'weave_find_model', 'weave_get_model_run_output'].includes(name), name)
  }
  assert.deepEqual(byName('create_branch').inputSchema.required, ['fileKey', 'branchName'])
  assert.deepEqual(Object.keys(byName('create_branch').inputSchema.properties).sort(), ['branchName', 'fileKey', 'sessionId'])
  assert.equal(byName('create_branch').inputSchema.properties.fileKey.pattern, '^[0-9a-zA-Z]{22,128}$')
  assert.equal(byName('create_branch').inputSchema.properties.branchName.minLength, 1)
  assert.equal(byName('create_branch').inputSchema.properties.sessionId.format, 'uuid')
  assert.match(byName('create_branch').inputSchema.properties.sessionId.pattern, /ffffffff-ffff-ffff-ffff-ffffffffffff/)
  // The report and branch tools validate their connected argument shapes.
  // create_branch now uses the connected argument list and rejects unknown fields.
  assert.equal(byName('weave_request_report').inputSchema.additionalProperties, false)
  assert.equal(byName('create_branch').inputSchema.additionalProperties, false)
  assert.match(byName('weave_request_report').description, /not in the public tools-and-prompts index/)
  assert.match(byName('create_branch').description, /not in the public tools-and-prompts index/)
  assert.match(byName('weave_upload_asset').description, /recipeId/)
})

test('every read-only session lists only read-only compatibility names while write lists all', () => {
  const { api } = facade()
  assert.deepEqual(api.listTools().map(tool => tool.name), [
    'get_metadata', 'get_selection', 'get_design_context', 'get_screenshot', 'get_variable_defs', 'download_assets',
    ...READ_DESKTOP_TOOL_NAMES, ...READ_COMPATIBILITY_NAMES, ...REMOTE_READ_NAMES,
  ])
  assert.ok(api.listTools().every(entry => entry.annotations.readOnlyHint === true))
  const write = facade({ methods: WRITE_METHODS, scope: 'write' }).api
  assert.deepEqual(write.listTools().map(tool => tool.name), [
    'get_metadata', 'get_selection', 'get_design_context', 'get_screenshot', 'get_variable_defs', 'download_assets',
    'use_figma', 'open_document', ...FIGMA_DESKTOP_TOOL_NAMES, ...COMPATIBILITY_NAMES, ...REMOTE_ALL_NAMES,
  ])
})

test('weave names return the documented typed error and never call the Design API', async () => {
  const { api, calls } = facade()
  for (const name of [...FIGMA_WEAVE_TOOL_NAMES, 'weave_request_report']) {
    const args = compatibleArgs[name] ?? {}
    const response = await api.callTool(name, args)
    assert.equal(response.ok, false, name)
    assert.equal(response.method, name)
    assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY, name)
    assert.match(response.error.message, new RegExp(`^${name} was not executed\\.`))
    assert.match(response.error.message, /local-first/)
    assert.equal(response.error.details.docs, 'docs/FIGMA_MCP_FACADE.md#weave-sessions-and-branches')
    assert.equal(typeof response.error.details.capability, 'string')
    assert.equal('result' in response, false, name)
  }
  const missingRecipe = await api.callTool('weave_run_tool', {})
  assert.equal(missingRecipe.error.code, 'invalid_params')
  assert.match(missingRecipe.error.message, /recipeId is required/)
  assert.equal('result' in missingRecipe, false)
  assert.deepEqual(calls, [])
})

test('weave arguments other than weave_run_tool validate required fields while allowing extra advertised properties', async () => {
  const { api, calls } = facade()
  const uploadMissing = await api.callTool('weave_upload_asset', {})
  assert.equal(uploadMissing.error.code, 'invalid_params')
  assert.match(uploadMissing.error.message, /recipeId is required/)
  const uploadWithRecipe = await api.callTool('weave_upload_asset', { recipeId: 'recipe-1', fileName: 'ref.png' })
  assert.equal(uploadWithRecipe.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.match(uploadWithRecipe.error.message, /svg\.import/)
  assert.equal('result' in uploadWithRecipe, false)
  const runModel = await api.callTool('weave_run_model', { id: 'model-1', input: { prompt: 'hello' } })
  assert.match(runModel.error.message, /use_figma/)
  assert.deepEqual(calls, [])
})

test('weave_run_tool accepts the connected argument shape and does not run it', async () => {
  const { api, calls } = facade({ localSessionId: 'desktop-grant-1' })
  const official = {
    recipeId: 'recipe-1',
    version: 4,
    inputs: [
      { nodeId: 'node-1', value: { id: 'asset-1', url: 'https://example.com/a.png' } },
      { nodeId: 'node-2' },
    ],
    numberOfRuns: 3,
    acknowledgedCost: -1,
  }
  const accepted = await api.callTool('weave_run_tool', official)
  assert.equal(accepted.ok, false)
  assert.equal(accepted.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(accepted.error.details.capability, 'figma.weave.recipes')
  assert.match(accepted.error.message, /^weave_run_tool was not executed\./)
  assert.match(accepted.error.message, /Nothing was queued/)
  assert.equal('result' in accepted, false)
  assert.equal(JSON.stringify(accepted).includes('runIds'), false)
  assert.equal(JSON.stringify(accepted).includes('cost_confirmation_required'), false)
  const shapes = [
    { recipeId: 'recipe-1' },
    { recipeId: '' },
    { recipeId: 'r'.repeat(300) },
    { recipeId: 'recipe-1', inputs: Array.from({ length: 101 }, (_, index) => ({ nodeId: `n${index}` })) },
    { recipeId: 'recipe-1', inputs: [{ nodeId: 'node-1', value: null }, { nodeId: 'node-2', value: ['a', 1] }, { nodeId: 'node-3', value: false }] },
    { recipeId: 'recipe-1', acknowledgedCost: 1.5, numberOfRuns: 10, version: Number.MAX_SAFE_INTEGER },
    { recipeId: 'recipe-1', version: Number.MIN_SAFE_INTEGER, sessionId: 'desktop-grant-1' },
  ]
  for (const args of shapes) {
    const response = await api.callTool('weave_run_tool', args)
    assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY, JSON.stringify(args))
    assert.equal('result' in response, false)
  }
  const rejected = [
    [{ recipeId: 'recipe-1', version: 'a'.repeat(40) }, /version must be an integer/],
    [{ recipeId: 'recipe-1', numberOfRuns: 100 }, /numberOfRuns must be at most 10/],
    [{ recipeId: 'recipe-1', numberOfRuns: 0 }, /numberOfRuns must be at least 1/],
    [{ recipeId: 'recipe-1', numberOfRuns: 1.5 }, /numberOfRuns must be an integer/],
    [{ recipeId: 'recipe-1', acknowledgedCost: { credits: 12 } }, /acknowledgedCost must be a finite number/],
    [{ recipeId: 'recipe-1', unknownField: true }, /Unknown arguments: unknownField/],
    [{ recipeId: 'recipe-1', inputs: [{ nodeId: 'node-1', value: 'x', extra: true }] }, /inputs\[0\] does not accept extra/],
    [{}, /recipeId is required/],
    [{ recipeId: 12 }, /recipeId must be a string/],
    [{ recipeId: 'recipe-1', inputs: { nodeId: 'node-1' } }, /inputs must be an array/],
    [{ recipeId: 'recipe-1', inputs: [null] }, /inputs\[0\] must be an object/],
    [{ recipeId: 'recipe-1', inputs: [{}] }, /inputs\[0\]\.nodeId is required/],
    ['nope', /Tool arguments must be an object/],
  ]
  for (const [args, pattern] of rejected) {
    const response = await api.callTool('weave_run_tool', args)
    assert.equal(response.error.code, 'invalid_params', JSON.stringify(args))
    assert.match(response.error.message, pattern)
    assert.equal('result' in response, false)
  }
  const wrongSession = await api.callTool('weave_run_tool', { recipeId: 'recipe-1', sessionId: 'other-session' })
  assert.equal(wrongSession.error.code, 'invalid_local_session')
  assert.deepEqual(calls, [])
})

test('create_session issues the active local session that the facade accepts as sessionId', async () => {
  const { api, calls } = facade({
    localSessionId: 'desktop-grant-1',
    methods: [...READ_METHODS, 'page.list'],
  })
  const created = await api.callTool('create_session', { fileKey: OPEN_FILE_KEY, description: SESSION_DESCRIPTION })
  assert.equal(created.ok, true)
  assert.equal(created.method, 'create_session')
  assert.equal(created.result.sessionId, 'desktop-grant-1')
  assert.equal(created.result.fileKey, OPEN_FILE_KEY)
  assert.equal(created.result.documentId, 'doc-1')
  assert.equal(created.result.revision, 4)
  assert.equal(created.result.fileKeyIgnored, undefined)
  assert.equal(created.result.description, SESSION_DESCRIPTION)
  assert.match(created.result.note, /not a Figma cloud file session/)
  assert.match(created.result.note, /does not change authentication/)
  assert.deepEqual(calls.map(call => call.method), ['document.get'])
  const metadata = await api.callTool('get_metadata', { fileKey: created.result.fileKey, sessionId: created.result.sessionId })
  assert.equal(metadata.ok, true)
  assert.equal(metadata.result.fileKey, OPEN_FILE_KEY)
  const accepted = await api.callTool('get_selection', { sessionId: created.result.sessionId })
  assert.equal(accepted.ok, true)
  const rejected = await api.callTool('get_selection', { sessionId: 'another-session' })
  assert.equal(rejected.error.code, 'invalid_local_session')
  const mismatch = await api.callTool('create_session', { fileKey: OTHER_FILE_KEY, description: SESSION_DESCRIPTION })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.error.code, 'file_key_mismatch')
  assert.equal(mismatch.error.details.fileKey, OPEN_FILE_KEY)
  const blocked = await api.callTool('get_metadata', { fileKey: OTHER_FILE_KEY, sessionId: created.result.sessionId })
  assert.equal(blocked.error.code, 'file_key_mismatch')
  assert.equal(blocked.error.details.fileKey, OPEN_FILE_KEY)
})

test('create_session validates its arguments and reports a transport without a session', async () => {
  const { api, calls } = facade({ localSessionId: 'desktop-grant-1' })
  const asserted = await api.callTool('create_session', { sessionId: 'desktop-grant-1' })
  assert.equal(asserted.error.code, 'invalid_params')
  assert.match(asserted.error.message, /does not accept a sessionId assertion/)
  const unknown = await api.callTool('create_session', { fileName: 'Board' })
  assert.equal(unknown.error.code, 'invalid_params')
  const short = await api.callTool('create_session', { fileKey: 'figma-file-key', description: SESSION_DESCRIPTION })
  assert.equal(short.error.code, 'invalid_params')
  assert.match(short.error.message, /at least 22/)
  const shaped = await api.callTool('create_session', { fileKey: `${'A'.repeat(21)}-`, description: SESSION_DESCRIPTION })
  assert.equal(shaped.error.code, 'invalid_params')
  assert.match(shaped.error.message, /fileKey must match/)
  const empty = await api.callTool('create_session', { fileKey: OPEN_FILE_KEY, description: '' })
  assert.equal(empty.error.code, 'invalid_params')
  assert.match(empty.error.message, /1 to 2000/)
  const missingDescription = await api.callTool('create_session', { fileKey: OPEN_FILE_KEY })
  assert.equal(missingDescription.error.code, 'invalid_params')
  assert.match(missingDescription.error.message, /description is required/)
  const huge = await api.callTool('create_session', { description: 'x'.repeat(2001) })
  assert.equal(huge.error.code, 'invalid_params')
  const typed = await api.callTool('create_session', { description: 12 })
  assert.equal(typed.error.code, 'invalid_params')
  assert.deepEqual(calls, [])
  const unbound = await facade().api.callTool('create_session', { fileKey: OPEN_FILE_KEY, description: SESSION_DESCRIPTION })
  assert.equal(unbound.ok, false)
  assert.equal(unbound.error.code, 'session_unavailable')
  assert.match(unbound.error.message, /Omit sessionId/)
  const omitted = await facade({ localSessionId: 'desktop-grant-1' }).api.callTool('create_session', {})
  assert.equal(omitted.error.code, 'invalid_params')
  assert.match(omitted.error.message, /fileKey is required/)
})

test('create_branch validates the connected arguments and creates nothing', async () => {
  const { api, calls } = facade({ methods: WRITE_METHODS, scope: 'write' })
  const response = await api.callTool('create_branch', { fileKey: OTHER_FILE_KEY, branchName: 'experiment' })
  assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.match(response.error.message, /no branch file or URL was created/)
  assert.match(response.error.message, /open_document/)
  assert.match(response.error.message, /not create_new_file/)
  assert.doesNotMatch(response.error.message, /Weave/)
  assert.equal(response.error.details.capability, 'figma.branch')
  const wrongField = await api.callTool('create_branch', { fileKey: OTHER_FILE_KEY, name: 'experiment' })
  assert.equal(wrongField.error.code, 'invalid_params')
  const blank = await api.callTool('create_branch', { fileKey: OTHER_FILE_KEY, branchName: ' \t' })
  assert.equal(blank.error.code, 'invalid_params')
  assert.match(blank.error.message, /non-whitespace/)
  const missing = await api.callTool('create_branch', { fileKey: OTHER_FILE_KEY })
  assert.equal(missing.error.code, 'invalid_params')
  assert.match(missing.error.message, /branchName is required/)
  const badKey = await api.callTool('create_branch', { fileKey: 'figma-file-key', branchName: 'experiment' })
  assert.equal(badKey.error.code, 'invalid_params')
  const badSession = await api.callTool('create_branch', { fileKey: OTHER_FILE_KEY, branchName: 'experiment', sessionId: 'desktop-grant-1' })
  assert.equal(badSession.error.code, 'invalid_params')
  assert.match(badSession.error.message, /UUID returned by create_session/)
  assert.deepEqual(calls, [])
  const { api: uuidApi, calls: uuidCalls } = facade({ localSessionId: SESSION_UUID, methods: WRITE_METHODS, scope: 'write' })
  const withSession = await uuidApi.callTool('create_branch', { fileKey: OTHER_FILE_KEY, branchName: 'experiment', sessionId: SESSION_UUID })
  assert.equal(withSession.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  const otherSession = await uuidApi.callTool('create_branch', { fileKey: OTHER_FILE_KEY, branchName: 'experiment', sessionId: '22222222-2222-4222-8222-222222222222' })
  assert.equal(otherSession.error.code, 'invalid_local_session')
  assert.deepEqual(uuidCalls, [])
})

test('the gaps table records each compatibility boundary', () => {
  const gap = (id) => FIGMA_MCP_GAPS.find(entry => entry.id === id)
  assert.deepEqual(FIGMA_MCP_GAPS.filter(entry => ['weave_recipes', 'weave_models', 'weave_request_report', 'create_session', 'create_branch'].includes(entry.id)).map(entry => entry.id),
    ['weave_recipes', 'weave_models', 'weave_request_report', 'create_session', 'create_branch'])
  assert.match(gap('weave_recipes').tool, /weave_list_tools/)
  assert.equal(gap('weave_models').status, 'unsupported')
  assert.equal(gap('create_session').status, 'partial')
  assert.match(gap('create_branch').detail, /Connected Figma server only/)
})

test('tools/list over MCP advertises the names and tools/call returns isError with the typed code', async t => {
  const { api, calls } = facade({ localSessionId: 'stdio-grant-1', scope: 'write', methods: WRITE_METHODS })
  const input = new PassThrough(), output = new PassThrough()
  let bytes = ''
  const messages = []
  output.on('data', chunk => { bytes += chunk; let index; while ((index = bytes.indexOf('\n')) !== -1) { messages.push(JSON.parse(bytes.slice(0, index))); bytes = bytes.slice(index + 1) } })
  const server = new DesignMcpServer({ input, output, diagnostics: new PassThrough(), backend: api }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy() })
  const send = message => input.write(`${JSON.stringify(message)}\n`)
  const wait = async count => { const end = Date.now() + 1000; while (messages.length < count) { if (Date.now() > end) throw new Error(`expected ${count}`); await delay(2) }; return messages.at(-1) }
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'figma-client', version: '1' } } })
  await wait(1)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  const listedMessage = await wait(2)
  const listed = listedMessage.result.tools.map(tool => tool.name)
  for (const name of COMPATIBILITY_NAMES) assert.ok(listed.includes(name), name)
  const runSchema = listedMessage.result.tools.find(tool => tool.name === 'weave_run_tool').inputSchema
  assert.equal(runSchema.properties.version.type, 'integer')
  assert.deepEqual(runSchema.properties.inputs.items.required, ['nodeId'])
  assert.equal(runSchema.properties.inputs.items.properties.value.type, undefined)
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'weave_list_tools', arguments: {} } })
  const weave = await wait(3)
  assert.equal(weave.result.isError, true)
  assert.equal(weave.result.structuredContent.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'create_session', arguments: { fileKey: OPEN_FILE_KEY, description: SESSION_DESCRIPTION } } })
  const session = await wait(4)
  assert.equal(session.result.isError, false)
  assert.equal(session.result.structuredContent.result.sessionId, 'stdio-grant-1')
  assert.equal(session.result.structuredContent.result.fileKey, OPEN_FILE_KEY)
  assert.deepEqual(calls.map(call => call.method), ['document.get'])
})

test('the loopback HTTP entry lists the names and create_session returns its MCP session id', async t => {
  const { api, calls } = facade({ scope: 'write', methods: WRITE_METHODS })
  const token = 'ab'.repeat(16)
  const server = await startLoopbackFigmaMcp({ backend: api, token, host: '127.0.0.1', port: 0 })
  t.after(() => server.close())
  const authorization = `Bearer ${token}`
  const post = (body, headers = {}) => fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization, ...headers },
    body: JSON.stringify(body),
  })
  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'weave-client', version: '1' } } })
  assert.equal(init.status, 200)
  const mcpSessionId = init.headers.get('mcp-session-id')
  assert.ok(mcpSessionId)
  const headers = { 'mcp-session-id': mcpSessionId, 'mcp-protocol-version': (await init.json()).result.protocolVersion }
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, headers)).status, 202)
  const tools = (await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, headers)).json()).result.tools
  const listed = tools.map(tool => tool.name)
  for (const name of COMPATIBILITY_NAMES) assert.ok(listed.includes(name), name)
  const httpRun = tools.find(tool => tool.name === 'weave_run_tool')
  assert.equal(httpRun.inputSchema.properties.version.type, 'integer')
  assert.deepEqual(httpRun.inputSchema.properties.inputs.items.required, ['nodeId'])
  const weave = (await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'weave_list_tools', arguments: {} } }, headers)).json()).result
  assert.equal(weave.isError, true)
  assert.equal(weave.structuredContent.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  const session = (await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'create_session', arguments: { fileKey: OPEN_FILE_KEY, description: SESSION_DESCRIPTION } } }, headers)).json()).result
  assert.equal(session.isError, false)
  assert.equal(session.structuredContent.result.sessionId, mcpSessionId)
  assert.equal(session.structuredContent.result.fileKey, OPEN_FILE_KEY)
  const selection = (await (await post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_selection', arguments: { sessionId: mcpSessionId } } }, headers)).json()).result
  assert.equal(selection.isError, false)
  assert.deepEqual(calls.filter(call => call.method === 'document.get').length, 1)
})

test('weave_get_tool_inputs validates the connected call shape and does not resolve a recipe', async () => {
  const { api, calls } = facade({ localSessionId: 'desktop-grant-1' })
  const listed = api.listTools().find(entry => entry.name === 'weave_get_tool_inputs')
  assert.equal(listed.inputSchema.properties.version.type, 'integer')
  assert.equal(listed.inputSchema.additionalProperties, false)
  const accepted = [
    { recipeId: 'recipe-1', version: 3 },
    { recipeId: 'recipe-1' },
    { recipeId: 'recipe-1', version: 0 },
    { recipeId: 'recipe-1', version: -1 },
    { recipeId: 'recipe-1', version: Number.MAX_SAFE_INTEGER },
    { recipeId: 'a'.repeat(256), version: Number.MIN_SAFE_INTEGER },
    { recipeId: 'recipe-1', sessionId: 'desktop-grant-1' },
  ]
  for (const args of accepted) {
    const response = await api.callTool('weave_get_tool_inputs', args)
    assert.equal(response.ok, false)
    assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
    assert.equal(response.error.details.resolved, false)
    assert.equal(response.error.details.version, args.version === undefined ? null : args.version)
    assert.match(response.error.message, /not resolved/)
    assert.equal('result' in response, false)
  }
  const rejected = [
    [{}, /recipeId is required/],
    [{ version: 3 }, /recipeId is required/],
    [{ recipeId: '' }, /1 to 256/],
    [{ recipeId: 'a'.repeat(257) }, /at most 256/],
    [{ recipeId: 12 }, /recipeId must be a string/],
    [{ recipeId: 'recipe-1', version: '3' }, /version must be an integer/],
    [{ recipeId: 'recipe-1', version: 'latest' }, /version must be an integer/],
    [{ recipeId: 'recipe-1', version: 1.5 }, /version must be an integer/],
    [{ recipeId: 'recipe-1', version: null }, /version must be an integer/],
    [{ recipeId: 'recipe-1', fileKey: 'ignored' }, /Unknown arguments: fileKey/],
  ]
  for (const [args, pattern] of rejected) {
    const response = await api.callTool('weave_get_tool_inputs', args)
    assert.equal(response.error.code, 'invalid_params')
    assert.match(response.error.message, pattern)
    assert.equal(response.error.details, undefined)
  }
  const wrongSession = await api.callTool('weave_get_tool_inputs', { recipeId: 'recipe-1', sessionId: 'other-session' })
  assert.equal(wrongSession.error.code, 'invalid_local_session')
  const neighbor = await api.callTool('weave_list_tools', {})
  assert.equal(neighbor.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(neighbor.error.details.resolved, undefined)
  assert.deepEqual(calls, [])
})

test('the native design catalog does not gain a weave_get_tool_inputs alias', () => {
  const backend = new OperationBackend({
    capabilities: {
      version: 1,
      methods: [
        { name: 'document.get', description: 'Read the document', mutates: false, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
        { name: 'node.update', description: 'Update a node', mutates: true, inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
      ],
    },
    execute: async () => ({ ok: true }),
    scope: 'write',
  })
  const names = backend.listTools().map(tool => tool.name)
  assert.deepEqual(names, ['design_document_get', 'design_node_update'])
  assert.equal(names.includes('weave_get_tool_inputs'), false)
})

test('weave_list_tools accepts the connected search string and rejects every other field', async () => {
  const { api, calls } = facade({ localSessionId: 'local-1' })
  const valid = [
    {},
    { search: 'image generator' },
    { search: '' },
    { search: 'A'.repeat(513) },
    { sessionId: 'local-1', search: 'image generator' },
  ]
  for (const args of valid) {
    const response = await api.callTool('weave_list_tools', args)
    assert.equal(response.ok, false)
    assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
    assert.equal('result' in response, false)
    assert.doesNotMatch(response.error.message, /image generator/)
    assert.doesNotMatch(response.error.message, /creator/)
  }
  const rejected = [
    [{ search: 1 }, /search must be a string/],
    [{ search: null }, /search must be a string/],
    [{ extra: true }, /Unknown arguments: extra/],
    [{ search: 'image generator', fileKey: 'abc' }, /Unknown arguments: fileKey/],
    [[], /Tool arguments must be an object/],
    ['image generator', /Tool arguments must be an object/],
  ]
  for (const [args, pattern] of rejected) {
    const response = await api.callTool('weave_list_tools', args)
    assert.equal(response.error.code, 'invalid_params')
    assert.match(response.error.message, pattern)
    assert.equal('result' in response, false)
  }
  const wrongSession = await api.callTool('weave_list_tools', { sessionId: 'other', search: 1 })
  assert.equal(wrongSession.error.code, 'invalid_local_session')
  assert.deepEqual(calls, [])
})

test('weave_request_report validates the connected credit_usage schema and creates nothing', async () => {
  const { api, calls } = facade({ localSessionId: 'sess-1' })
  const invalid = [
    [{}, /action is required/],
    [[], /Tool arguments must be an object/],
    [{ extra: true }, /Unknown arguments: extra/],
    [{ action: 'request' }, /reportType is required/],
    [{ action: 'bill', reportType: 'credit_usage' }, /action must be one of request, status/],
    [{ action: 'request', reportType: 'usage' }, /reportType must be credit_usage/],
    [{ action: 'request', reportType: 'credit_usage', startDate: '2023-02-29' }, /startDate has an invalid format/],
    [{ action: 'request', reportType: 'credit_usage', startDate: '1900-02-29' }, /startDate has an invalid format/],
    [{ action: 'request', reportType: 'credit_usage', endDate: '2024-04-31' }, /endDate has an invalid format/],
    [{ action: 'request', reportType: 'credit_usage', sendEmail: 'yes' }, /sendEmail must be a boolean/],
    [{ action: 'status', reportType: 'credit_usage', reportId: 'not-a-uuid' }, /reportId has an invalid format/],
    [{ action: 'status', reportType: 'credit_usage', reportId: '11111111-1111-0111-8111-111111111111' }, /reportId has an invalid format/],
    [{ action: 'status', reportType: 'credit_usage', reportId: '11111111-1111-4111-c111-111111111111' }, /reportId has an invalid format/],
  ]
  for (const [args, pattern] of invalid) {
    const response = await api.callTool('weave_request_report', args)
    assert.equal(response.error.code, 'invalid_params')
    assert.match(response.error.message, pattern)
    assert.equal('result' in response, false)
  }
  const requested = await api.callTool('weave_request_report', {
    action: 'request', reportType: 'credit_usage', startDate: '2000-02-29', endDate: '2024-11-30', sendEmail: true, sessionId: 'sess-1',
  })
  assert.equal(requested.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(requested.error.details.reportCreated, false)
  assert.equal(requested.error.details.emailSent, false)
  assert.match(requested.error.message, /no email was sent/)
  const status = await api.callTool('weave_request_report', {
    action: 'status', reportType: 'credit_usage', reportId: '00000000-0000-0000-0000-000000000000',
  })
  assert.equal(status.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.match(status.error.message, /No report was looked up/)
  assert.equal(status.error.details.reportCreated, false)
  const statusWithoutId = await api.callTool('weave_request_report', { action: 'status', reportType: 'credit_usage' })
  assert.equal(statusWithoutId.error.code, 'invalid_params')
  assert.match(statusWithoutId.error.message, /reportId is required/)
  const requestWithId = await api.callTool('weave_request_report', {
    action: 'request', reportType: 'credit_usage', reportId: '11111111-1111-4111-8111-111111111111',
  })
  assert.equal(requestWithId.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(requestWithId.error.details.reportCreated, false)
  const maxId = await api.callTool('weave_request_report', {
    action: 'status', reportType: 'credit_usage', reportId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
  })
  assert.equal(maxId.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  const wrongSession = await api.callTool('weave_request_report', { action: 'request', reportType: 'credit_usage', sessionId: 'other' })
  assert.equal(wrongSession.error.code, 'invalid_local_session')
  assert.deepEqual(calls, [])
})

test('weave_find_model checks the connected input and does not search', async () => {
  const { api, calls } = facade({ localSessionId: 'grant-1' })
  const missing = await api.callTool('weave_find_model', {})
  assert.equal(missing.error.code, 'invalid_params')
  assert.match(missing.error.message, /query is required/)
  const short = await api.callTool('weave_find_model', { query: 'ab' })
  assert.equal(short.error.code, 'invalid_params')
  assert.match(short.error.message, /at least 3/)
  const blank = await api.callTool('weave_find_model', { query: '' })
  assert.equal(blank.error.code, 'invalid_params')
  const typed = await api.callTool('weave_find_model', { query: 3 })
  assert.equal(typed.error.code, 'invalid_params')
  assert.match(typed.error.message, /must be a string/)
  const extra = await api.callTool('weave_find_model', { query: 'model', extra: true })
  assert.equal(extra.error.code, 'invalid_params')
  assert.match(extra.error.message, /Unknown arguments: extra/)
  const array = await api.callTool('weave_find_model', ['model'])
  assert.equal(array.error.code, 'invalid_params')
  const spaces = await api.callTool('weave_find_model', { query: '   ' })
  assert.equal(spaces.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  const valid = await api.callTool('weave_find_model', { query: 'model' })
  assert.equal(valid.ok, false)
  assert.equal(valid.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal('result' in valid, false)
  assert.match(valid.error.message, /no Weave model catalog/)
  assert.equal(valid.error.details.capability, 'figma.weave.models')
  const withSession = await api.callTool('weave_find_model', { query: 'model', sessionId: 'grant-1' })
  assert.equal(withSession.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  const badSession = await api.callTool('weave_find_model', { query: 'model', sessionId: 'other' })
  assert.equal(badSession.error.code, 'invalid_local_session')
  assert.deepEqual(calls, [])
})

test('weave_cancel_tool_run accepts the connected argument shape and cancels nothing', async () => {
  const cancel = byName('weave_cancel_tool_run')
  assert.equal(cancel.inputSchema.additionalProperties, false)
  assert.deepEqual(cancel.inputSchema.required, ['recipeId'])
  assert.deepEqual(Object.keys(cancel.inputSchema.properties), ['recipeId', 'runIds', 'sessionId'])
  assert.deepEqual(cancel.inputSchema.properties.recipeId, {
    type: 'string',
    description: 'The id of the Weave tool whose runs to cancel (from weave_list_tools). Futureox does not look up a catalog.',
  })
  assert.equal(cancel.inputSchema.properties.recipeId.minLength, undefined)
  assert.equal(cancel.inputSchema.properties.recipeId.maxLength, undefined)
  assert.deepEqual(cancel.inputSchema.properties.runIds, {
    type: 'array', minItems: 1, items: { type: 'string' },
    description: 'The run ids to cancel (from weave_run_tool). Omit to address every current run of that tool. Futureox cancels nothing.',
  })
  assert.equal(cancel.annotations.readOnlyHint, false)
  assert.match(cancel.description, /cancels nothing/)
  const longId = 'r'.repeat(257)
  const { api, calls } = facade({ localSessionId: 'local-session' })
  const accepted = [
    ['one run', { recipeId: 'recipe-1', runIds: ['run-1'] }],
    ['omit runs', { recipeId: 'recipe-1' }],
    ['empty recipe id', { recipeId: '' }],
    ['long recipe id', { recipeId: longId }],
    ['many runs', { recipeId: 'recipe-1', runIds: Array.from({ length: 101 }, (_, index) => `run-${index}`) }],
    ['long run id', { recipeId: 'recipe-1', runIds: [longId] }],
    ['local session', { recipeId: 'recipe-1', sessionId: 'local-session' }],
  ]
  for (const [label, args] of accepted) {
    const response = await api.callTool('weave_cancel_tool_run', args)
    assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY, label)
    assert.match(response.error.message, /cancels nothing|no Weave run to cancel/)
    assert.equal(response.error.details.capability, 'figma.weave.recipes', label)
    assert.equal('result' in response, false, label)
  }
  const rejected = [
    [{}, /recipeId is required/],
    [{ runIds: ['run-1'] }, /recipeId is required/],
    [{ recipeId: 1 }, /recipeId must be a string/],
    [{ recipeId: 'recipe-1', runIds: [] }, /at least 1 item/],
    [{ recipeId: 'recipe-1', runIds: 'run-1' }, /runIds must be an array/],
    [{ recipeId: 'recipe-1', runIds: [1] }, /runIds\[0\] must be a string/],
    [{ recipeId: 'recipe-1', note: 'later' }, /Unknown arguments: note/],
  ]
  for (const [args, pattern] of rejected) {
    const response = await api.callTool('weave_cancel_tool_run', args)
    assert.equal(response.error.code, 'invalid_params')
    assert.match(response.error.message, pattern)
    assert.equal(response.error.details, undefined)
  }
  const wrongSession = await api.callTool('weave_cancel_tool_run', { recipeId: 'recipe-1', sessionId: 'other' })
  assert.equal(wrongSession.error.code, 'invalid_local_session')
  assert.deepEqual(calls, [])
})

test('weave_get_model_run_output checks predictionIds and reports each id unknown', async () => {
  const { api, calls } = facade({ localSessionId: 'grant-1' })
  const design = new OperationBackend({
    capabilities: { version: 1, methods: [{ name: 'document.get', description: 'read', inputSchema: { type: 'object', additionalProperties: false }, mutates: false }] },
    execute: async () => { throw new Error('design catalog must not run this call') },
  })
  assert.equal(design.listTools().some(tool => tool.name === 'weave_get_model_run_output'), false)
  assert.ok(design.listTools().every(tool => tool.name.startsWith('design_')))

  const missing = await api.callTool('weave_get_model_run_output', {})
  assert.equal(missing.error.code, 'invalid_params')
  assert.match(missing.error.message, /predictionIds is required/)
  const empty = await api.callTool('weave_get_model_run_output', { predictionIds: [] })
  assert.equal(empty.error.code, 'invalid_params')
  assert.match(empty.error.message, /at least 1/)
  const typed = await api.callTool('weave_get_model_run_output', { predictionIds: [1] })
  assert.equal(typed.error.code, 'invalid_params')
  assert.match(typed.error.message, /predictionIds\[0\] must be a string/)
  const extra = await api.callTool('weave_get_model_run_output', { predictionIds: ['pred-1'], fileKey: 'not-a-weave-field' })
  assert.equal(extra.error.code, 'invalid_params')
  assert.match(extra.error.message, /Unknown arguments: fileKey/)
  const notObject = await api.callTool('weave_get_model_run_output', [])
  assert.equal(notObject.error.code, 'invalid_params')
  const wrongSession = await api.callTool('weave_get_model_run_output', { predictionIds: ['pred-1'], sessionId: 'other' })
  assert.equal(wrongSession.error.code, 'invalid_local_session')

  const official = await api.callTool('weave_get_model_run_output', { predictionIds: ['pred-1', ''] })
  assert.equal(official.ok, false)
  assert.equal(official.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal('result' in official, false)
  assert.match(official.error.message, /No output and no download URL were produced/)
  assert.equal(official.error.details.predictionCount, 2)
  assert.deepEqual(official.error.details.predictions, [
    { predictionId: 'pred-1', status: 'unknown', output: null },
    { predictionId: '', status: 'unknown', output: null },
  ])
  assert.equal(JSON.stringify(official).includes('http'), false)
  const longId = 'p'.repeat(300)
  const long = await api.callTool('weave_get_model_run_output', { predictionIds: [longId] })
  assert.equal(long.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(long.error.details.predictions[0].predictionId, longId)
  assert.equal(long.error.details.predictions[0].status, 'unknown')
  const many = Array.from({ length: 101 }, (_, index) => `id-${index}`)
  const listed = await api.callTool('weave_get_model_run_output', { predictionIds: many })
  assert.equal(listed.error.details.predictions.length, 101)
  assert.equal(listed.error.details.predictions[100].status, 'unknown')
  assert.equal(listed.error.details.predictionsOmitted, undefined)
  const bulky = Array.from({ length: 400 }, () => 'x'.repeat(100))
  const omitted = await api.callTool('weave_get_model_run_output', { predictionIds: bulky })
  assert.equal(omitted.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(omitted.error.details.predictionCount, 400)
  assert.equal(omitted.error.details.predictionsOmitted, true)
  assert.equal(omitted.error.details.predictions, undefined)
  assert.equal(omitted.error.details.status, 'unknown')
  assert.equal(omitted.error.details.output, null)
  assert.ok(Buffer.byteLength(JSON.stringify(omitted)) < 4096)
  const withSession = await api.callTool('weave_get_model_run_output', { predictionIds: ['pred-1'], sessionId: 'grant-1' })
  assert.equal(withSession.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(withSession.error.details.predictions[0].predictionId, 'pred-1')
  assert.deepEqual(calls, [])
})
