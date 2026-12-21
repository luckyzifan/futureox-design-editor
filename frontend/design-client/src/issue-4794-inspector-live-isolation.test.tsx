// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, effect, node } from './model'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { clearLiveTextGeometry, setLiveTextGeometry } from './live-text-geometry'

const canary = vi.hoisted(() => ({ layout: 0 }))
vi.mock('./LayoutPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./LayoutPanel')>()
  const React = await import('react')
  return {
    ...actual,
    LayoutPanel: (props: Parameters<typeof actual.LayoutPanel>[0]) => {
      canary.layout++
      return React.createElement(actual.LayoutPanel, props)
    },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const cleanups: Array<() => void> = []

function mountInspector(element: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => { root.render(element) })
  cleanups.push(() => {
    act(() => { root.unmount() })
    host.remove()
  })
  return host
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

test('live geometry, rotation, pivot, text size and blur channels update only their leaf fields, not Inspector sections', () => {
  const doc = blank('Issue 4794 live fields')
  const rect = node('rectangle', 20, 30, 100, 80)
  rect.effects = [effect('blur'), effect('zoom-blur')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editor.select([rect.id])
  const host = mountInspector(
    <PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>,
  )
  const input = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  const layoutBaseline = canary.layout
  expect(input('X').value).toBe('20')
  expect(input('Y').value).toBe('30')
  expect(input('W').value).toBe('100')
  expect(input('H').value).toBe('80')

  act(() => {
    editor.begin('Move')
    for (let i = 0; i < 20; i++) {
      editor.setLiveGeometry({
        session: editor.sessionGeneration,
        page: editor.state.page,
        documentId: editor.state.doc.id,
        patches: { [rect.id]: { transform: [1, 0, 0, 1, 20 + i * 3, 30 + i * 2] } },
      })
    }
  })
  expect(Number(input('X').value)).toBeCloseTo(77, 5)
  expect(Number(input('Y').value)).toBeCloseTo(68, 5)
  expect(canary.layout).toBe(layoutBaseline)
  act(() => { editor.setLiveGeometry(null); editor.cancel() })
  const settledLayout = canary.layout

  act(() => {
    editor.begin('Rotate')
    for (let i = 1; i <= 10; i++) {
      editor.setLiveRotation({
        session: editor.sessionGeneration,
        page: editor.state.page,
        documentId: editor.state.doc.id,
        textById: { [rect.id]: String(i * 10) },
      })
    }
  })
  expect(Number(input('旋转 °').value)).toBeCloseTo(100, 5)
  expect(canary.layout).toBe(settledLayout)
  act(() => { editor.setLiveRotation(null); editor.cancel() })
  const afterRotation = canary.layout

  act(() => { editor.setSelectionPivot({ point: { x: 0.25, y: 0.75 }, visible: true }) })
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="切换自定义旋转中心"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(canary.layout).toBe(afterRotation)

  act(() => {
    setLiveTextGeometry(editor, {
      nodeId: rect.id,
      session: editor.sessionGeneration,
      page: editor.state.page,
      documentId: editor.state.doc.id,
      width: 222,
      height: 111,
      transform: [1, 0, 0, 1, 20, 30],
    })
  })
  expect(Number(input('W').value)).toBeCloseTo(222, 5)
  expect(Number(input('H').value)).toBeCloseTo(111, 5)
  expect(canary.layout).toBe(afterRotation)
  act(() => { clearLiveTextGeometry(editor, rect.id) })

  act(() => {
    editor.begin('Blur drag')
    editor.setLiveBlur({
      session: editor.sessionGeneration,
      page: editor.state.page,
      documentId: editor.state.doc.id,
      nodeId: rect.id,
      effectId: rect.effects[1].id,
      zoomCenter: [0.25, 0.75],
    })
  })
  expect(canary.layout).toBe(afterRotation)
  act(() => { editor.setLiveBlur(null); editor.cancel() })
  editor.dispose()
})
