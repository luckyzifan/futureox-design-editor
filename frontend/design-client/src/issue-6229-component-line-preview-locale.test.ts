// Focused regression contracts for #6229: thin-line component previews and the
// seven English-locale presentation leaks. Pure model/catalog checks; no native
// Electron/GPU acceptance is claimed.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { componentPreviewShapes } from './component-chrome'
import { blank, node, paint } from './model'
import { translateProfessional } from './professional-dialog-messages'
import { translateProperty } from './property-interface-messages'

test('componentPreviewShapes keeps horizontal and vertical stroked lines without admitting zero-area shapes', () => {
  const doc = blank('Line preview')
  const comp = node('frame', 0, 0, 200, 120)
  comp.component = { variants: {}, properties: {} }
  comp.fills = [paint('#ffffff')]
  const horizontal = node('line', 10, 20, 100, 0)
  const vertical = node('line', 30, 10, 0, 100)
  const diagonal = node('line', 0, 0, 40, 40)
  const zeroLength = node('line', 0, 0, 0, 0)
  const zeroWidthRect = node('rectangle', 0, 0, 0, 20)
  zeroWidthRect.fills = [paint('#000000')]
  comp.children = [horizontal.id, vertical.id, diagonal.id, zeroLength.id, zeroWidthRect.id]
  doc.nodes = Object.fromEntries(
    [comp, horizontal, vertical, diagonal, zeroLength, zeroWidthRect].map(item => [item.id, item]),
  )
  doc.pages[0].children = [comp.id]

  const shapes = componentPreviewShapes(doc, comp.id)
  const paths = shapes.filter(shape => shape.kind === 'path')
  expect(paths).toHaveLength(3)
  expect(paths.some(shape =>
    shape.path === 'M0,0 L100,0' && shape.stroke === '#303344' && shape.strokeWidth === 2,
  )).toBe(true)
  expect(paths.some(shape =>
    shape.path === 'M0,0 L0,100' && shape.stroke === '#303344' && shape.strokeWidth === 2,
  )).toBe(true)
  expect(paths.some(shape => shape.path === 'M0,0 L0,0')).toBe(false)
  expect(shapes.filter(shape => shape.kind === 'rect')).toHaveLength(1)
})

test('all reported English locale leaks translate without Han characters', () => {
  const propertyKeys = [
    '更改文档色彩空间',
    '指定保留颜色数值，外观可能改变。转换会把未标记的 Hex 换算到新的色彩空间，以尽量保持外观。',
    '转换',
    '指定',
    '插入',
    '资源视图',
    '搜索组件',
    '搜索本地组件…',
    '文档已变化，请关闭后重新打开',
    '起始编号',
    '画框模板',
    '模板未创建',
  ]
  for (const key of propertyKeys) {
    for (const mode of ['figma', 'sketch'] as const) {
      const translated = translateProperty(key, 'en', mode)
      expect(translated, `${mode}: ${key}`).not.toBe(key)
      expect(translated, `${mode}: ${key}`).not.toMatch(/[\u3400-\u9fff]/)
    }
  }
  for (const key of ['只读模式下不可恢复历史版本', '取消页面固定，回到跟随当前页']) {
    const translated = translateProfessional(key, 'en')
    expect(translated, key).not.toBe(key)
    expect(translated, key).not.toMatch(/[\u3400-\u9fff]/)
  }

  const multiSource = readFileSync(new URL('./MultiSelectionInspector.tsx', import.meta.url), 'utf8')
  expect(multiSource).toContain('parseImportedFontFiles(list, request, locale)')
  expect(multiSource).not.toContain("parseImportedFontFiles(list, request, 'zh-CN')")
  const agentSource = readFileSync(new URL('./design-ai/DesignAgentPanel.tsx', import.meta.url), 'utf8')
  expect(agentSource).toContain("title={tr('取消页面固定，回到跟随当前页')}")
  expect(agentSource).not.toContain('title="取消页面固定，回到跟随当前页"')
})
