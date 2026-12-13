import { afterEach, expect, test, vi } from 'vitest'
import React from 'react'
import { readFile } from 'node:fs/promises'
import { Editor } from './engine'
import { blank, defaultSizing, defaultTextStyle, node, validateDocument } from './model'
import { emptySystem } from './design-system'
import { bundledTypefaceOptions } from './bundled-import-fonts'
import { kernelTextLayout } from './kernel/picking'
import {
  TextStylePanel,
  parseCommaList,
  featuresIssue,
  fallbacksIssue,
  variationsIssue,
  variationTagValid,
  unmatchedSketchFonts,
} from './TextStylePanel'

// Deterministic component-handler boundary tests, using the same lightweight
// React internals harness as editor-lifecycle.test.tsx.
function harness() {
  const slots: any[] = [], effects: { fn: () => any; index: number }[] = []
  const layouts: { fn: () => any; index: number; cleanup?: () => void }[] = []
  let cursor = 0
  const hooks = {
    useContext() { cursor++; return undefined },
    useCallback(fn: (...args: any[]) => any) { const i = cursor++; return slots[i] ??= fn },
    useState(init: any) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
      return [slots[i], (v: any) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }]
    },
    useRef(init: any) { const i = cursor++; return slots[i] ??= { current: init } },
    useMemo(fn: () => any) { cursor++; return fn() },
    useSyncExternalStore(_: any, snapshot: () => any) { cursor++; return snapshot() },
    useLayoutEffect(fn: () => any, deps?: any[]) {
      const i = cursor++, old = slots[i]
      if (!old || !deps || !old.deps || deps.some((v, j) => !Object.is(v, old.deps[j]))) {
        slots[i] = { deps }; layouts.push({ fn, index: i, cleanup: old?.cleanup })
      }
    },
    useEffect(fn: () => any, deps?: any[]) {
      const i = cursor++, old = slots[i]
      if (!old || !deps || !old.deps || deps.some((v, j) => !Object.is(v, old.deps[j]))) {
        old?.cleanup?.(); slots[i] = { deps }; effects.push({ fn, index: i })
      }
    },
  }
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  return {
    render(fn: () => any) {
      cursor = 0; const previous = internals.H; internals.H = hooks
      let tree: any
      try { tree = fn() } finally { internals.H = previous }
      for (const { fn, index, cleanup } of layouts.splice(0)) { cleanup?.(); slots[index].cleanup = fn() }
      return tree
    },
    effects() { for (const { fn, index } of effects.splice(0)) slots[index].cleanup = fn() },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()) },
  }
}
function find(tree: any, predicate: (value: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return
  if (predicate(tree)) return tree
  for (const child of [tree.props?.children].flat(Infinity)) { const value = find(child, predicate); if (value) return value }
}
const byLabel = (label: string) => (element: any) => element?.props?.['aria-label'] === label

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach((e) => e.dispose()))

// Document font resources must parse as real fonts kernel-side, so the panel
// tests embed the packaged Noto Sans SC once per suite.
let fontData = ''
async function loadFontFixture() {
  if (fontData) return
  const bytes = new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  fontData = btoa(binary)
}

function fixture() {
  const doc = blank(), text = node('text', 20, 20, 200, 40)
  text.text = 'OpenType'
  doc.fonts = { font1: { family: 'Custom Sans', data: fontData } }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, text }
}
function panel(f: ReturnType<typeof fixture>, h: ReturnType<typeof harness>) {
  return h.render(() =>
    TextStylePanel({ editor: f.editor, node: f.editor.state.doc.nodes[f.text.id], ids: [f.text.id] }),
  )
}

test('comma-list helpers mirror the kernel limits and drop empty items at save time', () => {
  expect(parseCommaList(' -liga , kern ,, ')).toEqual(['-liga', 'kern'])
  expect(featuresIssue(['kern'])).toBe('')
  expect(featuresIssue(Array.from({ length: 17 }, () => 'kern'))).toBe('特性最多 16 项')
  expect(featuresIssue(['a'.repeat(33)])).toContain('超过 32 字符')
  expect(variationTagValid('wdth')).toBe(true)
  expect(variationTagValid('wght')).toBe(false)
  expect(variationTagValid('wd')).toBe(false)
  expect(variationTagValid('wdt1')).toBe(true)
  expect(variationsIssue([{ tag: 'wght', value: '400' }])).toBe('wght 由字重字段控制')
  expect(variationsIssue([{ tag: 'wdt', value: '75' }])).toContain('4 位')
  expect(variationsIssue([{ tag: 'wdth', value: 'x' }])).toContain('数值无效')
  expect(variationsIssue([{ tag: '', value: '' }, { tag: 'wdth', value: '75' }])).toBe('')
  expect(fallbacksIssue(['font1', 'default'], { font1: {} as any })).toBe('')
  expect(fallbacksIssue(['missing'], { font1: {} as any })).toContain('不存在')
  expect(fallbacksIssue(Array.from({ length: 17 }, () => 'font1'), { font1: {} as any })).toContain('16 项')
})

test('the panel exposes the four new optional fields and stays minimal until edited', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  const tree = panel(f, h)
  for (const label of ['文字排版走向', 'OpenType 特性', '后备字体']) expect(find(tree, byLabel(label))).toBeTruthy()
  expect(find(tree, byLabel('添加变体轴'))).toBeTruthy()
  // Unset optional fields default to horizontal/empty without writing the doc.
  expect(find(tree, byLabel('文字排版走向')).props.value).toBe('horizontal')
  expect(find(tree, byLabel('OpenType 特性')).props.value).toBe('')
  expect(JSON.parse(JSON.stringify(f.editor.state.doc.nodes[f.text.id].textStyle ?? {}))).not.toHaveProperty('features')
})

test('the wrap selector authors Pretty on a fixed-width layer and undo restores its original policy', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.update([f.text.id], { textStyle: { ...defaultTextStyle(), wrap: true } })
  const before = f.editor.state.doc
  const select = find(panel(f, h), byLabel('换行方式'))
  expect(find(select, option => option.type === 'option' && option.props.value === 'pretty')).toBeTruthy()
  select.props.onChange({ currentTarget: { value: 'pretty' } })
  const updated = f.editor.state.doc
  expect(updated.schemaVersion).toBeGreaterThanOrEqual(37)
  expect(updated.nodes[f.text.id].textStyle?.wrapStyle).toBe('pretty')
  expect(find(panel(f, h), byLabel('换行方式')).props.value).toBe('pretty')
  f.editor.undo()
  expect(f.editor.state.doc).toEqual(before)
})

test('features commits trimmed non-empty toggles and flags over-limit drafts inline', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  let tree = panel(f, h)
  const input = find(tree, byLabel('OpenType 特性'))
  input.props.onChange({ currentTarget: { value: ' -liga , kern , ,' } })
  tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onBlur()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.features).toEqual(['-liga', 'kern'])
  // An invalid draft keeps the red inline hint and never writes the doc.
  const invalid = Array.from({ length: 17 }, (_, i) => `f${i}`).join(',')
  tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onChange({ currentTarget: { value: invalid } })
  tree = panel(f, h)
  expect(JSON.stringify(tree)).toContain('特性最多 16 项')
  find(tree, byLabel('OpenType 特性')).props.onBlur()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.features).toEqual(['-liga', 'kern'])
  // Clearing the field removes the optional key entirely.
  tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onChange({ currentTarget: { value: '' } })
  tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onBlur()
  expect(JSON.stringify(f.editor.state.doc.nodes[f.text.id].textStyle)).not.toContain('"features"')
})

test('variation rows add, validate wght as reserved, and commit valid axes only', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  let tree = panel(f, h)
  find(tree, byLabel('添加变体轴')).props.onClick()
  tree = panel(f, h)
  find(tree, byLabel('变体轴标签 1')).props.onChange({ currentTarget: { value: 'wght' } })
  tree = panel(f, h)
  find(tree, byLabel('变体轴数值 1')).props.onChange({ currentTarget: { value: '700' } })
  tree = panel(f, h)
  expect(JSON.stringify(tree)).toContain('wght 由字重字段控制')
  find(tree, byLabel('变体轴标签 1')).props.onBlur()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.variations).toBeUndefined()
  tree = panel(f, h)
  find(tree, byLabel('变体轴标签 1')).props.onChange({ currentTarget: { value: 'wdth' } })
  tree = panel(f, h)
  find(tree, byLabel('变体轴数值 1')).props.onBlur()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.variations).toEqual([{ tag: 'wdth', value: 700 }])
  expect(validateDocument(structuredClone(f.editor.state.doc))).toBeTruthy()
})

test('max-lines control appears with ending truncation and toggles a bounded value', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.updateProperties([f.text.id], (n) => {
    n.text = 'First line\nSecond line'
    n.textRuns = []
    n.width = 260
    n.height = 256
    n.textStyle = { ...defaultTextStyle(), ...n.textStyle, truncation: 'ending', wrap: true }
    n.sizing = { ...defaultSizing(), ...n.sizing, width: 'fixed', height: 'fixed' }
  }, '修改文字排版')
  const limit = () => find(panel(f, h), byLabel('限制行数'))
  const field = () => find(panel(f, h), (el: any) => el?.props?.label === '最大行数')
  const laidOutLines = () => kernelTextLayout(f.editor.state.doc.nodes[f.text.id]).lines.length
  expect(limit()).toBeTruthy(); expect(limit().props.checked).toBe(false); expect(field()).toBeUndefined()
  expect(laidOutLines()).toBe(2)
  limit().props.onChange({ target: { checked: true } })
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.maxLines).toBe(1)
  expect(field()?.props?.value).toBe(1)
  expect(laidOutLines()).toBe(1)
  limit().props.onChange({ target: { checked: false } })
  expect(f.editor.state.doc.nodes[f.text.id].textStyle).not.toHaveProperty('maxLines')
  expect(laidOutLines()).toBe(2)
})

test('writing mode toggles vertical and clearing returns to the unset default', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  let tree = panel(f, h)
  find(tree, byLabel('文字排版走向')).props.onChange({ target: { value: 'vertical' } })
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.writingMode).toBe('vertical')
  tree = panel(f, h)
  expect(find(tree, byLabel('文字排版走向')).props.value).toBe('vertical')
  find(tree, byLabel('文字排版走向')).props.onChange({ target: { value: 'horizontal' } })
  expect(JSON.stringify(f.editor.state.doc.nodes[f.text.id].textStyle)).not.toContain('writingMode')
})

test('text case shows imported range overrides and changes the whole layer in one edit', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  const text = 'hELLO wORLD'
  f.editor.change('Fixture with imported case', doc => {
    doc.schemaVersion = 15
    doc.nodes[f.text.id].text = text
    doc.nodes[f.text.id].textRuns = [{ start: 0, end: 5, textCase: 'upper', weight: 700 }]
  })
  const control = () => find(panel(f, h), byLabel('文字大小写'))
  const original = f.editor.state.doc
  const node = () => f.editor.state.doc.nodes[f.text.id]
  expect(control().props.value).toBe('mixed')
  control().props.onChange({ target: { value: 'title' } })
  expect(node().text).toBe(text)
  expect(node().textStyle?.textCase).toBe('title')
  expect(node().textRuns).toEqual([{ start: 0, end: 5, weight: 700 }])
  expect(validateDocument(f.editor.state.doc).nodes[f.text.id].textStyle?.textCase).toBe('title')
  expect(control().props.value).toBe('title')

  control().props.onChange({ target: { value: 'original' } })
  expect(node().textStyle?.textCase).toBe('original')
  expect(node().text).toBe(text)
  f.editor.undo()
  expect(node().textStyle?.textCase).toBe('title')
  f.editor.undo()
  expect(f.editor.state.doc).toBe(original)
  f.editor.redo()
  expect(node().textStyle?.textCase).toBe('title')
})

test('fallbacks require known font resource ids before committing', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.updateProperties([f.text.id], n => { n.textStyle = { ...defaultTextStyle(), fallbacks: ['font1'] } })
  const before = f.editor.state.doc
  let tree = panel(f, h)
  find(tree, byLabel('后备字体')).props.onChange({ currentTarget: { value: 'font1, missing' } })
  tree = panel(f, h)
  expect(JSON.stringify(tree)).toContain('missing 不存在')
  find(tree, byLabel('后备字体')).props.onBlur()
  expect(f.editor.state.doc).toBe(before)
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.fallbacks).toEqual(['font1'])
  tree = panel(f, h)
  find(tree, byLabel('后备字体')).props.onChange({ currentTarget: { value: 'default, font1' } })
  tree = panel(f, h)
  find(tree, byLabel('后备字体')).props.onBlur()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.fallbacks).toEqual(['default', 'font1'])
  expect(validateDocument(structuredClone(f.editor.state.doc))).toBeTruthy()
})

test('imported drafts re-sync when the committed value moves externally', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  let tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onChange({ currentTarget: { value: 'draft-not-committed' } })
  // An external edit (undo, another panel) changes the committed features.
  f.editor.updateProperties([f.text.id], (n) => {
    n.textStyle = { ...n.textStyle!, features: ['ss01'] }
  }, '外部修改')
  tree = panel(f, h)
  h.effects()
  tree = panel(f, h)
  expect(find(tree, byLabel('OpenType 特性')).props.value).toBe('ss01')
  void tree
})

test('imported source fonts remain visibly unmatched until a real font replaces the fallback', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.change('Import source font identities', doc => {
    doc.nodes[f.text.id].textRuns = [{ start: 0, end: 8, fontId: 'default', fontSize: 20, color: '#ffffff' }]
    doc.designSystem ??= emptySystem()
    doc.designSystem!.sketchContainers = { nodeMetadata: { [f.text.id]: { bindings: {
      sketchSourceFonts: JSON.stringify({ runs: { 0: 'YouSheBiaoTiHei' } }),
    } } } }
  })
  let tree = panel(f, h)
  expect(JSON.stringify(find(tree, byLabel('原字体匹配状态')))).toContain('YouSheBiaoTiHei')
  find(tree, byLabel('文字字体')).props.onChange({ target: { value: 'font1' } })
  tree = panel(f, h)
  expect(find(tree, byLabel('原字体匹配状态'))).toBeUndefined()
  expect(f.editor.state.doc.nodes[f.text.id].textRuns?.[0]).toEqual({ start: 0, end: 8, fontSize: 20, color: '#ffffff' })
  expect(unmatchedSketchFonts(f.editor.state.doc, f.editor.state.doc.nodes[f.text.id])).toEqual([])
})

test('selecting an exact bundled version installs its glyphs in one undoable edit', async () => {
  const doc = blank(), text = node('text', 20, 20, 200, 40)
  text.text = 'Products AV'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const f = { editor, text }, h = harness()
  const select = find(panel(f, h), byLabel('文字字体')).props.onChange
  const v2 = bundledTypefaceOptions.find(face => face.label === 'Poppins Bold (v2.000)')!.id
  const v4 = bundledTypefaceOptions.find(face => face.label === 'Poppins Bold (v4)')!.id
  const older = select({ target: { value: v2 } })
  const newer = select({ target: { value: v4 } })
  await Promise.all([older, newer])
  const selected = () => editor.state.doc.nodes[text.id]
  expect(selected().textStyle?.fontId).toBe(v4)
  expect(Object.keys(editor.state.doc.fonts!)).toEqual([v4])
  const modernGlyphs = kernelTextLayout(selected()).spans
  await select({ target: { value: v2 } })
  expect(selected().textStyle?.fontId).toBe(v2)
  expect(kernelTextLayout(selected()).spans).not.toEqual(modernGlyphs)
  editor.undo()
  expect(selected().textStyle?.fontId).toBe(v4)
  expect(editor.state.doc.fonts?.[v2]).toBeUndefined()
  expect(kernelTextLayout(selected()).spans).toEqual(modernGlyphs)
  h.unmount()
})
