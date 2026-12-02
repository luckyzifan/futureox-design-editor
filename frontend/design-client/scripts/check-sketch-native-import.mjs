// Compare the production importer with documents read and saved by the installed Sketch.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import init, { export_sketch_json, import_sketch_json } from '../src/generated/design-kernel/design_kernel.js'

const sketchtool = process.argv[2] || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const reference = fileURLToPath(new URL('../../../testing/fixtures/sketch-official/reference-files/files/', import.meta.url))
const wasm = readFileSync(new URL('../src/generated/design-kernel/design_kernel_bg.wasm', import.meta.url))
await init({ module_or_path: wasm })
const version = execFileSync(sketchtool, ['--version'], { encoding: 'utf8' }).trim()
const scratch = mkdtempSync(join(process.env.FUTUREOX_TEST_RUN_DIR || tmpdir(), 'sketch-import-'))
const path = join(scratch, 'working.sketch')

function archive(directory) {
  const files = {}
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const absolute = join(entry.parentPath, entry.name)
    files[relative(directory, absolute)] = readFileSync(absolute)
  }
  return files
}

function pages(files) {
  const document = JSON.parse(strFromU8(files['document.json']))
  return document.pages.map(({ _ref }) => JSON.parse(strFromU8(files[`${_ref}.json`])))
}

function migrate(bytes) {
  writeFileSync(path, bytes)
  execFileSync(sketchtool, ['migrate', path], { timeout: 60_000 })
  return readFileSync(path)
}

function checkEditedGuides() {
  const files = archive(join(reference, '123', 'groups'))
  const [page] = pages(files)
  const frame = page.layers.find(layer => layer._class === 'artboard')
  assert.ok(frame)
  const ruler = (guides) => ({ _class: 'rulerData', base: 0, guides })
  page.horizontalRulerData = ruler([-16, 24.5])
  page.verticalRulerData = ruler([8])
  frame.horizontalRulerData = ruler([12, 48.5])
  frame.verticalRulerData = ruler([-3])
  files[`pages/${page.do_objectID}.json`] = strToU8(JSON.stringify(page))

  const native = migrate(zipSync(files))
  const { document } = JSON.parse(import_sketch_json(native))
  const pageGuides = document.pages[0].guides
  const frameGuides = document.nodes[frame.do_objectID].guides
  const positions = (entries) => entries.map(g => [g.axis, g.position])
  assert.deepEqual(positions(pageGuides), [['x', -16], ['x', 24.5], ['y', 8]])
  assert.deepEqual(positions(frameGuides), [['x', 12], ['x', 48.5], ['y', -3]])

  pageGuides[1].position = 30.25
  frameGuides.splice(0, 1)
  frameGuides.push({ id: 'new-guide', axis: 'y', position: 71 })
  const [saved] = pages(unzipSync(migrate(export_sketch_json(JSON.stringify(document)))))
  const savedFrame = saved.layers.find(layer => layer.do_objectID === frame.do_objectID)
  assert.deepEqual([saved.horizontalRulerData.guides, saved.verticalRulerData.guides], [[-16, 30.25], [8]])
  assert.deepEqual([savedFrame.horizontalRulerData.guides, savedFrame.verticalRulerData.guides], [[48.5], [-3, 71]])
}

try {
  let cases = 0, pageCount = 0, roots = 0
  for (const archiveVersion of readdirSync(reference).sort()) {
    const dir = join(reference, archiveVersion)
    for (const feature of readdirSync(dir).sort()) {
      const native = migrate(zipSync(archive(join(dir, feature))))
      const source = pages(unzipSync(native))
      const { document } = JSON.parse(import_sketch_json(native))
      const ids = new Set(source.map(page => page.do_objectID))
      const modeled = document.pages.filter(page => ids.has(page.id))
      assert.deepEqual(modeled.map(p => [p.id, p.name, p.children]),
        source.map(p => [p.do_objectID, p.name, p.layers.map(layer => layer.do_objectID)]),
        `${archiveVersion}/${feature}: page or root layer order changed`)
      cases++
      pageCount += source.length
      roots += source.reduce((sum, page) => sum + page.layers.length, 0)
    }
  }
  assert.equal(cases, 74, 'complete pinned official reference corpus')
  checkEditedGuides()
  console.log(JSON.stringify({ version, cases, pages: pageCount, rootLayers: roots, editedGuides: 'passed' }))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
