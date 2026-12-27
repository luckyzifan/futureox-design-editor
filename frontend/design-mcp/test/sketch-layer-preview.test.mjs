import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeRgbaPng } from '../src/figma-png-codec.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

const names = [{ name: 'design_node_get' }, { name: 'design_preview_capture' }, { name: 'design_document_get' }]
const target = { documentId: 'authorized', session: 7 }
const args = { targetDocumentID: target.documentId, layerID: 'exact' }
const base = { ok: true, ...target, revision: 2 }
const png = encodeRgbaPng(2, 1, Buffer.from([255, 0, 0, 255, 255, 0, 0, 255]))
const native = { ...base, result: { id: 'exact', node: { id: 'exact' }, pageId: 'second-page' } }
const preview = { ...base, result: { ...target, revision: 2, format: 'futureox.design-preview.v1', pageId: 'second-page',
  nodeIds: ['exact'], target: 'selection', mimeType: 'image/png', width: 2, height: 1, scale: 1, requestedScale: 1,
  bytes: png.length, contentsOnly: true, renderer: 'product-cpu-export', screenshot: false, backend: 'cpu',
  dataUrl: `data:image/png;base64,${png.toString('base64')}` } }
function setup(read = native, capture = preview, tools = names, signal) {
  const calls = []
  const operation = { target, listTools: () => tools, callTool: async (name, params) => {
    calls.push([name, params])
    if(name === 'design_document_get') return {...base,result:{id:target.documentId,pages:[{id:'second-page'}]}}
    return name === names[0].name ? read : (typeof capture === 'function' ? capture() : capture)
  } }
  const facade = new SketchCompatibilityBackend({ connect: async () => operation, terminalSignal: signal })
  return { calls, facade }
}
test('screenshot tool requires document metadata and both preview capabilities and uses ID and observed revision rather than active page', async () => {
  for (const available of [[], [names[0]], [names[1]], names.slice(0,2)]) {
    const { facade, calls } = setup(native, preview, available)
    assert.equal((await facade.listTools()).some(x => x.name === 'get_screenshot'), false)
    assert.equal((await facade.callTool('get_screenshot', args)).error.code, 'unsupported_method')
    assert.equal(calls.length, 0)
  }
  const { facade, calls } = setup()
  assert.equal((await facade.listTools()).some(x => x.name === 'get_screenshot'), true)
  const value = await facade.callTool('get_screenshot', { ...args, expectedRevision: 2, expectedSession: 7 })
  assert.equal(value.ok, true)
  assert.equal(value.result.screenshot, false)
  assert.deepEqual(calls, [
    ['design_node_get', { params: { id: 'exact' }, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
    ['design_document_get', { params: {}, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
    ['design_preview_capture', { params: { pageId: 'second-page', nodeIds: ['exact'], format: 'png', contentsOnly: true, scale: 1, maxDimension: 1024 }, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
  ])
})
test('wrong document/session preflight and stale revisions never publish even a partial PNG', async () => {
  const { facade, calls } = setup()
  for (const input of [{ targetDocumentID: 'different' }, { expectedSession: 8 }]) {
    assert.equal((await facade.callTool('get_screenshot', { ...args, ...input })).ok, false)
  }
  assert.equal(calls.length, 0)
  assert.equal((await facade.callTool('get_screenshot', { ...args, expectedRevision: 1 })).error.code, 'revision_mismatch')
  assert.equal(calls.length, 1)
  for (const bad of [{ ...preview, revision: 3 }, { ...preview, session: 8 }, { ...preview, documentId: 'different' },
    { ...preview, result: { ...preview.result, nodeIds: ['lookalike'] } }, { ...preview, result: { ...preview.result, pageId: 'wrong-page' } },
    { ok: false, error: { code: 'STALE_REVISION' } }]) {
    const result = await setup(native, bad).facade.callTool('get_screenshot', args)
    assert.equal(result.ok, false)
    assert.equal(result.result, undefined)
  }
  const ctrl = new AbortController()
  const retiring = setup(native, () => { ctrl.abort(new Error('retired')); return preview }, names, ctrl.signal)
  await assert.rejects(retiring.facade.callTool('get_screenshot', args), /retired/)
})
test('checks exact pixels dimensions, actual PNG CRC/trailer, and complete inline budget', async () => {
  const damaged = Buffer.from(png); damaged[damageAt()] ^= 1
  const truncate = png.subarray(0, png.length - 12)
  const cases = [
    [{ ...preview.result, width: 1025 }, 'preview_limit'],
    [{ ...preview.result, width: 3 }, 'invalid_preview_snapshot'],
    [{ ...preview.result, dataUrl: 'data:image/png;base64,' + 'AAAA'.repeat(49153) }, 'preview_limit'],
    [{ ...preview.result, bytes: damaged.length, dataUrl: 'data:image/png;base64,' + damaged.toString('base64') }, 'invalid_preview_snapshot'],
    [{ ...preview.result, bytes: truncate.length, dataUrl: 'data:image/png;base64,' + truncate.toString('base64') }, 'invalid_preview_snapshot'],
  ]
  for (const [body, expected] of cases) {
    const value = await setup(native, { ...preview, result: body }).facade.callTool('get_screenshot', args)
    assert.equal(value.error?.code, expected)
    assert.equal(value.result, undefined)
  }
})
function damageAt() { return 41 }


test('screenshot without layerID captures the active page and targetDocumentID defaults to the granted document', async () => {
  const pagePreview = { ...preview, result: { ...preview.result, target: 'page', nodeIds: ['root-a', 'root-b'], contentsOnly: true } }
  const { facade, calls } = setup(native, pagePreview)
  const value = await facade.callTool('get_screenshot', {})
  assert.equal(value.ok, true)
  assert.equal(value.result.target, 'page')
  assert.equal(value.result.source, 'futureox-cpu-page-preview')
  assert.deepEqual(value.result.nodeIds, ['root-a', 'root-b'])
  assert.deepEqual(calls, [
    ['design_document_get', { params: {}, documentId: target.documentId, session: target.session }],
    ['design_preview_capture', { params: { format: 'png', contentsOnly: true, scale: 1, maxDimension: 1024 }, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
  ])
  const fenced = await setup(native, pagePreview)
  const withRevision = await fenced.facade.callTool('get_screenshot', { targetDocumentID: 'authorized', expectedRevision: 2, expectedSession: 7 })
  assert.equal(withRevision.ok, true)
  assert.deepEqual(fenced.calls, [
    ['design_document_get', { params: {}, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
    ['design_preview_capture', { params: { format: 'png', contentsOnly: true, scale: 1, maxDimension: 1024 }, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
  ])
  const stale = await setup(native, pagePreview).facade.callTool('get_screenshot', { expectedRevision: 1 })
  assert.equal(stale.error.code, 'revision_mismatch')
  const wrong = await setup(native, pagePreview).facade.callTool('get_screenshot', { targetDocumentID: 'other' })
  assert.equal(wrong.error.code, 'document_mismatch')
  for (const bad of [
    { ...pagePreview, result: { ...pagePreview.result, target: 'selection' } },
    { ...pagePreview, result: { ...pagePreview.result, pageId: '' } },
    { ...pagePreview, result: { ...pagePreview.result, nodeIds: 'bad' } },
    { ...pagePreview, revision: 3 },
    { ...pagePreview, session: 8 },
  ]) {
    const result = await setup(native, bad).facade.callTool('get_screenshot', {})
    assert.equal(result.ok, false)
    assert.equal(result.result, undefined)
  }
  const invalid = await setup(native, pagePreview).facade.callTool('get_screenshot', { layerID: '' })
  assert.equal(invalid.error.code, 'invalid_params')
})

test('layer screenshot still accepts an omitted targetDocumentID and rejects invalid page target shapes', async () => {
  const { facade, calls } = setup()
  const value = await facade.callTool('get_screenshot', { layerID: 'exact', expectedSession: 7 })
  assert.equal(value.ok, true)
  assert.deepEqual(calls, [
    ['design_node_get', { params: { id: 'exact' }, documentId: target.documentId, session: target.session }],
    ['design_document_get', { params: {}, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
    ['design_preview_capture', { params: { pageId: 'second-page', nodeIds: ['exact'], format: 'png', contentsOnly: true, scale: 1, maxDimension: 1024 }, documentId: target.documentId, session: target.session, expectedRevision: 2 }],
  ])
})

test('#7456 get_screenshot blocks protected-page previews via layerID and default active page', async () => {
  const docMeta = {
    id: target.documentId,
    name: 'Protected Preview Doc',
    pages: [
      { id: 'page_main', name: 'Main', children: ['layer_main'] },
      { id: 'page_ext_lib', name: 'ExtLib', children: ['layer_lib'] },
      { id: 'page_hidden', name: 'Internal', children: ['layer_hidden'] },
      { id: 'page_aux', name: 'Symbols', children: ['layer_aux'] },
      { id: 'page_flag', name: 'Flagged', internalOnly: true, children: ['layer_flag'] },
    ],
    designSystem: {
      libraries: { lib1: { name: 'ExtLib', pageId: 'page_ext_lib', componentIds: ['layer_lib'] } },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: ['page_hidden'] },
        sketchAuxiliaryPages: { page_aux: 'Symbols' },
      },
    },
  }
  const layerPages = {
    layer_main: 'page_main',
    layer_lib: 'page_ext_lib',
    layer_hidden: 'page_hidden',
    layer_aux: 'page_aux',
    layer_flag: 'page_flag',
  }
  let activePageId = 'page_main'
  let docOverride = null
  const calls = []
  const tools = [{ name: 'design_document_get' }, { name: 'design_node_get' }, { name: 'design_preview_capture' }]
  const operation = {
    target,
    listTools: () => tools,
    callTool: async (name, req) => {
      calls.push([name, req])
      if (name === 'design_document_get') {
        return docOverride ?? { ...base, result: docMeta }
      }
      if (name === 'design_node_get') {
        const id = req.params.id
        const pageId = layerPages[id]
        if (!pageId) return { ok: false, error: { code: 'not_found' } }
        return { ...base, result: { id, node: { id }, pageId } }
      }
      if (name === 'design_preview_capture') {
        const isLayer = Array.isArray(req.params.nodeIds)
        const pageId = isLayer ? req.params.pageId : activePageId
        return {
          ...base,
          result: {
            ...preview.result,
            pageId,
            target: isLayer ? 'selection' : 'page',
            nodeIds: isLayer ? req.params.nodeIds : ['root-1'],
          },
        }
      }
      return { ok: false, error: { code: 'unsupported_method' } }
    },
  }
  const facade = new SketchCompatibilityBackend({ connect: async () => operation })

  // Visible layer and active visible page succeed.
  const okLayer = await facade.callTool('get_screenshot', { layerID: 'layer_main' })
  assert.equal(okLayer.ok, true)
  assert.equal(okLayer.result.pageId, 'page_main')

  const okPage = await facade.callTool('get_screenshot', {})
  assert.equal(okPage.ok, true)
  assert.equal(okPage.result.pageId, 'page_main')

  // Protected layerIDs fail closed with layer_unavailable BEFORE calling design_preview_capture.
  for (const hiddenLayerId of ['layer_lib', 'layer_hidden', 'layer_aux', 'layer_flag']) {
    calls.length = 0
    const res = await facade.callTool('get_screenshot', { layerID: hiddenLayerId })
    assert.equal(res.ok, false, hiddenLayerId)
    assert.equal(res.error.code, 'layer_unavailable', hiddenLayerId)
    assert.equal(res.result, undefined)
    assert.equal(calls.some(([toolName]) => toolName === 'design_preview_capture'), false, hiddenLayerId)
  }

  // Omitting layerID when active page is protected fails closed without leaking PNG bytes.
  for (const hiddenPageId of ['page_ext_lib', 'page_hidden', 'page_aux', 'page_flag']) {
    activePageId = hiddenPageId
    const res = await facade.callTool('get_screenshot', {})
    assert.equal(res.ok, false, hiddenPageId)
    assert.equal(res.error.code, 'preview_unavailable', hiddenPageId)
    assert.equal(res.result, undefined)
  }

  // Malformed designSystem metadata fails closed with invalid_preview_snapshot.
  activePageId = 'page_main'
  docOverride = { ...base, result: { ...docMeta, designSystem: { libraries: [] } } }
  const badMeta = await facade.callTool('get_screenshot', {})
  assert.equal(badMeta.ok, false)
  assert.equal(badMeta.error.code, 'invalid_preview_snapshot')
  assert.equal(badMeta.result, undefined)
})
