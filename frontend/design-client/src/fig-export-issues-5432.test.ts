import { expect, test } from 'vitest'
import { figExportReviewMessage } from './FigExportReview'

test('#5432 FigExportReview explains FIG fidelity losses for glass, texture, extended collections and animations', () => {
  const genericZh = figExportReviewMessage('__unknown_note__', false)
  const genericEn = figExportReviewMessage('__unknown_note__', true)
  for (const note of [
    'glass-material-not-expressible-in-fig',
    'glass-tint-not-expressible-in-fig',
    'color-controls-not-expressible-in-fig',
    'texture-noise-not-expressible-in-fig',
    'extended-variable-collection-not-expressible-in-fig',
    'variable-collection-overrides-not-expressible-in-fig',
    'document-animation-tracks-not-expressible-in-fig',
  ]) {
    const zh = figExportReviewMessage(note, false)
    const en = figExportReviewMessage(note, true)
    expect(zh).not.toBe(genericZh)
    expect(en).not.toBe(genericEn)
    expect(zh.length).toBeGreaterThan(8)
    expect(en.length).toBeGreaterThan(8)
  }
})
