// Run against a built client with desktop Sketch and Python/Pillow installed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import init, { export_sketch_json, import_sketch_json } from '../src/generated/design-kernel/design_kernel.js'
import { archiveEntries, officialSketchDirectories, sketchFixtures, sketchPages } from './sketch-native-fixtures.mjs'

const tool = process.argv[2] || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', timeout: 60_000 })
const sketchVersion = run(tool, ['--version']).trim()
const wasm = readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))
const wasmSha256 = createHash('sha256').update(wasm).digest('hex')
if (process.env.FUTUREOX_EXPECT_KERNEL_SHA256) assert.equal(wasmSha256, process.env.FUTUREOX_EXPECT_KERNEL_SHA256)
await init({ module_or_path: wasm })

const regressionBoards = [
  ['canvas-spatial-blur.sketch', 4],
  ['sketch-text-layout-flow.sketch', 8],
  ['sketch-text-layout-flow/foreign-consumer.sketch', 7],
  ['sketch-text-layout-flow/library-v1.sketch', 1],
  ['sketch-text-layout-flow/library-v2.sketch', 1],
]
// Passing an evidence directory keeps the inputs and native results of a failed run.
const evidenceDirectory = process.env.SKETCH_EXPORT_EVIDENCE_DIR
if (evidenceDirectory) mkdirSync(evidenceDirectory, { recursive: true })
const scratch = mkdtempSync(join(evidenceDirectory || process.env.FUTUREOX_TEST_RUN_DIR || tmpdir(), 'sketch-export-'))

function roundTrip(input, name) {
  const path = join(scratch, name + '.sketch')
  try {
    const { document } = JSON.parse(import_sketch_json(input))
    writeFileSync(path, export_sketch_json(JSON.stringify(document)))
  } catch (cause) {
    throw new Error(`Cannot round-trip ${name}`, { cause })
  }
  return path
}

function checkedPageIds(path) {
  run('/usr/bin/unzip', ['-tqq', path])
  const bytes = readFileSync(path)
  const identity = basename(path) + ' sha256=' + createHash('sha256').update(bytes).digest('hex')
  const pages = sketchPages(unzipSync(bytes), identity)
  assert.ok(pages.length > 0 && pages.every(page => page._class === 'page' && page.do_objectID), path)
  const ids = pages.map(page => page.do_objectID)
  assert.equal(new Set(ids).size, ids.length, `Duplicate page reference in ${path}`)
  return ids
}

let readableArchives = 0
function reopen(bytes, name) {
  const written = roundTrip(bytes, name)
  const ids = checkedPageIds(written)
  // Sketch diff must load the native document model. It exits with an error
  // on a valid ZIP without document.json, before its separate save path runs.
  const patch = JSON.parse(run(tool, ['diff', written, written]))
  assert.equal(patch._class, 'patch', name + ': native reader did not return a patch')
  assert.ok(Array.isArray(patch.operations), name)
  readableArchives++
  const reopened = join(scratch, name + '-reopened.sketch')
  run(tool, ['migrate', written, '--output=' + reopened])
  assert.deepEqual(checkedPageIds(reopened), ids, name + ': pages after native reopen')
}

function renderBoards(path, output) {
  mkdirSync(output)
  run(tool, ['export', 'artboards', path, '--output=' + output, '--formats=png', '--scales=1',
    '--include-symbols=YES', '--use-id-for-name=YES'])
  return readdirSync(output).filter(name => name.endsWith('.png')).sort()
}

const comparePixels = `
import sys
from pathlib import Path
from PIL import Image
reference, candidate = map(Path, sys.argv[1:])
for source in sorted(reference.glob('*.png')):
    with Image.open(source) as left, Image.open(candidate / source.name) as right:
        if left.size != right.size:
            raise ValueError(f'{candidate.name}/{source.name}: {left.size} != {right.size}')
        if left.convert('RGBA').tobytes() != right.convert('RGBA').tobytes():
            raise ValueError(f'{candidate.name}/{source.name}: decoded RGBA differs')
`

const failures = []
function checkFixture(name, check) {
  try {
    check()
    return true
  } catch (error) {
    const message = error.cause ? `${error.message}: ${error.cause.message ?? error.cause}` : error.message
    failures.push({ name, message })
    console.error(name, message)
    return false
  }
}

let passed = false
try {
  const versions = {}
  let reopenedArchives = 0
  for (const { version, feature, directory } of officialSketchDirectories()) {
    const name = version + '-' + feature
    versions[version] = (versions[version] || 0) + 1
    if (checkFixture(name, () => reopen(zipSync(archiveEntries(directory)), name))) reopenedArchives++
  }
  assert.deepEqual(versions, { 118: 14, 119: 14, 120: 14, 121: 16, 123: 16 })
  const library = join(sketchFixtures, 'sketch-official/file-format-series/color-library.sketch')
  if (checkFixture('color-library', () => reopen(readFileSync(library), 'color-library'))) reopenedArchives++

  const boards = {}
  for (const [fixture, expectedCount] of regressionBoards) {
    checkFixture(fixture, () => {
      const source = join(sketchFixtures, 'regression', fixture)
      const name = basename(fixture, '.sketch')
      const reference = join(scratch, name + '-source')
      const candidate = join(scratch, name + '-export')
      const inputIds = renderBoards(source, reference)
      const outputIds = renderBoards(roundTrip(readFileSync(source), name), candidate)
      assert.equal(inputIds.length, expectedCount, fixture + ': source board count')
      assert.deepEqual(outputIds, inputIds, fixture + ': native board IDs')
      run(process.env.PYTHON || 'python3', ['-c', comparePixels, reference, candidate])
      boards[name] = inputIds.length
    })
  }
  const pixelExactArtboards = Object.values(boards).reduce((sum, count) => sum + count, 0)
  console.log(JSON.stringify({ sketchVersion, wasmSha256, readableArchives, reopenedArchives, versions, boards, pixelExactArtboards, failures }))
  passed = failures.length === 0
  if (!passed) process.exitCode = 1
} finally {
  if (evidenceDirectory && !passed) console.error('Native export evidence:', scratch)
  else rmSync(scratch, { recursive: true, force: true })
}
