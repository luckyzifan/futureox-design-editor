import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { mkdtemp, chmod, realpath, rm } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

import { FigmaFacade, fileKeyForDocument, validateFigmaOperation } from '../src/figma-facade.mjs'
import { callRemoteFigmaTool } from '../src/figma-remote-tools.mjs'
import { admitModern, MODERN_PROTOCOL_VERSION, modernKeys } from '../src/modern-protocol.mjs'
import { getDesignPrompt } from '../src/prompts.mjs'
import { LocalWeaveRuntime, encodeRgbaPng } from '../src/figma-weave.mjs'
import { buildLocalDesignContext } from '../src/figma-design-context.mjs'
import { extractLoopbackFlags, startLoopbackFigmaMcp } from '../src/figma-http.mjs'
import { protectedPageIds, validArchivedComponents } from '../src/protected-pages.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'
import { DesignMcpServer, PROTOCOL_VERSION, ProtocolError } from '../src/server.mjs'
import { inspectMediaDimensions, loopbackHostAllowed } from '../src/figma-shared.mjs'
import { metadataXml, spokenNodeId } from '../src/figma-ids.mjs'
import { ArtifactResources, previewImage } from '../src/artifacts.mjs'
import { SocketDesignBackend } from '../src/socket-backend.mjs'
import { startLoopbackSketchMcp } from '../src/sketch-http.mjs'

const DOC_ID = 'doc-reg-1227'
const FILE_KEY = fileKeyForDocument(DOC_ID)
const SAMPLE_PNG = encodeRgbaPng(4, 4, Buffer.alloc(4 * 4 * 4, 200))
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG.toString('base64')}`

function makeFigmaFacade(handlers, { scope = 'write', methods, localWeave = false, weaveRuntime } = {}) {
  const defaultMethods = [
    'document.get', 'page.list', 'node.find', 'node.get', 'selection.get',
    'animation.list', 'animation.get', 'prototype.get', 'review.list',
    'batch.apply', 'svg.import', 'node.create',
  ]
  const list = methods ?? defaultMethods
  const calls = []
  let revision = 1
  const api = new FigmaFacade({
    scope,
    localWeave,
    weaveRuntime,
    assetBaseUrl: false,
    target: { documentId: DOC_ID, session: 1 },
    methods: list.map(name => ({ name, description: name, inputSchema: { type: 'object' } })),
    execute: async request => {
      calls.push(request)
      const handler = handlers[request.method]
      if (!handler) {
        return { ok: false, method: request.method, documentId: DOC_ID, session: 1, revision, error: { code: 'not_found', message: request.method } }
      }
      const res = await handler(request, { getRevision: () => revision, bumpRevision: () => { revision += 1; return revision } })
      if (res && typeof res.ok === 'boolean') return res
      return { ok: true, method: request.method, documentId: DOC_ID, session: 1, revision, result: res }
    },
  })
  return { api, calls, getRevision: () => revision }
}

// ============================================================================
// Issue #7758 regressions
// ============================================================================

test('#7758 get_motion_context blocks protected external library pages and allows visible user pages', async () => {
  const pageMain = 'page-main'
  const pageExt = 'page-ext-lib'
  const visibleNode = 'node-visible'
  const extNode = 'node-ext-secret'
  const doc = {
    id: DOC_ID,
    name: 'MotionDoc',
    pages: [
      { id: pageMain, name: 'Main', children: [visibleNode] },
      { id: pageExt, name: 'ExtLib', children: [extNode] },
    ],
    designSystem: {
      libraries: { libA: { name: 'External Kit', pageId: pageExt, componentIds: [extNode] } },
    },
  }
  const nodes = {
    [visibleNode]: { id: visibleNode, name: 'Card', kind: 'frame', pageId: pageMain },
    [extNode]: { id: extNode, name: 'SecretMaster', kind: 'frame', pageId: pageExt },
  }
  const clips = {
    clipExt: {
      id: 'clipExt', name: 'SecretClip', pageId: pageExt, durationMs: 300, delayMs: 0, repeat: 'once',
      tracks: [{ nodeId: extNode, keyframes: [{ timeMs: 0, value: { opacity: 0 } }, { timeMs: 300, value: { opacity: 1 } }] }],
    },
    clipMain: {
      id: 'clipMain', name: 'VisibleClip', pageId: pageMain, durationMs: 200, delayMs: 0, repeat: 'once',
      tracks: [{ nodeId: visibleNode, keyframes: [{ timeMs: 0, value: { opacity: 0 } }, { timeMs: 200, value: { opacity: 1 } }] }],
    },
  }
  const { api, calls } = makeFigmaFacade({
    'document.get': () => doc,
    'node.get': req => {
      const n = nodes[req.params.id]
      if (!n) return { ok: false, method: 'node.get', documentId: DOC_ID, session: 1, revision: 1, error: { code: 'not_found', message: 'missing' } }
      return { id: n.id, pageId: n.pageId, node: n }
    },
    'animation.list': () => ({ clips: Object.values(clips).map(c => ({ id: c.id, name: c.name, pageId: c.pageId })) }),
    'animation.get': req => clips[req.params.id],
    'prototype.get': () => ({ interactions: { [extNode]: [{ trigger: 'click', action: 'navigate' }] } }),
  })

  const denied = await api.callTool('get_motion_context', { fileKey: FILE_KEY, nodeId: extNode })
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'not_found')
  assert.equal(calls.some(c => c.method === 'animation.list' || c.method === 'animation.get' || c.method === 'prototype.get'), false)

  const allowed = await api.callTool('get_motion_context', { fileKey: FILE_KEY, nodeId: visibleNode })
  assert.equal(allowed.ok, true, JSON.stringify(allowed.error))
  assert.equal(allowed.result.clips.length, 1)
  assert.equal(allowed.result.clips[0].name, 'VisibleClip')
  assert.doesNotMatch(allowed.result.css, /SecretClip/)
})

test('#7758 add_code_connect_map rejects dangling instances and accepts empty snippet in fallback and host modes', async () => {
  const nodes = {
    'comp-live': { id: 'comp-live', name: 'Btn', component: { variants: {}, properties: {} } },
    'inst-live': { id: 'inst-live', name: 'BtnInst', instance: { componentId: 'comp-live' } },
    'inst-dangling': { id: 'inst-dangling', name: 'BrokenInst', instance: { componentId: '00000000-0000-4000-8000-000000000999' } },
    'plain-node': { id: 'plain-node', name: 'PlainRect' },
    'inst-to-plain': { id: 'inst-to-plain', name: 'BadTargetInst', instance: { componentId: 'plain-node' } },
  }
  const hostStore = new Map()
  for (const mode of ['fallback', 'host']) {
    hostStore.clear()
    const extraMethods = mode === 'host' ? ['codeConnect.list', 'codeConnect.save', 'codeConnect.remove'] : []
    const { api } = makeFigmaFacade({
      'document.get': () => ({ id: DOC_ID, pages: [{ id: 'p1', children: Object.keys(nodes) }] }),
      'node.get': req => {
        const n = nodes[req.params.id]
        if (!n) return { ok: false, method: 'node.get', documentId: DOC_ID, session: 1, revision: 1, error: { code: 'not_found', message: 'missing' } }
        return { id: n.id, pageId: 'p1', node: n }
      },
      'codeConnect.list': () => ({ mappings: [...hostStore.values()], catalogRevision: 1 }),
      'codeConnect.save': req => {
        const m = { ...req.params, snippet: req.params.snippet ?? '', confirmed: req.params.confirmed === true, confirmedRevision: req.params.confirmedRevision ?? null }
        hostStore.set(`${m.nodeId}\0${m.label}`, m)
        return { ok: true, method: 'codeConnect.save', documentId: DOC_ID, session: 1, revision: 1, result: { ok: true, mapping: m } }
      },
    }, { methods: ['document.get', 'node.get', ...extraMethods] })

    // Dangling instance MUST be rejected up front so it never enters an unconfirmable dead end
    const dangling = await api.callTool('add_code_connect_map', {
      fileKey: FILE_KEY, nodeId: 'inst-dangling', source: 'src/Btn.tsx', componentName: 'Btn', label: 'React',
    })
    assert.equal(dangling.ok, false, mode)
    assert.equal(dangling.error.code, 'not_found', mode)
    assert.equal(dangling.error.details?.reason, 'node_missing', mode)

    const badTarget = await api.callTool('add_code_connect_map', {
      fileKey: FILE_KEY, nodeId: 'inst-to-plain', source: 'src/Btn.tsx', componentName: 'Btn', label: 'React',
    })
    assert.equal(badTarget.ok, false, mode)
    assert.equal(badTarget.error.code, 'not_a_component', mode)

    // Suggestions also ignore dangling instances
    const sugg = await api.callTool('get_code_connect_suggestions', { fileKey: FILE_KEY, nodeId: 'inst-dangling' })
    assert.equal(sugg.ok, false, mode)
    assert.deepEqual(sugg.error.details?.ignoredNodeIds, ['inst-dangling'])

    // Empty snippet "" is schema-valid, stored, and confirmable by send_code_connect_mappings
    const addedEmpty = await api.callTool('add_code_connect_map', {
      fileKey: FILE_KEY, nodeId: 'inst-live', source: 'src/Btn.tsx', componentName: 'Btn', label: 'React', snippet: '',
    })
    assert.equal(addedEmpty.ok, true, `${mode}: ${JSON.stringify(addedEmpty.error)}`)
    assert.equal(addedEmpty.result.mapping.snippet, '', mode)

    const confirmed = await api.callTool('send_code_connect_mappings', {
      fileKey: FILE_KEY,
      mappings: [{ nodeId: 'inst-live', source: 'src/Btn.tsx', componentName: 'Btn', label: 'React' }],
    })
    assert.equal(confirmed.ok, true, `${mode}: ${JSON.stringify(confirmed.error)}`)
    assert.equal(confirmed.result.confirmed, 1, mode)

    // Non-string or >65536 snippet still rejected
    const badSnippet = await api.callTool('add_code_connect_map', {
      fileKey: FILE_KEY, nodeId: 'comp-live', source: 'src/Btn.tsx', componentName: 'Btn', label: 'React', snippet: 123,
    })
    assert.equal(badSnippet.ok, false, mode)
    assert.equal(badSnippet.error.code, 'invalid_params', mode)
  }
})

test('#7758 get_selection filters protected external library pages and nodes', async () => {
  const pageMain = 'page-main'
  const pageExt = 'page-ext'
  const visibleId = 'node-visible'
  const extId = 'node-ext'
  let selection = { pageId: pageExt, ids: [extId] }
  const doc = {
    id: DOC_ID,
    pages: [
      { id: pageMain, name: 'Main', children: [visibleId] },
      { id: pageExt, name: 'SecretLib', children: [extId] },
    ],
    designSystem: {
      libraries: { lib1: { name: 'SecretLib', pageId: pageExt, componentIds: [extId] } },
    },
  }
  const { api, calls } = makeFigmaFacade({
    'document.get': () => doc,
    'selection.get': () => selection,
    'node.get': req => ({
      id: req.params.id,
      name: req.params.id === extId ? 'SecretLibraryNode' : 'VisibleNode',
      kind: 'rectangle',
      pageId: req.params.id === extId ? pageExt : pageMain,
      node: { id: req.params.id, name: req.params.id === extId ? 'SecretLibraryNode' : 'VisibleNode', kind: 'rectangle' },
    }),
  })

  // Selection directly on protected page returns empty without leaking pageId, ids, or node summaries
  const res1 = await api.callTool('get_selection', {})
  assert.equal(res1.ok, true)
  assert.equal(res1.result.pageId, null)
  assert.deepEqual(res1.result.ids, [])
  assert.deepEqual(res1.result.nodes, [])
  assert.equal(calls.some(c => c.method === 'node.get'), false)

  // Mixed selection on user page still strips any protected node
  selection = { pageId: pageMain, ids: [extId, visibleId] }
  const res2 = await api.callTool('get_selection', {})
  assert.equal(res2.ok, true)
  assert.equal(res2.result.pageId, pageMain)
  assert.deepEqual(res2.result.ids, [visibleId])
  assert.deepEqual(res2.result.nodes.map(n => n.id), [visibleId])
})

test('#7758 callRemoteFigmaTool and facade.callTool fail closed on non-object args', async () => {
  const { api } = makeFigmaFacade({ 'document.get': () => ({ name: 'Doc' }) })
  const helpers = {
    failure: (method, code, message) => ({ ok: false, method, error: { code, message } }),
    done: (method, _id, result) => ({ ok: true, method, result }),
    identityOf: r => ({ documentId: r.documentId, session: r.session, revision: r.revision }),
  }
  for (const bad of ['garbage-string', null, [], 42, true]) {
    const direct = await callRemoteFigmaTool(api, 'whoami', bad, {}, helpers)
    assert.equal(direct.ok, false, `direct ${JSON.stringify(bad)}`)
    assert.equal(direct.error.code, 'invalid_params', `direct ${JSON.stringify(bad)}`)

    const viaFacade = await api.callTool('whoami', bad)
    assert.equal(viaFacade.ok, false, `facade ${JSON.stringify(bad)}`)
    assert.equal(viaFacade.error.code, 'invalid_params', `facade ${JSON.stringify(bad)}`)
  }
  assert.equal((await api.callTool('whoami', undefined)).ok, true)
  assert.equal((await api.callTool('whoami', {})).ok, true)
})

test('#7758 get_comments fails closed on non-advancing nextOffset without infinite loop', async () => {
  let reviewCalls = 0
  const { api } = makeFigmaFacade({
    'review.list': () => {
      reviewCalls += 1
      return {
        items: [{ id: 'r1', pageId: 'p1', kind: 'comment', resolved: false, position: { x: 0, y: 0 }, messages: [{ id: 'm1', author: 'A', text: 'hi', createdAt: 1 }] }],
        nextOffset: 0,
        total: 9999,
      }
    },
  })
  const res = await api.callTool('get_comments', { fileKey: FILE_KEY, resolved: false })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid_backend')
  assert.equal(reviewCalls, 1)
})

test('#7758 upload_assets blocks non-SVG scripts and protected external library page targets before batch.apply', async () => {
  const pageMain = 'page-main'
  const pageExt = 'page-ext'
  const extNode = 'node-ext'
  const doc = {
    id: DOC_ID,
    pages: [
      { id: pageMain, name: 'Main', children: ['node-ok'] },
      { id: pageExt, name: 'ExtLib', children: [extNode] },
    ],
    designSystem: {
      libraries: { lib1: { name: 'ExtLib', pageId: pageExt, componentIds: [extNode] } },
    },
  }
  const { api, calls, getRevision } = makeFigmaFacade({
    'document.get': () => doc,
    'node.get': req => ({ id: req.params.id, pageId: req.params.id === extNode ? pageExt : pageMain, node: { id: req.params.id } }),
    'batch.apply': (req, { bumpRevision }) => {
      const rev = bumpRevision()
      return {
        ok: true, method: 'batch.apply', documentId: DOC_ID, session: 1, revision: rev,
        result: { operations: req.params.operations.map(() => ({ result: { rootIds: ['svg-1'], id: 'img-1' } })) },
      }
    },
  })

  // 1. Non-SVG / script payloads rejected before any Design API call
  for (const badSvg of [
    'not-svg <script>alert(1)</script>',
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>',
  ]) {
    const res = await api.callTool('upload_assets', {
      fileKey: FILE_KEY,
      assets: [{ name: 'bad.svg', content: badSvg }],
    })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'invalid_params')
  }
  assert.equal(calls.length, 0)
  assert.equal(getRevision(), 1)

  // 2. Protected external library page targets rejected before batch.apply
  const validSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>'
  for (const targetArgs of [
    { nodeId: extNode },
    { currentPageId: pageExt },
    { nodeIds: [extNode] },
  ]) {
    const res = await api.callTool('upload_assets', {
      fileKey: FILE_KEY,
      ...targetArgs,
      assets: [{ name: 'ok.svg', content: validSvg }],
    })
    assert.equal(res.ok, false, JSON.stringify(targetArgs))
    assert.equal(res.error.code, 'not_found', JSON.stringify(targetArgs))
  }
  assert.equal(calls.some(c => c.method === 'batch.apply'), false)
  assert.equal(getRevision(), 1)
})

test('#7758 admitModern rejects empty extension names and unsafe websiteUrl/icons schemes', () => {
  const baseMeta = (overrides = {}) => ({
    _meta: {
      [modernKeys.version]: MODERN_PROTOCOL_VERSION,
      [modernKeys.capabilities]: {},
      [modernKeys.clientInfo]: { name: 'client', version: '1.0' },
      ...overrides,
    },
  })
  assert.throws(
    () => admitModern(baseMeta({ [modernKeys.capabilities]: { extensions: { 'io.mcp/': {} } } }), ProtocolError),
    { code: -32602 },
  )
  for (const badUrl of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd', 'vbscript:msgbox(1)']) {
    assert.throws(
      () => admitModern(baseMeta({ [modernKeys.clientInfo]: { name: 'c', version: '1', websiteUrl: badUrl } }), ProtocolError),
      { code: -32602 },
    )
    assert.throws(
      () => admitModern(baseMeta({ [modernKeys.clientInfo]: { name: 'c', version: '1', icons: [{ src: badUrl }] } }), ProtocolError),
      { code: -32602 },
    )
  }
  const ok = admitModern(baseMeta({
    [modernKeys.capabilities]: { extensions: { 'io.mcp/valid_ext': {} } },
    [modernKeys.clientInfo]: {
      name: 'c', version: '1',
      websiteUrl: 'https://example.com/docs',
      icons: [{ src: 'https://example.com/icon.png' }, { src: 'data:image/png;base64,iVBORw0KGgo=' }],
    },
  }), ProtocolError)
  assert.equal(ok.protocolVersion, MODERN_PROTOCOL_VERSION)
})

test('#7758 getDesignPrompt blocks prototype-inherited arguments from bypassing 16KB brief cap', () => {
  const inheritedBrief = Object.create({ brief: 'P'.repeat(25000) })
  assert.throws(() => getDesignPrompt('design_generation', inheritedBrief), /Unknown prompt or invalid arguments|Missing required prompt argument/)

  const inheritedNodeId = Object.create({ nodeId: 'N'.repeat(25000) })
  assert.throws(() => getDesignPrompt('design_to_code', inheritedNodeId), /Unknown prompt or invalid arguments/)

  // Also guard against Object.prototype pollution via own-property copy
  Object.defineProperty(Object.prototype, 'brief', { value: 'P'.repeat(25000), configurable: true, writable: true })
  try {
    assert.throws(() => getDesignPrompt('design_generation', {}), /Missing required prompt argument/)
  } finally {
    delete Object.prototype.brief
  }
})

// ============================================================================
// Issue #7933 regressions
// ============================================================================

test('#7933 figma-weave-tools localFields permits inline SVG content and acknowledgedCost', async () => {
  const runtime = new LocalWeaveRuntime()
  const { api } = makeFigmaFacade({ 'document.get': () => ({ id: DOC_ID }) }, { localWeave: true, weaveRuntime: runtime })
  const uploaded = await api.callTool('weave_upload_asset', {
    recipeId: 'local:asset-inspect',
    fileName: 'icon.svg',
    content: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>',
  })
  assert.equal(uploaded.ok, true, JSON.stringify(uploaded.error))
  assert.equal(uploaded.result.mimeType, 'image/svg+xml')

  const ran = await api.callTool('weave_run_tool', {
    toolId: 'local:asset-inspect',
    inputs: { assetId: uploaded.result.assetId },
    acknowledgedCost: 0,
  })
  assert.equal(ran.ok, true, JSON.stringify(ran.error))
  assert.equal(ran.result.runs[0].status, 'completed')

  const badCost = await api.callTool('weave_run_tool', {
    toolId: 'local:asset-inspect',
    inputs: { assetId: uploaded.result.assetId },
    acknowledgedCost: Infinity,
  })
  assert.equal(badCost.ok, false)
  assert.equal(badCost.error.code, 'invalid_params')

  const conflictSrc = await api.callTool('weave_upload_asset', {
    recipeId: 'local:asset-inspect',
    content: '<svg/>',
    dataUrl: SAMPLE_PNG_DATA_URL,
  })
  assert.equal(conflictSrc.ok, false)
  assert.equal(conflictSrc.error.code, 'invalid_params')
  runtime.close()
})

test('#7933 LocalWeaveRuntime catches runModel RangeError, rejects numberOfRuns > maxRuns, and checks recipeId/reportType', async () => {
  const runtime = new LocalWeaveRuntime({ maxRuns: 2 })

  // 2a. Out-of-bounds local:png-crop returns structured failed prediction instead of throwing RangeError
  const cropFail = await runtime.runModel({
    id: 'local:png-crop',
    input: { dataUrl: SAMPLE_PNG_DATA_URL, x: 10, y: 10, width: 4, height: 4 },
  })
  assert.equal(cropFail.ok, true)
  assert.equal(cropFail.result.status, 'failed')
  assert.equal(cropFail.result.output, null)
  assert.equal(typeof cropFail.result.error, 'string')

  // 2b. numberOfRuns > maxRuns rejected up front (no self-eviction)
  const tooManyRuns = await runtime.runTool({
    recipeId: 'local:png-resize',
    inputs: { dataUrl: SAMPLE_PNG_DATA_URL, width: 2, height: 2 },
    numberOfRuns: 3,
    async: true,
    deferMs: 500,
  })
  assert.equal(tooManyRuns.ok, false)
  assert.equal(tooManyRuns.error.code, 'invalid_params')
  assert.equal(runtime.runs.size, 0)

  // 2c. cancelToolRun rejects mismatched recipeId without cancelling the run
  const started = await runtime.runTool({
    recipeId: 'local:png-resize',
    inputs: { dataUrl: SAMPLE_PNG_DATA_URL, width: 2, height: 2 },
    async: true,
    deferMs: 800,
  })
  assert.equal(started.ok, true)
  const runId = started.result.runIds[0]
  const wrongCancel = runtime.cancelToolRun({ recipeId: 'local:png-crop', runIds: [runId] })
  assert.equal(wrongCancel.ok, false)
  assert.equal(wrongCancel.error.code, 'invalid_params')
  assert.equal(runtime.runs.get(runId).status, 'running')
  const rightCancel = runtime.cancelToolRun({ recipeId: 'local:png-resize', runIds: [runId] })
  assert.equal(rightCancel.ok, true)
  assert.deepEqual(rightCancel.result.cancelledRunIds, [runId])

  // 2d. requestReport status rejects mismatched reportType
  const created = runtime.requestReport({ action: 'request', reportType: 'credit_usage' })
  assert.equal(created.ok, true)
  const mismatchedReport = runtime.requestReport({
    action: 'status',
    reportId: created.result.reportId,
    reportType: 'local_diagnostics',
  })
  assert.equal(mismatchedReport.ok, false)
  assert.equal(mismatchedReport.error.code, 'invalid_params')
  const matchedReport = runtime.requestReport({
    action: 'status',
    reportId: created.result.reportId,
    reportType: 'credit_usage',
  })
  assert.equal(matchedReport.ok, true)
  assert.equal(matchedReport.result.reportType, 'credit_usage')
  runtime.close()
})

test('#7933 validateFigmaOperation enforces strict field types for id, name, text, visible, locked, fills, and pageId', () => {
  assert.notEqual(validateFigmaOperation({ op: 'create', kind: 'rectangle', id: 123 }), null)
  assert.notEqual(validateFigmaOperation({ op: 'update', nodeId: 'n1', name: { bad: 1 } }), null)
  assert.notEqual(validateFigmaOperation({ op: 'update', nodeId: 'n1', text: 99 }), null)
  assert.notEqual(validateFigmaOperation({ op: 'update', nodeId: 'n1', visible: 'yes' }), null)
  assert.notEqual(validateFigmaOperation({ op: 'update', nodeId: 'n1', locked: 42 }), null)
  assert.notEqual(validateFigmaOperation({ op: 'update', nodeId: 'n1', fills: 'not-array' }), null)
  assert.notEqual(validateFigmaOperation({ op: 'update', nodeId: 'n1', fills: ['bad-paint'] }), null)
  assert.notEqual(validateFigmaOperation({ op: 'select', nodeIds: ['n1'], pageId: [] }), null)

  assert.equal(validateFigmaOperation({ op: 'create', kind: 'rectangle', id: 'rect-1', name: 'Box', visible: true, fills: [{ kind: 'solid', color: '#ff0000' }] }), null)
  assert.equal(validateFigmaOperation({ op: 'update', nodeId: 'n1', name: 'Title', text: 'Hello', visible: false, locked: true, fills: [] }), null)
  assert.equal(validateFigmaOperation({ op: 'select', nodeIds: ['n1'], pageId: 'page-1' }), null)
})

test('#7933 figma-design-context preserves flex fr weight and avoids invalid minmax(min > max) for fixed tracks', () => {
  const built = buildLocalDesignContext({
    context: {
      page: { id: 'p1', name: 'Page' },
      rootIds: ['g1'],
      nodes: [{
        id: 'g1', name: 'Grid', kind: 'frame', parentId: null,
        geometry: { width: 600, height: 300, transform: [1, 0, 0, 1, 0, 0] },
        layout: {
          mode: 'grid', columns: 3, gap: 8, lineGap: 8, padding: [0, 0, 0, 0],
          gridColumns: [
            { mode: 'flex', value: 2, max: 300 },
            { mode: 'fixed', value: 200, min: 250 },
            { mode: 'fixed', value: 200, max: 150 },
          ],
          gridRows: [{ mode: 'fixed', value: 32, min: 24, max: 64 }],
        },
      }],
    },
  })
  const node = built.tree.roots[0]
  assert.ok(node.classes.includes('grid-cols-[minmax(0px,2fr)_250px_150px]'), JSON.stringify(node.classes))
  assert.ok(node.classes.includes('grid-rows-[minmax(24px,64px)]'), JSON.stringify(node.classes))
  assert.equal(node.classes.some(c => c.includes('minmax(250px,200px)') || c.includes('minmax(200px,150px)')), false)
  assert.ok(built.unmapped.some(u => u.field === 'layout.gridColumns' && /max cap/i.test(u.reason)))
})

test('#7933 figma-http rejects leading-zero and duplicate --port flags and SseStream handles response errors', async t => {
  assert.throws(() => extractLoopbackFlags(['--port', '03845']), /--port/)
  assert.throws(() => extractLoopbackFlags(['--port=0080']), /--port/)
  assert.throws(() => extractLoopbackFlags([], '03845'), /--port/)
  assert.throws(() => extractLoopbackFlags(['--port', '3845', '--port', '3846']), /once/)
  assert.throws(() => extractLoopbackFlags(['--port=3845', '--port=3846']), /once/)
  assert.equal(extractLoopbackFlags(['--port', '0']).port, 0)
  assert.equal(extractLoopbackFlags(['--port', '3845']).port, 3845)

  // Verify live SSE connection tears down cleanly if client aborts abruptly (error/close)
  const token = 'test-token-1234567890'
  const backend = {
    listTools: async () => [],
    callTool: async () => ({ ok: true, result: {} }),
  }
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  t.after(() => server.close())
  const initRes = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'sse-test', version: '1' } },
    }),
  })
  assert.equal(initRes.status, 200)
  const sid = initRes.headers.get('mcp-session-id')
  const controller = new AbortController()
  const sseRes = await fetch(server.url, {
    method: 'GET',
    headers: { accept: 'text/event-stream', authorization: `Bearer ${token}`, 'mcp-session-id': sid },
    signal: controller.signal,
  })
  assert.equal(sseRes.status, 200)
  controller.abort()
  await delay(30)
  // Re-attaching a new SSE stream succeeds after the previous stream closed/errored
  const controller2 = new AbortController()
  const sseRes2 = await fetch(server.url, {
    method: 'GET',
    headers: { accept: 'text/event-stream', authorization: `Bearer ${token}`, 'mcp-session-id': sid },
    signal: controller2.signal,
  })
  assert.equal(sseRes2.status, 200)
  controller2.abort()
})

// ============================================================================
// Issue #7934 regressions
// ============================================================================

test('#7934 validArchivedComponents accepts boolean componentSet:true across layer-tree and comments', async () => {
  const archivedDoc = {
    id: DOC_ID,
    name: 'ArchivedSetDoc',
    nodeCount: 4,
    pages: [{ id: 'p1', name: 'Page 1', children: ['frame-1'] }],
    nodes: {
      'frame-1': { id: 'frame-1', name: 'Card', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 100, height: 100, children: ['rect-1'] },
      'rect-1': { id: 'rect-1', name: 'Rect', kind: 'rectangle', transform: [1, 0, 0, 1, 0, 0], width: 20, height: 20, children: [] },
      'vset-archived': { id: 'vset-archived', name: 'ArchivedSet', kind: 'frame', componentSet: true, children: ['variant-1'] },
      'variant-1': { id: 'variant-1', name: 'Variant', kind: 'frame', component: { variants: { State: 'Default' } }, children: [] },
    },
  }
  assert.equal(validArchivedComponents(archivedDoc, new Set(['frame-1', 'rect-1'])), true)
  // Invalid componentSet object or null component still rejected
  assert.equal(validArchivedComponents({ nodeCount: 1, nodes: { bad: { id: 'bad', kind: 'frame', children: [], componentSet: {} } } }, new Set()), false)
  assert.equal(validArchivedComponents({ nodeCount: 1, nodes: { bad: { id: 'bad', kind: 'frame', children: [], component: null, componentSet: true } } }, new Set()), false)

  const review = {
    id: 'rev-1', pageId: 'p1', nodeId: 'rect-1', kind: 'comment', resolved: false,
    position: { x: 1, y: 1 }, messages: [{ id: 'm1', author: 'A', text: 'Note', createdAt: 10 }],
  }
  const operation = {
    target: { documentId: DOC_ID, session: 1 },
    scope: 'read',
    listTools: () => [{ name: 'design_document_get' }, { name: 'design_review_list' }],
    callTool: async name => {
      if (name === 'design_document_get') return { ok: true, documentId: DOC_ID, session: 1, revision: 5, result: archivedDoc }
      if (name === 'design_review_list') return { ok: true, documentId: DOC_ID, session: 1, revision: 5, result: { items: [review], total: 1, nextOffset: null } }
      return { ok: false, error: { code: 'unsupported' } }
    },
  }
  const sketch = new SketchCompatibilityBackend({ connect: async () => operation })
  const tree = await sketch.callTool('get_layer_tree_summary', {})
  assert.equal(tree.ok, true, JSON.stringify(tree.error))
  const comments = await sketch.callTool('get_comments', { frameID: 'frame-1' })
  assert.equal(comments.ok, true, JSON.stringify(comments.error))
  assert.equal(comments.result.threads.length, 1)
  const overview = await sketch.callTool('get_document_info', {})
  assert.equal(overview.ok, true, JSON.stringify(overview.error))
})

test('#7934 sketch-compat rejects plain orphans, excludes hidden external library pages from limits, and gates run_code + monotonic revision', async () => {
  // 2a. Plain orphan node rejected by get_document_info
  const orphanDoc = {
    id: DOC_ID, name: 'OrphanDoc', nodeCount: 2,
    pages: [{ id: 'p1', name: 'P1', children: ['f1'] }],
    nodes: {
      f1: { id: 'f1', name: 'F1', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 10, height: 10, children: [] },
      orphan: { id: 'orphan', name: 'Orphan', kind: 'rectangle', children: [] },
    },
  }
  const orphanBackend = new SketchCompatibilityBackend({
    connect: async () => ({
      target: { documentId: DOC_ID, session: 1 }, scope: 'read',
      listTools: () => [{ name: 'design_document_get' }],
      callTool: async () => ({ ok: true, documentId: DOC_ID, session: 1, revision: 1, result: orphanDoc }),
    }),
  })
  const orphanInfo = await orphanBackend.callTool('get_document_info', {})
  assert.equal(orphanInfo.ok, false)
  assert.equal(orphanInfo.error.code, 'invalid_document_snapshot')

  // 2b. >64 total pages where extras are hidden external library pages MUST NOT hit document_limit
  const pages = [{ id: 'p-main', name: 'Main', children: ['f-main'] }]
  const nodes = { 'f-main': { id: 'f-main', name: 'MainFrame', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 10, height: 10, children: [] } }
  const libraries = {}
  for (let i = 0; i < 70; i += 1) {
    const pid = `ext-page-${i}`
    const nid = `ext-node-${i}`
    pages.push({ id: pid, name: `Lib ${i}`, children: [nid] })
    nodes[nid] = { id: nid, name: `LibComp ${i}`, kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 10, height: 10, children: [] }
    libraries[`lib-${i}`] = { name: `Lib ${i}`, pageId: pid }
  }
  const manyLibDoc = { id: DOC_ID, name: 'ManyLibs', nodeCount: Object.keys(nodes).length, pages, nodes, designSystem: { libraries } }
  const manyLibBackend = new SketchCompatibilityBackend({
    connect: async () => ({
      target: { documentId: DOC_ID, session: 1 }, scope: 'read',
      listTools: () => [{ name: 'design_document_get' }],
      callTool: async () => ({ ok: true, documentId: DOC_ID, session: 1, revision: 1, result: manyLibDoc }),
    }),
  })
  const manyLibInfo = await manyLibBackend.callTool('get_document_info', {})
  assert.equal(manyLibInfo.ok, true, JSON.stringify(manyLibInfo.error))
  assert.equal(manyLibInfo.result.pages.length, 1)

  // 2c. run_code requires design_document_get grant AND rejects backward revision
  const noReadWrite = new SketchCompatibilityBackend({
    connect: async () => ({
      target: { documentId: DOC_ID, session: 1 }, scope: 'write',
      listTools: () => [],
      execute: async () => ({ ok: true, documentId: DOC_ID, session: 1, revision: 2, result: {} }),
      callTool: async () => ({ ok: false, error: { code: 'unsupported' } }),
    }),
  })
  assert.equal((await noReadWrite.listTools()).some(t => t.name === 'run_code'), false)
  const deniedRun = await noReadWrite.callTool('run_code', { code: 'return 1' })
  assert.equal(deniedRun.ok, false)
  assert.equal(deniedRun.error.code, 'unsupported_method')

  const backwardRev = new SketchCompatibilityBackend({
    connect: async () => ({
      target: { documentId: DOC_ID, session: 1 }, scope: 'write',
      listTools: () => [{ name: 'design_document_get' }],
      callTool: async () => ({ ok: true, documentId: DOC_ID, session: 1, revision: 10, result: { id: DOC_ID } }),
      execute: async () => ({ ok: true, documentId: DOC_ID, session: 1, revision: 9, result: {} }),
    }),
  })
  const regressed = await backwardRev.callTool('run_code', { code: 'return 1' })
  assert.equal(regressed.ok, false)
  assert.equal(regressed.error.code, 'invalid_tool_response')
})

test('#7934 get_design_assets excludes external library symbols and templates from top-level doc.libraries', async () => {
  const snapshot = {
    id: DOC_ID,
    name: 'TopLibDoc',
    nodeCount: 4,
    libraries: {
      extKit: { name: 'ExtKit', pageId: 'page-ext', componentIds: ['ext-sym-on-main'] },
    },
    pages: [
      { id: 'page-main', name: 'Main', children: ['local-sym', 'ext-sym-on-main'] },
      { id: 'page-ext', name: 'ExtPage', children: ['ext-sym-on-lib', 'ext-tmpl-on-lib'] },
    ],
    nodes: {
      'local-sym': { id: 'local-sym', name: 'LocalButton', kind: 'frame', component: { variants: {} }, children: [] },
      'ext-sym-on-main': { id: 'ext-sym-on-main', name: 'ForeignMainSym', kind: 'frame', component: { variants: {} }, children: [] },
      'ext-sym-on-lib': { id: 'ext-sym-on-lib', name: 'ForeignLibSym', kind: 'frame', component: { variants: {} }, children: [] },
      'ext-tmpl-on-lib': { id: 'ext-tmpl-on-lib', name: 'ForeignLibTemplate', kind: 'frame', sketchTemplate: true, graphic: false, children: [] },
    },
  }
  const backend = new SketchCompatibilityBackend({
    connect: async () => ({
      target: { documentId: DOC_ID, session: 1 }, scope: 'read',
      listTools: () => [{ name: 'design_document_get' }, { name: 'design_component_list' }],
      callTool: async () => ({ ok: true, documentId: DOC_ID, session: 1, revision: 2, result: snapshot }),
    }),
  })
  const syms = await backend.callTool('get_design_assets', { kind: 'symbol' })
  assert.equal(syms.ok, true, JSON.stringify(syms.error))
  assert.deepEqual(syms.result.items, [{ id: 'local-sym', name: 'LocalButton' }])

  const tmpls = await backend.callTool('get_design_assets', { kind: 'frame-template' })
  assert.equal(tmpls.ok, true, JSON.stringify(tmpls.error))
  assert.deepEqual(tmpls.result.items, [])
})

// ============================================================================
// Issue #7953 regressions
// ============================================================================

test('#7953 DesignMcpServer masks raw host FS errors and enforces assertBackendSession on prompts and resource templates', async t => {
  const terminal = new AbortController()
  const descriptor = { name: 'design_inspect', description: 'Inspect', inputSchema: { type: 'object', properties: {} } }
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
  const messages = []
  let buf = ''
  output.on('data', chunk => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      messages.push(JSON.parse(buf.slice(0, idx)))
      buf = buf.slice(idx + 1)
    }
  })
  const server = new DesignMcpServer({
    input, output, diagnostics,
    backend: {
      terminalSignal: terminal.signal,
      listTools: async () => [descriptor],
      callTool: async () => {
        throw Object.assign(
          new Error("ENOENT: no such file or directory, open '/Users/Apple/PrivateVault/client-roadmap.fd'"),
          { code: 'ENOENT' },
        )
      },
    },
  }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy(); diagnostics.destroy() })
  const send = msg => input.write(JSON.stringify(msg) + '\n')
  const waitFor = async count => {
    const end = Date.now() + 1000
    while (messages.length < count) {
      if (Date.now() > end) throw new Error(`Timed out waiting for ${count} messages`)
      await delay(2)
    }
    return messages.at(-1)
  }

  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '1' } } })
  await waitFor(1)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })

  // Unclassified FS error must NOT leak host absolute path
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: descriptor.name, arguments: {} } })
  const callRes = await waitFor(2)
  assert.equal(callRes.result.isError, true)
  assert.equal(callRes.result.structuredContent.error.code, 'BACKEND_ERROR')
  assert.equal(callRes.result.structuredContent.error.message, 'Design operation failed')
  assert.equal(callRes.result.content[0].text.includes('/Users/Apple/PrivateVault'), false)

  // After terminalSignal aborts, prompts/list, prompts/get, and resources/templates/list must fail closed
  terminal.abort()
  send({ jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} })
  assert.equal((await waitFor(3)).error.code, -32000)
  send({ jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'create_design_system_rules' } })
  assert.equal((await waitFor(4)).error.code, -32000)
  send({ jsonrpc: '2.0', id: 5, method: 'resources/templates/list', params: {} })
  assert.equal((await waitFor(5)).error.code, -32000)
})

test('#7953 sketch-symbol-overrides gives outer instance propertyValues precedence over nested inner defaults', async () => {
  const nodes = {
    'outer-inst': {
      id: 'outer-inst', name: 'OuterCard', kind: 'frame', pageId: 'p1', parentId: 'p1',
      instance: {
        componentId: 'card-master',
        overrides: {},
        propertyValues: { labelProp: 'OUTER_OVERRIDE' },
      },
      children: [],
    },
    'inner-inst-master': {
      id: 'inner-inst-master', name: 'BtnSlot', kind: 'frame', parentId: 'card-master', componentKey: 'btn-slot',
      instance: {
        componentId: 'btn-master',
        overrides: {},
        propertyValues: { labelProp: 'INNER_DEFAULT' },
      },
      children: [],
    },
    'btn-label-master': {
      id: 'btn-label-master', name: 'Label', kind: 'text', text: 'SourceLabel', parentId: 'btn-master', componentKey: 'label-key',
      children: [],
    },
  }
  const components = {
    'card-master': {
      id: 'card-master',
      component: {
        properties: { labelProp: { kind: 'text', targetKey: 'btn-slot/label-key' } },
      },
      children: ['inner-inst-master'],
      template: { 'btn-slot': 'inner-inst-master' },
    },
    'btn-master': {
      id: 'btn-master',
      component: {
        properties: { labelProp: { kind: 'text', targetKey: 'label-key' } },
      },
      children: ['btn-label-master'],
      template: { 'label-key': 'btn-label-master' },
    },
  }
  const sketch = new SketchCompatibilityBackend({
    connect: async () => ({
      target: { documentId: DOC_ID, session: 1 }, scope: 'read',
      listTools: () => [{ name: 'design_document_get' }, { name: 'design_node_get' }, { name: 'design_component_get' }],
      callTool: async (method, req) => {
        if (method === 'design_document_get') return { ok: true, documentId: DOC_ID, session: 1, revision: 3, result: { id: DOC_ID, pages: [{ id: 'p1', children: ['outer-inst'] }] } }
        if (method === 'design_node_get') {
          const n = nodes[req.params.id]
          return { ok: true, documentId: DOC_ID, session: 1, revision: 3, result: { node: n, parentId: n.parentId, pageId: n.pageId } }
        }
        if (method === 'design_component_get') {
          return { ok: true, documentId: DOC_ID, session: 1, revision: 3, result: components[req.params.componentId] }
        }
        return { ok: false, error: { code: 'unsupported' } }
      },
    }),
  })
  const res = await sketch.callTool('get_symbol_overrides', {
    targetDocumentID: DOC_ID, instanceID: 'outer-inst', expectedSession: 1, expectedRevision: 3,
  })
  assert.equal(res.ok, true, JSON.stringify(res.error))
  const labelRow = res.result.rows.find(r => r.sourceLayerID === 'btn-label-master' && r.property === 'stringValue')
  assert.ok(labelRow)
  assert.equal(labelRow.storedValue, 'OUTER_OVERRIDE')
  assert.equal(labelRow.storedText, 'OUTER_OVERRIDE')

  // Without outer override, inner nested propertyValues still applies
  delete nodes['outer-inst'].instance.propertyValues.labelProp
  const resInner = await sketch.callTool('get_symbol_overrides', {
    targetDocumentID: DOC_ID, instanceID: 'outer-inst', expectedSession: 1, expectedRevision: 3,
  })
  assert.equal(resInner.ok, true)
  const innerRow = resInner.result.rows.find(r => r.sourceLayerID === 'btn-label-master' && r.property === 'stringValue')
  assert.equal(innerRow.storedValue, 'INNER_DEFAULT')
})

test('#7953 figma-shared rejects leading-zero loopback ports and parses SVG attrs containing <!-- inside quotes', () => {
  assert.equal(loopbackHostAllowed('localhost:03845'), false)
  assert.equal(loopbackHostAllowed('127.0.0.1:00080'), false)
  assert.equal(loopbackHostAllowed('[::1]:080'), false)
  assert.equal(loopbackHostAllowed('localhost:3845'), true)
  assert.equal(loopbackHostAllowed('127.0.0.1:80'), true)

  const svg = Buffer.from('<svg data-note="a <!-- b" width="240" height="120" viewBox="0 0 240 120"><!-- ok --></svg>', 'utf8')
  assert.deepEqual(inspectMediaDimensions(svg, 'image/svg+xml', { allowSvg: true }), { width: 240, height: 120 })
})

test('#7953 spokenNodeId avoids collision between non-GUID page and child local id 0:1', async () => {
  const pages = [{ id: 'page-alpha', name: 'Alpha' }]
  const pageSpoken = spokenNodeId('page-alpha', pages)
  const childSpoken = spokenNodeId('0:1', pages)
  assert.equal(pageSpoken, '0:1')
  assert.notEqual(childSpoken, '0:1')

  const xml = metadataXml([
    { id: pageSpoken, name: 'Alpha', type: 'canvas' },
    { id: childSpoken, parentId: pageSpoken, name: 'Rect', kind: 'rectangle', width: 40, height: 20 },
  ])
  assert.match(xml, new RegExp(`<canvas id="0:1" name="Alpha"><rectangle id="${childSpoken}"`))

  // Round-trip via FigmaFacade.resolveNode finds local node '0:1'
  const { api } = makeFigmaFacade({
    'document.get': () => ({ id: DOC_ID, pages }),
    'page.list': () => ({ pages }),
    'node.find': () => ({ nodes: [{ id: '0:1', name: 'Rect', kind: 'rectangle', pageId: 'page-alpha' }], nextCursor: null }),
  })
  const resolved = await api.resolveNode(childSpoken, {}, { documentId: DOC_ID, session: 1, revision: 1 })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.localId, '0:1')
})

// ============================================================================
// Issue #7971 regressions
// ============================================================================

test('#7971 artifacts.mjs validates PNG/JPEG/WEBP magic headers and bounds metadata.screenshot under metadataBytes', () => {
  const fakePngBase64 = Buffer.from('THIS_IS_PLAIN_TEXT_NOT_A_PNG_FILE', 'utf8').toString('base64')
  const fakePreviewResp = {
    ok: true, method: 'preview.capture', documentId: DOC_ID, session: 1, revision: 1,
    result: {
      format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 4, height: 4,
      dataUrl: `data:image/png;base64,${fakePngBase64}`,
    },
  }
  assert.equal(previewImage(fakePreviewResp), undefined)
  assert.throws(() => new ArtifactResources().prepare(fakePreviewResp), { code: 'artifact_unavailable' })

  // Nested screenshot with non-image bytes also rejected
  const fakeNestedShot = {
    ok: true, method: 'get_design_context', documentId: DOC_ID, session: 1, revision: 1,
    result: {
      format: 'futureox.design-context.v1',
      screenshot: { format: 'futureox.design-preview.v1', mimeType: 'image/png', dataUrl: `data:image/png;base64,${fakePngBase64}` },
    },
  }
  assert.equal(previewImage(fakeNestedShot), undefined)
  assert.throws(() => new ArtifactResources().prepare(fakeNestedShot), { code: 'artifact_unavailable' })

  // Real PNG magic accepted, and oversized nested fields on metadata.screenshot are trimmed/dropped to respect metadataBytes
  const validWithHugeScreenshot = {
    ok: true, method: 'get_design_context', documentId: DOC_ID, session: 1, revision: 2,
    result: {
      format: 'futureox.design-context.v1',
      screenshot: {
        format: 'futureox.design-preview.v1',
        mimeType: 'image/png',
        width: 4,
        height: 4,
        hugeNested: { payload: 'X'.repeat(1200) },
        dataUrl: SAMPLE_PNG_DATA_URL,
      },
    },
  }
  const store = new ArtifactResources()
  const preparedTight = store.prepare(validWithHugeScreenshot, { metadataBytes: 512 })
  assert.ok(Buffer.byteLength(JSON.stringify(preparedTight.value.result)) <= 512)
  assert.equal(JSON.stringify(preparedTight.value.result).includes('hugeNested'), false)
  // Full original metadata including hugeNested is still retrievable via $metadata resource
  preparedTight.commit()
  const metaRef = preparedTight.value.result.resources.find(r => r.field === '$metadata')
  assert.ok(metaRef)
  const restored = JSON.parse(store.read(metaRef.uri).contents[0].text)
  assert.equal(restored.screenshot.hugeNested.payload.length, 1200)

  // Even under very small metadataBytes (200), screenshot nested bloat is completely stripped from inline metadata
  const preparedTiny = store.prepare(validWithHugeScreenshot, { metadataBytes: 200 })
  assert.equal(preparedTiny.value.result.screenshot, undefined)
  assert.equal(JSON.stringify(preparedTiny.value.result).includes('hugeNested'), false)
})

test('#7971 sketch-layer-preview classifies empty PNG as invalid_preview_snapshot and forwards documentId/session', async () => {
  const capturedCalls = []
  const target = { documentId: DOC_ID, session: 9 }
  const operation = {
    target,
    listTools: () => [{ name: 'design_document_get' }, { name: 'design_node_get' }, { name: 'design_preview_capture' }],
    callTool: async (name, req) => {
      capturedCalls.push([name, req])
      if (name === 'design_document_get') return { ok: true, ...target, revision: 4, result: { id: DOC_ID, pages: [{ id: 'p1' }] } }
      if (name === 'design_node_get') return { ok: true, ...target, revision: 4, result: { id: 'layer-1', node: { id: 'layer-1' }, pageId: 'p1' } }
      if (name === 'design_preview_capture') {
        return {
          ok: true, ...target, revision: 4,
          result: {
            ...target, revision: 4, format: 'futureox.design-preview.v1', pageId: 'p1', nodeIds: ['layer-1'],
            target: 'selection', mimeType: 'image/png', width: 4, height: 4, scale: 1, requestedScale: 1,
            bytes: 1, contentsOnly: true, renderer: 'product-cpu-export', screenshot: false, backend: 'cpu',
            dataUrl: 'data:image/png;base64,',
          },
        }
      }
      return { ok: false, error: { code: 'unsupported' } }
    },
  }
  const sketch = new SketchCompatibilityBackend({ connect: async () => operation })
  const res = await sketch.callTool('get_screenshot', { layerID: 'layer-1' })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid_preview_snapshot')
  assert.equal(capturedCalls.length, 3)
  for (const [, req] of capturedCalls) {
    assert.equal(req.documentId, DOC_ID)
    assert.equal(req.session, 9)
  }
})

test('#7971 SocketDesignBackend caps huge error message/code, ignores post-close data, and guards cancel writes', async t => {
  // 1. Live AF_UNIX socket round-trip with 200,000-byte error.message and 5,010-byte error.code
  if (process.platform !== 'win32') {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-mcp-7971-')))
    await chmod(dir, 0o700)
    const sockPath = path.join(dir, 'bridge.sock')
    const sockets = new Set()
    const server = net.createServer(conn => {
      sockets.add(conn)
      conn.on('close', () => sockets.delete(conn))
      let buf = ''
      conn.on('data', chunk => {
        buf += chunk.toString('utf8')
        let nl
        while ((nl = buf.indexOf('\n')) !== -1) {
          const msg = JSON.parse(buf.slice(0, nl))
          buf = buf.slice(nl + 1)
          if (msg.method === 'capabilities') {
            conn.write(JSON.stringify({
              id: msg.id,
              result: {
                protocolVersion: 1, sessionId: 'sid-1', scope: 'read',
                documentId: DOC_ID, session: 1,
                capabilities: { version: 1, methods: [{ name: 'document.get', description: 'get', inputSchema: { type: 'object', properties: {} }, mutates: false }], limits: {}, unsupported: [] },
              },
            }) + '\n')
          } else if (msg.method === 'execute') {
            conn.write(JSON.stringify({
              id: msg.id,
              error: { code: 'E'.repeat(5010), message: 'M'.repeat(200_000) },
            }) + '\n')
          }
        }
      })
    })
    await new Promise(resolve => server.listen(sockPath, resolve))
    await chmod(sockPath, 0o600)

    const backend = new SocketDesignBackend({
      endpoint: sockPath,
      sessionId: 'sid-1',
      token: 'ephemeral-token-0123456789',
    })
    t.after(async () => {
      backend.close()
      for (const s of sockets) s.destroy()
      await new Promise(resolve => server.close(resolve))
      await rm(dir, { recursive: true, force: true })
    })

    let caught
    try {
      await backend.callTool('design_document_get', {})
    } catch (err) {
      caught = err
    }
    assert.ok(caught)
    assert.equal(caught.message.length, 1024)
    assert.equal(caught.code.length, 128)
  }

  // 2. Post-close data chunks are ignored and cancel write errors are safely handled
  const fakeSocket = new EventEmitter()
  fakeSocket.destroyed = false
  fakeSocket.writableEnded = false
  fakeSocket.writableLength = 0
  let cancelCallback
  let onExecuteSent
  fakeSocket.write = (data, cb) => {
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
    if (text.includes('"method":"cancel"')) {
      cancelCallback = cb
      cb?.(new Error('EPIPE'))
      return false
    }
    if (text.includes('"method":"execute"')) {
      onExecuteSent?.()
    }
    if (text.includes('"method":"capabilities"')) {
      const parsed = JSON.parse(text)
      queueMicrotask(() => {
        fakeSocket.emit('data', Buffer.from(JSON.stringify({
          id: parsed.id,
          result: {
            protocolVersion: 1, sessionId: 'sid-2', scope: 'read',
            documentId: DOC_ID, session: 1,
            capabilities: { version: 1, methods: [{ name: 'document.get', description: 'get', inputSchema: { type: 'object', properties: {} }, mutates: false }], limits: {}, unsupported: [] },
          },
        }) + '\n'))
      })
    }
    cb?.(null)
    return true
  }
  fakeSocket.destroy = () => { fakeSocket.destroyed = true }

  const backend = new SocketDesignBackend({
    endpoint: '/fake',
    sessionId: 'sid-2',
    token: 'ephemeral-token-0123456789',
    transport: {
      validateEndpoint: async () => {},
      createConnection: () => {
        queueMicrotask(() => fakeSocket.emit('connect'))
        return fakeSocket
      },
    },
  })
  await backend.connect()
  const abortCtrl = new AbortController()
  const executeSent = new Promise(resolve => { onExecuteSent = resolve })
  const inflight = backend.callTool('design_document_get', {}, { signal: abortCtrl.signal })
  await executeSent
  abortCtrl.abort(new Error('user-abort'))
  await assert.rejects(inflight, /user-abort/)
  assert.equal(typeof cancelCallback, 'function')
  assert.equal(backend.closed, true)

  // Post-close data must not invoke reader.push
  let pushedAfterClose = false
  backend.reader.push = () => { pushedAfterClose = true }
  fakeSocket.emit('data', Buffer.from('{"id":"mcp-99","result":{}}\n'))
  assert.equal(pushedAfterClose, false)
})

test('#7971 sketch-http close() guarantees owned cleanup runs even if HTTP close rejects', async () => {
  // Structural + live smoke verification of try/finally cleanup in startLoopbackSketchMcp
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../src/sketch-http.mjs', import.meta.url), 'utf8')
  assert.match(source, /try\s*\{\s*await server\.close\(\)\s*\}\s*finally\s*\{\s*await owned\?\.\(\)\s*\}/)

  const token = 'sketch-token-0123456789'
  let closed = false
  const server = await startLoopbackSketchMcp({
    token,
    port: 0,
    backend: {
      listTools: async () => [],
      callTool: async () => ({ ok: true, result: {} }),
      close: async () => { closed = true },
    },
  })
  await server.close()
  assert.equal(closed, false) // caller-owned backend is not owned by startLoopbackSketchMcp
})
