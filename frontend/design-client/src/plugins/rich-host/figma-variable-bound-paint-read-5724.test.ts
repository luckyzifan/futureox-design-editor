import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, paint, stroke, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { figmaColorToDocumentColor } from './colors'
import { openPlugin, parsePluginManifest } from './index'

function pixels(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return createHash('sha256').update(engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 140, height: 100, view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile: 'figma' }))).digest('hex')
  } finally { engine.free() }
}
const manifest = parsePluginManifest({ name: 'Bound color read', id: 'qa.figma.bound-color', api: '1.0.0', main: 'main.js', editorType: ['figma'] })
function fixture() {
  const doc = blank('Bound color read'); doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }; system.activeModes.theme = 'Light'
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: figmaColorToDocumentColor({ r: 1, g: 0, b: 0, a: 0.25 }), Dark: figmaColorToDocumentColor({ r: 0, g: 0, b: 1, a: 0.5 }) } }
  system.variables.fade = { name: 'Fade', kind: 'number', collection: 'theme', values: { Light: 0.5, Dark: 0.25 } }
  const frame = node('frame', 0, 0, 130, 90), a = node('rectangle', 10, 10, 70, 60)
  a.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
  a.strokes = [{ ...stroke('#ff0000', 4), paint: { ...paint('#ff0000'), opacity: 0.5 } }]
  a.bindings = { 'fills.0.color': 'brand', 'fills.0.opacity': 'fade', 'strokes.0.paint.color': 'brand', 'strokes.0.paint.opacity': 'fade' }
  frame.children = [a.id]; doc.pages[0].children = [frame.id]; doc.nodes = { [frame.id]: frame, [a.id]: a }
  return { doc, frame, a }
}
for (const dark of [false, true]) test('Figma read back current variable RGB, alpha and separate opacity ' + dark, async () => {
  const { doc, frame, a } = fixture()
  if (dark) frame.variableModes = { theme: 'Dark' }
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument), previousPixels = pixels(editor.authoredDocument), report: any[] = []
    const run = await openPlugin(editor, { manifest, ui: null, main: `const n=figma.getNodeById('${a.id}'); figma.ui.postMessage({fill:n.fills[0],stroke:n.strokes[0]}); n.fills=n.fills; n.strokes=n.strokes;` }, { onPostMessage: m => report.push(m) }); run.close()
    
    const expectedColor = dark ? { r: 0, g: 0, b: 1 } : { r: 1, g: 0, b: 0 }
    for (const p of [report[0].fill, report[0].stroke]) {
      expect(p.color).toEqual(expectedColor); expect(p.opacity).toBeCloseTo(0.125, 5)
      expect(p.boundVariables.color.id).toBe('brand'); expect(p.boundVariables.opacity.id).toBe('fade')
    }
    expect(pixels(editor.authoredDocument)).toBe(previousPixels)
    expect(pixels((decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument))).toBe(previousPixels)
    expect(editor.authoredDocument.nodes[a.id].bindings).toEqual(doc.nodes[a.id].bindings)
    // Read-through / write-back should not change visible content even when mode alpha equals a different default multiplier.
    if (Buffer.compare(Buffer.from(before), Buffer.from(encodeDocumentBinary(editor.authoredDocument))) !== 0) { editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before) }
  } finally { editor.dispose() }
}, 60_000)

test('Figma bound color-only mode read-write preserves independent local multiplier', async () => {
  const { doc, frame, a } = fixture()
  frame.variableModes = { theme: 'Dark' }
  delete a.bindings!['fills.0.opacity']; delete a.bindings!['strokes.0.paint.opacity']
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument), original = pixels(editor.authoredDocument), report: any[] = []
    const run = await openPlugin(editor, { manifest, ui: null,
      main: `const n = figma.getNodeById('${a.id}'); figma.ui.postMessage({ fill:n.fills[0], stroke:n.strokes[0] }); n.fills=n.fills; n.strokes=n.strokes;`,
    }, { onPostMessage: m => report.push(m) }); run.close()
    for (const p of [report[0].fill, report[0].stroke]) {
      expect(p.color).toEqual({ r: 0, g: 0, b: 1 }); expect(p.opacity).toBeCloseTo(0.25, 5)
    }
    expect(editor.authoredDocument.nodes[a.id].fills[0].opacity).toBeCloseTo(0.5, 5)
    expect(editor.authoredDocument.nodes[a.id].strokes[0].paint.opacity).toBeCloseTo(0.5, 5)
    expect(pixels(editor.authoredDocument)).toBe(original)
    expect(pixels((decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument))).toBe(original)
    if (Buffer.compare(before, encodeDocumentBinary(editor.authoredDocument)) !== 0) {
      editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    }
  } finally { editor.dispose() }
}, 60_000)

test('Figma explicit changed stroke opacity is applied rather than mistaken for unchanged readback', async () => {
  const { doc, frame, a } = fixture(); frame.variableModes = { theme: 'Dark' }
  delete a.bindings!['fills.0.opacity']; delete a.bindings!['strokes.0.paint.opacity']
  const reference = structuredClone(doc)
  reference.nodes[a.id].strokes[0].paint.opacity = 0.25
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, { manifest, ui: null,
      main: `const n=figma.getNodeById('${a.id}'); n.strokes=[{...n.strokes[0],opacity:0.125}];`,
    }); run.close()
    expect(editor.authoredDocument.nodes[a.id].strokes[0].paint.opacity).toBeCloseTo(0.25, 5)
    expect(editor.authoredDocument.nodes[a.id].bindings?.['strokes.0.paint.color']).toBe('brand')
    expect(pixels(editor.authoredDocument)).toBe(pixels(reference))
    const after = encodeDocumentBinary(editor.authoredDocument)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose() }
}, 60_000)
