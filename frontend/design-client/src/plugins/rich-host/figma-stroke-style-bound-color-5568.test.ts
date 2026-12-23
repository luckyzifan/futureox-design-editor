import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, paint, stroke, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { figmaColorToDocumentColor } from './colors'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({ name: 'Style variable readback', id: 'qa.figma.style-variable-read', api: '1.0.0', main: 'main.js', editorType: ['figma'] })
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function pixels(doc: DesignDocument) {
  const e = new VectorEngine()
  try {
    e.load_document(JSON.stringify(doc))
    return hash(e.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 160, height: 100, view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile: 'figma' })))
  } finally { e.free() }
}
const red = { r: 1, g: 0, b: 0, a: 0.25 }, blue = { r: 0, g: 0, b: 1, a: 0.5 }
const green = { r: 0, g: 1, b: 0, a: 1 }, magenta = { r: 1, g: 0, b: 1, a: 1 }
for (const scope of ['parent', 'node'] as const) for (const reverse of [false, true]) test('style-owned aliases resolve on immediate attach, preserve local stroke geometry and exact alpha ' + scope + ' ' + reverse, async () => {
  const doc = blank('Inherited paint style'); doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const value = figmaColorToDocumentColor
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.primary = { name: 'Primary', kind: 'color', collection: 'theme', values: { Light: value(red), Dark: value(blue) } }
  system.variables.alias = { name: 'Alias', kind: 'color', collection: 'theme', values: { Light: { alias: 'primary' }, Dark: { alias: 'primary' } } }
  system.variables.secondary = { name: 'Secondary', kind: 'color', collection: 'theme', values: { Light: value(green), Dark: value(magenta) } }
  system.styles.palette = { name: 'Bound palette', kind: 'paint', value: [{ ...paint(value(red)), opacity: 0.5 }, paint(value(green))], bindings: { 'fills.0.color': 'alias', 'fills.1.color': 'secondary' } }
  const parent = node('frame', 0, 0, 160, 100), a = node('rectangle', 10, 10, 60, 60), b = node('rectangle', 90, 10, 60, 60)
  a.fills = []; b.fills = []; a.strokes = []; b.strokes = [{ ...stroke('#000000', 4), cap: 'butt', join: 'bevel', dash: '3 2' }]
  parent.children = [a.id,b.id]; doc.nodes = { [parent.id]: parent, [a.id]: a, [b.id]: b }; doc.pages[0].children = [parent.id]
  if (scope === 'parent') parent.variableModes = { theme: 'Dark' }
  else a.variableModes = { theme: 'Dark' }
  const editor = new Editor(doc), unrelated = new Editor(doc)
  try {
    const before = hash(encodeDocumentBinary(editor.authoredDocument)), other = hash(encodeDocumentBinary(unrelated.authoredDocument)), report: any[] = []
    const read = `const a=figma.getNodeById('${a.id}'),b=figma.getNodeById('${b.id}');const paints=n=>n.strokes.map(p=>({color:p.color,opacity:p.opacity,width:p.strokeWeight}));`
    const first = await openPlugin(editor,{manifest,ui:null,main:read+`for(const n of [${reverse?'b,a':'a,b'}])n.strokeStyleId='palette';figma.ui.postMessage({a:paints(a),b:paints(b)});`},{onPostMessage:m=>report.push(m)});first.close()
    const second = await openPlugin(editor,{manifest,ui:null,main:read+'figma.ui.postMessage({a:paints(a),b:paints(b)});'},{onPostMessage:m=>report.push(m)});second.close()
    const expected = (dark:boolean, widths:number[]) => [{ color:dark?{r:0,g:0,b:1}:{r:1,g:0,b:0}, opacity:dark ? 0.25 : 0.125, width:widths[0] },{color:dark?{r:1,g:0,b:1}:{r:0,g:1,b:0},opacity:1,width:widths[1]}]
    const reference = structuredClone(doc)
    for (const [n,dark,width] of [[a,true,1],[b,scope!=='node',4]] as const) {
      reference.nodes[n.id].strokes = [{ ...(n.strokes[0]??stroke('#000000',width)), paint:{...paint(value(dark?blue:red)),opacity:.5} },stroke(value(dark?magenta:green),1)]
    }
    const result = editor.authoredDocument, bytes = encodeDocumentBinary(result)
    expect(pixels(result)).toBe(pixels(reference));expect(pixels((decodeDocumentBinary(bytes) as DesignDocument))).toBe(pixels(reference))
    expect(hash(encodeDocumentBinary(unrelated.authoredDocument))).toBe(other)
    editor.undo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(before)
    editor.redo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(bytes))
    expect(report).toHaveLength(2)
    for(const phase of report) {
      for(const [n,values] of [[phase.a,expected(true,[1,1])],[phase.b,expected(scope!=='node',[4,1])]] as const) {
        expect(n).toHaveLength(2)
        for(let i=0;i<2;i++){expect(n[i].color).toEqual(values[i].color);expect(n[i].width).toBe(values[i].width);expect(n[i].opacity).toBeCloseTo(values[i].opacity,3)}
      }
    }
  } finally { editor.dispose(); unrelated.dispose() }
},60_000)
