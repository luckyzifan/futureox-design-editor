import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import {
  checkedPageIds,
  isMigrateOracleMissingDocumentSignature,
  sha256Hex,
  verifyNativeMigrate,
} from './sketch-native-migrate.mjs'

function makeSketchArchive({ includeDocument = true, pageId = '11111111-1111-1111-1111-111111111111' } = {}) {
  const entries = {
    'meta.json': strToU8(JSON.stringify({ commit: 'test', version: 162 })),
    'user.json': strToU8('{}'),
    [`pages/${pageId}.json`]: strToU8(JSON.stringify({ _class: 'page', do_objectID: pageId, name: 'Page 1', layers: [] })),
  }
  if (includeDocument) {
    entries['document.json'] = strToU8(
      JSON.stringify({
        _class: 'document',
        do_objectID: '22222222-2222-2222-2222-222222222222',
        pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: `pages/${pageId}` }],
      }),
    )
  }
  return zipSync(entries)
}

test('Issue #1657: checkedPageIds rejects Futureox writer missing document.json immediately without retry', () => {
  const scratch = mkdtempSync(join(process.env.FUTUREOX_TEST_RUN_DIR || tmpdir(), 'sketch-migrate-test-'))
  try {
    const invalidWritten = join(scratch, 'missing-doc.sketch')
    writeFileSync(invalidWritten, makeSketchArchive({ includeDocument: false }))
    assert.throws(
      () => checkedPageIds(invalidWritten, () => ''),
      /missing document\.json/,
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('Issue #1657: verifyNativeMigrate records transient MSJSONZippedArchiver missing-document.json anomaly and retries exact same input archive', () => {
  const scratch = mkdtempSync(join(process.env.FUTUREOX_TEST_RUN_DIR || tmpdir(), 'sketch-migrate-test-'))
  try {
    const pageId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const writtenBytes = makeSketchArchive({ includeDocument: true, pageId })
    const written = join(scratch, '120-text.sketch')
    writeFileSync(written, writtenBytes)
    const anomalies = []
    let migrateCalls = 0
    const seenInputShas = []

    const result = verifyNativeMigrate({
      written,
      expectedPageIds: [pageId],
      name: '120-text',
      scratch,
      tool: '/mock/sketchtool',
      preserveAnomalies: true,
      anomalies,
      run(cmd, args) {
        if (cmd === '/usr/bin/unzip') return ''
        assert.equal(cmd, '/mock/sketchtool')
        assert.equal(args[0], 'migrate')
        assert.equal(args[1], written)
        seenInputShas.push(sha256Hex(writtenBytes))
        const outPath = args[2].slice('--output='.length)
        migrateCalls++
        // First pass simulates MSJSONZippedArchiver closing ZIP before document.json is drained; second pass succeeds.
        writeFileSync(outPath, makeSketchArchive({ includeDocument: migrateCalls > 1, pageId }))
        return ''
      },
    })

    assert.equal(result.attempts, 2)
    assert.equal(migrateCalls, 2)
    assert.equal(anomalies.length, 1)
    assert.equal(anomalies[0].name, '120-text')
    assert.equal(anomalies[0].attempt, 1)
    assert.equal(anomalies[0].writtenSha256, sha256Hex(writtenBytes))
    assert.deepEqual(anomalies[0].entryNames, ['meta.json', `pages/${pageId}.json`, 'user.json'])
    assert.ok(anomalies[0].preservedPath && existsSync(anomalies[0].preservedPath))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('Issue #1657: verifyNativeMigrate fails when missing document.json persists across retries or lacks valid oracle signature', () => {
  const scratch = mkdtempSync(join(process.env.FUTUREOX_TEST_RUN_DIR || tmpdir(), 'sketch-migrate-test-'))
  try {
    const pageId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const written = join(scratch, 'persistent.sketch')
    writeFileSync(written, makeSketchArchive({ includeDocument: true, pageId }))
    const anomalies = []

    assert.throws(
      () =>
        verifyNativeMigrate({
          written,
          expectedPageIds: [pageId],
          name: 'persistent',
          scratch,
          tool: '/mock/sketchtool',
          anomalies,
          maxAttempts: 3,
          run(cmd, args) {
            if (cmd === '/usr/bin/unzip') return ''
            const outPath = args[2].slice('--output='.length)
            writeFileSync(outPath, makeSketchArchive({ includeDocument: false, pageId }))
            return ''
          },
        }),
      /omitted document\.json across all 3 attempts/,
    )
    assert.equal(anomalies.length, 3)
    assert.equal(isMigrateOracleMissingDocumentSignature({ 'meta.json': new Uint8Array(2) }), false)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
