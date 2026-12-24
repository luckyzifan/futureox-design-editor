import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke, uid, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { createClip } from './animation'
import { copyReferencedRasterAssets } from './raster-assets'
import { planNodePaste, selectedDocument, serializeNodePacket } from './clipboard-core'
import { removePagesAtomic } from './page-batch-commands'
import {
  collectionReferences, forceDeleteVariable, forceDeleteVariableCollection,
  forceDeleteVariableMode, modeReferences,
} from './variable-editing'
import {
  VectorEngine, export_fig_relaxed_report_json, export_fig_report_json, export_sketch_report_json,
} from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function renderPage(doc: DesignDocument, pageId = doc.pages[0].id) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId, width: 16, height: 16, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, grid: false, rasterProfile: 'analytic',
    }))
  } finally { engine.free() }
}
function patternPaint(sourceId: string) {
  return { ...paint('#ffffff', 'pattern'), sourceNodeId: sourceId }
}

function patternPageFixture() {
  const doc = blank('Pattern delete cascade')
  doc.schemaVersion = 42
  const source = node('rectangle', 10, 10, 20, 20)
  source.name = 'Pattern source'
  source.fills = [paint('#e11d48')]
  const target = node('rectangle', 60, 10, 32, 32)
  target.name = 'Pattern target'
  target.fills = [patternPaint(source.id)]
  target.strokes = [{ ...stroke('#111111', 1), paint: patternPaint(source.id) }]
  doc.nodes = { [source.id]: source, [target.id]: target }
  doc.pages[0].children = [source.id, target.id]
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: { nodeMetadata: { [source.id]: { format: 'fig' }, [target.id]: { format: 'fig' } } },
  }
  return { doc, source, target }
}

test('#6158 deleting a same-page pattern source cleans every reference and keeps exports valid', () => {
  const { doc, source, target } = patternPageFixture()
  // Also cover a paint style and an animation keyframe reference.
  doc.designSystem!.styles.pattern = { name: 'Pattern', kind: 'paint', value: [patternPaint(source.id)] }
  const animated = node('rectangle', 120, 10, 20, 20)
  animated.fills = [paint('#2563eb')]
  doc.nodes[animated.id] = animated
  doc.pages[0].children.push(animated.id)
  const clip = createClip(doc, doc.pages[0].id, [animated.id])
  clip.tracks[0].keyframes[0].value.fills = [patternPaint(source.id)]
  clip.tracks[0].keyframes[1].value.fills = [patternPaint(source.id)]
  doc.animations = [clip]
  validateDocument(doc)
  const editor = makeEditor(doc)
  editor.removeNodes([source.id])
  const after = editor.state.doc
  expect(after.nodes[target.id].fills[0]).toMatchObject({ kind: 'solid' })
  expect(after.nodes[target.id].fills[0].sourceNodeId).toBeUndefined()
  expect(after.nodes[target.id].strokes[0].paint).toMatchObject({ kind: 'solid' })
  expect(after.nodes[target.id].strokes[0].paint.sourceNodeId).toBeUndefined()
  expect(after.designSystem!.styles.pattern.value).toEqual([expect.objectContaining({ kind: 'solid' })])
  expect(after.animations![0].tracks[0].keyframes[0].value.fills[0]).toMatchObject({ kind: 'solid' })
  expect(after.designSystem!.sketchContainers?.nodeMetadata).not.toHaveProperty(source.id)
  expect(() => validateDocument(after)).not.toThrow()
  expect(() => renderPage(after)).not.toThrow()
  expect(() => export_fig_report_json(JSON.stringify(after))).not.toThrow()
  expect(() => export_fig_relaxed_report_json(JSON.stringify(after))).not.toThrow()
  expect(() => export_sketch_report_json(JSON.stringify(after))).not.toThrow()
  editor.undo()
  expect(editor.state.doc.nodes[source.id]).toBeDefined()
  expect(editor.state.doc.nodes[target.id].fills[0]).toMatchObject({ kind: 'pattern', sourceNodeId: source.id })
})

test('#6158 deleting a page cleans pattern references, metadata, and transitive source chains without render crashes', () => {
  const doc = blank('Cross-page pattern cascade')
  doc.schemaVersion = 42
  const source = node('rectangle', 0, 0, 20, 20)
  source.fills = [paint('#dc2626')]
  const middle = node('rectangle', 40, 0, 20, 20)
  middle.fills = [patternPaint(source.id)]
  const target = node('rectangle', 80, 0, 40, 40)
  target.fills = [patternPaint(middle.id)]
  const pageA = uid(), pageB = uid(), pageC = uid()
  doc.nodes = { [source.id]: source, [middle.id]: middle, [target.id]: target }
  doc.pages = [
    { ...doc.pages[0], id: pageA, name: 'A', children: [target.id] },
    { ...doc.pages[0], id: pageB, name: 'B', children: [middle.id] },
    { ...doc.pages[0], id: pageC, name: 'C', children: [source.id] },
  ]
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: { nodeMetadata: { [source.id]: { format: 'fig' }, [middle.id]: { format: 'fig' } } },
  }
  validateDocument(doc)
  const editor = makeEditor(doc)
  expect(editor.removePage(pageC)).toBe(true)
  const after = editor.state.doc
  expect(after.nodes[middle.id].fills[0]).toMatchObject({ kind: 'solid' })
  expect(after.nodes[middle.id].fills[0].sourceNodeId).toBeUndefined()
  expect(after.nodes[target.id].fills[0]).toMatchObject({ kind: 'pattern', sourceNodeId: middle.id })
  expect(after.designSystem!.sketchContainers?.nodeMetadata).not.toHaveProperty(source.id)
  expect(after.designSystem!.sketchContainers?.nodeMetadata).toHaveProperty(middle.id)
  expect(() => validateDocument(after)).not.toThrow()
  expect(() => renderPage(after, pageA)).not.toThrow()
  expect(() => export_fig_report_json(JSON.stringify(after))).not.toThrow()
  expect(() => export_fig_relaxed_report_json(JSON.stringify(after))).not.toThrow()
  editor.undo()
  expect(editor.state.doc.nodes[middle.id].fills[0].sourceNodeId).toBe(source.id)
})

test('#6158 batch page deletion removes deleted node metadata', () => {
  const doc = blank('Batch page metadata')
  doc.schemaVersion = 42
  const keep = node('rectangle')
  const deletedA = node('rectangle')
  const deletedB = node('rectangle')
  const page1 = uid(), page2 = uid(), page3 = uid()
  doc.nodes = { [keep.id]: keep, [deletedA.id]: deletedA, [deletedB.id]: deletedB }
  doc.pages = [
    { ...doc.pages[0], id: page1, name: 'One', children: [deletedA.id] },
    { ...doc.pages[0], id: page2, name: 'Two', children: [deletedB.id] },
    { ...doc.pages[0], id: page3, name: 'Three', children: [keep.id] },
  ]
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: { nodeMetadata: { [deletedA.id]: { format: 'fig' }, [deletedB.id]: { format: 'fig' }, [keep.id]: { format: 'fig' } } },
  }
  const editor = makeEditor(doc)
  expect(removePagesAtomic(editor, [page1, page2])).toBe(true)
  expect(editor.state.doc.designSystem!.sketchContainers?.nodeMetadata).toEqual({ [keep.id]: { format: 'fig' } })
})

function variableDoc() {
  const doc = blank('Force variable delete')
  doc.schemaVersion = 42
  const system = doc.designSystem = emptySystem()
  system.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.collections.child = {
    name: 'Child', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'base',
    overrides: { baseColor: { Dark: '#ff0000' } },
  }
  system.activeModes = { base: 'Light', child: 'Light' }
  system.variables.baseColor = {
    name: 'Base color', collection: 'base', kind: 'color',
    values: { Light: '#000000', Dark: '#111111' },
  }
  system.variables.childCount = {
    name: 'Child count', collection: 'child', kind: 'number',
    values: { Light: 1, Dark: 2 },
  }
  const a = node('rectangle'), b = node('rectangle')
  a.name = 'Source'; b.name = 'Target'
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  return { doc, a, b }
}

test('#6158 force-deleting an extended parent collection unbinds child links and overrides atomically', () => {
  const { doc, a, b } = variableDoc()
  doc.prototype = { interactions: { [b.id]: [{ trigger: 'click', actions: [
    { kind: 'navigate', target: a.id },
    { kind: 'set-variable', targetVariableSetId: 'base', targetVariableModeId: 'Dark' },
  ] }] } }
  validateDocument(doc)
  const references = collectionReferences(doc, 'base', 'en')
  expect(references.some(line => line.includes('Child'))).toBe(true)
  const editor = makeEditor(doc)
  editor.change('Force delete base', draft => forceDeleteVariableCollection(draft, 'base'))
  const after = editor.state.doc
  expect(after.designSystem!.collections.base).toBeUndefined()
  expect(after.designSystem!.collections.child.extendsCollectionId).toBeUndefined()
  expect(after.designSystem!.collections.child.overrides).toBeUndefined()
  expect(after.designSystem!.variables.baseColor).toBeUndefined()
  expect(after.prototype!.interactions[b.id][0].actions).toHaveLength(1)
  expect(after.prototype!.interactions[b.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: a.id })
  expect(() => validateDocument(after)).not.toThrow()
  expect(() => renderPage(after)).not.toThrow()
})

test('#6158 force-deleting a mode cleans overrides and remaps prototype mode references', () => {
  const { doc, b } = variableDoc()
  doc.prototype = { interactions: { [b.id]: [{ trigger: 'click', actions: [
    { kind: 'set-variable', targetVariable: 'childCount', targetVariableModeId: 'Dark', value: 4 },
    { kind: 'set-variable', targetVariable: 'childCount', targetVariableData: { modeId: 'Dark' }, value: 4 },
    { kind: 'set-variable', targetVariableSetId: 'child', targetVariableModeId: 'Dark' },
    { kind: 'set-variable', targetVariableSetKey: 'child', targetVariableData: { modeId: 'Dark' } },
  ] }] } }
  validateDocument(doc)
  expect(modeReferences(doc, 'child', 'Dark', 'en').some(line => line.includes('override'))).toBe(true)
  const editor = makeEditor(doc)
  editor.change('Force delete Dark', draft => forceDeleteVariableMode(draft, 'child', 'Dark'))
  const after = editor.state.doc
  expect(after.designSystem!.collections.child.modes).toEqual(['Light'])
  expect(after.designSystem!.collections.child.overrides).toBeUndefined()
  expect(after.designSystem!.variables.childCount.values).toEqual({ Light: 1 })
  expect(after.prototype!.interactions[b.id][0].actions[0]).toMatchObject({
    kind: 'set-variable', targetVariable: 'childCount', targetVariableModeId: 'Light',
  })
  expect(after.prototype!.interactions[b.id][0].actions[1]).toMatchObject({
    kind: 'set-variable', targetVariable: 'childCount', targetVariableData: { modeId: 'Light' },
  })
  expect(after.prototype!.interactions[b.id][0].actions[2]).toMatchObject({
    kind: 'set-variable', targetVariableSetId: 'child', targetVariableModeId: 'Light',
  })
  expect(after.prototype!.interactions[b.id][0].actions[3]).toMatchObject({
    kind: 'set-variable', targetVariableSetKey: 'child', targetVariableData: { modeId: 'Light' },
  })
  expect(() => validateDocument(after)).not.toThrow()
})

test('#6158 force-deleting a variable cleans prototype conditions/actions/expressions and materializes aliases', () => {
  const { doc, a, b } = variableDoc()
  doc.designSystem!.variables.alias = {
    name: 'Alias', collection: 'base', kind: 'color',
    values: { Light: { alias: 'baseColor' }, Dark: { alias: 'baseColor' } },
  }
  doc.designSystem!.variables.otherCount = {
    name: 'Other count', collection: 'child', kind: 'number', values: { Light: 3, Dark: 4 },
  }
  doc.designSystem!.variables.baseCount = {
    name: 'Base count', collection: 'base', kind: 'number', values: { Light: 5, Dark: 6 },
  }
  doc.prototype = {
    interactions: {
      [a.id]: [
        { trigger: 'click', condition: { variable: 'baseColor', equals: '#000000' }, actions: [
          { kind: 'set-variable', targetVariable: 'baseColor', value: '#222222' },
        ] },
      ],
      [b.id]: [
        { trigger: 'click', actions: [
          { kind: 'navigate', target: a.id },
          { kind: 'if', expression: { kind: 'binary', op: 'gt', left: { kind: 'variable', id: 'baseCount' }, right: { kind: 'literal', value: 0 } }, thenActions: [{ kind: 'navigate', target: a.id }], elseActions: [] },
          { kind: 'set-variable', targetVariable: 'otherCount', expression: { kind: 'variable', id: 'baseCount' } },
        ] },
      ],
    },
  }
  validateDocument(doc)
  const editor = makeEditor(doc)
  editor.change('Force delete baseColor', draft => forceDeleteVariable(draft, 'baseColor'))
  expect(editor.state.doc.designSystem!.variables.alias.values).toEqual({ Light: '#000000', Dark: '#111111' })
  expect(editor.state.doc.prototype!.interactions[a.id]).toBeUndefined()
  editor.change('Force delete baseCount', draft => forceDeleteVariable(draft, 'baseCount'))
  const after = editor.state.doc
  const actions = after.prototype!.interactions[b.id][0].actions
  expect(actions).toHaveLength(1)
  expect(actions[0]).toMatchObject({ kind: 'navigate', target: a.id })
  expect(() => validateDocument(after)).not.toThrow()
  expect(JSON.stringify(after.prototype)).not.toContain('baseColor')
  expect(JSON.stringify(after.prototype)).not.toContain('baseCount')
})

test('#6158 failed alias materialization during force delete fails closed without deleting a required mode key', () => {
  const doc = blank('Alias fail closed')
  doc.schemaVersion = 42
  const system = doc.designSystem = emptySystem()
  system.collections.c = { name: 'Cycle', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.c = 'Light'
  system.variables.target = { name: 'Target', collection: 'c', kind: 'number', values: { Light: { alias: 'loop' } } }
  system.variables.loop = { name: 'Loop', collection: 'c', kind: 'number', values: { Light: { alias: 'target' } } }
  system.variables.alias = { name: 'Alias', collection: 'c', kind: 'number', values: { Light: { alias: 'target' } } }
  expect(() => forceDeleteVariable(doc, 'target')).toThrow()
  expect(doc.designSystem!.variables.target.values.Light).toEqual({ alias: 'loop' })
  expect(doc.designSystem!.variables.alias.values.Light).toEqual({ alias: 'target' })
})

test('#6158 cross-document clipboard copies fd-raster assets referenced only by animation keyframes', () => {
  const key = 'fd-raster:11111111-2222-4333-8444-555555555555'
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const source = blank('Animated raster')
  source.schemaVersion = 42
  source.designSystem = { ...emptySystem(), rasterAssets: { [key]: png } }
  const box = node('rectangle', 0, 0, 20, 20)
  box.fills = [paint('#0ea5e9')]
  source.nodes[box.id] = box
  source.pages[0].children = [box.id]
  const clip = createClip(source, source.pages[0].id, [box.id])
  for (const keyframe of clip.tracks[0].keyframes) {
    keyframe.value.fills = [{ ...paint('#ffffff', 'image'), image: key }]
  }
  source.animations = [clip]
  validateDocument(source)
  const direct = blank('Direct copy')
  copyReferencedRasterAssets(direct, source, [box])
  expect(direct.designSystem?.rasterAssets?.[key]).toBe(png)
  const selected = selectedDocument(source, [box.id], 'Clipboard')
  expect(selected.document.designSystem?.rasterAssets?.[key]).toBe(png)
  expect(selected.document.animations?.[0].tracks[0].keyframes[0].value.fills[0].image).toBe(key)
  validateDocument(selected.document)
  const target = blank('Target')
  const packet = serializeNodePacket(source, [box.id])
  const plan = planNodePaste(target, packet, { pageId: target.pages[0].id, mode: 'inPlace' })
  expect(plan.candidate.designSystem?.rasterAssets?.[key]).toBe(png)
  expect(plan.candidate.animations?.[0].tracks[0].keyframes[0].value.fills[0].image).toBe(key)
  validateDocument(plan.candidate)
})
