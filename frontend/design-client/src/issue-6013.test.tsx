// @vitest-environment jsdom
// Focused regressions for the remaining #6013 lifecycle gaps: targeted large
// source-change notice, host session release on unmount, and no banner leak.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LargeDocumentWorkspace, type SourceWorkspace } from './LargeDocumentWorkspace'
import { SourceDocumentStatus } from './SourceDocumentStatus'
import { Editor } from './engine'
import { blank } from './model'
import type { LargeDocumentBridge } from './desktop'
import { installTestGlobals } from './test-dom'

const opened = {
  status: 'ok' as const,
  owner: { documentId: 'large-source', sessionEpoch: 1 },
  revision: 0, name: 'watch-117.sketch', format: 'sketch' as const,
  expandedBytes: 100, maxExpandedBytes: 1000, indexedObjects: 1,
  dirty: false, undoCount: 0, redoCount: 0,
}
let root: Root
let parent: Editor
let mount: HTMLDivElement
let current: SourceWorkspace | null
function workbench(source: SourceWorkspace) {
  current = source
  return <div ref={source.canvas}>{source.navigation}<SourceDocumentStatus source={source}/></div>
}
beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
  parent = new Editor(blank('Original design'))
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  current = null
})
afterEach(async () => {
  await act(async () => root.unmount())
  parent.dispose()
  mount.remove()
  current = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#6013 external source change reaches the active large workspace only', async () => {
  let listener: ((changed: boolean) => void) | undefined
  const close = vi.fn(async () => ({ status: 'ok' as const }))
  const bridge = {
    open: async () => opened,
    children: async () => ({ status: 'ok', items: [], total: 0, hasMore: false }),
    close,
    onSourceChanged: (callback: (changed: boolean) => void) => { listener = callback; return () => { listener = undefined } },
  } as unknown as LargeDocumentBridge
  await act(async () => root.render(<LargeDocumentWorkspace bridge={bridge} parentEditor={parent}
    renderWorkbench={workbench} onExit={() => {}} onWindowClose={async () => {}} />))
  await act(async () => { await Promise.resolve() })
  expect(listener).toBeTypeOf('function')
  await act(async () => listener!(true))
  expect(current?.sourceChanged).toBe(true)
  expect(document.querySelector('[data-testid="source-changed-banner"]')).not.toBeNull()
  expect(document.body.textContent).toContain('源文件已在磁盘上变更')
  await act(async () => { current?.dismissSourceChanged?.() })
  expect(document.querySelector('[data-testid="source-changed-banner"]')).toBeNull()
})

test('#6013 unmount/ErrorBoundary teardown closes the host large-document session', async () => {
  const close = vi.fn(async () => ({ status: 'ok' as const }))
  const cancel = vi.fn(async () => ({ status: 'ok' as const, requested: 0, running: false, cancelled: false }))
  const bridge = {
    open: async () => opened,
    children: async () => ({ status: 'ok', items: [], total: 0, hasMore: false }),
    close,
    cancel,
  } as unknown as LargeDocumentBridge
  await act(async () => root.render(<LargeDocumentWorkspace bridge={bridge} parentEditor={parent}
    renderWorkbench={workbench} onExit={() => {}} onWindowClose={async () => {}} />))
  await act(async () => { await Promise.resolve() })
  await act(async () => root.unmount())
  expect(close).toHaveBeenCalledWith({ owner: opened.owner, expectedRevision: 0 })
})

test('#6013 unmount during a pending open cancels and closes a late admission', async () => {
  let resolveOpen!: (value: unknown) => void
  const close = vi.fn(async () => ({ status: 'ok' as const }))
  const cancel = vi.fn(async () => ({ status: 'ok' as const, requested: 1, running: true, cancelled: true }))
  const bridge = {
    open: () => new Promise(resolve => { resolveOpen = resolve }),
    close,
    cancel,
  } as unknown as LargeDocumentBridge
  await act(async () => root.render(<LargeDocumentWorkspace bridge={bridge} parentEditor={parent}
    renderWorkbench={workbench} onExit={() => {}} onWindowClose={async () => {}} />))
  await act(async () => root.unmount())
  expect(cancel).toHaveBeenCalledOnce()
  await act(async () => { resolveOpen(opened); await Promise.resolve() })
  expect(close).toHaveBeenCalledWith({ owner: opened.owner, expectedRevision: 0 })
})
