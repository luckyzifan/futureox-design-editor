import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, defaultTextStyle, paint, validateDocument, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'

const font = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))
function render(document: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_font(font)
    engine.load_document(JSON.stringify(document))
    return createHash('sha256').update(engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width: 360, height: 180,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile: 'figma',
    }))).digest('hex')
  } finally { engine.free() }
}

function fixture(overridden: boolean) {
  const doc = blank('Shared text detachment')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.styles.body = {
    kind: 'text', name: 'Body',
    value: { ...defaultTextStyle(), fontSize: 27, color: '#2255cc', fontId: 'default', weight: 700, letterSpacing: 2, underline: true },
  }
  const frame = node('frame', 0, 0, 340, 160), a = node('text', 10, 15, 300, 60), b = node('text', 10, 90, 300, 55)
  for (const n of [a, b]) {
    n.text = 'Text ABC 中国'
    n.fontSize = 18
    n.textStyle = { ...defaultTextStyle(), fontId: 'default', color: '#993311', weight: 400 }
    n.fills = [paint('#993311')]
    n.styleRefs = { textStyle: 'body' }
  }
  if (overridden) a.sketchTextStyleOverridden = true
  frame.children = [a.id, b.id]
  doc.pages[0].children = [frame.id]
  doc.nodes = Object.fromEntries([frame, a, b].map(n => [n.id, n]))
  return { doc, a, b }
}

function bundle(script: string) {
  return buildSketchPluginBundle({ name: 'Shared style', identifier: 'qa.sketch.shared-style', version: '1',
    commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
  }, new Map([['main.js', `const sketch = require('sketch'); function onRun() {
    const a = sketch.getSelectedDocument().selectedLayers.layers[0]; ${script}
  }`]]))
}

for (const overridden of [false, true]) test('Sketch sharedStyleId detaches without changing pixels or sibling: ' + overridden, async () => {
  const { doc, a, b } = fixture(overridden)
  const editor = new Editor(doc), other = new Editor(fixture(false).doc)
  try {
    editor.select([a.id])
    const before = encodeDocumentBinary(editor.authoredDocument), otherBefore = encodeDocumentBinary(other.authoredDocument)
    const pixels = render(editor.authoredDocument)
    const run = await openPlugin(editor, bundle(`a.sharedStyleId = null;
      if (a.sharedStyleId !== undefined) throw Error('sharedStyleId did not detach');
      a.sharedStyleId = null;`), { command: 'run' })
    run.close()
    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(editor.authoredDocument.nodes[a.id].styleRefs?.textStyle).toBeUndefined()
    expect(editor.authoredDocument.nodes[b.id].styleRefs?.textStyle).toBe('body')
    expect(editor.authoredDocument.designSystem?.styles.body).toEqual(doc.designSystem?.styles.body)
    expect(render(editor.authoredDocument)).toBe(pixels)
    expect(render(validateDocument(decodeDocumentBinary(after)))).toBe(pixels)
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose(); other.dispose() }
}, 60_000)

test('Sketch sharedStyleId attaches a valid text style and rejects invalid inputs atomically', async () => {
  const { doc, a } = fixture(false)
  delete a.styleRefs
  const editor = new Editor(doc)
  try {
    editor.select([a.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const attach = (value: string) => bundle(`a.sharedStyleId = ${value};
      if (a.sharedStyleId !== ${value}) throw Error('sharedStyleId read back mismatch')`)
    const run = await openPlugin(editor, attach("'body'"), { command: 'run' }); run.close()
    expect(editor.authoredDocument.nodes[a.id].styleRefs?.textStyle).toBe('body')
    expect(editor.state.doc.nodes[a.id].fontSize).toBe(27)
    const after = encodeDocumentBinary(editor.authoredDocument)
    for (const invalid of ["'nonexistent'", '42', '{}']) {
      await expect(openPlugin(editor, attach(invalid), { command: 'run' })).rejects.toThrow()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
    }
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose() }
}, 60_000)
