import { expect, test } from 'vitest'
import { sketchExportNoticeText } from './sketch-export-failure-text'

test('Sketch pass-through notice names the affected group and blend modes (#3754)', () => {
  const notice = 'Sketch: group-pass-through-isolated-in-sketch:blends=difference,screen:group=Passing'
  for (const [locale, expected] of [
    ['zh-CN', ['组「Passing」', '穿透', '差值', '滤色', '颜色']],
    ['en', ['Group “Passing”', 'pass-through', 'Difference', 'Screen', 'colors']],
  ] as const) {
    const text = sketchExportNoticeText(notice, locale)
    for (const part of expected) expect(text).toContain(part)
    expect(text).not.toContain('group-pass-through-isolated-in-sketch')
  }
})

test('Sketch pass-through notice localizes truncated blend lists and generic groups', () => {
  const truncated = 'Sketch: group-pass-through-isolated-in-sketch:blends=screen,+2:group=G'
  expect(sketchExportNoticeText(truncated, 'zh-CN')).toContain('滤色等 2 种')
  expect(sketchExportNoticeText(truncated, 'en')).toContain('Screen and 2 more')
  const generic = 'Sketch: group-pass-through-isolated-in-sketch'
  expect(sketchExportNoticeText(generic, 'zh-CN')).toContain('组')
  expect(sketchExportNoticeText(generic, 'en')).toContain('normal group')
})

test('a group name resembling another encoder token keeps its own warning', () => {
  const notice = 'Sketch: group-pass-through-isolated-in-sketch:blends=screen:group=fill-diamond->radial'
  const text = sketchExportNoticeText(notice, 'zh-CN')
  expect(text).toContain('组「fill-diamond->radial」')
  expect(text).not.toContain('菱形渐变')
})

test('Sketch pass-through notice bounds and sanitizes a forged group name', () => {
  const forged = `Sketch: group-pass-through-isolated-in-sketch:blends=multiply:group=\u0000\n${'名'.repeat(100)}`
  const text = sketchExportNoticeText(forged, 'zh-CN')
  expect(text).toContain('「名')
  expect(text).not.toMatch(/[\u0000-\u001f\u007f]/)
  expect([...text].length).toBeLessThan(250)
})
