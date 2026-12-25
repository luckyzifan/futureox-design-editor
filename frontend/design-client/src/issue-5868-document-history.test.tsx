// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank } from './model'

const mock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => mock.api }))

import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { clearAiCheckpoints, listAiCheckpoints, recordAiTurnCheckpoint, setAiCheckpointFavorite } from './design-ai/ai-checkpoints'

let root: Root | undefined

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  window.localStorage.clear()
  mock.api = {
    route: 'local',
    list: vi.fn(async () => ({ entries: [], hasMore: false })),
    load: vi.fn(async () => null),
    restore: vi.fn(async () => ({ restored: true, document: blank('restored'), revision: 1, adopted: false })),
  }
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  document.body.innerHTML = ''
  clearAiCheckpoints()
  window.localStorage.clear()
})

test('#5868 DocumentHistoryDialog surfaces AI checkpoints with favorite and rollback hooks', async () => {
  const doc = blank('History checkpoint')
  const checkpoint = recordAiTurnCheckpoint({
    documentId: doc.id,
    sessionId: 'session-history',
    turnId: 'row-history',
    prompt: '历史抽屉中的 AI 迭代',
    changes: [],
    before: JSON.parse(JSON.stringify(doc)),
    snapshot: JSON.parse(JSON.stringify(doc)),
  })
  const onRollbackAiCheckpoint = vi.fn(() => ({ ok: true }))
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <DocumentHistoryDialog
        documentId={doc.id}
        documentName={doc.name}
        currentDocument={doc}
        unsaved={false}
        onLocalAdopt={vi.fn(async () => true)}
        onRollbackAiCheckpoint={onRollbackAiCheckpoint}
        onClose={vi.fn()}
      />,
    )
  })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="ai-checkpoint-history"]')).toBeTruthy())
  expect(document.body.textContent).toContain('历史抽屉中的 AI 迭代')
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-favorite-btn]')?.click() })
  expect(listAiCheckpoints(doc.id)[0].favorite).toBe(true)
  expect(setAiCheckpointFavorite(checkpoint.id, false)?.favorite).toBe(false)
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-rollback-btn]')?.click() })
  expect(onRollbackAiCheckpoint).toHaveBeenCalledWith(expect.objectContaining({ id: checkpoint.id }))
})
