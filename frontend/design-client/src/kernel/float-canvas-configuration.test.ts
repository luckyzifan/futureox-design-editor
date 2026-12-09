import { expect, test } from 'vitest'
import {
  FloatDisplayError,
  floatCanvasConfigurationMismatch,
  floatCanvasExpectation,
  floatDisplayFailureReason,
} from './float-canvas-configuration'

const sdr = floatCanvasExpectation('srgb', 'standard')
const hdr = floatCanvasExpectation('display-p3', 'extended')

test('a retained canvas configuration must match format, color space, alpha mode and tone mapping', () => {
  expect(floatCanvasConfigurationMismatch(undefined, sdr)).toBe('configuration-missing')
  expect(floatCanvasConfigurationMismatch(null, sdr)).toBe('configuration-missing')
  expect(floatCanvasConfigurationMismatch({}, sdr)).toBe('format')
  expect(floatCanvasConfigurationMismatch({ format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'premultiplied' }, sdr))
    .toBe('format')
  expect(floatCanvasConfigurationMismatch({ format: 'rgba16float', colorSpace: 'display-p3', alphaMode: 'premultiplied' }, sdr))
    .toBe('color-space')
  expect(floatCanvasConfigurationMismatch({ format: 'rgba16float', colorSpace: 'srgb', alphaMode: 'opaque' }, sdr))
    .toBe('alpha-mode')
  expect(floatCanvasConfigurationMismatch(
    { format: 'rgba16float', colorSpace: 'display-p3', alphaMode: 'premultiplied', toneMapping: { mode: 'standard' } },
    hdr,
  )).toBe('tone-mapping')
})

test('a missing tone mapping means the WebGPU default standard mode', () => {
  const standard = { format: 'rgba16float', colorSpace: 'srgb', alphaMode: 'premultiplied' }
  expect(floatCanvasConfigurationMismatch(standard, sdr)).toBeUndefined()
  expect(floatCanvasConfigurationMismatch({ ...standard, toneMapping: null }, sdr)).toBeUndefined()
  expect(floatCanvasConfigurationMismatch({ ...standard, toneMapping: {} }, sdr)).toBeUndefined()
  expect(floatCanvasConfigurationMismatch({ ...standard, toneMapping: { mode: 'extended' } }, sdr)).toBe('tone-mapping')
})

test('the exact requested configuration is accepted', () => {
  expect(floatCanvasConfigurationMismatch(
    { format: 'rgba16float', colorSpace: 'display-p3', alphaMode: 'premultiplied', toneMapping: { mode: 'extended' } },
    hdr,
  )).toBeUndefined()
  expect(floatCanvasConfigurationMismatch(
    { format: 'rgba16float', colorSpace: 'srgb', alphaMode: 'premultiplied', toneMapping: { mode: 'standard' }, usage: 7 },
    sdr,
  )).toBeUndefined()
})

test('the SDR fallback reason carries only the presenter code, never document text', () => {
  expect(floatDisplayFailureReason(new FloatDisplayError('浏览器未接受浮点显示配置（tone-mapping）', 'tone-mapping')))
    .toBe('float-display:tone-mapping')
  // Plain errors and hostile codes degrade to a generic, bounded reason.
  expect(floatDisplayFailureReason(new Error('doc /Users/secret/file.fig would leak'))).toBe('float-display:unavailable')
  expect(floatDisplayFailureReason({ code: 'Not A Code' })).toBe('float-display:unavailable')
  expect(floatDisplayFailureReason({ code: 'x'.repeat(40) })).toBe('float-display:unavailable')
  expect(floatDisplayFailureReason(null)).toBe('float-display:unavailable')
})