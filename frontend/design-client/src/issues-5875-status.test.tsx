// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { AppStatusFooter } from './app-status-chrome'
import { CanvasOverview } from './CanvasOverview'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { Editor } from './engine'
import { blank, node } from './model'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const editors: Editor[] = []
afterEach(async () => {
  vi.useRealTimers()
  if (root) await act(async () => { root?.unmount() })
  root = null
  document.body.replaceChildren()
  editors.splice(0).forEach(editor => editor.dispose())
})

function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return act(async () => { root!.render(element) })
}

test('#5875 CanvasOverview draws section child frames and keeps the viewport in the fitted camera', async () => {
  const doc = blank('Overview sections')
  const section = node('section', 0, 0, 500, 400)
  const frame = node('frame', 40, 50, 200, 120)
  section.children = [frame.id]
  doc.nodes = { [section.id]: section, [frame.id]: frame }
  doc.pages[0].children = [section.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const entries = new CanvasSceneSnapshots().currentScene(editor.state.doc, editor.state.page).entries
  await mount(<CanvasOverview editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }}
    size={{ width: 800, height: 600 }} label="Minimap" />)
  const layers = [...document.querySelectorAll('.canvas-overview-layer')]
  expect(layers).toHaveLength(2)
  expect(document.querySelector('[data-testid="canvas-overview-viewport"]')).not.toBeNull()
})

test('structured non-error footer notices auto-dismiss while structured failures stay', async () => {
  vi.useFakeTimers()
  const editor = new Editor(blank('Status footer'))
  editors.push(editor)
  await mount(<AppStatusFooter editor={editor} uiMode="sketch" locale="zh-CN" figmaScreenReader={false} />)
  await act(async () => {
    editor.notify('宽度已设为固定：A', { key: 'sizingSetToFixed', axis: 'width', layerName: 'A' })
    await vi.advanceTimersByTimeAsync(4300)
  })
  expect(editor.state.message).toBe('就绪')
  await act(async () => {
    editor.notify('导出失败', { key: 'figExportFailed', error: 'boom' })
    await vi.advanceTimersByTimeAsync(4300)
  })
  expect(editor.state.messagePresentation?.status.key).toBe('figExportFailed')
})
