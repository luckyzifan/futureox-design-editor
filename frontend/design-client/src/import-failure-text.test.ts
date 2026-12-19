import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { importFailureKind, importFailureText } from './import-failure-text'
import { blank, validateDocument } from './model'

const damaged = [
  'Sketch archive: Archive("invalid Zip archive: Could not find central directory end")',
  'Sketch archive: Invalid("truncated central directory")',
  'Sketch archive: Invalid("truncated central entry")',
  'Sketch archive: Unsupported("non-ZIP32 or unsupported central directory trailer")',
  'Sketch archive: Ambiguous("duplicate central directory identity")',
]
const unsupported = [
  'Sketch archive: Unsupported("ZIP64 Sketch archives are not supported (ZIP32 required)")',
  'Sketch archive: Unsupported("legacy SQLite Sketch archives are disabled in this kernel build")',
  'Sketch archive: Unsupported("Sketch page transforms are not supported")',
  'Sketch archive: Archive("unsupported compression method 99")',
]

test('the real truncated .sketch error is classified without exposing its internals', () => {
  const bytes = export_sketch_json(JSON.stringify(blank('Broken')))
  let message = ''
  try {
    import_sketch_json(bytes.slice(0, 92))
  } catch (error) {
    message = error instanceof Error ? error.message : String(error)
  }
  expect(message).not.toBe('')
  const error = new Error(message)
  expect(importFailureKind(error)).toBe('sketch-archive-damaged')
  const text = importFailureText(error, 'zh-CN', false)!
  expect(text).toContain('不完整或已损坏')
  expect(text).not.toContain('Sketch archive')

  // Atomic rejection leaves the same bytes reusable: a valid retry succeeds.
  const retried = parseDocumentJson(import_sketch_json(bytes)).document
  expect(() => validateDocument(retried)).not.toThrow()
  expect(retried.pages.length).toBeGreaterThan(0)
})

test.each(damaged)('truncated archive errors classify as damaged: %s', message => {
  expect(importFailureKind(Error(message))).toBe('sketch-archive-damaged')
})

test.each(unsupported)('unsupported archive errors stay separate from corruption: %s', message => {
  expect(importFailureKind(new Error(message))).toBe('sketch-archive-unsupported')
})

test.each([
  'Sketch archive: Limit("archive input")',
  'Sketch archive: Missing("missing external library symbol")',
  'Could not find central directory end',
  'private arbitrary message',
  '',
])('other errors are not reworded: %s', message => {
  expect(importFailureKind(Error(message))).toBeUndefined()
  expect(importFailureText(Error(message), 'zh-CN', false)).toBeUndefined()
})

test.each(['zh-CN', 'en'] as const)('classified failures provide home and retained-canvas guidance in %s', locale => {
  const error = Error(damaged[0])
  const home = importFailureText(error, locale, false)!
  const canvas = importFailureText(error, locale, true)!
  expect(home.length).toBeGreaterThan(20)
  expect(canvas).toContain(locale === 'en' ? 'edits are retained' : '编辑已保留')
  for (const forbidden of ['Sketch archive', 'Archive(', 'Invalid', 'Unsupported', 'central directory', 'EOCD'])
    expect(home).not.toContain(forbidden)
  if (locale === 'zh-CN') {
    expect(home).toContain('不完整或已损坏')
    expect(home).toContain('重新下载')
  } else {
    expect(home).toContain('incomplete or damaged')
    expect(home).toContain('Download it again')
  }
})

test('unsupported archives give format guidance instead of corruption wording', () => {
  const error = Error(unsupported[0])
  expect(importFailureText(error, 'zh-CN', false)).toContain('更新的格式')
  expect(importFailureText(error, 'en', false)).toContain('newer format')
  expect(importFailureText(error, 'zh-CN', true)).toContain('编辑已保留')
})

test('legacy SQLite admission limits get localized bounded guidance without internals', () => {
  const error = Error('unsupported lossless conversion: Sketch archive: Limit("legacy SQLite archive")')
  expect(importFailureKind(error)).toBe('sketch-archive-legacy-limit')
  for (const locale of ['zh-CN', 'en'] as const) {
    const home = importFailureText(error, locale, false)!
    const canvas = importFailureText(error, locale, true)!
    expect(home.length).toBeGreaterThan(20)
    expect(canvas).toContain(locale === 'en' ? 'edits are retained' : '编辑已保留')
    for (const forbidden of ['Sketch archive', 'legacy SQLite', 'Limit(', 'unsupported lossless'])
      expect(home).not.toContain(forbidden)
  }
  expect(importFailureKind(new Error('Sketch archive: Limit("legacy SQLite archive") private payload'))).toBeUndefined()
})
