import { afterEach, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint, effect, validateDocument } from '../model'
import { defaultShaderDefinition } from '../shader-model'
import { createEditorDesignAutomation } from './index'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
// @ts-expect-error Native host adapter is a tested JavaScript module without declarations.
import { FigmaFacade, fileKeyForDocument } from '../../../design-mcp/src/figma-facade.mjs'

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()?.() })

async function fixture(doc = blank('Local shaders')) {
  const editor = new Editor(doc)
  const api = createEditorDesignAutomation(editor)
  const operation = new OperationBackend({ capabilities: api.capabilities(), execute: request => api.execute(request), scope: 'read' })
  const facade = new FigmaFacade({ execute: operation.execute, methods: [...operation.methods.values()], scope: 'read' })
  cleanup.push(() => { api.dispose(); editor.dispose() })
  return { editor, api, operation, facade }
}

test('local editor automation shader.list/shader.get read authored document shaders without mutation', async () => {
  const doc = blank('Local shader document')
  const rect = node('rectangle', 0, 0, 200, 120)
  const shader = defaultShaderDefinition('fill-shader', 'Gradient Fill')
  shader.version = 'v1'
  rect.fills = [paint('#818cf8', 'shader')]
  rect.fills[0].shader = shader
  rect.effects = [effect('shader')]
  rect.effects[0].shader = defaultShaderDefinition('effect-shader', 'Glow Effect')
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  doc.schemaVersion = 44
  validateDocument(doc)
  const { editor, facade } = await fixture(doc)
  const before = editor.authoredDocument
  const fileKey = fileKeyForDocument(doc.id)
  const list = await facade.callTool('list_shaders', {}, {})
  expect(list.ok, JSON.stringify(list.error)).toBe(true)
  expect(list.result.shaders.map((entry: any) => entry.id).sort()).toEqual(['effect-shader', 'fill-shader'])
  expect(list.result.shaders.find((entry: any) => entry.id === 'fill-shader')).toMatchObject({ name: 'Gradient Fill', version: 'v1', kind: 'fill', usageCount: 1 })
  const read = await facade.callTool('get_shader', { id: 'fill-shader', version: 'v1', includeSource: true }, {})
  expect(read.ok, JSON.stringify(read.error)).toBe(true)
  expect(read.result.source).toContain('@fragment fn main')
  expect(read.result.uniforms[0].key).toBe('intensity')
  const meta = await facade.callTool('get_shader', { id: 'effect-shader', includeSource: false }, {})
  expect(meta.ok, JSON.stringify(meta.error)).toBe(true)
  expect('source' in meta.result).toBe(false)
  expect(meta.result.uniformCount).toBe(1)
  const missing = await facade.callTool('get_shader', { id: 'missing' }, {})
  expect(missing.error.code).toBe('not_found')
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
  void fileKey
})
