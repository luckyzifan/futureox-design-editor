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
import { DesktopLeaveDialog } from './DesktopLeaveDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Entry = { revision: number; createdAt: number; milestoneTitle?: string; isMilestone?: boolean }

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

function createHistoryApi(entries: Entry[], options: { route?: 'desktop' | 'local' } = {}) {
  const doc = blank('未命名设计')
  const api = {
    route: options.route ?? 'desktop',
    list: vi.fn(async (_id: string, _before?: number, milestonesOnly?: boolean) => ({
      entries: (milestonesOnly ? entries.filter(entry => entry.isMilestone || entry.milestoneTitle) : entries)
        .map(entry => ({ ...entry })),
      hasMore: false,
    })),
    load: vi.fn(async (_id: string, revision: number) => ({
      document: { ...doc, name: `版本 ${revision}` }, revision, createdAt: revision,
    })),
    restore: vi.fn(async (): Promise<{ restored: true; document: DesignDocument; revision: number; adopted: boolean } | false> => ({
      restored: true, document: doc, revision: 99, adopted: true,
    })),
    createMilestone: vi.fn(async (_doc: DesignDocument, expectedRevision: number | undefined, title: string) => {
      const revision = Math.max(expectedRevision ?? 0, ...entries.map(entry => entry.revision)) + 1
      entries.unshift({ revision, createdAt: revision * 1000, milestoneTitle: title, isMilestone: true })
      return { revision, updatedAt: revision * 1000 }
    }),
  }
  historyMock.api = api
  return { api, doc, entries }
}

function buttonByLabel(label: string) {
  return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

function buttonByText(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('#5183 filtered named versions keep the real head revision, current head restore is disabled, and refresh clears stale conflict state', async () => {
  const entries: Entry[] = [
    { revision: 3, createdAt: 3000 },
    { revision: 2, createdAt: 2000, milestoneTitle: 'Baseline', isMilestone: true },
    { revision: 1, createdAt: 1000 },
  ]
  const { api, doc } = createHistoryApi(entries)
  const session = {
    status: { error: undefined as string | undefined },
    clearHistoryConflict: vi.fn(() => { session.status.error = undefined }),
  }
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
  await vi.waitFor(() => expect(buttonByLabel('恢复版本 3')).not.toBeNull())
  expect(buttonByLabel('恢复版本 3')!.disabled).toBe(true)

  const checkbox = host!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await act(async () => { checkbox.click() })
  await vi.waitFor(() => expect(api.list).toHaveBeenCalledWith(doc.id, undefined, true))
  await vi.waitFor(() => expect(buttonByLabel('恢复版本 2')).not.toBeNull())

  const createButton = buttonByText(host!, '创建版本…')!
  await act(async () => { createButton.click() })
  const titleInput = host!.querySelector<HTMLInputElement>('input[aria-label="版本标题"]')!
  await act(async () => { setInputValue(titleInput, 'v1.0') })
  const form = host!.querySelector<HTMLFormElement>('form[aria-label="创建命名版本"]')!
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  await vi.waitFor(() => expect(api.createMilestone).toHaveBeenCalledWith(doc, 3, 'v1.0', undefined))
  await vi.waitFor(() => expect(buttonByLabel('恢复版本 4')).not.toBeNull())
  expect(buttonByLabel('恢复版本 4')!.disabled).toBe(true)
  expect(buttonByLabel('恢复版本 4')!.title).toBe('已是当前版本')

  // An externally added milestone becomes the real head on refresh even with the filter active.
  entries.unshift({ revision: 5, createdAt: 5000, milestoneTitle: 'External', isMilestone: true })
  await act(async () => { buttonByText(host!, '刷新')!.click() })
  await vi.waitFor(() => expect(buttonByLabel('恢复版本 5')).not.toBeNull())
  expect(buttonByLabel('恢复版本 5')!.disabled).toBe(true)
  expect(buttonByLabel('恢复版本 4')!.disabled).toBe(false)

  // Current head preview disables restore and explains that it is already current.
  const previewButton = buttonByLabel('预览版本 5')!
  await act(async () => { previewButton.click(); await Promise.resolve(); await Promise.resolve() })
  await vi.waitFor(() => expect(document.querySelector('[data-history-preview]')).not.toBeNull())
  const preview = document.querySelector<HTMLElement>('[data-history-preview]')!
  const previewRestore = buttonByText(preview, '恢复此版本')!
  expect(previewRestore.disabled).toBe(true)
  expect(previewRestore.title).toBe('已是当前版本')
  expect(preview.textContent).toContain('已是当前版本')
  await act(async () => { buttonByText(preview, '退出预览')!.click() })

  // A stale revision conflict clears local and session conflict state after Refresh.
  session.status.error = '历史列表已过期，请刷新后再恢复；当前画布已保留'
  session.clearHistoryConflict.mockClear()
  api.restore.mockResolvedValueOnce(false)
  await act(async () => { buttonByLabel('恢复版本 4')!.click() })
  await vi.waitFor(() => expect(host!.textContent).toContain('历史列表已过期，请刷新后再恢复'))
  await act(async () => { buttonByText(host!, '刷新')!.click() })
  await vi.waitFor(() => expect(session.clearHistoryConflict).toHaveBeenCalledTimes(1))
  expect(session.status.error).toBeUndefined()
  await vi.waitFor(() => expect(host!.textContent).not.toContain('历史列表已过期，请刷新后再恢复'))
})

test('#5183 Escape inside the inline named-version form cancels only the form and restores dialog focus', async () => {
  const entries: Entry[] = [
    { revision: 2, createdAt: 2000 },
    { revision: 1, createdAt: 1000 },
  ]
  const { doc } = createHistoryApi(entries, { route: 'local' })
  const onClose = vi.fn()
  await act(async () => {
    root!.render(
      <DocumentHistoryDialog
        documentId={doc.id}
        documentName={doc.name}
        currentDocument={doc}
        unsaved={false}
        onLocalAdopt={() => true}
        onClose={onClose}
      />,
    )
  })
  await vi.waitFor(() => expect(buttonByText(host!, '创建版本…')).not.toBeNull())
  await act(async () => { buttonByText(host!, '创建版本…')!.click() })
  const input = host!.querySelector<HTMLInputElement>('input[aria-label="版本标题"]')!
  expect(input).not.toBeNull()
  await act(async () => {
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(host!.querySelector('form[aria-label="创建命名版本"]')).toBeNull()
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(buttonByLabel('关闭历史版本'))

  // With the inline form closed, Escape closes the whole dialog again.
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('#5183 dirty history restore uses a dedicated confirmation naming the target revision with save/cancel/restore choices', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const decisions: string[] = []
  await act(async () => {
    root!.render(<DesktopLeaveDialog name="未命名设计" reason="revert" targetRevision={1} onDecision={decision => decisions.push(decision)} />)
  })
  const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog.querySelector('h2')?.textContent).toBe('恢复历史版本 r1？')
  expect(dialog.querySelector('p')?.textContent).toContain('历史版本 r1')
  expect(dialog.querySelector('p')?.textContent).not.toContain('磁盘')
  expect(dialog.querySelector('p')?.textContent).not.toContain('上次保存')
  const buttons = [...dialog.querySelectorAll('button')]
  expect(buttons.map(button => button.textContent)).toEqual(['取消', '恢复', '保存当前版本后再恢复'])
  await act(async () => { buttons[2].click() })
  await act(async () => { buttons[1].click() })
  await act(async () => { buttons[0].click() })
  expect(decisions).toEqual(['save', 'discard', 'cancel'])

  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  await act(async () => {
    root!.render(<DesktopLeaveDialog name="Untitled" reason="history" targetRevision={4} onDecision={decision => decisions.push(decision)} />)
  })
  expect(dialog.querySelector('h2')?.textContent).toBe('Restore version r4?')
  expect(dialog.querySelector('p')?.textContent).toContain('history version r4')
  expect([...dialog.querySelectorAll('button')].map(button => button.textContent)).toEqual([
    'Cancel', 'Restore', 'Save current version then restore',
  ])

  // Disk revert keeps its existing destructive two-button dialog (negative control).
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await act(async () => {
    root!.render(<DesktopLeaveDialog name="disk.fd" reason="revert" onDecision={() => {}} />)
  })
  expect(dialog.querySelector('h2')?.textContent).toBe('恢复到上次保存？')
  expect([...dialog.querySelectorAll('button')].map(button => button.textContent)).toEqual(['取消', '恢复'])
})

test.each(['zh-CN', 'en'] as const)('#3226 workspace reload names the local library and requires explicit discard (%s)', async locale => {
  const decide = vi.fn()
  interfacePreference.set({ locale })
  await act(async () => {
    root!.render(<DesktopLeaveDialog name="Test design" reason="reloadWorkspace" onDecision={decide} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Test design')
  expect(dialog.textContent).toContain(locale === 'en' ? 'local library' : '本机文档库')
  const buttons = [...dialog.querySelectorAll('button')]
  expect(buttons).toHaveLength(2)
  expect(document.activeElement).toBe(buttons[0])
  expect(buttons[1].dataset.destructive).toBe('true')
  await act(async () => buttons[0].click())
  expect(decide).toHaveBeenLastCalledWith('cancel')
  await act(async () => buttons[1].click())
  expect(decide).toHaveBeenLastCalledWith('discard')
})
