import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  normalizeSingleExportChoice,
  publishSingleExportFile,
  sanitizeDefaultExportName,
} from '../src/export-save.mjs'
import { resolveSaveTargetFilename } from '../src/linux-file-dialog.mjs'

test('#5201 Linux save target keeps one format-aware SVG/SVGZ extension', () => {
  assert.equal(resolveSaveTargetFilename('run1428-figma-cover.svg', ['svg']), 'run1428-figma-cover.svg')
  assert.equal(resolveSaveTargetFilename('run1428-figma-cover.SVG', ['svg']), 'run1428-figma-cover.SVG')
  assert.equal(resolveSaveTargetFilename('run1428-figma-cover.svg.svg', ['svg']), 'run1428-figma-cover.svg')
  assert.equal(resolveSaveTargetFilename('run1428-figma-cover.svg', ['svgz']), 'run1428-figma-cover.svgz')
  assert.equal(resolveSaveTargetFilename('run1428-figma-cover.svgz', ['svg']), 'run1428-figma-cover.svg')
  assert.equal(resolveSaveTargetFilename('run1428-figma-cover.svgz', ['svgz']), 'run1428-figma-cover.svgz')
  assert.equal(resolveSaveTargetFilename('v1.2.run1428-cover.SVGZ', ['svgz']), 'v1.2.run1428-cover.SVGZ')
  assert.equal(resolveSaveTargetFilename('v1.2.run1428-cover.svgz.svgz', ['svgz']), 'v1.2.run1428-cover.svgz')
  assert.equal(resolveSaveTargetFilename('archive.svgz.backup', ['svg']), 'archive.svgz.backup.svg')
  assert.equal(resolveSaveTargetFilename('run1428-figma-cover', ['svg']), 'run1428-figma-cover.svg')
})

test('#5201 host default and chosen SVG names avoid duplicates and report the on-disk basename', async () => {
  assert.deepEqual(sanitizeDefaultExportName('run1428-figma-cover.svg.svg'), {
    name: 'run1428-figma-cover.svg', ext: 'svg',
  })
  assert.deepEqual(sanitizeDefaultExportName('v1.2.run1428-cover.SVGZ.SVGZ'), {
    name: 'v1.2.run1428-cover.SVGZ', ext: 'svgz',
  })

  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-svg-name-5201-')))
  try {
    const duplicate = normalizeSingleExportChoice(
      path.join(dir, 'run1428-figma-cover.svg.svg'),
      new Set(['svg']),
      'svg',
    )
    assert.equal(duplicate.basename, 'run1428-figma-cover.svg')
    assert.equal(duplicate.ext, 'svg')
    assert.equal(duplicate.appended, false)
    const duplicateBytes = new TextEncoder().encode('<svg id="duplicate"/>')
    const writtenDuplicate = await publishSingleExportFile(duplicate, duplicateBytes)
    assert.equal(path.basename(writtenDuplicate), duplicate.basename)
    assert.deepEqual(new Uint8Array(await readFile(writtenDuplicate)), duplicateBytes)

    const formatAware = normalizeSingleExportChoice(
      path.join(dir, 'run1428-sketch-cover.SVG'),
      new Set(['svgz']),
      'svgz',
    )
    assert.equal(formatAware.basename, 'run1428-sketch-cover.svgz')
    assert.equal(formatAware.ext, 'svgz')
    const formatBytes = new TextEncoder().encode('<svg id="gzip"/>')
    const writtenFormat = await publishSingleExportFile(formatAware, formatBytes)
    assert.equal(path.basename(writtenFormat), formatAware.basename)
    assert.deepEqual(new Uint8Array(await readFile(writtenFormat)), formatBytes)

    const multiDot = normalizeSingleExportChoice(
      path.join(dir, 'v1.2.cover.SVGZ'),
      new Set(['svgz']),
      'svgz',
    )
    assert.equal(multiDot.basename, 'v1.2.cover.SVGZ')
    assert.equal(multiDot.ext, 'svgz')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
