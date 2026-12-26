import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  WINDOWS_FAMILIES,
   parseWindowsRegistryQueryOutput,
  platformFontFallbackSpec,
  windowsFallbackFamiliesForText,
  windowsRegistryFontDirectories,
} from '../src/font-fallbacks.mjs'

test('windows declares trusted font directories and script-complete family order with Emoji ahead of Symbol', () => {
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
    'Segoe UI Historic',
    'Segoe UI Emoji',
    'Segoe UI Symbol',
    'Segoe UI',
    'Tahoma',
  ])
  assert.ok(
    WINDOWS_FAMILIES.indexOf('Segoe UI Emoji') < WINDOWS_FAMILIES.indexOf('Segoe UI Symbol'),
    'Segoe UI Emoji must rank ahead of Segoe UI Symbol',
  )
})

test('windows host policy leaves live registry discovery to the native font catalog', () => {
  const source = readFileSync(new URL('../src/font-fallbacks.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /execFileSync|readLiveWindowsRegistryFontValues|WINDOWS_FONTS_REG_KEYS/)
  assert.doesNotMatch(source, /reg\.exe/)

  const spec = JSON.parse(platformFontFallbackSpec({
    platform: 'win32',
    env: { WINDIR: 'C:\\Windows' },
  }))
  assert.deepEqual(spec.dirs, ['C:\\Windows\\Fonts'])

  // Explicit host data still flows through the bounded normalizer, and the
  // Rust catalog still receives/merges the live registry roots.
  const explicit = JSON.parse(platformFontFallbackSpec({
    platform: 'win32',
    env: { WINDIR: 'C:\\Windows' },
    registryValues: ['D:\\Fonts\\extra.ttf'],
    isDir: () => true,
  }))
  assert.deepEqual(explicit.dirs, ['C:\\Windows\\Fonts', 'D:\\Fonts'])
})

test('windows derives per-user font dir from USERPROFILE and merges deduplicated HKLM/HKCU registry dirs up to 8', () => {
  const regOutput = [
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
    '    Segoe UI (TrueType)    REG_SZ    segoeui.ttf',
    '    Studio Sans (OpenType)    REG_SZ    D:\\DesignFonts\\StudioSans.otf',
    '    Network Brand (TrueType)    REG_SZ    \\\\fileserver\\brand\\fonts\\Brand.ttf',
    '',
    'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
    '    User Font (TrueType)    REG_EXPAND_SZ    %LOCALAPPDATA%\\Microsoft\\Windows\\Fonts\\UserFont.ttf',
    '    Custom PerUser (TrueType)    REG_EXPAND_SZ    %USERPROFILE%\\CustomFonts\\MyFont.ttc',
    '    Duplicate Case (OpenType)    REG_SZ    d:\\designfonts\\Other.otf',
    '    Not A Font    REG_SZ    D:\\NotFonts\\readme.txt',
    '    Unknown Env    REG_EXPAND_SZ    %UNTRUSTED%\\Fonts\\bad.ttf',
    '    Extra1 (TrueType)    REG_SZ    E:\\Fonts1\\a.ttf',
    '    Extra2 (TrueType)    REG_SZ    E:\\Fonts2\\a.ttf',
    '    Extra3 (TrueType)    REG_SZ    E:\\Fonts3\\a.ttf',
    '    Extra4 (TrueType)    REG_SZ    E:\\Fonts4\\a.ttf',
    '    Extra5 (TrueType)    REG_SZ    E:\\Fonts5\\a.ttf',
  ].join('\r\n')
  const parsed = parseWindowsRegistryQueryOutput(regOutput)
  assert.equal(parsed.length, 13)

  const existing = new Set([
    'c:\\windows\\fonts',
    'c:\\users\\alice\\appdata\\local\\microsoft\\windows\\fonts',
    'd:\\designfonts',
    '\\\\fileserver\\brand\\fonts',
    'c:\\users\\alice\\customfonts',
    'e:\\fonts1',
    'e:\\fonts2',
    'e:\\fonts3',
    'e:\\fonts4',
    'e:\\fonts5',
  ])
  const spec = JSON.parse(platformFontFallbackSpec({
    platform: 'win32',
    env: {
      SystemRoot: 'C:\\Windows\\',
      USERPROFILE: 'C:\\Users\\Alice',
    },
    registryValues: parsed,
    isDir: dir => existing.has(dir.toLowerCase()),
  }))
  assert.equal(spec.dirs.length, 8, 'fallback dirs must cap at 8')
  assert.deepEqual(spec.dirs, [
    'C:\\Windows\\Fonts',
    'C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Windows\\Fonts',
    'D:\\DesignFonts',
    '\\\\fileserver\\brand\\fonts',
    'C:\\Users\\Alice\\CustomFonts',
    'E:\\Fonts1',
    'E:\\Fonts2',
    'E:\\Fonts3',
  ])

  assert.deepEqual(
    windowsRegistryFontDirectories({
      values: ['C:\\MissingDir\\a.ttf', 'bad\u0000font.ttf', 'C:\\bad.ttf', '\\\\server\\bad.ttf'],
      baseFontDir: 'C:\\Windows\\Fonts',
      windir: 'C:\\Windows',
      isDir: () => false,
    }),
    [],
  )
})

test('windows script-aware fallback prioritizes script-specific families', () => {
  assert.equal(windowsFallbackFamiliesForText('😀')[0], 'Segoe UI Emoji')
  assert.equal(windowsFallbackFamiliesForText('❤\uFE0F')[0], 'Segoe UI Emoji')
  assert.equal(windowsFallbackFamiliesForText('❤\uFE0E')[0], 'Segoe UI Symbol')
  assert.equal(windowsFallbackFamiliesForText('नमस्ते')[0], 'Nirmala UI')
  assert.equal(windowsFallbackFamiliesForText('สวัสดี')[0], 'Leelawadee UI')
  assert.equal(windowsFallbackFamiliesForText('ສະບາຍດີ').slice(0, 2).join(','), 'Leelawadee UI,Lao UI')
  assert.equal(windowsFallbackFamiliesForText('សួស្តី').slice(0, 2).join(','), 'Leelawadee UI,Khmer UI')
  assert.equal(windowsFallbackFamiliesForText('မင်္ဂလာပါ')[0], 'Myanmar Text')
  assert.equal(windowsFallbackFamiliesForText('ꦲꦤꦕꦫꦏ')[0], 'Javanese Text')
  assert.equal(windowsFallbackFamiliesForText('ሰላም')[0], 'Ebrima')
  assert.equal(windowsFallbackFamiliesForText('ᓀᐦᐃᔭᐍᐏᐣ')[0], 'Gadugi')
  assert.equal(windowsFallbackFamiliesForText('𐎠𐎡')[0], 'Segoe UI Historic')
  assert.deepEqual(windowsFallbackFamiliesForText('مرحبا').slice(0, 2), ['Segoe UI', 'Tahoma'])
  assert.deepEqual(windowsFallbackFamiliesForText('שלום').slice(0, 2), ['Segoe UI', 'Tahoma'])
  assert.equal(windowsFallbackFamiliesForText('안녕하세요')[0], 'Malgun Gothic')
  assert.equal(windowsFallbackFamiliesForText('こんにちは')[0], 'Yu Gothic UI')
  assert.equal(windowsFallbackFamiliesForText('你好')[0], 'Microsoft YaHei UI')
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

test('darwin declares macOS Arabic/symbol/script fallback policy and missing/non-rooted windows roots produce no host policy', () => {
  const mac = JSON.parse(platformFontFallbackSpec({ platform: 'darwin', env: {} }))
  assert.deepEqual(mac.dirs, [
    '/System/Library/Fonts',
    '/System/Library/Fonts/Supplemental',
    '/Library/Fonts',
  ])
  assert.ok(mac.families.includes('Geeza Pro'))
  assert.ok(mac.families.includes('Apple Symbols'))
  assert.equal(platformFontFallbackSpec({ platform: 'win32', env: {}, registryValues: [] }), undefined)
  assert.equal(
    platformFontFallbackSpec({ platform: 'win32', env: { WINDIR: 'relative\\Windows' }, registryValues: [] }),
    undefined,
  )
})

test('font directories reject parent traversal and malformed home paths', () => {
  const baseFontDir = 'C:\\Windows\\Fonts'
  assert.deepEqual(windowsRegistryFontDirectories({
    baseFontDir, isDir: () => true, values: ['..\\evil\\bad.ttf', 'C:/Fonts/../bad.ttf', 'ok.ttf'],
  }), [baseFontDir])
  for (const platform of ['darwin', 'linux']) {
    const clean = platformFontFallbackSpec({ platform, env: {} })
    for (const HOME of ['/unsafe\0home', '/unsafe\nhome']) {
      assert.equal(platformFontFallbackSpec({ platform, env: { HOME } }), clean)
    }
  }
})
