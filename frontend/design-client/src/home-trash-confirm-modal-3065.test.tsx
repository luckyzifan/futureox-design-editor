// #3065: the empty-trash and permanent-delete confirmations are real modals.
// jsdom contract only: backdrop presence, focus ownership, Tab wrap and Escape
// cancellation. No OS window or Electron claim.
// @ts-expect-error jsdom is a test dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LocalHome } from './LocalHome'
import type { HomeEntry, HomeSource } from './local-home-source'

let dom: any
let root: Root
let mount: HTMLElement
let source: HomeSource
let onResume: ReturnType<typeof vi.fn<() => void>>
const trashed: HomeEntry = { id: 'c', name: 'Trashed', revision: 2, updatedAt: 3000, deleted: true }

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { createRoot } = await import('react-dom/client')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  onResume = vi.fn()
  source = {
    kind: 'web-local',
    list: vi.fn(async () => []),
    listDeleted: vi.fn(async () => [trashed]),
    open: vi.fn(async () => true),
    ops: {
      restore: vi.fn(async () => true),
      purge: vi.fn(async () => true),
      emptyTrash: vi.fn(async () => ({ purged: 1, reclaimedBytes: 8192 })),
    },
  }
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
  vi.unstubAllGlobals()
})

async function render() {
  await act(async () => {
    root.render(
      <div className="editor-shell">
        <header>Header</header>
        <main className="editor-workspace" />
        <LocalHome source={source} ready currentName="Trashed" onResume={onResume}
          onNew={async () => true} onOpenFile={async () => 'pending'} onSettings={() => {}} />
        <footer>Footer</footer>
      </div>,
    )
    await Promise.resolve()
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-home-section="trash"]')!.click()
    await Promise.resolve()
  })
}

function emptyTrashButton() {
  return document.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')!
}
function dialog() {
  return document.querySelector<HTMLElement>('[role="alertdialog"]')
}
function cancelButton() {
  return [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消')!
}
function deleteButton() {
  return document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-purge"]')!
}
async function openConfirm() {
  await act(async () => { emptyTrashButton().focus(); emptyTrashButton().click() })
}

test('#3065 empty-trash confirmation is a body-portaled modal with a backdrop and modal focus ownership', async () => {
  await render()
  await openConfirm()
  const backdrop = document.querySelector<HTMLElement>('.modal-backdrop')
  expect(backdrop).not.toBeNull()
  expect(backdrop!.parentElement).toBe(document.body)
  expect(mount.querySelector('.modal-backdrop')).toBeNull()
  const alert = dialog()!
  expect(alert.getAttribute('aria-modal')).toBe('true')
  expect(alert.classList.contains('remote-modal')).toBe(true)
  expect(document.getElementById(alert.getAttribute('aria-labelledby')!)?.textContent).toContain('确认永久删除')
  expect(document.getElementById(alert.getAttribute('aria-describedby')!)?.textContent).toContain('永久删除回收站中的全部设计')
  // Focus starts on the safe action and the Home chrome is inert behind it.
  expect(document.activeElement).toBe(cancelButton())
  expect(mount.hasAttribute('inert')).toBe(true)
  // The destructive action stays explicit and separate from Cancel.
  expect(deleteButton().textContent).toBe('永久删除')
  expect(deleteButton().className).toContain('danger')
})

test('#3065 Tab stays inside the confirmation and Escape cancels without resuming the editor', async () => {
  await render()
  await openConfirm()
  const press = async (target: HTMLElement, key: string, shiftKey = false) => {
    await act(async () => { target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })) })
  }
  await act(async () => deleteButton().focus())
  await press(deleteButton(), 'Tab')
  expect(document.activeElement).toBe(cancelButton())
  await press(cancelButton(), 'Tab', true)
  expect(document.activeElement).toBe(deleteButton())
  await press(deleteButton(), 'Escape')
  expect(dialog()).toBeNull()
  expect(onResume).not.toHaveBeenCalled()
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(document.activeElement).toBe(emptyTrashButton())
  expect(source.ops!.emptyTrash).not.toHaveBeenCalled()
  expect(mount.hasAttribute('inert')).toBe(false)
})

test('#3065 backdrop cancels safely while a click inside the sheet does not dismiss it', async () => {
  await render()
  await openConfirm()
  await act(async () => { dialog()!.querySelector('h2')!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  expect(dialog()).not.toBeNull()
  await act(async () => { document.querySelector<HTMLElement>('.modal-backdrop')!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  expect(dialog()).toBeNull()
  expect(source.ops!.emptyTrash).not.toHaveBeenCalled()
  expect(onResume).not.toHaveBeenCalled()
})

test('#3065 confirming the modal still runs the explicit permanent deletion once', async () => {
  await render()
  await openConfirm()
  await act(async () => {
    deleteButton().click()
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(source.ops!.emptyTrash).toHaveBeenCalledOnce()
  expect(dialog()).toBeNull()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('已永久删除 1 个设计')
})
