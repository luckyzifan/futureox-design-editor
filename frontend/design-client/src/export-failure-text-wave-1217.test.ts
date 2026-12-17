// Wave 1217 export-error lane: the English kernel refusals that reached a
// zh-CN interface must surface as localized explanations. Pure text mapping;
// no Electron, Linux GUI or real-GPU result is claimed here.
import { expect, test } from 'vitest'
import { figExportDiscardableRefusal, figExportFailureNotice, figExportFailureText } from './fig-export-failure-text'
import { figExportReviewMessage } from './FigExportReview'
import { sketchExportFailureText, sketchExportNoticeText } from './sketch-export-failure-text'

const SKETCH_REFUSALS: [string, RegExp][] = [
  ['unsupported lossless conversion: Sketch rounded oval export requires an explicit vector conversion', /圆角/],
  ['unsupported lossless conversion: Sketch parametric arc export requires an explicit vector conversion', /参数圆弧/],
  ['unsupported lossless conversion: Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image', /图片/],
  ['unsupported lossless conversion: Sketch cannot preserve independent fill and stroke paths on layer `n1`; retain the FD document or explicitly bake the geometry', /n1/],
  ['unsupported lossless conversion: Sketch export cannot represent scaled or sheared affine placement on layer `n2` without changing editable geometry; use the native document format', /n2/],
  ['unsupported lossless conversion: Sketch export cannot preserve the prototype reference to variable `n`; the document has no such variable. Save the native FD or FIG document, or remove the variable reference before exporting', /n/],
  ['unsupported lossless conversion: Sketch export cannot preserve the prototype variable-mode reference to collection `theme`; the document has no such collection. Save the native FD or FIG document, or remove the mode reference before exporting', /theme/],
  ['unsupported lossless conversion: Sketch export cannot preserve more than 4096 prototype-referenced variables', /4096/],
]

const FIG_REFUSALS: [string, RegExp][] = [
  ['unsupported: FIG export cannot preserve Sketch Ignore Underlying Mask; wrap masked siblings in a Mask group before exporting', /忽略底层蒙版/],
  ['unsupported: FIG export cannot preserve a painted or hidden Sketch outline mask; hide its underpaint or switch to an outline/alpha mask before exporting', /轮廓蒙版/],
  ['unsupported: FIG export cannot preserve color-controls effect', /颜色调整/],
  ['unsupported: FIG page references content outside its scope: Missing main component; detach instances before removing its definition', /主组件/],
  ['unsupported: FIG schema cannot encode GUID.guid', /GUID/],
  ['unsupported: FIG export cannot preserve editable Sketch Fade', /渐隐/],
  ['unsupported: FIG export cannot preserve editable Sketch Data bindings or datasets', /数据绑定/],
  ['unsupported: FIG export cannot preserve populated slot contents on instance `n1`', /插槽/],
  ['unsupported: FIG export cannot preserve editable connector', /连接线/],
  ['unsupported: FIG export cannot preserve prototype expression', /原型/],
  ['unsupported: FIG cannot preserve component override nodes.n1.fills', /覆盖/],
  ['FIG 导出 处理超过 120 秒预算；请拆分文件', /120 秒预算/],
  ['FIG 导出 工作进程失败', /导出进程/],
]

test('known Sketch refusals localize and never leak the raw English phrase', () => {
  for (const [raw, expected] of SKETCH_REFUSALS) {
    for (const error of [raw, new Error(raw)]) {
      const zh = sketchExportFailureText(error, 'zh-CN')!
      expect(zh).toMatch(expected)
      expect(zh).not.toMatch(/unsupported lossless conversion/)
      const en = sketchExportFailureText(error, 'en')!
      expect(en).toMatch(/^Cannot export Sketch/)
      expect(en).not.toMatch(/unsupported lossless conversion/)
    }
  }
})

test('known FIG refusals localize and never leak the raw English phrase', () => {
  for (const [raw, expected] of FIG_REFUSALS) {
    for (const error of [raw, new Error(raw)]) {
      const zh = figExportFailureText(error, 'zh-CN')!
      expect(zh).toMatch(expected)
      expect(zh).not.toMatch(/unsupported:/)
      const en = figExportFailureText(error, 'en')!
      expect(en).toMatch(/^Cannot export/)
      expect(en).not.toMatch(/unsupported:/)
    }
  }
})

test('color-controls refusal offers the localized discard-and-continue path only when listed', () => {
  const raw = 'Error: unsupported: FIG export cannot preserve color-controls effect'
  expect(figExportDiscardableRefusal(raw)).toBe(true)
  expect(figExportDiscardableRefusal(new Error(raw))).toBe(true)
  expect(figExportFailureText(raw, 'zh-CN')).toContain('丢弃后继续导出')
  expect(figExportFailureText(raw, 'en')).toContain('Discard and continue exporting')
  expect(figExportDiscardableRefusal('unsupported: FIG export cannot preserve Sketch Ignore Underlying Mask')).toBe(false)
  expect(figExportDiscardableRefusal('unsupported: FIG export cannot preserve editable Sketch Fade')).toBe(false)
})

test('FIG review explains lost Sketch reserve-space-when-hidden behavior', () => {
  const note = 'sketch-preserve-space-when-hidden-not-expressible-in-fig'
  const zh = figExportReviewMessage(note, false)
  expect(zh).toContain('隐藏时保留空间')
  expect(zh).toContain('不再占位')
  expect(zh).toContain('布局')
  const en = figExportReviewMessage(note, true)
  expect(en).toContain('preserve space when hidden')
  expect(en).toContain('no longer reserve space')
  expect(en).toContain('layout')
  expect(figExportReviewMessage('unknown-note', false)).toBe('部分设置无法在 FIG 中保留。')
  expect(figExportReviewMessage('unknown-note', true)).toBe('Some settings cannot be preserved in FIG.')
})

test('named Sketch pass-through notices identify the group and affected blend modes', () => {
  const raw = 'Sketch: group-pass-through-isolated-in-sketch:blends=difference,multiply,screen:group=Passing group'
  const zh = sketchExportNoticeText(raw, 'zh-CN')
  expect(zh).toContain('Passing group')
  expect(zh).toContain('差值')
  expect(zh).toContain('正片叠底')
  expect(zh).toContain('滤色')
  expect(zh).not.toContain('group-pass-through-isolated-in-sketch')
  const en = sketchExportNoticeText(raw, 'en')
  expect(en).toContain('Passing group')
  expect(en).toContain('Difference')
  expect(en).toContain('Multiply')
  expect(en).toContain('Screen')
  expect(en).not.toContain('group-pass-through-isolated-in-sketch')

  const plain = sketchExportNoticeText('Sketch: group-pass-through-isolated-in-sketch', 'en')
  expect(plain).toContain('pass-through')
  const emptyName = sketchExportNoticeText('Sketch: group-pass-through-isolated-in-sketch:blends=screen:group=', 'zh-CN')
  expect(emptyName).toContain('未命名组')
  expect(emptyName).toContain('滤色')
  const truncated = sketchExportNoticeText('Sketch: group-pass-through-isolated-in-sketch:blends=screen,+2:group=G', 'en')
  expect(truncated).toContain('Screen and 2 more')
  const longName = sketchExportNoticeText(
    `Sketch: group-pass-through-isolated-in-sketch:blends=screen:group=${'x'.repeat(200)}`,
    'en',
  )
  expect(longName).not.toContain('x'.repeat(65))
})

test('unrelated failures keep their existing handling', () => {
  for (const error of [
    'Error: Sketch export cannot preserve assigned component slots on instance `n1`; save the native FD document',
    'unsupported lossless conversion: Sketch export cannot preserve editable 3D effects',
    'unsupported lossless conversion: Sketch cannot preserve non-destructive repeated transforms on layer `Frame A`',
    'Error: Large document operation is busy',
    '操作失败，当前画布已保留：Error: 原生文件响应缺少设计内容',
  ]) {
    expect(sketchExportFailureText(error, 'zh-CN')).toBeUndefined()
    expect(sketchExportFailureText(error, 'en')).toBeUndefined()
  }
  for (const error of [
    'Error: Large document operation is busy',
    'Error: worker crashed unexpectedly',
  ]) {
    expect(figExportFailureText(error, 'zh-CN')).toBeUndefined()
    expect(figExportFailureText(error, 'en')).toBeUndefined()
  }
})

test('unknown FIG failures still produce a clear localized/spoken notice and never empty text', () => {
  for (const error of [
    new Error('Error: worker crashed unexpectedly'),
    'Error: unsupported: some future FIG export refusal',
    new Error(''),
    undefined,
  ]) {
    const zh = figExportFailureNotice(error, 'zh-CN')
    expect(zh).toMatch(/^无法导出原生 \.fig/)
    expect(zh).not.toMatch(/undefined/)
    const en = figExportFailureNotice(error, 'en')
    expect(en).toMatch(/^Cannot export native \.fig/)
    expect(en).not.toMatch(/unsupported:/)
  }
})
