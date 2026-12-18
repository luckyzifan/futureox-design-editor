import test from 'node:test'
import assert from 'node:assert/strict'
import { parseOptions } from '../src/cli.mjs'
import { OperationBackend } from '../src/operation-backend.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

const doc = { id: 'granted', name: 'Local sample', nodeCount: 1,
  pages: [{ id: 'page', name: 'Page', children: ['frame'] }],
  nodes: { frame: { id: 'frame', name: 'Card', kind: 'frame', transform: [1,0,0,1,20,30], width: 48, height: 20, children: [] } } }
const success = { ok: true, documentId: doc.id, session: 5, revision: 9, result: doc }
const method = { name: 'document.get', inputSchema: { type: 'object' }, description: 'Document', mutates: false }
const mutation = { name: 'document.rename', inputSchema: { type: 'object' }, description: 'Rename', mutates: true }
function native(reply = success, methods = [method, mutation], target = { documentId: doc.id, session: 5 }, scope = 'read') {
  const requests = []
  const backend = new OperationBackend({ capabilities: { version: 1, methods }, execute: request => {
    requests.push(request)
    return reply
  }, target, scope })
  return { backend, requests }
}

test('CLI native options stay unchanged; Sketch catalog is explicit for the Design CLI only', () => {
  const env = { FUTUREOX_DESIGN_SOCKET: '/tmp/fixture.sock', FUTUREOX_DESIGN_SESSION: 'test', FUTUREOX_DESIGN_BRIDGE_TOKEN: 'not-a-user-token' }
  const expected = { endpoint: '/tmp/fixture.sock', sessionId: 'test', token: 'not-a-user-token' }
  assert.deepEqual(parseOptions([], env, { allowSketchCatalog: true }), expected)
  assert.deepEqual(parseOptions(['--catalog', 'sketch'], env, { allowSketchCatalog: true }), { ...expected, catalog: 'sketch' })
  assert.throws(() => parseOptions(['--catalog', 'sketch'], env))
  assert.throws(() => parseOptions(['--catalog', 'sketch'], {}, { allowSketchCatalog: true }), /Enable the desktop/)
  assert.throws(() => parseOptions(['--catalog', 'native'], env, { allowSketchCatalog: true }))
  assert.throws(() => parseOptions(['--catalog', 'sketch', '--catalog', 'sketch'], env, { allowSketchCatalog: true }))
})

test('authorized opt-in catalog only exposes two read tools, never broadens read/write grants', async () => {
  for (const scope of ['read', 'write']) {
    const { backend, requests } = native(success, [method, mutation], { documentId: doc.id, session: 5 }, scope)
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    assert.deepEqual((await facade.listTools()).map(tool => tool.name), ['get_guide', 'get_document_info'])
    for (const topic of ['mcp', 'use']) {
      const result = await facade.callTool('get_guide', { topic })
      assert.equal(result.ok, true)
      assert.equal(result.result.topic, topic)
      assert.match(result.result.modelText, /Futureox|frame/)
    }
    assert.equal((await facade.callTool('get_guide', { topic: 'assets' })).error.code, 'unsupported_topic')
    assert.equal((await facade.callTool('get_guide', { topic: 'constructor' })).error.code, 'unsupported_topic')
    assert.equal((await facade.callTool('get_guide', {})).error.code, 'invalid_params')
    assert.equal((await facade.callTool('run_code', {})).error.code, 'unsupported_method')
    assert.equal((await facade.callTool('get_document_info', { targetDocumentID: 'other' })).error.code, 'document_mismatch')
    assert.equal((await facade.callTool('get_document_info', { session: 5 })).error.code, 'invalid_params')
    assert.deepEqual(requests, [])
    const result = await facade.callTool('get_document_info', { targetDocumentID: doc.id })
    assert.deepEqual(requests, [{ method: 'document.get', params: { includeNodes: true }, documentId: doc.id, session: 5 }])
    assert.equal(result.revision, 9)
    assert.equal(result.session, 5)
    assert.equal(result.result.pages[0].frames[0].id, 'frame')
    assert.equal(result.result.pages[0].layerCount, 1)
    assert.equal(result.result.nodes, undefined)
  }
})

test('a missing overview capability, invalid identity, revoked grant, or oversized result fails closed', async () => {
  const limited = native(success, [])
  const permission = new SketchCompatibilityBackend({ connect: async () => limited.backend })
  assert.deepEqual((await permission.listTools()).map(x => x.name), ['get_guide'])
  assert.equal((await permission.callTool('get_document_info', {})).error.code, 'unsupported_method')
  assert.deepEqual(limited.requests, [])
  const noGrant = new SketchCompatibilityBackend({ connect: async () => ({ target: null }) })
  await assert.rejects(noGrant.listTools(), /document-bound/)
  const revoked = new AbortController()
  const retired = new SketchCompatibilityBackend({ connect: async () => limited.backend, terminalSignal: revoked.signal })
  revoked.abort(new Error('retired'))
  await assert.rejects(retired.callTool('get_guide', { topic: 'mcp' }), /retired/)
  for (const reply of [{ ...success, session: 4 }, { ...success, documentId: 'other' }, { ...success, revision: -1 }, { ...success, revision: 0.5 },
    { ...success, result: { ...doc, id: 'other' } }, { ...success, result: { ...doc, nodeCount: 2 } }]) {
    const { backend } = native(reply)
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    assert.equal((await facade.callTool('get_document_info', {})).error.code, 'invalid_document_snapshot')
  }
  const manyPages = Array.from({ length: 65 }, (_, i) => ({ id: 'p' + i, name: 'Page', children: [] }))
  const { backend } = native({ ...success, result: { ...doc, nodes: {}, nodeCount: 0, pages: manyPages } })
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const denied = await facade.callTool('get_document_info', {})
  assert.equal(denied.error.code, 'document_limit')
  assert.equal(denied.result, undefined)
})

test('64 pages are returned in full; adding one more or exceeding frame count returns no prefix', async () => {
  const sample = count => Array.from({ length: count }, (_, i) => ({ id: 'p' + i, name: 'Page ' + i, children: [] }))
  const query = async result => new SketchCompatibilityBackend({ connect: async () => native({ ...success, result }).backend }).callTool('get_document_info', {})
  const full = await query({ ...doc, pages: sample(64), nodes: {}, nodeCount: 0 })
  assert.equal(full.ok, true)
  assert.deepEqual(full.result.pages.map(page => page.id), sample(64).map(page => page.id))
  const beyond = await query({ ...doc, pages: sample(65), nodes: {}, nodeCount: 0 })
  assert.equal(beyond.error.code, 'document_limit')
  assert.equal(beyond.result, undefined)
  const nodes = Object.fromEntries(Array.from({ length: 513 }, (_, i) => ['frame-' + i, { ...doc.nodes.frame, id: 'frame-' + i }]))
  const frames = await query({ ...doc, pages: [{ id: 'p', name: 'Page', children: Object.keys(nodes) }], nodes, nodeCount: 513 })
  assert.equal(frames.error.code, 'document_limit')
  assert.equal(frames.result, undefined)
})

test('Frame template inventory augments only an existing read-only asset catalog', async () => {
  const args = { kind: 'frame-template', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const rows = Object.fromEntries(['frame', 'graphic', 'instance-child', 'plain', 'text'].map(id => [id, {
    id, name: id, kind: id === 'text' ? 'text' : 'frame',
    sketchTemplate: id !== 'plain', graphic: id === 'graphic',
    ...(id === 'instance-child' ? { instanceOrigin: { owner: 'o', key: 'k', source: 's' } } : {}),
  }]))
  const full = { ...success, result: { ...doc, nodeCount: Object.keys(rows).length, nodes: rows } }
  for (const [methods, expected] of [
    [[method], []], [[styleRead], []], [[componentRead], []],
    [[method, componentRead], ['symbol', 'frame-template', 'graphic-template', 'color-swatch']],
    [[method, styleRead], ['text-style', 'frame-template', 'graphic-template', 'color-swatch', 'layer-style']],
  ]) {
    const { backend, requests } = native(full, methods)
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    const tool = (await facade.listTools()).find(t => t.name === 'get_design_assets')
    assert.deepEqual(tool?.inputSchema.properties.kind.enum ?? [], expected)
    const result = await facade.callTool('get_design_assets', args)
    if (!expected.length) {
      assert.equal(result.error.code, 'asset_kind_unavailable')
      const graphic = await facade.callTool('get_design_assets', { ...args, kind: 'graphic-template' })
      assert.equal(graphic.error.code, 'asset_kind_unavailable')
      assert.deepEqual(requests, [])
    } else {
      assert.equal(result.ok, true)
      assert.deepEqual(result.result.items, [{ id: 'frame', name: 'frame' }])
      assert.deepEqual(requests, [{ method: 'document.get', params: { includeNodes: true }, documentId: doc.id, session: 5, expectedRevision: 9 }])
      const graphic = await facade.callTool('get_design_assets', { ...args, kind: 'graphic-template' })
      assert.equal(graphic.ok, true)
      assert.deepEqual(graphic.result.items, [{ id: 'graphic', name: 'graphic' }])
      assert.deepEqual(requests[1], requests[0])

    }
  }
})

test('Frame template inventory keeps fenced and complete result limits', async () => {
  const args = { kind: 'frame-template', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const call = async (reply, override = {}) => {
    const { backend } = native(reply, [method, componentRead])
    return new SketchCompatibilityBackend({ connect: async () => backend }).callTool('get_design_assets', { ...args, ...override })
  }
  const frame = id => ({ id, name: id, kind: 'frame', sketchTemplate: true })
  const withCount = n => ({ ...success, result: { ...doc, nodeCount: n, nodes: Object.fromEntries(
    Array.from({ length: n }, (_, i) => ['f'+i, frame('f'+i)]),
  ) } })
  const atLimit = await call(withCount(128))
  assert.equal(atLimit.ok, true)
  assert.equal(atLimit.result.items.length, 128)
  for (const [reply, code, override] of [
    [withCount(129), 'asset_limit'],
    [{ ...success, result: { ...doc, nodeCount: 10001 } }, 'asset_limit'],
    [{ ...success, result: { ...doc, nodeCount: 2 } }, 'invalid_assets_snapshot'],
    [{ ...success, result: { ...doc, nodes: { frame: { ...frame('other') } } } }, 'invalid_assets_snapshot'],
    [{ ...success, revision: 10 }, 'invalid_assets_snapshot'],
    [{ ...success, session: 6 }, 'invalid_assets_snapshot'],
    [{ ...success, documentId: 'other' }, 'invalid_assets_snapshot'],
    [success, 'document_mismatch', { targetDocumentID: 'other' }],
    [success, 'session_mismatch', { expectedSession: 6 }],
    [{ ...success, result: { ...doc, nodeCount: 1, nodes: { frame: { ...frame('frame'), name: 'é'.repeat(25000) } } } }, 'asset_limit'],
  ]) {
    const v = await call(reply, override)
    assert.equal(v.error.code, code)
    assert.equal(v.result, undefined)
  }
})

test('Graphic templates share the same no-prefix result budget as Frame templates', async () => {
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  for (const count of [128, 129]) {
    const nodes = Object.fromEntries(Array.from({ length: count }, (_, i) => {
      const id = 'g' + i
      return [id, { id, name: id, kind: 'frame', sketchTemplate: true, graphic: true }]
    }))
    const { backend } = native({ ...success, result: { ...doc, nodes, nodeCount: count } }, [method, componentRead])
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    const result = await facade.callTool('get_design_assets', {
      kind: 'graphic-template', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9,
    })
    if (count === 128) {
      assert.equal(result.ok, true)
      assert.equal(result.result.items.length, 128)
    } else {
      assert.equal(result.error.code, 'asset_limit')
      assert.equal(result.result, undefined)
    }
  }
})

test('Sketch swatches use an exact local admission receipt and no node request', async () => {
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const uuid = i => '10000000-0000-4000-8000-' + String(i).padStart(12, '0')
  const args = { kind: 'color-swatch', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const a = uuid(1), b = uuid(2), deleted = uuid(3), foreign = a + '/' + b, notColor = uuid(4)
  const fixture = { ...success, result: { id: doc.id, designSystem: {
    variables: { [a]: { kind: 'color', name: 'Renamed' }, [b]: { kind: 'color', name: 'Not admitted' }, [foreign]: { kind: 'color', name: 'Foreign' }, [notColor]: { kind: 'number', name: 'Not color' } },
    sketchContainers: { sketchSwatchVariables: { [a]: a, [deleted]: deleted, [foreign]: b, [notColor]: notColor } },
  } } }
  const { backend, requests } = native(fixture, [method, componentRead])
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const answer = await facade.callTool('get_design_assets', args)
  assert.equal(answer.ok, true)
  assert.deepEqual(answer.result.items, [{ id: a, name: 'Renamed' }])
  assert.deepEqual(requests, [{ method: 'document.get', params: {}, documentId: doc.id, session: 5, expectedRevision: 9 }])
  const noAsset = native(fixture, [method])
  const denied = await new SketchCompatibilityBackend({ connect: async () => noAsset.backend }).callTool('get_design_assets', args)
  assert.equal(denied.error.code, 'asset_kind_unavailable')
  assert.deepEqual(noAsset.requests, [])
  const read = async (reply) => new SketchCompatibilityBackend({ connect: async () => native(reply, [method, componentRead]).backend }).callTool('get_design_assets', args)
  assert.deepEqual((await read({ ...success, result: { id: doc.id } })).result.items, [])
  for (const length of [128, 129]) {
    const vars = Array.from({ length }, (_, i) => uuid(i))
    const result = await read({ ...success, result: { id: doc.id, designSystem: {
      variables: Object.fromEntries(vars.map(k => [k, { kind: 'color', name: 'Swatch' }])),
      sketchContainers: { sketchSwatchVariables: Object.fromEntries(vars.map(k => [k, k])) },
    } } })
    if (length === 128) assert.equal(result.result.items.length, 128)
    else {
      assert.equal(result.error.code, 'asset_limit')
      assert.equal(result.result, undefined)
    }
  }
  const invalid = await read({ ...success, result: { id: doc.id, designSystem: {
    variables: {}, sketchContainers: { sketchSwatchVariables: [] },
  } } })
  assert.equal(invalid.error.code, 'invalid_assets_snapshot')
  assert.equal((await read({ ...fixture, revision: 8 })).error.code, 'invalid_assets_snapshot')
})

test('layer assets report only native Sketch-exportable owned shared styles', async () => {
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const params = { kind: 'layer-style', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const paint = name => ({kind:'paint',name,value:[]})
  const packet={...success,result:{id:doc.id,designSystem:{styles:{local:paint('Line'),second:paint('Line'),wire:paint('Foreign wire'),
    mapped:paint('Foreign mapped'),fx:{kind:'effect',name:'Standalone Effect'},txt:{kind:'text',name:'Text'}},
    sketchContainers:{foreignLayerStyles:[{localSharedStyle:{do_objectID:'wire'}}],sharedStyleIds:{wire:'mapped'}}}}}
  for (const methods of [[method],[styleRead],[method,componentRead],[method,styleRead]]) {
    const {backend,requests}=native(packet,methods)
    const f=new SketchCompatibilityBackend({connect:async()=>backend})
    const found=(await f.listTools()).find(t=>t.name==='get_design_assets')?.inputSchema.properties.kind.enum.includes('layer-style')??false
    assert.equal(found,methods.includes(method)&&methods.includes(styleRead))
    const got=await f.callTool('get_design_assets',params)
    if(!found){assert.equal(got.error.code,'asset_kind_unavailable');assert.deepEqual(requests,[]);continue}
    assert.deepEqual(got.result.items,[{id:'local',name:'Line'},{id:'second',name:'Line'}])
    assert.deepEqual(requests,[{method:'document.get',params:{},documentId:doc.id,session:5,expectedRevision:9}])
  }
})

test('layer style metadata is all-or-nothing at output and scan limits', async () => {
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const params = { kind: 'layer-style', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const ask=reply=>new SketchCompatibilityBackend({connect:async()=>native(reply,[method,styleRead]).backend}).callTool('get_design_assets',params)
  const styles=(n,name='Style')=>Object.fromEntries(Array.from({length:n},(_,i)=>['p'+i,{kind:'paint',name}]))
  const packet=(data,fields={})=>({...success,...fields,result:{id:doc.id,...data}})
  assert.deepEqual((await ask(packet({}))).result.items,[])
  assert.equal((await ask(packet({designSystem:{styles:styles(128)}}))).result.items.length,128)
  for(const [reply,code] of [
    [packet({designSystem:{styles:styles(129)}}),'asset_limit'],
    [packet({designSystem:{styles:styles(10001)}}),'asset_limit'],
    [packet({designSystem:{styles:styles(128,'长'.repeat(300))}}),'asset_limit'],
    [packet({designSystem:{styles:{},sketchContainers:{foreignLayerStyles:{}}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:styles(1),sketchContainers:{foreignLayerStyles:[{}]}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:styles(1),sketchContainers:{sharedStyleIds:[]}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:{}}},{session:6}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:{}}},{revision:8}),'invalid_assets_snapshot'],
  ]) {
    const r=await ask(reply);assert.equal(r.error.code,code);assert.equal(r.result,undefined)
  }
})
