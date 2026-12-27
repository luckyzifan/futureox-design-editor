// Real React DOM events + Editor/WASM. jsdom has no browser rendering or GPU.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, stroke, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { VariablesPanel } from './VariablesPanel'
import type { ReactElement } from 'react'
import { DesignTools } from './DesignTools'
import * as editing from './variable-editing'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { componentFixture, originNode } from './component-fixtures'
import { interfacePreference } from './interface-preference'
import { setSketchNodeBinding } from './sketch-node-bindings'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()
let dom: any, mount: HTMLDivElement, root: Root, errors: unknown[][]
const editors: Editor[] = []
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  errors = []
  const original = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); original(...args) })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(e => e.dispose())
  dom.window.close(); vi.unstubAllGlobals(); vi.restoreAllMocks()
  expect(errors).toEqual([])
})
function editor(doc = blank()) { const e = new Editor(doc); editors.push(e); return e }
function fixture(count = 2, modeCount = 2) {
  const doc = blank('Variable UI'), layer = node('rectangle', 0, 0, 10, 10), s = doc.designSystem = emptySystem()
  doc.schemaVersion = 4
  doc.nodes[layer.id] = layer; doc.pages[0].children = [layer.id]
  const modes = ['Light', 'Dark', ...Array.from({ length: Math.max(0, modeCount - 2) }, (_, i) => `Mode ${i + 3}`)]
  s.collections.theme = { name: 'Theme', modes, defaultMode: 'Light' }; s.activeModes.theme = 'Light'
  for (let i = 0; i < count; i++) s.variables[`v${i}`] = { name: `Spacing/${String(i).padStart(4, '0')}`, collection: 'theme', kind: 'number', values: Object.fromEntries(modes.map((m, j) => [m, 10 + i + j * 70])) }
  return { doc, layer }
}
const label = <T extends HTMLElement = HTMLInputElement>(name: string): T => {
  const found = [...mount.querySelectorAll<HTMLElement>('[aria-label]')].find(e => e.getAttribute('aria-label') === name)
  expect(found, `Missing label ${name}`).toBeTruthy(); return found as T
}
const button = (name: string) => {
  const found = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name)
  expect(found, `Missing button ${name}`).toBeTruthy(); return found!
}
function click(element: HTMLElement) { act(() => element.click()) }
function type(field: HTMLInputElement, value: string) {
  act(() => {
    field.focus(); Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}
function key(field: HTMLElement, value: string) { act(() => field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: value, bubbles: true }))) }
function choose(name: string, value: string) {
  const field = label<HTMLElement>(name)
  if (field.tagName === 'SELECT') {
    act(() => { (field as HTMLSelectElement).value = value; field.dispatchEvent(new dom.window.Event('change', { bubbles: true })) })
    return
  }
  // AppSelect listbox (#3433): open the combobox, then click the matching option.
  act(() => { field.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  expect(option, `Missing option ${value} in ${name}`).toBeTruthy()
  act(() => { option!.click() })
}
function selectOptions(name: string): string[] {
  const trigger = label<HTMLElement>(name)
  act(() => { trigger.click() })
  const labels = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .map(option => option.textContent || '')
  act(() => { trigger.click() })
  return labels
}
function finish(name: string, value: string) { const field = label(name); type(field, value); key(field, 'Enter') }

test('keyboard duplication reveals the copy on its sorted variable page', async () => {
  const { doc } = fixture(85), e = editor(doc)
  await act(async () => root.render(<VariablesPanel editor={e} />))
  const pick = label<HTMLButtonElement>('选择变量 Spacing/0000')
  click(pick)
  act(() => pick.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key: 'Enter', shiftKey: true, cancelable: true, bubbles: true,
  })))
  expect(Object.keys(e.state.doc.designSystem!.variables)).toHaveLength(86)
  expect(label('选择变量 Spacing/0000 copy').getAttribute('aria-pressed')).toBe('true')
  click(button('撤销'))
  expect(Object.keys(e.state.doc.designSystem!.variables)).toHaveLength(85)
})

 test('collection and typed variable controls commit atomic changes and UI edits survive binary disk reopen', async () => {
  const e = editor(); await act(async () => root.render(<VariablesPanel editor={e} />))
  type(label('集合名称'), 'Tokens'); click(button('新建集合')); click(button('+ 数值'))
  const id = Object.keys(e.state.doc.designSystem!.variables)[0], cid = Object.keys(e.state.doc.designSystem!.collections)[0]
  finish('变量名称', 'Spacing/base')
  const before = e.state.doc, version = e.state.version
  type(label('Spacing/base Dark'), '1.23456789012345')
  expect(e.state.doc).toBe(before); expect(hasPendingEdits(e)).toBe(true)
  key(label('Spacing/base Dark'), 'Enter')
  expect(e.state.doc.designSystem!.variables[id].values.Dark).toBe(1.23456789012345)
  expect(e.state.version).toBe(version + 1)
  click(button('撤销')); expect(e.state.doc).toEqual(before)
  click(button('重做')); expect(label('Spacing/base Dark').value).toBe('1.23456789012345')
  finish('重命名集合', 'Saved tokens'); finish('重命名模式 Dark', 'Night')
  expect(e.state.doc.designSystem!.collections[cid].modes).toEqual(['Light', 'Night'])
  click(button('+ 布尔'))
  choose('新boolean变量 Light', 'false')
  const booleanId = Object.keys(e.state.doc.designSystem!.variables).find(key => key !== id)!
  expect(e.state.doc.designSystem!.variables[booleanId].values.Light).toBe(false)
  const directory = await mkdtemp(join(tmpdir(), 'variables-ui-'))
  try {
    const expected = e.state.doc, file = join(directory, 'saved.fd')
    await writeFile(file, encodeDocumentBinary(expected))
    const reopened = editor(decodeDocumentBinary(new Uint8Array(await readFile(file))) as DesignDocument)
    expect(reopened.state.doc).toEqual(expected)
    await act(async () => root.render(<VariablesPanel key="reopened" editor={reopened} />))
    expect(label('Spacing/base Night').value).toBe('1.23456789012345')
    expect(label<HTMLButtonElement>('新boolean变量 Light').querySelector('.app-select-label')?.textContent).toBe('false')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('alias-to-value UI uses the inactive column and rejects a cycle without changing history', async () => {
  const { doc } = fixture(), s = doc.designSystem!
  s.variables.v1.values = { Light: { alias: 'v0' }, Dark: { alias: 'v0' } }
  const e = editor(doc); await act(async () => root.render(<VariablesPanel editor={e} />))
  const before = e.state.doc
  choose('Spacing/0001 Dark 值类型', 'literal')
  expect(e.state.doc.designSystem!.variables.v1.values.Dark).toBe(80)
  expect(e.state.doc.designSystem!.activeModes.theme).toBe('Light')
  click(button('撤销')); expect(e.state.doc).toEqual(before)
  choose('Spacing/0000 Light 值类型', 'alias')
  choose('Spacing/0000 Light 别名', 'v1')
  expect(e.state.doc).toEqual(before); expect(e.canUndo).toBe(false)
  expect(mount.querySelector('[role="alert"]')?.textContent).toMatch(/cycle|循环/i)
  choose('Spacing/0000 Light 值类型', 'literal')
  expect(label('Spacing/0000 Light').value).toBe('10')
})
// DesignTools loads its variables panel on first use (the module is imported
// here). Mount first, then let that load land inside a second act.
/** Let a panel load that an action started land inside act. */
const settle = () => act(async () => {
  for (let i = 0; i < 40; i++) {
    await Promise.resolve()
    if (mount.querySelector('[aria-label="Spacing/0000 Light"]')) break
    if (i >= 4) await new Promise(resolve => setTimeout(resolve, 10))
  }
})
async function mountTools(element: ReactElement) {
  await act(async () => { root.render(element) })
  await settle()
}

test('invalid drafts veto Close and tab changes; Escape cancels the field without closing the dialog', async () => {
  const { doc } = fixture(), e = editor(doc), close = vi.fn()
  await mountTools(<DesignTools editor={e} onClose={close} />)
  const field = label('Spacing/0000 Light'), before = e.state.doc
  type(field, '-')
  click(button('关闭')); expect(close).not.toHaveBeenCalled(); expect(mount.contains(field)).toBe(true)
  click(button('共享样式')); expect(mount.contains(field)).toBe(true); expect(field.value).toBe('-')
  expect(e.state.doc).toBe(before); expect(e.canUndo).toBe(false)
  key(field, 'Escape'); expect(field.value).toBe('10'); expect(close).not.toHaveBeenCalled()
  expect(hasPendingEdits(e)).toBe(false)
  click(button('共享样式')); expect(label('样式名称')).toBeTruthy()
  // Back on the variables tab the panel loads again.
  click(button('变量与主题')); await settle(); expect(label('Spacing/0000 Light').value).toBe('10')
  click(button('关闭')); expect(close).toHaveBeenCalledOnce()
})

test('IME and invalid pending fields survive collection, filter and pagination attempts', async () => {
  const { doc } = fixture(42, 4), e = editor(doc)
  await act(async () => root.render(<VariablesPanel editor={e} />))
  const field = label('Spacing/0000 Light')
  act(() => field.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true })))
  type(field, '32')
  click(label('下一页变量')); expect(mount.contains(field)).toBe(true); expect(field.value).toBe('32')
  click(label('下一组模式')); expect(mount.contains(field)).toBe(true)
  expect(e.state.doc.designSystem!.variables.v0.values.Light).toBe(10)
  act(() => field.dispatchEvent(new dom.window.CompositionEvent('compositionend', { bubbles: true, data: '32' })))
  key(field, 'Enter'); expect(e.state.doc.designSystem!.variables.v0.values.Light).toBe(32)
  type(label('Spacing/0000 Light'), 'invalid')
  const beforeInvalid=e.authoredDocument
  type(label('搜索变量'), '0041')
  expect(label('搜索变量').value).toBe(''); expect(label('Spacing/0000 Light').value).toBe('invalid')
  expect(e.authoredDocument).toBe(beforeInvalid)
  click(label('下一页变量'))
  expect(label('Spacing/0000 Light').value).toBe('invalid')
  expect(e.authoredDocument).toBe(beforeInvalid)
  key(label('Spacing/0000 Light'), 'Escape')
  type(label('搜索变量'), '0041')
  expect(mount.querySelectorAll('[data-variable-id]')).toHaveLength(1)
  expect(label('Spacing/0041 Light').value).toBe('51')
})

test('delete inspection reports actual dependents, rechecks live references and supports cancel and undo', async () => {
  const { doc, layer } = fixture(); doc.designSystem!.variables.v1.values.Dark = { alias: 'v0' }; layer.bindings = { width: 'v0' }
  const e = editor(doc); await act(async () => root.render(<VariablesPanel editor={e} />))
  click(label('删除变量 Spacing/0000'))
  const inspection = label('删除检查')
  expect(inspection.textContent).toContain('别名'); expect(inspection.textContent).toContain('width')
  expect(button('确认删除').disabled).toBe(true)
  click(button('取消删除')); expect(mount.querySelector('[aria-label="删除检查"]')).toBeNull()
  click(label('删除变量 Spacing/0000'))
  act(() => e.change('Release dependencies', d => { delete d.nodes[layer.id].bindings; d.designSystem!.variables.v1.values.Dark = 25 }))
  expect(button('确认删除').disabled).toBe(false)
  const before = e.state.doc
  click(button('确认删除')); expect(e.state.doc.designSystem!.variables).not.toHaveProperty('v0')
  click(button('撤销')); expect(e.state.doc).toEqual(before)
})

test('mode add, rename, default, safe delete and collection delete enforce their policies in visible controls', async () => {
  const { doc } = fixture(), e = editor(doc); await act(async () => root.render(<VariablesPanel editor={e} />))
  click(label('删除模式 Light'))
  expect(label('删除检查').textContent).toContain('默认模式'); expect(label('删除检查').textContent).toContain('当前模式')
  expect(button('确认删除').disabled).toBe(true); click(button('取消删除'))
  type(label('新增模式名称'), 'Print'); choose('复制模式值来源', 'Dark'); click(button('添加模式'))
  expect(e.state.doc.designSystem!.variables.v0.values.Print).toBe(80)
  choose('Theme 默认模式', 'Print'); expect(e.state.doc.designSystem!.activeModes.theme).toBe('Light')
  finish('重命名模式 Dark', 'Night'); expect(e.state.doc.designSystem!.variables.v0.values.Night).toBe(80)
  click(label('删除模式 Night')); expect(button('确认删除').disabled).toBe(false); click(button('确认删除'))
  expect(e.state.doc.designSystem!.variables.v0.values).not.toHaveProperty('Night')
  click(button('撤销')); expect(e.state.doc.designSystem!.variables.v0.values.Night).toBe(80)
  click(button('删除集合')); expect(button('确认删除').disabled).toBe(true); expect(label('删除检查').textContent).toContain('Spacing/0000')
})

test('bounded rows and modes, search and type filtering keep all data accessible without camera rerenders', async () => {
  const { doc } = fixture(1000, 7), e = editor(doc), index = vi.spyOn(editing, 'variableIndex')
  const start = performance.now()
  await mountTools(<DesignTools editor={e} onClose={() => {}} />)
  expect(mount.querySelectorAll('[data-variable-id]')).toHaveLength(editing.VARIABLE_PAGE_SIZE)
  expect(mount.querySelectorAll('[aria-label^="重命名模式 "]')).toHaveLength(editing.MODE_PAGE_SIZE)
  const field = label('Spacing/0000 Light'), initialHtml = mount.innerHTML, calls = index.mock.calls.length
  for (let i = 1; i <= 120; i++) act(() => e.set({ view: { x: i, y: -i, zoom: 1 + i / 100 } }))
  expect(index.mock.calls).toHaveLength(calls); expect(mount.innerHTML).toBe(initialHtml); expect(label('Spacing/0000 Light')).toBe(field)
  click(label('下一页变量')); expect(mount.querySelectorAll('[data-variable-id]')).toHaveLength(40)
  expect(label('Spacing/0040 Light')).toBeTruthy()
  type(label('搜索变量'), '0999'); expect(mount.querySelectorAll('[data-variable-id]')).toHaveLength(1)
  click(label('下一组模式')); expect(label('Spacing/0999 Mode 4')).toBeTruthy()
  choose('变量类型筛选', 'color'); expect(mount.querySelectorAll('[data-variable-id]')).toHaveLength(0)
  choose('变量类型筛选', 'number'); expect(mount.querySelectorAll('[data-variable-id]')).toHaveLength(1)
  console.info('VARIABLE_UI_METRIC', JSON.stringify({ variables: 1000, modes: 7, maxRows: 40, maxColumns: 3, cameraUpdates: 120, cameraReindexes: index.mock.calls.length - calls, durationMs: performance.now() - start, runtime: 'React/jsdom + real Editor/WASM; no browser/GPU' }))
})

test('multi-selection binding shows mixed state then applies one typed variable and undoes both layers', async () => {
  const { doc, layer } = fixture(), other = node('rectangle', 30, 0, 10, 10)
  doc.nodes[other.id] = other; doc.pages[0].children.push(other.id)
  layer.bindings = { width: 'v0' }; other.bindings = { width: 'v1' }
  const e = editor(doc); e.select([layer.id, other.id])
  await act(async () => root.render(<VariablesPanel editor={e} />))
  choose('绑定属性', 'width'); expect(label<HTMLButtonElement>('绑定变量').textContent).toContain('多种绑定')
  const before = e.state.doc
  choose('绑定变量', 'v0')
  expect(e.state.doc.nodes[layer.id].width).toBe(10); expect(e.state.doc.nodes[other.id].width).toBe(10)
  expect(e.state.doc.nodes[other.id].bindings?.width).toBe('v0')
  click(button('撤销')); expect(e.state.doc).toEqual(before)
  choose('Theme 图层局部模式', 'mode:Dark')
  expect(e.state.doc.nodes[layer.id].width).toBe(80); expect(e.state.doc.nodes[other.id].width).toBe(81)
})

test('valid input commits before switching tabs and nonvariable tabs keep their original controls', async () => {
  const { doc } = fixture(), e = editor(doc), close = vi.fn()
  await mountTools(<DesignTools editor={e} onClose={close} />)
  type(label('Spacing/0000 Light'), '34.625'); click(button('共享样式'))
  expect(e.state.doc.designSystem!.variables.v0.values.Light).toBe(34.625)
  expect(hasPendingEdits(e)).toBe(false); expect(label('样式名称')).toBeTruthy()
  click(button('组件库')); expect(label('组件库版本')).toBeTruthy()
  click(button('交互原型')); expect(button('添加流程起点')).toBeTruthy()
  click(button('关闭')); expect(close).toHaveBeenCalledOnce()
})

test('invalid numeric input remains recoverable and lifecycle commit refuses it without coercing empty to zero', async () => {
  const { doc } = fixture(), e = editor(doc); await act(async () => root.render(<VariablesPanel editor={e} />))
  const before = e.state.doc, field = label('Spacing/0000 Light')
  type(field, '')
  act(() => { expect(commitPendingEdits(e)).toBe(false) })
  expect(e.state.doc).toBe(before); expect(field.value).toBe(''); expect(field.getAttribute('aria-invalid')).toBe('true')
  type(field, '12.875'); key(field, 'Enter')
  expect(e.state.doc.designSystem!.variables.v0.values.Light).toBe(12.875)
  expect(hasPendingEdits(e)).toBe(false)
})

test('same-ID reopen remounts variable drafts for the new session while dirty invalid drafts veto replacement', async () => {
  const { doc } = fixture(), e = editor(doc)
  await mountTools(<DesignTools editor={e} onClose={() => {}} />)
  const oldField = label('Spacing/0000 Light'), generation = e.sessionGeneration
  const reopened = structuredClone(e.state.doc); reopened.designSystem!.variables.v0.values.Light = 35.5
  act(() => { expect(e.load(reopened)).toBe(true) })
  expect(e.sessionGeneration).toBe(generation + 1)
  // The new session remounts the panel, which loads again.
  await settle()
  expect(label('Spacing/0000 Light')).not.toBe(oldField)
  expect(label('Spacing/0000 Light').value).toBe('35.5')
  finish('Spacing/0000 Light', '67.25')
  expect(e.state.doc.designSystem!.variables.v0.values.Light).toBe(67.25)
  const current = label('Spacing/0000 Light'), before = e.state.doc
  type(current, '-')
  act(() => { expect(e.load(reopened)).toBe(false) })
  expect(e.state.doc).toBe(before); expect(label('Spacing/0000 Light')).toBe(current); expect(current.value).toBe('-')
  key(current, 'Escape'); expect(current.value).toBe('67.25')
})

test.each(['1e1', '10.0', '+10', ' 10 '])('equivalent numeric draft %s finishes cleanly without fake history or revision', async spelling => {
  const { doc } = fixture(), e = editor(doc), close = vi.fn()
  await mountTools(<DesignTools editor={e} onClose={close} />)
  const before = e.state.doc, version = e.state.version
  finish('Spacing/0000 Light', spelling)
  expect(e.state.doc).toBe(before); expect(e.state.version).toBe(version); expect(e.canUndo).toBe(false)
  expect(hasPendingEdits(e)).toBe(false); expect(label('Spacing/0000 Light').value).toBe('10')
  click(button('关闭')); expect(close).toHaveBeenCalledOnce()
})

test('mode export downloads one tokens file and variable details edit, undo and reopen', async () => {
  const doc = blank('Export'), system = doc.designSystem = emptySystem()
  doc.schemaVersion = 6
  system.collections.c = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  system.activeModes.c = 'Mode 1'
  system.variables.gap = { name: 'Gap QA', kind: 'number', collection: 'c', values: { 'Mode 1': 16, 'Mode 2': 20 } }
  system.variables.gap2 = { name: 'Gap QA 2', kind: 'number', collection: 'c', values: { 'Mode 1': { alias: 'gap' }, 'Mode 2': 73 } }
  const e = editor(doc)
  const downloads: string[] = []
  if (!URL.createObjectURL) Object.assign(URL, { createObjectURL: () => 'blob:mode', revokeObjectURL: () => {} })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mode')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(dom.window.HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { if (this.download) downloads.push(this.download) })
  await act(async () => root.render(<VariablesPanel editor={e} />))
  click(label('导出模式 Mode 1'))
  expect(downloads).toEqual(['Mode 1.tokens.json'])
  const header = label('导出模式 Mode 1').closest('th')!
  act(() => header.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 120 })))
  expect(document.querySelector('[aria-label="模式菜单 Mode 1"]')).toBeTruthy()
  act(() => window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(document.querySelector('[aria-label="模式菜单 Mode 1"]')).toBeNull()
  click(label('变量详情 Gap QA'))
  const description = label<HTMLTextAreaElement>('变量描述')
  act(() => {
    description.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(description, 'Stroke only QA')
    description.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  act(() => description.blur())
  expect(e.state.doc.designSystem!.variables.gap.description).toBe('Stroke only QA')
  finish('Web 代码名', 'gapQa')
  expect(e.state.doc.designSystem!.variables.gap.codeSyntax).toEqual({ WEB: 'gapQa' })
  const saved = decodeDocumentBinary(encodeDocumentBinary(e.state.doc)) as DesignDocument
  expect(saved.designSystem?.variables.gap).toMatchObject({ description: 'Stroke only QA', codeSyntax: { WEB: 'gapQa' } })
  click(button('撤销'))
  expect(e.state.doc.designSystem!.variables.gap.codeSyntax).toBeUndefined()
  click(button('撤销'))
  expect(e.state.doc.designSystem!.variables.gap.description).toBeUndefined()
})

test('text content binding lists number and string variables and follows the mode', async () => {
  const doc = blank('Text'), text = node('text', 0, 0, 80, 24), system = doc.designSystem = emptySystem()
  doc.schemaVersion = 6
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  system.collections.c = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  system.activeModes.c = 'Mode 1'
  system.variables.gap = { name: 'Gap QA 2', kind: 'number', collection: 'c', values: { 'Mode 1': 42.5, 'Mode 2': 73 } }
  system.variables.title = { name: 'Title', kind: 'string', collection: 'c', values: { 'Mode 1': 'Hello', 'Mode 2': 'Night' } }
  const e = editor(doc)
  e.select([text.id])
  await act(async () => root.render(<VariablesPanel editor={e} />))
  choose('绑定属性', 'text')
  const options = selectOptions('绑定变量')
  expect(options.some(option => option?.includes('Gap QA 2'))).toBe(true)
  expect(options.some(option => option?.includes('Title'))).toBe(true)
  choose('绑定变量', 'gap')
  expect(e.state.doc.nodes[text.id].bindings?.text).toBe('gap')
  expect(e.state.doc.nodes[text.id].text).toBe('42.50')
  choose('Primitives 图层局部模式', 'mode:Mode 2')
  expect(e.state.doc.nodes[text.id].text).toBe('73')
  expect(e.state.doc.nodes[text.id].bindings?.text).toBe('gap')
  click(button('撤销'))
  expect(e.state.doc.nodes[text.id].text).toBe('42.50')
  choose('绑定变量', '')
  expect(e.state.doc.nodes[text.id].bindings?.text).toBeUndefined()
  choose('绑定变量', 'title')
  expect(e.state.doc.nodes[text.id].text).toBe('Hello')
})

test('multi-layer variable binding blocks locked selection atomically and unlocks cleanly with atomic undo', async () => {
  const { doc, layer } = fixture(), other = node('rectangle', 30, 0, 10, 10)
  layer.locked = true; doc.nodes[other.id] = other; doc.pages[0].children.push(other.id)
  const e = editor(doc); e.select([layer.id, other.id])
  await act(async () => root.render(<VariablesPanel editor={e} />))
  expect(label<HTMLButtonElement>('绑定属性').disabled).toBe(true)
  expect(label<HTMLButtonElement>('绑定变量').disabled).toBe(true)
  expect(e.state.doc.nodes[layer.id].locked).toBe(true)
  await act(async () => { e.updateProperties([layer.id], { locked: false }, '切换锁定') })
  const before = e.state.doc
  choose('绑定属性', 'width'); choose('绑定变量', 'v1')
  for (const id of [layer.id, other.id]) { expect(e.state.doc.nodes[id].bindings?.width).toBe('v1'); expect(e.state.doc.nodes[id].width).toBe(11) }
  click(button('撤销')); expect(e.state.doc).toEqual(before)
})

test('stroke scopes stay out of fill candidates, can be edited, and timing stays out of width', async () => {
  const { doc, layer } = fixture()
  doc.schemaVersion = 36
  doc.designSystem!.activeModes.theme = 'Dark'
  layer.strokes = [{ ...stroke(), width: 1, paint: paint('#ffffff') }]
  const values = { Light: '#ffffff', Dark: '#112233' }
  const s = doc.designSystem!
  s.variables.stroke = { name: 'Accent QA 4', collection: 'theme', kind: 'color', scopes: ['STROKE_COLOR'], values }
  s.variables.fill = { name: 'Accent QA 2', collection: 'theme', kind: 'color', scopes: ['ALL_FILLS'], values: { Light: '#ff0000', Dark: '#00ff00' } }
  s.variables.open = { name: 'Accent QA 3', collection: 'theme', kind: 'color', values: { Light: '#0000ff', Dark: '#000000' } }
  s.variables.duration = { name: 'Duration', collection: 'theme', kind: 'timing', values: { Light: 200, Dark: 420 } }
  s.variables.curve = { name: 'Curve', collection: 'theme', kind: 'easing', values: { Light: 'cubic-bezier(0.5, 0, 0.5, 1)', Dark: 'linear' } }
  const e = editor(doc); e.select([layer.id]); const before = e.state.doc
  await act(async () => root.render(<VariablesPanel editor={e} />))
  const names = () => selectOptions('绑定变量')
  choose('绑定属性', 'fills.0.color')
  expect(names().some(name => name.includes('Accent QA 4'))).toBe(false)
  expect(names().some(name => name.includes('Accent QA 2'))).toBe(true)
  expect(names().some(name => name.includes('Accent QA 3'))).toBe(true)
  choose('绑定属性', 'strokes.0.paint.color')
  expect(names().some(name => name.includes('Accent QA 4'))).toBe(true)
  expect(names().some(name => name.includes('Accent QA 2'))).toBe(false)
  choose('绑定变量', 'stroke')
  expect(e.state.doc.nodes[layer.id].bindings?.['strokes.0.paint.color']).toBe('stroke')
  expect(e.state.doc.nodes[layer.id].strokes[0].paint.color).toBe('#112233')
  choose('绑定变量', '')
  expect(e.state.doc.nodes[layer.id].bindings?.['strokes.0.paint.color']).toBeUndefined()
  choose('绑定属性', 'width')
  expect(names().some(name => name.includes('Duration') || name.includes('Curve'))).toBe(false)
  expect(names().some(name => name.includes('Spacing/0000'))).toBe(true)
  const box = label<HTMLInputElement>('Accent QA 3 描边')
  act(() => { box.click() })
  expect(e.state.doc.designSystem!.variables.open.scopes).toEqual(['STROKE_COLOR'])
  choose('绑定属性', 'fills.0.color')
  expect(names().some(name => name.includes('Accent QA 3'))).toBe(false)
  click(button('撤销'))
  expect(e.state.doc.designSystem!.variables.open.scopes).toBeUndefined()
  click(button('撤销'))
  click(button('撤销'))
  expect(e.state.doc).toEqual(before)
})

test('portaled right-click context menus clamp to viewport and execute variable row and mode header actions', async () => {
  const { doc } = fixture(2, 2), e = editor(doc)
  const copied: string[] = []
  Object.defineProperty(dom.window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { copied.push(text) } },
  })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 400 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 300 })

  await act(async () => root.render(<VariablesPanel editor={e} />))

  // 1. Variable row right-click menu: clamped inside viewport & supports Copy Variable Name, Edit Details, Duplicate, Delete.
  const row = mount.querySelector<HTMLTableRowElement>('tr[data-variable-id="v0"]')!
  act(() => row.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 390, clientY: 290 })))
  const rowMenu = document.querySelector<HTMLElement>('[data-testid="variables-row-context-menu"]')!
  expect(rowMenu).toBeTruthy()
  expect(rowMenu.parentElement).toBe(document.body)
  expect(Number.parseFloat(rowMenu.style.left)).toBeLessThanOrEqual(400 - 196 - 8)
  expect(Number.parseFloat(rowMenu.style.top)).toBeLessThanOrEqual(300 - 188 - 8)

  const menuItem = (menu: HTMLElement, text: string) =>
    [...menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')].find(b => b.textContent?.trim() === text)!

  // Copy Variable Name
  await act(async () => { menuItem(rowMenu, '复制变量名').click(); await Promise.resolve() })
  expect(copied).toEqual(['Spacing/0000'])
  expect(document.querySelector('[data-testid="variables-row-context-menu"]')).toBeNull()

  // Edit Details
  act(() => row.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 })))
  click(menuItem(document.querySelector<HTMLElement>('[data-testid="variables-row-context-menu"]')!, '编辑详情'))
  expect(mount.querySelector('.variables-details')).toBeTruthy()

  // Duplicate via row context menu
  act(() => row.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 })))
  click(menuItem(document.querySelector<HTMLElement>('[data-testid="variables-row-context-menu"]')!, '复制变量'))
  expect(Object.keys(e.state.doc.designSystem!.variables)).toHaveLength(3)

  // Delete via row context menu opens delete inspection
  const copyId = Object.keys(e.state.doc.designSystem!.variables).find(id => id !== 'v0' && id !== 'v1')!
  const copyRow = mount.querySelector<HTMLTableRowElement>(`tr[data-variable-id="${copyId}"]`)!
  act(() => copyRow.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 })))
  click(menuItem(document.querySelector<HTMLElement>('[data-testid="variables-row-context-menu"]')!, '删除'))
  expect(label('删除检查')).toBeTruthy()
  click(button('取消删除'))

  // 2. Mode header right-click menu: Rename Mode, Duplicate Mode, Export Mode, Delete Mode.
  const darkHeader = label('重命名模式 Dark').closest('th')!
  act(() => darkHeader.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })))
  const modeMenuEl = document.querySelector<HTMLElement>('[data-testid="variables-mode-context-menu"]')!
  expect(modeMenuEl).toBeTruthy()
  expect([...modeMenuEl.querySelectorAll('button[role="menuitem"]')].map(b => b.textContent?.trim()))
    .toEqual(['重命名模式', '复制模式', '导出模式', '删除模式'])

  // Rename Mode focuses the mode's rename input
  click(menuItem(modeMenuEl, '重命名模式'))
  expect(document.activeElement).toBe(label('重命名模式 Dark'))

  // Duplicate Mode adds "Dark copy" with copied values
  act(() => darkHeader.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })))
  click(menuItem(document.querySelector<HTMLElement>('[data-testid="variables-mode-context-menu"]')!, '复制模式'))
  expect(e.state.doc.designSystem!.collections.theme.modes).toEqual(['Light', 'Dark', 'Dark copy'])
  expect(e.state.doc.designSystem!.variables.v0.values['Dark copy']).toBe(80)

  // Delete Mode opens delete inspection for that mode
  act(() => darkHeader.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })))
  click(menuItem(document.querySelector<HTMLElement>('[data-testid="variables-mode-context-menu"]')!, '删除模式'))
  expect(label('删除检查')).toBeTruthy()
  click(button('取消删除'))
})

test('unchecking the last variable scope keeps an explicit empty scope distinct from all scopes', async () => {
  const { doc, layer } = fixture()
  doc.designSystem!.variables.v0.scopes = ['WIDTH_HEIGHT']
  const e = editor(doc)
  e.select([layer.id])
  await act(async () => root.render(<VariablesPanel editor={e} />))
  expect(label<HTMLInputElement>('Spacing/0000 宽高').checked).toBe(true)
  click(label<HTMLInputElement>('Spacing/0000 宽高'))
  expect(e.state.doc.designSystem!.variables.v0.scopes).toEqual([])
  expect(label<HTMLInputElement>('Spacing/0000 全部范围').checked).toBe(false)
  choose('绑定属性', 'width')
  expect(selectOptions('绑定变量').some(name => name.includes('Spacing/0000'))).toBe(false)
  click(button('撤销'))
  expect(e.state.doc.designSystem!.variables.v0.scopes).toEqual(['WIDTH_HEIGHT'])
})

test('binding a variable clears an instance literal override in one atomic undo step', async () => {
  const { doc, ids } = componentFixture()
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  doc.designSystem.activeModes.theme = 'Light'
  doc.designSystem.variables.widthVar = { name: 'Card width', kind: 'number', collection: 'theme', values: { Light: 55, Dark: 90 } }
  doc.nodes[ids.a].instance!.overrides.$root = { width: 170 }
  const e = editor(doc)
  e.select([ids.a])
  const before = e.state.doc
  expect(before.nodes[ids.a].instance!.overrides.$root?.width).toBe(170)
  await act(async () => root.render(<VariablesPanel editor={e} />))
  choose('绑定属性', 'width')
  choose('绑定变量', 'widthVar')
  expect(e.state.doc.nodes[ids.a].bindings?.width).toBe('widthVar')
  expect(e.state.doc.nodes[ids.a].instance!.overrides.$root?.width).toBeUndefined()
  click(button('撤销'))
  expect(e.state.doc).toEqual(before)
  expect(e.state.doc.nodes[ids.a].instance!.overrides.$root?.width).toBe(170)
  expect(e.state.doc.nodes[ids.a].bindings?.width).toBeUndefined()
})

test('failed variable binding leaves the instance override untouched and reports the error', async () => {
  const { doc, ids } = componentFixture()
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.activeModes.theme = 'Light'
  doc.designSystem.variables.fillVar = { name: 'Label fill', kind: 'color', collection: 'theme', values: { Light: '#ff0000' } }
  const labelKey = doc.nodes[ids.label].componentKey!
  doc.nodes[ids.a].instance!.overrides[labelKey] = { fills: [paint('#123456')] }
  setSketchNodeBinding(doc, doc.nodes[ids.button], 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  try {
    const e = editor(doc)
    const textSlot = originNode(e.state.doc, ids.a, labelKey)
    e.select([textSlot.id])
    const before = e.state.doc
    await act(async () => root.render(<VariablesPanel editor={e} />))
    choose('绑定属性', 'fills.0.color')
    choose('绑定变量', 'fillVar')
    expect(e.state.doc).toBe(before)
    expect((e.state.doc.nodes[ids.a].instance!.overrides[labelKey]?.fills as { color?: string }[] | undefined)?.[0]?.color).toBe('#123456')
    expect(e.state.doc.nodes[textSlot.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(mount.querySelector('[role="alert"]')?.textContent).toMatch(/已禁用覆盖/)
    expect(e.canUndo).toBe(false)
    // Locked instance also disables binding controls upfront.
    await act(async () => { e.updateProperties([ids.a], { locked: true }, '切换锁定'); e.select([ids.a]) })
    expect(label<HTMLButtonElement>('绑定变量').disabled).toBe(true)
  } finally {
    act(() => { interfacePreference.set(previous) })
  }
})

test('extended variable collections UI creates child collection, shows inherited vs overridden badges, overrides per mode, and resets overrides', async () => {
  const { doc } = fixture(2, 2), e = editor(doc)
  await act(async () => root.render(<VariablesPanel editor={e} />))

  // Click Extend button to create an extended collection from "Theme"
  const extendBtn = mount.querySelector<HTMLButtonElement>('[data-testid="extend-collection-btn"]')!
  expect(extendBtn).toBeTruthy()
  click(extendBtn)

  const childId = Object.keys(e.state.doc.designSystem!.collections).find(id => id !== 'theme')!
  expect(childId).toBeTruthy()
  expect(e.state.doc.designSystem!.collections[childId].extendsCollectionId).toBe('theme')
  expect(mount.querySelector('[data-testid="collection-inheritance-banner"]')?.textContent).toContain('Theme')

  // Inherited variable row initially shows "Inherited" badge
  const badgeBefore = mount.querySelector<HTMLElement>('[data-testid="variable-override-badge-v0"]')!
  expect(badgeBefore).toBeTruthy()
  expect(badgeBefore.getAttribute('data-override-state')).toBe('inherited')
  expect(badgeBefore.textContent).toContain('继承')

  // Editing Light cell creates a child override without mutating parent variable
  finish('Spacing/0000 Light', '42')
  expect(e.state.doc.designSystem!.collections[childId].overrides?.v0?.Light).toBe(42)
  expect(e.state.doc.designSystem!.variables.v0.values.Light).toBe(10)

  // Badge transitions to "Overridden" and Reset override button appears
  const badgeAfter = mount.querySelector<HTMLElement>('[data-testid="variable-override-badge-v0"]')!
  expect(badgeAfter.getAttribute('data-override-state')).toBe('overridden')
  expect(badgeAfter.textContent).toContain('已覆盖')

  // Clicking Reset override clears the child override and restores inheritance
  const resetBtn = mount.querySelector<HTMLButtonElement>('[data-testid="reset-override-v0"]')!
  expect(resetBtn).toBeTruthy()
  click(resetBtn)
  expect(e.state.doc.designSystem!.collections[childId].overrides).toBeUndefined()
  expect(mount.querySelector<HTMLElement>('[data-testid="variable-override-badge-v0"]')?.getAttribute('data-override-state')).toBe('inherited')
})

test('library token export toolbar downloads the collection bundle without mutating the document in zh-CN and en', async () => {
  const doc = blank('Library export'), system = doc.designSystem = emptySystem()
  doc.schemaVersion = 42
  const lib = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
  system.libraries[lib] = { name: 'UI Kit', version: 2, digest: 'digest-ui', componentIds: [], nodeMap: {} }
  system.collections[`${lib}/theme`] = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes[`${lib}/theme`] = 'Light'
  system.variables[`${lib}/brand`] = {
    name: 'colors/primary', kind: 'color', collection: `${lib}/theme`,
    values: { Light: '#112233', Dark: '#445566' },
  }
  system.styles[`${lib}/body`] = {
    name: 'Type/Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 16 },
  }
  system.sketchContainers = { sketchInstalledStyles: { [`${lib}/body`]: lib } }
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ ...previous, uiMode: 'sketch', locale: 'zh-CN' })
  try {
    const e = editor(doc)
    const downloads: string[] = []
    const blobs: Blob[] = []
    if (!URL.createObjectURL) Object.assign(URL, { createObjectURL: () => 'blob:library', revokeObjectURL: () => {} })
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      blobs.push(blob as Blob)
      return 'blob:library'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(dom.window.HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (this.download) downloads.push(this.download)
    })
    await act(async () => root.render(<VariablesPanel editor={e} />))
    const before = e.state.doc, version = e.state.version
    click(button('导出库令牌'))
    expect(downloads).toEqual(['UI Kit-v2-Theme.tokens.json'])
    expect(blobs).toHaveLength(1)
    expect(blobs[0].type).toBe('application/json')
    expect(e.state.doc).toBe(before)
    expect(e.state.version).toBe(version)
    expect(e.canUndo).toBe(false)
    act(() => { interfacePreference.set({ ...previous, uiMode: 'sketch', locale: 'en' }) })
    click(button('Export library tokens'))
    expect(downloads).toEqual(['UI Kit-v2-Theme.tokens.json', 'UI Kit-v2-Theme.tokens.json'])
    expect(e.state.doc).toBe(before)
  } finally {
    act(() => { interfacePreference.set(previous) })
  }
})

test('library token export toolbar fails closed with localized errors for unresolved library versions', async () => {
  const doc = blank('Bad library export'), system = doc.designSystem = emptySystem()
  doc.schemaVersion = 42
  const lib = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
  system.libraries[lib] = { name: 'Broken UI', version: 0, digest: 'digest-broken', componentIds: [], nodeMap: {} }
  system.collections[`${lib}/theme`] = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes[`${lib}/theme`] = 'Light'
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ ...previous, uiMode: 'sketch', locale: 'zh-CN' })
  try {
    const e = editor(doc)
    await act(async () => root.render(<VariablesPanel editor={e} />))
    const before = e.state.doc
    click(button('导出库令牌'))
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain('组件库版本或摘要无效')
    expect(e.state.doc).toBe(before)
    expect(e.canUndo).toBe(false)
    act(() => { interfacePreference.set({ ...previous, uiMode: 'sketch', locale: 'en' }) })
    expect(button('Export library tokens')).toBeTruthy()
    click(button('Export library tokens'))
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain('The library version or digest could not be resolved.')
    expect(e.state.doc).toBe(before)
  } finally {
    act(() => { interfacePreference.set(previous) })
  }
})

test('document token export toolbar downloads all-collection JSON and CSS without mutating the document', async () => {
  const doc = blank('All tokens'), system = doc.designSystem = emptySystem()
  doc.schemaVersion = 42
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.collections.size = { name: 'Size', modes: ['Small', 'Large'], defaultMode: 'Small' }
  system.activeModes.size = 'Small'
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#0000ff' } }
  system.variables.gap = { name: 'Gap', kind: 'number', collection: 'size', values: { Small: 4, Large: 8 } }
  system.styles.body = { name: 'Type/Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 16 } }
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ ...previous, uiMode: 'sketch', locale: 'zh-CN' })
  try {
    const e = editor(doc)
    const downloads: string[] = []
    const blobs: Blob[] = []
    if (!URL.createObjectURL) Object.assign(URL, { createObjectURL: () => 'blob:tokens', revokeObjectURL: () => {} })
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      blobs.push(blob as Blob); return 'blob:tokens'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(dom.window.HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (this.download) downloads.push(this.download)
    })
    await act(async () => root.render(<VariablesPanel editor={e} />))
    const before = e.state.doc, version = e.state.version
    click(button('导出全部令牌'))
    expect(downloads).toEqual(['All tokens.document.tokens.json'])
    expect(blobs[0].type).toBe('application/json')
    click(button('导出 CSS 令牌'))
    expect(downloads).toEqual(['All tokens.document.tokens.json', 'All tokens.document.tokens.css'])
    expect(blobs[1].type).toBe('text/css')
    expect(e.state.doc).toBe(before)
    expect(e.state.version).toBe(version)
    expect(e.canUndo).toBe(false)
    act(() => { interfacePreference.set({ ...previous, uiMode: 'sketch', locale: 'en' }) })
    expect(button('Export all tokens')).toBeTruthy()
    expect(button('Export CSS tokens')).toBeTruthy()
  } finally {
    act(() => { interfacePreference.set(previous) })
  }
})
