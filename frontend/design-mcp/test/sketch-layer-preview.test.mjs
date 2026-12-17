import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeRgbaPng } from '../src/figma-png-codec.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

const names = [{ name: 'design_node_get' }, { name: 'design_preview_capture' }]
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
    return name === names[0].name ? read : (typeof capture === 'function' ? capture() : capture)
  } }
  const facade = new SketchCompatibilityBackend({ connect: async () => operation, terminalSignal: signal })
  return { calls, facade }
}
test('screenshot tool requires both original capabilities and uses ID and observed revision rather than active page', async () => {
  for (const available of [[], [names[0]], [names[1]]]) {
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
    ['design_node_get', { params: { id: 'exact' }, expectedRevision: 2 }],
    ['design_preview_capture', { params: { pageId: 'second-page', nodeIds: ['exact'], format: 'png', contentsOnly: true, scale: 1, maxDimension: 1024 }, expectedRevision: 2 }],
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
