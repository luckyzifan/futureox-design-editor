// @vitest-environment jsdom
// Regression contract for #4776: history comparison and read-only preview
// surfaces opt into fail-fast exact CPU fallback when the page GPU holder
// budget is full, and the preview frame is centered inside the dialog.
// jsdom DOM contracts only: no real Electron/GPU pixel acceptance is claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { blank, type DesignDocument } from './model'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface: ({ document, pageId, gpuFallbackOnBusy }: {
    document: DesignDocument
    pageId: string
    gpuFallbackOnBusy?: boolean
  }) => (
    <div
      data-testid="mock-kernel-surface"
      data-doc-name={document.name}
      data-page={pageId}
      data-gpu-fallback-on-busy={String(!!gpuFallbackOnBusy)}
    />
  ),
}))

import { DocumentHistoryDialog } from './DocumentHistoryDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function button(label: string) {
  return [...host!.querySelectorAll<HTMLButtonElement>('button')]
    .find(entry => entry.getAttribute('aria-label') === label || entry.textContent === label)
}

test('#4776 history compare and preview surfaces are fail-fast auxiliary GPU clients', async () => {
  const doc = blank('History GPU')
  const api = {
    route: 'desktop',
    list: vi.fn(async () => ({
      entries: [{ revision: 2, createdAt: 2000 }, { revision: 1, createdAt: 1000 }],
      hasMore: false,
    })),
    load: vi.fn(async (_id: string, revision: number) => ({
      document: { ...doc, name: `Snap r${revision}` },
      revision,
    })),
    restore: vi.fn(async () => null),
  }
  historyMock.api = api

  await act(async () => {
    root!.render(
      <DocumentHistoryDialog
        documentId="doc-4776"
        documentName={doc.name}
        unsaved={false}
        onLocalAdopt={() => true}
        onClose={() => {}}
      />,
    )
  })
  await vi.waitFor(() => expect(button('对比所选版本')?.disabled).toBe(false))

  await act(async () => { button('对比所选版本')!.click() })
  await vi.waitFor(() => expect(host!.textContent).toContain('版本 1 → 2'))

  const surface = () => [...host!.querySelectorAll<HTMLElement>('[data-testid="mock-kernel-surface"]')]
  await act(async () => { button('并排对比')!.click() })
  expect(surface()).toHaveLength(2)
  expect(surface().every(element => element.dataset.gpuFallbackOnBusy === 'true')).toBe(true)

  await act(async () => { button('叠层对比')!.click() })
  expect(surface()).toHaveLength(2)
  expect(surface().every(element => element.dataset.gpuFallbackOnBusy === 'true')).toBe(true)

  await act(async () => { button('预览版本 2')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('[data-history-preview]')).not.toBeNull())
  const preview = host!.querySelector<HTMLElement>('[data-history-preview]')!
  const previewSurfaces = [...preview.querySelectorAll<HTMLElement>('[data-testid="mock-kernel-surface"]')]
  expect(previewSurfaces).toHaveLength(1)
  expect(previewSurfaces.every(element => element.dataset.gpuFallbackOnBusy === 'true')).toBe(true)
  const frame = preview.querySelector<HTMLElement>('[data-history-preview-frame]')!
  expect(frame).not.toBeNull()
  expect(frame.style.margin).toMatch(/auto/)
  expect(frame.style.margin).toMatch(/^0(?:px)?\s+auto/)
})
