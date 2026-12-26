import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { export_sketch_json, import_sketch_json, import_sketch_document } from './generated/design-kernel/design_kernel'
import { prepareDocumentForEditing } from './kernel/picking'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

function archive() {
  const doc = blank()
  const master = node('frame', 0, 0, 100, 100)
  const child = node('rectangle', 0, 0, 50, 50)
  master.component = { variants: {}, properties: {} }
  master.componentKey = master.id
  child.componentKey = 'shape'
  master.children = [child.id]
  const instance = node('frame', 200, 0, 100, 100)
  instance.instance = { componentId: master.id, propertyValues: {}, overrides: {
    shape: { visible: true, locked: false, opacity: 1, fills: [paint('#112233')] },
  } }
  doc.nodes = { [master.id]: master, [child.id]: child, [instance.id]: instance }
  doc.pages[0].children = [master.id, instance.id]
  return export_sketch_json(serializeDocumentJson(doc))
}

// Sketch's Cocoa userInfo writer can serialize NSNumber flags as 0/1.
// Native paint, coordinates, opacity, and application-owned IDs stay untouched.
function resave(input: Uint8Array, flag = 1) {
  const parts = unzipSync(input)
  const key = Object.keys(parts).find(k => k.startsWith('pages/'))!
  const page = JSON.parse(strFromU8(parts[key]))
  const instance = page.layers.find((layer: { _class: string }) => layer._class === 'symbolInstance')
  const shape = instance.userInfo['com.futureox.design-kernel'].instance.overrides.shape
  shape.visible = flag
  shape.locked = 0
  shape.fills[0].visible = 1
  instance.name = 'Edited in Sketch'
  parts[key] = strToU8(JSON.stringify(page))
  return zipSync(parts)
}

test('Sketch numeric flags in a typed instance override survive two archives and an FD reopen', () => {
  let source = archive()
  for (let i = 0; i < 2; i++) {
    const imported = parseDocumentJson(import_sketch_json(resave(source))).document as DesignDocument
    const reopened = prepareDocumentForEditing(decodeDocumentBinary(encodeDocumentBinary(imported)))
    const instance = Object.values(reopened.nodes).find(n => n.instance)!
    expect(instance.name).toBe('Edited in Sketch')
    expect(instance.instance?.overrides.shape).toMatchObject({
      visible: true, locked: false, opacity: 1, fills: [{ visible: true, opacity: 1 }],
    })
    source = export_sketch_json(serializeDocumentJson(reopened))
  }
})

test('out-of-domain override flags remain invalid', () => {
  const invalid = resave(archive(), 2)
  expect(() => prepareDocumentForEditing(parseDocumentJson(import_sketch_json(invalid)).document)).toThrow()
})

test('the baked-copy preflight rejects invalid bytes and never includes archive contents in a notice', async () => {
  const { verifyBakedSketch } = await import('./sketch-bake-readback')
  const { sketchCompatibilityFailure } = await import('./sketch-export-failure-text')
  const malformed = new TextEncoder().encode('private-example-payload')
  expect(() => verifyBakedSketch(malformed, import_sketch_document)).toThrow('Sketch baked copy failed readback validation')
  expect(() => verifyBakedSketch(archive(), import_sketch_document)).not.toThrow()
  const msg = new Error('Sketch baked copy has conflicting vector representations')
  expect(sketchCompatibilityFailure(msg, 'zh-CN', blank())).toContain('矢量数据存在冲突')
  expect(sketchCompatibilityFailure(msg, 'en', blank())).toContain('No file was written')
})
