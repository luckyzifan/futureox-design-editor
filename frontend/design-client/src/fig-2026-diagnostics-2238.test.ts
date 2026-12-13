import { expect, test } from 'vitest'
import { compileSchema, encodeBinarySchema, type Schema } from 'kiwi-schema'
import { deflateSync } from 'fflate'
import { importFig } from './import-fig'

const FIG_2026_SCHEMA: Schema = {
  package: null,
  definitions: [
    {
      name: 'NodeType',
      line: 1,
      column: 1,
      kind: 'ENUM',
      fields: [
        { name: 'NONE', line: 1, column: 1, type: null, isArray: false, isDeprecated: false, value: 0 },
        { name: 'DOCUMENT', line: 2, column: 1, type: null, isArray: false, isDeprecated: false, value: 1 },
        { name: 'CANVAS', line: 3, column: 1, type: null, isArray: false, isDeprecated: false, value: 2 },
        { name: 'RECTANGLE', line: 4, column: 1, type: null, isArray: false, isDeprecated: false, value: 3 },
        { name: 'CODE_LAYER', line: 5, column: 1, type: null, isArray: false, isDeprecated: false, value: 4 },
      ],
    },
    {
      name: 'PaintType',
      line: 1,
      column: 1,
      kind: 'ENUM',
      fields: [
        { name: 'SOLID', line: 1, column: 1, type: null, isArray: false, isDeprecated: false, value: 0 },
        { name: 'SHADER', line: 2, column: 1, type: null, isArray: false, isDeprecated: false, value: 1 },
        { name: 'SHADER_FILL', line: 3, column: 1, type: null, isArray: false, isDeprecated: false, value: 2 },
      ],
    },
    {
      name: 'GUID',
      line: 1,
      column: 1,
      kind: 'STRUCT',
      fields: [
        { name: 'sessionID', line: 1, column: 1, type: 'uint', isArray: false, isDeprecated: false, value: 1 },
        { name: 'localID', line: 2, column: 1, type: 'uint', isArray: false, isDeprecated: false, value: 2 },
      ],
    },
    {
      name: 'ParentIndex',
      line: 1,
      column: 1,
      kind: 'STRUCT',
      fields: [
        { name: 'guid', line: 1, column: 1, type: 'GUID', isArray: false, isDeprecated: false, value: 1 },
        { name: 'position', line: 2, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 2 },
      ],
    },
    {
      name: 'Vector',
      line: 1,
      column: 1,
      kind: 'STRUCT',
      fields: [
        { name: 'x', line: 1, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 1 },
        { name: 'y', line: 2, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 2 },
      ],
    },
    {
      name: 'Color',
      line: 1,
      column: 1,
      kind: 'STRUCT',
      fields: [
        { name: 'r', line: 1, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 1 },
        { name: 'g', line: 2, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 2 },
        { name: 'b', line: 3, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 3 },
        { name: 'a', line: 4, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 4 },
      ],
    },
    {
      name: 'Paint',
      line: 1,
      column: 1,
      kind: 'MESSAGE',
      fields: [
        { name: 'type', line: 1, column: 1, type: 'PaintType', isArray: false, isDeprecated: false, value: 1 },
        { name: 'color', line: 2, column: 1, type: 'Color', isArray: false, isDeprecated: false, value: 2 },
        { name: 'opacity', line: 3, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 3 },
        { name: 'visible', line: 4, column: 1, type: 'bool', isArray: false, isDeprecated: false, value: 4 },
        { name: 'shaderCode', line: 5, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 5 },
      ],
    },
    {
      name: 'NodeChange',
      line: 1,
      column: 1,
      kind: 'MESSAGE',
      fields: [
        { name: 'guid', line: 1, column: 1, type: 'GUID', isArray: false, isDeprecated: false, value: 1 },
        { name: 'type', line: 2, column: 1, type: 'NodeType', isArray: false, isDeprecated: false, value: 2 },
        { name: 'name', line: 3, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 3 },
        { name: 'parentIndex', line: 4, column: 1, type: 'ParentIndex', isArray: false, isDeprecated: false, value: 4 },
        { name: 'size', line: 5, column: 1, type: 'Vector', isArray: false, isDeprecated: false, value: 5 },
        { name: 'fillPaints', line: 6, column: 1, type: 'Paint', isArray: true, isDeprecated: false, value: 6 },
        { name: 'codeLayer', line: 7, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 7 },
      ],
    },
    {
      name: 'Message',
      line: 1,
      column: 1,
      kind: 'MESSAGE',
      fields: [
        { name: 'nodeChanges', line: 1, column: 1, type: 'NodeChange', isArray: true, isDeprecated: false, value: 1 },
      ],
    },
  ],
}

const schemaPart = deflateSync(encodeBinarySchema(FIG_2026_SCHEMA))
const encoder = compileSchema(FIG_2026_SCHEMA)
const guid = (localID: number) => ({ sessionID: 1, localID })

function buildFig(nodeChanges: Record<string, unknown>[]): Uint8Array {
  const payload = deflateSync(encoder.encodeMessage({ nodeChanges }))
  const parts = [schemaPart, payload]
  const bytes = new Uint8Array(12 + parts.reduce((sum, p) => sum + 4 + p.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += 4 + part.length
  }
  return bytes
}

test('regular .fig import emits zero false-positive unsupported_feature diagnostics', () => {
  const bytes = buildFig([
    { guid: guid(1), type: 'DOCUMENT', name: 'Regular Doc' },
    { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
    {
      guid: guid(3),
      type: 'RECTANGLE',
      name: 'Card',
      parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 100, y: 60 },
      fillPaints: [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8, a: 1 }, opacity: 1, visible: true }],
    },
  ])
  const result = importFig(bytes, 'regular.fig')
  expect(result.diagnostics).toBeUndefined()
  const figDoc = result.document.designSystem?.sketchContainers?.figDocument as { diagnostics?: unknown } | undefined
  expect(figDoc?.diagnostics).toBeUndefined()
  expect(result.warnings.some(w => w.includes('unsupported_feature'))).toBe(false)
})

test('Figma 2026 CODE_LAYER and SHADER / SHADER_FILL emit structured, content-free unsupported_feature diagnostics without silent flattening', () => {
  const secretCode = 'SECRET_REACT_CODE_PAYLOAD_9911'
  const secretShader = 'SECRET_WGSL_SHADER_SOURCE_7744'
  const privatePath = '/private/project/secret-layer'

  const bytes = buildFig([
    { guid: guid(1), type: 'DOCUMENT', name: 'Fig2026' },
    { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
    {
      guid: guid(3),
      type: 'CODE_LAYER',
      name: `Code Widget ${privatePath}`,
      parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 200, y: 120 },
      codeLayer: secretCode,
      fillPaints: [],
    },
    {
      guid: guid(4),
      type: 'RECTANGLE',
      name: `Shader Box ${privatePath}`,
      parentIndex: { guid: guid(2), position: 'b' },
      size: { x: 140, y: 80 },
      fillPaints: [
        { type: 'SHADER', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true, shaderCode: secretShader },
        { type: 'SHADER_FILL', color: { r: 0, g: 1, b: 0, a: 1 }, opacity: 1, visible: true, shaderCode: secretShader },
      ],
    },
  ])

  const result = importFig(bytes, 'fig2026.fig')
  expect(result.diagnostics).toEqual([
    { code: 'unsupported_feature', feature: 'figma_code_layer', count: 1 },
    { code: 'unsupported_feature', feature: 'figma_shader_fill', count: 2 },
  ])
  const figDoc = result.document.designSystem?.sketchContainers?.figDocument as { diagnostics?: unknown; notes?: string[] } | undefined
  expect(figDoc?.diagnostics).toEqual(result.diagnostics)

  // Code layer imported as non-executable frame placeholder; shader paints omitted (NOT flattened to solid fill)
  const nodes = Object.values(result.document.nodes)
  const codePlaceholder = nodes.find(n => n.name.includes('Code Widget'))
  expect(codePlaceholder?.kind).toBe('frame')
  const shaderRect = nodes.find(n => n.name.includes('Shader Box'))
  expect(shaderRect?.kind).toBe('rectangle')
  expect(shaderRect?.fills).toEqual([])

  // Diagnostics & warnings MUST be content-free (no raw code, shader source, node names, or paths)
  const serializedDiagnostics = JSON.stringify({ diagnostics: result.diagnostics, warnings: result.warnings, notes: figDoc?.notes })
  expect(serializedDiagnostics).toContain('unsupported_feature')
  expect(serializedDiagnostics).toContain('figma_code_layer')
  expect(serializedDiagnostics).toContain('figma_shader_fill')
  expect(serializedDiagnostics).not.toContain(secretCode)
  expect(serializedDiagnostics).not.toContain(secretShader)
  expect(serializedDiagnostics).not.toContain(privatePath)
  expect(serializedDiagnostics).not.toContain('Code Widget')
  expect(serializedDiagnostics).not.toContain('Shader Box')
})
