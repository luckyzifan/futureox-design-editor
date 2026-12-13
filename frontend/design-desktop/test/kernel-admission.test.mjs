import assert from 'node:assert/strict'
import test from 'node:test'
import { formatForNativePath, pendingFileFormatForNativePath, sketchInspection } from '../src/kernel-admission.mjs'
import { BUILD_DIRECTORIES, BUILD_FILES } from '../scripts/build-inputs.mjs'

test('native file formats select adapters inside the shared design kernel', () => {
  assert.ok(BUILD_DIRECTORIES.includes('design-studio/crates/design-kernel/src'))
  assert.ok(BUILD_FILES.includes('design-studio/crates/design-kernel/Cargo.toml'))
  assert.ok(!BUILD_DIRECTORIES.some(value => /crates\/sketch-(kernel|render)/.test(value)))
  assert.equal(formatForNativePath('/tmp/design.fd'), 'fd')
  assert.equal(formatForNativePath('/tmp/design.FD'), 'fd')
  assert.equal(formatForNativePath('/tmp/design.SKETCH'), 'sketch')
  assert.equal(formatForNativePath('/tmp/design.FIG'), 'fig')
  assert.equal(formatForNativePath('/tmp/board.jam'), 'fig')
  assert.equal(formatForNativePath('/tmp/slides.DECK'), 'fig')
  for (const path of ['/tmp/design.forma', '/tmp/design.FORMA', '/tmp/design.json', '/tmp/a.sketch.fd.exe', '../a.sketch', '/tmp/\0a.sketch'])
    assert.throws(() => formatForNativePath(path))
})

test('#2825: pending native queue admits fd/sketch/fig/svg/svgz/pdf/json and rejects unsupported or unsafe paths', () => {
  for (const [filePath, expected] of [
    ['/tmp/design.fd', 'fd'],
    ['/tmp/design.SKETCH', 'sketch'],
    ['/tmp/design.fig', 'fig'],
    ['/tmp/board.jam', 'fig'],
    ['/tmp/slides.DECK', 'fig'],
    ['/tmp/icon.svg', 'svg'],
    ['/tmp/icon.SVGZ', 'svgz'],
    ['/tmp/page.pdf', 'pdf'],
    ['/tmp/ir.json', 'json'],
  ]) {
    assert.equal(pendingFileFormatForNativePath(filePath), expected)
  }
  for (const bad of ['/tmp/pic.avif', '/tmp/pic.bmp', '/tmp/design.forma', '/tmp/notes.txt', '../icon.svg', '/tmp/\0icon.svg']) {
    assert.throws(() => pendingFileFormatForNativePath(bad))
  }
})
test('inspection accepts only exact Sketch schema/owner and strips private backend payloads', () => {
  const result = { owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'owned', session_epoch: 4 }, pageCount: 1, layerCount: 3, editable: false, renderable: false, path: '/private/file', documentJson: 'private' }
  const accepted = sketchInspection(result, 'owned', 4, 'file.sketch')
  assert.equal(accepted.path, undefined); assert.equal(accepted.documentJson, undefined)
  for (const changed of [
    { owner: { ...result.owner, document_schema: 'sketch-native-v2' } },
    { owner: { ...result.owner, kernel_id: 'figma' } },
    { owner: { ...result.owner, document_id: 'foreign' } },
    { owner: { ...result.owner, session_epoch: 3 } },
    { editable: true }, { renderable: true }, { layerCount: 0 }, { pageCount: 101 },
  ]) assert.throws(() => sketchInspection({ ...result, ...changed }, 'owned', 4, 'file.sketch'))
})
