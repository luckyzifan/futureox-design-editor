// @vitest-environment jsdom
// Sketch border side picker and its per-side fields follow top, left, bottom, right.
// The side picker is now the app-owned AppSelect listbox (#3558).
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { SketchBorderControls } from './SketchBorderControls'
import { blank, node, stroke } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(async () => {
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

test('Sketch border sides and their fields follow top, left, bottom, right', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank(), rect = node('rectangle', 0, 0, 100, 100)
  rect.strokes = [{ ...stroke(), width: 4, sideWeights: [1, 2, 3, 4] }]
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(
      <PendingEditContext.Provider value={editor}>
        <SketchBorderControls nodes={[rect]} index={0} update={() => {}} scale={() => 1} widthField={null} positionField={null} />
      </PendingEditContext.Provider>,
    ))
    expect(host.querySelector('select[aria-label="边框 1 边"]')).toBeNull()
    const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="边框 1 边"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('自定义')
    await act(async () => { trigger.click() })
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="边框 1 边"] [role="option"]')]
    expect(options.map(option => option.textContent)).toEqual(['全部', '上', '左', '下', '右', '自定义'])
    expect(options.map(option => option.getAttribute('aria-selected'))).toEqual(['false', 'false', 'false', 'false', 'false', 'true'])
    // sideWeights stays [top, right, bottom, left]; only the presentation order changes.
    const values = [...host.querySelectorAll<HTMLInputElement>('.sketch-border-weights input[aria-label]')]
      .map(input => [input.getAttribute('aria-label'), Number(input.value)])
    expect(values).toEqual([['上边粗细', 1], ['左边粗细', 4], ['下边粗细', 3], ['右边粗细', 2]])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
  }
})
