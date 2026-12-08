import test from 'node:test'
import assert from 'node:assert/strict'
import { platformFontFallbackSpec } from '../src/font-fallbacks.mjs'

test('windows declares trusted font directories and family order', () => {
  const spec = JSON.parse(platformFontFallbackSpec({
    platform: 'win32',
    env: {
      WINDIR: 'C:\\Windows',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    },
  }))
  assert.deepEqual(spec.dirs, [
    'C:\\Windows\\Fonts',
    'C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows\\Fonts',
  ])
  assert.deepEqual(spec.families, [
    'Microsoft YaHei UI',
    'Microsoft JhengHei UI',
    'Yu Gothic UI',
    'Malgun Gothic',
    'Segoe UI Symbol',
    'Segoe UI Emoji',
    'Segoe UI',
  ])
})

test('non-windows and missing roots produce no host policy', () => {
  assert.equal(platformFontFallbackSpec({ platform: 'darwin', env: {} }), undefined)
  assert.equal(platformFontFallbackSpec({ platform: 'win32', env: {} }), undefined)
})