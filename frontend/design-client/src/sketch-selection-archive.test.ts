import { parseDocumentJson } from './document-compact-json'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import type { DesignDocument } from './model'
import { selectedSketchDocument } from './sketch-selection-export'

const fixture = new URL('../../../testing/fixtures/regression/canvas-spatial-blur.sketch', import.meta.url)
const sketchtool = process.env.SKETCHTOOL || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const exportFormats = [
  { _class: 'exportFormat', fileFormat: 'png', name: 'prefix_', namingScheme: 1, scale: 1, absoluteSize: 0, visibleScaleType: 0 },
  { _class: 'exportFormat', fileFormat: 'png', name: '-half', namingScheme: 0, scale: 0, absoluteSize: 128, visibleScaleType: 1 },
]

function firstPage(bytes: Uint8Array) {
  const entries = unzipSync(bytes)
  const path = Object.keys(entries).find(name => name.startsWith('pages/') && name.endsWith('.json'))!
  return { entries, path, page: JSON.parse(strFromU8(entries[path])) }
}

function archives(absolute: boolean, trim = false) {
  const { entries, path, page } = firstPage(readFileSync(fixture))
  const board = page.layers[0]
  board.name = 'Tile'
  board.hasBackgroundColor = true
  board.backgroundColor = { _class: 'color', red: 1, green: 0, blue: 0, alpha: 1 }
  board.includeBackgroundColorInExport = false
  board.exportOptions = {
    _class: 'exportOptions', includedLayerIds: [], layerOptions: 0, shouldTrim: trim,
    exportFormats: absolute ? exportFormats : exportFormats.slice(0, 1),
  }
  // Keep an unselected sibling in the input and a bitmap inside the selection.
  page.layers.length = 2
  entries[path] = strToU8(JSON.stringify(page))
  const source = zipSync(entries)
  const document = parseDocumentJson(import_sketch_json(source)).document as DesignDocument
  const selection = selectedSketchDocument(document, [board.do_objectID], 'Tile')
  return { source, whole: export_sketch_json(JSON.stringify(document)), selected: export_sketch_json(JSON.stringify(selection)) }
}

test.each([false, true])('selected Sketch keeps bitmap, background and preset fields (absolute width %s)', absolute => {
  const { selected } = archives(absolute)
  const { page } = firstPage(selected)
  expect(page.layers).toHaveLength(1)
  const [board] = page.layers
  expect(board.exportOptions.exportFormats).toMatchObject(absolute ? exportFormats : exportFormats.slice(0, 1))
  expect(board.includeBackgroundColorInExport).toBe(false)
  expect(board.layers.map((child: { _class: string }) => child._class)).toEqual(['bitmap'])
})

test.each([false, true])('whole and selected Sketch roundtrips preserve trim per layer (%s)', trim => {
  const { whole, selected } = archives(true, trim)
  const [board, sibling] = firstPage(whole).page.layers
  expect(board.exportOptions.shouldTrim).toBe(trim)
  expect(sibling.exportOptions.shouldTrim).toBe(false)
  expect(firstPage(selected).page.layers[0].exportOptions.shouldTrim).toBe(trim)
})

test.skipIf(!existsSync(sketchtool)).each([false, true])('native Sketch exports identical preset filenames and pixels (trim %s)', trim => {
  const files = archives(true, trim)
  const temp = mkdtempSync(join(tmpdir(), 'sketch-selection-export-'))
  try {
    for (const [scope, bytes] of Object.entries(files)) {
      const document = join(temp, scope + '.sketch')
      const output = join(temp, scope)
      mkdirSync(output)
      writeFileSync(document, bytes)
      execFileSync(sketchtool, ['export', 'slices', document, '--output=' + output])
      expect(readdirSync(output).sort()).toEqual(['Tile-half.png', 'prefix_Tile.png'])
    }
    // The native 2026.4.1 blur reaches one more pixel on each side.
    // Keep both frozen source sizes and the decoded-pixel comparison below.
    const version = execFileSync(sketchtool, ['--version'], { encoding: 'utf8' })
    const full = version.includes('2026.4.1 (238420)') ? 92 : 90
    for (const [name, width, height] of [
      ['Tile-half.png', trim ? full / 2 : 128, trim ? full / 2 : 96],
      ['prefix_Tile.png', trim ? full : 256, trim ? full : 192],
    ] as const) {
      const source = readFileSync(join(temp, 'source', name))
      expect([source.readUInt32BE(16), source.readUInt32BE(20)]).toEqual([width, height])
      // Sketch writes an ICC profile and may vary ancillary metadata. Compare decoded pixels.
      const pixels = (png: Buffer) => execFileSync('python3', ['-c',
        'import io, sys; from PIL import Image; sys.stdout.buffer.write(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGBA").tobytes())',
      ], { input: png })
      const expected = pixels(source)
      expect([...expected.subarray(0, 4)]).toEqual([0, 0, 0, 0])
      expect(expected.some(channel => channel !== 0)).toBe(true)
      for (const scope of ['whole', 'selected']) {
        const result = readFileSync(join(temp, scope, name))
        expect([result.readUInt32BE(16), result.readUInt32BE(20)]).toEqual([width, height])
        expect(pixels(result).equals(expected)).toBe(true)
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
