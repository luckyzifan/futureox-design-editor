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

const REVERSE_SCRIPT = `
function reverseAxis(context, axis) {
  var sel = context.selection
  var count = sel.count()
  if (count < 2) {
    context.document.showMessage('Select at least 2 layers')
    return
  }
  var layers = []
  for (var i = 0; i < count; i++) layers.push(sel.objectAtIndex(i))
  layers.sort(function (a, b) {
    return axis === 'x' ? a.frame().x() - b.frame().x() : a.frame().y() - b.frame().y()
  })
  var first = layers[0].frame()
  var last = layers[layers.length - 1].frame()
  var start = axis === 'x' ? first.x() : first.y()
  var end = axis === 'x' ? last.x() + last.width() : last.y() + last.height()
  var gaps = []
  for (var j = 0; j < layers.length - 1; j++) {
    var cur = layers[j].frame()
    var nxt = layers[j + 1].frame()
    gaps.push(axis === 'x' ? nxt.x() - (cur.x() + cur.width()) : nxt.y() - (cur.y() + cur.height()))
  }
  var reversed = layers.slice().reverse()
  var revGaps = gaps.slice().reverse()
  var cursor = start
  for (var k = 0; k < reversed.length; k++) {
    var f = reversed[k].frame()
    if (axis === 'x') f.setX(cursor)
    else f.setY(cursor)
    cursor += (axis === 'x' ? f.width() : f.height()) + (k < revGaps.length ? revGaps[k] : 0)
  }
  // Sanity: outer span stays equal to original [start, end]
  if (Math.abs(cursor - end) > 1e-6) throw new Error('Span mismatch: ' + cursor + ' vs ' + end)
  context.document.showMessage('Reversed position of ' + count + ' layers')
  context.document.reloadInspector()
}

function reverseDepthPairSwap(context) {
  var sel = context.selection
  var count = sel.count()
  if (count < 2) {
    context.document.showMessage('Select at least 2 layers')
    return
  }
  var layers = []
  for (var i = 0; i < count; i++) layers.push(sel.objectAtIndex(i))
  // Sort by z-index inside parent
  var parent = layers[0].parentGroup()
  var siblings = parent.layers()
  layers.sort(function (a, b) { return siblings.indexOfObject(a) - siblings.indexOfObject(b) })
  for (var left = 0, right = layers.length - 1; left < right; left++, right--) {
    var a = layers[left]
    var b = layers[right]
    var pa = a.parentGroup()
    var pb = b.parentGroup()
    var tempA = MSLayer.alloc().init()
    var tempB = MSLayer.alloc().init()
    pa.insertLayers_beforeLayer([tempA], a)
    pb.insertLayers_beforeLayer([tempB], b)
    a.moveToLayer_beforeLayer(pb, tempB)
    b.moveToLayer_beforeLayer(pa, tempA)
    tempA.removeFromParent()
    tempB.removeFromParent()
  }
  context.document.showMessage('Reversed depth of ' + count + ' layers')
  context.document.reloadInspector()
}

function reverseDepthSinglePlaceholder(context) {
  var sel = context.selection
  var count = sel.count()
  var layers = []
  for (var i = 0; i < count; i++) layers.push(sel.objectAtIndex(i))
  var parent = layers[0].parentGroup()
  var placeholder = MSLayer.alloc().init()
  parent.insertLayers_beforeLayer([placeholder], layers[0])
  for (var j = layers.length - 1; j >= 0; j--) {
    layers[j].moveToLayer_beforeLayer(parent, placeholder)
  }
  placeholder.removeFromParent()
  context.document.showMessage('Reversed contiguous depth of ' + count + ' layers')
  context.document.reloadInspector()
}

function onReverseX(context) { reverseAxis(context, 'x') }
function onReverseY(context) { reverseAxis(context, 'y') }
function onReverseDpt(context) { reverseDepthPairSwap(context) }
function onReverseDptSingle(context) { reverseDepthSinglePlaceholder(context) }
function onThrowAfterMessage(context) {
  var first = context.selection.objectAtIndex(0)
  first.frame().setX(999)
  context.document.showMessage('Reversed position of 1 layers')
  throw new Error('simulated post-message failure')
}
function onInvalidIndex(context) {
  var idx = context.selection.count()
  context.selection.objectAtIndex(idx)
}
function onInvalidBeforeLayer(context) {
  var first = context.selection.objectAtIndex(0)
  var bogus = MSLayer.alloc().init()
  first.parentGroup().insertLayers_beforeLayer([MSLayer.alloc().init()], bogus)
}
`

async function makeReverseBundle(packaging: 'zip' | 'folder'): Promise<PluginBundle> {
  const manifest = JSON.stringify({
    name: 'Sketch Reverse',
    identifier: 'com.lucaorio.sketch-reverse',
    version: '1.0.0',
    commands: [
      { name: 'Reverse X', identifier: 'reverseX', script: 'reverse.js', handler: 'onReverseX' },
      { name: 'Reverse Y', identifier: 'reverseY', script: 'reverse.js', handler: 'onReverseY' },
      { name: 'Reverse Depth', identifier: 'reverseDpt', script: 'reverse.js', handler: 'onReverseDpt' },
      { name: 'Reverse Depth Single', identifier: 'reverseDptSingle', script: 'reverse.js', handler: 'onReverseDptSingle' },
      { name: 'Throw After Message', identifier: 'throwAfterMessage', script: 'reverse.js', handler: 'onThrowAfterMessage' },
      { name: 'Invalid Index', identifier: 'invalidIndex', script: 'reverse.js', handler: 'onInvalidIndex' },
      { name: 'Invalid BeforeLayer', identifier: 'invalidBeforeLayer', script: 'reverse.js', handler: 'onInvalidBeforeLayer' },
    ],
  })
  const entries = {
    'Reverse.sketchplugin/Contents/Sketch/manifest.json': strToU8(manifest),
    'Reverse.sketchplugin/Contents/Sketch/reverse.js': strToU8(REVERSE_SCRIPT),
  }
  return packaging === 'zip'
    ? pluginBundleFromZip(zipSync(entries))
    : pluginBundleFromFiles(folderFiles(entries))
}

function makeScene(nested: boolean) {
  const doc = blank(`Sketch Reverse nested=${nested}`)
  const page = doc.pages[0]
  const bg = node('rectangle', 0, 0, 10, 10); bg.name = 'BG'
  const a = node('rectangle', 10, 20, 30, 15); a.name = 'A'; a.fills = [paint('#ef4444')]
  const mid = node('rectangle', 5, 5, 10, 10); mid.name = 'MID'
  const b = node('rectangle', 50, 50, 50, 25); b.name = 'B'; b.fills = [paint('#22c55e')]
  const c = node('rectangle', 120, 95, 20, 40); c.name = 'C'; c.fills = [paint('#3b82f6')]
  const top = node('rectangle', 200, 200, 10, 10); top.name = 'TOP'
  for (const n of [bg, a, mid, b, c, top]) doc.nodes[n.id] = n
  const ordered = [bg.id, a.id, mid.id, b.id, c.id, top.id]
  let containerId = page.id
  if (nested) {
    const artboard = node('frame', 100, 80, 400, 300)
    artboard.name = 'Artboard'
    artboard.children = ordered
    doc.nodes[artboard.id] = artboard
    page.children = [artboard.id]
    containerId = artboard.id
  } else {
    page.children = ordered
  }
  return { doc, containerId, ids: { bg: bg.id, a: a.id, mid: mid.id, b: b.id, c: c.id, top: top.id } }
}

describe('Sketch plugin host Reverse compatibility (#4563, #4565, #4566)', () => {
  it.each(['zip', 'folder'] as const)('#4563 & #4565 reverse X and Y via objectAtIndex and document.reloadInspector (%s)', async packaging => {
    const bundle = await makeReverseBundle(packaging)
    for (const nested of [false, true]) {
      const { doc, ids } = makeScene(nested)
      const editor = makeEditor(doc)
      editor.set({ selection: [ids.a, ids.b, ids.c] })
      const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

      // Reverse X: widths [30, 50, 20], original X=[10, 50, 120], gaps=[10, 20]
      // Reversed order C(20), B(50), A(30) with reversed gaps [20, 10] starting at x=10:
      // C.x = 10, B.x = 10 + 20 + 20 = 50, A.x = 50 + 50 + 10 = 110
      const runX = await openPlugin(editor, bundle, { command: 'reverseX' })
      try {
        expect(runX.notifications).toEqual(['Reversed position of 3 layers'])
      } finally { runX.close() }

      const reopenedX = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
      expect(reopenedX.nodes[ids.c].transform[4]).toBeCloseTo(10, 6)
      expect(reopenedX.nodes[ids.b].transform[4]).toBeCloseTo(50, 6)
      expect(reopenedX.nodes[ids.a].transform[4]).toBeCloseTo(110, 6)
      // Y axis untouched
      expect(reopenedX.nodes[ids.a].transform[5]).toBeCloseTo(20, 6)
      expect(reopenedX.nodes[ids.b].transform[5]).toBeCloseTo(50, 6)
      expect(reopenedX.nodes[ids.c].transform[5]).toBeCloseTo(95, 6)

      // Single undo restores exact bytes
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

      // Reverse Y: heights [15, 25, 40], original Y=[20, 50, 95], gaps=[15, 20]
      // Reversed order C(40), B(25), A(15) with reversed gaps [20, 15] starting at y=20:
      // C.y = 20, B.y = 20 + 40 + 20 = 80, A.y = 80 + 25 + 15 = 120
      const runY = await openPlugin(editor, bundle, { command: 'reverseY' })
      try {
        expect(runY.notifications).toEqual(['Reversed position of 3 layers'])
      } finally { runY.close() }

      const reopenedY = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
      expect(reopenedY.nodes[ids.c].transform[5]).toBeCloseTo(20, 6)
      expect(reopenedY.nodes[ids.b].transform[5]).toBeCloseTo(80, 6)
      expect(reopenedY.nodes[ids.a].transform[5]).toBeCloseTo(120, 6)
      // X axis untouched
      expect(reopenedY.nodes[ids.a].transform[4]).toBeCloseTo(10, 6)
      expect(reopenedY.nodes[ids.b].transform[4]).toBeCloseTo(50, 6)
      expect(reopenedY.nodes[ids.c].transform[4]).toBeCloseTo(120, 6)

      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    }
  })

  it('#4565 suppresses premature showMessage toast when a Sketch command fails and rolls back, and #4563 rejects out-of-bounds objectAtIndex', async () => {
    const bundle = await makeReverseBundle('folder')
    const { doc, ids } = makeScene(false)
    const editor = makeEditor(doc)
    editor.set({ selection: [ids.a, ids.b] })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const seenNotices: string[] = []

    await expect(openPlugin(editor, bundle, {
      command: 'throwAfterMessage',
      onNotify: msg => seenNotices.push(msg),
    })).rejects.toThrow('simulated post-message failure')
    expect(seenNotices).toEqual([])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    expect(editor.canUndo).toBe(false)

    // #4563 out-of-bounds objectAtIndex throws recognizable error without mutating document
    await expect(openPlugin(editor, bundle, { command: 'invalidIndex' })).rejects.toThrow(/objectAtIndex.*out of bounds/i)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  it.each(['zip', 'folder'] as const)('#4566 reverses only selected layers z-order via insertLayers_beforeLayer & moveToLayer_beforeLayer with zero placeholder leakage (%s)', async packaging => {
    const bundle = await makeReverseBundle(packaging)
    for (const nested of [false, true]) {
      const { doc, containerId, ids } = makeScene(nested)
      const editor = makeEditor(doc)
      editor.set({ selection: [ids.a, ids.b, ids.c] })
      const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
      const beforeCoords = Object.fromEntries(
        Object.values(ids).map(id => [id, [editor.authoredDocument.nodes[id].transform[4], editor.authoredDocument.nodes[id].transform[5]]]),
      )

      // Pair-swap with two MSLayer.alloc().init() placeholders (handles non-adjacent layers + untouched BG/MID/TOP)
      const run = await openPlugin(editor, bundle, { command: 'reverseDpt' })
      try {
        expect(run.notifications).toEqual(['Reversed depth of 3 layers'])
      } finally { run.close() }

      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
      const children = nested ? reopened.nodes[containerId].children : reopened.pages[0].children
      // Original: [BG, A, MID, B, C, TOP] -> Selected [A, B, C] reversed -> [BG, C, MID, B, A, TOP]
      expect(children).toEqual([ids.bg, ids.c, ids.mid, ids.b, ids.a, ids.top])
      // Zero placeholder nodes leaked into authored FD document
      expect(Object.keys(reopened.nodes)).toHaveLength(nested ? 7 : 6)
      // All layer geometries unchanged
      for (const id of Object.values(ids)) {
        expect([reopened.nodes[id].transform[4], reopened.nodes[id].transform[5]]).toEqual(beforeCoords[id])
      }
      // Single undo restores original order byte-for-byte
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

      // Single-placeholder reversed move on contiguous layers [B, C]
      editor.set({ selection: [ids.b, ids.c] })
      const runSingle = await openPlugin(editor, bundle, { command: 'reverseDptSingle' })
      try {
        expect(runSingle.notifications).toEqual(['Reversed contiguous depth of 2 layers'])
      } finally { runSingle.close() }
      const childrenSingle = nested
        ? editor.authoredDocument.nodes[containerId].children
        : editor.authoredDocument.pages[0].children
      expect(childrenSingle).toEqual([ids.bg, ids.a, ids.mid, ids.c, ids.b, ids.top])
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    }

    // Fail-closed: beforeLayer not in target parent rejects cleanly without modifying FD
    const { doc, ids } = makeScene(false)
    const errEditor = makeEditor(doc)
    errEditor.set({ selection: [ids.a] })
    const beforeErr = encodeDocumentBinary(errEditor.authoredDocument)
    await expect(openPlugin(errEditor, bundle, { command: 'invalidBeforeLayer' })).rejects.toThrow(/beforeLayer is not a child/i)
    expect(encodeDocumentBinary(errEditor.authoredDocument)).toEqual(beforeErr)
  })
})
