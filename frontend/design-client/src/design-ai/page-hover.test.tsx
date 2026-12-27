// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PageList } from '../PageList'

let root: Root | undefined
afterEach(() => { act(() => root?.unmount()); root = undefined; interfacePreference.reset(); document.body.innerHTML = '' })

test('#8135 page rows omit non-native AI pill and options buttons across both Figma and Sketch layouts', async () => {
  const editor = new Editor(blank('页面'))
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  for (const uiMode of ['figma', 'sketch'] as const) {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    await act(async () => { root!.render(<PageList editor={editor} onRename={() => {}} defaultExpanded />) })
    const listToggle = document.querySelector<HTMLButtonElement>('.pages-current')!
    if (listToggle.getAttribute('aria-expanded') === 'false') {
      await act(async () => { listToggle.click() })
    }
    const row = document.querySelector<HTMLElement>('.page-row')!
    expect(row.querySelector('.page-ai')).toBeNull()
    expect(row.querySelector('.page-options')).toBeNull()
    await act(async () => { row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(row.querySelector('.page-ai')).toBeNull()
    expect(row.querySelector('.page-options')).toBeNull()
    expect(document.querySelector('.page-ai-pop')).toBeNull()
  }
  editor.dispose()
})
