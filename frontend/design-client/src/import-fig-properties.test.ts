import { expect, test } from 'vitest'
import { figBlendMode, figExportSettings } from './import-fig-properties'

test('plus darker keeps its authored blend name', () => {
  expect(figBlendMode('PLUS_DARKER')).toBe('plus-darker')
  expect(figBlendMode('PLUS_LIGHTER')).toBe('plus-lighter')
  expect(figBlendMode('LINEAR_BURN')).toBe('linear-burn')
})

test('svg outline text and bicubic sampling stay an incomplete export preset', () => {
  const svg = figExportSettings([{
    imageType: 'SVG', suffix: '', constraint: { type: 'CONTENT_SCALE', value: 1 },
    svgOutlineText: true, svgIDMode: 'IF_NEEDED', svgDataName: false,
    svgForceStrokeMasks: false, svgAnimated: false, contentsOnly: true,
    useAbsoluteBounds: false, colorProfile: 'DOCUMENT', useBicubicSampler: true,
  }])
  expect(svg.settings).toEqual([{ id: 'fig-export-0', format: 'svg', scale: 1, suffix: '' }])
  expect(svg.incomplete).toBe(true)

  const png = figExportSettings([{
    imageType: 'PNG', constraint: { type: 'CONTENT_SCALE', value: 1 }, suffix: '',
    contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', useBicubicSampler: true,
  }])
  expect(png.settings).toEqual([{ id: 'fig-export-0', format: 'png', scale: 1, suffix: '' }])
  expect(png.incomplete).toBe(true)

  const plain = figExportSettings([{ imageType: 'PNG', suffix: '@2x', constraint: { type: 'CONTENT_SCALE', value: 2 } }])
  expect(plain.incomplete).toBe(false)
  expect(plain.settings[0]).toMatchObject({ format: 'png', scale: 2, suffix: '@2x' })

  const documentPng = figExportSettings([{
    imageType: 'PNG', constraint: { type: 'CONTENT_SCALE', value: 1 }, suffix: '',
    contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', useBicubicSampler: false,
  }])
  expect(documentPng.incomplete).toBe(false)
  const boxed = figExportSettings([{ imageType: 'PNG', useAbsoluteBounds: true }])
  expect(boxed.incomplete).toBe(false)
  expect(boxed.settings[0]?.includeBoundingBox).toBe(true)

  const absSizes = figExportSettings([
    { imageType: 'PNG', suffix: '_512w', constraint: { type: 'CONTENT_WIDTH', value: 512 } },
    { imageType: 'JPG', suffix: '_256h', constraint: { type: 'CONTENT_HEIGHT', value: 256 } },
  ], true)
  expect(absSizes.incomplete).toBe(false)
  expect(absSizes.settings).toEqual([
    { id: 'fig-export-0', format: 'png', scale: 0, suffix: '_512w' },
    { id: 'fig-export-1', format: 'jpeg', scale: 0, suffix: '_256h' },
  ])
  expect(absSizes.retainedFields).toEqual([
    { index: 0, fields: { absoluteSize: 512, visibleScaleType: 1 } },
    { index: 1, fields: { absoluteSize: 256, visibleScaleType: 2 } },
  ])

  const deadFormat = figExportSettings([{ imageType: 'WEBP', suffix: '', constraint: { type: 'CONTENT_SCALE', value: 1 } }], true)
  expect(deadFormat.settings).toEqual([])
  expect(deadFormat.incomplete).toBe(true)
})
