import { expect, test } from 'vitest'
import { fileMenuText } from './file-menu-messages'
import { presentChrome } from './english-chrome'

test('#4404 file menu describes the saved CPU PNG software-raster profile truthfully', () => {
  const zh = fileMenuText['zh-CN']
  const en = fileMenuText.en
  expect(zh.figmaExportQuality).toBe('Figma 软件光栅')
  expect(en.figmaExportQuality).toBe('Figma software raster')
  for (const label of [zh.figmaExportQuality, en.figmaExportQuality]) {
    expect(label).not.toContain('导出兼容')
    expect(label).not.toMatch(/export[- ]compatib/i)
  }
  expect(zh.figmaQualityTitle).toContain('CPU PNG 软件光栅')
  expect(zh.figmaQualityTitle).toContain('随文件保存')
  expect(zh.figmaQualityTitle).toContain('.fig')
  expect(zh.figmaQualityTitle).toContain('不是')
  expect(en.figmaQualityTitle).toContain('CPU PNG software-raster')
  expect(en.figmaQualityTitle).toContain('Saved with the file')
  expect(en.figmaQualityTitle).toContain('.fig')
  expect(en.figmaQualityTitle).toContain('not a .fig export compatibility switch')
  expect(presentChrome('Figma 软件光栅渲染', 'en')).toBe('Figma software raster rendering')
})
