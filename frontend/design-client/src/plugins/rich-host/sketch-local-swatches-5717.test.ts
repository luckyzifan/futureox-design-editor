import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, paint, defaultTextStyle, validateDocument, type DesignDocument } from '../../model'
import { figmaColorToDocumentColor } from './colors'
import { emptySystem } from '../../design-system'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin, parsePluginManifest } from './index'

const font = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))
function render(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_font(font)
    engine.load_document(JSON.stringify(doc))
    return createHash('sha256').update(engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width: 280, height: 160, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, rasterProfile: 'figma',
    }))).digest('hex')
  } finally { engine.free() }
}

function fixture(dark: boolean) {
  const doc = blank('Local swatches')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = dark ? 'Dark' : 'Light'
  system.variables.primary = { name: 'Primary', kind: 'color', collection: 'theme', values: {
    Light: figmaColorToDocumentColor({ r: 1, g: 85 / 255, b: 0, a: 128 / 255 }),
    Dark: figmaColorToDocumentColor({ r: 0, g: 102 / 255, b: 1, a: 170 / 255 }),
  } }
  system.variables.alias = { name: 'Alias', kind: 'color', collection: 'theme', values: { Light: { alias: 'primary' }, Dark: { alias: 'primary' } } }
  system.variables.density = { name: 'Density', kind: 'number', collection: 'theme', values: { Light: 8, Dark: 16 } }
  const a = node('rectangle', 10, 10, 70, 60), b = node('text', 10, 85, 200, 40), c = node('rectangle', 130, 10, 60, 60)
  for (const n of [a, b, c]) n.fills = [{ ...paint(dark ? '#0066ff' : '#ff5500'), opacity: dark ? 170 / 255 : 128 / 255 }]
  b.text = 'Color test'; b.fontSize = 22; b.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  c.bindings = { 'fills.0.color': 'primary' }
  doc.nodes = Object.fromEntries([a, b, c].map(n => [n.id, n]))
  doc.pages[0].children = [a.id, b.id, c.id]
  return { doc, a, b, c }
}
function bundle(code: string) {
  return buildSketchPluginBundle({ name: 'Local swatches', identifier: 'qa.sketch.swatches', version: '1',
    commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
  }, new Map([['main.js', `const sketch = require('sketch'); function onRun() { const doc = sketch.getSelectedDocument(); const layers = doc.selectedLayers.layers; ${code} }`]]))
}

for (const dark of [false, true]) test('Sketch local swatches actual read and binding ' + dark, async () => {
  const { doc, a, b, c } = fixture(dark)
  const editor = new Editor(doc), other = new Editor(fixture(!dark).doc)
  try {
    editor.select([a.id, b.id, c.id])
    const before = encodeDocumentBinary(editor.authoredDocument), unrelated = encodeDocumentBinary(other.authoredDocument)
    const pixelBefore = render(editor.authoredDocument), target = dark ? '#0066ffaa' : '#ff550080'
    const run = await openPlugin(editor, bundle(`
      const vars = doc.swatches;
      const primary = vars.find(x => x.id === 'primary'), alias = vars.find(x => x.id === 'alias');
      if (vars.length !== 2 || primary.color !== '${target}' || alias.color !== primary.color || primary.name !== 'Primary') throw Error('swatch list mismatch');
      const rect = layers.find(x => x.id === '${a.id}'), text = layers.find(x => x.id === '${b.id}'), linked = layers.find(x => x.id === '${c.id}');
      if (rect.style.fills[0].sketchObject.color().swatchID() !== null || linked.style.fills[0].sketchObject.color().swatchID() !== 'primary') throw Error('pre-existing binding mismatch');
      rect.style.fills[0].color = primary.referencingColor;
      text.style.textColor = alias.referencingColor;
      if (rect.style.fills[0].sketchObject.color().swatchID() !== 'primary' || text.sketchObject.textColor().swatchID() !== 'alias') throw Error('binding read back mismatch');
    `), { command: 'run' }); run.close()
    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(editor.authoredDocument.nodes[a.id].bindings?.['fills.0.color']).toBe('primary')
    expect(editor.authoredDocument.nodes[b.id].bindings?.['fills.0.color']).toBe('alias')
    expect(editor.authoredDocument.nodes[c.id].bindings?.['fills.0.color']).toBe('primary')
    expect(render(editor.authoredDocument)).toBe(pixelBefore)
    expect(render(validateDocument(decodeDocumentBinary(after)))).toBe(pixelBefore)
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(unrelated)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose(); other.dispose() }
}, 60_000)

test('Sketch swatch referencingColor retarget and local detachment', async () => {
  const { doc, a, b, c } = fixture(false), editor = new Editor(doc)
  try {
    editor.select([a.id, b.id, c.id]); const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, bundle(`
      const primary = doc.swatches.find(x => x.id === 'primary'), alias = doc.swatches.find(x => x.id === 'alias');
      const rect = layers.find(x => x.id === '${a.id}'), text = layers.find(x => x.id === '${b.id}');
      rect.style.fills[0].color = primary.referencingColor; text.style.textColor = alias.referencingColor;
      if (rect.style.fills[0].color !== primary.color || text.style.textColor !== alias.color) throw Error('resolved color read mismatch');
      rect.style.fills[0].color = alias.referencingColor;
      if (rect.style.fills[0].sketchObject.color().swatchID() !== 'alias') throw Error('retarget mismatch');
      const rc = rect.style.fills[0].color, tc = text.style.textColor;
      rect.style.fills[0].color = '#00000000'; rect.style.fills[0].color = rc;
      text.style.textColor = '#00000000'; text.style.textColor = tc;
      if (rect.style.fills[0].sketchObject.color().swatchID() || text.sketchObject.textColor().swatchID()) throw Error('color still bound');
    `), { command: 'run' }); run.close()
    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(editor.authoredDocument.nodes[a.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(editor.authoredDocument.nodes[b.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(editor.authoredDocument.nodes[c.id].bindings?.['fills.0.color']).toBe('primary')
    expect(render(editor.authoredDocument)).toBe(render(doc))
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose() }
}, 60_000)

test('Sketch swatch binding observes later real Figma variable edit and rejects unsupported swatch edits', async () => {
  const { doc, a, b, c } = fixture(false), editor = new Editor(doc)
  try {
    editor.select([a.id, b.id])
    const run = await openPlugin(editor, bundle(`const alias = doc.swatches.find(x => x.id === 'alias'); layers[0].style.fills[0].color = alias.referencingColor; layers[1].style.textColor = alias.referencingColor;`), { command: 'run' }); run.close()
    const before = encodeDocumentBinary(editor.authoredDocument), previousPixels = render(editor.authoredDocument)
    const figmaRun = await openPlugin(editor, { manifest: parsePluginManifest({ name: 'Color propagation', id: 'qa.figma.swatch.propagation', api: '1.0.0', main: 'main.js', editorType: ['figma'] }),
      main: `const v = figma.variables.getVariableById('primary'); const c = figma.variables.getVariableCollectionById(v.variableCollectionId); v.setValueForMode(c.defaultModeId, { r: 0, g: 1, b: 0, a: 0.5 }); figma.closePlugin()`, ui: null,
    }); figmaRun.close()
    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(render(editor.authoredDocument)).not.toBe(previousPixels)
    for (const n of [a, b, c]) expect(editor.state.doc.nodes[n.id].fills[0].color).toContain('0 1 0')
    const verify = await openPlugin(editor, bundle(`
      const v = doc.swatches.find(x => x.id === 'alias');
      if (v.color !== '#00ff0080') throw Error('swatch did not reflect variable edit');
      let rejected = 0;
      try { v.color = '#000000ff' } catch(e) { rejected++ }
      try { v.name = 'Bad' } catch(e) { rejected++ }
      if (rejected !== 2) throw Error('unsupported edits silently swallowed');
    `), { command: 'run' }); verify.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose() }
}, 60_000)

test('Sketch swatches honor active local page mode and list an empty document', async () => {
  const { doc } = fixture(false); doc.pages[0].variableModes = { theme: 'Dark' }
  const editor = new Editor(doc), empty = new Editor(blank('Empty swatches'))
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, bundle(`const vars = doc.swatches; if (vars.length !== 2 || vars.find(x => x.id === 'alias').color !== '#0066ffaa') throw Error('page mode not applied');`), { command: 'run' }); run.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    const emptyRun = await openPlugin(empty, bundle(`if (!Array.isArray(doc.swatches) || doc.swatches.length !== 0) throw Error('empty document should have empty swatches');`), { command: 'run' }); emptyRun.close()
  } finally { editor.dispose(); empty.dispose() }
}, 60_000)

test('Sketch swatch rejects a reference to a deleted variable instead of silently unbinding', async () => {
  const { doc, a } = fixture(false)
  doc.designSystem!.variables.disposable = { name: 'Disposable', kind: 'color', collection: 'theme', values: { Light: '#ffffff', Dark: '#ffffff' } }
  const editor = new Editor(doc)
  try {
    editor.select([a.id])
    const run = await openPlugin(editor, bundle(`
      const reference = doc.swatches.find(x => x.id === 'disposable').referencingColor;
      figma.variables.getVariableById('disposable').remove();
      let rejected = false;
      try { layers[0].style.fills[0].color = reference } catch(e) { rejected = String(e).includes('no longer exists') }
      if (!rejected) throw Error('deleted swatch reference was not rejected');
    `), { command: 'run' }); run.close()
    expect(editor.authoredDocument.nodes[a.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(editor.authoredDocument.designSystem?.variables.disposable).toBeUndefined()
  } finally { editor.dispose() }
}, 60_000)
