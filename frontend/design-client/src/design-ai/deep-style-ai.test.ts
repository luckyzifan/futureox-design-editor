import { expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, defaultTextStyle, effect, node, paint, stroke } from '../model'
import { emptySystem } from '../design-system'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'
import { summarizeAgentOperations } from './apply-operations'

test('AI Design API exposes deep shared styles, style bindings, and atomic style application', async () => {
  const doc = blank('AI Deep Style')
  const frame = node('frame', 0, 0, 320, 240)
  frame.name = 'Screen'
  const label = node('text', 16, 16, 180, 40)
  label.name = 'Title'
  label.text = 'Headline'
  label.textStyle = defaultTextStyle()
  label.fontSize = 24
  const card = node('rectangle', 16, 80, 180, 100)
  card.name = 'Card'
  frame.children = [label.id, card.id]
  doc.nodes[frame.id] = frame
  doc.nodes[label.id] = label
  doc.nodes[card.id] = card
  doc.pages[0].children = [frame.id]
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  doc.designSystem.activeModes.theme = 'Light'
  doc.designSystem.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#123456', Dark: '#abcdef' } }
  doc.designSystem.variables.space = { name: 'Space', kind: 'number', collection: 'theme', values: { Light: 8, Dark: 16 } }
  const editor = new Editor(doc)
  try {
    const bridge = new DesignMcpBridge(editor)
    const gate = new DesignToolGate()
    gate.unlockGroup('typography')
    gate.unlockGroup('layout')
    const tools = bridge.activeTools(gate)
    expect(tools.some(tool => tool.name === 'design_style_bindVariable')).toBe(true)
    expect(tools.some(tool => tool.name === 'design_style_unbindVariable')).toBe(true)
    expect(JSON.stringify(tools.find(tool => tool.name === 'design_style_create')?.inputSchema)).toContain('grid')

    const paintValue = [{ ...paint('#000000'), id: 'fill-1' }]
    const strokeValue = [{ ...stroke(), id: 'stroke-1' }]
    const effectValue = [{ ...effect('shadow'), id: 'effect-1' }]
    const operations = [
      { method: 'style.create', params: { id: 'layer-card', name: 'Card layer', kind: 'paint', value: paintValue, strokes: strokeValue, effects: effectValue, bindings: { 'fills.0.color': 'brand', 'effects.0.radius': 'space' } } },
      { method: 'style.create', params: { id: 'type-title', name: 'Title type', kind: 'text', value: { ...defaultTextStyle(), weight: 700 }, bindings: { fontSize: 'space' } } },
      { method: 'style.create', params: { id: 'grid-desktop', name: 'Desktop grid', kind: 'grid', value: [{ axis: 'column', count: 12, gutter: 16, margin: 24, color: '#ff0000', visible: true, opacity: 0.1 }] } },
      { method: 'style.bindVariable', params: { styleId: 'layer-card', path: 'strokes.0.paint.color', variableId: 'brand' } },
      { method: 'style.apply', params: { nodeId: card.id, field: 'fills', styleId: 'layer-card' } },
      { method: 'style.apply', params: { nodeId: label.id, field: 'textStyle', styleId: 'type-title' } },
      { method: 'style.apply', params: { nodeId: frame.id, field: 'layoutGrids', styleId: 'grid-desktop' } },
    ]
    const summary = summarizeAgentOperations(editor, operations)
    expect(summary.join('\n')).toContain('共享样式')
    expect(summary.join('\n')).toContain('绑定变量')

    const applied = await bridge.executeTool('design_batch_apply', { params: { label: 'Deep styles', operations } }, gate)
    expect(applied.ok, applied.output).toBe(true)
    expect(editor.state.doc.nodes[card.id].styleRefs?.fills).toBe('layer-card')
    expect(editor.state.doc.nodes[label.id].styleRefs?.textStyle).toBe('type-title')
    expect(editor.state.doc.nodes[frame.id].styleRefs?.layoutGrids).toBe('grid-desktop')
    expect(editor.state.doc.designSystem?.styles['grid-desktop']?.kind).toBe('grid')
    expect(editor.state.doc.designSystem?.styles['layer-card']?.bindings).toEqual({
      'fills.0.color': 'brand', 'effects.0.radius': 'space', 'strokes.0.paint.color': 'brand',
    })
    editor.undo()
    expect(editor.state.doc.designSystem?.styles['grid-desktop']).toBeUndefined()

    const result = await bridge.executeTool('design_batch_apply', { params: { label: 'Deep styles', operations } }, gate)
    expect(result.ok, result.output).toBe(true)
    const list = await bridge.executeTool('design_style_list', { params: { kind: 'grid' } }, gate)
    expect(list.ok, list.output).toBe(true)
    expect(list.output).toContain('grid-desktop')

    const defs = await bridge.executeTool('get_variable_defs', { nodeId: card.id }, gate)
    expect(defs.ok, defs.output).toBe(true)
    const data = defs.data as { variables: Array<{ id: string }>; styles: Array<{ id: string }> }
    expect(data.variables.map(item => item.id)).toEqual(expect.arrayContaining(['brand', 'space']))
    expect(data.styles.map(item => item.id)).toContain('layer-card')

    const gridDefs = await bridge.executeTool('get_variable_defs', { nodeId: frame.id }, gate)
    expect(gridDefs.ok, gridDefs.output).toBe(true)
    expect((gridDefs.data as { styles: Array<{ id: string }> }).styles.map(item => item.id)).toContain('grid-desktop')

    const context = await bridge.executeTool('get_design_context', { nodeId: card.id }, gate)
    expect(context.ok, context.output).toBe(true)
    expect(context.output).toContain('layer-card')

    const mismatch = await bridge.executeTool('design_style_apply', { params: { nodeId: card.id, field: 'layoutGrids', styleId: 'grid-desktop' } }, gate)
    expect(mismatch.ok).toBe(false)
    expect(mismatch.output).toContain('mismatch')
  } finally {
    editor.dispose()
  }
})
