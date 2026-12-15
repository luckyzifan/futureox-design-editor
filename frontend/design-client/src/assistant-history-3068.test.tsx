// @vitest-environment jsdom
// #3068: the store keeps up to 24 conversations, but the history bar rendered
// only the newest six with no delete affordance. Every retained conversation
// must be reachable (the bar scrolls) and each one can be deleted without
// leaving stale rows behind. jsdom has no layout engine; the scroll container
// is asserted from the authored CSS, not from pixels.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank } from './model'
import DesignAgentPanel from './design-ai/DesignAgentPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SESSION_STORAGE_KEY = 'futureox.design-agent.sessions.v1'
let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function storedSession(index: number, documentId: string, updatedAt = 10_000 - index) {
  return {
    id: `session-${index}`,
    title: `对话 ${index}`,
    rows: [{ id: `row-${index}`, role: 'user', text: `会话 ${index} 的内容` }],
    llmMessages: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    updatedAt,
    documentId,
  }
}

function seed(count: number, documentId: string) {
  const sessions = Array.from({ length: count }, (_, index) => storedSession(index, documentId))
  window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sessions))
  return sessions
}

function stored() {
  return JSON.parse(window.localStorage.getItem(SESSION_STORAGE_KEY) || '[]') as Array<{ id: string }>
}

async function mountPanel() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentPanel editor={editor!} onClose={() => {}} />) })
}

function makeEditor() {
  editor = new Editor(blank('History QA'))
  return editor
}

const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('.nomi-session-tab')]
const deleteButton = (id: string) => document.querySelector<HTMLButtonElement>(`[data-session-delete="${id}"]`)
const rowText = () => document.querySelector('.design-agent-log')?.textContent || ''

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  window.localStorage.clear()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  window.localStorage.clear()
})

const sheet = readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8')

test('3068 every retained conversation is listed and the bar scrolls', async () => {
  const documentId = makeEditor().state.doc.id
  seed(8, documentId)
  await mountPanel()
  expect(document.querySelector('.nomi-session-bar')?.getAttribute('data-session-count')).toBe('8')
  expect(tabs()).toHaveLength(8)
  expect(tabs().map(tab => tab.textContent)).toEqual(
    Array.from({ length: 8 }, (_, index) => `对话 ${index}`),
  )
  // The history bar is the scroll container, so the seventh and eighth chats
  // are reachable instead of being dropped from the DOM.
  expect(sheet).toMatch(/\.nomi-session-bar\s*\{[^}]*overflow-x:\s*auto/)
})

test('3068 deleting the open conversation clears its rows and the store entry', async () => {
  const documentId = makeEditor().state.doc.id
  seed(8, documentId)
  await mountPanel()

  const open = tabs().find(tab => tab.textContent === '对话 3')!
  await act(async () => { open.click() })
  expect(rowText()).toContain('会话 3 的内容')
  expect(open.getAttribute('aria-current')).toBe('true')

  const remove = deleteButton('session-3')!
  expect(remove.getAttribute('aria-label')).toBe('删除对话「对话 3」')
  await act(async () => { remove.click() })

  expect(tabs()).toHaveLength(7)
  expect(deleteButton('session-3')).toBeNull()
  expect(stored()).toHaveLength(7)
  expect(stored().some(item => item.id === 'session-3')).toBe(false)
  // The deleted conversation had been loaded, so no stale rows may remain.
  expect(rowText()).not.toContain('会话 3 的内容')
  expect(document.querySelectorAll('.design-agent-log .design-agent-row')).toHaveLength(0)
})

test('3068 deleting a background conversation keeps the open transcript', async () => {
  const documentId = makeEditor().state.doc.id
  seed(8, documentId)
  await mountPanel()

  const open = tabs().find(tab => tab.textContent === '对话 2')!
  await act(async () => { open.click() })
  expect(rowText()).toContain('会话 2 的内容')

  await act(async () => { deleteButton('session-5')!.click() })
  expect(tabs()).toHaveLength(7)
  expect(rowText()).toContain('会话 2 的内容')
  expect(stored()).toHaveLength(7)
  expect(stored().some(item => item.id === 'session-5')).toBe(false)
})

test('3068 the list is bounded to the existing 24-conversation retention', async () => {
  const documentId = makeEditor().state.doc.id
  seed(30, documentId)
  await mountPanel()
  expect(tabs()).toHaveLength(24)
  expect(document.querySelector('.nomi-session-bar')?.getAttribute('data-session-count')).toBe('24')
  // The newest 24 are retained; the six oldest are outside the store bound.
  expect(tabs()[0].textContent).toBe('对话 0')
  expect(deleteButton('session-23')).toBeTruthy()
  expect(deleteButton('session-24')).toBeNull()
})
