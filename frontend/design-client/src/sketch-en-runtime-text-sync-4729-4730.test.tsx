// @vitest-environment jsdom
// Regression contract for #4730 (English-interface runtime Chinese leaks plus
// the multi-select audit summary wrap) and #4729 (live text style sync).
// jsdom rendering and presentation-table contracts; this is not an Electron
// GUI acceptance run.
import { readFileSync } from 'node:fs'
import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, expect, test } from 'vitest'
import { presentChrome } from './english-chrome'
import { Editor } from './engine'
import { CanvasTextEditor } from './TextEditor'
import { Inspector } from './Inspector'
import { FontManagementPanel } from './FontManagementPanel'
import { TextStylePanel } from './TextStylePanel'
import { MixedNumberField } from './MixedNumberField'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node } from './model'
import { numericExpression } from './numeric-expression'
import { translateProfessional } from './professional-dialog-messages'
import { translateProperty } from './property-interface-messages'
import { refreshSketchData } from './sketch-data'
import { authorSketchHotspot } from './sketch-hotspot'
import { closeCanvasActions } from './canvas-action-diagnostics'
import { styleTextRange, wholeTextRunValues } from './text'
import { WorkspaceRootControls } from './WorkspaceRootControls'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | null = null
let host: HTMLDivElement | null = null

function mount(element: Parameters<Root['render']>[0]) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return act(async () => { root!.render(element) })
}

afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null
  host?.remove()
  host = null
  for (const editor of editors.splice(0)) { closeCanvasActions(editor); editor.dispose() }
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(rooted: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  rooted.walkRules(rule => { if (normalize(rule.selector) === selector) matches.push(rule) })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

test('#4730 inspector numeric and color validation presents in English with no Han', () => {
  const messages = [
    ['数值表达式无效', 'Invalid numeric expression'],
    ['数值不能为无限值', 'The value cannot be infinite'],
    ['括号不匹配', 'Unmatched parenthesis'],
    ['需要数值', 'Expected a number'],
    ['此属性不支持该单位', 'This property does not support that unit'],
    ['数值表达式过长', 'The numeric expression is too long'],
    ['数值表达式包含不支持的内容', 'The numeric expression contains unsupported content'],
    ['请输入有效数值；若属性已变化，请按 Esc 取消后重试', 'Enter a valid number. If the property changed, press Esc to cancel and try again.'],
    ['请输入有效颜色和 0–100 的填充不透明度', 'Enter a valid color and fill opacity from 0 to 100'],
    ['请输入有效颜色和 0–100 的不透明度', 'Enter a valid color and an opacity from 0–100'],
  ]
  for (const [zh, en] of messages) {
    expect(translateProperty(zh, 'en'), zh).toBe(en)
    expect(translateProperty(zh, 'zh-CN'), zh).toBe(zh)
    expect(/[\u4e00-\u9fff]/.test(translateProperty(zh, 'en')), zh).toBe(false)
  }
  // The thrown canonical string stays a table key, so the field validity
  // message translates through the same presentation path (fields.tsx tr).
  let threw = ''
  try { numericExpression('abc', 4) } catch (error) { threw = (error as Error).message }
  expect(threw).toBe('需要数值')
  expect(translateProperty(threw, 'en')).toBe('Expected a number')
})

test('#4730 the hotspot layer name and creation toast follow the interface locale', () => {
  const doc = blank('Hotspots')
  editors.push(new Editor(doc))
  interfacePreference.set({ locale: 'en' })
  const en = node('rectangle', 0, 0, 80, 40)
  authorSketchHotspot(doc, en)
  expect(en.name).toBe('Hotspot')
  expect(/[\u4e00-\u9fff]/.test(en.name)).toBe(false)
  interfacePreference.set({ locale: 'zh-CN' })
  const zh = node('rectangle', 0, 0, 80, 40)
  authorSketchHotspot(doc, zh)
  expect(zh.name).toBe('热点')
  expect(presentChrome(`创建${zh.name}`, 'zh-CN')).toBe('创建热点')
  expect(presentChrome(`创建${en.name}`, 'en')).toBe('Create Hotspot')
})

test('#4730 the Sketch Data refresh refusal follows the interface locale', () => {
  const editor = new Editor(blank('Data'))
  editors.push(editor)
  interfacePreference.set({ locale: 'en' })
  let enMessage = ''
  try { refreshSketchData(editor, []) } catch (error) { enMessage = (error as Error).message }
  expect(enMessage).toBe('No layers bound to Sketch Data are available to refresh')
  expect(/[\u4e00-\u9fff]/.test(enMessage)).toBe(false)
  interfacePreference.set({ locale: 'zh-CN' })
  let zhMessage = ''
  try { refreshSketchData(editor, []) } catch (error) { zhMessage = (error as Error).message }
  expect(zhMessage).toBe('当前没有已绑定 Sketch Data 的图层可刷新')
})

test('#4730 settings host status presents the default workspace and local agent labels in English', () => {
  expect(translateProfessional('原默认工作区', 'en')).toBe('Original default workspace')
  expect(translateProfessional('原默认工作区', 'zh-CN')).toBe('原默认工作区')
  expect(translateProfessional('本机模式', 'en')).toBe('Local mode')
  expect(translateProfessional('本机规则', 'en')).toBe('Local rules')
  expect(translateProfessional('本机助手', 'en')).toBe('Local assistant')
  expect(translateProfessional('模型与连接', 'en')).toBe('Models and connections')
  expect(translateProfessional('当前连接', 'en')).toBe('Current connection')
  expect(translateProfessional('当前模型', 'en')).toBe('Current model')
  expect(presentChrome('使用中：本机模式', 'en')).toBe('In use: Local mode')
  expect(presentChrome('当前连接：本机模式', 'en')).toBe('Current connection: Local mode')
  expect(presentChrome('当前连接：Acme。下一轮设计对话使用这条连接。', 'en'))
    .toBe('Current connection: Acme. The next design chat uses this connection.')
  // Authored connection names stay verbatim.
  expect(presentChrome('使用中：设计部', 'en')).toBe('In use: 设计部')
  expect(presentChrome('使用中：Acme', 'en')).toBe('In use: Acme')
})

test('#4730 the workspace badge translates the host label and re-reads it after a locale change', async () => {
  interfacePreference.set({ locale: 'en' })
  let reads = 0
  const bridge = {
    status: async () => {
      reads += 1
      return { status: 'ok', displayName: '原默认工作区', isDefault: true, canSwitch: false }
    },
  }
  await mount(<WorkspaceRootControls bridge={bridge as never} busy={false} onChoose={() => {}} />)
  await act(async () => { await Promise.resolve() })
  const badge = host!.querySelector('.dialog-badge')!
  expect(badge.textContent).toBe('Original default workspace')
  interfacePreference.set({ locale: 'zh-CN' })
  await act(async () => { await Promise.resolve() })
  expect(reads).toBeGreaterThan(1)
  expect(badge.textContent).toBe('原默认工作区')
})

test('#4730 the en audit summary declares wrapping while the zh one-line fit stays', () => {
  const css = postcss.parse(source('./styles.css'))
  expect(declarations(css, ':root:lang(en) .editor-shell .properties-content .inspector .font-management-panel .embedded-fonts-audit-summary'))
    .toMatchObject({ 'white-space': 'normal', 'overflow-wrap': 'anywhere' })
  expect(declarations(css, ':root:lang(zh-CN) .editor-shell .properties-content .inspector .font-management-panel .embedded-fonts-audit-summary'))
    .toMatchObject({ 'white-space': 'nowrap', 'font-size': '9.5px' })
})

test('#4730 the audit summary keeps zh on one line and wraps the longer en title', async () => {
  const style = document.createElement('style')
  style.textContent = source('./styles.css')
  document.head.append(style)
  const editor = new Editor(blank('Fonts'))
  editors.push(editor)
  const panel = (
    <div className="app-shell">
      <div className="editor-shell" data-ui-mode="sketch">
        <div className="properties-content">
          <aside className="inspector">
            <div className="inspector-scroll">
              <div className="text-style-panel">
                <FontManagementPanel editor={editor} ids={[]} includeNative={false} />
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  )
  interfacePreference.set({ locale: 'en' })
  document.documentElement.lang = 'en'
  await mount(panel)
  const summary = host!.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
  expect(summary.textContent).toContain('Document & embedded fonts (0 embedded')
  expect(window.getComputedStyle(summary).whiteSpace).toBe('normal')
  interfacePreference.set({ locale: 'zh-CN' })
  document.documentElement.lang = 'zh-CN'
  await mount(panel)
  const zhSummary = host!.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
  expect(zhSummary.textContent).toContain('文档与嵌入字体审计（0 已嵌入')
  expect(window.getComputedStyle(zhSummary).whiteSpace).toBe('nowrap')
  style.remove()
})

// The lightweight React internals harness from TextStylePanel.test.tsx: the
// panel renders as a plain function call, so weight display asserts read the
// authored element props without a DOM.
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

test('#4729 the weight field shows the uniform run weight and Mixed for mixed runs', async () => {
  const doc = blank('Weights'), text = node('text', 20, 20, 200, 40)
  text.text = 'OpenType'
  text.textStyle = defaultTextStyle()
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  interfacePreference.set({ locale: 'zh-CN' })
  const h = harness()
  const panel = () => h.render(() =>
    TextStylePanel({ editor, node: editor.state.doc.nodes[text.id], ids: [text.id] }))
  // A live ⌘B over the whole text leaves the weight in the runs only.
  editor.updateProperties([text.id], n => { styleTextRange(n, 0, n.text.length, { weight: 700 }) }, 'bold runs')
  let tree = panel()
  const uniform = find(tree, (el: any) => el?.type === MixedNumberField && el?.props?.label === '字重')
  expect(uniform.props.value).toBe(700)
  expect(uniform.props.bases).toBeUndefined()
  const picker = find(tree, (el: any) => typeof el?.props?.activeWeight === 'number')
  expect(picker.props.activeWeight).toBe(700)
  // A partial range keeps the baseline and the run override side by side.
  editor.undo()
  editor.updateProperties([text.id], n => { styleTextRange(n, 0, 4, { weight: 700 }) }, 'partial bold')
  tree = panel()
  const mixed = find(tree, (el: any) => el?.type === MixedNumberField && el?.props?.label === '字重')
  expect(mixed.props.value).toBeUndefined()
  expect([...mixed.props.bases].sort((a: number, b: number) => a - b)).toEqual([400, 700])
  // The run helper agrees with the field on the segment values.
  expect([...wholeTextRunValues(editor.state.doc.nodes[text.id], run => run?.weight ?? 400)].sort((a: number, b: number) => a - b))
    .toEqual([400, 700])
})

test('#4729 a whole-text ⌘B/⌘I in live editing commits the baseline style and normalized runs', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('Live'), layer = node('text', 0, 0, 200, 40)
  layer.text = 'BoldSyncTest'
  layer.fontSize = 16
  layer.textStyle = defaultTextStyle()
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([layer.id])
  await mount(<CanvasTextEditor node={editor.state.doc.nodes[layer.id]} document={editor.state.doc}
    editor={editor} matrix={[1, 0, 0, 1, 0, 0]} viewport={{ width: 1000, height: 700 }}
    onClose={() => {}} onPreview={() => {}} />)
  const input = host!.querySelector('textarea')!
  expect(input).not.toBeNull()
  await act(async () => { input.setSelectionRange(0, layer.text.length); input.focus() })
  const press = (key: string, code: string) => act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ctrlKey: true }))
  })
  await press('b', 'KeyB')
  await press('i', 'KeyI')
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  const committed = editor.state.doc.nodes[layer.id]
  expect(committed.textStyle?.weight).toBe(700)
  expect(committed.textStyle?.italic).toBe(true)
  expect(committed.textRuns?.length).toBeGreaterThan(0)
  expect(committed.textRuns?.every(run => run.weight === undefined && run.italic === undefined)).toBe(true)
})

test('#4729 the inspector size field shows the uniform run size and Mixed for mixed sizes', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Sizes'), text = node('text', 0, 0, 200, 40)
  text.text = 'MixedSize'
  text.fontSize = 24
  text.textStyle = defaultTextStyle()
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([text.id])
  await mount(<Inspector editor={editor} />)
  const sizeInput = () => host!.querySelector<HTMLInputElement>('input[aria-label="字号"]')!
  expect(sizeInput().value).toBe('24')
  editor.updateProperties([text.id], n => { styleTextRange(n, 0, n.text.length, { fontSize: 32 }) }, 'uniform size runs')
  await act(async () => {})
  expect(sizeInput().value).toBe('32')
  editor.undo()
  editor.updateProperties([text.id], n => { styleTextRange(n, 0, 5, { fontSize: 32 }) }, 'mixed size runs')
  await act(async () => {})
  const mixedInput = host!.querySelector<HTMLInputElement>('input[aria-label="字号"]')!
  expect(mixedInput.value).toBe('')
  expect(mixedInput.getAttribute('placeholder')).toBe('混合')
})
