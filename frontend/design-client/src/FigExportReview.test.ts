import { expect, test } from 'vitest'
import { figExportReviewMessage } from './FigExportReview'

test('#3966 FigExportReview exposes dedicated zh/en messages for compound booleans and omitted Sketch instance tint', () => {
  const genericZh = figExportReviewMessage('__unknown_note__', false)
  const genericEn = figExportReviewMessage('__unknown_note__', true)
  for (const note of [
    'compound-nonzero-exported-as-union-in-fig',
    'compound-evenodd-exported-as-xor-in-fig',
    'sketch-instance-tint-omitted-in-fig',
  ]) {
    const zh = figExportReviewMessage(note, false)
    const en = figExportReviewMessage(note, true)
    expect(zh).not.toBe(genericZh)
    expect(en).not.toBe(genericEn)
    expect(zh.length).toBeGreaterThan(8)
    expect(en.length).toBeGreaterThan(8)
  }
})
