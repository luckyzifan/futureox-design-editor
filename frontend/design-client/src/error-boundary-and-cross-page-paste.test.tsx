// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './ErrorBoundary'
import { Editor } from './engine'
import { blank, node, uid } from './model'

describe('ErrorBoundary (#2320)', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  test('catches render errors in panel variant, isolates siblings, and recovers on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let shouldThrow = true
    function FlakyPanel() {
      if (shouldThrow) throw new Error('boom')
      return <div data-testid="recovered-panel">Recovered</div>
    }
    const onClose = vi.fn()
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const root = createRoot(mount)

    await act(async () => {
      root.render(
        <div>
          <div data-testid="healthy-canvas">Canvas OK</div>
          <ErrorBoundary variant="panel" label="测试面板" onClose={onClose}>
            <FlakyPanel />
          </ErrorBoundary>
        </div>,
      )
    })

    expect(mount.querySelector('[data-testid="healthy-canvas"]')?.textContent).toBe('Canvas OK')
    const alert = mount.querySelector('[data-testid="panel-error-boundary"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('测试面板加载失败')

    // Retry recovers once the failure clears
    shouldThrow = false
    const retryBtn = [...alert!.querySelectorAll('button')].find(b => b.textContent === '重试')!
    await act(async () => { retryBtn.click() })
    expect(mount.querySelector('[data-testid="recovered-panel"]')?.textContent).toBe('Recovered')
    expect(mount.querySelector('[data-testid="panel-error-boundary"]')).toBeNull()

    await act(async () => { root.unmount() })
  })

  test('catches root render errors with recoverable fallback UI', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function BrokenApp(): never {
      throw new Error('root crash')
    }
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const root = createRoot(mount)
    await act(async () => {
      root.render(
        <ErrorBoundary variant="root">
          <BrokenApp />
        </ErrorBoundary>,
      )
    })
    expect(mount.querySelector('[data-testid="root-error-boundary"]')).not.toBeNull()
    await act(async () => { root.unmount() })
  })
})

describe('cross-page multi-parent paste (#2319)', () => {
  test('pasting multi-parent selection on a different page lands on the active destination page', () => {
    const doc = blank('cross-page-paste')
    const page1 = doc.pages[0]
    const page2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#f5f5f5' }
    doc.pages.push(page2)

    const frameA = node('frame', 0, 0, 200, 200)
    const frameB = node('frame', 300, 0, 200, 200)
    const childA = node('rectangle', 10, 10, 40, 40)
    const childB = node('rectangle', 20, 20, 50, 50)
    frameA.children = [childA.id]
    frameB.children = [childB.id]
    doc.nodes[frameA.id] = frameA
    doc.nodes[frameB.id] = frameB
    doc.nodes[childA.id] = childA
    doc.nodes[childB.id] = childB
    page1.children = [frameA.id, frameB.id]

    const editor = new Editor(doc)
    try {
      // Select nodes under two different parent frames on Page 1 and copy
      editor.select([childA.id, childB.id])
      editor.copy()

      // Switch to Page 2 and paste-in-place AND pasteToSelection (both call pasteUnderSourceParents)
      expect(editor.switchPage(page2.id)).toBe(true)
      editor.paste(true)

      let p1After = editor.state.doc.pages.find(p => p.id === page1.id)!
      let p2After = editor.state.doc.pages.find(p => p.id === page2.id)!
      // Page 1 frames must NOT receive the pasted copies
      expect(editor.state.doc.nodes[frameA.id].children).toEqual([childA.id])
      expect(editor.state.doc.nodes[frameB.id].children).toEqual([childB.id])
      expect(p1After.children).toEqual([frameA.id, frameB.id])
      // Page 2 MUST receive both pasted copies
      expect(p2After.children).toHaveLength(2)
      expect(editor.state.selection).toEqual(p2After.children)

      // Also verify pasteToSelection() across pages lands on Page 2
      editor.select([])
      editor.pasteToSelection()
      p2After = editor.state.doc.pages.find(p => p.id === page2.id)!
      expect(p2After.children).toHaveLength(4)
      expect(editor.state.doc.nodes[frameA.id].children).toEqual([childA.id])
      expect(editor.state.doc.nodes[frameB.id].children).toEqual([childB.id])

      // Positive control: same-page multi-parent paste still places copies under their respective source parents
      expect(editor.switchPage(page1.id)).toBe(true)
      editor.select([childA.id, childB.id])
      editor.copy()
      editor.paste(true)
      p1After = editor.state.doc.pages.find(p => p.id === page1.id)!
      expect(editor.state.doc.nodes[frameA.id].children).toHaveLength(2)
      expect(editor.state.doc.nodes[frameB.id].children).toHaveLength(2)
      expect(p1After.children).toEqual([frameA.id, frameB.id])
    } finally {
      editor.dispose()
    }
  })
})
