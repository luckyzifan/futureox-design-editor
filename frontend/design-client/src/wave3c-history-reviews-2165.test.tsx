// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { blank, uid, type DesignDocument } from './model'
import { Editor } from './engine'
import {
  csvEscapeCell,
  exportReviewsToCsv,
  exportReviewsToMarkdown,
  reviewEditKey,
} from './review-export'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface: ({ document, pageId }: { document: DesignDocument; pageId: string }) => (
    <div data-testid="mock-kernel-surface" data-doc-name={document.name} data-page={pageId} />
  ),
}))

import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { ReviewsPanel } from './ReviewsPanel'

describe('issue #2165: review CSV/Markdown export safety', () => {
  it('escapes RFC 4180 characters and neutralizes spreadsheet formula injection', () => {
    expect(csvEscapeCell('plain text')).toBe('plain text')
    expect(csvEscapeCell('a, "b"\nc')).toBe('"a, ""b""\nc"')
    expect(csvEscapeCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`)
    expect(csvEscapeCell('+1+1')).toBe("'+1+1")
    expect(csvEscapeCell('-2+3')).toBe("'-2+3")
    expect(csvEscapeCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)")
    expect(csvEscapeCell('  =1+1')).toBe("'  =1+1")
  })

  it('exports threads with timestamps, editedAt markers, and formula-safe cells to CSV and Markdown', () => {
    const doc = blank('Launch Spec')
    const createdAt = Date.parse('2026-12-09T10:00:00Z')
    const editedAt = Date.parse('2026-12-09T10:05:00Z')
    const reviews = [
      {
        id: 'rev-1',
        pageId: doc.pages[0].id,
        position: { x: 42.5, y: 88 },
        kind: 'comment' as const,
        resolved: false,
        messages: [
          { id: 'm-1', author: '=Alice', text: 'Check, "alignment"\nplease', createdAt },
        ],
      },
    ]
    const edited = { [reviewEditKey(doc.id, 'rev-1', 'm-1')]: editedAt }
    const csv = exportReviewsToCsv(doc, reviews, edited)
    expect(csv).toContain('Thread ID,Page,Section,Frame,Type,Status,X,Y,Message #,Author,Created At,Edited At,Message')
    expect(csv).toContain(`'=Alice`)
    expect(csv).toContain(`"Check, ""alignment""\nplease"`)
    expect(csv).toContain('2026-12-09T10:00:00.000Z')
    expect(csv).toContain('2026-12-09T10:05:00.000Z')

    const md = exportReviewsToMarkdown(doc, reviews, edited, 'en')
    expect(md).toContain('# Launch Spec — Comments & Annotations')
    expect(md).toContain('(edited ')
    expect(md).toContain('Check, "alignment"')
  })
})

describe('issue #2165: DocumentHistoryDialog milestones, arbitrary A/B diff, visual compare, and save as copy', () => {
  let mount: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    document.body.innerHTML = '<div id="root"></div>'
    mount = document.getElementById('root') as HTMLDivElement
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('creates named milestones, compares arbitrary non-adjacent versions visually, and branches a copy', async () => {
    const doc = blank('Hero Design')
    const entries: any[] = [
      { revision: 3, createdAt: 3000 },
      { revision: 2, createdAt: 2000, milestoneTitle: 'Baseline v1', milestoneNote: 'Signed off', isMilestone: true },
      { revision: 1, createdAt: 1000 },
    ]
    const api = {
      route: 'desktop',
      list: vi.fn(async () => ({ entries: [...entries], hasMore: false })),
      load: vi.fn(async (_id: string, rev: number) => ({ document: { ...doc, name: `Snap r${rev}` }, revision: rev })),
      restore: vi.fn(async () => ({ document: doc, revision: 4, adopted: true, restored: true })),
      createMilestone: vi.fn(async (_d: DesignDocument, _exp: number | undefined, title: string, note?: string) => {
        entries.unshift({ revision: 4, createdAt: 4000, milestoneTitle: title, milestoneNote: note, isMilestone: true })
        return { revision: 4, updatedAt: 4000 }
      }),
      labelRevision: vi.fn(async (_id: string, rev: number, title: string, note?: string) => {
        const hit = entries.find(e => e.revision === rev)
        if (hit) {
          hit.milestoneTitle = title || undefined
          hit.milestoneNote = note
          hit.isMilestone = Boolean(title)
        }
      }),
      duplicateRevision: vi.fn(async (_id: string, rev: number, newName?: string) => ({
        document: { ...doc, id: '30000000-0000-4000-8000-000000000003', name: newName || `Copy r${rev}` },
        revision: 1,
        updatedAt: 5000,
      })),
    }
    historyMock.api = api
    const onOpenCopy = vi.fn(async () => true)

    await act(async () => {
      root.render(
        <DocumentHistoryDialog
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          onLocalAdopt={() => true}
          onOpenCopy={onOpenCopy}
          onClose={() => {}}
        />,
      )
    })

    // Milestone badge is rendered for r2.
    expect(mount.querySelector('[data-milestone-badge="true"]')?.textContent).toContain('里程碑')
    expect(mount.textContent).toContain('Baseline v1')
    expect(mount.textContent).toContain('Signed off')

    // Create a new named version milestone.
    const createBtn = [...mount.querySelectorAll('button')].find(b => b.textContent === '创建版本…')!
    await act(async () => createBtn.click())
    const titleInput = mount.querySelector<HTMLInputElement>('input[aria-label="版本标题"]')!
    const noteInput = mount.querySelector<HTMLTextAreaElement>('textarea[aria-label="版本说明"]')!
    const setValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      el.focus()
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => {
      setValue(titleInput, 'Release RC1')
      setValue(noteInput, 'Ready for QA')
    })
    const milestoneForm = mount.querySelector<HTMLFormElement>('form[aria-label="创建命名版本"]')!
    await act(async () => {
      milestoneForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(api.createMilestone).toHaveBeenCalledWith(doc, 3, 'Release RC1', 'Ready for QA')
    expect(mount.textContent).toContain('Release RC1')

    // Arbitrary 2-version comparison: r1 vs r4 (non-adjacent!).
    const chooseOption = async (label: string, value: string) => {
      const trigger = mount.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      expect(trigger).not.toBeNull()
      expect(trigger.getAttribute('role')).toBe('combobox')
      await act(async () => trigger.click())
      const option = mount.querySelector<HTMLButtonElement>(
        `[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`,
      )!
      expect(option).not.toBeNull()
      await act(async () => option.click())
    }
    await chooseOption('比较基线版本 A', '1')
    await chooseOption('比较目标版本 B', '4')
    const compareBtn = [...mount.querySelectorAll('button')].find(b => b.textContent === '对比所选版本')!
    await act(async () => compareBtn.click())
    expect(mount.textContent).toContain('Snap r1 → Snap r4')

    // Switch to side-by-side and overlay visual compare modes.
    const sideBtn = [...mount.querySelectorAll('button')].find(b => b.textContent === '并排对比')!
    await act(async () => sideBtn.click())
    expect(mount.querySelector('[data-testid="history-visual-side-by-side"]')).not.toBeNull()
    expect(mount.querySelectorAll('[data-testid="mock-kernel-surface"]').length).toBe(2)

    const overlayBtn = [...mount.querySelectorAll('button')].find(b => b.textContent === '叠层对比')!
    await act(async () => overlayBtn.click())
    expect(mount.querySelector('[data-testid="history-visual-overlay"]')).not.toBeNull()

    // Branch r2 as a new independent design copy.
    const copyBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="从版本 2 另存为新设计"]')!
    await act(async () => copyBtn.click())
    expect(api.duplicateRevision).toHaveBeenCalledWith(doc.id, 2, expect.stringContaining('r2'))
    expect(onOpenCopy).toHaveBeenCalledTimes(1)
  })
})

describe('issue #2165: ReviewsPanel timestamps, inline edit/delete, search, cross-page filter', () => {
  let mount: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    document.body.innerHTML = '<div id="root"></div>'
    mount = document.getElementById('root') as HTMLDivElement
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('displays timestamps, supports inline message edit/delete, search, and cross-page navigation', async () => {
    const doc = blank('Review Doc')
    doc.schemaVersion = 10
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Settings Page', children: [], background: '#ffffff' })
    doc.reviews = [
      {
        id: 'r-p1',
        pageId: doc.pages[0].id,
        position: { x: 10, y: 20 },
        kind: 'comment',
        resolved: false,
        messages: [
          { id: 'm-1', author: 'Designer A', text: 'First comment body', createdAt: Date.parse('2026-12-09T09:00:00Z') },
          { id: 'm-2', author: 'Designer B', text: 'Second reply body', createdAt: Date.parse('2026-12-09T09:30:00Z') },
        ],
      },
      {
        id: 'r-p2',
        pageId: page2Id,
        position: { x: 50, y: 60 },
        kind: 'annotation',
        resolved: false,
        messages: [
          { id: 'm-3', author: 'PM', text: 'Cross-page annotation note', createdAt: Date.parse('2026-12-09T10:00:00Z') },
        ],
      },
    ]
    const editor = new Editor(doc)
    editor.set({ tool: 'comments', commentSelection: 'r-p1' })

    await act(async () => root.render(<ReviewsPanel editor={editor} />))

    // Timestamps rendered via <time> elements for every message.
    const times = mount.querySelectorAll('article time')
    expect(times.length).toBe(2)
    expect(times[0].getAttribute('dateTime')).toBe('2026-12-09T09:00:00.000Z')

    // Inline edit first message.
    const editButtons = mount.querySelectorAll<HTMLButtonElement>('button[aria-label="编辑此条消息"]')
    await act(async () => editButtons[0].click())
    const editArea = mount.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑消息内容"]')!
    await act(async () => {
      editArea.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editArea, 'Updated comment text')
      editArea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(editArea.value).toBe('Updated comment text')
    const editForm = editArea.closest('form')!
    await act(async () => {
      editForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.reviews![0].messages[0].text).toBe('Updated comment text')
    expect(mount.textContent).toContain('已编辑')

    // Delete individual second reply while keeping thread & first message intact.
    const deleteButtons = mount.querySelectorAll<HTMLButtonElement>('button[aria-label="删除此条消息"]')
    await act(async () => deleteButtons[1].click())
    expect(editor.state.doc.reviews![0].messages.length).toBe(1)
    expect(editor.state.doc.reviews![0].messages[0].id).toBe('m-1')

    // Switch scope to All Pages and verify cross-page annotation appears and jumps page on click.
    const allPagesBtn = [...mount.querySelectorAll('button')].find(b => b.textContent === '全部页面')!
    await act(async () => allPagesBtn.click())
    expect(mount.textContent).toContain('Cross-page annotation note')
    expect(mount.textContent).toContain('Settings Page')

    const crossPageThread = [...mount.querySelectorAll<HTMLButtonElement>('button.review-thread')].find(b =>
      b.textContent?.includes('Cross-page annotation note'),
    )!
    await act(async () => crossPageThread.click())
    expect(editor.state.page).toBe(page2Id)
    expect(editor.state.commentSelection).toBe('r-p2')

    // Search filters visible threads.
    const searchInput = mount.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      searchInput.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, 'Updated')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const visibleThreads = mount.querySelectorAll('button.review-thread')
    expect(visibleThreads.length).toBe(1)
    expect(visibleThreads[0].textContent).toContain('Updated comment text')
  })
})
