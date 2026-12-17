import { expect, test } from 'vitest'
import { figExportDiscardableRefusal, figExportFailureText } from './fig-export-failure-text'

const raw = 'Error: unsupported: FIG cannot locate component override 0:3929'

test('missing component override refusal is localized and explicitly discardable', () => {
  for (const error of [raw, new Error(raw)]) {
    expect(figExportDiscardableRefusal(error)).toBe(true)
    const zh = figExportFailureText(error, 'zh-CN')!
    expect(zh).toMatch(/组件实例/)
    expect(zh).toMatch(/丢弃后继续导出/)
    expect(zh).not.toMatch(/unsupported:|cannot locate component override/)
    const en = figExportFailureText(error, 'en')!
    expect(en).toMatch(/^Cannot export native \.fig/)
    expect(en).toMatch(/Discard and continue exporting/)
    expect(en).not.toMatch(/unsupported:|cannot locate component override/)
  }
})
