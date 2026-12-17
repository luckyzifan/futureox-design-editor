// Wave 1217 export-error lane: the English kernel refusals that reached a
// zh-CN interface must surface as localized explanations. Pure text mapping;
// no Electron, Linux GUI or real-GPU result is claimed here.
import { expect, test } from 'vitest'
import { figExportFailureText } from './fig-export-failure-text'
import { sketchExportFailureText } from './sketch-export-failure-text'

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
      expect(zh).toMatch(/^无法导出原生 \.fig：生成超过 120 秒/)
      expect(zh).toMatch(/无法/)
      const en = figExportFailureText(error, 'en')!
      expect(en).toMatch(/^Cannot export native \.fig: generation exceeded 120 seconds/)
    }
  }
  expect(figExportFailureText('FIG 导出 处理超过 3 秒预算；请拆分文件', 'zh-CN')).toMatch(/3 秒/)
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
