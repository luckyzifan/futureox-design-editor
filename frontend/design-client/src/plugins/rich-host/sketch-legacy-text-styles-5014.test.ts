import { expect, it } from 'vitest'
import { blank, node, defaultTextStyle, validateDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'
import { readSketchLegacyTextStyles } from './sketch-legacy-text-styles'

function fixture() {
  const doc = blank('Shared text')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.styles.body = { kind: 'text', name: '排版/正文', value: defaultTextStyle() }
  system.styles.paint = { kind: 'paint', name: 'Color', value: [] }
  const pageFrame = node('frame', 0, 0, 300, 200)
  const text = node('text', 10, 20, 100, 25)
  text.name = 'Before'; text.text = 'Keep text'; text.styleRefs = { textStyle: 'body' }
  pageFrame.children = [text.id]
  doc.nodes[text.id] = text; doc.nodes[pageFrame.id] = pageFrame
  doc.pages[0].children = [pageFrame.id]
  return { doc, text }
}
const bundle = buildSketchPluginBundle(
  { identifier: 'qa.legacy-style-read', commands: [{ identifier: 'rename', name: 'Rename', script: 'main.js', handler: 'onRun' }] },
  new Map([['main.js', `function onRun(context) {
    const data = context.document.documentData();
    const styles = data.layerTextStyles().sharedStyles();
    if (styles.count() !== 1 || String(styles[0].name()) !== '排版/正文' || typeof styles[0].name() !== 'object') throw Error('Unexpected legacy style');
    if (data.foreignTextStyles().count() || AppController.sharedInstance().librariesController().userLibraries().count()) throw Error('Unexpected library');
    const layer = context.document.pages().firstObject().artboards().firstObject().layers().firstObject();
    if (layer.sharedStyleID() !== styles[0].objectID()) throw Error('Missing bound shared style');
    layer.name = styles[0].name();
  }`]]),
)
it('reads only local text styles and applies an ordinary legacy rename; FD and undo preserve binding', async () => {
  const { doc, text } = fixture(), editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, bundle, { command: 'rename' }); run.close()
    expect(editor.authoredDocument.nodes[text.id]).toMatchObject({ name: '排版/正文', text: 'Keep text', styleRefs: { textStyle: 'body' } })
    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(validateDocument(decodeDocumentBinary(after)).nodes[text.id].name).toBe('排版/正文')
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose() }
})
it.each(['foreign', 'installed', 'namespaced'] as const)('rejects unimplemented external traversal without writing: %s', async (kind) => {
  const { doc } = fixture(), system = doc.designSystem!
  if (kind === 'foreign') system.sketchContainers = { foreignTextStyles: [{ libraryID:'lib', remoteStyleID:'remote', localSharedStyle:{ do_objectID:'body' } }] }
  if (kind === 'installed') system.sketchContainers = { sketchInstalledStyles: { body:'lib' } }
  if (kind === 'namespaced') system.styles['lib/body'] = { kind:'text', name:'Remote', value: defaultTextStyle() }
  expect(() => readSketchLegacyTextStyles(doc)).toThrow('external libraries')
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    await expect(openPlugin(editor, bundle, { command: 'rename' })).rejects.toThrow('external libraries')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  } finally { editor.dispose() }
})
