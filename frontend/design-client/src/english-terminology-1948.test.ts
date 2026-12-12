// Issue #1948. English presentation only. Not an Electron, macOS, or Metal result.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { canvasCommandLabel, canvasPhrase } from './canvas-interface-messages'
import { presentChrome } from './english-chrome'
import { interfacePreference } from './interface-preference'
import { translateProfessional } from './professional-dialog-messages'
import { translateAgent } from './design-ai/agent-english'
import { translateProperty } from './property-interface-messages'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
const han = /[\u{4e00}-\u{9fff}]/u
const literal = /\btr(?:Prop)?\(\s*(['"])((?:\\.|(?!\1).)*)\1/g

function files(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const absolute = path.join(directory, name)
    if (statSync(absolute).isDirectory()) return files(absolute)
    if (!/\.tsx?$/.test(name) || /\.test\.|\.d\.ts$/.test(name)) return []
    return [absolute]
  })
}

function translated(source: string, hook: 'property' | 'professional' | 'agent') {
  const value = hook === 'property' ? translateProperty(source, 'en', 'figma')
    : hook === 'agent' ? translateAgent(source, 'en')
      : translateProfessional(source, 'en')
  return value !== source && !han.test(value)
}

test('stroke join Round is not the corner-radius label', () => {
  interfacePreference.reset()
  expect(translateProperty('圆角', 'en', 'figma')).toBe('Corner radius')
  expect(translateProperty('圆角连接', 'en', 'figma')).toBe('Round')
  expect(translateProperty('圆角连接', 'en', 'sketch')).toBe('Round')
  expect(translateProperty('尖角', 'en', 'figma')).toBe('Miter')
  expect(translateProperty('斜角', 'en', 'figma')).toBe('Bevel')
})

test('Figma and Sketch property terms follow their desktop wording', () => {
  expect(translateProperty('移除全部描边', 'en', 'figma')).toBe('Remove all strokes')
  expect(translateProperty('移除全部描边', 'en', 'sketch')).toBe('Remove all borders')
  expect(translateProperty('添加描边', 'en', 'figma')).toBe('Add stroke')
  expect(translateProperty('添加描边', 'en', 'sketch')).toBe('Add border')
  expect(translateProperty('描边', 'en', 'figma')).toBe('Stroke')
  expect(translateProperty('描边', 'en', 'sketch')).toBe('Border')
  expect(translateProperty('粗细', 'en', 'figma')).toBe('Stroke weight')
  expect(translateProperty('粗细', 'en', 'sketch')).toBe('Width')
  expect(translateProperty('平头', 'en', 'figma')).toBe('None')
  expect(translateProperty('平头', 'en', 'sketch')).toBe('Butt')
  expect(translateProperty('内容自适应', 'en', 'figma')).toBe('Hug contents')
  expect(translateProperty('内容自适应', 'en', 'sketch')).toBe('Fit')
  expect(translateProperty('填满容器', 'en', 'figma')).toBe('Fill container')
  expect(translateProperty('填满容器', 'en', 'sketch')).toBe('Fill')
  expect(translateProperty('父画板尺寸约束', 'en', 'figma')).toBe('Constraints')
  expect(translateProperty('父画板尺寸约束', 'en', 'sketch')).toBe('Pinning')
  expect(translateProperty('左右拉伸', 'en', 'figma')).toBe('Left and right')
  expect(translateProperty('上下拉伸', 'en', 'figma')).toBe('Top and bottom')
  expect(translateProperty('比例缩放', 'en', 'figma')).toBe('Scale')
  expect(translateProperty('项目间距', 'en', 'figma')).toBe('Gap')
  expect(translateProperty('项目间距', 'en', 'sketch')).toBe('Spacing')
  expect(translateProperty('换行间距', 'en', 'figma')).toBe('Cross-axis gap')
  expect(translateProperty('边框计入布局', 'en', 'figma')).toBe('Strokes included in layout')
  expect(translateProperty('边框计入布局', 'en', 'sketch')).toBe('Borders included in layout')
  expect(translateProperty('重叠顺序', 'en', 'figma')).toBe('Canvas stacking')
  expect(translateProperty('重叠顺序', 'en', 'sketch')).toBe('Stacking')
  expect(translateProperty('自由布局', 'en', 'figma')).toBe('Freeform')
  expect(translateProperty('自由布局', 'en', 'sketch')).toBe('No layout')
  expect(translateProperty('进入组件，选择文字、图层或嵌套实例以定义公开属性。', 'en', 'figma')).toContain('component property')
  expect(translateProperty('重置全部覆盖', 'en', 'figma')).toBe('Reset all changes')
  expect(translateProperty('网格渐变', 'en', 'figma')).toBe('Mesh gradient')
  expect(translateProperty('用作蒙版', 'en', 'figma')).toBe('Use as mask')
  expect(translateProperty('移除蒙版', 'en', 'figma')).toBe('Remove mask')
})

test('canvas commands use Figma and Sketch names without explanatory parentheses', () => {
  expect(canvasPhrase('subtract', 'en', 'figma')).toBe('Subtract selection')
  expect(canvasPhrase('subtract', 'en', 'sketch')).toBe('Subtract')
  expect(canvasPhrase('exclude', 'en', 'figma')).toBe('Exclude selection')
  expect(canvasPhrase('exclude', 'en', 'sketch')).toBe('Difference')
  expect(canvasPhrase('selectSame', 'en', 'figma')).toBe('Select all with…')
  expect(canvasPhrase('selectSame', 'en', 'sketch')).toBe('Select matching')
  expect(canvasCommandLabel('paste-over-selection', '覆盖粘贴（保留目标）', 'en', false, false, 'figma')).toBe('Paste over selection')
  expect(canvasCommandLabel('center-selection', '居中选区（保留缩放）', 'en', false, false, 'sketch')).toBe('Center selection')
  expect(canvasCommandLabel('select-matching', '选择匹配图层', 'en', false, false, 'figma')).toBe('Select all with…')
  expect(canvasCommandLabel('select-matching', '选择匹配图层', 'en', false, false, 'sketch')).toBe('Select matching layers')
  expect(canvasPhrase('subtract', 'zh-CN', 'figma')).toBe('减去顶层')
})

test('prototype, plugin, import, and toast copy has English', () => {
  for (const [source, english] of [
    ['点击', 'On click'],
    ['拖动', 'On drag'],
    ['溶解（透明度）', 'Dissolve'],
    ['过渡毫秒', 'Duration'],
    ['过渡曲线', 'Easing'],
    ['浮层背景遮罩', 'Background behind overlay'],
    ['图层显隐', 'Set visibility'],
    ['插件容器', 'Plugin host'],
    ['从 GitHub 载入', 'Load from GitHub'],
    ['暂无日志', 'No log yet'],
    ['外部链接确认', 'External link'],
    ['打开链接', 'Open link'],
  ] as const) expect(translateProfessional(source, 'en')).toBe(english)
  expect(presentChrome('已复制 PNG（2×）', 'en')).toBe('Copied PNG (2×)')
  expect(presentChrome('FIG strokeCap=LEGACY 尚不能无损表达，已按平头保留', 'en')).toContain('butt cap')
  expect(presentChrome('字体 Inter 尚需匹配，已保留文字内容', 'en')).toContain('Inter')
  expect(presentChrome('FIG 组件属性 SLOT_EXTRA 尚不能执行；变体、布尔、文本和实例交换已导入', 'en')).toContain('SLOT_EXTRA')
  expect(presentChrome('原型交互已保留为来源数据，尚不能直接播放', 'en')).toContain('cannot be played')
  expect(presentChrome('撤销：拖动', 'en')).toBe('Undo: 拖动')
})

describe('static tr() keys cannot fall back to Chinese', () => {
  const misses: string[] = []
  for (const file of files(sourceRoot)) {
    const text = readFileSync(file, 'utf8')
    const property = text.includes('usePropertyText')
    const professional = text.includes('useProfessionalDialogText')
    const agent = text.includes('useAgentText')
    if (!property && !professional && !agent) continue
    for (const match of text.matchAll(literal)) {
      const key = match[2]
      if (!han.test(key)) continue
      const ok = [
        property ? translated(key, 'property') : false,
        professional ? translated(key, 'professional') : false,
        agent ? translated(key, 'agent') : false,
      ].some(Boolean)
      if (!ok) misses.push(`${path.relative(sourceRoot, file)}: ${key}`)
    }
  }
  test('every static tr() Han literal resolves in the hook catalog', () => {
    expect(misses).toEqual([])
  })
})
