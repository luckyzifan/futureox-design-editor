// Regression tests for Linux CPU English UI & defaults issues #1968, #1969, #1970, #1971, #1987, #1990.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { MultiStylePanel } from './MultiStylePanel'
import { MeshGradientEditor } from './MeshGradientEditor'
import { Editor } from './engine'
import { blank, blankForLocale, node, paint, stroke } from './model'
import { canvasLayerFeedback } from './canvas-layer-feedback'
import { presentChrome } from './english-chrome'
import { translateProfessional } from './professional-dialog-messages'
import { translateProperty } from './property-interface-messages'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { defaultMeshGradient } from './mesh-gradient'

const han = /\p{Script=Han}/u

let dom: JSDOM, root: Root, editor: Editor | undefined

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html lang="zh-CN"><head><title>Futureox Design · 设计工作室</title></head><body><div id="mount"></div></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  const mount = document.getElementById('mount')!
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#1968 English canvas layer feedback banner translates locked/hidden/unavailable notices', () => {
  const doc = blank()
  const locked = node('rectangle', 10, 10, 80, 60)
  locked.locked = true
  const hidden = node('rectangle', 100, 10, 80, 60)
  hidden.visible = false
  const visible = node('rectangle', 200, 10, 80, 60)
  doc.nodes = { [locked.id]: locked, [hidden.id]: hidden, [visible.id]: visible }
  doc.pages[0].children = [locked.id, hidden.id, visible.id]

  const cases = [
    canvasLayerFeedback(doc, doc.pages[0].id, [locked.id]).message!,
    canvasLayerFeedback(doc, doc.pages[0].id, [hidden.id]).message!,
    canvasLayerFeedback(doc, doc.pages[0].id, [hidden.id, visible.id]).message!,
    canvasLayerFeedback(doc, doc.pages[0].id, ['missing-id']).message!,
  ]
  for (const raw of cases) {
    const en = presentChrome(raw, 'en')
    expect(en).not.toMatch(han)
    expect(en).not.toBe(raw)
  }
  expect(presentChrome(cases[0], 'en')).toBe('Layer is locked; selection bounds only')
  const canvasSource = readFileSync(new URL('./Canvas.tsx', import.meta.url), 'utf8')
  expect(canvasSource).toContain('{presentChrome(selectionFeedback.message, locale)}')
})

test('#1969 English stroke join renders Round instead of Corner radius in Inspector and MultiStylePanel', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blankForLocale('en')
  const a = node('rectangle', 10, 10, 100, 80)
  a.strokes = [{ ...stroke('#111827', 2), join: 'round' }]
  const b = node('rectangle', 140, 10, 100, 80)
  b.strokes = [{ ...stroke('#111827', 2), join: 'round' }]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id])

  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  const joinTrigger = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Join"]')
  expect(joinTrigger).not.toBeNull()
  expect(document.querySelector('select[aria-label="Join"]')).toBeNull()
  await act(async () => { joinTrigger!.click() })
  const joinMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Join"]')!
  expect(joinMenu).not.toBeNull()
  const joinOptions = [...joinMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [option.dataset.value, option.textContent])
  expect(joinOptions).toEqual([
    ['round', 'Round'],
    ['miter', 'Miter'],
    ['bevel', 'Bevel'],
  ])
  // Corner radius catalog mapping must stay intact for corner radius controls.
  expect(translateProperty('圆角', 'en')).toBe('Corner radius')

  editor.select([a.id, b.id])
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <MultiStylePanel editor={editor!} nodes={[a, b]} field="strokes" />
      </PendingEditContext.Provider>,
    )
  })
  const multiJoin = [...document.querySelectorAll<HTMLButtonElement>('button[role="combobox"]')]
    .find(button => button.getAttribute('aria-label') === 'Stroke 1 join' && button.dataset.value === 'round')
  if (!multiJoin) throw new Error('Missing multi-selection stroke join')
  await act(async () => multiJoin.click())
  const menu = document.getElementById(multiJoin.getAttribute('aria-controls') ?? '')
  expect(menu?.querySelector('[role="option"][data-value="round"]')?.textContent).toBe('Round')
  expect(menu?.querySelector('[role="option"][data-value="miter"]')).toBeTruthy()
})

test('#1970 App and desktop main sync window title with locale', () => {
  const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  expect(appSource).toContain('useDocumentWindowTitle(')
  const titleHelperSource = readFileSync(new URL('./document-window-title.ts', import.meta.url), 'utf8')
  expect(titleHelperSource).toContain("'Futureox Design · Design Studio'")
  expect(titleHelperSource).toContain("'Futureox Design · 设计工作室'")
  const mainSource = readFileSync(new URL('../../design-desktop/src/main.mjs', import.meta.url), 'utf8')
  const apply = mainSource.match(/^function applyInterfaceLocale\([^)]*\) \{[\s\S]*?^\}/m)?.[0]
  expect(apply, 'desktop must provide a locale application function').toBeDefined()
  const setTitle = vi.fn()
  const context = {
    interfaceLocale: 'zh-CN',
    window: { isDestroyed: vi.fn(() => false), setTitle },
    rebuildApplicationMenu: vi.fn(),
    refreshWindowsJumpList: vi.fn(),
  }
  runInNewContext(apply + "\napplyInterfaceLocale('en')", context)
  expect(context.interfaceLocale).toBe('en')
  expect(setTitle).toHaveBeenLastCalledWith('Futureox Design · Design Studio')

  runInNewContext(apply + "\napplyInterfaceLocale('zh-CN')", context)
  expect(context.interfaceLocale).toBe('zh-CN')
  expect(setTitle).toHaveBeenLastCalledWith('Futureox Design · 设计工作室')

  context.window.isDestroyed.mockReturnValue(true)
  runInNewContext(apply + "\napplyInterfaceLocale('en')", context)
  expect(setTitle).toHaveBeenCalledTimes(2)
})

test('#1971 English defaults create Untitled/Page 1/Page 2 and file toasts translate cleanly', () => {
  interfacePreference.set({ locale: 'en' })
  const enDoc = blankForLocale('en')
  expect(enDoc.name).toBe('Untitled')
  expect(enDoc.pages[0].name).toBe('Page 1')

  editor = new Editor(enDoc)
  expect(editor.addPage()).toBe(true)
  expect(editor.state.doc.pages[1].name).toBe('Page 2')

  const zhDoc = blankForLocale('zh-CN')
  expect(zhDoc.name).toBe('未命名设计')
  expect(zhDoc.pages[0].name).toBe('页面 1')
  // Authored Chinese document names are never translated at display time.
  expect(translateProfessional('未命名设计', 'en')).toBe('未命名设计')

  const toasts = [
    '已打开本机设计文件',
    '已导入独立本机副本；原文件与已有文档均已保留',
    '已导出便携设计文件',
    '已保存到本机设计文件',
    '新设计已保存到本机文档库',
    '另一个文件操作正在进行，请稍后重试',
    '已打开本机设计 · 版本 3',
    '自动保存失败，当前修改已保留：Disk full',
    '工作副本已写入，但持久化确认有警告：fsync slow',
    '已保存「Brand Kit」的先前版本；当前还有未保存的修改',
    '操作失败，当前画布已保留：EACCES',
    '已加载 3 张图片，单击或拖拽画布依次置入',
  ]
  for (const raw of toasts) {
    const translated = translateProfessional(raw, 'en')
    expect(translated).not.toMatch(han)
    expect(translated).not.toBe(raw)
  }
})

test('#1987 English Inspector renders Instance instead of Chinese 实例 for component instances', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blankForLocale('en')
  const comp = node('frame', 0, 0, 120, 80)
  comp.name = 'Primary Button'
  comp.component = { variants: {}, properties: {} }
  const inst = node('frame', 160, 0, 120, 80)
  inst.name = 'Button Copy'
  inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
  doc.nodes = { [comp.id]: comp, [inst.id]: inst }
  doc.pages[0].children = [comp.id, inst.id]
  editor = new Editor(doc)
  editor.select([inst.id])

  for (const uiMode of ['figma', 'sketch'] as const) {
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode })
      root.render(
        <PendingEditContext.Provider value={editor!}>
          <Inspector editor={editor!} />
        </PendingEditContext.Provider>,
      )
    })
    const title = uiMode === 'figma'
      ? document.querySelector('.property-selection-title h2')?.textContent?.trim()
      : document.querySelector('.panel-tabs > span')?.textContent?.trim()
    expect(title).toBe('Instance')
    expect(title).not.toMatch(han)
  }
})

test('#1990 English fill type menu and mesh gradient editor have no Chinese 网格渐变 leaks', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blankForLocale('en')
  const shape = node('rectangle', 10, 10, 140, 100)
  shape.fills = [{ ...paint('#4f46e5'), kind: 'mesh', mesh: defaultMeshGradient() }]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])

  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  const fillTypeTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="Fill type"]')
  expect(fillTypeTrigger).not.toBeNull()
  await act(async () => { fillTypeTrigger!.click() })
  const fillMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Fill type"]')
  expect(fillMenu).not.toBeNull()
  const fillOptions = [...fillMenu!.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent ?? '')
  expect(fillOptions).toContain('Mesh gradient')
  for (const optionText of fillOptions) expect(optionText).not.toMatch(han)

  await act(async () => {
    root.render(<MeshGradientEditor mesh={defaultMeshGradient()} onChange={() => {}} />)
  })
  const meshRoot = document.querySelector('[data-testid="mesh-gradient-editor"]')!
  expect(meshRoot.textContent).not.toMatch(han)
  expect(meshRoot.getAttribute('aria-label') ?? '').not.toMatch(han)
  for (const el of meshRoot.querySelectorAll('[aria-label]')) {
    expect(el.getAttribute('aria-label') ?? '').not.toMatch(han)
  }
})
