import { afterEach, expect, test, vi } from 'vitest'
import * as fontFvar from './font-fvar'
import React from 'react'
import { readFile } from 'node:fs/promises'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, validateDocument } from './model'
import { emptySystem } from './design-system'
import { bundledTypefaceOptions } from './bundled-import-fonts'
import { kernelLayout, kernelTextLayout } from './kernel/picking'
import { TextSizingControls } from './TextSizingControls'
import { interfacePreference } from './interface-preference'
import {
  TextStylePanel,
  parseCommaList,
  featuresIssue,
  fallbacksIssue,
  variationsIssue,
  variationTagValid,
  unmatchedSketchFonts,
} from './TextStylePanel'
import { MenuSelect } from './MenuSelect'
import { hasPendingEdits } from './pending-edits'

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
const byLabel = (label: string) => (element: any) => element?.props?.['aria-label'] === label || (element?.type === MenuSelect && element?.props?.label === label)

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
  expect(featuresIssue(['+smcp', 'salt=2', 'liga=off', 'kern[0:2]=0'])).toBe('')
  expect(featuresIssue(['salt=bad'])).toContain('OpenType 特性格式无效')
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

test('activeItalic reads layer-level textStyle.italic (#4453)', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.updateProperties([f.text.id], n => { n.textStyle = { ...defaultTextStyle(), italic: true } }, 'Italic layer')
  const tree = panel(f, h)
  const picker = find(tree, (el) => typeof el?.props?.activeItalic === 'boolean')
  expect(picker.props.activeItalic).toBe(true)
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

test('#3254 #3255 OpenType and fallback labels keep their own inline flex items in both layouts', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness(), previousUiMode = interfacePreference.getSnapshot().uiMode
  try {
    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode })
      const tree = panel(f, h)
      for (const name of ['OpenType 特性', '后备字体']) {
        const label = find(tree, (element: any) => element?.type === 'label' && find(element, byLabel(name)))
        expect(label?.props.className).toBe('text-style-text-field')
        const caption = find(label, (element: any) => element?.props?.className === 'text-style-field-label')
        expect(caption?.props.children).toBe(name)
      }
    }
  } finally {
    interfacePreference.set({ uiMode: previousUiMode })
  }
  const css = await readFile(new URL('./styles.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.text-style-panel \.text-style-field-label\s*\{[^}]*flex:\s*0 0 auto;[^}]*white-space:\s*nowrap;/)
  expect(css).toMatch(/\.text-style-panel \.text-style-text-field > input\s*\{[^}]*min-width:\s*0;[^}]*flex:\s*1 1 auto;/)
})

test('the wrap selector authors Pretty on a fixed-width layer and undo restores its original policy', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.update([f.text.id], { textStyle: { ...defaultTextStyle(), wrap: true } })
  const before = f.editor.state.doc
  const select = find(panel(f, h), byLabel('换行方式'))
  expect(select.props.options.map((option: any) => option.value)).toEqual(['auto', 'balance', 'pretty'])
  select.props.onChange('pretty')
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
  expect(JSON.stringify(tree, (k, v) => k === 'editor' ? undefined : v)).toContain('特性最多 16 项')
  find(tree, byLabel('OpenType 特性')).props.onBlur()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.features).toEqual(['-liga', 'kern'])
  // Clearing the field removes the optional key entirely.
  tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onChange({ currentTarget: { value: '' } })
  tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onBlur()
  expect(JSON.stringify(f.editor.state.doc.nodes[f.text.id].textStyle)).not.toContain('"features"')
})

test('variable axis slider drag is one undo step and preserves each selected layer’s other axes (#4453)', async () => {
  const spy = vi.spyOn(fontFvar, 'parseEmbeddedFontVariations').mockReturnValue({
    axes: [{ tag: 'wdth', name: 'Width', min: 50, default: 100, max: 200, hidden: false }],
    instances: [],
  })
  try {
    await loadFontFixture()
    const doc = blank('Axes')
    const a = node('text', 0, 0, 200, 40), b = node('text', 0, 60, 200, 40)
    a.text = 'A'; b.text = 'B'
    a.textStyle = { ...defaultTextStyle(), variations: [{ tag: 'wdth', value: 100 }, { tag: 'opsz', value: 14 }] }
    b.textStyle = { ...defaultTextStyle(), variations: [{ tag: 'slnt', value: -8 }] }
    doc.nodes[a.id] = a; doc.nodes[b.id] = b; doc.pages[0].children = [a.id, b.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const h = harness()
    const renderMulti = () => h.render(() => TextStylePanel({ editor, node: editor.state.doc.nodes[a.id], ids: [a.id, b.id] }))
    const slider = (tree: any) => find(tree, (el: any) => el?.props?.['data-testid'] === 'fvar-axis-slider-wdth')
    const before = editor.state.doc
    let tree = renderMulti()
    slider(tree).props.onPointerDown({ button: 0, isPrimary: true, pointerId: 9, preventDefault() {}, stopPropagation() {}, currentTarget: { setPointerCapture() {} } })
    expect(editor.interactionActive).toBe(true)
    tree = renderMulti()
    slider(tree).props.onChange({ currentTarget: { value: '120' } })
    tree = renderMulti()
    slider(tree).props.onChange({ currentTarget: { value: '150' } })
    expect(editor.state.doc.nodes[a.id].textStyle?.variations).toEqual([{ tag: 'wdth', value: 150 }, { tag: 'opsz', value: 14 }])
    expect(editor.state.doc.nodes[b.id].textStyle?.variations).toEqual([{ tag: 'slnt', value: -8 }, { tag: 'wdth', value: 150 }])
    tree = renderMulti()
    slider(tree).props.onPointerUp({ pointerId: 9 })
    expect(editor.interactionActive).toBe(false)
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
    // Cancelling the drag abandons the preview without a history entry.
    tree = renderMulti()
    slider(tree).props.onPointerDown({ button: 0, isPrimary: true, pointerId: 10, preventDefault() {}, stopPropagation() {}, currentTarget: { setPointerCapture() {} } })
    tree = renderMulti()
    slider(tree).props.onChange({ currentTarget: { value: '180' } })
    tree = renderMulti()
    slider(tree).props.onPointerCancel({ pointerId: 10 })
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { spy.mockRestore() }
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
  expect(JSON.stringify(tree, (k, v) => k === 'editor' ? undefined : v)).toContain('wght 由字重字段控制')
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

test('#4500 ending truncation with max lines keeps Fill width and Hug height in auto layout', async () => {
  await loadFontFixture()
  const doc = blank('4500 truncation hug')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 120, 300)
  frame.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 0, 0, 0] }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug' }
  const text = node('text', 0, 0, 120, 240)
  text.text = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau'
  text.textStyle = { ...defaultTextStyle(), wrap: true }
  text.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }
  frame.children = [text.id]
  doc.nodes[frame.id] = frame
  doc.nodes[text.id] = text
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const before = kernelLayout(editor.state.doc).nodes[text.id].height
  const h = harness()
  const renderPanel = () => h.render(() =>
    TextStylePanel({ editor, node: editor.state.doc.nodes[text.id], ids: [text.id] }),
  )
  find(renderPanel(), byLabel('末尾截断')).props.onChange({ target: { checked: true } })
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fill', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
  find(renderPanel(), byLabel('限制行数')).props.onChange({ target: { checked: true } })
  renderPanel()
  find(renderPanel(), (el: any) => el?.props?.label === '最大行数').props.onChange(2)
  expect(editor.state.doc.nodes[text.id].textStyle).toMatchObject({ truncation: 'ending', maxLines: 2 })
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fill', height: 'hug' })
  const laidOut = kernelLayout(editor.state.doc).nodes[text.id]
  expect(kernelTextLayout(laidOut).lines.length).toBe(2)
  expect(laidOut.height).toBeLessThan(before)
  expect(validateDocument(structuredClone(editor.state.doc))).toBeTruthy()
})

test('#4500 switching text sizing back to auto height preserves Fill container width', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.updateProperties([f.text.id], (n) => {
    n.text = 'Responsive auto height copy'
    n.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    n.textStyle = { ...defaultTextStyle(), ...n.textStyle, wrap: true }
  }, '修改文字排版')
  const tree = h.render(() => TextSizingControls({ editor: f.editor, nodes: [f.editor.state.doc.nodes[f.text.id]] }))
  const group = find(tree, byLabel('文字尺寸模式'))
  expect(group.props.role).toBe('radiogroup')
  const fixedBtn = find(tree, (el: any) => el?.props?.['data-sizing-mode'] === 'fixed')
  expect(fixedBtn.props['aria-checked']).toBe(true)
  find(tree, (el: any) => el?.props?.['data-sizing-mode'] === 'height').props.onClick()
  expect(f.editor.state.doc.nodes[f.text.id].sizing).toMatchObject({ width: 'fill', height: 'hug' })
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.wrap).toBe(true)
  expect(validateDocument(structuredClone(f.editor.state.doc))).toBeTruthy()
})

test('#4500 HarfBuzz feature syntax commits and whole-layer toggles clear run feature overrides', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  let tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onChange({ currentTarget: { value: '+smcp, salt=2, liga=off' } })
  tree = panel(f, h)
  find(tree, byLabel('OpenType 特性')).props.onBlur()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.features).toEqual(['+smcp', 'salt=2', 'liga=off'])
  expect(hasPendingEdits(f.editor)).toBe(false)
  expect(validateDocument(structuredClone(f.editor.state.doc))).toBeTruthy()
  f.editor.updateProperties([f.text.id], (n) => {
    n.text = 'OpenType'
    n.textRuns = [{ start: 0, end: 8, features: ['tnum'] }]
    n.textStyle = { ...defaultTextStyle(), ...n.textStyle, features: ['smcp'] }
  }, '准备富文本')
  tree = panel(f, h)
  find(tree, (el: any) => el?.props?.['data-opentype-tag'] === 'zero').props.onClick()
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.features).toEqual(['smcp', 'zero'])
  expect(f.editor.state.doc.nodes[f.text.id].textRuns?.[0].features).toBeUndefined()
  expect(validateDocument(structuredClone(f.editor.state.doc))).toBeTruthy()
})

test('writing mode toggles vertical and clearing returns to the unset default', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  let tree = panel(f, h)
  find(tree, byLabel('文字排版走向')).props.onChange('vertical')
  expect(f.editor.state.doc.nodes[f.text.id].textStyle?.writingMode).toBe('vertical')
  tree = panel(f, h)
  expect(find(tree, byLabel('文字排版走向')).props.value).toBe('vertical')
  find(tree, byLabel('文字排版走向')).props.onChange('horizontal')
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
  control().props.onChange('title')
  expect(node().text).toBe(text)
  expect(node().textStyle?.textCase).toBe('title')
  expect(node().textRuns).toEqual([{ start: 0, end: 5, weight: 700 }])
  expect(validateDocument(f.editor.state.doc).nodes[f.text.id].textStyle?.textCase).toBe('title')
  expect(control().props.value).toBe('title')

  control().props.onChange('original')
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
  expect(JSON.stringify(tree, (k, v) => k === 'editor' ? undefined : v)).toContain('missing 不存在')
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

test('variationsIssue rejects empty values, duplicate tags, and out-of-range numbers (#2657)', () => {
  expect(variationsIssue([{ tag: 'wdth', value: '' }])).toContain('数值')
  expect(variationsIssue([{ tag: 'wdth', value: '   ' }])).toContain('数值')
  expect(variationsIssue([{ tag: 'wdth', value: '100' }, { tag: 'wdth', value: '75' }])).toContain('重复')
  expect(variationsIssue([{ tag: 'wdth', value: '99999' }])).toContain('数值')
  expect(variationsIssue([{ tag: 'slnt', value: '-10001' }])).toContain('数值')
  expect(variationsIssue([{ tag: 'slnt', value: '-10' }])).toBe('')
})

test('multi-select OpenType, variations, fallbacks, paragraph edits, partial italic, wrap fill, and truncation shared-style detach (#2657)', async () => {
  const dejavuBytes = new Uint8Array(await readFile(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)))
  const smallFontData = Buffer.from(dejavuBytes).toString('base64')
  const doc = blank()
  doc.schemaVersion = 27
  doc.fonts = {
    font1: { family: 'Custom Sans', data: smallFontData },
    font2: { family: 'Custom Mono', data: smallFontData },
  }
  doc.designSystem = emptySystem()
  doc.designSystem.styles.sharedText = { name: 'Shared Body', kind: 'text', value: defaultTextStyle() }

  const n1 = node('text', 0, 0, 200, 40)
  n1.text = 'Hello World'
  n1.textStyle = {
    ...defaultTextStyle(),
    features: ['smcp'],
    variations: [{ tag: 'wdth', value: 110 }],
    fallbacks: ['font1'],
  }
  n1.textRuns = [{ start: 0, end: 5, italic: true }]
  n1.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }

  const n2 = node('text', 0, 60, 200, 40)
  n2.text = 'Second Line'
  n2.textStyle = {
    ...defaultTextStyle(),
    features: ['tnum'],
    variations: [{ tag: 'opsz', value: 24 }],
    fallbacks: ['font2'],
  }

  doc.nodes[n1.id] = n1
  doc.nodes[n2.id] = n2
  doc.pages[0].children = [n1.id, n2.id]
  const editor = new Editor(doc)
  editors.push(editor)

  const h = harness()
  const renderMulti = () =>
    h.render(() =>
      TextStylePanel({ editor, node: editor.state.doc.nodes[n1.id], ids: [n1.id, n2.id] }),
    )

  // Partial italic run (0..5 of 11 chars) must NOT report whole-layer activeItalic = true.
  let tree = renderMulti()
  const picker = find(tree, (el) => typeof el?.props?.activeItalic === 'boolean')
  expect(picker.props.activeItalic).toBe(false)

  // Clicking OpenType chip "zero" in multi-select preserves n1's smcp AND n2's tnum.
  const zeroChip = find(tree, (el) => el?.props?.['data-opentype-tag'] === 'zero')
  expect(zeroChip).toBeTruthy()
  zeroChip.props.onClick()
  expect(editor.state.doc.nodes[n1.id].textStyle?.features).toEqual(['smcp', 'zero'])
  expect(editor.state.doc.nodes[n2.id].textStyle?.features).toEqual(['tnum', 'zero'])

  // Paragraph alignment update applies to ALL selected nodes, not just ids[0].
  tree = renderMulti()
  find(tree, byLabel('段落对齐')).props.onChange('center')
  expect(editor.state.doc.nodes[n1.id].textRuns?.some(r => r.paragraph?.align === 'center')).toBe(true)
  expect(editor.state.doc.nodes[n2.id].textRuns?.some(r => r.paragraph?.align === 'center')).toBe(true)

  // Adding a variation axis in multi-select merges without clobbering n2's existing opsz axis.
  tree = renderMulti()
  find(tree, byLabel('添加变体轴')).props.onClick()
  tree = renderMulti()
  find(tree, byLabel('变体轴标签 2')).props.onChange({ currentTarget: { value: 'slnt' } })
  tree = renderMulti()
  // Blurring while value is still empty must NOT commit value: 0.
  const beforeEmptyBlur = editor.state.doc
  find(tree, byLabel('变体轴标签 2')).props.onBlur()
  expect(editor.state.doc).toBe(beforeEmptyBlur)
  find(tree, byLabel('变体轴数值 2')).props.onChange({ currentTarget: { value: '-8' } })
  tree = renderMulti()
  find(tree, byLabel('变体轴数值 2')).props.onBlur()
  expect(editor.state.doc.nodes[n1.id].textStyle?.variations).toEqual([{ tag: 'wdth', value: 110 }, { tag: 'slnt', value: -8 }])
  expect(editor.state.doc.nodes[n2.id].textStyle?.variations).toEqual([{ tag: 'opsz', value: 24 }, { tag: 'slnt', value: -8 }])

  // Editing fallbacks in multi-select merges delta instead of overwriting n2's font2.
  tree = renderMulti()
  find(tree, byLabel('后备字体')).props.onChange({ currentTarget: { value: 'font1, default' } })
  tree = renderMulti()
  find(tree, byLabel('后备字体')).props.onBlur()
  expect(editor.state.doc.nodes[n1.id].textStyle?.fallbacks).toEqual(['font1', 'default'])
  expect(editor.state.doc.nodes[n2.id].textStyle?.fallbacks).toEqual(['font2', 'default'])

  // Toggling wrap checkbox preserves sizing.width === 'fill' instead of clobbering to 'fixed'.
  tree = renderMulti()
  const wrapCheck = find(tree, (el) => el?.type === 'input' && el?.props?.type === 'checkbox' && el?.props?.checked === editor.state.doc.nodes[n1.id].textStyle?.wrap)
  expect(wrapCheck).toBeTruthy()
  wrapCheck.props.onChange({ target: { checked: false } })
  expect(editor.state.doc.nodes[n1.id].sizing?.width).toBe('fill')
  tree = renderMulti()
  const wrapCheckOn = find(tree, (el) => el?.type === 'input' && el?.props?.type === 'checkbox' && el?.props?.checked === false)
  wrapCheckOn.props.onChange({ target: { checked: true } })
  expect(editor.state.doc.nodes[n1.id].sizing?.width).toBe('fill')

  // Toggling truncation checkbox detaches Figma shared textStyle and preserves sizing.width === 'fill'.
  editor.updateProperties([n1.id], (n) => {
    n.styleRefs = { textStyle: 'sharedText' }
    n.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }
  }, 'restore shared style')
  tree = renderMulti()
  const truncCheck = find(tree, byLabel('末尾截断'))
  expect(truncCheck).toBeTruthy()
  truncCheck.props.onChange({ target: { checked: true } })
  expect(editor.state.doc.nodes[n1.id].textStyle?.truncation).toBe('ending')
  expect(editor.state.doc.nodes[n1.id].sizing?.width).toBe('fill')
  expect(editor.state.doc.nodes[n1.id].styleRefs?.textStyle).toBeUndefined()

  h.unmount()
})

test('letter spacing unit persists across selections per layout and multi-select % uses each layer font size', async () => {
  await loadFontFixture()
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', letterSpacingUnits: { figma: 'px', sketch: 'px' } })
  const byFieldLabel = (label: string) => (el: any) => el?.props?.label === label
  try {
    const f = fixture(), h = harness(), h2 = harness()
    let tree = panel(f, h)
    const unit = find(tree, (el: any) => el?.type === MenuSelect && el?.props?.testId === 'letter-spacing-unit')!
    unit.props.onChange('percent')
    tree = panel(f, h)
    expect(find(tree, byFieldLabel('字间距（%）'))).toBeTruthy()
    // A remounted panel (selection change) keeps the chosen unit.
    expect(find(panel(f, h2), byFieldLabel('字间距（%）'))).toBeTruthy()
    // Sketch keeps its own unit preference.
    interfacePreference.set({ uiMode: 'sketch' })
    expect(find(panel(f, h), byFieldLabel('字间距'))).toBeTruthy()
    interfacePreference.set({ uiMode: 'figma' })

    const doc = blank('Multi spacing')
    const a = node('text', 0, 0, 100, 40), b = node('text', 0, 60, 100, 40)
    a.text = 'A'; b.text = 'B'; a.fontSize = 20; b.fontSize = 10
    a.textStyle = defaultTextStyle(); b.textStyle = defaultTextStyle()
    doc.nodes[a.id] = a; doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const multiTree = h.render(() => TextStylePanel({ editor, node: editor.state.doc.nodes[a.id], ids: [a.id, b.id] }))
    const percentField = find(multiTree, byFieldLabel('字间距（%）'))!
    percentField.props.onChange(10)
    expect(editor.state.doc.nodes[a.id].textStyle?.letterSpacing).toBe(2)
    expect(editor.state.doc.nodes[b.id].textStyle?.letterSpacing).toBe(1)
    h.unmount(); h2.unmount()
  } finally {
    interfacePreference.set({
      uiMode: previous.uiMode,
      letterSpacingUnits: previous.letterSpacingUnits,
    })
  }
})

test('#5191 Figma decoration toggles preserve every text run and apply across the whole layer', async () => {
  await loadFontFixture()
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const f = fixture(), h = harness()
  try {
    f.editor.updateProperties([f.text.id], n => {
      n.text = 'Hello World'
      n.textRuns = [
        { start: 0, end: 5, weight: 700 },
        { start: 5, end: 11, color: '#ff0000' },
      ]
    }, '富文本装饰分段')
    const button = (label: string) => find(panel(f, h), byLabel(label))
    const runs = () => f.editor.state.doc.nodes[f.text.id].textRuns!
    expect(button('下划线').props['aria-pressed']).toBe(false)
    button('下划线').props.onClick()
    expect(runs()).toHaveLength(2)
    expect(runs()[0]).toMatchObject({ start: 0, end: 5, weight: 700, underline: true })
    expect(runs()[1]).toMatchObject({ start: 5, end: 11, color: '#ff0000', underline: true })
    expect(button('下划线').props['aria-pressed']).toBe(true)

    button('下划线').props.onClick()
    expect(runs()).toHaveLength(2)
    expect(runs()[0]).toMatchObject({ start: 0, end: 5, weight: 700 })
    expect(runs()[1]).toMatchObject({ start: 5, end: 11, color: '#ff0000' })
    expect(runs().some(run => run.underline)).toBe(false)

    button('删除线').props.onClick()
    expect(runs()).toHaveLength(2)
    expect(runs()[0]).toMatchObject({ start: 0, end: 5, weight: 700, strikethrough: true })
    expect(runs()[1]).toMatchObject({ start: 5, end: 11, color: '#ff0000', strikethrough: true })
    expect(button('删除线').props['aria-pressed']).toBe(true)

    button('无装饰').props.onClick()
    expect(runs()).toHaveLength(2)
    expect(runs()[0]).toMatchObject({ start: 0, end: 5, weight: 700 })
    expect(runs()[1]).toMatchObject({ start: 5, end: 11, color: '#ff0000' })
    expect(runs().some(run => run.underline || run.strikethrough)).toBe(false)
    expect(button('无装饰').props['aria-pressed']).toBe(true)
  } finally {
    interfacePreference.set({ uiMode: previous.uiMode, locale: previous.locale })
    h.unmount()
  }
})

test('auto line height keeps the numeric field mounted and editable', async () => {
  await loadFontFixture()
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma' })
  try {
    const f = fixture(), h = harness()
    f.editor.updateProperties([f.text.id], (n) => {
      n.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineHeight: 1.35 }
    }, 'auto line height')
    const tree = panel(f, h)
    const field = find(tree, (el: any) => el?.props?.label === '行高（%）')!
    expect(field).toBeTruthy()
    expect(field.props.displayText).toBe('自动')
    expect(field.props.value).toBe(135)
    field.props.onChange(180)
    const style = f.editor.state.doc.nodes[f.text.id].textStyle!
    expect(style.lineHeightAuto).toBe(false)
    expect(style.lineHeight).toBeCloseTo(1.8, 6)
    expect(find(panel(f, h), (el: any) => el?.props?.label === '行高（%）')!.props.value).toBe(180)
    h.unmount()
  } finally {
    interfacePreference.set({ uiMode: previous.uiMode })
  }
})

test('#5839 underline and strikethrough toggles stay independent', async () => {
  await loadFontFixture()
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const f = fixture(), h = harness()
  try {
    f.editor.updateProperties([f.text.id], n => {
      n.text = 'Hello World'
      n.textRuns = [{ start: 0, end: 5, weight: 700 }, { start: 5, end: 11, color: '#ff0000' }]
    }, '富文本装饰分段')
    const button = (label: string) => find(panel(f, h), byLabel(label))
    const runs = () => f.editor.state.doc.nodes[f.text.id].textRuns!
    button('下划线').props.onClick()
    button('删除线').props.onClick()
    expect(runs()[0]).toMatchObject({ underline: true, strikethrough: true, weight: 700 })
    expect(runs()[1]).toMatchObject({ underline: true, strikethrough: true, color: '#ff0000' })
    expect(button('下划线').props['aria-pressed']).toBe(true)
    expect(button('删除线').props['aria-pressed']).toBe(true)
    button('下划线').props.onClick()
    expect(runs().some(run => run.underline)).toBe(false)
    expect(runs().every(run => run.strikethrough === true)).toBe(true)
    button('删除线').props.onClick()
    expect(runs().some(run => run.underline || run.strikethrough)).toBe(false)
  } finally {
    interfacePreference.set({ uiMode: previous.uiMode, locale: previous.locale })
    h.unmount()
  }
})

test('#5879 default Noto shows the wght slider when the parser returns no variations', async () => {
  await loadFontFixture()
  const spy = vi.spyOn(fontFvar, 'parseEmbeddedFontVariations').mockReturnValue({ axes: [], instances: [] })
  try {
    const f = fixture(), h = harness()
    const slider = () => find(panel(f, h), (el: any) => el?.props?.['data-testid'] === 'fvar-axis-slider-wght')
    const control = slider()
    expect(control).toBeTruthy()
    expect(control.props.value).toBe(400)
    control.props.onChange({ currentTarget: { value: '700' } })
    expect(f.editor.state.doc.nodes[f.text.id].textStyle?.weight).toBe(700)
    expect(slider().props.value).toBe(700)
    h.unmount()
  } finally {
    spy.mockRestore()
  }
})

test('#6061 mixed rich text shows Mixed for font family, style, spacing, line height and alignment', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  f.editor.updateProperties([f.text.id], (n) => {
    n.text = 'Hello World'
    n.textStyle = { ...defaultTextStyle(), fontId: 'font1', weight: 400, italic: false, letterSpacing: 1, lineHeight: 1.35, align: 'start' }
    n.textRuns = [
      { start: 0, end: 5, fontId: 'default', weight: 700, italic: true, letterSpacing: 2, lineHeight: 2,
        paragraph: { align: 'center', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 0, indent: 0 } },
      { start: 5, end: 11 },
    ]
  }, 'mixed rich text')
  const tree = panel(f, h)
  const fontPicker = find(tree, (el: any) => el?.props?.activeFontId === 'font1' && el?.props?.docFonts)
  expect(fontPicker?.props?.mixed).toBe(true)
  const stylePicker = find(tree, (el: any) => el?.props?.mixed === true && typeof el?.props?.onSelectResolved === 'function' && typeof el?.props?.onImportFiles !== 'function')
  expect(stylePicker?.props?.mixed).toBe(true)
  const letterSpacing = find(tree, (el: any) => el?.props?.label === '字间距')
  expect(letterSpacing?.props?.value).toBeUndefined()
  expect(letterSpacing?.props?.bases?.length).toBeGreaterThan(1)
  const lineHeight = find(tree, (el: any) => el?.props?.label === '行高（%）')
  expect(lineHeight?.props?.value).toBeUndefined()
  expect(lineHeight?.props?.bases?.length).toBeGreaterThan(1)
  expect(find(tree, (el: any) => el?.props?.['data-testid'] === 'text-align-mixed')).toBeTruthy()
  h.unmount()
})

test('#5879/#8100 baseline controls and variable axes stay range-aware inside collapsible figma-type-advanced', async () => {
  await loadFontFixture()
  const f = fixture(), h = harness()
  let tree = panel(f, h)
  const insideClosedDetails = (root: any, predicate: (value: any) => boolean, closed = false): boolean => {
    if (!root || typeof root !== 'object') return false
    const nextClosed = closed || (root.type === 'details' && !root.props?.open)
    if (nextClosed && predicate(root)) return true
    for (const child of [root.props?.children].flat(Infinity)) {
      if (insideClosedDetails(child, predicate, nextClosed)) return true
    }
    return false
  }
  const slider = (value: any) => value?.props?.['data-testid'] === 'fvar-axis-slider-wght'
  expect(find(tree, slider)).toBeTruthy()
  // #8100: Figma 126 tucks variable axes and baseline controls inside details.figma-type-advanced.
  expect(insideClosedDetails(tree, slider)).toBe(true)
  const baselineField = () => find(panel(f, h), (el: any) => el?.props?.label === '基线偏移')
  const offsetField = baselineField()
  expect(offsetField).toBeTruthy()
  expect(insideClosedDetails(tree, (el: any) => el?.props?.['data-testid'] === 'text-baseline-row')).toBe(true)
  offsetField.props.onChange(4)
  expect(f.editor.state.doc.nodes[f.text.id].textRuns?.[0]?.baselineOffset).toBe(4)
  tree = panel(f, h)
  expect(baselineField().props.value).toBe(4)
  find(tree, byLabel('上标')).props.onClick()
  expect(f.editor.state.doc.nodes[f.text.id].textRuns?.[0]?.baselineOffset).toBeGreaterThan(0)
  tree = panel(f, h)
  find(tree, byLabel('下标')).props.onClick()
  expect(f.editor.state.doc.nodes[f.text.id].textRuns?.[0]?.baselineOffset).toBeLessThan(0)
  tree = panel(f, h)
  find(tree, byLabel('使用默认基线')).props.onClick()
  expect(f.editor.state.doc.nodes[f.text.id].textRuns?.[0]?.baselineOffset).toBeUndefined()
  h.unmount()
})
