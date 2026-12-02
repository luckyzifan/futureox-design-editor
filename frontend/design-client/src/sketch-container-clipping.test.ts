import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { selectionLocalBounds } from './canvas-view'
import { Editor } from './engine'
import { rasterExportBounds } from './export'
import { export_sketch_json, import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'
import type { DesignDocument } from './model'

const source = readFileSync(new URL('../../../testing/fixtures/regression/sketch-explicit-clipped-group.sketch', import.meta.url))
const groupId = '7a28e69d-d660-4006-b87d-37a3a11205d7'
const childId = 'bbe8ce3e-950e-4002-ad52-ba8ab7bd333f'
const anchorId = '99337780-8800-4bfa-869c-07b82acebbbe'
const pagePath = 'pages/1d9ac055-2c28-4335-9d29-92ecb61f427f.json'
// Raw 160×120 RGBA8 after Sketch 2025.1.3 (203472) exports the Stage layer at 1×.
const nativeClipped = 'dde06d7d8f14ffb2e0665b581a4c0417c071b601c7c10f6db26d6bbe3daa9ea4'
const nativeOverflow = 'd9002b37bad05283dd10afc2056d894e0c68ecb7dae91d3a49e0eaa65679eb61'

function load(bytes: Uint8Array): DesignDocument {
  return JSON.parse(import_sketch_json(bytes)).document
}

function savedGroup(doc: DesignDocument) {
  const files = unzipSync(export_sketch_json(JSON.stringify(doc)))
  return JSON.parse(strFromU8(files[pagePath])).layers[0]
}

function crossing(behavior: number | undefined, clipping: number | undefined) {
  const files = unzipSync(source)
  const page = JSON.parse(strFromU8(files[pagePath]))
  const group = page.layers[0]
  // The child crosses the 100pt container's right edge by 30pt.
  const stage = structuredClone(group)
  stage.do_objectID = 'da000000-0000-4000-8000-000000000099'
  delete stage.userInfo
  stage.name = 'Stage'
  stage.groupBehavior = 1
  stage.clippingBehavior = 1
  Object.assign(stage.frame, { x: 0, y: 0, width: 160, height: 120 })
  stage.style.fills = []
  stage.layers = [group]
  page.layers = [stage]
  group.groupBehavior = behavior
  group.clippingBehavior = clipping
  Object.assign(group.frame, { x: 20, y: 10 })
  Object.assign(group.layers[0].frame, { x: 80, y: 10, width: 50, height: 20 })
  Object.assign(group.layers[0].style.fills[0].color, { red: 1, green: 0, blue: 0, alpha: 1 })
  files[pagePath] = strToU8(JSON.stringify(page))
  return load(zipSync(files))
}

test('the native Sketch group keeps its dormant clip, editable content, and authored container frame', () => {
  const doc = load(source)
  const group = doc.nodes[groupId]
  expect([group.kind, group.clip, !!group.graphic]).toEqual(['group', false, false])
  expect([group.width, group.height, ...group.transform.slice(4)]).toEqual([100, 90, 500, 0])
  expect(group.children).toEqual([childId, anchorId])
  expect(selectionLocalBounds(doc, groupId)).toEqual({ x: 5, y: 5, width: 93, height: 68 })
  expect(rasterExportBounds(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [groupId] }))
    .toEqual({ x: 505, y: 5, width: 93, height: 68 })

  const editor = new Editor(doc)
  try {
    editor.update([groupId], { name: 'Edited group' }, 'Rename group')
    editor.undo()
    expect(editor.authoredDocument.nodes[groupId].name).toBe(group.name)
    editor.redo()
    const wire = savedGroup(editor.authoredDocument)
    expect([wire._class, wire.groupBehavior, wire.clippingBehavior, wire.name]).toEqual(['group', 0, 1, 'Edited group'])
    expect([wire.frame.x, wire.frame.y, wire.frame.width, wire.frame.height]).toEqual([500, 0, 100, 90])
    expect(wire.layers.map((layer: { do_objectID: string }) => layer.do_objectID)).toEqual([childId, anchorId])
    const reopened = load(export_sketch_json(JSON.stringify(editor.authoredDocument)))
    expect(reopened.nodes[groupId].kind).toBe('group')
    expect(reopened.nodes[groupId].clip).toBe(false)
    expect(reopened.nodes[childId].constraints).toEqual(doc.nodes[childId].constraints)
    // A later frame conversion owns its newly edited clip setting.
    reopened.nodes[groupId].kind = 'frame'
    reopened.nodes[groupId].clip = false
    expect(savedGroup(reopened).clippingBehavior).toBe(2)
    reopened.nodes[groupId].graphic = true
    if (reopened.schemaVersion < 23) reopened.schemaVersion = 23
    const graphic = savedGroup(reopened)
    expect([graphic.groupBehavior, graphic.clippingBehavior]).toEqual([2, 2])
  } finally { editor.dispose() }
})

test.each([undefined, 0, 1, 2])('Sketch container behavior %s keeps its clipping, picking and pixel semantics', behavior => {
  for (const clipping of [undefined, 0, 1, 2]) {
    const doc = crossing(behavior, clipping)
    const group = doc.nodes[groupId]
    // Earlier files that omit the type retain the editor's historical clip-only Frame inference.
    const frame = behavior === 1 || behavior === 2 || (behavior === undefined && clipping === 1)
    const clips = frame && clipping !== 2
    expect([group.kind, group.clip, !!group.graphic]).toEqual([frame ? 'frame' : 'group', clips, behavior === 2])
    if (behavior === 0) {
      const wire = savedGroup(doc).layers[0]
      expect(wire.groupBehavior).toBe(0)
      expect(wire.clippingBehavior).toBe(clipping)
    }
    const engine = new VectorEngine()
    const editor = new Editor(doc)
    try {
      engine.load_document(JSON.stringify(doc))
      const width = 160
      const bytes = engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width, height: 120, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
      }))
      const pixel = (x: number) => Array.from(bytes.slice((28 * width + x) * 4, (28 * width + x) * 4 + 4))
      expect(pixel(110)).toEqual([255, 0, 0, 255])
      expect(pixel(125)).toEqual(clips ? [0, 0, 0, 0] : [255, 0, 0, 255])
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(clips ? nativeClipped : nativeOverflow)
      expect(editor.hit({ x: 110, y: 28 }, true)).toBe(childId)
      expect(editor.hit({ x: 125, y: 28 }, true) === childId).toBe(!clips)
    } finally { editor.dispose(); engine.free() }
  }
})
