import { expect, test } from 'vitest'
import { figExportReviewMessage } from './FigExportReview'

test('#4404 FigExportReview explains clipped groups that FIG cannot express', () => {
  const genericZh = figExportReviewMessage('__unknown_note__', false)
  const genericEn = figExportReviewMessage('__unknown_note__', true)
  const zh = figExportReviewMessage('group-clip-not-expressible-in-fig', false)
  const en = figExportReviewMessage('group-clip-not-expressible-in-fig', true)
  expect(zh).not.toBe(genericZh)
  expect(en).not.toBe(genericEn)
  expect(zh).toContain('裁剪')
  expect(en).toContain('clipp')
})

test.each([
  'discarded-text-path',
  'discarded-vector-brush',
  'discarded-repeat',
  'discarded-slot-content',
  'discarded-connector',
  'discarded-whiteboard',
  'discarded-overlay-settings',
  'discarded-overlay-position',
  'discarded-prototype-action',
  'discarded-prototype-easing',
  'discarded-unsupported-feature',
])('#4404 FigExportReview provides conservative localized copy for %s', note => {
  const genericZh = figExportReviewMessage('__unknown_note__', false)
  const genericEn = figExportReviewMessage('__unknown_note__', true)
  const zh = figExportReviewMessage(note, false)
  const en = figExportReviewMessage(note, true)
  expect(zh).not.toBe(genericZh)
  expect(en).not.toBe(genericEn)
  expect(zh.length).toBeGreaterThan(8)
  expect(en.length).toBeGreaterThan(8)
  expect(zh).toMatch(/兼容副本/)
  expect(en).toMatch(/copy/i)
})

test.each([
  'mixed-boolean-operands-nested-in-fig',
  'boolean-operand-none-exported-as-compound-in-fig',
  'boolean-operand-override-not-expressible-in-fig',
])('#7350 FigExportReview provides dedicated zh/en copy for %s', note => {
  const genericZh = figExportReviewMessage('__unknown_note__', false)
  const genericEn = figExportReviewMessage('__unknown_note__', true)
  const zh = figExportReviewMessage(note, false)
  const en = figExportReviewMessage(note, true)
  expect(zh).not.toBe(genericZh)
  expect(en).not.toBe(genericEn)
  expect(zh.length).toBeGreaterThan(12)
  expect(en.length).toBeGreaterThan(12)
})
