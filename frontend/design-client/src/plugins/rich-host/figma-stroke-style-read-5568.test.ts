import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, stroke, paint, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

function pixels(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return createHash('sha256').update(engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 140, height: 100, view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile: 'figma' }))).digest('hex')
  } finally { engine.free() }
}
const manifest = parsePluginManifest({ name: 'Paint style readback', id: 'qa.figma.stroke-style-read', api: '1.0.0', main: 'main.js', editorType: ['figma'] })

for (const reverse of [false, true]) test('Figma same-turn stroke style readback materializes missing strokes and recolors existing geometry ' + reverse, async () => {
  const doc = blank('Stroke style readback'), a = node('rectangle', 10, 10, 50, 60), b = node('rectangle', 75, 10, 50, 60)
  a.strokes = []; b.strokes = [{ ...stroke('#ff0000', 5), align: 'inside', cap: 'butt', join: 'bevel', dash: '4 3' }]
  doc.nodes[a.id] = a; doc.nodes[b.id] = b; doc.pages[0].children = [a.id, b.id]
  doc.schemaVersion = 4
  const system = doc.designSystem = emptySystem(); system.styles.palette = { name: 'Palette', kind: 'paint', value: [paint('#ff0000'), paint('#00ff00')] }
  const editor = new Editor(doc), other = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument), unrelated = encodeDocumentBinary(other.authoredDocument), report: any[] = []
    const run = await openPlugin(editor, { manifest, ui: null, main: `
      const a=figma.getNodeById('${a.id}'), b=figma.getNodeById('${b.id}'), s=figma.getStyleById('palette');
      const values=n=>n.strokes.map(p=>({width:p.strokeWeight,color:p.color}));
      for(const n of [${reverse ? 'b,a' : 'a,b'}]) n.strokeStyleId=s.id;
      figma.ui.postMessage({a:values(a),b:values(b)});
      s.paints=[{type:'SOLID',color:{r:0,g:0,b:1}},{type:'SOLID',color:{r:1,g:0,b:1}}];
      figma.ui.postMessage({a:values(a),b:values(b)});
      a.strokeStyleId='';b.strokeStyleId='';
      figma.ui.postMessage({a:values(a),b:values(b),styleA:a.strokeStyleId,styleB:b.strokeStyleId});
    ` }, { onPostMessage: value => report.push(value) }); run.close()
    expect(report).toHaveLength(3)
    for (const phase of report) {
      expect(phase.a.map((p: any) => p.width)).toEqual([1, 1]); expect(phase.b.map((p: any) => p.width)).toEqual([5, 1])
    }
    const redGreen = [{ r: 1, g: 0, b: 0 }, { r: 0, g: 1, b: 0 }], blueMagenta = [{ r: 0, g: 0, b: 1 }, { r: 1, g: 0, b: 1 }]
    for (const key of ['a', 'b']) { expect(report[0][key].map((p: any) => p.color)).toEqual(redGreen); for (const p of report.slice(1)) expect(p[key].map((v: any) => v.color)).toEqual(blueMagenta) }
    expect(report[2].styleA).toBe(''); expect(report[2].styleB).toBe('')
    const result = editor.authoredDocument, after = encodeDocumentBinary(result), cold = (decodeDocumentBinary(after) as DesignDocument)
    expect(result.nodes[a.id].styleRefs?.strokes).toBeUndefined(); expect(result.nodes[b.id].styleRefs?.strokes).toBeUndefined()
    const reference = structuredClone(doc)
    reference.nodes[a.id].strokes = [stroke('#0000ff', 1), stroke('#ff00ff', 1)]
    reference.nodes[b.id].strokes = [{ ...b.strokes[0], paint: paint('#0000ff') }, stroke('#ff00ff', 1)]
    for (const id of [a.id,b.id]) expect(result.nodes[id].strokes.map(s=>s.paint.color)).toEqual(['#0000ff','#ff00ff'])
    expect(pixels(result)).toBe(pixels(reference)); expect(pixels(cold)).toBe(pixels(reference))
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(unrelated)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally { editor.dispose(); other.dispose() }
}, 60_000)
