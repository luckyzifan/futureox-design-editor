// @vitest-environment jsdom
import { act, Profiler, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { shallowEqual, useEditorPanelSlice } from './editor-selectors'
import { ViewControls } from './ViewControls'
import { PageList } from './PageList'
import { CanvasGuides } from './CanvasGuides'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cleanups: Array<() => void> = []

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  const cleanup = () => {
    act(() => {
      root.unmount()
    })
    host.remove()
  }
  cleanups.push(cleanup)
  return { host, root }
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

function sampleEditor() {
  const doc = blank()
  const page = doc.pages[0]
  const a = node('rectangle', 10, 20, 100, 60)
  const b = node('rectangle', 150, 20, 100, 60)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  page.children.push(a.id, b.id)
  return { editor: new Editor(doc), a, b }
}

describe('editor-selectors', () => {
  test('shallowEqual compares flat objects accurately', () => {
    const obj = { a: 1, b: 'x', c: NaN }
    expect(shallowEqual(obj, obj)).toBe(true)
    expect(shallowEqual(obj, { a: 1, b: 'x', c: NaN })).toBe(true)
    expect(shallowEqual(obj, { a: 2, b: 'x', c: NaN })).toBe(false)
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 } as unknown as { a: number })).toBe(false)
    expect(shallowEqual(null, {})).toBe(false)
  })

  test('useEditorPanelSlice ignores unrelated state writes and refreshes when deps or editor change', () => {
    const { editor, a, b } = sampleEditor()
    const { editor: editor2 } = sampleEditor()
    let renders = 0
    let latestGrid = false
    let latestTool = ''
    let setModeExternal!: (mode: 'figma' | 'sketch') => void
    let setEditorExternal!: (next: Editor) => void

    function Probe() {
      const [mode, setMode] = useState<'figma' | 'sketch'>('figma')
      const [currentEditor, setCurrentEditor] = useState<Editor>(editor)
      setModeExternal = setMode
      setEditorExternal = setCurrentEditor
      const slice = useEditorPanelSlice(
        currentEditor,
        panel => panel,
        (prev, next) =>
          prev.tool === next.tool &&
          (mode !== 'sketch' || prev.grid === next.grid),
        [mode],
      )
      renders++
      latestGrid = slice.grid
      latestTool = slice.tool
      return <div data-tool={slice.tool} data-grid={String(slice.grid)} />
    }

    mount(<Probe />)
    expect(renders).toBe(1)
    expect(latestGrid).toBe(false)
    expect(latestTool).toBe('select')

    // Unrelated writes (hover, toast, grid in figma mode, camera) must not re-render.
    act(() => {
      editor.set({ hover: a.id, hoverSource: 'canvas' })
      editor.set({ hover: b.id, hoverSource: 'layers' })
      editor.set({ message: '已保存', messageSerial: 1 })
      editor.set({ grid: true })
      editor.set({ view: { x: 100, y: 200, zoom: 2 } })
    })
    expect(renders).toBe(1)

    // Switching deps (`mode` -> sketch) must invalidate the cached snapshot and observe `grid: true`.
    act(() => {
      setModeExternal('sketch')
    })
    expect(renders).toBe(2)
    expect(latestGrid).toBe(true)

    // Relevant field change in sketch mode triggers an update.
    act(() => {
      editor.set({ grid: false })
    })
    expect(renders).toBe(3)
    expect(latestGrid).toBe(false)

    // Relevant tool change triggers an update.
    act(() => {
      editor.set({ tool: 'rectangle' })
    })
    expect(renders).toBe(4)
    expect(latestTool).toBe('rectangle')

    // Swapping editor instance immediately reads from the new editor.
    act(() => {
      editor2.set({ tool: 'ellipse', grid: true })
      setEditorExternal(editor2)
    })
    expect(renders).toBe(5)
    expect(latestTool).toBe('ellipse')
    expect(latestGrid).toBe(true)
  })

  test('ViewControls skips outer re-renders during camera zoom and hover updates while keeping zoom readout live', () => {
    const { editor, a, b } = sampleEditor()
    let commits = 0
    const onRender = () => { commits++ }
    const fit = () => {}
    const size = { width: 1200, height: 800 }

    const { host } = mount(
      <Profiler id="view-controls" onRender={onRender}>
        <ViewControls editor={editor} size={size} fit={fit} />
      </Profiler>,
    )
    const baseline = commits
    expect(host.querySelector('[data-testid="zoom-readout"]')?.textContent).toBe('100%')

    // Hover and toast notifications must not re-render ViewControls at all.
    act(() => {
      editor.set({ hover: a.id, hoverSource: 'canvas' })
      editor.set({ hover: b.id, hoverSource: 'canvas' })
      editor.notify('操作完成')
    })
    expect(commits).toBe(baseline)

    // Live camera zoom updates only the isolated summary leaf (not the outer menu body).
    // Note: Profiler wraps ViewControls so leaf commits inside ViewControls still fire onRender;
    // verify the readout updates accurately while hover + doc edits stay at 0 extra commits.
    act(() => {
      editor.set({ view: { x: 0, y: 0, zoom: 2 } })
    })
    expect(host.querySelector('[data-testid="zoom-readout"]')?.textContent).toBe('200%')

    const afterZoom = commits
    act(() => {
      editor.update([a.id], { opacity: 0.5 }, '修改透明度')
      editor.set({ hover: null, hoverSource: null })
    })
    expect(commits).toBe(afterZoom)
  })

  test('CanvasGuides, CanvasLayoutHandles, and CanvasSmartSelection ignore hover and toast updates', () => {
    const { editor, a, b } = sampleEditor()
    let guideCommits = 0
    let layoutCommits = 0
    let smartCommits = 0
    const view = { x: 0, y: 0, zoom: 1 }
    const size = { width: 1200, height: 800 }
    const intercept = () => false

    mount(
      <>
        <Profiler id="guides" onRender={() => { guideCommits++ }}>
          <CanvasGuides editor={editor} view={view} size={size} intercept={intercept} />
        </Profiler>
        <Profiler id="layout" onRender={() => { layoutCommits++ }}>
          <CanvasLayoutHandles editor={editor} view={view} size={size} visible />
        </Profiler>
        <Profiler id="smart" onRender={() => { smartCommits++ }}>
          <CanvasSmartSelection editor={editor} view={view} size={size} visible />
        </Profiler>
      </>,
    )

    const g0 = guideCommits, l0 = layoutCommits, s0 = smartCommits
    act(() => {
      for (let i = 0; i < 10; i++) {
        editor.set({ hover: i % 2 === 0 ? a.id : b.id, hoverSource: 'canvas' })
      }
      editor.notify('提示消息')
    })
    expect(guideCommits).toBe(g0)
    expect(layoutCommits).toBe(l0)
    expect(smartCommits).toBe(s0)
  })

  test('PageList updates when pages change and skips hover/node-edit re-renders', () => {
    const { editor, a } = sampleEditor()
    let commits = 0
    const { host } = mount(
      <Profiler id="page-list" onRender={() => { commits++ }}>
        <PageList editor={editor} onRename={() => {}} defaultExpanded />
      </Profiler>,
    )
    expect(host.querySelectorAll('.page-row').length).toBe(1)
    const afterMount = commits

    act(() => {
      for (let i = 0; i < 30; i++) {
        editor.set({ hover: i % 2 ? a.id : null, hoverSource: 'canvas' })
      }
      editor.notify('提示')
      editor.set({ view: { x: 100, y: 200, zoom: 2 } })
      editor.update([a.id], { opacity: 0.4 }, '修改透明度')
    })
    expect(host.querySelectorAll('.page-row').length).toBe(1)
    expect(commits).toBe(afterMount)

    act(() => {
      editor.addPage()
    })
    expect(host.querySelectorAll('.page-row').length).toBe(2)
    expect(commits).toBeGreaterThan(afterMount)
  })

  test('Inspector ignores hover and toast writes while following selection and document updates', () => {
    const { editor, a } = sampleEditor()
    let commits = 0
    const { host } = mount(
      <Profiler id="inspector" onRender={() => { commits++ }}>
        <Inspector editor={editor} />
      </Profiler>,
    )
    const afterMount = commits
    act(() => {
      for (let i = 0; i < 8; i++) editor.set({ hover: i % 2 === 0 ? a.id : null, hoverSource: 'canvas' })
      editor.notify('已保存')
    })
    expect(commits).toBe(afterMount)

    act(() => { editor.select([a.id]) })
    expect(host.textContent).toContain('矩形')
    act(() => { editor.update([a.id], { opacity: 0.5 }, '修改透明度') })
    expect(commits).toBeGreaterThan(afterMount)
  })

  test('SelectionColorsPanel updates when selection or colors change while skipping hover/toast re-renders', () => {
    const { editor, a, b } = sampleEditor()
    editor.update([a.id], { fills: [paint('#ff0000')] }, 'fill a')
    editor.update([b.id], { fills: [paint('#00ff00')] }, 'fill b')
    editor.select([a.id, b.id])
    let commits = 0
    const { host } = mount(
      <Profiler id="selection-colors" onRender={() => { commits++ }}>
        <SelectionColorsPanel editor={editor} />
      </Profiler>,
    )
    expect(host.querySelectorAll('.selection-color-row').length).toBe(2)
    const afterMount = commits

    // Hover and toast notifications must not re-render SelectionColorsPanel.
    act(() => {
      editor.set({ hover: a.id, hoverSource: 'canvas' })
      editor.set({ hover: b.id, hoverSource: 'canvas' })
      editor.notify('通知')
    })
    expect(commits).toBe(afterMount)

    // Selection and document color edits still update immediately even under React.memo.
    act(() => {
      editor.select([a.id])
    })
    expect(commits).toBeGreaterThan(afterMount)
    // #4649: single plain leaf layers hide Selection Colors in Figma mode; re-selecting both restores rows.
    expect(host.querySelectorAll('.selection-color-row').length).toBe(0)
    act(() => {
      editor.update([b.id], { fills: [paint('#ff0000')] }, 'unify b')
      editor.select([a.id, b.id])
    })
    expect(host.querySelectorAll('.selection-color-row').length).toBe(1)
    expect(host.querySelector('[data-selection-color="#ff0000"]')).not.toBeNull()
  })
})
