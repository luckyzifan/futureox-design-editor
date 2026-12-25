import { expect, test } from 'vitest'
import { compileSchema, encodeBinarySchema, type Schema } from 'kiwi-schema'
import { deflateSync } from 'fflate'
import { blank, defaultTextStyle, effect, node, paint, validateDocument } from './model'
import {
  defaultShaderDefinition,
  deriveShaderId,
  LOCAL_SHADER_TEMPLATES,
  makeShaderDefinition,
  packShaderUniforms,
  shaderError,
  SHADER_UNIFORM_BUFFER_BYTES,
} from './shader-model'
import { evaluateShader, encodeRgbaPng, renderShaderRgba, shaderPreviewDataUrl } from './shader-eval'
import { createShaderPipeline, clampShaderTarget, renderShaderFrame, shaderPipelinePlan } from './shader-gpu'
import {
  clampCodeLayerSize,
  codeLayerError,
  drawCodeLayerCommands,
  figCodeLayerFromRecord,
  isExecutableCodeLayerSource,
  resolveCodeLayerLimits,
  sanitizeCodeLayerCommands,
} from './code-layer'
import { runCodeLayer } from './code-layer-sandbox'
import { importFig } from './import-fig'
import { Editor } from './engine'
import { export_fig_report_json } from './generated/design-kernel/design_kernel'

const SIMPLE_SOURCE = `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return vec4<f32>(uv.x, uv.y, futureox.params[0].x, 1.0);
}`

const VALID_CODE = `function render(ctx) {
  ctx.clear('#101820');
  ctx.fillRect(12, 16, 80, 40, '#ff5533');
  ctx.fillText('Hello', 20, 84, '#ffffff', 20);
}`

test('schema 44 shader fills/effects validate, round-trip core fields, and reject unsafe WGSL', () => {
  const doc = blank('Shader and Code Layer')
  const shape = node('rectangle', 0, 0, 200, 120)
  shape.fills = [paint('#818cf8', 'shader')]
  shape.fills[0].shader = defaultShaderDefinition('demo-shader', 'Demo')
  shape.effects = [effect('shader')]
  shape.effects[0].shader = defaultShaderDefinition('effect-shader', 'Effect')
  const codeFrame = node('frame', 240, 0, 200, 120)
  codeFrame.codeLayer = { language: 'javascript', source: VALID_CODE, entry: 'render' }
  doc.nodes[shape.id] = shape
  doc.nodes[codeFrame.id] = codeFrame
  doc.pages[0].children = [shape.id, codeFrame.id]
  expect(() => validateDocument(doc)).toThrow(/版本 44/)
  doc.schemaVersion = 44
  expect(validateDocument(doc)).toBe(doc)

  const bad = defaultShaderDefinition('bad')
  bad.source = '@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { loop {} return vec4<f32>(1.0); }'
  expect(shaderError(bad)).toMatch(/loops/)
  bad.source = '@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return textureSample(tex, smp, uv); }'
  expect(shaderError(bad)).toMatch(/texture/)
  bad.source = '@compute @workgroup_size(1) fn main() {}'
  expect(shaderError(bad)).toMatch(/fragment|vertex/)
  const unknown = { ...defaultShaderDefinition('u'), extra: true }
  expect(shaderError(unknown)).toMatch(/未知字段/)
  const tooMany = defaultShaderDefinition('m')
  tooMany.uniforms = Array.from({ length: 17 }, (_, i) => ({ key: `k${i}`, type: 'float' as const, value: 0 }))
  expect(shaderError(tooMany)).toMatch(/最多/)
  const badUniform = defaultShaderDefinition('v')
  badUniform.uniforms = [{ key: 'amount', type: 'float', value: 9, min: 0, max: 1 }]
  expect(shaderError(badUniform)).toMatch(/超出范围/)
  const badCode = { ...codeFrame, codeLayer: { language: 'javascript', source: 'x'.repeat(40000) } }
  expect(codeLayerError(badCode.codeLayer)).toMatch(/源码/)
  codeFrame.codeLayer = { language: 'javascript', source: VALID_CODE, entry: 'render', extra: 1 } as never
  expect(() => validateDocument(doc)).toThrow()
})

test('bounded CPU shader evaluator renders templates, uniforms and PNG previews deterministically', () => {
  const shader = defaultShaderDefinition('preview', 'Preview')
  expect(evaluateShader(shader, [0.25, 0.5], [100, 100])).toEqual([0.25, 0.5, 0.6, 1])
  shader.uniforms = [{ key: 'intensity', type: 'float', value: 2 }]
  shader.source = `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    return vec4<f32>(uv.x, uv.y, futureox.params[0].x * 0.5, 1.0);
  }`
  expect(evaluateShader(shader, [0.25, 0.5], [100, 100])[2]).toBeCloseTo(1)
  const packed = packShaderUniforms(shader, [200, 120], 0.5)
  expect(packed.byteLength).toBe(SHADER_UNIFORM_BUFFER_BYTES)
  expect(Array.from(packed.slice(0, 5))).toEqual([200, 120, 0.5, 0, 2])
  for (const template of LOCAL_SHADER_TEMPLATES) {
    const defined = makeShaderDefinition({ ...template, id: template.id })
    expect(shaderError(defined)).toBeUndefined()
    const pixel = evaluateShader(defined, [0.5, 0.5], [32, 32])
    expect(pixel).toHaveLength(4)
    expect(pixel.every(v => v >= 0 && v <= 1)).toBe(true)
  }
  const image = renderShaderRgba(shader, 8, 8)
  expect(image.width).toBe(8)
  expect(image.data.length).toBe(256)
  const png = encodeRgbaPng(2, 2, new Uint8Array(16).fill(255))
  expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const url = shaderPreviewDataUrl(shader, 8, 8)
  expect(url?.startsWith('data:image/png;base64,')).toBe(true)
  const clipped = renderShaderRgba(shader, 5000, 5000)
  expect(clipped.width * clipped.height).toBeLessThanOrEqual(65536)
  expect(deriveShaderId('same')).toBe(deriveShaderId('same'))
  const custom = makeShaderDefinition({ id: 'custom-entry', name: 'Custom Entry', source: SIMPLE_SOURCE.replace('fn main', 'fn paint') })
  expect(custom.entryPoint).toBe('paint')
  expect(evaluateShader(custom, [0.25, 0.5], [10, 10])[0]).toBeCloseTo(0.25)
  const branch = makeShaderDefinition({
    id: 'branch-entry', name: 'Branch Assign',
    source: '@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var tint = 0.0; if (uv.x > 0.5) { tint = 1.0; } return vec4<f32>(tint, 0.0, 0.0, 1.0); }',
  })
  expect(evaluateShader(branch, [0.75, 0.5], [10, 10])[0]).toBe(1)
  expect(evaluateShader(branch, [0.25, 0.5], [10, 10])[0]).toBe(0)
})

test('GPU shader pipeline plan stays bounded and compiles through a mock device without network resources', async () => {
  const shader = defaultShaderDefinition('gpu-demo', 'GPU Demo')
  const plan = shaderPipelinePlan(shader)
  expect(plan.code).toContain('@group(0) @binding(0) var<uniform> futureox')
  expect(plan.uniformBytes).toBe(SHADER_UNIFORM_BUFFER_BYTES)
  expect(plan.maxSide).toBe(2048)
  expect(clampShaderTarget(9000, 9000).width).toBeLessThanOrEqual(2048)
  expect(clampShaderTarget(5000, 5000).width * clampShaderTarget(5000, 5000).height).toBeLessThanOrEqual(4 * 1024 * 1024)
  const calls: string[] = []
  const buffer = { destroy() { calls.push('buffer.destroy') } }
  const texture = { createView() { return {} }, destroy() { calls.push('texture.destroy') } }
  const device = {
    createShaderModule(options: { code: string; label?: string }) {
      calls.push('createShaderModule')
      expect(options.code).toContain('futureoxFullscreen')
      return { label: options.label, getCompilationInfo: async (): Promise<{ messages: { type: string; message: string }[] }> => ({ messages: [] }) }
    },
    createBindGroupLayout() { calls.push('createBindGroupLayout'); return {} },
    createPipelineLayout() { calls.push('createPipelineLayout'); return {} },
    createRenderPipeline() { calls.push('createRenderPipeline'); return {} },
    createBuffer() { calls.push('createBuffer'); return buffer },
    createBindGroup() { calls.push('createBindGroup'); return {} },
    createTexture() { calls.push('createTexture'); return texture },
    createCommandEncoder() {
      calls.push('createCommandEncoder')
      return {
        beginRenderPass() {
          calls.push('beginRenderPass')
          return { setPipeline() {}, setBindGroup() {}, draw() { calls.push('draw') }, end() {} }
        },
        finish() { return {} },
      }
    },
    queue: { writeBuffer() { calls.push('writeBuffer') }, submit() { calls.push('submit') } },
  } as unknown as GPUDevice
  const handle = await createShaderPipeline(device, shader)
  const frame = renderShaderFrame(device, handle, { width: 99999, height: 16 })
  expect(frame.width).toBeLessThanOrEqual(2048)
  frame.dispose()
  handle.dispose()
  expect(calls.filter(call => call === 'draw')).toHaveLength(1)
  expect(calls).toContain('writeBuffer')
  expect(calls).toContain('submit')
  expect(calls).toContain('texture.destroy')
  expect(calls).toContain('buffer.destroy')
  expect(() => renderShaderFrame(device, handle, { width: 8, height: 8 })).toThrow(/释放/)
  const broken = {
    ...device,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [{ type: 'error', message: 'bad type' }] }) }),
  } as unknown as GPUDevice
  await expect(createShaderPipeline(broken, shader)).rejects.toThrow(/编译失败/)
})

test('zero-network QuickJS Code Layer sandbox records bounded draw commands and rejects runaway or hostile input', async () => {
  const ok = await runCodeLayer({ source: VALID_CODE, width: 200, height: 120 })
  expect(ok.ok).toBe(true)
  if (!ok.ok) return
  expect(ok.commands.map(command => command.op)).toEqual(['clear', 'fillRect', 'fillText'])
  expect(ok.commands[1]).toMatchObject({ x: 12, y: 16, width: 80, height: 40, color: '#ff5533' })
  const noNetwork = await runCodeLayer({
    source: `function render(ctx) {
      if (typeof fetch === 'function' || typeof XMLHttpRequest === 'function' || typeof WebSocket === 'function') {
        ctx.clear('#ff0000');
      } else {
        ctx.clear('#00ff00');
      }
    }`,
    width: 20,
    height: 20,
  })
  expect(noNetwork.ok).toBe(true)
  if (noNetwork.ok) expect(noNetwork.commands).toEqual([{ op: 'clear', color: '#00ff00' }])
  const thrown = await runCodeLayer({ source: 'function render() { throw new Error("boom") }', width: 20, height: 20 })
  expect(thrown).toMatchObject({ ok: false, code: 'code_layer_error', message: 'boom' })
  const timeout = await runCodeLayer({ source: 'function render() { while (true) {} }', width: 20, height: 20, limits: { runtimeMs: 25 } })
  expect(timeout).toMatchObject({ ok: false, code: 'code_layer_timeout' })
  const limit = await runCodeLayer({ source: "function render(ctx) { for (let i = 0; i < 2000; i++) ctx.fillRect(0, 0, 1, 1, '#fff') }", width: 20, height: 20, limits: { runtimeMs: 2000 } })
  expect(limit).toMatchObject({ ok: false, code: 'code_layer_limit' })
  const badColor = await runCodeLayer({ source: "function render(ctx) { ctx.fillRect(0, 0, 10, 10, 'url(https://evil.test)') }", width: 20, height: 20 })
  expect(badColor).toMatchObject({ ok: false, code: 'code_layer_limit' })
  expect(isExecutableCodeLayerSource(VALID_CODE)).toBe(true)
  expect(isExecutableCodeLayerSource('SECRET_PAYLOAD')).toBe(false)
  expect(figCodeLayerFromRecord({ type: 'CODE_LAYER', codeLayer: VALID_CODE })?.source).toBe(VALID_CODE)
  expect(figCodeLayerFromRecord({ type: 'CODE_LAYER', codeLayer: 'SECRET_PAYLOAD' })).toBeUndefined()
})

test('Code Layer command validation, clamping and Canvas2D command drawing stay inert', () => {
  expect(clampCodeLayerSize(9000, 0)).toEqual({ width: 2048, height: 1 })
  expect(resolveCodeLayerLimits({ runtimeMs: 20, maxCommands: 9000 })).toMatchObject({ runtimeMs: 20, maxCommands: 1024 })
  expect(sanitizeCodeLayerCommands([{ op: 'clear', color: '#123456' }])).toHaveLength(1)
  expect(() => sanitizeCodeLayerCommands([{ op: 'clear', color: 'url(https://evil.test)' }])).toThrow(/invalid draw command/)
  expect(() => sanitizeCodeLayerCommands(Array.from({ length: 4 }, () => ({ op: 'clear', color: '#000' })), { maxCommands: 2, maxPathPoints: 4, maxTextChars: 4 })).toThrow(/too many/)
  const calls: string[] = []
  const context = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textBaseline: 'alphabetic' as const,
    clearRect() { calls.push('clearRect') }, fillRect() { calls.push('fillRect') }, strokeRect() { calls.push('strokeRect') },
    beginPath() { calls.push('beginPath') }, moveTo() { calls.push('moveTo') }, lineTo() { calls.push('lineTo') },
    closePath() { calls.push('closePath') }, fill() { calls.push('fill') }, stroke() { calls.push('stroke') },
    fillText() { calls.push('fillText') }, arc() { calls.push('arc') }, setLineDash() { calls.push('setLineDash') },
  }
  drawCodeLayerCommands(context as unknown as CanvasRenderingContext2D, sanitizeCodeLayerCommands([
    { op: 'clear', color: '#000000' },
    { op: 'fillRect', x: 1, y: 2, width: 3, height: 4, color: '#ff0000' },
    { op: 'circle', x: 10, y: 10, radius: 4, fill: '#00ff00' },
    { op: 'path', points: [[0, 0], [10, 10]], close: true, stroke: '#0000ff', lineWidth: 2 },
  ]), 100, 100)
  expect(calls).toContain('fillRect')
  expect(calls).toContain('arc')
  expect(calls).toContain('closePath')
})

const FIG_SCHEMA_5861: Schema = {
  package: null,
  definitions: [
    { name: 'NodeType', line: 1, column: 1, kind: 'ENUM', fields: [
      { name: 'NONE', line: 1, column: 1, type: null, isArray: false, isDeprecated: false, value: 0 },
      { name: 'DOCUMENT', line: 2, column: 1, type: null, isArray: false, isDeprecated: false, value: 1 },
      { name: 'CANVAS', line: 3, column: 1, type: null, isArray: false, isDeprecated: false, value: 2 },
      { name: 'RECTANGLE', line: 4, column: 1, type: null, isArray: false, isDeprecated: false, value: 3 },
      { name: 'CODE_LAYER', line: 5, column: 1, type: null, isArray: false, isDeprecated: false, value: 4 },
    ] },
    { name: 'PaintType', line: 1, column: 1, kind: 'ENUM', fields: [
      { name: 'SOLID', line: 1, column: 1, type: null, isArray: false, isDeprecated: false, value: 0 },
      { name: 'SHADER', line: 2, column: 1, type: null, isArray: false, isDeprecated: false, value: 1 },
    ] },
    { name: 'GUID', line: 1, column: 1, kind: 'STRUCT', fields: [
      { name: 'sessionID', line: 1, column: 1, type: 'uint', isArray: false, isDeprecated: false, value: 1 },
      { name: 'localID', line: 2, column: 1, type: 'uint', isArray: false, isDeprecated: false, value: 2 },
    ] },
    { name: 'ParentIndex', line: 1, column: 1, kind: 'STRUCT', fields: [
      { name: 'guid', line: 1, column: 1, type: 'GUID', isArray: false, isDeprecated: false, value: 1 },
      { name: 'position', line: 2, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 2 },
    ] },
    { name: 'Vector', line: 1, column: 1, kind: 'STRUCT', fields: [
      { name: 'x', line: 1, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 1 },
      { name: 'y', line: 2, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 2 },
    ] },
    { name: 'Color', line: 1, column: 1, kind: 'STRUCT', fields: [
      { name: 'r', line: 1, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 1 },
      { name: 'g', line: 2, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 2 },
      { name: 'b', line: 3, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 3 },
      { name: 'a', line: 4, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 4 },
    ] },
    { name: 'Paint', line: 1, column: 1, kind: 'MESSAGE', fields: [
      { name: 'type', line: 1, column: 1, type: 'PaintType', isArray: false, isDeprecated: false, value: 1 },
      { name: 'color', line: 2, column: 1, type: 'Color', isArray: false, isDeprecated: false, value: 2 },
      { name: 'opacity', line: 3, column: 1, type: 'float', isArray: false, isDeprecated: false, value: 3 },
      { name: 'visible', line: 4, column: 1, type: 'bool', isArray: false, isDeprecated: false, value: 4 },
      { name: 'shaderCode', line: 5, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 5 },
    ] },
    { name: 'NodeChange', line: 1, column: 1, kind: 'MESSAGE', fields: [
      { name: 'guid', line: 1, column: 1, type: 'GUID', isArray: false, isDeprecated: false, value: 1 },
      { name: 'type', line: 2, column: 1, type: 'NodeType', isArray: false, isDeprecated: false, value: 2 },
      { name: 'name', line: 3, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 3 },
      { name: 'parentIndex', line: 4, column: 1, type: 'ParentIndex', isArray: false, isDeprecated: false, value: 4 },
      { name: 'size', line: 5, column: 1, type: 'Vector', isArray: false, isDeprecated: false, value: 5 },
      { name: 'fillPaints', line: 6, column: 1, type: 'Paint', isArray: true, isDeprecated: false, value: 6 },
      { name: 'codeLayer', line: 7, column: 1, type: 'string', isArray: false, isDeprecated: false, value: 7 },
    ] },
    { name: 'Message', line: 1, column: 1, kind: 'MESSAGE', fields: [
      { name: 'nodeChanges', line: 1, column: 1, type: 'NodeChange', isArray: true, isDeprecated: false, value: 1 },
    ] },
  ],
}
const schemaPart5861 = deflateSync(encodeBinarySchema(FIG_SCHEMA_5861))
const encoder5861 = compileSchema(FIG_SCHEMA_5861)
const guid5861 = (localID: number) => ({ sessionID: 1, localID })
function buildFig5861(nodeChanges: Record<string, unknown>[]): Uint8Array {
  const payload = deflateSync(encoder5861.encodeMessage({ nodeChanges }))
  const parts = [schemaPart5861, payload]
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

test('valid FIG shader fills and executable Code Layers import locally while invalid payloads keep explicit diagnostics', () => {
  const result = importFig(buildFig5861([
    { guid: guid5861(1), type: 'DOCUMENT', name: 'Local 2026' },
    { guid: guid5861(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid5861(1), position: 'a' } },
    {
      guid: guid5861(3), type: 'CODE_LAYER', name: 'Live Widget',
      parentIndex: { guid: guid5861(2), position: 'a' }, size: { x: 200, y: 120 }, codeLayer: VALID_CODE,
    },
    {
      guid: guid5861(4), type: 'RECTANGLE', name: 'Shader Box',
      parentIndex: { guid: guid5861(2), position: 'b' }, size: { x: 140, y: 80 },
      fillPaints: [{ type: 'SHADER', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true, shaderCode: SIMPLE_SOURCE }],
    },
  ]), 'local-2026.fig')
  expect(result.diagnostics).toBeUndefined()
  const nodes = Object.values(result.document.nodes)
  const code = nodes.find(entry => entry.name === 'Live Widget')
  expect(code?.kind).toBe('frame')
  expect(code?.codeLayer).toMatchObject({ language: 'javascript', source: VALID_CODE, entry: 'render' })
  const shaderBox = nodes.find(entry => entry.name === 'Shader Box')
  expect(shaderBox?.fills).toHaveLength(1)
  expect(shaderBox?.fills[0].kind).toBe('shader')
  expect(shaderBox?.fills[0].shader?.source).toContain('@fragment fn main')
  expect(result.document.schemaVersion).toBe(44)
  expect(validateDocument(result.document)).toBe(result.document)

  const invalid = importFig(buildFig5861([
    { guid: guid5861(11), type: 'DOCUMENT', name: 'Invalid 2026' },
    { guid: guid5861(12), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid5861(11), position: 'a' } },
    {
      guid: guid5861(13), type: 'CODE_LAYER', name: 'Opaque Widget',
      parentIndex: { guid: guid5861(12), position: 'a' }, size: { x: 200, y: 120 }, codeLayer: 'SECRET_REACT_PAYLOAD',
    },
    {
      guid: guid5861(14), type: 'RECTANGLE', name: 'Opaque Shader',
      parentIndex: { guid: guid5861(12), position: 'b' }, size: { x: 140, y: 80 },
      fillPaints: [{ type: 'SHADER', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true, shaderCode: 'SECRET_SHADER' }],
    },
  ]), 'invalid-2026.fig')
  expect(invalid.diagnostics).toEqual([
    { code: 'unsupported_feature', feature: 'figma_code_layer', count: 1 },
    { code: 'unsupported_feature', feature: 'figma_shader_fill', count: 1 },
  ])
  expect(JSON.stringify({ diagnostics: invalid.diagnostics, warnings: invalid.warnings })).not.toContain('SECRET_')
})

test('Editor edits adding shader or Code Layer raise schema 44 atomically', () => {
  const doc = blank('Auto raise 44')
  doc.schemaVersion = 43
  const frame = node('frame', 0, 0, 100, 80)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    editor.updateProperties([frame.id], draft => {
      draft.codeLayer = { language: 'javascript', source: VALID_CODE, entry: 'render' }
      draft.fills = [{ ...paint('#818cf8', 'shader'), shader: defaultShaderDefinition('auto-shader', 'Auto') }]
    }, '添加着色器与代码图层')
    expect(editor.state.doc.schemaVersion).toBe(44)
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(VALID_CODE)
    expect(validateDocument(editor.state.doc)).toBe(editor.state.doc)
  } finally {
    editor.dispose()
  }
})

test('schema 44 .fig export/import round-trips shader fill/effect and sandboxed Code Layer', () => {
  const doc = blank('Roundtrip 5861')
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Shader Frame'
  frame.fills = [paint('#ff5533', 'shader')]
  frame.fills[0].shader = defaultShaderDefinition('roundtrip-fill', 'Roundtrip Fill')
  frame.fills[0].opacity = 0.7
  frame.effects = [effect('shader')]
  frame.effects[0].shader = defaultShaderDefinition('roundtrip-effect', 'Roundtrip Effect')
  frame.effects[0].opacity = 0.4
  frame.codeLayer = { language: 'javascript', source: VALID_CODE, entry: 'render' }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.schemaVersion = 44
  expect(validateDocument(doc)).toBe(doc)
  const exported = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[]]
  const imported = importFig(exported[0], 'roundtrip-5861.fig')
  expect(imported.diagnostics).toBeUndefined()
  const reopened = Object.values(imported.document.nodes).find(entry => entry.name === 'Shader Frame')
  expect(reopened?.fills[0]).toMatchObject({ kind: 'shader', shader: { id: 'roundtrip-fill' } })
  expect(reopened?.fills[0].opacity).toBeCloseTo(0.7)
  expect(reopened?.effects[0]).toMatchObject({ kind: 'shader', shader: { id: 'roundtrip-effect' } })
  expect(reopened?.effects[0].opacity).toBeCloseTo(0.4)
  expect(reopened?.codeLayer).toMatchObject({ language: 'javascript', source: VALID_CODE, entry: 'render' })
  expect(imported.document.schemaVersion).toBe(44)
  expect(validateDocument(imported.document)).toBe(imported.document)
})

// Keep the shared text style helper referenced for schema imports in this test bundle.
void defaultTextStyle
