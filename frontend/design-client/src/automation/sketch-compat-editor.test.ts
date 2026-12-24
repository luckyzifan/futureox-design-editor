import { it, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Editor } from '../engine'
import { blank, node, stroke, type DesignDocument } from '../model'
import { emptySystem } from '../design-system'
import { createEditorDesignAutomation } from './index'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
import { DesignMcpServer } from '../../../design-mcp/src/server.mjs'
import { SketchCompatibilityBackend } from '../../../design-mcp/src/sketch-compat.mjs'

type Json = Record<string, any>
async function connect(doc: DesignDocument, sketch: boolean, authorize = true, scope: 'read' | 'write' = 'read') {
  const editor = new Editor(doc), api = createEditorDesignAutomation(editor)
  const dispatched: string[] = []
  const operation = new OperationBackend({
    capabilities: api.capabilities(), scope, target: { documentId: doc.id, session: editor.sessionGeneration },
    execute: request => { dispatched.push(request.method); return api.execute(request) },
  })
  const backend = sketch ? new SketchCompatibilityBackend({ connect: async () => {
    if (!authorize) throw Error('Authorized bridge required')
    return operation
  } }) : operation
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
  diagnostics.resume()
  const server = new DesignMcpServer({ backend, input, output, diagnostics, designPrompts: !sketch }).start()
  let id = 0, buffer = ''
  const pending = new Map<number, (message: Json) => void>()
  output.on('data', part => {
    buffer += part
    let i: number
    while ((i = buffer.indexOf('\n')) >= 0) {
      const packet = JSON.parse(buffer.slice(0, i))
      buffer = buffer.slice(i + 1)
      pending.get(packet.id)?.(packet)
      pending.delete(packet.id)
    }
  })
  const rpc = (method: string, params: Json = {}) => new Promise<Json>((resolve, reject) => {
    const next = ++id
    const timer = setTimeout(() => { pending.delete(next); reject(Error('fixture request timed out')) }, 10000)
    pending.set(next, reply => { clearTimeout(timer); resolve(reply) })
    input.write(JSON.stringify({ jsonrpc: '2.0', id: next, method, params }) + '\n')
  })
  try {
    const initialized = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'isolated-probe', version: '1' } })
    expect(initialized.result.protocolVersion).toBe('2025-11-25')
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    const call = (name: string, args: Json = {}) => rpc('tools/call', { name, arguments: args })
    const close = async () => { await server.close(); api.dispose(); editor.dispose(); input.destroy(); output.destroy(); diagnostics.destroy() }
    return { editor, api, rpc, call, dispatched, nativeCatalog: operation.listTools(), close }
  } catch (e) {
    await server.close(); api.dispose(); editor.dispose(); input.destroy(); output.destroy(); diagnostics.destroy()
    throw e
  }
}

it('negotiates an explicit local Sketch catalog, then inspects a real document using the same read authority', async () => {
  const expectedKernel = process.env.FUTUREOX_EXPECT_KERNEL_SHA256
  if (expectedKernel) {
    const kernel = readFileSync(new URL('../generated/design-kernel/design_kernel_bg.wasm', import.meta.url))
    expect(createHash('sha256').update(kernel).digest('hex')).toBe(expectedKernel)
  }
  const doc = blank('Synthetic bound doc')
  doc.schemaVersion = 23
  const frame = node('frame', 10, 20, 48, 28), graphic = node('frame', 200, 30, 20, 32), child = node('rectangle', 6, 8, 9, 10)
  frame.name = graphic.name = 'Two same names'
  graphic.graphic = true
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [graphic.id]: graphic, [child.id]: child }
  doc.pages[0].children = [graphic.id, frame.id]
  doc.pages.push({ ...blank().pages[0], name: 'Empty page' })
  const native = await connect(doc, false)
  const compat = await connect(doc, true)
  try {
    const before = JSON.stringify(compat.editor.authoredDocument), revision = compat.editor.state.version
    const baselineCatalog = (await native.rpc('tools/list')).result.tools
    expect(baselineCatalog).toEqual(native.nativeCatalog)
    expect(baselineCatalog.every((entry: Json) => entry.name.startsWith('design_'))).toBe(true)
    expect((await native.rpc('prompts/list')).result.prompts.length).toBeGreaterThan(0)
    expect((await native.call('get_guide', { topic: 'mcp' })).error.code).toBe(-32602)

    expect((await compat.rpc('tools/list')).result.tools.map((t: Json) => t.name)).toEqual(['get_guide', 'get_document_info', 'get_layer_tree_summary', 'get_libraries', 'get_comments', 'get_design_assets', 'get_symbol_overrides'])
    for (const topic of ['mcp', 'use']) {
      const reply = (await compat.call('get_guide', { topic })).result
      expect(reply.isError).toBe(false)
      expect(reply.structuredContent.result).toMatchObject({ topic, compatibility: 'partial-local' })
      expect(reply.content[0].text).toMatch(/Futureox|frame/)
    }
    expect((await compat.call('get_guide', { topic: 'assets' })).result.structuredContent.error.code).toBe('unsupported_topic')
    expect((await compat.call('get_document_info', { targetDocumentID: 'other' })).result.structuredContent.error.code).toBe('document_mismatch')
    for (const name of ['get_screenshot', 'run_code', 'design_document_rename']) {
      expect((await compat.call(name)).error.code).toBe(-32602)
    }
    expect((await compat.rpc('prompts/list')).result.prompts).toEqual([])
    expect((await compat.rpc('prompts/get', { name: 'design_to_code' })).error.code).toBe(-32602)
    expect(compat.dispatched).toEqual([])
    for (const args of [{}, { targetDocumentID: doc.id }]) {
      const overview = (await compat.call('get_document_info', args)).result.structuredContent
      expect(overview).toMatchObject({ ok: true, documentId: doc.id, session: compat.editor.sessionGeneration, revision })
      expect(overview.result.documentID).toBe(doc.id)
      expect(overview.result.fileNameSource).toBe('authored-document-name')
      expect(overview.result.pages).toEqual([
        { id: doc.pages[0].id, name: doc.pages[0].name, layerCount: 3, sections: [], frames: [
          { id: graphic.id, type: 'Graphic', name: graphic.name, x: 200, y: 30, width: 20, height: 32 },
          { id: frame.id, type: 'Frame', name: frame.name, x: 10, y: 20, width: 48, height: 28 },
        ] },
        { id: doc.pages[1].id, name: 'Empty page', layerCount: 0, sections: [], frames: [] },
      ])
      expect(overview.result.nodes).toBeUndefined()
    }
    expect(compat.dispatched).toEqual(['document.get', 'document.get'])
    expect(JSON.stringify(compat.editor.authoredDocument)).toBe(before)
    expect(compat.editor.state.version).toBe(revision)
    console.log('SKETCH_COMPAT_OBS ' + JSON.stringify({ nativeCatalogCount: baselineCatalog.length, compatibleTools: ['get_guide','get_document_info','get_design_assets', 'get_symbol_overrides'], frameKinds: ['Graphic','Frame'], unchanged: true }))
  } finally { await compat.close(); await native.close() }
})

it('does not expose guides or document info through an unauthenticated adapter', async () => {
  const session = await connect(blank(), true, false)
  try {
    expect((await session.rpc('tools/list')).error).toBeDefined()
    expect((await session.call('get_guide', { topic: 'mcp' })).error).toBeDefined()
    expect(session.dispatched).toEqual([])
  } finally { await session.close() }
})

it('reads only the granted local Sketch templates, color swatches and layer styles', async () => {
  const doc = blank('Local inventory')
  doc.schemaVersion = 32
  const frame = node('frame', 0, 0, 80, 60)
  const graphic = node('frame', 100, 0, 80, 60)
  const ordinary = node('frame', 200, 0, 80, 60)
  frame.name = graphic.name = ordinary.name = 'Card'
  frame.sketchTemplate = graphic.sketchTemplate = true
  graphic.graphic = true
  doc.pages[0].children = [frame.id, graphic.id, ordinary.id]
  doc.nodes = { [frame.id]: frame, [graphic.id]: graphic, [ordinary.id]: ordinary }
  const swatch = '10000000-0000-4000-8000-000000000001'
  const color = { kind: 'color' as const, collection: 'palette', name: 'Azure', values: { Day: '#0088ff' } }
  doc.designSystem = {
    collections: { palette: { name: 'Palette', modes: ['Day'], defaultMode: 'Day' } },
    variables: { [swatch]: color, plain: { ...color } }, activeModes: {}, libraries: {},
    sketchContainers: { sketchSwatchVariables: { [swatch]: swatch } },
    styles: { card: { kind: 'paint', name: 'Card', value: [] }, grid: { kind: 'grid', name: 'Grid', value: [] } },
  }
  const client = await connect(doc, true)
  try {
    const revision = client.editor.state.version
    const before = client.editor.authoredDocument
    for (const [kind, id, name] of [
      ['frame-template', frame.id, 'Card'], ['graphic-template', graphic.id, 'Card'],
      ['color-swatch', swatch, 'Azure'], ['layer-style', 'card', 'Card'],
    ]) {
      const response = (await client.call('get_design_assets', {
        kind, targetDocumentID: doc.id, expectedRevision: revision, expectedSession: client.editor.sessionGeneration,
      })).result.structuredContent
      expect(response.ok, JSON.stringify(response.error)).toBe(true)
      expect(response.result.items).toEqual([{ id, name }])
    }
    expect(client.dispatched).toEqual(Array(4).fill('document.get'))
    expect(client.editor.authoredDocument).toBe(before)
    expect(client.editor.state.version).toBe(revision)
  } finally { await client.close() }
})

it('offers bounded local review and baked scale writes in a write-authorized sketch catalog and exposes MCP-created Sketch swatches', async () => {
  const doc = blank('Sketch write bridge')
  doc.schemaVersion = 4
  const collection = emptySystem()
  collection.collections.SketchColors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  collection.activeModes.SketchColors = 'Default'
  doc.designSystem = collection
  const frame = node('frame', 10, 20, 100, 80), child = node('text', 8, 12, 40, 30)
  child.text = 'Scale'; child.fontSize = 12; child.strokes = [{ ...stroke(), width: 2 }]
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const client = await connect(doc, true, true, 'write')
  try {
    const tools = (await client.rpc('tools/list')).result.tools.map((t: Json) => t.name)
    for (const name of ['get_layer_tree_summary', 'get_libraries', 'get_comments', 'save_comment', 'edit_comment', 'delete_comment', 'design_selection_scale', 'design_component_create', 'design_layout_add']) {
      expect(tools).toContain(name)
    }
    const tree = (await client.call('get_layer_tree_summary', { targetDocumentID: doc.id, layerID: frame.id })).result.structuredContent
    expect(tree.ok).toBe(true)
    expect(tree.result.text).toContain(`id=${child.id}`)
    const fence = () => ({ documentId: doc.id, session: client.editor.sessionGeneration, expectedRevision: client.editor.state.version })
    const scaled = (await client.call('design_selection_scale', { params: { ids: [frame.id], factor: 2, anchor: 0 }, ...fence() })).result.structuredContent
    expect(scaled.ok, JSON.stringify(scaled)).toBe(true)
    expect(client.editor.state.doc.nodes[frame.id].width).toBe(200)
    expect(client.editor.state.doc.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 10, 20])
    expect(client.editor.state.doc.nodes[child.id].fontSize).toBe(24)
    expect(client.editor.state.doc.nodes[child.id].strokes[0].width).toBe(4)
    const base = () => ({ targetDocumentID: doc.id, expectedSession: client.editor.sessionGeneration, expectedRevision: client.editor.state.version })
    const created = (await client.call('save_comment', { ...base(), pageID: doc.pages[0].id, x: 4, y: 5, text: 'Needs review' })).result.structuredContent
    expect(created.ok, JSON.stringify(created)).toBe(true)
    const reviewId = created.result.thread.id
    const reply = (await client.call('save_comment', { ...base(), annotationID: reviewId, text: 'Fixed' })).result.structuredContent
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    const replyId = reply.result.message.id
    const listed = (await client.call('get_comments', { targetDocumentID: doc.id, annotationID: reviewId })).result.structuredContent
    expect(listed.ok, JSON.stringify(listed)).toBe(true)
    expect(listed.result.thread.messages).toHaveLength(2)
    const edited = (await client.call('edit_comment', { ...base(), annotationID: reviewId, messageID: replyId, text: 'Verified' })).result.structuredContent
    expect(edited.ok, JSON.stringify(edited)).toBe(true)
    const removed = (await client.call('delete_comment', { ...base(), annotationID: reviewId, messageID: replyId })).result.structuredContent
    expect(removed.ok, JSON.stringify(removed)).toBe(true)
    expect(client.editor.state.doc.reviews![0].messages).toHaveLength(1)
    const variableCreate = client.api.execute({ method: 'variable.create', params: { name: 'Brand', collectionId: 'SketchColors', kind: 'color', values: { Default: '#112233' } }, ...fence() })
    expect(variableCreate.ok, JSON.stringify(variableCreate)).toBe(true)
    const variableId = (variableCreate as { ok: true; result: { operations: { result: { id: string } }[] } }).result.operations[0].result.id
    const assets = (await client.call('get_design_assets', { kind: 'color-swatch', targetDocumentID: doc.id, expectedSession: client.editor.sessionGeneration, expectedRevision: client.editor.state.version })).result.structuredContent
    expect(assets.ok, JSON.stringify(assets)).toBe(true)
    expect(assets.result.items).toContainEqual({ id: variableId, name: 'Brand' })
  } finally { await client.close() }
})
