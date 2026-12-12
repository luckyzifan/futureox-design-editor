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
    'Nirmala UI',
    'Leelawadee UI',
    'Myanmar Text',
    'Khmer UI',
    'Lao UI',
    'Javanese Text',
    'Ebrima',
    'Gadugi',
    'Segoe UI Emoji',
    'Segoe UI Symbol',
    'Segoe UI',
  ])
})

test('linux declares trusted font directories and family order', () => {
  const withHome = JSON.parse(platformFontFallbackSpec({
    platform: 'linux',
    env: { HOME: '/home/tester/' },
  }))
  assert.deepEqual(withHome.dirs, [
    '/usr/share/fonts',
    '/usr/local/share/fonts',
    '/home/tester/.local/share/fonts',
  ])
  assert.deepEqual(withHome.families, [
    'Noto Sans CJK SC',
    'Noto Sans CJK TC',
    'Noto Sans CJK JP',
    'Noto Sans CJK KR',
    'Noto Color Emoji',
    'DejaVu Sans',
  ])

  const systemOnly = JSON.parse(platformFontFallbackSpec({
    platform: 'linux',
    env: {},
  }))
  assert.deepEqual(systemOnly.dirs, [
    '/usr/share/fonts',
    '/usr/local/share/fonts',
  ])
  assert.deepEqual(systemOnly.families, withHome.families)

  // Non-absolute HOME is ignored rather than emitting a relative directory.
  const relativeHome = JSON.parse(platformFontFallbackSpec({
    platform: 'linux',
    env: { HOME: 'relative/home' },
  }))
  assert.deepEqual(relativeHome.dirs, [
    '/usr/share/fonts',
    '/usr/local/share/fonts',
  ])
})

test('darwin and missing windows roots produce no host policy', () => {
  assert.equal(platformFontFallbackSpec({ platform: 'darwin', env: {} }), undefined)
  assert.equal(platformFontFallbackSpec({ platform: 'win32', env: {} }), undefined)
})