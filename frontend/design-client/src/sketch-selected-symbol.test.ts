import { parseDocumentJson } from './document-compact-json'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { insertInstance } from './components'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import type { DesignDocument } from './model'
import { selectedSketchDocument } from './sketch-selection-export'

const library = new URL('../../../testing/fixtures/regression/sketch-text-layout-flow/library-v1.sketch', import.meta.url)
const sketchtool = process.env.SKETCHTOOL || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const symbolID = '941E8F04-3588-4E76-BFC8-F0CDC212E889'
const layout = { _class: 'MSImmutableInferredGroupLayout', axis: 1, layoutAnchor: 2, minSize: 24, maxSize: 200 }

function symbolFixture() {
  const entries = unzipSync(readFileSync(library))
  const path = Object.keys(entries).find(name => name.startsWith('pages/') && name.endsWith('.json'))!
  const page = JSON.parse(strFromU8(entries[path]))
  const master = page.layers[0]
  master.groupLayout = layout
  master.symbolID = symbolID
  master.includeBackgroundColorInInstance = false
  master.allowsOverrides = false
  master.resizesContent = true
  const textID = master.layers[0].do_objectID as string
  master.overrideProperties = [{
    _class: 'MSImmutableOverrideProperty', overrideName: textID + '_stringValue', canOverride: false,
  }]
  entries[path] = strToU8(JSON.stringify(page))
  const source = zipSync(entries)
  const document = parseDocumentJson(import_sketch_json(source)).document as DesignDocument
  return { source, document, masterID: master.do_objectID as string, textID }
}

function pageLayers(bytes: Uint8Array) {
  return Object.entries(unzipSync(bytes))
    .filter(([name]) => name.startsWith('pages/') && name.endsWith('.json'))
    .flatMap(([, data]) => JSON.parse(strFromU8(data)).layers)
}

function assertMaster(master: ReturnType<typeof pageLayers>[number]) {
  expect(master).toBeDefined()
  expect(master.groupLayout).toMatchObject(layout)
  expect(master.symbolID).toBe(symbolID)
  expect(master.includeBackgroundColorInInstance).toBe(false)
  expect(master.allowsOverrides).toBe(false)
  expect([true, 1]).toContain(master.resizesContent)
  expect(master.overrideProperties).toEqual([{
    _class: 'MSImmutableOverrideProperty', overrideName: master.layers[0].do_objectID + '_stringValue', canOverride: false,
  }])
}

test('selected instance and independently selected text keep the override on the remapped definition child', () => {
  const { document, masterID, textID } = symbolFixture()
  const instance = insertInstance(document, masterID, document.pages[0].id, { x: 280, y: 40 })
  const selected = selectedSketchDocument(document, [instance, textID], 'Selection')
  const layers = pageLayers(export_sketch_json(JSON.stringify(selected)))
  const master = layers.find(layer => layer._class === 'symbolMaster')
  expect(layers.find(layer => layer._class === 'text').do_objectID).toBe(textID)
  expect(master.layers[0].do_objectID).not.toBe(textID)
  expect(layers.find(layer => layer._class === 'symbolInstance').symbolID).toBe(symbolID)
  assertMaster(master)
})

test.skipIf(!existsSync(sketchtool))('desktop Sketch reopens the selected Symbol with its authored layout and override rules', () => {
  const { source, document, masterID } = symbolFixture()
  const selected = export_sketch_json(JSON.stringify(selectedSketchDocument(document, [masterID], 'Symbol')))
  const temp = mkdtempSync(join(tmpdir(), 'sketch-symbol-selection-'))
  try {
    for (const [name, bytes] of Object.entries({ source, selected })) {
      const file = join(temp, name + '.sketch')
      const saved = join(temp, name + '-saved.sketch')
      writeFileSync(file, bytes)
      execFileSync(sketchtool, ['migrate', file, '--output=' + saved])
      assertMaster(pageLayers(readFileSync(saved)).find(layer => layer._class === 'symbolMaster'))
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
