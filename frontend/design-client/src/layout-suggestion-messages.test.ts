import { test, expect } from 'vitest'
import { layoutSuggestionError } from './layout-suggestion-messages'

test('known 8 MiB layout preview error is localized in zh-CN without an English Error prefix', () => {
  expect(layoutSuggestionError('Error: Layout preview exceeds the 8 MiB fingerprint budget', 'zh-CN')).toBe('布局预览超出 8 MiB 指纹预算')
  expect(layoutSuggestionError('Layout preview exceeds the 8 MiB fingerprint budget', 'zh-CN')).toBe('布局预览超出 8 MiB 指纹预算')
})

test('known error keeps the original diagnostic string in English', () => {
  expect(layoutSuggestionError('Error: Layout preview exceeds the 8 MiB fingerprint budget', 'en'))
    .toBe('Error: Layout preview exceeds the 8 MiB fingerprint budget')
})

test('unknown diagnostics stay exact in both locales', () => {
  const diagnostics = [
    'Error: Unexpected layout diagnostic',
    'Error: Something exploded at 10:20',
    'Unexpected diagnostic without prefix',
    'constructor',
    '__proto__',
  ]
  for (const raw of diagnostics) {
    expect(layoutSuggestionError(raw, 'zh-CN')).toBe(raw)
    expect(layoutSuggestionError(raw, 'en')).toBe(raw)
  }
})
