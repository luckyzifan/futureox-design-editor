// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { LocalWindowControl, sameLocalPeers, useLocalWindows } from './LocalWindows'
import type { DesktopSession } from './desktop-session'
import type { LocalPeer } from './desktop'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let editor: Editor

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  editor = new Editor()
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  editor.dispose()
  container.remove()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('sameLocalPeers compares peer fields structurally without treating fresh arrays as changes', () => {
  const peerA: LocalPeer = {
    id: 'win-2',
    name: 'Window 2',
    documentId: 'doc-1',
    pageId: 'page-1',
    view: [120, 80, 1.5],
    cursor: [10, 20],
    selection: ['node-1'],
  }
  const peerAClone: LocalPeer = {
    id: 'win-2',
    name: 'Window 2',
    documentId: 'doc-1',
    pageId: 'page-1',
    view: [120, 80, 1.5],
    cursor: [10, 20],
    selection: ['node-1'],
  }
  expect(sameLocalPeers([peerA], [peerAClone])).toBe(true)
  expect(sameLocalPeers([peerA], [{ ...peerAClone, view: [125, 80, 1.5] }])).toBe(false)
  expect(sameLocalPeers([peerA], [{ ...peerAClone, cursor: null }])).toBe(false)
  expect(sameLocalPeers([peerA], [{ ...peerAClone, selection: ['node-2'] }])).toBe(false)
})

test('useLocalWindows skips idle re-renders when peers are unchanged and syncs camera when following a peer', async () => {
  const pageId = editor.state.page
  let peerView: [number, number, number] = [200, 150, 2]
  const observe = vi.fn(async () => ({
    status: 'ok' as const,
    viewHash: 'h1',
    peers: [
      {
        id: 'peer-1',
        name: 'Window 2',
        documentId: editor.state.doc.id,
        pageId,
        view: [...peerView] as [number, number, number],
        cursor: null,
        selection: [],
      },
    ],
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      live: {
        observe,
        openWindow: vi.fn(async () => ({ status: 'ok' as const })),
      },
    },
  })

  const session = {
    status: { busy: false },
    refreshLocalHead: vi.fn(async () => {}),
    save: vi.fn(async () => true),
  } as unknown as DesktopSession

  let renders = 0
  let latestApi: ReturnType<typeof useLocalWindows> | undefined
  function Harness() {
    renders += 1
    const live = useLocalWindows(editor, session, true)
    latestApi = live
    return <LocalWindowControl editor={editor} session={session} live={live} />
  }

  await act(async () => {
    root.render(<Harness />)
    await Promise.resolve()
    await Promise.resolve()
  })

  expect(observe).toHaveBeenCalledTimes(1)
  expect(latestApi?.peers).toHaveLength(1)
  const rendersAfterInitialPeers = renders

  // Advance through two idle poll intervals returning fresh but identical peer objects:
  // Harness must NOT re-render!
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3100)
  })
  expect(observe.mock.calls.length).toBeGreaterThanOrEqual(2)
  expect(renders).toBe(rendersAfterInitialPeers)

  // Enable following peer-1 and move peer camera on next poll -> updates editor camera!
  await act(async () => {
    latestApi!.setFollowing('peer-1')
  })
  peerView = [300, 240, 2]
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3100)
  })

  expect(editor.state.view).toEqual({
    x: 1000 / 2 - 300 * 2,
    y: 800 / 2 - 240 * 2,
    zoom: 2,
  })
})
