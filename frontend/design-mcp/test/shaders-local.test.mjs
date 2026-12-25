import test from 'node:test'
import assert from 'node:assert/strict'
import { FigmaFacade } from '../src/figma-facade.mjs'

const METHODS = ['document.get', 'shader.list', 'shader.get']
const SHADER = {
  id: 'shader-demo',
  name: 'Demo shader',
  version: '1.0.0',
  kind: 'fill',
  language: 'wgsl',
  entryPoint: 'main',
  usageCount: 2,
  uniformCount: 1,
  source: '@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return vec4<f32>(uv, 0.0, 1.0); }',
  uniforms: [{ key: 'intensity', type: 'float', value: 1, min: 0, max: 4 }],
}

function facade(handlers, { methods = METHODS } = {}) {
  const calls = []
  const execute = async request => {
    calls.push(request)
    const handler = handlers[request.method] ?? (request.method === 'document.get' ? () => ({}) : undefined)
    if (!handler) return { ok: false, method: request.method, documentId: 'doc-1', session: 3, revision: 4, error: { code: 'missing', message: request.method } }
    return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4, result: await handler(request) }
  }
  return {
    calls,
    api: new FigmaFacade({
      execute, scope: 'read',
      methods: methods.map(name => ({ name, inputSchema: { type: 'object' }, mutates: false })),
      target: { documentId: 'doc-1', session: 3 },
    }),
  }
}

test('list_shaders reads local authored shaders through shader.list and rejects invalid arguments before the API', async () => {
  const { api, calls } = facade({
    'shader.list': () => ({
      format: 'futureox.local-shaders.v1',
      shaders: [{ id: SHADER.id, name: SHADER.name, version: SHADER.version, kind: 'fill', language: 'wgsl', entryPoint: 'main', uniformCount: 1, usageCount: 2, sourceAvailable: true }],
      truncated: false,
    }),
  })
  const listed = await api.callTool('list_shaders', {}, {})
  assert.equal(listed.ok, true, JSON.stringify(listed.error))
  assert.equal(listed.result.format, 'futureox.figma-shaders.v1')
  assert.equal(listed.result.shaders.length, 1)
  assert.equal(listed.result.shaders[0].id, SHADER.id)
  assert.equal(listed.result.shaders[0].usageCount, 2)
  assert.equal(listed.result.nextCursor, null)
  assert.equal(listed.result.truncated, false)
  assert.equal(calls.some(call => call.method === 'shader.list'), true)
  assert.equal((await api.callTool('list_shaders', { cursor: '' }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('list_shaders', { cursor: 3 }, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('list_shaders', { unknown: 1 }, {})).error.code, 'invalid_params')
})

test('get_shader reads local shader metadata/source with optional source omission and not_found', async () => {
  const { api, calls } = facade({
    'shader.get': request => {
      if (request.params.id !== SHADER.id) {
        return Promise.reject(Object.assign(new Error('missing'), { code: 'not_found' }))
      }
      return {
        format: 'futureox.local-shader.v1',
        shader: { ...SHADER, ...(request.params.includeSource === false ? { source: undefined, uniforms: undefined } : {}) },
      }
    },
  })
  const full = await api.callTool('get_shader', { id: SHADER.id }, {})
  assert.equal(full.ok, true, JSON.stringify(full.error))
  assert.equal(full.result.format, 'futureox.figma-shader.v1')
  assert.equal(full.result.id, SHADER.id)
  assert.equal(full.result.source, SHADER.source)
  assert.equal(full.result.version, '1.0.0')
  assert.equal(full.result.uniforms.length, 1)
  assert.match(full.result.modelText, /@fragment fn main/)
  const meta = await api.callTool('get_shader', { id: SHADER.id, version: '1.0.0', includeSource: false }, {})
  assert.equal(meta.ok, true, JSON.stringify(meta.error))
  assert.equal('source' in meta.result, false)
  assert.equal('uniforms' in meta.result, false)
  assert.equal(meta.result.uniformCount, 1)
  const missing = await api.callTool('get_shader', { id: 'missing-shader' }, {})
  assert.equal(missing.error.code, 'not_found')
  assert.equal((await api.callTool('get_shader', {}, {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_shader', { id: 's', includeSource: 'true' }, {})).error.code, 'invalid_params')
  assert.equal(calls.some(call => call.method === 'shader.get'), true)
})

test('sessions without shader methods keep the typed unsupported_remote_capability boundary without API calls', async () => {
  const { api, calls } = facade({}, { methods: ['document.get'] })
  for (const [name, args] of [['get_shader', { id: 'shader-1' }], ['list_shaders', {}]]) {
    const response = await api.callTool(name, args, {})
    assert.equal(response.error.code, 'unsupported_remote_capability', name)
    assert.match(response.error.message, /was not executed/)
    assert.equal(response.error.details.docs, 'docs/FIGMA_MCP_FACADE.md#desktop-and-dev-mode-tools')
  }
  assert.deepEqual(calls, [])
})
