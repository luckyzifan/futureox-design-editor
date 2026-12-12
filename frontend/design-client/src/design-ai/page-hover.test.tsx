// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import { PageList } from '../PageList'
import { AGENT_TARGET_EVENT } from './target-event'

let root: Root | undefined
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })

test('the page AI control appears on hover and targets that page', async () => {
  const editor = new Editor(blank('页面'))
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const seen: Array<{ pageId?: string; prompt?: string; send?: boolean; previousPageId?: string }> = []
  const onTarget = (event: Event) => seen.push((event as CustomEvent).detail)
  window.addEventListener(AGENT_TARGET_EVENT, onTarget)
  await act(async () => { root!.render(<PageList editor={editor} onRename={() => {}} />) })
  const listToggle = document.querySelector<HTMLButtonElement>('.pages-current')!
  expect(listToggle.getAttribute('aria-expanded')).toBe('false')
  await act(async () => { listToggle.click() })
  expect(listToggle.getAttribute('aria-expanded')).toBe('true')
  const row = document.querySelector<HTMLElement>('.page-row')!
  const button = row.querySelector<HTMLButtonElement>('.page-ai')!
  // Keyboard users can always reach this entry; hover only changes visibility.
  expect(button.hasAttribute('aria-hidden')).toBe(false)
  expect(button.tabIndex).toBe(0)
  expect(button.classList.contains('visible')).toBe(false)
  await act(async () => { row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  expect(button.hasAttribute('aria-hidden')).toBe(false)
  expect(button.tabIndex).toBe(0)
  expect(button.classList.contains('visible')).toBe(true)
  await act(async () => { button.click() })
  expect(document.querySelector('.page-ai-pop')).toBeNull()
  expect(seen[0]?.pageId).toBe(editor.state.page)
  expect(seen[0]?.previousPageId).toBe(editor.state.page)
  expect(seen[0]?.prompt).toContain('细节调整')
  expect(seen[0]?.send).toBe(false)
  window.removeEventListener(AGENT_TARGET_EVENT, onTarget)
  editor.dispose()
})
