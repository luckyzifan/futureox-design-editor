// @vitest-environment jsdom
// Regression contract for #3488 #3489 #3490 #3491: the Sketch smart-layout,
// text-style, text-sizing, Figma typography, parent-frame constraint and
// auto-layout dropdowns open as the app listbox instead of the OS-drawn native
// select popup. These assertions pin rendered DOM structure, document edits and
// the production CSS cascade only; jsdom has no layout engine and no real Linux
// Electron window was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Inspector } from './Inspector'
import { LayoutPanel } from './LayoutPanel'
import { readSketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { createSketchTextStyle } from './sketch-text-style'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const sheet = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function show(ui: ReactNode) {
  if (root) await act(async () => root?.unmount())
  document.body.replaceChildren()
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<>{ui}</>) })
  return host
}

const inspectorUi = (instance: Editor) =>
  <PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>

/** LayoutPanel is a pure view; Inspector re-renders it from its panel snapshot. */
function LiveLayoutPanel({ instance, id, uiMode }: { instance: Editor; id: string; uiMode: 'figma' | 'sketch' }) {
  useSyncExternalStore(instance.subscribe, instance.panelSnapshot)
  return <PendingEditContext.Provider value={instance}>
    <LayoutPanel editor={instance} node={instance.state.doc.nodes[id]} ids={[id]} uiMode={uiMode} />
  </PendingEditContext.Provider>
}

// The text panel embeds the font management panel (out of scope), so covered
// controls are asserted by label/test id and by the source contract below.
const textPanelCovered = [
  'select[aria-label="行高模式"]', 'select[aria-label="文本垂直对齐"]', 'select[data-testid="letter-spacing-unit"]',
  'select[data-testid="text-leading-trim"]', 'select[aria-label="换行方式"]', 'select[aria-label="列表样式"]',
  'select[aria-label="文字方向"]', 'select[aria-label="文字大小写"]', 'select[aria-label="文字排版走向"]',
  'select[aria-label="选择段落"]', 'select[aria-label="段落对齐"]', 'select[aria-label="本段列表样式"]',
  'select[data-testid="fvar-instance-select"]',
].join(', ')

function click(element: Element) {
  act(() => { (element as HTMLElement).click() })
}

const options = (menu: ParentNode) =>
  [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [option.dataset.value, option.textContent])

async function choose(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(trigger, label).not.toBeNull()
  expect(trigger!.getAttribute('aria-haspopup'), label).toBe('listbox')
  expect(trigger!.classList.contains('menu-select-trigger'), label).toBe(true)
  await act(async () => { trigger!.click() })
  const menu = document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
  expect(menu, label).not.toBeNull()
  expect(menu!.classList.contains('menu-select-menu'), label).toBe(true)
  expect(menu!.style.position, label).toBe('fixed')
  expect(menu!.querySelector('select'), label).toBeNull()
  const option = menu!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${label}=${value}`).not.toBeNull()
  expect(option!.disabled, `${label}=${value}`).toBe(false)
  await act(async () => { option!.click() })
  expect(document.querySelector(`[role="listbox"][aria-label="${label}"]`), label).toBeNull()
}

test('#3488 Sketch smart layout, character style, text sizing and text dropdowns are app listboxes', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('3488 sketch')
  const frame = node('frame', 0, 0, 400, 240)
  const group = node('group', 10, 10, 120, 60)
  const child = node('rectangle', 0, 0, 20, 20)
  const text = node('text', 20, 80, 160, 30)
  text.text = '文本 Title'
  group.children = [child.id]
  frame.children = [group.id, text.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child, [text.id]: text }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([group.id])
  await show(inspectorUi(editor))

  const smartEditor = document.querySelector<HTMLElement>('[data-testid="sketch-smart-layout-editor"]')!
  expect(smartEditor).not.toBeNull()
  expect(smartEditor.querySelectorAll('select')).toHaveLength(0)
  const smart = smartEditor.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')!
  expect(smart).not.toBeNull()
  expect(smart.classList.contains('menu-select-trigger')).toBe(true)
  expect(smart.getAttribute('aria-haspopup')).toBe('listbox')
  expect(smart.dataset.value).toBe('none')
  expect(smart.textContent).toBe('无')
  click(smart)
  const smartMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="智能布局"]')!
  expect(smartMenu.classList.contains('menu-select-menu')).toBe(true)
  expect(smartMenu.style.position).toBe('fixed')
  expect(options(smartMenu)).toEqual([
    ['none', '无'], ['ltr', '从左到右'], ['h-center', '水平居中'], ['rtl', '从右到左'],
    ['ttb', '从上到下'], ['v-center', '垂直居中'], ['btt', '从下到上'],
  ])
  click(smartMenu.querySelector('[role="option"][data-value="h-center"]')!)
  expect(document.querySelector('[role="listbox"][aria-label="智能布局"]')).toBeNull()
  expect(readSketchSmartLayoutDirection(editor.state.doc, editor.state.doc.nodes[group.id])).toBe('h-center')
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')!.dataset.value).toBe('h-center')
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')!.textContent).toBe('水平居中')

  // Text layer: character style, text sizing and text dropdowns.
  await act(async () => editor!.select([text.id]))
  const panel = document.querySelector<HTMLElement>('.text-style-panel')!
  expect(panel).not.toBeNull()
  expect(panel.querySelectorAll(textPanelCovered)).toHaveLength(0)
  expect(panel.querySelector('select.sr-only-typeface-select')).toBeNull()
  const typeface = panel.querySelector<HTMLButtonElement>('button[role="combobox"][data-layer-typeface]')
  expect(typeface).not.toBeNull()
  expect(typeface!.getAttribute('aria-haspopup')).toBe('listbox')
  expect(panel.querySelector('[data-testid="figma-font-picker-trigger"][aria-haspopup="dialog"]')).not.toBeNull()
  const currentTypeface = typeface!.dataset.value
  expect(currentTypeface).toBe(editor.state.doc.nodes[text.id].textStyle?.fontId ?? 'default')
  click(typeface!)
  const typefaceList = typeface!.ownerDocument.getElementById(typeface!.getAttribute('aria-controls')!)
  expect(typefaceList?.getAttribute('role')).toBe('listbox')
  const currentFontOption = [...typefaceList!.querySelectorAll<HTMLButtonElement>('[role="option"]:not([aria-disabled="true"])')]
    .find(option => option.dataset.value === currentTypeface)
  expect(currentFontOption).toBeDefined()
  click(currentFontOption!)
  expect(editor.state.doc.nodes[text.id].textStyle?.fontId ?? 'default').toBe(currentTypeface)
  const sizing = document.querySelector<HTMLElement>('.text-sizing-axes')!
  expect(sizing).not.toBeNull()
  expect(sizing.querySelectorAll('select')).toHaveLength(0)
  for (const label of ['宽度模式', '高度模式']) {
    const trigger = sizing.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    expect(trigger, label).not.toBeNull()
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.classList.contains('menu-select-trigger')).toBe(true)
  }
  const styleLayer = document.querySelector<HTMLElement>('[data-testid="sketch-text-style"]')!
  expect(styleLayer).not.toBeNull()
  expect(styleLayer.querySelectorAll('select')).toHaveLength(0)
  const styleTrigger = styleLayer.querySelector<HTMLButtonElement>('[data-testid="sketch-text-style-select"]')!
  expect(styleTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(styleTrigger.dataset.value).toBe('')
  expect(styleTrigger.textContent).toBe('无字符样式')

  // Width Fit updates sizing and wrap mode.
  click(sizing.querySelector<HTMLButtonElement>('button[aria-label="宽度模式"]')!)
  const widthMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="宽度模式"]')!
  expect(options(widthMenu)).toEqual([['fixed', '固定'], ['hug', '适应']])
  click(widthMenu.querySelector('[role="option"][data-value="hug"]')!)
  expect(editor.state.doc.nodes[text.id].sizing?.width).toBe('hug')
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(false)

  // Creating and detaching a character style stays on the same history path.
  let styleId: string | null = null
  await act(async () => { styleId = createSketchTextStyle(editor!, '标题样式') })
  expect(styleId).toBeTruthy()
  const linkedTrigger = document.querySelector<HTMLButtonElement>('[data-testid="sketch-text-style-select"]')!
  expect(linkedTrigger.dataset.value).toBe(styleId)
  expect(linkedTrigger.textContent).toBe('标题样式')
  click(linkedTrigger)
  const styleMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="字符样式"]')!
  expect(options(styleMenu)).toEqual([['', '无字符样式'], [styleId, '标题样式']])
  click(styleMenu.querySelector('[role="option"][data-value=""]')!)
  expect(editor.state.doc.nodes[text.id].styleRefs?.textStyle).toBeUndefined()

  // Line height unit, letter spacing unit and vertical align.
  click(panel.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!)
  const lineMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="行高模式"]')!
  expect(options(lineMenu)).toEqual([['auto', '自动'], ['percent', '%'], ['pixels', 'px']])
  click(lineMenu.querySelector('[role="option"][data-value="pixels"]')!)
  expect(editor.state.doc.nodes[text.id].textStyle?.lineHeightPixels).toBeGreaterThan(0)
  expect(editor.state.doc.nodes[text.id].textStyle?.lineBoxBaseline).toBeUndefined()
  expect(editor.state.doc.nodes[text.id].textStyle?.lineHeightAuto).toBe(false)
  expect(panel.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!.dataset.value).toBe('pixels')
  expect(panel.querySelector('input[aria-label="行高（px）"]')).not.toBeNull()

  click(panel.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!)
  const unitMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="字间距单位"]')!
  expect(options(unitMenu)).toEqual([['px', 'px'], ['percent', '%']])
  click(unitMenu.querySelector('[role="option"][data-value="percent"]')!)
  expect(panel.querySelector('input[aria-label="字间距（%）"]')).not.toBeNull()
  expect(panel.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!.dataset.value).toBe('percent')

  click(panel.querySelector<HTMLButtonElement>('button[aria-label="文本垂直对齐"]')!)
  const alignMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="文本垂直对齐"]')!
  expect(options(alignMenu)).toEqual([['top', '顶部'], ['center', '居中'], ['bottom', '底部']])
  click(alignMenu.querySelector('[role="option"][data-value="center"]')!)
  expect(editor.state.doc.nodes[text.id].textStyle?.verticalAlign).toBe('center')
})

test('#3489 #3491 Figma line height, vertical align, letter spacing unit and text sizing use app listboxes', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3489 figma')
  const frame = node('frame', 0, 0, 400, 300)
  const text = node('text', 20, 20, 160, 30)
  text.text = '文本 Title'
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([text.id])
  await show(inspectorUi(editor))

  const covered = [
    'select[aria-label="行高模式"]', 'select[aria-label="文本垂直对齐"]', 'select[aria-label="文字尺寸模式"]',
    'select[data-testid="letter-spacing-unit"]', 'select[data-testid="text-leading-trim"]',
  ]
  expect(document.querySelectorAll(covered.join(', '))).toHaveLength(0)
  const panel = document.querySelector<HTMLElement>('.text-style-panel')!
  expect(panel).not.toBeNull()
  expect(panel.querySelectorAll(textPanelCovered)).toHaveLength(0)
  for (const label of ['行高模式', '文本垂直对齐']) {
    const trigger = panel.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    expect(trigger, label).not.toBeNull()
    expect(trigger.classList.contains('menu-select-trigger')).toBe(true)
  }
  const unitTrigger = panel.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!
  expect(unitTrigger.getAttribute('aria-haspopup')).toBe('listbox')

  click(panel.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!)
  const lineMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="行高模式"]')!
  expect(options(lineMenu)).toEqual([['auto', '自动'], ['percent', '%'], ['pixels', 'px']])
  click(lineMenu.querySelector('[role="option"][data-value="pixels"]')!)
  expect(editor.state.doc.nodes[text.id].textStyle?.lineHeightPixels).toBeGreaterThan(0)
  expect(editor.state.doc.nodes[text.id].textStyle?.lineBoxBaseline).toBe('figma-pixel-leading')
  expect(panel.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!.dataset.value).toBe('pixels')
  expect(panel.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!.textContent).toBe('px')

  click(panel.querySelector<HTMLButtonElement>('button[aria-label="文本垂直对齐"]')!)
  const alignMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="文本垂直对齐"]')!
  expect(options(alignMenu)).toEqual([['top', '顶部'], ['center', '居中'], ['bottom', '底部']])
  click(alignMenu.querySelector('[role="option"][data-value="bottom"]')!)
  expect(editor.state.doc.nodes[text.id].textStyle?.verticalAlign).toBe('bottom')

  click(panel.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!)
  const unitMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="字间距单位"]')!
  expect(options(unitMenu)).toEqual([['px', 'px'], ['percent', '%']])
  click(unitMenu.querySelector('[role="option"][data-value="percent"]')!)
  expect(panel.querySelector('input[aria-label="字间距（%）"]')).not.toBeNull()
  expect(panel.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!.dataset.value).toBe('percent')

  const textSizing = document.querySelector<HTMLElement>('[data-testid="figma-text-sizing-segmented"][aria-label="文字尺寸模式"]')!
  expect(textSizing).not.toBeNull()
  expect(textSizing.getAttribute('role')).toBe('radiogroup')
  const sizingRadios = [...textSizing.querySelectorAll<HTMLButtonElement>('button[role="radio"]')]
  expect(sizingRadios.map(btn => [btn.dataset.sizingMode, btn.getAttribute('aria-label')])).toEqual([
    ['width', '自动宽度'],
    ['height', '自动高度'],
    ['fixed', '固定尺寸'],
  ])
  click(textSizing.querySelector<HTMLButtonElement>('button[data-sizing-mode="height"]')!)
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
  expect(document.querySelector<HTMLButtonElement>('[data-testid="figma-text-sizing-segmented"] button[data-sizing-mode="height"]')!.getAttribute('aria-checked')).toBe('true')
})

test('#3490 Figma parent-frame constraint selects are app listboxes and update constraints', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3490 constraints')
  const frame = node('frame', 0, 0, 400, 300)
  const text = node('text', 20, 20, 160, 30)
  text.text = '文本 Title'
  text.constraints = { horizontal: 'scale', vertical: 'center' }
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([text.id])
  await show(inspectorUi(editor))

  expect(document.querySelectorAll('select[aria-label="水平约束"], select[aria-label="垂直约束"]')).toHaveLength(0)
  const disclosure = document.querySelector<HTMLElement>('.figma-constraints-disclosure')!
  expect(disclosure).not.toBeNull()
  expect(disclosure.querySelectorAll('select')).toHaveLength(0)
  const horizontal = disclosure.querySelector<HTMLButtonElement>('button[aria-label="水平约束"]')!
  const vertical = disclosure.querySelector<HTMLButtonElement>('button[aria-label="垂直约束"]')!
  expect(horizontal).not.toBeNull()
  expect(vertical).not.toBeNull()
  expect(horizontal.getAttribute('aria-haspopup')).toBe('listbox')
  expect(horizontal.classList.contains('menu-select-trigger')).toBe(true)
  expect(horizontal.dataset.value).toBe('scale')
  expect(horizontal.textContent).toBe('比例缩放')
  expect(vertical.dataset.value).toBe('center')
  expect(vertical.textContent).toBe('居中')

  click(horizontal)
  const hMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="水平约束"]')!
  expect(hMenu.classList.contains('menu-select-menu')).toBe(true)
  expect(hMenu.style.position).toBe('fixed')
  expect(options(hMenu)).toEqual([
    ['start', '左侧'], ['center', '居中'], ['end', '右侧'], ['stretch', '左右拉伸'], ['scale', '比例缩放'],
  ])
  click(hMenu.querySelector('[role="option"][data-value="stretch"]')!)
  expect(editor.state.doc.nodes[text.id].constraints?.horizontal).toBe('stretch')
  expect(document.querySelector<HTMLButtonElement>('.figma-constraints-disclosure button[aria-label="水平约束"]')!.textContent).toBe('左右拉伸')

  click(document.querySelector<HTMLButtonElement>('.figma-constraints-disclosure button[aria-label="垂直约束"]')!)
  const vMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="垂直约束"]')!
  expect(options(vMenu)).toEqual([
    ['start', '顶部'], ['center', '居中'], ['end', '底部'], ['stretch', '上下拉伸'], ['scale', '比例缩放'],
  ])
  click(vMenu.querySelector('[role="option"][data-value="scale"]')!)
  expect(editor.state.doc.nodes[text.id].constraints?.vertical).toBe('scale')
})

test('#3488 #3490 LayoutPanel auto-layout and constraint selects are app listboxes', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3488 layout')
  const outer = node('frame', 0, 0, 600, 400)
  const frame = node('frame', 0, 0, 300, 200)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true }
  outer.children = [frame.id]
  doc.nodes = { [outer.id]: outer, [frame.id]: frame }
  doc.pages[0].children = [outer.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  const host = await show(<LiveLayoutPanel instance={editor} id={frame.id} uiMode="figma" />)
  const panel = host.querySelector<HTMLElement>('.layout-panel')!
  expect(panel).not.toBeNull()
  expect(panel.querySelectorAll('select')).toHaveLength(0)
  for (const label of ['宽度模式', '高度模式', '换行间距模式', '排列方式', '重叠顺序', '主轴分布', '交叉轴对齐']) {
    const trigger = panel.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    expect(trigger, label).not.toBeNull()
    expect(trigger!.classList.contains('menu-select-trigger'), label).toBe(true)
    expect(trigger!.getAttribute('aria-haspopup'), label).toBe('listbox')
  }
  expect(panel.querySelector<HTMLButtonElement>('button[aria-label="换行间距模式"]')!.dataset.value).toBe('fixed')
  await choose('换行间距模式', 'space-between')
  expect(editor.state.doc.nodes[frame.id].layout?.alignContent).toBe('space-between')
  expect(panel.querySelector<HTMLButtonElement>('button[aria-label="换行间距模式"]')!.dataset.value).toBe('space-between')
  await choose('主轴分布', 'space-around')
  expect(editor.state.doc.nodes[frame.id].layout?.justify).toBe('space-around')
  await choose('交叉轴对齐', 'center')
  expect(editor.state.doc.nodes[frame.id].layout?.align).toBe('center')
  await choose('重叠顺序', 'first-on-top')
  expect(editor.state.doc.nodes[frame.id].layout?.stackingOrder).toBe('first-on-top')
  click(panel.querySelector<HTMLButtonElement>('button[aria-label="排列方式"]')!)
  const arrangeMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="排列方式"]')!
  expect(options(arrangeMenu)).toEqual([['horizontal', '横向'], ['vertical', '纵向'], ['grid', '网格']])
  click(arrangeMenu.querySelector('[role="option"][data-value="vertical"]')!)
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('vertical')

  // Non-embedded LayoutPanel parent-frame constraints.
  await act(async () => root?.unmount())
  editor.dispose()
  const parentFrame = node('frame', 0, 0, 600, 400)
  const child = node('rectangle', 10, 10, 40, 20)
  child.constraints = { horizontal: 'start', vertical: 'start' }
  parentFrame.children = [child.id]
  const constrained = blank('3488 layout constraints')
  constrained.nodes = { [parentFrame.id]: parentFrame, [child.id]: child }
  constrained.pages[0].children = [parentFrame.id]
  editor = new Editor(constrained)
  editor.select([child.id])
  const host2 = await show(<LiveLayoutPanel instance={editor} id={child.id} uiMode="figma" />)
  expect(host2.querySelectorAll('select[aria-label="水平约束"], select[aria-label="垂直约束"]')).toHaveLength(0)
  await choose('水平约束', 'scale')
  await choose('垂直约束', 'center')
  expect(editor.authoredDocument.nodes[child.id].constraints).toMatchObject({ horizontal: 'scale', vertical: 'center' })
})

test('#3488 Sketch flow-item alignment is an app listbox without overflow options', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('3488 sketch flow item')
  const parent = node('frame', 0, 0, 400, 200)
  parent.layout = { ...defaultLayout(), mode: 'horizontal' }
  const item = node('rectangle', 0, 0, 60, 30)
  parent.children = [item.id]
  doc.nodes = { [parent.id]: parent, [item.id]: item }
  doc.pages[0].children = [parent.id]
  editor = new Editor(doc)
  editor.select([item.id])
  const host = await show(<LiveLayoutPanel instance={editor} id={item.id} uiMode="sketch" />)
  expect(host.querySelector('select[aria-label="自身对齐"]')).toBeNull()
  expect(host.querySelector('button[aria-label="自身对齐"]')).not.toBeNull()
  click(host.querySelector<HTMLButtonElement>('button[aria-label="自身对齐"]')!)
  const selfMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="自身对齐"]')!
  expect(options(selfMenu)).toEqual([
    ['auto', '跟随容器'], ['start', '起点'], ['center', '居中'], ['end', '终点'], ['stretch', '拉伸'],
  ])
  click(selfMenu.querySelector('[role="option"][data-value="end"]')!)
  expect(editor.state.doc.nodes[item.id].sizing?.alignSelf).toBe('end')
  await choose('自身对齐', 'auto')
  expect(editor.state.doc.nodes[item.id].sizing?.alignSelf ?? null).toBeNull()

  // Sketch layout advanced selects omit the Figma-only overflow alignments.
  const sketchDoc = blank('3488 sketch layout')
  const frame = node('frame', 0, 0, 300, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  sketchDoc.nodes = { [frame.id]: frame }
  sketchDoc.pages[0].children = [frame.id]
  editor.dispose()
  editor = new Editor(sketchDoc)
  editor.select([frame.id])
  const host2 = await show(<LiveLayoutPanel instance={editor} id={frame.id} uiMode="sketch" />)
  expect(host2.querySelector('select[aria-label="主轴分布"]')).toBeNull()
  expect(host2.querySelector('select[aria-label="交叉轴对齐"]')).toBeNull()
  click(host2.querySelector<HTMLButtonElement>('button[aria-label="主轴分布"]')!)
  const justifyMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="主轴分布"]')!
  expect(options(justifyMenu).map(([value]) => value))
    .toEqual(['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'])
  click(justifyMenu.querySelector('[role="option"][data-value="center"]')!)
  expect(host2.querySelector('button[aria-label="主轴分布"]')?.textContent).toContain('居中')
  // Sketch stores signed overflow alignment while showing plain Center (#4616).
  expect(editor.state.doc.nodes[frame.id].layout?.justify).toBe('unsafe-center')
  expect(editor.state.doc.nodes[frame.id].bindings?.sketchStack).toBe('true')
  click(host2.querySelector<HTMLButtonElement>('button[aria-label="交叉轴对齐"]')!)
  const alignMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="交叉轴对齐"]')!
  expect(options(alignMenu).map(([value]) => value)).toEqual(['start', 'center', 'end', 'stretch'])
  click(alignMenu.querySelector('[role="option"][data-value="stretch"]')!)
  expect(editor.state.doc.nodes[frame.id].layout?.align).toBe('stretch')
})

test('#3488-#3491 listbox CSS keeps the inspector field rows and app menu chrome', () => {
  const styles = sheet('./styles.css')
  expect(declarations(styles, '.menu-select-trigger')).toMatchObject({ 'border-radius': '6px', height: '28px' })
  expect(declarations(styles, '.menu-select-menu')).toMatchObject({ 'border-radius': '8px' })
  expect(declarations(styles, '.text-sizing-axes .menu-select-trigger')).toMatchObject({ width: '100%', 'min-width': '0' })
  expect(declarations(styles, '.sketch-layer-style .menu-select-trigger')).toMatchObject({ width: '100%' })
  expect(declarations(styles, '.text-style-panel .menu-select-trigger')).toMatchObject({ 'max-width': '150px' })
  expect(declarations(styles, '.text-style-panel label:not(.labeled-select) > .menu-select-trigger')).toMatchObject({ flex: '0 1 auto' })
  const figma = sheet('./figma-editor-workspace.css')
  expect(declarations(figma, '.figma-line-height-cell > .menu-select-trigger')).toMatchObject({ flex: '0 0 auto', 'min-width': '34px', height: '28px', gap: '2px' })
  expect(declarations(figma, '.letter-spacing-field-group > .menu-select-trigger')).toMatchObject({ flex: '0 0 auto', 'min-width': '30px', height: '28px' })
  expect(declarations(figma, '.figma-type-align-row > .menu-select-trigger')).toMatchObject({ 'min-width': '72px', height: '28px' })
  expect(declarations(figma, '.figma-constraints-selects .menu-select-trigger')).toMatchObject({ width: '100%', 'min-width': '0' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .inspector .labeled-select .menu-select-trigger'))
    .toMatchObject({ 'min-width': '0', flex: '1 1 72px', 'max-width': '100%' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .inspector .labeled-select select'))
    .toMatchObject({ 'min-width': '0', flex: '1 1 72px', 'max-width': '100%' })
  const sketch = source('./sketch-workspace.css')
  expect(declarations(sheet('./sketch-workspace.css'), '.inspector .sketch-smart-layout-editor .menu-select-trigger')).toMatchObject({ height: 'var(--sketch-row)', 'padding-block': '0' })
  expect(declarations(sheet('./sketch-workspace.css'), '.sketch-layer-style .menu-select-trigger')).toMatchObject({ height: '35px', 'border-radius': '12px' })
  expect(sketch).toContain('.inspector .figma-line-height-cell > .menu-select-trigger')
  expect(sketch).toContain('.inspector .letter-spacing-field-group > .menu-select-trigger')
  expect(sketch).toContain('.inspector .figma-type-align-row > .menu-select-trigger')
  expect(sketch).toContain('.inspector .text-sizing-axes .menu-select-trigger')
  expect(sketch).toContain('.inspector .text-style-panel .menu-select-trigger')
  const textPanelRule = sheet('./sketch-workspace.css')
  let textPanelSketch: Record<string, string> | undefined
  textPanelRule.walkRules(rule => {
    if (normalize(rule.selector).startsWith('.inspector .text-style-panel .menu-select-trigger,')) {
      textPanelSketch = Object.fromEntries(rule.nodes
        .filter((item): item is postcss.Declaration => item.type === 'decl')
        .map(item => [item.prop, item.value]))
    }
  })
  expect(textPanelSketch).toMatchObject({
    height: 'var(--sketch-row)',
    'min-height': 'var(--sketch-row)',
    padding: '0 7px',
    'border-radius': '8px',
    'background': 'var(--workspace-field)',
    'font-size': '11px',
  })

  // Source contract: all converted controls including the hidden typeface
  // hook use app-owned selectors, not native <select> elements.
  expect(source('./TextStylePanel.tsx')).not.toMatch(/<select\b/)
  expect(source('./TextStylePanel.tsx')).toContain('className="sr-only-typeface-select"')
  expect(source('./TextStylePanel.tsx')).toMatch(/<SketchSelect[\s\S]*?data-layer-typeface/)
  for (const file of ['./SketchSmartLayoutEditor.tsx', './TextSizingControls.tsx', './SketchLayerStyle.tsx']) {
    expect(source(file), file).not.toMatch(/<select\b/)
  }
})
