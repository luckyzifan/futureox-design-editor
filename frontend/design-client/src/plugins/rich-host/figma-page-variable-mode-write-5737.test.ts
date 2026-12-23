import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, effect, node, paint, validateDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { createDesignAutomation } from '../../automation/core'
import { designSystemExtensions, validateDesignSystemDocument } from '../../automation/design-system'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({ name: 'Page variable mode edit', id: 'qa.figma.page-mode-edit', api: '1.0.0', main: 'main.js', editorType: ['figma'] })
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function fixture(hasMode: boolean) {
  const doc = blank('Page variable mode'); doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#0000ff' } }
  system.styles.palette = { name: 'Palette', kind: 'paint', value: [paint('#ff0000')], bindings: { 'fills.0.color': 'brand' } }
  const layer = node('rectangle', 10, 10, 50, 50)
  doc.nodes[layer.id] = layer; doc.pages[0].children = [layer.id]
  if (hasMode) doc.pages[0].variableModes = { theme: 'Dark' }
  validateDocument(doc)
  return { doc, layer }
}
for (const hasMode of [false, true]) for (const operation of ['read', 'name', 'move', 'bind-style'] as const) test('page mode retains its real value through plugin ' + operation + ' ' + hasMode, async () => {
  const { doc, layer } = fixture(hasMode), editor = new Editor(doc)
  try {
    const before = hash(encodeDocumentBinary(editor.authoredDocument)), report: any[] = []
    const action = operation === 'read' ? '' : operation === 'name' ? "n.name='Changed';" : operation === 'move' ? 'n.x=25;' : "n.strokeStyleId='palette';"
    const run = await openPlugin(editor, { manifest, ui: null, main: `const n=figma.getNodeById('${layer.id}');${action}figma.ui.postMessage({name:n.name,x:n.x,style:n.strokeStyleId});` }, { onPostMessage: value => report.push(value) }); run.close()
    expect(report).toHaveLength(1)
    const after = encodeDocumentBinary(editor.authoredDocument), cold = validateDocument(decodeDocumentBinary(after))
    expect(cold.pages[0].variableModes).toEqual(hasMode ? { theme: 'Dark' } : undefined)
    expect(cold.designSystem?.variables.brand).toEqual(doc.designSystem?.variables.brand)
    if (operation === 'name') expect(cold.nodes[layer.id].name).toBe('Changed')
    if (operation === 'move') expect(cold.nodes[layer.id].transform[4]).toBe(25)
    if (operation === 'bind-style') expect(cold.nodes[layer.id].styleRefs?.strokes).toBe('palette')
    if (operation === 'read') expect(hash(after)).toBe(before)
    else {
      editor.undo(); expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(before)
      editor.redo(); expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(after))
    }
  } finally { editor.dispose() }
}, 60_000)

for (const [kind, value] of [
  ['paint', [paint('#abcdef')]], ['text', defaultTextStyle()], ['effect', [effect('shadow')]],
  ['grid', [{ axis: 'column', count: 12, gutter: 16, margin: 24, color: '#ff0000', visible: true, opacity: 0.1 }]],
] as const) test('page modes preserve authored design system under actual automation style creation ' + kind, () => {
  const { doc } = fixture(true), editor = new Editor(doc)
  try {
    const before = hash(encodeDocumentBinary(editor.authoredDocument))
    const api = createDesignAutomation(editor, designSystemExtensions, [validateDesignSystemDocument])
    const execute = (params: Record<string, unknown>) => api.execute({ method: 'style.create', params, documentId: doc.id, session: editor.sessionGeneration, expectedRevision: editor.state.version })
    expect(execute({ id: 'new', name: 'New style', kind, value }).ok).toBe(true)
    const bytes = encodeDocumentBinary(editor.authoredDocument), cold = validateDocument(decodeDocumentBinary(bytes))
    expect(cold.pages[0].variableModes).toEqual({ theme: 'Dark' })
    expect(cold.designSystem?.styles.new.kind).toBe(kind)
    // A malformed literal style remains rejected; the sample still validates it.
    const rejected = execute({ id: 'bad', name: 'Bad paint', kind: 'paint', value: [{ kind: 'solid', color: 'invalid' }] })
    expect(rejected.ok).toBe(false); expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(bytes))
    editor.undo(); expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(before)
    editor.redo(); expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(bytes))
  } finally { editor.dispose() }
})
test('invalid real page variable modes remain rejected by document admission', () => {
  const { doc } = fixture(true)
  doc.pages[0].variableModes = { theme: 'Missing' }
  expect(() => validateDocument(doc)).toThrow(/变量模式/)
  doc.pages[0].variableModes = { theme: 'Dark' }; delete doc.designSystem
  expect(() => validateDocument(doc)).toThrow(/设计系统/)
})
