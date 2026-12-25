// @vitest-environment jsdom
import { act, Profiler, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { Inspector } from './Inspector'
import { TextStylePanel } from './TextStylePanel'
import { ReviewsPanel } from './ReviewsPanel'
import { LayerFindPanel } from './LayerFindPanel'
import { SettingsDialog } from './SettingsDialog'
import { interfacePreference } from './interface-preference'
import { parseTxtDataset, populateSketchData, registerGlobalSketchDataset, removeGlobalSketchDataset } from './sketch-data'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: class { observe() {} disconnect() {} },
})
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
})

const cleanups: Array<() => void> = []

function mountUi(element: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => { root.render(element) })
  const cleanup = () => {
    act(() => { root.unmount() })
    host.remove()
  }
  cleanups.push(cleanup)
  return host
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

function sampleDocument() {
  const doc = blank('Issue 4794 panels')
  const rect = node('rectangle', 20, 40, 100, 60)
  const text = node('text', 30, 120, 180, 40)
  text.text = 'Typography'
  doc.nodes[rect.id] = rect
  doc.nodes[text.id] = text
  doc.pages[0].children.push(rect.id, text.id)
  return { doc, rect, text }
}

describe('issue #4794 panel subscription granularity', () => {
  test('Inspector, TextStylePanel, ReviewsPanel, LayerFindPanel and SettingsDialog ignore hover, toast and camera writes', () => {
    const { doc, rect, text } = sampleDocument()
    const editor = new Editor(doc)
    editor.select([rect.id])
    const commits = { inspector: 0, text: 0, reviews: 0, find: 0, settings: 0 }
    const onRender = (key: keyof typeof commits) => () => { commits[key]++ }
    mountUi(<>
      <Profiler id="inspector" onRender={onRender('inspector')}><Inspector editor={editor} /></Profiler>
      <Profiler id="text" onRender={onRender('text')}><TextStylePanel editor={editor} node={editor.state.doc.nodes[text.id]} ids={[text.id]} /></Profiler>
      <Profiler id="reviews" onRender={onRender('reviews')}><ReviewsPanel editor={editor} /></Profiler>
      <Profiler id="find" onRender={onRender('find')}><LayerFindPanel editor={editor} generation={1} refocus={0} /></Profiler>
      <Profiler id="settings" onRender={onRender('settings')}><SettingsDialog editor={editor} onClose={() => {}} /></Profiler>
    </>)
    const baseline = { ...commits }
    act(() => {
      for (let i = 0; i < 30; i++) {
        editor.set({ hover: i % 2 ? rect.id : text.id, hoverSource: i % 2 ? 'canvas' : 'layers' })
      }
    })
    expect(commits).toEqual(baseline)
    act(() => editor.notify('提示消息'))
    expect(commits).toEqual(baseline)
    act(() => editor.set({ view: { x: 120, y: -80, zoom: 1.75 } }))
    expect(commits).toEqual(baseline)

    // Real panel inputs still propagate immediately.
    act(() => {
      editor.update([rect.id], { opacity: 0.45 }, '修改透明度')
    })
    expect(commits.inspector).toBeGreaterThan(baseline.inspector)
    expect(commits.text).toBeGreaterThan(baseline.text)
    expect(commits.reviews).toBeGreaterThan(baseline.reviews)
    expect(commits.find).toBeGreaterThan(baseline.find)
    expect(commits.settings).toBe(baseline.settings)
    act(() => {
      editor.set({ scrollWheelZoom: !editor.state.scrollWheelZoom })
    })
    expect(commits.settings).toBeGreaterThan(baseline.settings)
    editor.dispose()
  })
})

test('Sketch data settings react to document datasets after opening the data tab', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, text } = sampleDocument()
  const editor = new Editor(doc)
  const dataset = parseTxtDataset('QA document dataset', 'One\nTwo')
  try {
    registerGlobalSketchDataset(dataset)
    populateSketchData(editor, { datasetId: dataset.id, targetIds: [text.id], order: 'sequential' })
    removeGlobalSketchDataset(dataset.id)
    mountUi(<SettingsDialog editor={editor} onClose={() => {}} initialSection="input" />)
    const dataTab = document.querySelector<HTMLButtonElement>('[role="tab"][id$="-tab-data"]')
    expect(dataTab).toBeTruthy()
    if (!dataTab) throw new Error('Sketch Data tab missing')
    act(() => dataTab.click())
    const item = () => document.querySelector(`[data-dataset-id="${dataset.id}"]`)
    expect(item()).toBeTruthy()
    act(() => editor.undo())
    expect(item()).toBeNull()
    act(() => editor.redo())
    expect(item()).toBeTruthy()
  } finally { removeGlobalSketchDataset(dataset.id); editor.dispose() }
})
