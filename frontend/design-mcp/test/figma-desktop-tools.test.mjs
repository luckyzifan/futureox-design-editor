import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createCodeConnectHost } from '../../design-desktop/src/code-connect-host.mjs'
import { FIGMA_EXTENSION_TOOLS, FigmaFacade, fileKeyForDocument, spokenNodeId } from '../src/figma-facade.mjs'
import {
  FIGMA_DESKTOP_TOOL_NAMES, FIGMA_DESKTOP_TOOL_SPECS, FIGMA_DESKTOP_WRITE_TOOLS, isFigmaCloudNodeId,
} from '../src/figma-desktop-tools.mjs'

const METHODS = [
  'document.get', 'node.get', 'node.find', 'selection.get', 'component.list',
  'animation.list', 'animation.get', 'prototype.get', 'batch.apply', 'workspace.open',
]
const READ_DESKTOP = FIGMA_DESKTOP_TOOL_NAMES.filter(name => !FIGMA_DESKTOP_WRITE_TOOLS.has(name))

function facade(handlers, { scope = 'write', methods = METHODS, localSessionId, strictFigmaTools } = {}) {
  const calls = []
  let revision = 4
  const execute = async request => {
    calls.push(request)
    const handler = handlers[request.method] ?? (request.method === 'document.get' ? () => ({}) : undefined)
    if (!handler) return { ok: false, method: request.method, documentId: 'doc-1', session: 3, revision, error: { code: 'missing', message: request.method } }
    const result = await handler(request)
    return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: result?.revision ?? revision, result }
  }
  return {
    calls,
    setRevision: value => { revision = value },
    api: new FigmaFacade({
      execute, scope, strictFigmaTools, localSessionId,
      methods: methods.map(name => ({ name, description: name, inputSchema: { type: 'object' }, mutates: name === 'batch.apply' || name === 'workspace.open' })),
      target: { documentId: 'doc-1', session: 3 },
    }),
  }
}

const ok = response => { assert.equal(response.ok, true, JSON.stringify(response.error)); return response }
const component = (id, name = `Component ${id}`) => ({ id, name, component: { variants: {}, properties: {} } })
const instance = (id, componentId) => ({ id, name: `Instance ${id}`, instance: { componentId } })

test('desktop/Dev Mode names are advertised in read and write catalogs', () => {
  assert.deepEqual(FIGMA_DESKTOP_TOOL_NAMES, [
    'get_code_connect_map', 'get_code_connect_suggestions', 'get_figjam', 'get_motion_context',
    'get_shader', 'list_shaders', 'add_code_connect_map', 'send_code_connect_mappings',
  ])
  assert.equal(FIGMA_DESKTOP_TOOL_SPECS.length, 8)
  const read = facade({}, { scope: 'read' }).api.listTools()
  assert.deepEqual(read.map(tool => tool.name).filter(name => FIGMA_DESKTOP_TOOL_NAMES.includes(name)), READ_DESKTOP)
  for (const name of FIGMA_DESKTOP_WRITE_TOOLS) assert.equal(read.some(tool => tool.name === name), false, name)
  const write = facade({}).api.listTools()
  for (const name of FIGMA_DESKTOP_TOOL_NAMES) assert.ok(write.some(tool => tool.name === name), name)
  assert.equal(read.find(tool => tool.name === 'get_motion_context').annotations.readOnlyHint, true)
  assert.equal(write.find(tool => tool.name === 'add_code_connect_map').annotations.readOnlyHint, false)
  assert.equal(write.find(tool => tool.name === 'send_code_connect_mappings').annotations.readOnlyHint, false)
  for (const spec of FIGMA_DESKTOP_TOOL_SPECS) {
    for (const key of spec.required) {
      assert.ok(spec.properties[key], `${spec.name} requires undeclared property ${key}`)
    }
  }
})

test('extension tools stay listed and labeled by default, and only tools/list changes in strict mode', async () => {
  const handlers = { 'selection.get': () => ({ pageId: 'page-1', ids: [] }) }
  const standard = facade(handlers)
  for (const name of FIGMA_EXTENSION_TOOLS) {
    const entry = standard.api.listTools().find(tool => tool.name === name)
    assert.ok(entry, name)
    assert.match(entry.description, /^\[Futureox extension\]/, name)
    assert.match(entry.description, /FUTUREOX_FIGMA_STRICT_TOOLS/, name)
  }
  const strict = facade(handlers, { strictFigmaTools: true })
  for (const name of FIGMA_EXTENSION_TOOLS) assert.equal(strict.api.listTools().some(tool => tool.name === name), false, name)
  assert.deepEqual(ok(await strict.api.callTool('get_selection', {}, {})).result.ids, [])
  const previous = process.env.FUTUREOX_FIGMA_STRICT_TOOLS
  process.env.FUTUREOX_FIGMA_STRICT_TOOLS = '1'
  try {
    const viaEnvironment = facade(handlers).api.listTools().map(tool => tool.name)
    for (const name of FIGMA_EXTENSION_TOOLS) assert.equal(viaEnvironment.includes(name), false, name)
  } finally {
    if (previous === undefined) delete process.env.FUTUREOX_FIGMA_STRICT_TOOLS
    else process.env.FUTUREOX_FIGMA_STRICT_TOOLS = previous
  }
})

test('get_motion_context reads authored local clips and emits keyframes plus CSS', async () => {
  const clip = {
    id: 'clip-1', name: 'Card motion', pageId: 'page-1', durationMs: 1000, delayMs: 100, repeat: 'loop',
    tracks: [
      { nodeId: 'node-1', keyframes: [
        { timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0], opacity: 1 } },
        { timeMs: 1000, easing: { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }, value: { transform: [1, 0, 0, 1, 40, 0], opacity: 0.5 } },
      ] },
      { nodeId: 'child-1', keyframes: [
        { timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0] } },
      ] },
      { nodeId: 'elsewhere', keyframes: [
        { timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0] } },
      ] },
    ],
  }
  const { api, calls } = facade({
    'node.get': () => ({ node: { id: 'node-1' } }),
    'node.find': () => ({ nodes: [{ id: 'node-1' }, { id: 'child-1' }], nextCursor: null }),
    'animation.list': () => ({ clips: [{ id: 'clip-1', name: 'Card motion', pageId: 'page-1', durationMs: 1000, delayMs: 100, repeat: 'loop', trackCount: 3 }] }),
    'animation.get': () => clip,
    'prototype.get': () => ({
      startNode: 'node-1',
      interactions: { 'node-1': [{ trigger: 'click', actions: [{ kind: 'navigate', target: 'page-2' }] }], elsewhere: [{ trigger: 'click' }] },
    }),
  })
  const direct = ok(await api.callTool('get_motion_context', { nodeId: 'node-1', fileKey: 'figma-file' }, {}))
  assert.equal(direct.result.format, 'futureox.figma-motion.v1')
  assert.equal(direct.result.recursive, false)
  assert.deepEqual(direct.result.clips.map(entry => entry.id), ['clip-1'])
  assert.deepEqual(direct.result.clips[0].tracks.map(track => track.nodeId), ['node-1'])
  assert.equal(direct.result.clips[0].tracks[0].keyframes.length, 2)
  assert.match(direct.result.css, /@keyframes futureox-clip-1-node-1/)
  assert.match(direct.result.css, /transform: matrix\(1, 0, 0, 1, 40, 0\)/)
  assert.match(direct.result.css, /animation: futureox-clip-1-node-1 1000ms 100ms infinite both/)
  assert.match(direct.result.modelText, /1 clip\(s\), 1 track\(s\)/)
  assert.deepEqual(Object.keys(direct.result.prototype.interactions), ['node-1'])
  assert.equal(direct.result.prototype.startNode, 'node-1')
  assert.equal(calls.some(call => call.method === 'node.find'), false)

  calls.length = 0
  const recursive = ok(await api.callTool('get_motion_context', { nodeId: 'node-1', fileKey: 'figma-file', recursive: true }, {}))
  assert.deepEqual(recursive.result.clips[0].tracks.map(track => track.nodeId), ['node-1', 'child-1'])
  assert.equal(calls.some(call => call.method === 'node.find'), true)
  assert.match(recursive.result.css, /futureox-clip-1-child-1/)
  assert.doesNotMatch(recursive.result.css, /elsewhere/)
})

test('get_motion_context reports empty motion honestly and validates its Figma-shaped arguments', async () => {
  const { api, calls } = facade({
    'node.get': () => ({ node: { id: 'node-1' } }),
    'node.find': () => ({ nodes: [{ id: 'node-1' }], nextCursor: null }),
    'animation.list': () => ({ clips: [] }),
    'prototype.get': () => ({ interactions: {} }),
  })
  const empty = ok(await api.callTool('get_motion_context', { nodeId: 'node-1', fileKey: 'figma-file' }, {}))
  assert.deepEqual(empty.result.clips, [])
  assert.match(empty.result.modelText, /No authored animation tracks/)
  assert.ok(calls.every(call => call.method !== 'node.find'))
  const missingFigmaId = await api.callTool('get_motion_context', { nodeId: '1:2', fileKey: 'figma-file' }, {})
  assert.equal(missingFigmaId.error.code, 'not_found')
  assert.equal((await api.callTool('get_motion_context', { nodeId: 'node-1' }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_motion_context', { nodeId: 'node-1', fileKey: 'k', recursive: 'yes' }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_motion_context', { nodeId: 'node-1', fileKey: 'k', cursor: 'x' }, {})).error.code, 'invalid_params')
  assert.equal(isFigmaCloudNodeId('1:2'), true)
  assert.equal(isFigmaCloudNodeId('node-1'), false)
})

test('get_motion_context returns a typed boundary when no motion API is exposed', async () => {
  const { api, calls } = facade({}, { methods: ['document.get', 'node.get'] })
  const response = await api.callTool('get_motion_context', { nodeId: 'node-1', fileKey: 'figma-file' }, {})
  assert.equal(response.error.code, 'unsupported_remote_capability')
  assert.equal(response.error.details.capability, 'Figma keyframe motion')
  assert.equal(response.error.details.docs, 'docs/FIGMA_MCP_FACADE.md#desktop-and-dev-mode-tools')
  assert.deepEqual(calls, [])
})

test('FigJam and shader names stay discoverable and return typed capability boundaries', async () => {
  const { api, calls } = facade({})
  for (const [name, args] of [
    ['get_figjam', { nodeId: 'node-1', fileKey: 'figma-file' }],
    ['get_figjam', {}],
    ['get_shader', { id: 'shader-1' }],
    ['list_shaders', {}],
    ['list_shaders', { cursor: 'next' }],
  ]) {
    const response = await api.callTool(name, args, {})
    assert.equal(response.error.code, 'unsupported_remote_capability', name)
    assert.match(response.error.message, /was not executed/)
    assert.equal(response.error.details.docs, 'docs/FIGMA_MCP_FACADE.md#desktop-and-dev-mode-tools')
  }
  assert.deepEqual(calls, [])
  assert.equal((await api.callTool('get_figjam', { limit: 0 }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_shader', {}, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_shader', { id: 's', includeSource: 'true' }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('list_shaders', { cursor: 3 }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_figjam', { unknown: 1 }, {})).error.code, 'invalid_params')
})

test('Code Connect add, get, suggestions, and send share one local document map', async () => {
  const nodes = { 'comp-1': component('comp-1', 'Button'), 'inst-1': instance('inst-1', 'comp-1'), 'plain-1': { id: 'plain-1', name: 'Layer' } }
  const { api, calls } = facade({ 'node.get': request => ({ node: nodes[request.params.id] }) })
  const added = ok(await api.callTool('add_code_connect_map', {
    nodeId: 'comp-1', fileKey: 'figma-file', source: 'src/Button.tsx', componentName: 'Button', label: 'React',
  }, {}))
  assert.equal(added.result.stored, true)
  assert.equal(added.result.mapping.confirmed, false)
  assert.equal(added.result.mapping.componentId, 'comp-1')
  assert.equal(calls.at(-1).method, 'node.get')

  const map = ok(await api.callTool('get_code_connect_map', { nodeId: 'comp-1' }, {}))
  assert.deepEqual(map.result.mappings.map(entry => entry.source), ['src/Button.tsx'])
  assert.equal(map.result.mappings[0].stale, false)

  const instanceMap = ok(await api.callTool('get_code_connect_map', { nodeId: 'inst-1' }, {}))
  assert.equal(instanceMap.result.mappings[0].mappingNodeId, 'comp-1')

  const suggestions = ok(await api.callTool('get_code_connect_suggestions', { nodeIds: ['comp-1'] }, {}))
  assert.equal(suggestions.result.status, 'suggestions')
  assert.equal(suggestions.result.suggestions[0].status, 'suggested')
  assert.equal(suggestions.result.suggestions[0].source, 'src/Button.tsx')

  const sent = ok(await api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file', mappings: [{ nodeId: 'comp-1', source: 'src/Button.tsx', componentName: 'Button', label: 'React' }],
  }, {}))
  assert.equal(sent.result.confirmed, 1)
  assert.equal(sent.result.mappings[0].confirmed, true)
  const after = ok(await api.callTool('get_code_connect_map', { nodeId: 'comp-1' }, {}))
  assert.equal(after.result.mappings[0].confirmed, true)
  assert.equal((await api.callTool('add_code_connect_map', {
    nodeId: 'plain-1', fileKey: 'figma-file', source: 'src/Plain.tsx', componentName: 'Plain', label: 'React',
  }, {})).error.code, 'not_a_component')
})

test('Code Connect suggestions report unmapped local components without inventing a source', async () => {
  const { api } = facade({ 'node.get': request => ({ node: { id: request.params.id, name: 'Card', component: { variants: {}, properties: {} } } }) })
  const suggestions = ok(await api.callTool('get_code_connect_suggestions', { nodeId: 'comp-new' }, {}))
  assert.equal(suggestions.result.status, 'suggestions')
  assert.deepEqual(suggestions.result.suggestions, [{
    nodeId: 'comp-new', componentId: 'comp-new', role: 'component', componentName: 'Card',
    source: null, label: null, status: 'unmapped',
    note: 'No local code mapping data exists for this component. add_code_connect_map records one; no source was invented.',
  }])
  const plain = facade({ 'node.get': request => ({ node: { id: request.params.id, name: 'Layer' } }) }).api
  const ignored = await plain.callTool('get_code_connect_suggestions', { nodeId: 'plain' }, {})
  assert.equal(ignored.error.code, 'unsupported_remote_capability')
  assert.deepEqual(ignored.error.details.ignoredNodeIds, ['plain'])
  assert.equal((await api.callTool('get_code_connect_suggestions', { nodeIds: [] }, {})).error.code, 'invalid_params')
})

test('Code Connect reports the typed boundary when no local mapping exists', async () => {
  const { api, calls } = facade({ 'node.get': () => ({ node: { id: 'comp-empty', component: { variants: {}, properties: {} } } }) })
  const response = await api.callTool('get_code_connect_map', { nodeId: 'comp-empty' }, {})
  assert.equal(response.error.code, 'unsupported_remote_capability')
  assert.equal(response.error.details.mappingCount, 0)
  assert.equal(response.error.details.capability, 'Figma Code Connect mapping for the requested nodes')
  assert.deepEqual(calls.map(call => call.method), ['document.get', 'node.get'])
  assert.equal((await api.callTool('get_code_connect_map', { nodeIds: [] }, {})).error.code, 'invalid_params')
  const noSelection = facade({ 'selection.get': () => ({ ids: [] }) }, { methods: ['document.get', 'node.get', 'selection.get'] }).api
  assert.equal((await noSelection.callTool('get_code_connect_map', {}, {})).error.code, 'invalid_params')
})

test('Code Connect writes enforce conflicts, replacement, revision, and idempotent mutation ids', async () => {
  const nodes = { 'comp-2': component('comp-2'), 'comp-3': component('comp-3') }
  const { api, calls, setRevision } = facade({
    'node.get': request => ({ node: nodes[request.params.id] }),
    'node.find': () => ({ nodes: Object.values(nodes), nextCursor: null }),
  })
  const base = { nodeId: 'comp-2', fileKey: 'figma-file', source: 'src/A.tsx', componentName: 'A', label: 'React' }
  const first = ok(await api.callTool('add_code_connect_map', { ...base, mutationId: 'add-1' }, {}))
  assert.equal(first.result.stored, true)
  const conflict = await api.callTool('add_code_connect_map', { ...base, source: 'src/B.tsx' }, {})
  assert.equal(conflict.error.code, 'mapping_conflict')
  assert.equal(conflict.error.details.existing.source, 'src/A.tsx')
  const replaced = ok(await api.callTool('add_code_connect_map', { ...base, source: 'src/B.tsx', replace: true }, {}))
  assert.equal(replaced.result.replaced, true)

  calls.length = 0
  const replay = ok(await api.callTool('add_code_connect_map', { ...base, mutationId: 'add-1' }, {}))
  assert.equal(replay.result.replayed, true)
  assert.equal(replay.result.mapping.source, 'src/A.tsx')
  assert.deepEqual(calls.map(call => call.method), ['document.get'])
  const mutationConflict = await api.callTool('add_code_connect_map', { ...base, source: 'src/C.tsx', mutationId: 'add-1' }, {})
  assert.equal(mutationConflict.error.code, 'mutation_conflict')

  const added = ok(await api.callTool('add_code_connect_map', {
    nodeId: 'comp-3', fileKey: 'figma-file', source: 'src/C.tsx', componentName: 'C', label: 'React',
  }, {}))
  assert.equal(added.result.stored, true)
  setRevision(5)
  const stale = await api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file', mappings: [{ nodeId: 'comp-3', source: 'src/C.tsx', componentName: 'C', label: 'React' }],
  }, {})
  assert.equal(stale.error.code, 'stale_revision')
  assert.equal(stale.error.details.mappingRevision, 4)
  assert.equal(stale.error.details.currentRevision, 5)
  const refreshed = ok(await api.callTool('add_code_connect_map', {
    nodeId: 'comp-3', fileKey: 'figma-file', source: 'src/C.tsx', componentName: 'C', label: 'React',
  }, {}))
  assert.equal(refreshed.result.refreshed, true)
  assert.equal(refreshed.result.unchanged, false)
  const confirmed = ok(await api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file', mappings: [{ nodeId: 'comp-3', source: 'src/C.tsx', componentName: 'C', label: 'React' }],
  }, {}))
  assert.equal(confirmed.result.confirmed, 1)
  const missing = await api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file', mappings: [{ nodeId: 'comp-2', source: 'src/Z.tsx', componentName: 'Z', label: 'Vue' }],
  }, {})
  assert.equal(missing.error.code, 'not_found')
  assert.equal((await api.callTool('send_code_connect_mappings', { fileKey: 'figma-file', mappings: [] }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('add_code_connect_map', { ...base, nodeId: '1:2' }, {})).error.code, 'not_found')
  // Omitting Schema-required fileKey must fail closed before any Design API call.
  const { fileKey: _omittedKey, ...withoutFileKey } = base
  calls.length = 0
  assert.equal((await api.callTool('add_code_connect_map', withoutFileKey, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('send_code_connect_mappings', { mappings: [{ nodeId: 'comp-3', source: 'src/C.tsx', componentName: 'C', label: 'React' }] }, {})).error.code, 'invalid_params')
  assert.deepEqual(calls, [])
})

test('Code Connect writes are rejected before the Design API in a read-only session', async () => {
  const { api, calls } = facade({}, { scope: 'read' })
  for (const [name, args] of [
    ['add_code_connect_map', { nodeId: 'n', fileKey: 'k', source: 's', componentName: 'c', label: 'React' }],
    ['send_code_connect_mappings', { fileKey: 'k', mappings: [{ nodeId: 'n', source: 's', componentName: 'c', label: 'React' }] }],
  ]) {
    const response = await api.callTool(name, args, {})
    assert.equal(response.error.code, 'read_only', name)
  }
  assert.deepEqual(calls, [])
})

test('every desktop tool asserts the transport sessionId before dispatch', async () => {
  const componentNode = { node: component('sess-comp') }
  const { api, calls } = facade({
    'node.get': () => componentNode,
    'selection.get': () => ({ ids: [] }),
    'animation.list': () => ({ clips: [] }),
    'prototype.get': () => ({ interactions: {} }),
  }, { localSessionId: 'grant-1' })
  const callsByTool = {
    get_code_connect_map: { nodeId: 'sess-comp' },
    get_code_connect_suggestions: { nodeId: 'sess-comp' },
    get_figjam: { nodeId: 'node-1' },
    get_motion_context: { nodeId: 'sess-comp', fileKey: 'k' },
    get_shader: { id: 'shader-1' },
    list_shaders: {},
    add_code_connect_map: { nodeId: 'sess-comp', fileKey: 'k', source: 'src/S.tsx', componentName: 'S', label: 'React' },
    send_code_connect_mappings: { fileKey: 'k', mappings: [{ nodeId: 'sess-comp', source: 'src/S.tsx', componentName: 'S', label: 'React' }] },
  }
  assert.deepEqual(Object.keys(callsByTool).sort(), [...FIGMA_DESKTOP_TOOL_NAMES].sort())
  for (const [name, args] of Object.entries(callsByTool)) {
    calls.length = 0
    const rejected = await api.callTool(name, { ...args, sessionId: 'another-grant' }, {})
    assert.equal(rejected.error.code, 'invalid_local_session', name)
    assert.deepEqual(calls, [], name)
    const accepted = await api.callTool(name, { ...args, sessionId: 'grant-1' }, {})
    assert.notEqual(accepted.error?.code, 'invalid_local_session', name)
  }
})

test('desktop tools resolve get_metadata session:local and hyphen nodeIds (#2634)', async () => {
  const pages = [{ id: 'page-uuid-1', name: 'Page 1' }]
  const nodes = {
    '12:34': component('12:34', 'HeroButton'),
    'comp-uuid-9': component('comp-uuid-9', 'Card'),
    'inst-uuid-9': instance('inst-uuid-9', 'comp-uuid-9'),
  }
  const spokenCard = spokenNodeId('comp-uuid-9', pages)
  const spokenInst = spokenNodeId('inst-uuid-9', pages)
  const clip = {
    id: 'clip-12', name: 'Hero Motion', pageId: 'page-uuid-1', durationMs: 500, delayMs: 0, repeat: 'once',
    tracks: [
      { nodeId: '12:34', keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0], opacity: 1 } }] },
      { nodeId: 'comp-uuid-9', keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 10, 0], opacity: 0.8 } }] },
    ],
  }
  const { api } = facade({
    'page.list': () => ({ pages }),
    'node.find': () => ({ nodes: Object.values(nodes), nextCursor: null }),
    'node.get': request => ({ node: nodes[request.params.id] }),
    'animation.list': () => ({ clips: [{ id: 'clip-12', name: 'Hero Motion', pageId: 'page-uuid-1', durationMs: 500, delayMs: 0, repeat: 'once' }] }),
    'animation.get': () => clip,
    'prototype.get': () => ({ startNode: '12:34', interactions: { '12:34': [{ trigger: 'click' }] } }),
  }, { methods: [...METHODS, 'page.list'] })

  // Native session:local and URL-hyphenated nodeId from get_metadata work in get_motion_context
  const motionColon = ok(await api.callTool('get_motion_context', { nodeId: '12:34', fileKey: 'figma-file' }, {}))
  assert.deepEqual(motionColon.result.clips[0].tracks.map(t => t.nodeId), ['12:34'])
  const motionHyphen = ok(await api.callTool('get_motion_context', { nodeId: '12-34', fileKey: 'figma-file' }, {}))
  assert.deepEqual(motionHyphen.result.clips[0].tracks.map(t => t.nodeId), ['12:34'])
  const motionSynthetic = ok(await api.callTool('get_motion_context', { nodeId: spokenCard, fileKey: 'figma-file' }, {}))
  assert.deepEqual(motionSynthetic.result.clips[0].tracks.map(t => t.nodeId), ['comp-uuid-9'])

  // add_code_connect_map, get_code_connect_map, get_code_connect_suggestions, and send_code_connect_mappings accept both native and synthetic get_metadata IDs
  const addColon = ok(await api.callTool('add_code_connect_map', {
    nodeId: '12:34', fileKey: 'figma-file', source: 'src/HeroButton.tsx', componentName: 'HeroButton', label: 'React',
  }, {}))
  assert.equal(addColon.result.mapping.nodeId, '12:34')
  const addSynthetic = ok(await api.callTool('add_code_connect_map', {
    nodeId: spokenCard.replace(':', '-'), fileKey: 'figma-file', source: 'src/Card.tsx', componentName: 'Card', label: 'React',
  }, {}))
  assert.equal(addSynthetic.result.mapping.nodeId, 'comp-uuid-9')

  const readByInstanceSpoken = ok(await api.callTool('get_code_connect_map', { nodeId: spokenInst }, {}))
  assert.equal(readByInstanceSpoken.result.mappings[0].componentId, 'comp-uuid-9')
  assert.equal(readByInstanceSpoken.result.mappings[0].source, 'src/Card.tsx')

  const suggestionsSpoken = ok(await api.callTool('get_code_connect_suggestions', { nodeId: spokenCard }, {}))
  assert.equal(suggestionsSpoken.result.suggestions[0].status, 'suggested')

  const confirmed = ok(await api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file',
    mappings: [
      { nodeId: '12-34', source: 'src/HeroButton.tsx', componentName: 'HeroButton', label: 'React' },
      { nodeId: spokenCard, source: 'src/Card.tsx', componentName: 'Card', label: 'React' },
    ],
  }, {}))
  assert.equal(confirmed.result.confirmed, 2)
})

test('Code Connect state is isolated per facade and per session, and cleared on close (#2634)', async () => {
  const nodes = { 'comp-iso': component('comp-iso', 'Isolated') }
  const handlers = { 'node.get': request => ({ node: nodes[request.params.id] }) }
  const first = facade(handlers)
  const second = facade(handlers)

  ok(await first.api.callTool('add_code_connect_map', {
    nodeId: 'comp-iso', fileKey: 'figma-file', source: 'src/Isolated.tsx', componentName: 'Isolated', label: 'React',
  }, { localSessionId: 'session-a' }))

  // Same facade, same session sees the mapping
  assert.equal((await first.api.callTool('get_code_connect_map', { nodeId: 'comp-iso' }, { localSessionId: 'session-a' })).ok, true)
  // Same facade, different session does NOT see session-a's mapping
  assert.equal((await first.api.callTool('get_code_connect_map', { nodeId: 'comp-iso' }, { localSessionId: 'session-b' })).error.code, 'unsupported_remote_capability')
  // Different facade instance for the same documentId does NOT see first's mapping
  assert.equal((await second.api.callTool('get_code_connect_map', { nodeId: 'comp-iso' }, { localSessionId: 'session-a' })).error.code, 'unsupported_remote_capability')

  // Clearing session state or closing the facade removes mappings cleanly
  first.api.clearSessionState('session-a')
  assert.equal((await first.api.callTool('get_code_connect_map', { nodeId: 'comp-iso' }, { localSessionId: 'session-a' })).error.code, 'unsupported_remote_capability')

  ok(await first.api.callTool('add_code_connect_map', {
    nodeId: 'comp-iso', fileKey: 'figma-file', source: 'src/Isolated.tsx', componentName: 'Isolated', label: 'React',
  }, { localSessionId: 'session-a' }))
  await first.api.close()
  assert.equal((await first.api.callTool('get_code_connect_map', { nodeId: 'comp-iso' }, { localSessionId: 'session-a' })).error.code, 'unsupported_remote_capability')
})
test('multi-framework instance reads retain other inherited labels and suggestions are independent', async () => {
  const nodes = { 'comp': component('comp'), 'inst': instance('inst', 'comp') }
  const { api } = facade({ 'node.get': request => ({ node: nodes[request.params.id] }) })
  const map = (nodeId, label, source) => ({ nodeId, fileKey: 'figma-file', source, componentName: 'Card', label })
  const react = map('comp','React','Card.tsx')
  const swift = map('comp','SwiftUI','Card.swift')
  const instReact = map('inst','React','Other.tsx')
  for (const m of [react,swift,instReact]) assert.equal(ok(await api.callTool('add_code_connect_map',m,{})).result.stored,true)
  const result = ok(await api.callTool('get_code_connect_map',{nodeId:'inst'},{})).result
  assert.deepEqual(result.mappings.map(x=>[x.label,x.source]),[['React','Other.tsx'],['SwiftUI','Card.swift']])
  const main = ok(await api.callTool('get_code_connect_map',{nodeId:'comp'},{})).result
  assert.deepEqual(main.mappings.map(x=>x.source),['Card.tsx','Card.swift'])
  const {fileKey,...confirmed}=instReact
  ok(await api.callTool('send_code_connect_mappings',{fileKey,mappings:[confirmed]},{}))
  const suggestions = ok(await api.callTool('get_code_connect_suggestions',{nodeId:'inst'},{})).result
  assert.deepEqual(suggestions.suggestions.map(x=>x.label),['SwiftUI'])
})

test('multi-framework results retain their previous 100-entry output bound and report truncation', async () => {
  const { api } = facade({ 'node.get': request => ({ node: component(request.params.id) }) })
  for(let i=0;i<103;i++) ok(await api.callTool('add_code_connect_map',{nodeId:'comp',fileKey:'figma-file',source:'src/Card'+i,componentName:'Card',label:'Framework '+i},{}))
  const read=ok(await api.callTool('get_code_connect_map',{nodeId:'comp'},{})).result
  assert.equal(read.mappings.length,100);assert.equal(read.truncated,true);assert.equal(read.totalMappingCount,103)
  const suggest=ok(await api.callTool('get_code_connect_suggestions',{nodeId:'comp'},{})).result
  assert.equal(suggest.suggestions.length,100);assert.equal(suggest.truncated,true);assert.equal(suggest.totalSuggestionCount,103)
})

test('Code Connect desktop tools share a persisted host store across facade lifetimes and invalidate stale references', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-mcp-code-connect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storePath = path.join(dir, 'code-connect-v1.json')
  const nodes = {
    'comp-1': component('comp-1', 'Button'),
    'comp-2': component('comp-2', 'Card'),
    'comp-3': component('comp-3', 'Deleted'),
    'comp-1-copy': component('comp-1-copy', 'Button copy'),
    'inst-1': instance('inst-1', 'comp-1'),
    'plain-1': { id: 'plain-1', name: 'Layer' },
  }
  const methods = [
    ...METHODS, 'page.list', 'context.get', 'variable.list', 'style.list',
    'codeConnect.list', 'codeConnect.save', 'codeConnect.remove',
  ]
  const makeFacade = (host, { scope = 'write', revision = 4, localSessionId } = {}) => {
    let currentRevision = revision
    const calls = []
    const execute = async request => {
      calls.push(request.method)
      const identity = { documentId: 'doc-1', session: 3, revision: currentRevision }
      if (request.method === 'document.get') return { ok: true, method: request.method, ...identity, result: {} }
      if (request.method === 'codeConnect.list') return { ok: true, method: request.method, ...identity, result: await host.list('doc-1') }
      if (request.method === 'codeConnect.save') return { ok: true, method: request.method, ...identity, result: await host.save('doc-1', request.params) }
      if (request.method === 'codeConnect.remove') return { ok: true, method: request.method, ...identity, result: await host.remove('doc-1', request.params) }
      if (request.method === 'node.get') return { ok: true, method: request.method, ...identity, result: { node: nodes[request.params.id] ?? null } }
      if (request.method === 'page.list') return { ok: true, method: request.method, ...identity, result: { pages: [{ id: 'page-1', name: 'Page' }] } }
      if (request.method === 'node.find') return { ok: true, method: request.method, ...identity, result: { nodes: Object.values(nodes), nextCursor: null } }
      if (request.method === 'context.get') {
        const id = request.params.nodeIds?.[0] ?? 'comp-1'
        return { ok: true, method: request.method, ...identity, result: { nodes: [{ id, name: nodes[id]?.name ?? 'Node', kind: 'frame' }], rootIds: [id] } }
      }
      if (request.method === 'variable.list' || request.method === 'style.list') return { ok: true, method: request.method, ...identity, result: [] }
      return { ok: false, method: request.method, ...identity, error: { code: 'missing', message: request.method } }
    }
    const api = new FigmaFacade({
      execute, scope, localSessionId, target: { documentId: 'doc-1', session: 3 },
      methods: methods.map(name => ({
        name, description: name, inputSchema: { type: 'object' },
        mutates: ['batch.apply', 'workspace.open', 'codeConnect.save', 'codeConnect.remove', 'plugin.run'].includes(name),
      })),
    })
    return { api, calls, setRevision: value => { currentRevision = value } }
  }

  const host1 = createCodeConnectHost({ storePath })
  const first = makeFacade(host1, { localSessionId: 'session-a' })
  const base = { nodeId: 'comp-1', fileKey: 'figma-file', source: 'src/Button.tsx', componentName: 'Button', label: 'React', snippet: 'export const Button = () => null' }
  const added = ok(await first.api.callTool('add_code_connect_map', { ...base, mutationId: 'add-1' }, {}))
  assert.equal(added.result.stored, true)
  const replay = ok(await first.api.callTool('add_code_connect_map', { ...base, mutationId: 'add-1' }, {}))
  assert.equal(replay.result.replayed, true)
  assert.equal((await first.api.callTool('add_code_connect_map', { ...base, source: 'src/Other.tsx', mutationId: 'add-1' }, {})).error.code, 'mutation_conflict')
  await first.api.close()

  const host2 = createCodeConnectHost({ storePath })
  const second = makeFacade(host2, { localSessionId: 'session-b', revision: 4 })
  const inherited = ok(await second.api.callTool('get_code_connect_map', { nodeId: 'inst-1' }, {})).result
  assert.equal(inherited.mappings[0].mappingNodeId, 'comp-1')
  assert.equal(inherited.mappings[0].source, 'src/Button.tsx')
  const suggestions = ok(await second.api.callTool('get_code_connect_suggestions', { nodeId: 'inst-1' }, {})).result
  assert.equal(suggestions.suggestions[0].status, 'suggested')
  second.setRevision(5)
  const stale = await second.api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file', mappings: [{ nodeId: 'comp-1', source: 'src/Button.tsx', componentName: 'Button', label: 'React' }],
  }, {})
  assert.equal(stale.error.code, 'stale_revision')
  assert.equal(stale.error.details.mappingRevision, 4)
  assert.equal(stale.error.details.currentRevision, 5)
  const refreshed = ok(await second.api.callTool('add_code_connect_map', base, {}))
  assert.equal(refreshed.result.refreshed, true)
  const confirmed = ok(await second.api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file', mappings: [{ nodeId: 'comp-1', source: 'src/Button.tsx', componentName: 'Button', label: 'React' }],
  }, {}))
  assert.equal(confirmed.result.confirmed, 1)
  await second.api.close()

  const host3 = createCodeConnectHost({ storePath })
  const third = makeFacade(host3, { localSessionId: 'session-c', revision: 5 })
  const persisted = ok(await third.api.callTool('get_code_connect_map', { nodeId: 'comp-1' }, {})).result
  assert.equal(persisted.mappings[0].confirmed, true)
  assert.equal(persisted.mappings[0].stale, false)
  const pageNodeId = spokenNodeId('comp-1', [{ id: 'page-1' }])
  const contextResult = ok(await third.api.callTool('get_design_context', {
    fileKey: fileKeyForDocument('doc-1'), nodeId: pageNodeId, clientFrameworks: 'react', excludeScreenshot: true,
  }, {})).result
  assert.match(contextResult.code, /Code Connect React: Button/)
  const vueContext = ok(await third.api.callTool('get_design_context', {
    fileKey: fileKeyForDocument('doc-1'), nodeId: pageNodeId, clientFrameworks: 'vue', excludeScreenshot: true,
  }, {})).result
  assert.equal(vueContext.code.includes('Code Connect'), false)
  assert.equal((await third.api.callTool('get_code_connect_map', { nodeId: 'comp-1-copy' }, {})).error.code, 'unsupported_remote_capability')

  // An instance mapping becomes stale when its component link changes; it is
  // surfaced as invalid and is not suggested, confirmed, or applied to code.
  const instBase = { nodeId: 'inst-1', fileKey: 'figma-file', source: 'src/Inst.tsx', componentName: 'InstButton', label: 'React' }
  ok(await third.api.callTool('add_code_connect_map', instBase, {}))
  nodes['inst-1'] = instance('inst-1', 'comp-2')
  const swapped = ok(await third.api.callTool('get_code_connect_map', { nodeId: 'inst-1' }, {})).result
  const swappedMapping = swapped.mappings.find(mapping => mapping.mappingNodeId === 'inst-1')
  assert.equal(swappedMapping.invalid, true)
  assert.equal(swappedMapping.invalidReason, 'component_mismatch')
  assert.equal(swappedMapping.stale, true)
  const swappedSuggestions = ok(await third.api.callTool('get_code_connect_suggestions', { nodeId: 'inst-1' }, {})).result
  assert.equal(swappedSuggestions.suggestions[0].source, null)
  assert.equal(swappedSuggestions.suggestions[0].status, 'unmapped')
  const swappedContext = ok(await third.api.callTool('get_design_context', {
    fileKey: fileKeyForDocument('doc-1'), nodeId: spokenNodeId('inst-1', [{ id: 'page-1' }]), excludeScreenshot: true,
  }, {})).result
  assert.equal(swappedContext.code.includes('src/Inst.tsx'), false)
  const notConfirmed = await third.api.callTool('send_code_connect_mappings', {
    fileKey: 'figma-file', mappings: [{ nodeId: 'inst-1', source: 'src/Inst.tsx', componentName: 'InstButton', label: 'React' }],
  }, {})
  assert.equal(notConfirmed.error.code, 'not_found')

  // Deleted nodes are invalid rather than applied to a different component.
  ok(await third.api.callTool('add_code_connect_map', {
    nodeId: 'comp-3', fileKey: 'figma-file', source: 'src/Deleted.tsx', componentName: 'Deleted', label: 'React',
  }, {}))
  delete nodes['comp-3']
  const deletedMap = ok(await third.api.callTool('get_code_connect_map', { nodeId: 'comp-3' }, {})).result
  assert.equal(deletedMap.mappings[0].invalid, true)
  assert.equal(deletedMap.mappings[0].invalidReason, 'node_missing')
  assert.equal((await third.api.callTool('get_code_connect_suggestions', { nodeId: 'comp-3' }, {})).error.code, 'unsupported_remote_capability')
})

test('#7291 get_motion_context maps named Penner easings, hold steps, width/height channels, track.properties, and clip.motion pathTrims/textAnimations', async () => {
  const clip = {
    id: 'clip-1',
    name: 'Hero',
    pageId: 'page-1',
    durationMs: 600,
    delayMs: 100,
    repeat: 'once',
    tracks: [
      {
        nodeId: 'n1',
        keyframes: [
          {
            timeMs: 0,
            easing: { kind: 'named', name: 'ease-out-cubic' },
            value: { transform: [1, 0, 0, 1, 0, 0], opacity: 0, width: 100, height: 40 },
          },
          {
            timeMs: 300,
            easing: { kind: 'hold' },
            value: { transform: [1, 0, 0, 1, 80, 0], opacity: 0.5, width: 160, height: 40 },
          },
          {
            timeMs: 600,
            easing: { kind: 'named', name: 'ease-in-out-expo' },
            value: { transform: [1, 0, 0, 1, 120, 0], opacity: 1, width: 220, height: 80 },
          },
        ],
        properties: {
          cornerRadius: [
            { timeMs: 0, easing: { kind: 'named', name: 'ease-in-out' }, value: 4 },
            { timeMs: 600, easing: { kind: 'linear' }, value: 24 },
          ],
          fills: [
            { timeMs: 0, easing: { kind: 'linear' }, value: [{ kind: 'linear-gradient', stops: [] }] },
            { timeMs: 600, easing: { kind: 'linear' }, value: [{ kind: 'linear-gradient', stops: [] }] },
          ],
        },
      },
      {
        nodeId: 'n4-props-only',
        keyframes: [],
        properties: {
          radii: [
            { timeMs: 0, easing: { kind: 'hold' }, value: [4, 4, 4, 4] },
            { timeMs: 600, easing: { kind: 'named', name: 'ease-out-quad' }, value: [12, 8, 12, 8] },
          ],
        },
      },
    ],
    motion: {
      pathTrims: [
        {
          nodeId: 'n2',
          start: [{ timeMs: 0, value: 0, easing: { kind: 'linear' } }],
          end: [
            { timeMs: 0, value: 0, easing: { kind: 'named', name: 'ease-out-cubic' } },
            { timeMs: 600, value: 1, easing: { kind: 'linear' } },
          ],
        },
      ],
      textAnimations: [
        {
          nodeId: 'n3',
          effects: [
            {
              property: 'opacity',
              unit: 'character',
              amount: 0,
              durationMs: 300,
              staggerMs: 40,
              reverse: false,
              exit: false,
              easing: { kind: 'named', name: 'ease-out-cubic' },
            },
          ],
        },
      ],
    },
  }
  const nodes = {
    n1: { id: 'n1', pageId: 'page-1' },
    n2: { id: 'n2', pageId: 'page-1' },
    n3: { id: 'n3', pageId: 'page-1' },
    'n4-props-only': { id: 'n4-props-only', pageId: 'page-1' },
    root: { id: 'root', pageId: 'page-1' },
  }
  const { api } = facade({
    'node.get': req => ({ node: nodes[req.params.id] }),
    'node.find': () => ({ nodes: Object.values(nodes), nextCursor: null }),
    'animation.list': () => ({ clips: [{ id: 'clip-1', name: 'Hero', pageId: 'page-1', durationMs: 600, delayMs: 100, repeat: 'once' }] }),
    'animation.get': () => clip,
    'prototype.get': () => ({ interactions: {} }),
  })

  // 1. Named Penner easings -> standard cubic-bezier, hold -> steps(1, end), width/height + track.properties exported
  const n1 = ok(await api.callTool('get_motion_context', { nodeId: 'n1', fileKey: 'k' }, {})).result
  assert.equal(n1.clips.length, 1)
  assert.doesNotMatch(n1.css, /ease-out-cubic|ease-in-out-expo/)
  assert.match(n1.css, /animation-timing-function: cubic-bezier\(0\.33, 1, 0\.68, 1\);/)
  assert.match(n1.css, /animation-timing-function: steps\(1, end\);/)
  assert.match(n1.css, /animation-timing-function: cubic-bezier\(0\.87, 0, 0\.13, 1\);/)
  assert.match(n1.css, /width: 100px/)
  assert.match(n1.css, /width: 160px/)
  assert.match(n1.css, /width: 220px/)
  assert.match(n1.css, /height: 40px/)
  assert.match(n1.css, /height: 80px/)
  // Independent property tracks exported in JSON & supported CSS (border-radius) + diagnostic for unmappable fills
  assert.equal(n1.clips[0].tracks[0].properties.cornerRadius.length, 2)
  assert.equal(n1.clips[0].tracks[0].properties.fills.length, 2)
  assert.match(n1.css, /@keyframes futureox-clip-1-n1-cornerRadius/)
  assert.match(n1.css, /animation-timing-function: ease-in-out; border-radius: 4px/)
  assert.match(n1.css, /border-radius: 24px/)
  assert.ok(n1.diagnostics.some(d => d.kind === 'unmappable_property' && d.property === 'fills' && d.nodeId === 'n1'))

  // 2. Track with ONLY track.properties and empty keyframes is not skipped
  const n4 = ok(await api.callTool('get_motion_context', { nodeId: 'n4-props-only', fileKey: 'k' }, {})).result
  assert.equal(n4.clips.length, 1)
  assert.equal(n4.clips[0].tracks.length, 1)
  assert.equal(n4.clips[0].tracks[0].properties.radii.length, 2)
  assert.match(n4.css, /border-radius: 4px/)
  assert.match(n4.css, /border-radius: 12px 8px 12px 8px/)
  assert.match(n4.css, /steps\(1, end\)/)
  assert.match(n4.css, /cubic-bezier\(0\.5, 1, 0\.89, 1\)/)

  // 3. Pure pathTrim-only node returns 1 clip with clip.motion.pathTrims (not 0 clips)
  const n2 = ok(await api.callTool('get_motion_context', { nodeId: 'n2', fileKey: 'k' }, {})).result
  assert.equal(n2.clips.length, 1)
  assert.equal(n2.clips[0].motion.pathTrims.length, 1)
  assert.equal(n2.clips[0].motion.pathTrims[0].nodeId, 'n2')
  assert.equal(n2.clips[0].motion.pathTrims[0].end.length, 2)
  assert.ok(n2.diagnostics.some(d => d.kind === 'path_trim' && d.nodeId === 'n2'))

  // 4. Pure textAnimation-only node returns 1 clip with clip.motion.textAnimations (not 0 clips)
  const n3 = ok(await api.callTool('get_motion_context', { nodeId: 'n3', fileKey: 'k' }, {})).result
  assert.equal(n3.clips.length, 1)
  assert.equal(n3.clips[0].motion.textAnimations.length, 1)
  assert.equal(n3.clips[0].motion.textAnimations[0].nodeId, 'n3')
  assert.equal(n3.clips[0].motion.textAnimations[0].effects[0].unit, 'character')
  assert.ok(n3.diagnostics.some(d => d.kind === 'text_animation' && d.nodeId === 'n3'))

  // 5. Recursive subtree query captures keyframe tracks, property tracks, pathTrims, and textAnimations together
  const recursive = ok(await api.callTool('get_motion_context', { nodeId: 'root', fileKey: 'k', recursive: true }, {})).result
  assert.equal(recursive.clips.length, 1)
  assert.equal(recursive.clips[0].tracks.length, 2)
  assert.equal(recursive.clips[0].motion.pathTrims.length, 1)
  assert.equal(recursive.clips[0].motion.textAnimations.length, 1)
})

function extractKeyframePropertiesByBlock(css) {
  const blocks = []
  const blockRe = /@keyframes\s+([A-Za-z0-9_-]+)\s*\{([\s\S]*?)\n\}/g
  for (const match of css.matchAll(blockRe)) {
    const props = new Set()
    const declRe = /([a-z-]+)\s*:/g
    for (const d of match[2].matchAll(declRe)) {
      if (d[1] !== 'animation-timing-function') props.add(d[1])
    }
    blocks.push({ name: match[1], props })
  }
  return blocks
}

test('#7376 get_motion_context avoids CSS @keyframes property cascade collisions and emits conflict diagnostics', async () => {
  // 1. Exact #7376 repro: base keyframes (x: 0->200, opacity: 0.2->1) + properties (position, rotation, opacity)
  const collidingClip = {
    id: 'clip-1',
    name: 'Collide',
    pageId: 'page-1',
    durationMs: 1000,
    delayMs: 0,
    repeat: 'once',
    tracks: [
      {
        nodeId: 'n1',
        keyframes: [
          { timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0], opacity: 0.2 } },
          { timeMs: 1000, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 200, 0], opacity: 1 } },
        ],
        properties: {
          position: [
            { timeMs: 0, easing: { kind: 'linear' }, value: { x: 0, y: 0 } },
            { timeMs: 1000, easing: { kind: 'linear' }, value: { x: 80, y: 40 } },
          ],
          rotation: [
            { timeMs: 0, easing: { kind: 'linear' }, value: 0 },
            { timeMs: 1000, easing: { kind: 'linear' }, value: 180 },
          ],
          opacity: [
            { timeMs: 0, easing: { kind: 'linear' }, value: 1 },
            { timeMs: 1000, easing: { kind: 'linear' }, value: 0.5 },
          ],
        },
      },
      // 2. Lossless decomposition: base translation + opacity compose cleanly with independent rotation track
      {
        nodeId: 'n2',
        keyframes: [
          { timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0], opacity: 0.2 } },
          { timeMs: 1000, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 200, 0], opacity: 1 } },
        ],
        properties: {
          rotation: [
            { timeMs: 0, easing: { kind: 'linear' }, value: 0 },
            { timeMs: 1000, easing: { kind: 'linear' }, value: 90 },
          ],
        },
      },
      // 3. Skewed (non-orthogonal) base matrix cannot compose losslessly with position/rotation property tracks
      {
        nodeId: 'n3',
        keyframes: [
          { timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0.5, 0.2, 1, 0, 0], opacity: 1 } },
          { timeMs: 1000, easing: { kind: 'linear' }, value: { transform: [1, 0.5, 0.2, 1, 100, 0], opacity: 1 } },
        ],
        properties: {
          position: [
            { timeMs: 0, easing: { kind: 'linear' }, value: { x: 0, y: 0 } },
            { timeMs: 1000, easing: { kind: 'linear' }, value: { x: 40, y: 20 } },
          ],
          rotation: [
            { timeMs: 0, easing: { kind: 'linear' }, value: 0 },
            { timeMs: 1000, easing: { kind: 'linear' }, value: 45 },
          ],
        },
      },
      // 4. Duplicate CSS property channels inside track.properties (size + width, cornerRadius + radii) & base width/height conflict
      {
        nodeId: 'n4',
        keyframes: [
          { timeMs: 0, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0], width: 100, height: 50 } },
          { timeMs: 1000, easing: { kind: 'linear' }, value: { transform: [1, 0, 0, 1, 0, 0], width: 200, height: 90 } },
        ],
        properties: {
          size: [
            { timeMs: 0, easing: { kind: 'linear' }, value: { width: 120, height: 60 } },
            { timeMs: 1000, easing: { kind: 'linear' }, value: { width: 240, height: 120 } },
          ],
          width: [
            { timeMs: 0, easing: { kind: 'linear' }, value: 80 },
            { timeMs: 1000, easing: { kind: 'linear' }, value: 160 },
          ],
          cornerRadius: [
            { timeMs: 0, easing: { kind: 'linear' }, value: 4 },
            { timeMs: 1000, easing: { kind: 'linear' }, value: 16 },
          ],
          radii: [
            { timeMs: 0, easing: { kind: 'linear' }, value: [2, 2, 2, 2] },
            { timeMs: 1000, easing: { kind: 'linear' }, value: [8, 8, 8, 8] },
          ],
        },
      },
    ],
  }
  const nodes = {
    n1: { id: 'n1', pageId: 'page-1' },
    n2: { id: 'n2', pageId: 'page-1' },
    n3: { id: 'n3', pageId: 'page-1' },
    n4: { id: 'n4', pageId: 'page-1' },
  }
  const { api } = facade({
    'node.get': req => ({ node: nodes[req.params.id] }),
    'animation.list': () => ({ clips: [{ id: 'clip-1', name: 'Collide', pageId: 'page-1', durationMs: 1000, delayMs: 0, repeat: 'once' }] }),
    'animation.get': () => collidingClip,
    'prototype.get': () => ({ interactions: {} }),
  })

  // Assert no CSS property is animated by more than one @keyframes block on n1
  const r1 = ok(await api.callTool('get_motion_context', { nodeId: 'n1', fileKey: 'k' }, {})).result
  assert.match(r1.css, /translate: 80px 40px/)
  assert.match(r1.css, /rotate: 180deg/)
  assert.match(r1.css, /opacity: 0\.5/)
  assert.doesNotMatch(r1.css, /transform:\s*(translate|rotate|matrix)/)
  const blocks1 = extractKeyframePropertiesByBlock(r1.css)
  const seen1 = new Set()
  for (const block of blocks1) {
    for (const prop of block.props) {
      assert.equal(seen1.has(prop), false, `duplicate CSS property "${prop}" across @keyframes in n1`)
      seen1.add(prop)
    }
  }
  assert.deepEqual([...seen1].sort(), ['opacity', 'rotate', 'translate'])
  assert.ok(r1.diagnostics?.some(d => d.kind === 'css_property_conflict' && d.property === 'position' && d.nodeId === 'n1'))
  assert.ok(r1.diagnostics?.some(d => d.kind === 'css_property_conflict' && d.property === 'opacity' && d.nodeId === 'n1'))

  // Assert n2 decomposes cleanly without false conflict diagnostics
  const r2 = ok(await api.callTool('get_motion_context', { nodeId: 'n2', fileKey: 'k' }, {})).result
  assert.match(r2.css, /translate: 200px 0px/)
  assert.match(r2.css, /opacity: 0\.2/)
  assert.match(r2.css, /rotate: 90deg/)
  assert.equal(r2.diagnostics, undefined)
  const blocks2 = extractKeyframePropertiesByBlock(r2.css)
  const seen2 = new Set()
  for (const block of blocks2) {
    for (const prop of block.props) {
      assert.equal(seen2.has(prop), false, `duplicate CSS property "${prop}" across @keyframes in n2`)
      seen2.add(prop)
    }
  }
  assert.deepEqual([...seen2].sort(), ['opacity', 'rotate', 'translate'])

  // Assert n3 preserves skewed matrix(...) and omits conflicting position/rotation with explicit diagnostics
  const r3 = ok(await api.callTool('get_motion_context', { nodeId: 'n3', fileKey: 'k' }, {})).result
  assert.match(r3.css, /transform: matrix\(1, 0\.5, 0\.2, 1, 100, 0\)/)
  assert.doesNotMatch(r3.css, /@keyframes futureox-clip-1-n3-position/)
  assert.doesNotMatch(r3.css, /@keyframes futureox-clip-1-n3-rotation/)
  assert.ok(r3.diagnostics?.some(d => d.kind === 'css_property_conflict' && d.property === 'position' && d.nodeId === 'n3'))
  assert.ok(r3.diagnostics?.some(d => d.kind === 'css_property_conflict' && d.property === 'rotation' && d.nodeId === 'n3'))

  // Assert n4 prevents duplicate width/height and duplicate border-radius tracks with explicit diagnostics
  const r4 = ok(await api.callTool('get_motion_context', { nodeId: 'n4', fileKey: 'k' }, {})).result
  const blocks4 = extractKeyframePropertiesByBlock(r4.css)
  const seen4 = new Set()
  for (const block of blocks4) {
    for (const prop of block.props) {
      assert.equal(seen4.has(prop), false, `duplicate CSS property "${prop}" across @keyframes in n4`)
      seen4.add(prop)
    }
  }
  assert.ok(r4.diagnostics?.some(d => d.kind === 'css_property_conflict' && d.property === 'width' && d.nodeId === 'n4'))
  assert.ok(r4.diagnostics?.some(d => d.kind === 'css_property_conflict' && d.property === 'height' && d.nodeId === 'n4'))
  assert.ok(r4.diagnostics?.some(d => d.kind === 'css_property_conflict' && d.property === 'radii' && d.nodeId === 'n4'))
})

test('#7449 Code Connect rejects instanceOrigin & protected-page nodes, trims label/source/componentName, and validates live nodes in fallback mode', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-mcp-7449-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storePath = path.join(dir, 'code-connect-7449.json')

  const makeFixture = (useHost) => {
    const host = useHost ? createCodeConnectHost({ storePath: `${storePath}-${useHost}` }) : null
    const doc = {
      id: 'doc-1',
      name: 'Code Connect 7449',
      pages: [
        { id: 'page_main', name: 'Main', children: ['comp_main', 'comp_other', 'inst_outer', 'inst_of_lib'] },
        { id: 'page_ext_lib', name: 'ExtLib', children: ['comp_lib'] },
        { id: 'page_hidden', name: 'Internal', children: ['comp_hidden'] },
        { id: 'page_aux', name: 'Symbols', children: ['comp_aux'] },
      ],
      designSystem: {
        libraries: { lib1: { name: 'ExtLib', pageId: 'page_ext_lib', componentIds: ['comp_lib'] } },
        sketchContainers: {
          figDocument: { source: 'figma', internalPages: ['page_hidden'] },
          sketchAuxiliaryPages: { page_aux: 'Symbols' },
        },
      },
    }
    const nodes = {
      comp_main: { node: component('comp_main', 'CardBtn'), pageId: 'page_main' },
      comp_other: { node: component('comp_other', 'OtherBtn'), pageId: 'page_main' },
      inst_outer: { node: instance('inst_outer', 'comp_main'), pageId: 'page_main' },
      inst_nested_origin: {
        node: {
          ...instance('inst_nested_origin', 'comp_main'),
          instanceOrigin: { owner: 'inst_outer', key: 'nested_btn', source: 'comp_main' },
        },
        pageId: 'page_main',
      },
      inst_of_lib: { node: instance('inst_of_lib', 'comp_lib'), pageId: 'page_main' },
      comp_lib: { node: component('comp_lib', 'LibBtn'), pageId: 'page_ext_lib' },
      comp_hidden: { node: component('comp_hidden', 'HiddenBtn'), pageId: 'page_hidden' },
      comp_aux: { node: component('comp_aux', 'AuxBtn'), pageId: 'page_aux' },
    }
    const methods = [
      ...METHODS, 'page.list', 'context.get', 'variable.list', 'style.list',
      ...(useHost ? ['codeConnect.list', 'codeConnect.save', 'codeConnect.remove'] : []),
    ]
    const execute = async request => {
      const identity = { documentId: 'doc-1', session: 3, revision: 1 }
      if (request.method === 'document.get') return { ok: true, method: request.method, ...identity, result: doc }
      if (request.method === 'node.get') {
        const entry = nodes[request.params.id]
        return { ok: true, method: request.method, ...identity, result: entry ? { node: entry.node, pageId: entry.pageId } : { node: null } }
      }
      if (request.method === 'page.list') return { ok: true, method: request.method, ...identity, result: { pages: doc.pages } }
      if (request.method === 'node.find') {
        return { ok: true, method: request.method, ...identity, result: { nodes: Object.values(nodes).map(e => ({ ...e.node, pageId: e.pageId })), nextCursor: null } }
      }
      if (request.method === 'context.get') {
        const id = request.params.nodeIds?.[0] ?? 'inst_outer'
        return { ok: true, method: request.method, ...identity, result: { nodes: [{ id, name: nodes[id]?.node?.name ?? 'Node', kind: 'frame' }], rootIds: [id] } }
      }
      if (request.method === 'variable.list' || request.method === 'style.list') return { ok: true, method: request.method, ...identity, result: [] }
      if (useHost && request.method === 'codeConnect.list') return { ok: true, method: request.method, ...identity, result: await host.list('doc-1') }
      if (useHost && request.method === 'codeConnect.save') return { ok: true, method: request.method, ...identity, result: await host.save('doc-1', request.params) }
      if (useHost && request.method === 'codeConnect.remove') return { ok: true, method: request.method, ...identity, result: await host.remove('doc-1', request.params) }
      return { ok: false, method: request.method, ...identity, error: { code: 'missing', message: request.method } }
    }
    const api = new FigmaFacade({
      execute,
      scope: 'write',
      target: { documentId: 'doc-1', session: 3 },
      methods: methods.map(name => ({
        name, description: name, inputSchema: { type: 'object' },
        mutates: ['batch.apply', 'workspace.open', 'codeConnect.save', 'codeConnect.remove', 'plugin.run'].includes(name),
      })),
    })
    return { api, nodes }
  }

  for (const useHost of [false, true]) {
    const mode = useHost ? 'host' : 'fallback'
    const { api, nodes } = makeFixture(useHost)

    // 1. Volatile nested instance with instanceOrigin is rejected by add_code_connect_map and ignored by suggestions.
    const addOrigin = await api.callTool('add_code_connect_map', {
      nodeId: 'inst_nested_origin', fileKey: 'figma-file', source: 'src/Nested.tsx', componentName: 'Nested', label: 'React',
    }, {})
    assert.equal(addOrigin.ok, false, mode)
    assert.equal(addOrigin.error.code, 'not_a_component', mode)

    const suggOrigin = await api.callTool('get_code_connect_suggestions', { nodeId: 'inst_nested_origin' }, {})
    assert.equal(suggOrigin.ok, false, mode)
    assert.equal(suggOrigin.error.code, 'unsupported_remote_capability', mode)
    assert.deepEqual(suggOrigin.error.details.ignoredNodeIds, ['inst_nested_origin'])

    // 2. External library, Figma internal hidden, and Sketch auxiliary page masters are rejected.
    for (const protectedId of ['comp_lib', 'comp_hidden', 'comp_aux']) {
      const addProtected = await api.callTool('add_code_connect_map', {
        nodeId: protectedId, fileKey: 'figma-file', source: 'src/Protected.tsx', componentName: 'Protected', label: 'React',
      }, {})
      assert.equal(addProtected.ok, false, `${mode}:${protectedId}`)
      assert.equal(addProtected.error.code, 'not_found', `${mode}:${protectedId}`)

      const suggProtected = await api.callTool('get_code_connect_suggestions', { nodeId: protectedId }, {})
      assert.equal(suggProtected.ok, false, `${mode}:${protectedId}`)
      assert.equal(suggProtected.error.code, 'unsupported_remote_capability', `${mode}:${protectedId}`)
      assert.deepEqual(suggProtected.error.details.ignoredNodeIds, [protectedId])
    }

    // An instance on a user page pointing to an external library master remains mappable on the instance itself.
    const addInstOfLib = ok(await api.callTool('add_code_connect_map', {
      nodeId: 'inst_of_lib', fileKey: 'figma-file', source: 'src/LibBtn.tsx', componentName: 'LibBtn', label: 'React',
    }, {}))
    assert.equal(addInstOfLib.result.stored, true, mode)

    // 3. label / source / componentName are trimmed; 'React' vs 'React ' triggers mapping_conflict instead of duplicates.
    const trim1 = ok(await api.callTool('add_code_connect_map', {
      nodeId: 'comp_main', fileKey: 'figma-file', source: ' src/CardBtn.tsx ', componentName: ' CardBtn ', label: 'React',
    }, {}))
    assert.equal(trim1.result.mapping.label, 'React', mode)
    assert.equal(trim1.result.mapping.source, 'src/CardBtn.tsx', mode)
    assert.equal(trim1.result.mapping.componentName, 'CardBtn', mode)

    const trimConflict = await api.callTool('add_code_connect_map', {
      nodeId: 'comp_main', fileKey: 'figma-file', source: 'src/Different.tsx', componentName: 'Different', label: 'React ',
    }, {})
    assert.equal(trimConflict.ok, false, mode)
    assert.equal(trimConflict.error.code, 'mapping_conflict', mode)

    const trimSame = ok(await api.callTool('add_code_connect_map', {
      nodeId: 'comp_main', fileKey: 'figma-file', source: 'src/CardBtn.tsx', componentName: 'CardBtn', label: ' React ',
    }, {}))
    assert.equal(trimSame.result.unchanged, true, mode)

    const trimConfirm = ok(await api.callTool('send_code_connect_mappings', {
      fileKey: 'figma-file',
      mappings: [{ nodeId: 'comp_main', source: ' src/CardBtn.tsx ', componentName: 'CardBtn ', label: 'React ' }],
    }, {}))
    assert.equal(trimConfirm.result.confirmed, 1, mode)

    // 4. Live validation in BOTH fallback and host modes: detached frame & swapped instance report stale/invalid and cannot be confirmed.
    ok(await api.callTool('add_code_connect_map', {
      nodeId: 'inst_outer', fileKey: 'figma-file', source: 'src/OuterBtn.tsx', componentName: 'OuterBtn', label: 'React', snippet: '<OuterBtn />',
    }, {}))

    // Detach inst_outer into a plain frame.
    nodes.inst_outer = { node: { id: 'inst_outer', name: 'DetachedFrame', kind: 'frame' }, pageId: 'page_main' }
    const detachedMap = ok(await api.callTool('get_code_connect_map', { nodeId: 'inst_outer' }, {})).result
    assert.equal(detachedMap.mappings[0].stale, true, mode)
    assert.equal(detachedMap.mappings[0].invalid, true, mode)
    assert.equal(detachedMap.mappings[0].invalidReason, 'not_a_component', mode)

    const confirmDetached = await api.callTool('send_code_connect_mappings', {
      fileKey: 'figma-file',
      mappings: [{ nodeId: 'inst_outer', source: 'src/OuterBtn.tsx', componentName: 'OuterBtn', label: 'React' }],
    }, {})
    assert.equal(confirmDetached.ok, false, mode)
    assert.equal(confirmDetached.error.code, 'not_found', mode)
    assert.equal(confirmDetached.error.details.reason, 'not_a_component', mode)

    // Swap inst_outer to comp_other.
    nodes.inst_outer = { node: instance('inst_outer', 'comp_other'), pageId: 'page_main' }
    const swappedMap = ok(await api.callTool('get_code_connect_map', { nodeId: 'inst_outer' }, {})).result
    assert.equal(swappedMap.mappings[0].stale, true, mode)
    assert.equal(swappedMap.mappings[0].invalid, true, mode)
    assert.equal(swappedMap.mappings[0].invalidReason, 'component_mismatch', mode)

    const swappedSugg = ok(await api.callTool('get_code_connect_suggestions', { nodeId: 'inst_outer' }, {})).result
    assert.equal(swappedSugg.suggestions[0].status, 'unmapped', mode)
    assert.equal(swappedSugg.suggestions[0].source, null, mode)

    const confirmSwapped = await api.callTool('send_code_connect_mappings', {
      fileKey: 'figma-file',
      mappings: [{ nodeId: 'inst_outer', source: 'src/OuterBtn.tsx', componentName: 'OuterBtn', label: 'React' }],
    }, {})
    assert.equal(confirmSwapped.ok, false, mode)
    assert.equal(confirmSwapped.error.code, 'not_found', mode)
    assert.equal(confirmSwapped.error.details.reason, 'component_mismatch', mode)

    // get_design_context must not inject stale fallback/host Code Connect snippet on swapped instance.
    const ctx = ok(await api.callTool('get_design_context', {
      fileKey: fileKeyForDocument('doc-1'), nodeId: spokenNodeId('inst_outer', [{ id: 'page_main' }]), excludeScreenshot: true,
    }, {})).result
    assert.equal(ctx.code.includes('OuterBtn'), false, mode)
  }
})
