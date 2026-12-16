import { expect, test } from 'vitest'
import { canvasCommandLabel, canvasPhrase } from './canvas-interface-messages'
import { translateAgent } from './design-ai/agent-english'
import { translateProfessional } from './professional-dialog-messages'
import { propertyEnglish, translateProperty } from './property-interface-messages'

test('property lookup preserves overlay, base catalog and fallback behavior', () => {
  const figmaOverlay: Record<string, string> = { '移除全部描边': 'Remove all strokes', '粗细': 'Stroke weight', '平头': 'None' }
  for (const source of Object.keys(propertyEnglish)) {
    expect(translateProperty(source, 'en', 'figma')).toBe(figmaOverlay[source] ?? propertyEnglish[source])
  }
  expect(translateProperty('描边', 'en', 'figma')).toBe('Stroke')
  expect(translateProperty('描边', 'en', 'sketch')).toBe('Border')
  expect(translateProperty('移除全部描边', 'en', 'figma')).toBe('Remove all strokes')
  expect(translateProperty('移除全部描边', 'en', 'sketch')).toBe('Remove all borders')
  expect(translateProperty('未收录的作者图层名称', 'en', 'figma')).toBe('未收录的作者图层名称')
  expect(translateProperty('填充', 'zh-CN', 'figma')).toBe('填充')
  // Prototype keys must never resolve through the lookup table.
  for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    expect(translateProperty(key, 'en', 'figma')).toBe(key)
    expect(translateProfessional(key, 'en')).toBe(key)
    expect(translateAgent(key, 'en')).toBe(key)
    expect(canvasCommandLabel(key, key, 'en', false, false, 'figma')).toBe(key)
  }
})

test('professional dialog lookup keeps english precedence and fallback translation', () => {
  expect(translateProfessional('形状构建器', 'en')).toBe('Shape builder')
  expect(translateProfessional('溢出滚动', 'en')).toBe('Overflow')
  expect(translateProfessional('版本已不存在，请刷新列表', 'en')).toBe('That version no longer exists. Refresh the list.')
  expect(translateProfessional('Error: 取消', 'en')).toBe('Error: Cancel')
  expect(translateProfessional('My Authored Label', 'en')).toBe('My Authored Label')
  expect(translateProfessional('历史版本 · 自定义', 'en')).toBe('历史版本 · 自定义')
  expect(translateProfessional('取消', 'zh-CN')).toBe('取消')
})

test('agent and canvas catalogs keep english values and draft fallback', () => {
  expect(translateAgent('完成', 'en')).toBe('Done')
  expect(translateAgent('任务已取消。', 'en')).toBe('The task was cancelled.')
  expect(translateAgent('Custom authored prompt', 'en')).toBe('Custom authored prompt')
  expect(canvasCommandLabel('select-fill', '选择相同填充', 'en', false, false, 'figma')).toBe('Select all with same fill')
  expect(canvasCommandLabel('select-fill', '选择相同填充', 'en', false, false, 'sketch')).toBe('Select same fill')
  expect(canvasCommandLabel('paste-here', '粘贴到此处', 'en', false, false, 'figma')).toBe('Paste here')
  expect(canvasCommandLabel('unknown-command', '未知命令', 'en', false, false, 'figma')).toBe('未知命令')
  expect(canvasPhrase('undo', 'en', 'figma')).toBe('Undo')
  expect(canvasPhrase('subtract', 'en', 'sketch')).toBe('Subtract')
})
