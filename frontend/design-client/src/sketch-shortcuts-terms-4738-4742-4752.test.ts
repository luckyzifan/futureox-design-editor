import { describe, expect, test } from 'vitest'
import { commandTitleForShortcuts } from './command-search'
import { sketchCommandLabel } from './canvas-menu-model'
import { shortcutReferenceTitle } from './ShortcutReference'
import { localizedToolCommands } from './tool-registry'
import { stylePropertyLabel } from './property-interface-messages'

describe('#4742 / #4752 Sketch Chinese shortcut reference terms', () => {
  const tools = new Map(localizedToolCommands('zh-CN', 'sketch').map(tool => [tool.id, tool.label]))

  test('Sketch tool names use official 画框 terminology', () => {
    expect(tools.get('set-tool-frame')).toBe('画框')
    expect(shortcutReferenceTitle('set-tool-frame', 'zh-CN', tools, 'sketch')).toBe('画框')
  })

  test('Sketch shortcut overview uses official stack, border, frame, paste and insert names', () => {
    const expected: Record<string, string> = {
      'auto-layout': '添加层叠布局',
      'remove-auto-layout': '移除层叠布局',
      'sketch-ignore-stack': '忽略层叠',
      'swap-fills-and-strokes': '交换填充和边框',
      'toggle-sketch-borders': '切换边框',
      'open-sketch-components': '置入组件',
      'frame-selection': '编组画框',
      'fit-frame-content': '调整尺寸以适应内容',
      'zoom-top-level-frame': '缩放至顶层画框',
      'zoom-next-frame': '缩放到下一画框',
      'zoom-previous-frame': '缩放到上一画框',
      'paste-properties': '粘贴样式',
      'paste-properties-no-corners': '粘贴样式而不保留角',
      'sketch-replace-with-component': '替换组件…',
    }
    for (const [command, label] of Object.entries(expected)) {
      const title = shortcutReferenceTitle(command as never, 'zh-CN', tools, 'sketch')
      expect(title, command).toBe(label)
      expect(title, command).not.toMatch(/自动布局|堆栈布局|画板|描边|组件视图|及圆角/)
    }
    expect(commandTitleForShortcuts('frame-selection', 'zh-CN', 'sketch')).toBe('编组画框')
    expect(commandTitleForShortcuts('paste-properties', 'zh-CN', 'sketch')).toBe('粘贴样式')
  })

  test('Sketch multi-selection style labels use 边框 while Figma keeps 描边', () => {
    expect(stylePropertyLabel('strokes', 0, '颜色', 'zh-CN', 'sketch')).toBe('边框 1 颜色')
    expect(stylePropertyLabel('strokes', 0, '颜色', 'zh-CN', 'figma')).toBe('描边 1 颜色')
    expect(stylePropertyLabel('strokes', 0, '颜色', 'en', 'sketch')).toBe('Border 1 color')
  })

  test('Sketch command labels use official 拷贝/复制, 边框 and paste-style wording', () => {
    expect(sketchCommandLabel('copy', 'zh-CN')).toBe('拷贝')
    expect(sketchCommandLabel('duplicate', 'zh-CN')).toBe('复制')
    expect(sketchCommandLabel('paste-properties', 'zh-CN')).toBe('粘贴样式')
    expect(sketchCommandLabel('paste-properties-no-corners', 'zh-CN')).toBe('粘贴样式而不保留角')
    expect(sketchCommandLabel('style-add-border', 'zh-CN')).toBe('添加边框')
    expect(sketchCommandLabel('toggle-sketch-borders', 'zh-CN')).toBe('切换边框')
    expect(sketchCommandLabel('swap-fills-and-strokes', 'zh-CN')).toBe('交换填充和边框')
    expect(sketchCommandLabel('frame-selection', 'zh-CN')).toBe('编组画框')
    expect(sketchCommandLabel('sketch-replace-with-component', 'zh-CN')).toBe('替换组件…')
  })
})
