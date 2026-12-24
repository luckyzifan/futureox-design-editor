// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { blank, type DesignDocument } from './model'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface: ({ document, pageId }: { document: DesignDocument; pageId: string }) =>
    <div data-testid="history-kernel-surface" data-page-id={pageId} data-document={document.name} />,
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
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function createHistoryApi() {
  const doc = blank('只读设计')
  const entries = [
    { revision: 2, createdAt: 2000 },
    { revision: 1, createdAt: 1000, milestoneTitle: 'Baseline', isMilestone: true },
  ]
  const api = {
    route: 'desktop',
    list: vi.fn(async () => ({ entries: entries.map(entry => ({ ...entry })), hasMore: false })),
    load: vi.fn(async (_id: string, revision: number) => ({
      document: { ...doc, name: `版本 ${revision}` }, revision, createdAt: revision * 1000,
    })),
    restore: vi.fn(async () => ({ restored: true as const, document: doc, revision: 3, adopted: true })),
    createMilestone: vi.fn(async () => ({ revision: 3, updatedAt: 3000 })),
    labelRevision: vi.fn(async () => {}),
    duplicateRevision: vi.fn(async () => ({ document: doc, revision: 3, updatedAt: 3000 })),
  }
  historyMock.api = api
  const session = {
    status: { fileReadonly: true, error: undefined as string | undefined },
    clearHistoryConflict: vi.fn(),
  }
  return { api, doc, session }
}

function buttonByLabel(label: string) {
  return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

function buttonByText(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
}

test('#5937 readonly .fd version history disables create milestone, rename, delete, duplicate and restore while keeping preview', async () => {
  const { api, doc, session } = createHistoryApi()
  await act(async () => {
    root!.render(
      <DocumentHistoryDialog
        session={session as never}
        documentId={doc.id}
        documentName={doc.name}
        currentDocument={doc}
        unsaved={false}
        onLocalAdopt={() => true}
        onClose={() => {}}
      />,
    )
  })
  await vi.waitFor(() => expect(buttonByLabel('恢复版本 1')).not.toBeNull())

  const createButton = buttonByText(host!, '创建版本…')
  expect(createButton).toBeDefined()
  expect(createButton!.disabled).toBe(true)
  expect(buttonByLabel('编辑版本 2 备注')!.disabled).toBe(true)
  expect(buttonByLabel('编辑版本 1 备注')!.disabled).toBe(true)
  expect(buttonByLabel('从版本 2 另存为新设计')!.disabled).toBe(true)
  expect(buttonByLabel('从版本 1 另存为新设计')!.disabled).toBe(true)
  expect(buttonByLabel('恢复版本 1')!.disabled).toBe(true)
  expect(buttonByLabel('预览版本 1')!.disabled).toBe(false)
  expect(host!.textContent).toContain('只读')

  await act(async () => { buttonByLabel('预览版本 1')!.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-history-preview]')).not.toBeNull())
  const preview = document.querySelector<HTMLElement>('[data-history-preview]')!
  expect(buttonByText(preview, '恢复此版本')!.disabled).toBe(true)
  expect(buttonByText(preview, '从此版本另存为新设计')).toBeUndefined()
  await act(async () => { buttonByText(preview, '退出预览')!.click() })

  // Disabled controls must never invoke any history mutation.
  await act(async () => {
    createButton!.click()
    buttonByLabel('编辑版本 1 备注')!.click()
    buttonByLabel('从版本 1 另存为新设计')!.click()
    buttonByLabel('恢复版本 1')!.click()
  })
  expect(api.createMilestone).not.toHaveBeenCalled()
  expect(api.labelRevision).not.toHaveBeenCalled()
  expect(api.duplicateRevision).not.toHaveBeenCalled()
  expect(api.restore).not.toHaveBeenCalled()
})

test('#5937 readonly .fd never opens the milestone form from initialCreateMilestone', async () => {
  const { api, doc, session } = createHistoryApi()
  await act(async () => {
    root!.render(
      <DocumentHistoryDialog
        session={session as never}
        documentId={doc.id}
        documentName={doc.name}
        currentDocument={doc}
        unsaved={false}
        initialCreateMilestone
        onLocalAdopt={() => true}
        onClose={() => {}}
      />,
    )
  })
  await vi.waitFor(() => expect(buttonByLabel('恢复版本 1')).not.toBeNull())
  expect(host!.querySelector('form[aria-label="创建命名版本"]')).toBeNull()
  expect(host!.querySelector('input[aria-label="版本标题"]')).toBeNull()
  expect(api.createMilestone).not.toHaveBeenCalled()
})
