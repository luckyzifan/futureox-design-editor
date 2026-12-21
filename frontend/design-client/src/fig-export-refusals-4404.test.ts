import { expect, test } from 'vitest'
import { figExportDiscardableRefusal, figExportFailureText } from './fig-export-failure-text'

const NEW_DISCARDABLE = [
  ['unsupported: FIG export cannot preserve path text on layer `n1`', /路径文字/, /path text/i],
  ['unsupported: FIG export cannot preserve editable vector brush on layer `n2`', /矢量画笔/, /vector brush/i],
  ['unsupported: FIG export cannot preserve repeat group on layer `n3`', /重复组/, /repeat group/i],
  ['unsupported: FIG export cannot preserve editable connector', /连接线/, /connector/i],
  ['unsupported: FIG export cannot preserve whiteboard sticky content', /白板/, /whiteboard/i],
  ['unsupported: FIG export cannot preserve whiteboard code content', /白板/, /whiteboard/i],
  ['unsupported: FIG export cannot preserve whiteboard table content', /白板/, /whiteboard/i],
  ['unsupported: FIG export cannot preserve populated slot contents on instance `n4`', /插槽/, /slot/i],
  ['unsupported: FIG export cannot preserve this prototype action', /原型/, /prototype/i],
  ['unsupported: FIG export cannot preserve overlay prototype action', /原型/, /prototype/i],
  ['unsupported: FIG export cannot preserve navigate prototype action', /原型/, /prototype/i],
  ['unsupported: FIG export cannot preserve prototype easing', /原型/, /prototype/i],
  ['unsupported: FIG export cannot preserve this prototype easing', /原型/, /prototype/i],
] as const

test.each(NEW_DISCARDABLE)('#4404 %s is localized and discardable', (raw, zhPattern, enPattern) => {
  for (const error of [raw, new Error(raw)]) {
    expect(figExportDiscardableRefusal(error)).toBe(true)
    const zh = figExportFailureText(error, 'zh-CN')!
    expect(zh).toMatch(/^无法导出原生 \.fig/)
    expect(zh).toMatch(zhPattern)
    expect(zh).toContain('丢弃后继续导出')
    expect(zh).not.toContain('unsupported:')
    const en = figExportFailureText(error, 'en')!
    expect(en).toMatch(/^Cannot export native \.fig/)
    expect(en).toMatch(enPattern)
    expect(en).toContain('Discard and continue exporting')
    expect(en).not.toContain('unsupported:')
  }
})

test('#4404 unknown FIG preserve refusals mention the compatibility-copy path without promising discard', () => {
  const raw = 'unsupported: FIG export cannot preserve a brand new feature'
  expect(figExportDiscardableRefusal(raw)).toBe(false)
  expect(figExportFailureText(raw, 'zh-CN')).toContain('丢弃后继续导出')
  expect(figExportFailureText(raw, 'en')).toContain('Discard and continue exporting')
})

test('#4404 non-discardable Sketch refusals stay non-discardable', () => {
  for (const raw of [
    'unsupported: FIG export cannot preserve Sketch Ignore Underlying Mask; wrap masked siblings in a Mask group before exporting',
    'unsupported: FIG export cannot preserve editable Sketch Fade',
  ]) {
    expect(figExportDiscardableRefusal(raw)).toBe(false)
    expect(figExportDiscardableRefusal(new Error(raw))).toBe(false)
  }
})
