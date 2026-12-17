import { expect, test } from 'vitest'
import { filterUnifiedFontFamilies, normalizeFamilyKey, type UnifiedFontFamily } from './font-family-groups'

function family(familyName: string, aliases: string[] = [], style = 'Regular'): UnifiedFontFamily {
  return {
    key: normalizeFamilyKey(familyName),
    family: familyName,
    aliases,
    sources: { builtin: true, document: false, local: false },
    variable: false,
    samplePostscript: `${familyName.replace(/\s+/g, '')}-${style}`,
    styles: [{ key: style, label: style, weight: 400, italic: false, source: 'builtin', postscript: `${familyName.replace(/\s+/g, '')}-${style}` }],
  }
}

test('font filtering ranks exact key/alias hits, then prefix hits, then alphabetical order', () => {
  const families = [
    family('Zeta Sans'),
    family('Inter Tight'),
    family('Inter Sans', ['Inter', 'Interface']),
    family('Alpha Inter'),
    family('Inter'),
  ]
  const snapshot = families.map(item => item.key)
  expect(filterUnifiedFontFamilies(families, 'inter').map(item => item.family)).toEqual([
    'Inter', 'Inter Sans', 'Inter Tight', 'Alpha Inter',
  ])
  expect(filterUnifiedFontFamilies(families, 'interface').map(item => item.family)).toEqual(['Inter Sans'])
  expect(filterUnifiedFontFamilies(families, '  SANS ').map(item => item.family)).toEqual(['Inter Sans', 'Zeta Sans'])
  expect(filterUnifiedFontFamilies(families, 'zzz')).toEqual([])
  expect(filterUnifiedFontFamilies(families, '').map(item => item.family)).toEqual(families.map(item => item.family))
  // Input order and entries are never mutated by sorting.
  expect(families.map(item => item.key)).toEqual(snapshot)
})

test('font filtering keeps tab subset semantics and NFKC query normalization', () => {
  const builtin = family('Inter')
  const document = { ...family('Doc Sans'), sources: { builtin: false, document: true, local: false } }
  const local = { ...family('Local Sans'), sources: { builtin: false, document: false, local: true } }
  const families = [builtin, document, local]
  expect(filterUnifiedFontFamilies(families, '', 'builtin')).toEqual([builtin])
  expect(filterUnifiedFontFamilies(families, '', 'document')).toEqual([document])
  expect(filterUnifiedFontFamilies(families, '', 'local')).toEqual([local])
  expect(filterUnifiedFontFamilies(families, 'inter', 'document')).toEqual([])
  expect(filterUnifiedFontFamilies([family('Inter ¹')], 'inter 1').map(item => item.family)).toEqual(['Inter ¹'])
})
