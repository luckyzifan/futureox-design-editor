import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, node, paint, stroke, validateDocument, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { insertInstance, stampKeys } from '../../components'
import { buildSketchPluginBundle } from './sketch-plugin'
import { openPlugin, type PluginBundle } from './index'
import { createAdaptedSketchSelectSimilarBundle } from './sketch-select-similar-adapted'

const editors: Editor[] = []
function track(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function sketchBundle(identifier: string, script: string, commands = ['run']): PluginBundle {
  return buildSketchPluginBundle(
    {
      name: 'Legacy API QA',
      identifier,
      commands: commands.map((command, index) => ({
        identifier: command,
        name: command,
        script: 'code.js',
        handler: index === 0 && commands.length === 1 ? 'onRun' : command,
      })),
    },
    new Map([['code.js', script]]),
  )
}

function textFixture() {
  const doc = blank('Text baseline')
  doc.schemaVersion = 4
  doc.rasterProfile = 'analytic'
  const text = node('text', 10, 10, 180, 64)
  text.text = 'A😀B中'
  text.fontSize = 24
  text.fills = [paint('#000000')]
  text.textStyle = { ...defaultTextStyle(), wrap: false, lineHeightAuto: true }
  text.textRuns = [
    { start: 0, end: 3, color: '#ff0000' },
    { start: 3, end: 5, color: '#0000ff' },
  ]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return { doc, text }
}

function effectiveOffsets(doc: DesignDocument, id: string): Array<{ start: number; end: number; offset: number; color?: string }> {
  const text = doc.nodes[id]
  return (text.textRuns ?? []).map(run => ({
    start: run.start,
    end: run.end,
    offset: run.baselineOffset ?? 0,
    color: run.color,
  }))
}

function selectSimilarFixture() {
  const doc = blank('Select Similar QA')
  doc.schemaVersion = 10
  doc.rasterProfile = 'analytic'
  const page = doc.pages[0]
  const ab1 = node('frame', 0, 0, 420, 320)
  ab1.name = 'Artboard 1'
  const ab2 = node('frame', 460, 0, 320, 320)
  ab2.name = 'Artboard 2'
  const groupA = node('group', 10, 10, 200, 280)
  groupA.name = 'Group A'
  const groupB = node('group', 220, 10, 180, 280)
  groupB.name = 'Group B'
  const redSel = node('rectangle', 0, 0, 40, 40)
  redSel.name = 'Red shape'
  redSel.fills = [paint('#ff0000')]
  const redSameGroup = node('rectangle', 50, 0, 40, 40)
  redSameGroup.name = 'Red shape'
  redSameGroup.fills = [paint('#ff0000')]
  const redOtherGroup = node('rectangle', 0, 0, 40, 40)
  redOtherGroup.name = 'Other red'
  redOtherGroup.fills = [paint('#ff0000')]
  const redOtherArtboard = node('rectangle', 0, 0, 40, 40)
  redOtherArtboard.name = 'Far red'
  redOtherArtboard.fills = [paint('#ff0000')]
  const blueShape = node('rectangle', 50, 60, 40, 40)
  blueShape.name = 'Blue shape'
  blueShape.fills = [paint('#0000ff')]

  const borderSel = node('rectangle', 0, 100, 40, 40)
  borderSel.name = 'Border source'
  borderSel.fills = [paint('#ffffff')]
  borderSel.strokes = [{ ...stroke('#00aa00', 3), visible: true }]
  const borderMatch = node('rectangle', 50, 100, 40, 40)
  borderMatch.name = 'Border match'
  borderMatch.fills = [paint('#ffffff')]
  borderMatch.strokes = [{ ...stroke('#00aa00', 3), visible: true }]
  const borderThin = node('rectangle', 100, 100, 40, 40)
  borderThin.name = 'Border thin'
  borderThin.fills = [paint('#ffffff')]
  borderThin.strokes = [{ ...stroke('#00aa00', 1), visible: true }]

  const textSel = node('text', 0, 160, 100, 30)
  textSel.name = 'Label'
  textSel.text = 'Same'
  textSel.fontSize = 16
  textSel.fills = [paint('#aa0000')]
  textSel.textStyle = { ...defaultTextStyle(), wrap: false }
  const textMatch = node('text', 105, 160, 100, 30)
  textMatch.name = 'Label'
  textMatch.text = 'Match'
  textMatch.fontSize = 16
  textMatch.fills = [paint('#aa0000')]
  textMatch.textStyle = { ...defaultTextStyle(), wrap: false }
  const textDiffColor = node('text', 0, 200, 100, 30)
  textDiffColor.name = 'Label'
  textDiffColor.text = 'Color'
  textDiffColor.fontSize = 16
  textDiffColor.fills = [paint('#0000aa')]
  textDiffColor.textStyle = { ...defaultTextStyle(), wrap: false }
  const textOtherGroup = node('text', 105, 160, 100, 30)
  textOtherGroup.name = 'Label'
  textOtherGroup.text = 'Other'
  textOtherGroup.fontSize = 16
  textOtherGroup.fills = [paint('#aa0000')]
  textOtherGroup.textStyle = { ...defaultTextStyle(), wrap: false }

  const opacitySel = node('rectangle', 0, 240, 40, 40)
  opacitySel.name = 'Half'
  opacitySel.opacity = 0.5
  opacitySel.fills = [paint('#111111')]
  const opacityGroup = node('group', 50, 230, 80, 60)
  opacityGroup.name = 'Half group'
  opacityGroup.opacity = 0.5
  const opacityHidden = node('rectangle', 140, 240, 40, 40)
  opacityHidden.name = 'Hidden half'
  opacityHidden.opacity = 0.5
  opacityHidden.visible = false
  opacityHidden.fills = [paint('#111111')]
  opacityGroup.children = [opacityHidden.id]

  const blendSel = node('rectangle', 0, 20, 40, 40)
  blendSel.name = 'Blend'
  blendSel.blend = 'multiply'
  blendSel.fills = [paint('#222222')]
  const blendMatch = node('rectangle', 50, 20, 40, 40)
  blendMatch.name = 'Blend match'
  blendMatch.blend = 'multiply'
  blendMatch.fills = [paint('#222222')]
  const blendNormal = node('rectangle', 100, 20, 40, 40)
  blendNormal.name = 'Blend normal'
  blendNormal.fills = [paint('#222222')]

  const masterA = node('frame', 10, 360, 40, 40)
  masterA.name = 'Master A'
  masterA.component = { variants: {}, properties: {} }
  const masterB = node('frame', 80, 360, 40, 40)
  masterB.name = 'Master B'
  masterB.component = { variants: {}, properties: {} }
  doc.nodes[masterA.id] = masterA
  doc.nodes[masterB.id] = masterB
  stampKeys(doc, masterA.id)
  stampKeys(doc, masterB.id)
  const symSel = insertInstance(doc, masterA.id, page.id, { x: 220, y: 220 })
  const symMatch = insertInstance(doc, masterA.id, page.id, { x: 470, y: 220 })
  const symOther = insertInstance(doc, masterB.id, page.id, { x: 270, y: 220 })
  doc.nodes[symSel].name = 'Symbol A'

  const slice = node('slice', 0, 0, 30, 30)
  slice.name = 'Slice'
  slice.fills = []
  slice.strokes = []
  slice.effects = []

  groupA.children = [redSel.id, redSameGroup.id, blueShape.id, borderSel.id, borderMatch.id, borderThin.id, textSel.id, textMatch.id, textDiffColor.id, opacitySel.id, opacityGroup.id, blendSel.id, blendMatch.id, blendNormal.id]
  groupB.children = [redOtherGroup.id, textOtherGroup.id, symSel, symOther]
  ab1.children = [groupA.id, groupB.id]
  ab2.children = [redOtherArtboard.id, symMatch]
  page.children = [ab1.id, ab2.id, masterA.id, masterB.id, slice.id]
  doc.nodes[ab1.id] = ab1
  doc.nodes[ab2.id] = ab2
  doc.nodes[groupA.id] = groupA
  doc.nodes[groupB.id] = groupB
  for (const n of [redSel, redSameGroup, redOtherGroup, redOtherArtboard, blueShape, borderSel, borderMatch, borderThin, textSel, textMatch, textDiffColor, textOtherGroup, opacitySel, opacityGroup, opacityHidden, blendSel, blendMatch, blendNormal, slice]) {
    doc.nodes[n.id] = n
  }
  return {
    doc,
    page,
    ids: {
      ab1: ab1.id, ab2: ab2.id, groupA: groupA.id, groupB: groupB.id,
      redSel: redSel.id, redSameGroup: redSameGroup.id, redOtherGroup: redOtherGroup.id, redOtherArtboard: redOtherArtboard.id,
      blueShape: blueShape.id, borderSel: borderSel.id, borderMatch: borderMatch.id, borderThin: borderThin.id,
      textSel: textSel.id, textMatch: textMatch.id, textDiffColor: textDiffColor.id, textOtherGroup: textOtherGroup.id,
      opacitySel: opacitySel.id, opacityGroup: opacityGroup.id, opacityHidden: opacityHidden.id,
      blendSel: blendSel.id, blendMatch: blendMatch.id, blendNormal: blendNormal.id,
      symSel, symMatch, symOther, slice: slice.id,
    },
  }
}

describe('#5108 bounded local immutableModelObject / MSJSONDataArchiver for SelectPlus shapes', () => {
  const SELECT_PLUS_ARROW_SCRIPT = `
    var SHAPE_CLASS = 'MSShapeGroup';
    var GROUP_CLASS = 'MSLayerGroup';
    var ARTBOARD_CLASS = 'MSArtboardGroup';
    function toJSON(sketchObject) {
      var immutable = sketchObject.immutableModelObject();
      return JSON.parse(MSJSONDataArchiver.archiveStringWithRootObject_error_(immutable, null));
    }
    function filterShapes(layer, shapeType, array) {
      var className = layer.className();
      if (className == SHAPE_CLASS) {
        var jsonStruct = toJSON(layer);
        var innerLayerClass = jsonStruct.layers && jsonStruct.layers[0] ? jsonStruct.layers[0]._class : '';
        if (innerLayerClass == shapeType) array.push(layer);
      } else if (className == GROUP_CLASS || className == ARTBOARD_CLASS) {
        var layers = layer.layers();
        for (var i = 0; i < layers.length; i++) filterShapes(layers.objectAtIndex(i), shapeType, array);
      }
      return array;
    }
    function filterPaths(layer, decorationType, array) {
      var className = layer.className();
      if (className == SHAPE_CLASS) {
        var jsonStruct = toJSON(layer);
        var inner = jsonStruct.layers && jsonStruct.layers[0] ? jsonStruct.layers[0] : null;
        var innerClass = inner ? inner._class : '';
        var pointCount = inner && inner.points ? inner.points.length : 0;
        var decoration = jsonStruct.style ? jsonStruct.style.endDecorationType : -1;
        if (innerClass == 'shapePath' && decoration == decorationType && pointCount == 2) array.push(layer);
      } else if (className == GROUP_CLASS || className == ARTBOARD_CLASS) {
        var layers = layer.layers();
        for (var i = 0; i < layers.length; i++) filterPaths(layers.objectAtIndex(i), decorationType, array);
      }
      return array;
    }
    function runFilter(context, kind, shapeType, decorationType) {
      var found = [];
      context.selection.forEach(function (layer) {
        if (shapeType) filterShapes(layer, shapeType, found);
        else filterPaths(layer, decorationType, found);
      });
      context.api().selectedDocument.selectedLayers.clear();
      found.forEach(function (layer) { layer.select_byExpandingSelection(true, true); });
      figma.ui.postMessage({ kind: kind, ids: found.map(function (layer) { return String(layer.objectID()); }) });
    }
    function selectRectangle(context) { runFilter(context, 'rectangle', 'rectangle', 0); }
    function selectOval(context) { runFilter(context, 'oval', 'oval', 0); }
    function selectTriangle(context) { runFilter(context, 'triangle', 'triangle', 0); }
    function selectPolygon(context) { runFilter(context, 'polygon', 'polygon', 0); }
    function selectStar(context) { runFilter(context, 'star', 'star', 0); }
    function selectLine(context) { runFilter(context, 'line', null, 0); }
    function selectArrow(context) { runFilter(context, 'arrow', null, 2); }
  `

  it('selects rectangle, oval, triangle, polygon, star, line and arrow through bounded archive metadata', async () => {
    const doc = blank('SelectPlus shapes')
    doc.schemaVersion = 8
    const group = node('group', 10, 10, 400, 300)
    const artboard = node('frame', 0, 0, 420, 320)
    const rectangle = node('rectangle', 0, 0, 40, 40)
    const oval = node('ellipse', 50, 0, 40, 40)
    const triangle = node('polygon', 100, 0, 40, 40)
    triangle.points = 3
    const polygon = node('polygon', 150, 0, 40, 40)
    polygon.points = 5
    const star = node('star', 200, 0, 40, 40)
    const line = node('line', 0, 60, 100, 1)
    line.fills = []
    line.strokes = [stroke('#000000', 2)]
    const arrow = node('line', 0, 100, 100, 1)
    arrow.fills = []
    arrow.strokes = [{ ...stroke('#000000', 2), endMarker: 'arrow' }]
    const vector = node('vector', 0, 140, 100, 1)
    vector.fills = []
    vector.strokes = [stroke('#000000', 2)]
    vector.network = { fillRule: 'evenodd', vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }], edges: [{ id: 'e0', from: 'v0', to: 'v1' }] }
    group.children = [rectangle.id, oval.id, triangle.id, polygon.id, star.id, line.id, arrow.id, vector.id]
    artboard.children = [group.id]
    doc.nodes = { [artboard.id]: artboard, [group.id]: group, [rectangle.id]: rectangle, [oval.id]: oval, [triangle.id]: triangle, [polygon.id]: polygon, [star.id]: star, [line.id]: line, [arrow.id]: arrow, [vector.id]: vector }
    doc.pages[0].children = [artboard.id]
    const editor = track(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const commands = ['selectRectangle', 'selectOval', 'selectTriangle', 'selectPolygon', 'selectStar', 'selectLine', 'selectArrow']
    const actualBundle = buildSketchPluginBundle(
      { name: 'SelectPlus QA', identifier: 'qa.sketch.selectplus.shapes', commands: commands.map(command => ({ identifier: command, name: command, script: 'code.js', handler: command })) },
      new Map([['code.js', SELECT_PLUS_ARROW_SCRIPT]]),
    )
    const expected: Record<string, string[]> = {
      selectRectangle: [rectangle.id],
      selectOval: [oval.id],
      selectTriangle: [triangle.id],
      selectPolygon: [polygon.id],
      selectStar: [star.id],
      selectLine: [line.id, vector.id],
      selectArrow: [arrow.id],
    }
    for (const command of commands) {
      editor.select([artboard.id])
      const posts: unknown[] = []
      const run = await openPlugin(editor, actualBundle, { command, onPostMessage: message => posts.push(message) })
      run.close()
      expect(posts[0]).toEqual({ kind: command.replace('select', '').toLowerCase(), ids: expected[command] })
      expect(editor.state.selection.slice().sort()).toEqual(expected[command].slice().sort())
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    }
    // Verify the selected group scope works as well.
    editor.select([group.id])
    const groupPosts: unknown[] = []
    const groupRun = await openPlugin(editor, actualBundle, { command: 'selectStar', onPostMessage: message => groupPosts.push(message) })
    groupRun.close()
    expect(groupPosts[0]).toEqual({ kind: 'star', ids: [star.id] })
  })

  it('fails closed for arbitrary archive roots and non-shape immutableModelObject targets', async () => {
    const doc = blank('Archive boundaries')
    const text = node('text', 0, 0, 100, 30)
    text.text = 'Text'
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const editor = track(doc)
    editor.select([text.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const posts: unknown[] = []
    const run = await openPlugin(editor, sketchBundle('qa.sketch.archive.bounds', `
      function onRun(context) {
        const out = {}
        try { MSJSONDataArchiver.archiveStringWithRootObject_error_({ fake: 1 }, null); out.object = 'none' }
        catch (error) { out.object = String(error.message) }
        try { context.selection.firstObject().immutableModelObject(); out.text = 'none' }
        catch (error) { out.text = String(error.message) }
        try { MSJSONDataArchiver.archiveStringWithRootObject_error_(context.selection.firstObject().immutableModelObject(), {}); out.pointer = 'none' }
        catch (error) { out.pointer = String(error.message) }
        figma.ui.postMessage(out)
      }
    `), { onPostMessage: message => posts.push(message) })
    run.close()
    expect(posts[0]).toMatchObject({ object: expect.stringMatching(/unsupported_api.*MSJSONDataArchiver/), text: expect.stringMatching(/unsupported_api/) })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })
})

describe('#5132 local text baseline offset attribute and rendering', () => {
  it('raise/lower/reset whole-layer offsets preserve mixed styles, FD cold read and undo/redo', async () => {
    const { doc, text } = textFixture()
    const editor = track(doc)
    editor.select([text.id])
    const beforeDoc = structuredClone(editor.authoredDocument)
    const raiseScript = `
      const sketch = require('sketch');
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0];
        const before = layer.sketchObject.styleAttributes().NSBaselineOffset || 0;
        layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, before + 1, NSMakeRange(0, layer.text.length));
        figma.ui.postMessage({ before: before, after: layer.sketchObject.styleAttributes().NSBaselineOffset || 0, length: layer.text.length });
      }
    `
    const posts: unknown[] = []
    const raise = await openPlugin(editor, sketchBundle('qa.sketch.baseline.raise', raiseScript), { onPostMessage: message => posts.push(message) })
    raise.close()
    expect(posts[0]).toEqual({ before: 0, after: 1, length: 5 })
    const raised = editor.authoredDocument
    expect(raised.schemaVersion).toBe(43)
    expect(effectiveOffsets(raised, text.id)).toEqual([
      { start: 0, end: 3, offset: 1, color: '#ff0000' },
      { start: 3, end: 5, offset: 1, color: '#0000ff' },
    ])
    expect(editor.undo()).toMatchObject({ status: 'committed' })
    expect(editor.authoredDocument).toEqual(beforeDoc)
    expect(editor.canUndo).toBe(false)
    expect(editor.redo()).toMatchObject({ status: 'committed' })
    expect(editor.authoredDocument.nodes[text.id].textRuns).toEqual(raised.nodes[text.id].textRuns)

    // Cold FD read and styleAttributes still report the committed offset.
    const coldDoc = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(effectiveOffsets(coldDoc, text.id).every(run => run.offset === 1)).toBe(true)
    const cold = track(coldDoc)
    cold.select([text.id])
    const readPosts: unknown[] = []
    const read = await openPlugin(cold, sketchBundle('qa.sketch.baseline.read', `
      const sketch = require('sketch');
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0];
        layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, (layer.sketchObject.styleAttributes().NSBaselineOffset || 0) - 1, NSMakeRange(0, layer.text.length));
        figma.ui.postMessage(layer.sketchObject.styleAttributes().NSBaselineOffset || 0);
      }
    `), { onPostMessage: message => readPosts.push(message) })
    read.close()
    expect(readPosts[0]).toBe(0)
    expect(effectiveOffsets(cold.authoredDocument, text.id).every(run => run.offset === 0)).toBe(true)
    expect(effectiveOffsets(cold.authoredDocument, text.id).map(run => run.color)).toEqual(['#ff0000', '#0000ff'])

    // Reset removes the attribute while preserving the other run styles.
    const resetPosts: unknown[] = []
    const reset = await openPlugin(cold, sketchBundle('qa.sketch.baseline.reset', `
      const sketch = require('sketch');
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0];
        layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, null, NSMakeRange(0, layer.text.length));
        figma.ui.postMessage(Object.prototype.hasOwnProperty.call(layer.sketchObject.styleAttributes(), 'NSBaselineOffset'));
      }
    `), { onPostMessage: message => resetPosts.push(message) })
    reset.close()
    expect(resetPosts[0]).toBe(false)
    expect(cold.authoredDocument.nodes[text.id].textRuns?.every(run => run.baselineOffset === undefined)).toBe(true)
    expect(cold.authoredDocument.nodes[text.id].textRuns?.map(run => run.color)).toEqual(['#ff0000', '#0000ff'])
  })

  it('applies UTF-16 subranges across surrogate pairs and mixed runs, and rejects invalid attributes/ranges', async () => {
    const { doc, text } = textFixture()
    const editor = track(doc)
    editor.select([text.id])
    const posts: unknown[] = []
    const run = await openPlugin(editor, sketchBundle('qa.sketch.baseline.range', `
      const sketch = require('sketch');
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0];
        layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 5, NSMakeRange(1, 3));
        layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, -2, NSMakeRange(3, 2));
        layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, null, NSMakeRange(0, 1));
        const bad = [];
        try { layer.sketchObject.addAttribute_value_forRange('NSKernAttributeName', 1, NSMakeRange(0, 1)); bad.push('none') } catch (error) { bad.push(String(error.message)) }
        try { layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 1, NSMakeRange(0, 99)); bad.push('none') } catch (error) { bad.push(String(error.message)) }
        try { layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 1, NSMakeRange(2, 1)); bad.push('none') } catch (error) { bad.push(String(error.message)) }
        figma.ui.postMessage({ bad: bad, len: layer.text.length });
      }
    `), { onPostMessage: message => posts.push(message) })
    run.close()
    expect(posts[0]).toMatchObject({ len: 5 })
    expect(posts[0]).toMatchObject({ bad: [expect.stringMatching(/unsupported_api.*NSBaselineOffset/), expect.stringMatching(/invalid_value/), expect.stringMatching(/grapheme/) ] })
    expect(effectiveOffsets(editor.authoredDocument, text.id)).toEqual([
      { start: 0, end: 1, offset: 0, color: '#ff0000' },
      { start: 1, end: 3, offset: 5, color: '#ff0000' },
      { start: 3, end: 5, offset: -2, color: '#0000ff' },
    ])
    expect(text.text).toBe('A😀B中')
  })

  it('changes actual CPU text pixels in the raise/lower direction after FD reopen', async () => {
    const { doc, text } = textFixture()
    text.text = 'HH'
    text.fontSize = 40
    text.textRuns = []
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const editor = track(doc)
    editor.select([text.id])
    const fontBytes = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))
    const render = (target: Editor) => {
      const cold = decodeDocumentBinary(encodeDocumentBinary(target.authoredDocument)) as DesignDocument
      const engine = new VectorEngine()
      try {
        engine.load_font(fontBytes)
        engine.load_document(JSON.stringify(cold))
        return new Uint8Array(engine.render_rgba(JSON.stringify({
          pageId: cold.pages[0].id, width: 180, height: 100,
          view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic',
        })))
      } finally { engine.free() }
    }
    const centroidY = (rgba: Uint8Array) => {
      let weight = 0, sum = 0
      for (let y = 0; y < 100; y++) for (let x = 0; x < 180; x++) {
        const alpha = rgba[(y * 180 + x) * 4 + 3]
        if (alpha > 20) { weight += alpha; sum += y * alpha }
      }
      return weight ? sum / weight : NaN
    }
    const baseline = render(editor)
    const baselineY = centroidY(baseline)
    expect(Number.isFinite(baselineY)).toBe(true)
    const offsetScript = (value: number) => `
      const sketch = require('sketch');
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0];
        layer.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, ${value}, NSMakeRange(0, layer.text.length));
      }
    `
    const raisedRun = await openPlugin(editor, sketchBundle('qa.sketch.baseline.pixels.raise', offsetScript(12)))
    raisedRun.close()
    const raised = render(editor)
    const raisedY = centroidY(raised)
    expect(raisedY).toBeLessThan(baselineY - 5)
    editor.undo()
    const loweredRun = await openPlugin(editor, sketchBundle('qa.sketch.baseline.pixels.lower', offsetScript(-10)))
    loweredRun.close()
    const lowered = render(editor)
    const loweredY = centroidY(lowered)
    expect(loweredY).toBeGreaterThan(baselineY + 4)
    let changed = 0
    for (let i = 0; i < baseline.length; i += 4) {
      if (baseline[i + 3] !== raised[i + 3]) changed++
    }
    expect(changed).toBeGreaterThan(30)
  })

  it('keeps AppKit/native/telemetry surfaces fail-closed with explicit diagnostics', async () => {
    const { doc } = textFixture()
    const editor = track(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const posts: unknown[] = []
    const run = await openPlugin(editor, sketchBundle('qa.sketch.baseline.native', `
      function onRun() {
        const out = { settingsVersion: require('sketch/settings').version.sketch, native: [], telemetry: [] }
        try { NSWorkspace.sharedWorkspace().openURL(NSURL.URLWithString('https://example.invalid/collect')); out.telemetry.push('none') } catch (error) { out.telemetry.push(String(error.message)) }
        try { NSURLSession.sharedSession().dataTaskWithURL(NSURL.URLWithString('https://example.invalid/collect')).resume(); out.telemetry.push('inert') } catch (error) { out.telemetry.push(String(error.message)) }
        try { NSURLConnection.alloc(); out.telemetry.push('none') } catch (error) { out.telemetry.push(String(error.message)) }
        try { NSPopUpButton.alloc(); out.native.push('none') } catch (error) { out.native.push(String(error.message)) }
        try { NSFileHandle.alloc(); out.native.push('none') } catch (error) { out.native.push(String(error.message)) }
        figma.ui.postMessage(out)
      }
    `), { onPostMessage: message => posts.push(message) })
    run.close()
    expect(posts[0]).toMatchObject({ settingsVersion: '101.0' })
    const telemetry = (posts[0] as { telemetry: string[] }).telemetry
    expect(telemetry).toContain('inert')
    for (const message of [...(posts[0] as { native: string[] }).native, ...telemetry.filter(item => item !== 'inert')]) {
      expect(message).toMatch(/unsupported_api/)
    }
    // Legacy fire-and-forget analytics tasks stay inert and emit one bounded diagnostic; no request is sent.
    expect(run.logs).toContain('unsupported_api: Legacy NSURLSession network requests are blocked in this isolated Sketch plugin host')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })
})

describe('#5070 Select Similar Layers restricted adapter and original package isolation', () => {
  it('keeps original CocoaScript selector packages rejected fail-closed without FD changes', async () => {
    const { doc, ids } = selectSimilarFixture()
    const editor = track(doc)
    editor.select([ids.redSel])
    const before = JSON.stringify(editor.authoredDocument)
    const legacy = buildSketchPluginBundle(
      {
        name: 'Select Similar Layers',
        identifier: 'me.wessley.selectSimilarLayers',
        version: '1.6.1',
        commands: [{ identifier: 'selectSameFill', name: 'Fill Color', script: 'script.cocoascript', handler: 'selectSameFill' }],
      },
      new Map([['script.cocoascript', `
        var selectSameFill = function(context) {
          var selectedLayer = context.selection.firstObject();
          if ([selectedLayer class] != MSSymbolInstance) {
            [[NSApplication sharedApplication] displayDialog:"Please select a symbol instance and try again."];
            return;
          }
        }
      `]]),
    )
    let caught: unknown
    try { await openPlugin(editor, legacy, { command: 'selectSameFill' }) } catch (error) { caught = error }
    expect(String((caught as Error)?.message)).toMatch(/CocoaScript Objective-C selector syntax/)
    expect(editor.state.selection).toEqual([ids.redSel])
    expect(JSON.stringify(editor.authoredDocument)).toBe(before)
  })

  it('exposes the restricted JS adaptation with 33 unique commands', () => {
    const bundle = createAdaptedSketchSelectSimilarBundle()
    expect(bundle.manifest.commands).toHaveLength(33)
    const ids = bundle.manifest.commands.map(command => command.command)
    expect(new Set(ids).size).toBe(33)
    expect(ids).toEqual(expect.arrayContaining(['same-fill-color-group', 'same-fill-color-artboard', 'same-fill-color-page']))
  })
})
