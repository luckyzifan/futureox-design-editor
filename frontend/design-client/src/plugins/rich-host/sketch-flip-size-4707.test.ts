import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginBundle, type PluginFile } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

// Verbatim controller and manifest from apertureless/sketch-flip-size
// @ 2cb14278941cdd0f64cfd93299ab06d67de9664f (FlipSize 1.1.1). The emoji in
// the author's name field is kept as the JSON escapes the original file uses.
const FLIP_MANIFEST = `{
\t"name": "\\ud83d\\udd01 FlipSize",
\t"identifier": "de.apertureless.sketch-flip-size",
\t"version": "1.1.1",
\t"description": "Flip the size of any artboard, layer or shape.",
\t"appcast": "https://api.sketchpacks.com/v1/plugins/de.apertureless.sketch-flip-size/appcast",
\t"authorEmail": "jakub@posteo.de",
\t"author": "Jakub Juszczak",
\t"compatibleVersion": "41.0.0",
\t"bundleVersion": 1,
\t"commands": [{
\t\t"script": "FlipSize.js",
\t\t"handler": "onRun",
\t\t"shortcut": "command shift y",
\t\t"name": "Flip",
\t\t"identifier": "flip"
\t}]
}
`

const FLIP_SCRIPT = `
var onRun = function(context) {
  var selection = context.selection;
  var layer = selection.firstObject();

  if (layer) {
    flipSize(layer)
  } else {
    log('Please select an artboard, layer or shape')
  }
}

/**
 * Get current size and flip width and height
 */
var flipSize = function(layer) {
  var midX=layer.frame().midX();
  var midY=layer.frame().midY();

  var height = layer.frame().height();
  var width = layer.frame().width();

  layer.setHeightRespectingProportions(width);
  layer.setWidthRespectingProportions(height);

  layer.frame().midX = midX;
  layer.frame().midY = midY;
}
`

async function makeFlipBundle(packaging: 'zip' | 'folder'): Promise<PluginBundle> {
  const entries = {
    'FlipSize.sketchplugin/Contents/Sketch/manifest.json': strToU8(FLIP_MANIFEST),
    'FlipSize.sketchplugin/Contents/Sketch/FlipSize.js': strToU8(FLIP_SCRIPT),
  }
  return packaging === 'zip'
    ? pluginBundleFromZip(zipSync(entries))
    : pluginBundleFromFiles(folderFiles(entries))
}

// Direct probes for the centre and constrain semantics the FlipSize controller
// relies on: property-form midX/midY assignment, and the constrain-proportions
// flag that makes the dependent dimension follow proportionally.
const PROBE_SCRIPT = `
var centreProbe = function (layer) {
  var f = layer.frame()
  f.midX = f.midX() + 10
  f.midY = f.midY() - 6
}
var onCentreProbe = function (context) {
  var layer = context.selection.firstObject()
  if (layer) centreProbe(layer)
}
var constrainProbe = function (layer) {
  var f = layer.frame()
  f.constrainProportions = true
  if (!f.shouldConstrainProportions()) throw new Error('constrain flag did not stick')
  layer.setWidthRespectingProportions(200)
  layer.frame().constrainProportions = false
  layer.setWidthRespectingProportions(300)
}
var onConstrainProbe = function (context) {
  var layer = context.selection.firstObject()
  if (layer) constrainProbe(layer)
}
`

async function makeProbeBundle(packaging: 'zip' | 'folder'): Promise<PluginBundle> {
  const manifest = JSON.stringify({
    name: 'Frame Probe',
    identifier: 'futureox.test.frame-probe',
    version: '1.0.0',
    commands: [
      { name: 'Centre', identifier: 'centre', script: 'probe.js', handler: 'onCentreProbe' },
      { name: 'Constrain', identifier: 'constrain', script: 'probe.js', handler: 'onConstrainProbe' },
    ],
  })
  const entries = {
    'FrameProbe.sketchplugin/Contents/Sketch/manifest.json': strToU8(manifest),
    'FrameProbe.sketchplugin/Contents/Sketch/probe.js': strToU8(PROBE_SCRIPT),
  }
  return packaging === 'zip'
    ? pluginBundleFromZip(zipSync(entries))
    : pluginBundleFromFiles(folderFiles(entries))
}

function makeScene(kind: 'rectangle' | 'ellipse' | 'text' | 'frame', x: number, y: number, w: number, h: number, children?: DesignDocument['nodes'][string][]) {
  const doc = blank('FlipSize #4707')
  const page = doc.pages[0]
  const layer = node(kind, x, y, w, h)
  layer.name = 'Target'
  if (kind === 'rectangle' || kind === 'ellipse') layer.fills = [paint('#ef4444')]
  doc.nodes[layer.id] = layer
  if (children && children.length) {
    for (const child of children) {
      doc.nodes[child.id] = child
      layer.children = [...(layer.children || []), child.id]
    }
  }
  page.children = [layer.id]
  return { doc, layerId: layer.id, childIds: (children || []).map(child => child.id) }
}

// Swapping w/h around the unchanged centre: newX = x + w/2 - h/2, newY = y + h/2 - w/2.
function flipGeometry(x: number, y: number, w: number, h: number) {
  return { x: x + w / 2 - h / 2, y: y + h / 2 - w / 2, w: h, h: w }
}

describe('Sketch plugin host FlipSize compatibility (#4707)', () => {
  it.each(['zip', 'folder'] as const)('#4707 flips a wide rectangle through the original controller, keeping the centre (%s)', async packaging => {
    const bundle = await makeFlipBundle(packaging)
    const { doc, layerId } = makeScene('rectangle', 12, 13, 96, 24)
    const editor = makeEditor(doc)
    editor.set({ selection: [layerId] })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const run = await openPlugin(editor, bundle, { command: 'flip' })
    try {
      expect(run.notifications).toEqual([])
    } finally { run.close() }
    const flippedBytes = encodeDocumentBinary(editor.authoredDocument)

    // Expected (48, -23, 24, 96) with the centre (60, 25) unmoved; read back
    // through the FD codec as a cold document.
    const reopened = validateDocument(decodeDocumentBinary(flippedBytes))
    const flipped = reopened.nodes[layerId]
    expect([flipped.transform[4], flipped.transform[5], flipped.width, flipped.height]).toEqual([48, -23, 24, 96])
    expect(flipped.transform[4] + flipped.width / 2).toBeCloseTo(60, 9)
    expect(flipped.transform[5] + flipped.height / 2).toBeCloseTo(25, 9)
    // Selection survives the plugin run untouched.
    expect(editor.state.selection).toEqual([layerId])

    // Single undo restores exact bytes, redo reproduces the flip.
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(flippedBytes)
  })

  it.each([
    { name: 'tall rectangle', kind: 'rectangle', x: 5, y: 6, w: 24, h: 96 },
    { name: 'tall ellipse', kind: 'ellipse', x: 0, y: 0, w: 30, h: 80 },
    { name: 'square rectangle', kind: 'rectangle', x: 10, y: 10, w: 50, h: 50 },
    { name: 'fractional rectangle', kind: 'rectangle', x: 12.5, y: 13.25, w: 96.5, h: 24.5 },
    { name: 'text layer', kind: 'text', x: 3, y: 4, w: 90, h: 30 },
  ] as const)('#4707 flips $name exactly around its centre', async ({ kind, x, y, w, h }) => {
    const bundle = await makeFlipBundle('folder')
    const { doc, layerId } = makeScene(kind, x, y, w, h)
    const editor = makeEditor(doc)
    editor.set({ selection: [layerId] })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const run = await openPlugin(editor, bundle, { command: 'flip' })
    try {
      expect(run.notifications).toEqual([])
    } finally { run.close() }

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    const flipped = reopened.nodes[layerId]
    const want = flipGeometry(x, y, w, h)
    expect(flipped.width).toBeCloseTo(want.w, 9)
    expect(flipped.height).toBeCloseTo(want.h, 9)
    expect(flipped.transform[4]).toBeCloseTo(want.x, 9)
    expect(flipped.transform[5]).toBeCloseTo(want.y, 9)
    expect(flipped.transform[4] + flipped.width / 2).toBeCloseTo(x + w / 2, 9)
    expect(flipped.transform[5] + flipped.height / 2).toBeCloseTo(y + h / 2, 9)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  it('#4707 flips a frame with children without moving the children', async () => {
    const bundle = await makeFlipBundle('folder')
    const child = node('rectangle', 4, 2, 20, 10)
    child.name = 'Child'
    child.fills = [paint('#22c55e')]
    const { doc, layerId } = makeScene('frame', 12, 13, 96, 24, [child])
    const editor = makeEditor(doc)
    editor.set({ selection: [layerId] })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const run = await openPlugin(editor, bundle, { command: 'flip' })
    try {
      expect(run.notifications).toEqual([])
    } finally { run.close() }

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    const flipped = reopened.nodes[layerId]
    expect([flipped.transform[4], flipped.transform[5], flipped.width, flipped.height]).toEqual([48, -23, 24, 96])
    // Sketch frame resizing keeps children where they are; the child geometry
    // (relative to its parent) is untouched.
    const childAfter = reopened.nodes[child.id]
    expect([childAfter.transform[4], childAfter.transform[5], childAfter.width, childAfter.height]).toEqual([4, 2, 20, 10])

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  it('#4707 flips only the first layer of a multi-selection', async () => {
    const bundle = await makeFlipBundle('folder')
    const doc = blank('FlipSize #4707 multi')
    const page = doc.pages[0]
    const first = node('rectangle', 12, 13, 96, 24); first.name = 'First'; first.fills = [paint('#ef4444')]
    const second = node('rectangle', 100, 100, 40, 10); second.name = 'Second'; second.fills = [paint('#22c55e')]
    doc.nodes[first.id] = first
    doc.nodes[second.id] = second
    page.children = [first.id, second.id]
    const editor = makeEditor(doc)
    editor.set({ selection: [first.id, second.id] })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const run = await openPlugin(editor, bundle, { command: 'flip' })
    try {
      expect(run.notifications).toEqual([])
    } finally { run.close() }

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    const flipped = reopened.nodes[first.id]
    expect([flipped.transform[4], flipped.transform[5], flipped.width, flipped.height]).toEqual([48, -23, 24, 96])
    const untouched = reopened.nodes[second.id]
    expect([untouched.transform[4], untouched.transform[5], untouched.width, untouched.height]).toEqual([100, 100, 40, 10])

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  it('#4707 keeps an empty selection an untouched no-op', async () => {
    const bundle = await makeFlipBundle('folder')
    const { doc, layerId } = makeScene('rectangle', 12, 13, 96, 24)
    const editor = makeEditor(doc)
    editor.set({ selection: [] })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const run = await openPlugin(editor, bundle, { command: 'flip' })
    try {
      expect(run.notifications).toEqual([])
    } finally { run.close() }

    expect(editor.state.selection).toEqual([])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    expect(editor.authoredDocument.nodes[layerId].width).toBe(96)
    expect(editor.authoredDocument.nodes[layerId].height).toBe(24)
    expect(editor.canUndo).toBe(false)
  })

  it('#4707 plugin runs in one document leave another open document untouched', async () => {
    const flipBundle = await makeFlipBundle('folder')
    const { doc, layerId } = makeScene('rectangle', 12, 13, 96, 24)
    const editor = makeEditor(doc)
    editor.set({ selection: [layerId] })
    const other = makeEditor(blank('FlipSize #4707 other document'))
    const otherBefore = encodeDocumentBinary(other.authoredDocument)

    const run = await openPlugin(editor, flipBundle, { command: 'flip' })
    try {
      expect(run.notifications).toEqual([])
    } finally { run.close() }

    const flipped = editor.authoredDocument.nodes[layerId]
    expect([flipped.transform[4], flipped.transform[5], flipped.width, flipped.height]).toEqual([48, -23, 24, 96])
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)
  })

  it.each(['zip', 'folder'] as const)('#4707 centre restore moves only the origin; constrained proportions scale the dependent dimension (%s)', async packaging => {
    const bundle = await makeProbeBundle(packaging)

    const centreScene = makeScene('rectangle', 12, 13, 96, 24)
    const centreEditor = makeEditor(centreScene.doc)
    centreEditor.set({ selection: [centreScene.layerId] })
    const centreRun = await openPlugin(centreEditor, bundle, { command: 'centre' })
    try {
      expect(centreRun.notifications).toEqual([])
    } finally { centreRun.close() }
    const moved = centreEditor.authoredDocument.nodes[centreScene.layerId]
    // midX/midY property assignment translates the layer; the size is unchanged.
    expect([moved.transform[4], moved.transform[5], moved.width, moved.height]).toEqual([22, 7, 96, 24])

    const constrainScene = makeScene('rectangle', 0, 0, 100, 50)
    const constrainEditor = makeEditor(constrainScene.doc)
    constrainEditor.set({ selection: [constrainScene.layerId] })
    const constrainRun = await openPlugin(constrainEditor, bundle, { command: 'constrain' })
    try {
      expect(constrainRun.notifications).toEqual([])
    } finally { constrainRun.close() }
    const resized = constrainEditor.authoredDocument.nodes[constrainScene.layerId]
    // Constrained setWidthRespectingProportions(200) gives 200x100 (dependent
    // dimension follows and snaps to whole points); the follow-up unconstrained
    // setWidthRespectingProportions(300) changes only the width. Origin anchored.
    expect([resized.transform[4], resized.transform[5], resized.width, resized.height]).toEqual([0, 0, 300, 100])
  })
})
