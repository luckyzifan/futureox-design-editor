// Wave 1217 export-error lane: the English kernel refusals that reached a
// zh-CN interface must surface as localized explanations. Pure text mapping;
// no Electron, Linux GUI or real-GPU result is claimed here.
import { expect, test } from 'vitest'
import { figExportFailureNotice, figExportDiscardableRefusal, figExportFailureText } from './fig-export-failure-text'
import { sketchExportFailureNotice, sketchExportFailureText } from './sketch-export-failure-text'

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
  ['unsupported: FIG export cannot preserve explicit Display P3 compositing space; keep the native .fd file or discard it from the compatibility copy', /Display P3 混合空间/],
  ['unsupported: FIG page references content outside its scope: Missing main component; detach instances before removing its definition', /主组件/],
  ['unsupported: FIG schema cannot encode GUID.guid', /GUID/],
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

test('FIG worker timeout reports a persistent localized failure instead of staying generating', () => {
  for (const raw of [
    'FIG 导出 处理超过 120 秒预算；请拆分文件',
    'Error: FIG 兼容导出 处理超过 120 秒预算；请拆分文件',
  ]) {
    for (const error of [raw, new Error(raw.replace(/^Error: /, ''))]) {
      const zh = figExportFailureText(error, 'zh-CN')!
      expect(zh).toMatch(/^无法导出原生 \.fig：生成时间超过 120 秒预算/)
      expect(zh).toMatch(/无法/)
      const en = figExportFailureText(error, 'en')!
      expect(en).toMatch(/^Cannot export native \.fig: generation exceeded the 120-second budget/)
    }
  }
  expect(figExportFailureText('FIG 导出 处理超过 3 秒预算；请拆分文件', 'zh-CN')).toMatch(/3 秒/)
})

test('FIG export worker timeouts and process failures localize', () => {
  for (const raw of [
    'FIG 导出 处理超过 120 秒预算；请拆分文件',
    'FIG 兼容导出 处理超过 120 秒预算；请拆分文件',
  ]) {
    expect(figExportFailureText(new Error(raw), 'zh-CN')).toMatch(/^无法导出原生 \.fig：生成时间超过 120 秒预算/)
    expect(figExportFailureText(new Error(raw), 'en')).toMatch(/^Cannot export native \.fig: generation exceeded the 120-second budget/)
  }
  for (const raw of [
    'FIG 导出 工作进程失败',
    'FIG 导出 响应无法读取',
    'FIG 兼容导出 工作进程失败',
  ]) {
    expect(figExportFailureText(new Error(raw), 'zh-CN')).toContain('无法导出原生 .fig')
    expect(figExportFailureText(new Error(raw), 'en')).toContain('Cannot export native .fig')
  }
})

test('#3868 explicit Display P3 compositing space refusal is discardable', () => {
  const raw = 'unsupported: FIG export cannot preserve explicit Display P3 compositing space; keep the native .fd file or discard it from the compatibility copy'
  expect(figExportDiscardableRefusal(raw)).toBe(true)
  expect(figExportDiscardableRefusal(new Error(raw))).toBe(true)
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
    'unsupported: FIG export cannot preserve editable Sketch Data bindings or datasets',
    'Error: Large document operation is busy',
  ]) {
    expect(figExportFailureText(error, 'zh-CN')).toBeUndefined()
    expect(figExportFailureText(error, 'en')).toBeUndefined()
  }
})

test('Sketch export worker timeouts and process failures localize', () => {
  for (const raw of [
    'Sketch 导出 处理超过 120 秒预算；请拆分文件',
    'Sketch 烘焙导出 处理超过 180 秒预算；请拆分文件',
    'Sketch 保留外观导出 处理超过 120 秒预算；请拆分文件',
  ]) {
    const zh = sketchExportFailureText(new Error(raw), 'zh-CN')
    const en = sketchExportFailureText(new Error(raw), 'en')
    expect(zh).toMatch(/^无法导出 Sketch：生成时间超过 \d+ 秒预算/)
    expect(en).toMatch(/^Cannot export Sketch: generation exceeded the \d+-second budget/)
    expect(zh).not.toContain('工作进程失败')
    expect(en).not.toContain('Error:')
  }
  for (const raw of [
    'Sketch 导出 工作进程失败',
    'Sketch 导出 响应无法读取',
    'Sketch 烘焙导出 工作进程失败',
    'Sketch 保留外观导出 响应无法读取',
  ]) {
    expect(sketchExportFailureText(new Error(raw), 'zh-CN')).toContain('无法导出 Sketch')
    expect(sketchExportFailureText(new Error(raw), 'en')).toContain('Cannot export Sketch')
  }
})

test('#3890/#3919 export notices always localize and strip raw Error prefixes', () => {
  for (const error of [
    new Error('Error: unexpected transport failure'),
    'Error: unexpected transport failure',
  ]) {
    const sketchZh = sketchExportFailureNotice(error, 'zh-CN')
    const sketchEn = sketchExportFailureNotice(error, 'en')
    expect(sketchZh).toBe('无法导出 Sketch：unexpected transport failure')
    expect(sketchEn).toBe('Cannot export Sketch: unexpected transport failure')
    const figZh = figExportFailureNotice(error, 'zh-CN')
    const figEn = figExportFailureNotice(error, 'en')
    expect(figZh).toBe('无法导出原生 .fig：unexpected transport failure')
    expect(figEn).toBe('Cannot export native .fig: unexpected transport failure')
  }
  expect(sketchExportFailureNotice(new Error('Error: unsupported lossless conversion: new refusal'), 'zh-CN'))
    .toBe('无法导出 Sketch：new refusal')
  expect(figExportFailureNotice(new Error('Error: unsupported: new refusal'), 'en'))
    .toBe('Cannot export native .fig: new refusal')
  const raw = 'Error: FIG 导出 处理超过 120 秒预算，请拆分文件'
  expect(figExportFailureText(new Error(raw), 'zh-CN')).toMatch(/^无法导出原生 \.fig：生成时间超过 120 秒预算/)
  expect(figExportFailureText(new Error(raw), 'en')).toMatch(/^Cannot export native \.fig: generation exceeded the 120-second budget/)
  expect(figExportFailureNotice(new Error(raw), 'zh-CN')).not.toContain('Error:')
})
