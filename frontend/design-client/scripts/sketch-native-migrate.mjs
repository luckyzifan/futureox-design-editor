import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { unzipSync } from 'fflate'
import { sketchPages } from './sketch-native-fixtures.mjs'

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function checkedPageIds(path, run) {
  run('/usr/bin/unzip', ['-tqq', path])
  const bytes = readFileSync(path)
  const identity = basename(path) + ' sha256=' + sha256Hex(bytes)
  const pages = sketchPages(unzipSync(bytes), identity)
  assert.ok(pages.length > 0 && pages.every(page => page._class === 'page' && page.do_objectID), path)
  const ids = pages.map(page => page.do_objectID)
  assert.equal(new Set(ids).size, ids.length, `Duplicate page reference in ${path}`)
  return ids
}

/**
 * Sketch 2025.1.3 (`MSJSONZippedArchiver` + `BCZipWriter`) encodes archive
 * references asynchronously on GCD queues while `BCZipWriter close:` only
 * waits on already-submitted ZIP entries (`archiveGroup`), not pending
 * `MSJSONZipArchiveReference` items. Under multi-core contention, `sketchtool
 * migrate` occasionally exits 0 after writing a CRC-valid ZIP containing
 * `meta.json`, `user.json`, and `pages/*.json` while omitting `document.json`.
 *
 * This helper ONLY classifies that exact oracle signature AFTER the Futureox-
 * written input archive has ALREADY passed `checkedPageIds(written)` AND
 * `sketchtool diff written written` without retry, and retries `sketchtool
 * migrate` on the byte-identical `written` file while recording full forensic
 * metadata in `anomalies`. Any persistent omission, non-zero exit, CRC failure,
 * or page mismatch still throws.
 */
export function isMigrateOracleMissingDocumentSignature(entries) {
  if (entries['document.json']) return false
  const names = Object.keys(entries)
  return Boolean(
    entries['meta.json'] &&
    entries['user.json'] &&
    names.some(name => name.startsWith('pages/') && name.endsWith('.json')),
  )
}

export function verifyNativeMigrate({
  written,
  expectedPageIds,
  name,
  scratch,
  tool,
  run,
  anomalies,
  preserveAnomalies = false,
  maxAttempts = 3,
}) {
  const writtenBytes = readFileSync(written)
  const writtenSha256 = sha256Hex(writtenBytes)
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    assert.equal(
      sha256Hex(readFileSync(written)),
      writtenSha256,
      `${name}: Futureox written archive changed between migrate attempts`,
    )
    const reopened = join(scratch, attempt === 1 ? `${name}-reopened.sketch` : `${name}-reopened-attempt-${attempt}.sketch`)
    run(tool, ['migrate', written, '--output=' + reopened])
    run('/usr/bin/unzip', ['-tqq', reopened])
    const reopenedBytes = readFileSync(reopened)
    const entries = unzipSync(reopenedBytes)
    if (isMigrateOracleMissingDocumentSignature(entries)) {
      const corruptedMigrateSha256 = sha256Hex(reopenedBytes)
      let preservedPath = null
      if (preserveAnomalies) {
        preservedPath = join(scratch, `${name}-oracle-missing-document-attempt-${attempt}.sketch`)
        copyFileSync(reopened, preservedPath)
      }
      const record = {
        name,
        attempt,
        writtenSha256,
        corruptedMigrateSha256,
        entryNames: Object.keys(entries).sort(),
        ...(preservedPath ? { preservedPath } : {}),
      }
      anomalies.push(record)
      if (attempt < maxAttempts) continue
      throw new Error(
        `${name}: sketchtool migrate omitted document.json across all ${maxAttempts} attempts (written sha256=${writtenSha256}, last migrated sha256=${corruptedMigrateSha256})`,
      )
    }
    const identity = basename(reopened) + ' sha256=' + sha256Hex(reopenedBytes)
    const pages = sketchPages(entries, identity)
    assert.ok(pages.length > 0 && pages.every(page => page._class === 'page' && page.do_objectID), reopened)
    const ids = pages.map(page => page.do_objectID)
    assert.equal(new Set(ids).size, ids.length, `Duplicate page reference in ${reopened}`)
    assert.deepEqual(ids, expectedPageIds, name + ': pages after native reopen')
    return { attempts: attempt }
  }
  throw new Error(`${name}: unreachable migrate verification loop`)
}
