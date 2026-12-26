import assert from 'node:assert/strict'
import test from 'node:test'
import { parseHostDiskArguments, sampleHostDiskBudget, selectHostResourceLimits } from '../src/resource-budget.mjs'

const MiB = 1024 * 1024
const GiB = 1024 * MiB

test('host export and media limits derive from trusted memory and disk capacity', () => {
  const small = selectHostResourceLimits({ memoryBytes: 512 * MiB, diskAvailableBytes: 64 * GiB, diskTotalBytes: 128 * GiB })
  const large = selectHostResourceLimits({ memoryBytes: 4 * GiB, diskAvailableBytes: 1024 * GiB, diskTotalBytes: 2048 * GiB })
  assert.equal(small.maxExportFileBytes, 128 * MiB)
  assert.equal(small.maxArchiveExportFileBytes, 512 * MiB)
  assert.equal(large.maxArchiveExportFileBytes, 4 * GiB)
  assert.equal(small.maxRecentDocuments, 16)
  assert.equal(small.maxAssetZipEntries, 65_536)
  assert.equal(small.maxDocumentFontBytes, Math.floor(512 * MiB / 24))
  assert.equal(large.maxDocumentFontBytes, 128 * MiB)
  assert.equal(large.maxDocumentFontTotalBytes, 128 * MiB)
  for (const field of [
    'maxExportFileBytes', 'maxArchiveExportFileBytes', 'maxExportFolderFiles',
    'maxExportFolderTotalBytes', 'maxDragExportFiles', 'maxDragExportTotalBytes',
    'maxPdfBookBytes', 'maxAssetZipEntries', 'maxProductPdfBytes',
    'maxMotionBytes', 'maxMotionVideoBytes', 'maxRecentDocuments', 'maxFfmpegFrames',
    'maxFfmpegFrameBytes', 'maxFfmpegOutputBytes', 'maxPluginImageBytes', 'maxPluginZipBytes',
    'maxClipboardPacketBytes',
  ]) assert.ok(large[field] > small[field], field)
  // Matches the Rust animation_audio.rs 8 MiB base64 (6 MiB raw) asset limit.
  assert.equal(small.maxMotionAudioBytes, 6 * MiB)
  assert.equal(large.maxMotionAudioBytes, 6 * MiB)
  assert.equal(small.maxPdfBookFrames, 512)
  assert.equal(large.maxPdfBookFrames, 512)
  assert.equal(small.maxPdfSetFiles, 512)
  assert.equal(large.maxPdfSetFiles, 512)
  assert.equal(Object.isFrozen(large), true)
})

test('host resource selector fails closed on malformed inputs and caps extremes', () => {
  for (const memoryBytes of [undefined, 0, MiB - 1, 4 * GiB + 1, 1.5, '1024'])
    assert.throws(() => selectHostResourceLimits({ memoryBytes }), TypeError)
  for (const diskAvailableBytes of [0, -1, 1.5, '1024'])
    assert.throws(() => selectHostResourceLimits({ memoryBytes: 512 * MiB, diskAvailableBytes }), TypeError)
  assert.throws(() => selectHostResourceLimits({ memoryBytes: 512 * MiB, diskAvailableBytes: 2 * GiB, diskTotalBytes: GiB }), TypeError)
  const huge = selectHostResourceLimits({ memoryBytes: 4 * GiB, diskAvailableBytes: 1024 * 1024 * GiB, diskTotalBytes: 2048 * 1024 * GiB })
  assert.equal(huge.maxAssetZipEntries, 2_000_000)
  assert.equal(huge.maxExportFolderFiles, 100_000)
})

test('startup disk arguments distinguish a full volume from an invalid or missing pair', () => {
  assert.equal(parseHostDiskArguments(undefined, undefined), undefined)
  assert.deepEqual(parseHostDiskArguments('0', '4096'), { availableBytes: 0, totalBytes: 4096 })
  assert.deepEqual(parseHostDiskArguments('1024', '4096'), { availableBytes: 1024, totalBytes: 4096 })
  for (const pair of [
    ['1024', undefined], [undefined, '4096'], ['00', '4096'], ['0', '0'], ['-1', '4096'],
    ['4096', '1024'], ['1.5', '2'], [' 1024', '4096'], ['1024', '4096x'],
  ]) assert.throws(() => parseHostDiskArguments(...pair), TypeError)
})

test('local volume sampling reports usable capacity or fails closed', () => {
  const sample = sampleHostDiskBudget()
  if (sample !== undefined) {
    assert.ok(sample.availableBytes >= 0)
    assert.ok(sample.totalBytes >= sample.availableBytes)
  }
  assert.equal(sampleHostDiskBudget('\0invalid-path'), undefined)
})

test('host font and export byte allowances never exceed the enclosing quotas', () => {
  for (const memoryBytes of [512 * MiB, GiB, 4 * GiB]) {
    for (const diskAvailableBytes of [1, 0, MiB, 128 * GiB]) {
      const policy = selectHostResourceLimits({ memoryBytes, diskAvailableBytes, diskTotalBytes: 256 * GiB })
      assert.ok(policy.maxDocumentFontBytes <= policy.maxDocumentFontTotalBytes)
      for (const key of ['maxExportFileBytes', 'maxArchiveExportFileBytes', 'maxExportFolderTotalBytes',
        'maxProductHtmlZipBytes', 'maxMotionSvgBytes', 'maxFfmpegOutputBytes']) assert.ok(policy[key] <= diskAvailableBytes, key)
    }
  }
})
