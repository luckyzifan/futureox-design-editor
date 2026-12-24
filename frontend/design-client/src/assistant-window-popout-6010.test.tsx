// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, node } from './model'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import DesignAgentPanel from './design-ai/DesignAgentPanel'

test('#6010 closed event resets popout state and published undo so the first reopen click works', async () => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} } })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Element.prototype.scrollTo = () => {}
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const callbacks = new Set<(event: AssistantWindowEvent) => void>()
  const opened: AssistantWindowSnapshot[] = []
  const open = vi.fn(async (value: AssistantWindowSnapshot) => { opened.push(value); return { status: 'ok' as const } })
  const close = vi.fn(async () => ({ status: 'ok' as const }))
  const desktop = Object.getOwnPropertyDescriptor(window, 'coreDesktop')
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, assistantWindow: {
    open,
    update: async () => ({ status: 'ok' as const }),
    close,
    subscribe: (callback: (event: AssistantWindowEvent) => void) => {
      callbacks.add(callback)
      return () => callbacks.delete(callback)
    },
  } } })
  const doc = blank('Popout Owner')
  const a = node('rectangle', 0, 0, 24, 24)
  doc.nodes[a.id] = a
  doc.pages[0].children = [a.id]
  const editor = new Editor(doc)
  try {
    editor.update([a.id], { name: 'First edit' }, 'First edit')
    await act(async () => root.render(<DesignAgentPanel editor={editor} onClose={() => {}} />))
    const button = () => host.querySelector<HTMLButtonElement>('[data-testid="assistant-popout"]')!
    await act(async () => button().click())
    expect(open).toHaveBeenCalledTimes(1)
    expect(button().getAttribute('aria-pressed')).toBe('true')
    const firstToken = opened.at(-1)?.undoToken
    expect(firstToken).toBeTruthy()

    await act(async () => { for (const receive of callbacks) receive({ kind: 'closed' }) })
    expect(button().getAttribute('aria-pressed')).toBe('false')

    await act(async () => button().click())
    expect(open).toHaveBeenCalledTimes(2)
    expect(button().getAttribute('aria-pressed')).toBe('true')
    expect(opened.at(-1)?.undoToken).toBeTruthy()
    expect(opened.at(-1)?.undoToken).not.toBe(firstToken)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    host.remove()
    if (desktop) Object.defineProperty(window, 'coreDesktop', desktop)
    else Reflect.deleteProperty(window, 'coreDesktop')
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
