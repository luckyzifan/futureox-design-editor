import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { emptySystem, installLibrary, prepareSketchLibrary } from './design-system'
import { Editor } from './engine'
import { binfmt_encode, export_sketch_json, forma_decode_json, forma_encode_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { applySketchLayerStyle, captureLayerStyle, keepSketchLayerStyleEdit, resetSketchLayerStyle } from './sketch-layer-style'
import { editAssetStyles, styleSpecimen } from './sketch-shared-style'

function fixture() {
  const doc = blank(), n = node('rectangle', 0, 0, 120, 100), id = crypto.randomUUID().toUpperCase()
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.nodes[n.id] = n
  doc.pages[0].children = [n.id]
  n.radii = [8, 12, 16, 20]
  n.cornerStyle = 'angled'
  const style = doc.designSystem.styles[id] = captureLayerStyle(n, 'Trim')
  n.styleRefs = { fills: id }
  return { doc, n, style, id }
}

test('shared corner changes are undoable, leave overrides intact, and skip geometry when disabled', () => {
  const { doc, n, id } = fixture(), editor = new Editor(doc)
  const layer = () => editor.authoredDocument.nodes[n.id]
  const change = (enabled: boolean) => editAssetStyles(editor, editor.authoredDocument, [id], style => {
    style.sketchCorners!.enabled = enabled
    style.sketchCorners!.style = 1
  })
  try {
    expect(change(false)).toBe(true)
    expect(layer().cornerStyle).toBe('angled')
    const off = styleSpecimen(editor.authoredDocument, id)
    expect(off.doc.nodes[off.id].radii).toEqual([0,0,0,0])
    expect(change(true)).toBe(true)
    expect(layer().smoothing).toBe(.6)
    expect(layer().cornerStyle).toBeUndefined()
    editor.undo()
    expect(layer().cornerStyle).toBe('angled')
    editor.redo()
    const base = layer()
    editor.change('Change radius', draft => {
      const edited = draft.nodes[n.id]
      edited.radii[0] = 3
      keepSketchLayerStyleEdit(draft, edited, base)
    })
    expect(layer().sketchLayerStyleOverridden).toBe(true)
    editAssetStyles(editor, editor.authoredDocument, [id], style => { style.sketchCorners!.radii[0] = 23 })
    expect(layer().radii[0]).toBe(3)
    editor.select([n.id])
    expect(resetSketchLayerStyle(editor)).toBe(true)
    expect(layer().radii[0]).toBe(23)
  } finally { editor.dispose() }
})

test('FD and native formats preserve enabled, disabled, Max and independent radii', () => {
  for (const enabled of [false, true]) {
    const { doc, id, style } = fixture()
    style.sketchCorners!.enabled = enabled
    style.sketchCorners!.radii[0] = 1e7
    const fd = forma_decode_json(forma_encode_json(JSON.stringify(doc)))
    const bytes = export_sketch_json(fd)
    const raw = JSON.parse(strFromU8(unzipSync(bytes)['document.json'])).layerStyles.objects[0].value
    expect(raw.skipCorners).toBe(!enabled)
    expect(raw.corners.radii).toEqual([3.4028234663852886e38,12,16,20])
    const { document } = parseDocumentJson(import_sketch_json(bytes))
    expect(document.designSystem.styles[id].sketchCorners).toEqual(style.sketchCorners)
  }
})

test('older schemas, invalid profiles and non-paint styles cannot activate corners', () => {
  const { doc, style } = fixture(), corners = style.sketchCorners!
  const rejected = () => {
    expect(() => validateDocument(doc)).toThrow()
    expect(() => binfmt_encode(JSON.stringify(doc))).toThrow()
  }
  doc.schemaVersion = 37
  rejected()
  doc.schemaVersion = 38
  for (const patch of [{style: 9}, {radii:[0,0,0,-1]}, {smoothing:2}, {enabled:1}, {extra:0}, {radii:[1,2]}]) {
    style.sketchCorners = { ...corners, ...patch } as typeof corners
    rejected()
  }
  style.sketchCorners = corners
  style.kind = 'effect'; style.value = []
  rejected()
})

test('a Sketch library refresh updates linked corners but cannot edit the library from its consumer', async () => {
  const { doc, id } = fixture()
  const source = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document as DesignDocument
  const raw = source.designSystem!.sketchContainers!.sharedStyleFidelity as Record<string, {nativeCornerSettings: {corners: Record<string,unknown>}}>
  raw[id].nativeCornerSettings.corners.futureParameter = 3
  const dest = blank(), target = node('rectangle', 0, 0, 200, 100)
  dest.nodes[target.id] = target; dest.pages[0].children = [target.id]
  const editor = new Editor(dest)
  const key = source.id + '/' + id
  const refresh = async () => {
    const release = await prepareSketchLibrary(source, editor.authoredDocument)
    expect(editor.change('Refresh', draft => installLibrary(draft, release)).status).toBe('committed')
  }
  try {
    await refresh()
    expect(editor.change('Link', draft =>
      applySketchLayerStyle(draft.nodes[target.id], key, draft.designSystem!.styles[key])).status).toBe('committed')
    expect(editor.authoredDocument.nodes[target.id].radii[0]).toBe(8)
    source.designSystem!.styles[id].sketchCorners!.radii[0] = 26
    await refresh()
    expect(editor.authoredDocument.nodes[target.id].radii[0]).toBe(26)
    expect(editAssetStyles(editor, editor.authoredDocument, [key], s => { s.sketchCorners!.enabled = false })).toBe(false)
    const exported = unzipSync(export_sketch_json(JSON.stringify(editor.authoredDocument)))
    const linked = JSON.parse(strFromU8(exported['document.json'])).foreignLayerStyles[0]
    expect(linked.localSharedStyle.value.corners.radii[0]).toBe(26)
    expect(linked.localSharedStyle.value.skipCorners).toBe(false)
    expect(linked.localSharedStyle.value.corners.futureParameter).toBe(3)
  } finally { editor.dispose() }
})
