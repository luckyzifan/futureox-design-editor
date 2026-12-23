import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, stroke, validateDocument, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({
  name: 'Figma paint-only stroke', id: 'qa.stroke.paint-only', api: '1.0.0', main: 'code.js', editorType: ['figma'],
})

function render(document: DesignDocument, width: number, height: number) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width, height, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, rasterProfile: 'figma',
    }))
  } finally { engine.free() }
}
function pixel(rgba: Uint8Array, width: number, x: number, y: number) {
  return Array.from(rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4))
}

for (const reverse of [false, true]) it('preserves each consumer geometry on attach, recolor and detach ' + reverse, async () => {
  const d = blank('Paint-only stroke'), a = node('rectangle', 10, 10, 40, 40), b = node('rectangle', 70, 10, 40, 40), c = node('rectangle', 130, 10, 40, 40)
  a.strokes = [{ ...stroke('#ff0000', 7), align: 'inside', dash: '4 3', cap: 'butt', join: 'bevel' }]
  b.strokes = [{ ...stroke('#00ff00', 3), align: 'outside', dash: '8 2', cap: 'square', join: 'miter' }]
  c.strokes = []
  for (const n of [a, b, c]) d.nodes[n.id] = n
  d.pages[0].children = [a.id, b.id, c.id]
  const e = new Editor(d), before = encodeDocumentBinary(e.authoredDocument), obs: any[] = []
  try {
    const program = `
      const a=figma.getNodeById('${a.id}'),b=figma.getNodeById('${b.id}'),c=figma.getNodeById('${c.id}')
      const style=figma.createPaintStyle();style.name='Shared paint';style.paints=[{type:'SOLID',color:{r:0,g:0,b:1}}]
      for(const n of [${reverse ? 'b,a' : 'a,b'},c])n.strokeStyleId=style.id
      const props=n=>({weight:n.strokeWeight,align:n.strokeAlign,dash:n.dashPattern,join:n.strokeJoin,cap:n.strokeCap,color:n.strokes[0].color})
      figma.ui.postMessage({style:style.id,first:[props(a),props(b),props(c)]})
      style.paints=[{type:'SOLID',color:{r:0,g:1,b:1}}]
      figma.ui.postMessage({second:[props(a),props(b),props(c)]})
      b.strokeStyleId=''
      figma.ui.postMessage({third:[props(a),props(b),props(c)],bStyle:b.strokeStyleId})
      figma.closePlugin()
    `
    const h = await openPlugin(e, { manifest, ui: null, main: program }, { onPostMessage: m => obs.push(m) }); h.close()
    expect(obs).toHaveLength(3)
    for (const phase of [obs[0].first, obs[1].second, obs[2].third]) {
      expect(phase[0]).toMatchObject({ weight: 7, align: 'INSIDE', dash: [4, 3], join: 'BEVEL', cap: 'NONE' })
      expect(phase[1]).toMatchObject({ weight: 3, align: 'OUTSIDE', dash: [8, 2], join: 'MITER', cap: 'SQUARE' })
      expect(phase[2].weight).toBe(1)
    }
    const blue = { r: 0, g: 0, b: 1 }, cyan = { r: 0, g: 1, b: 1 }
    expect(obs[0].first.map((point: { color: unknown }) => point.color)).toEqual([blue, blue, blue])
    expect(obs[1].second.map((point: { color: unknown }) => point.color)).toEqual([cyan, cyan, cyan])
    expect(obs[2].third.map((point: { color: unknown }) => point.color)).toEqual([cyan, cyan, cyan])
    expect(obs[0].first[0].color).toEqual({ r: 0, g: 0, b: 1 }); expect(obs[1].second[0].color).toEqual({ r: 0, g: 1, b: 1 })
    expect(obs[2].bStyle).toBe('')
    const after = encodeDocumentBinary(e.authoredDocument), cold = validateDocument(decodeDocumentBinary(after)), shared = cold.designSystem!.styles[obs[0].style]
    expect(shared.strokes?.length ?? 0).toBe(0)
    for (const n of [a, b]) {
      const actual = cold.nodes[n.id].strokes[0], original = n.strokes[0]
      expect(actual).toMatchObject({ width: original.width, align: original.align, cap: original.cap, join: original.join, dash: original.dash })
      expect(actual.paint.color).toBe('#00ffff')
    }
    expect(cold.nodes[b.id].styleRefs?.strokes).toBeUndefined()
    e.undo(); expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before); e.redo(); expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
  } finally { e.dispose() }
})

it('preserves multi-stroke geometry on a shared paint style across recolor, same-batch unbind, cold reopen, undo/redo and pixels', async () => {
  const d = blank('Chroma multi-stroke'), a = node('rectangle', 10, 10, 40, 40), b = node('rectangle', 70, 10, 40, 40)
  a.strokes = [
    { ...stroke('#ff0000', 7), align: 'inside', dash: '4 3', cap: 'butt', join: 'bevel' },
    { ...stroke('#00ff00', 3), align: 'outside', dash: '2 1', cap: 'square', join: 'miter' },
  ]
  b.strokes = [
    { ...stroke('#0000ff', 5), align: 'center', dash: '6 2', cap: 'round', join: 'round' },
    { ...stroke('#ffff00', 2), align: 'inside', dash: '', cap: 'butt', join: 'bevel' },
  ]
  for (const n of [a, b]) d.nodes[n.id] = n
  d.pages[0].children = [a.id, b.id]
  const e = new Editor(d), beforeBytes = encodeDocumentBinary(e.authoredDocument), beforePixels = render(e.authoredDocument, 120, 60)
  try {
    // Chroma-like extraction: read every stroke paint into a paint-only style,
    // link it to nodes with different local geometry, recolor, then unbind.
    const program = `
      const a=figma.getNodeById('${a.id}'),b=figma.getNodeById('${b.id}')
      const style=figma.createPaintStyle();style.name='Multi stroke'
      const palette=[];a.strokes.forEach(item=>palette.push(item))
      style.paints=palette
      a.strokeStyleId=style.id
      b.strokeStyleId=style.id
      style.paints=[{type:'SOLID',color:{r:0,g:1,b:1}},{type:'SOLID',color:{r:1,g:0,b:1}}]
      b.strokeStyleId=''
      figma.closePlugin(JSON.stringify({style:style.id}))
    `
    const h = await openPlugin(e, { manifest, ui: null, main: program }); h.close()
    const styleId = JSON.parse(h.closeMessage!).style
    expect(e.state.doc.designSystem!.styles[styleId].strokes).toBeUndefined()
    expect(e.state.doc.nodes[a.id].strokes.map(s => s.paint.color)).toEqual(['#00ffff', '#ff00ff'])
    expect(e.state.doc.nodes[b.id].strokes.map(s => s.paint.color)).toEqual(['#00ffff', '#ff00ff'])
    expect(e.state.doc.nodes[b.id].styleRefs?.strokes).toBeUndefined()
    expect(e.state.doc.nodes[a.id].strokes).toMatchObject([
      { width: 7, align: 'inside', dash: '4 3', cap: 'butt', join: 'bevel' },
      { width: 3, align: 'outside', dash: '2 1', cap: 'square', join: 'miter' },
    ])
    expect(e.state.doc.nodes[b.id].strokes).toMatchObject([
      { width: 5, align: 'center', dash: '6 2', cap: 'round', join: 'round' },
      { width: 2, align: 'inside', dash: '', cap: 'butt', join: 'bevel' },
    ])
    const afterBytes = encodeDocumentBinary(e.authoredDocument)
    const cold = validateDocument(decodeDocumentBinary(afterBytes))
    const afterPixels = render(e.authoredDocument, 120, 60)
    expect(render(cold, 120, 60)).toEqual(afterPixels)
    const recolored = pixel(afterPixels, 120, 13, 30)
    expect(recolored[2]).toBeGreaterThan(recolored[0])
    expect(afterPixels).not.toEqual(beforePixels)
    for (const n of [a, b]) {
      const actual = cold.nodes[n.id].strokes, original = n.strokes
      expect(actual).toHaveLength(2)
      expect(actual).toMatchObject(original.map(item => ({
        width: item.width, align: item.align, dash: item.dash, cap: item.cap, join: item.join,
      })))
      expect(actual.map(item => item.paint.color)).toEqual(['#00ffff', '#ff00ff'])
    }
    e.undo(); expect(encodeDocumentBinary(e.authoredDocument)).toEqual(beforeBytes); e.redo(); expect(encodeDocumentBinary(e.authoredDocument)).toEqual(afterBytes)
  } finally { e.dispose() }
})

it('keeps native full stroke styles owning their geometry while paint-only styles stay local', async () => {
  const d = blank('Full stroke style'), fullNode = node('rectangle', 10, 10, 60, 40), paintNode = node('rectangle', 90, 10, 60, 40)
  d.schemaVersion = 12
  fullNode.strokes = [{ ...stroke('#ff0000', 5), align: 'center', dash: '8 2', cap: 'round', join: 'round' }]
  paintNode.strokes = [
    { ...stroke('#ff0000', 6), align: 'inside', dash: '3 1', cap: 'square', join: 'bevel' },
    { ...stroke('#00ff00', 2), align: 'outside', dash: '5 2', cap: 'butt', join: 'miter' },
  ]
  for (const n of [fullNode, paintNode]) d.nodes[n.id] = n
  d.pages[0].children = [fullNode.id, paintNode.id]
  d.designSystem = {
    collections: {}, variables: {}, activeModes: {}, libraries: {},
    styles: {
      full: {
        name: 'Native Full', kind: 'paint', value: [], strokes: [
          { ...stroke('#aa0000', 7), align: 'inside', dash: '4 3', cap: 'butt', join: 'bevel' },
          { ...stroke('#00aa00', 3), align: 'outside', dash: '2 2', cap: 'square', join: 'miter' },
        ],
      },
      paint: { name: 'Paint Only', kind: 'paint', value: [stroke('#0000ff').paint, stroke('#00ffff').paint] },
    },
  }
  paintNode.styleRefs = { strokes: 'paint' }
  const e = new Editor(d), obs: any[] = []
  try {
    const program = `
      const full=figma.getStyleById('full')
      const paint=figma.getStyleById('paint')
      const node=figma.getNodeById('${fullNode.id}')
      node.strokeStyleId=full.id
      const initial=full.paints.map(item=>item.color)
      full.paints=[{type:'SOLID',color:{r:0,g:0,b:1}},{type:'SOLID',color:{r:1,g:0,b:1}}]
      paint.paints=[{type:'SOLID',color:{r:0,g:1,b:0}},{type:'SOLID',color:{r:1,g:1,b:0}}]
      figma.ui.postMessage({initial})
      const one=figma.getStyleById('full')
      one.paints=[{type:'SOLID',color:{r:1,g:0,b:0}}]
      figma.closePlugin()
    `
    const h = await openPlugin(e, { manifest, ui: null, main: program }, { onPostMessage: m => obs.push(m) }); h.close()
    expect(obs[0].initial).toHaveLength(2)
    const full = e.state.doc.designSystem!.styles.full
    expect(full.strokes).toMatchObject([
      { width: 7, align: 'inside', dash: '4 3', cap: 'butt', join: 'bevel' },
      { width: 3, align: 'outside', dash: '2 2', cap: 'square', join: 'miter' },
    ])
    expect(full.strokes!.map(stroke => stroke.paint.color)).toEqual(['#ff0000', '#ff0000'])
    expect(e.state.doc.nodes[fullNode.id].strokes).toMatchObject([
      { width: 7, align: 'inside', dash: '4 3', join: 'bevel', paint: { color: '#ff0000' } },
      { width: 3, align: 'outside', dash: '2 2', join: 'miter', paint: { color: '#ff0000' } },
    ])
    const paint = e.state.doc.designSystem!.styles.paint
    expect(paint.strokes).toBeUndefined()
    expect(e.state.doc.nodes[paintNode.id].strokes).toMatchObject([
      { width: 6, align: 'inside', dash: '3 1', cap: 'square', join: 'bevel', paint: { color: '#00ff00' } },
      { width: 2, align: 'outside', dash: '5 2', cap: 'butt', join: 'miter', paint: { color: '#ffff00' } },
    ])
    const cold = validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument)))
    expect(cold.designSystem!.styles.full.strokes).toHaveLength(2)
    expect(cold.nodes[paintNode.id].strokes).toMatchObject([
      { width: 6, align: 'inside', dash: '3 1' },
      { width: 2, align: 'outside', dash: '5 2' },
    ])
  } finally { e.dispose() }
})
