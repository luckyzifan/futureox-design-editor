// Compare the production importer with documents read and saved by the installed Sketch.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { archiveEntries, officialReference, officialSketchDirectories, sketchPages } from './sketch-native-fixtures.mjs'
import init, { export_sketch_json, import_sketch_json } from '../src/generated/design-kernel/design_kernel.js'

const sketchtool = process.argv[2] || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const wasm = readFileSync(new URL('../src/generated/design-kernel/design_kernel_bg.wasm', import.meta.url))
await init({ module_or_path: wasm })
const version = execFileSync(sketchtool, ['--version'], { encoding: 'utf8' }).trim()
const evidenceDirectory = process.env.SKETCH_IMPORT_EVIDENCE_DIR
if (evidenceDirectory) mkdirSync(evidenceDirectory, { recursive: true })
const scratch = mkdtempSync(join(evidenceDirectory || process.env.FUTUREOX_TEST_RUN_DIR || tmpdir(), 'sketch-import-'))
const failures = []

function migrate(bytes, name) {
  const input = join(scratch, name + '-source.sketch'), output = join(scratch, name + '-native.sketch')
  writeFileSync(input, bytes)
  execFileSync(sketchtool, ['migrate', input, '--output=' + output], { timeout: 60_000 })
  const native = readFileSync(output)
  const sha = createHash('sha256').update(native).digest('hex')
  const pages = sketchPages(unzipSync(native), name + ' native resave sha256=' + sha)
  return { native, pages }
}

function checkEditedGuides() {
  const files = archiveEntries(join(officialReference, '123', 'groups'))
  const [page] = sketchPages(files)
  const frame = page.layers.find(layer => layer._class === 'artboard')
  assert.ok(frame)
  const ruler = (guides) => ({ _class: 'rulerData', base: 0, guides })
  page.horizontalRulerData = ruler([-16, 24.5])
  page.verticalRulerData = ruler([8])
  frame.horizontalRulerData = ruler([12, 48.5])
  frame.verticalRulerData = ruler([-3])
  files[`pages/${page.do_objectID}.json`] = strToU8(JSON.stringify(page))

  const { native } = migrate(zipSync(files), 'edited-guides-input')
  const { document } = JSON.parse(import_sketch_json(native))
  const pageGuides = document.pages[0].guides
  const frameGuides = document.nodes[frame.do_objectID].guides
  const positions = (entries) => entries.map(g => [g.axis, g.position])
  assert.deepEqual(positions(pageGuides), [['x', -16], ['x', 24.5], ['y', 8]])
  assert.deepEqual(positions(frameGuides), [['x', 12], ['x', 48.5], ['y', -3]])

  pageGuides[1].position = 30.25
  frameGuides.splice(0, 1)
  frameGuides.push({ id: 'new-guide', axis: 'y', position: 71 })
  const { pages: [saved] } = migrate(export_sketch_json(JSON.stringify(document)), 'edited-guides-output')
  const savedFrame = saved.layers.find(layer => layer.do_objectID === frame.do_objectID)
  assert.deepEqual([saved.horizontalRulerData.guides, saved.verticalRulerData.guides], [[-16, 30.25], [8]])
  assert.deepEqual([savedFrame.horizontalRulerData.guides, savedFrame.verticalRulerData.guides], [[48.5], [-3, 71]])
}

function checkImport(bytes, pages, name) {
  const { document } = JSON.parse(import_sketch_json(bytes))
  const ids = new Set(pages.map(page => page.do_objectID))
  const modeled = document.pages.filter(page => ids.has(page.id))
  assert.deepEqual(modeled.map(p => [p.id, p.name, p.children]),
    pages.map(p => [p.do_objectID, p.name, p.layers.map(layer => layer.do_objectID)]),
    name + ': page or root layer order changed')
}

try {
  let attempted = 0, directImports = 0, cases = 0, pageCount = 0, roots = 0
  for (const { version: archiveVersion, feature, directory } of officialSketchDirectories()) {
    const name = archiveVersion + '-' + feature
    attempted++
    const entries = archiveEntries(directory)
    const bytes = zipSync(entries)
    try {
      checkImport(bytes, sketchPages(entries, name), name)
      directImports++
    } catch (error) {
      failures.push({ name, stage: 'original import', message: error.message })
    }
    try {
      const { native, pages: source } = migrate(bytes, name)
      checkImport(native, source, name)
      cases++
      pageCount += source.length
      roots += source.reduce((sum, page) => sum + page.layers.length, 0)
    } catch (error) {
      failures.push({ name, stage: 'native resave and import', message: error.message })
    }
  }
  assert.equal(attempted, 74, 'complete pinned official reference corpus')
  let editedGuides = 'passed'
  try { checkEditedGuides() } catch (error) {
    editedGuides = 'failed'
    failures.push({ name: 'edited-guides', message: error.message })
  }
  console.log(JSON.stringify({ version, attempted, directImports, cases, pages: pageCount, rootLayers: roots, editedGuides, failures }))
  if (failures.length) process.exitCode = 1
} finally {
  if (!evidenceDirectory || !failures.length) rmSync(scratch, { recursive: true, force: true })
  else console.error('Native import evidence:', scratch)
}
