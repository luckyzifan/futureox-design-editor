// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { ExportPanel } from './ExportPanel'
import { Editor } from './engine'
import { bindExportSelectedRequest, requestExportSelected } from './export-request'
import { interfacePreference } from './interface-preference'
import { blank } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('#4387 page export opens with the page scope selected even when layers are selected', async () => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const editor = new Editor(blank('Export page'))
  const shape = editor.add('rectangle', { x: 0, y: 0, width: 80, height: 60 })
  editor.select([shape])
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} initialTarget="page" />))
    const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')]
    expect(radios).toHaveLength(4)
    expect(radios[0].checked).toBe(true)
    expect(radios[3].checked).toBe(false)
    expect(document.body.textContent).not.toContain('选区暂无导出预设')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
    interfacePreference.reset()
  }
})

test('#4387 export requests carry the explicit panel scope', () => {
  const editor = new Editor(blank('Export request'))
  const seen: string[] = []
  const unbind = bindExportSelectedRequest(editor, scope => { seen.push(scope) })
  try {
    requestExportSelected(editor)
    requestExportSelected(editor, 'page')
    expect(seen).toEqual(['selection-presets', 'page'])
  } finally {
    unbind()
    editor.dispose()
  }
})
