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

test('emoji is preferred over symbol and script faces stay ahead of the UI face', () => {
  const { families } = JSON.parse(platformFontFallbackSpec({
    platform: 'win32',
    env: { WINDIR: 'C:\\Windows' },
  }))
  assert.ok(families.indexOf('Segoe UI Emoji') < families.indexOf('Segoe UI Symbol'))
  assert.ok(families.indexOf('Segoe UI Symbol') < families.indexOf('Segoe UI'))
  for (const family of ['Nirmala UI', 'Leelawadee UI', 'Myanmar Text', 'Khmer UI', 'Lao UI']) {
    assert.ok(families.includes(family), `${family} should be part of the trusted policy`)
    assert.ok(families.indexOf(family) < families.indexOf('Segoe UI Emoji'))
  }
  assert.equal(new Set(families).size, families.length)
})

test('non-windows and missing roots produce no host policy', () => {
  assert.equal(platformFontFallbackSpec({ platform: 'darwin', env: {} }), undefined)
  assert.equal(platformFontFallbackSpec({ platform: 'win32', env: {} }), undefined)
})