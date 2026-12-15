import assert from 'node:assert/strict'
import test from 'node:test'
import { designCopyDefaultName } from '../src/export-save.mjs'
import { desktopText } from '../src/native-locale.mjs'

test('#3410 designCopyDefaultName derives the export copy filename from the document name', () => {
  assert.equal(designCopyDefaultName({ documentName: '01有料素材' }), '01有料素材-copy.fd')
  assert.equal(designCopyDefaultName({ documentName: '01有料素材.fig' }), '01有料素材-copy.fd')
  assert.equal(designCopyDefaultName({ targetPath: '/home/box/01有料素材.fd' }), '01有料素材-copy.fd')
  assert.equal(designCopyDefaultName({ targetPath: '/home/box/01有料素材.fd', documentName: '其它名称' }), '01有料素材-copy.fd')
  assert.equal(designCopyDefaultName({ targetPath: '/home/box/01有料素材.fig', documentName: '01有料素材' }), '01有料素材-copy.fd')
  // Traversal-shaped names stay a single sanitized basename, never a path.
  assert.equal(designCopyDefaultName({ documentName: '../evil/name' }), 'evil name-copy.fd')
  assert.equal(designCopyDefaultName({ documentName: 'a\u0000b:c*d?e"f<g>h|i' }), 'a b c d e f g h i-copy.fd')
  assert.equal(designCopyDefaultName({ documentName: '  ' }), 'Untitled.fd')
  assert.equal(designCopyDefaultName({}), 'Untitled.fd')
})

test('#3412 & #3430 host dialog strings are localized for image and font pickers', () => {
  for (const locale of ['zh-CN', 'en']) {
    const text = desktopText[locale]
    for (const key of ['insertImagesTitle', 'insertImagesAction', 'importFontsTitle', 'importFontsAction', 'fontFilesFilter', 'imageFilesFilter']) {
      assert.equal(typeof text[key], 'string', `${locale}.${key}`)
      assert.ok(text[key].length > 0, `${locale}.${key}`)
    }
  }
  assert.equal(desktopText['zh-CN'].insertImagesTitle, '插入图片')
  assert.equal(desktopText['zh-CN'].insertImagesAction, '置入')
  assert.equal(desktopText['zh-CN'].importFontsTitle, '导入字体')
  assert.equal(desktopText['zh-CN'].importFontsAction, '导入')
  assert.equal(desktopText['zh-CN'].fontFilesFilter, '字体文件')
  assert.equal(desktopText.en.insertImagesTitle, 'Insert Images')
  assert.equal(desktopText.en.insertImagesAction, 'Place')
  assert.equal(desktopText.en.importFontsTitle, 'Import Fonts')
  assert.equal(desktopText.en.importFontsAction, 'Import')
  assert.equal(desktopText.en.fontFilesFilter, 'Font files')
})
