// @vitest-environment jsdom
// The workspace and WASM are real; the desktop IPC replies are controlled.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LargeDocumentWorkspace, type SourceWorkspace } from './LargeDocumentWorkspace'
import { Editor } from './engine'
import { blank } from './model'
import type { LargeDocumentBridge } from './desktop'
import { installTestGlobals } from './test-dom'

let root: Root
let parent: Editor
let mount: HTMLDivElement
const binding: { source: SourceWorkspace | null } = { source: null }
function workbench(source: SourceWorkspace) {
  binding.source = source
  return <div>{source.navigation}<p role="alert">{source.error}</p></div>
}
beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  window.matchMedia = vi.fn(() => ({ matches:false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
  parent = new Editor(blank('Original design'))
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  parent.dispose()
  mount.remove()
  binding.source = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

for (const kind of ['desktop-error', 'initial-error', 'delayed-error'] as const) {
  test(`#6013 ${kind}: failed open stops ownerless preview polling`, async () => {
    const failed = { status: 'error' as const, code: 'OPEN_FAILED', message: 'Corrupt Sketch source' }
    const openingView = vi.fn(async () => ({ status: 'cancelled' as const }))
    const open = vi.fn(async () => {
      if (kind === 'delayed-error') await new Promise(resolve => setTimeout(resolve, 200))
      return failed
    })
    const status = vi.fn(async () => ({ status: 'cancelled' as const }))
    const bridge = { open, openingView, status } as unknown as LargeDocumentBridge
    await act(async () => root.render(<LargeDocumentWorkspace bridge={bridge}
      initialResult={kind === 'initial-error' ? failed : undefined}
      parentEditor={parent} renderWorkbench={workbench} onExit={() => {}} onWindowClose={async () => {}} />))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(binding.source?.error).toContain('Corrupt Sketch source')
    const count = openingView.mock.calls.length
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_000)) })
    expect(openingView.mock.calls.length).toBe(count)
    expect(binding.source?.ready).toBe(false)
  })
}

test('#6013 a cancelled file picker stops polling even before parent exit unmounts the workspace', async () => {
  const open = vi.fn(async () => ({ status: 'cancelled' as const }))
  const openingView = vi.fn(async () => ({ status: 'cancelled' as const }))
  const exit = vi.fn()
  const bridge = { open, openingView } as unknown as LargeDocumentBridge
  await act(async () => root.render(<LargeDocumentWorkspace bridge={bridge} parentEditor={parent}
    renderWorkbench={workbench} onExit={exit} onWindowClose={async () => {}} />))
  expect(exit).toHaveBeenCalledTimes(1)
  const count = openingView.mock.calls.length
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  expect(openingView.mock.calls.length).toBe(count)
})

test('#6013 failed replacement after a valid source does not leave a preview timer', async () => {
  const owner = { documentId: 'old-source', sessionEpoch: 1 }
  const opened = {status:'ok' as const,owner,revision:0,name:'valid.json',format:'json' as const,expandedBytes:100,maxExpandedBytes:1000,indexedObjects:0,dirty:false,undoCount:0,redoCount:0}
  let closed = false
  const openingView = vi.fn(async () => closed ? { status:'cancelled' as const } : {status:'ok' as const,phase:'unavailable' as const})
  const bridge = { open: async () => opened, openingView, close: async () => { closed=true; return {status:'ok' as const} },
    children: async () => ({status:'ok' as const,items:[],total:0,hasMore:false}),
    openFile: async () => ({status:'error' as const,code:'OPEN_FAILED',message:'Corrupt replacement source'}),
    status: async () => ({status:'cancelled' as const}) } as unknown as LargeDocumentBridge
  await act(async () => root.render(<LargeDocumentWorkspace bridge={bridge} parentEditor={parent} renderWorkbench={workbench} onExit={() => {}} onWindowClose={async () => {}} />))
  await act(async () => binding.source?.openFile(new File(['bad'],'corrupt.sketch')))
  expect(closed).toBe(true)
  expect(binding.source?.error).toContain('Corrupt replacement source')
  const count = openingView.mock.calls.length
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
  expect(openingView.mock.calls.length).toBe(count)
})
