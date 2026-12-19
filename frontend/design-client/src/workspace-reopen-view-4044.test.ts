// Regression contract for #4044: with "restore last view when reopening" off,
// a closed workspace tab reopens at the default fit in both layouts. Switching
// between open tabs keeps each view, and the enabled preference still restores it.
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, WorkspaceOpened } from './desktop'

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const

function fixture() {
  const alpha = blank('117'), beta = blank('tailwindcss-sketch-kit')
  const rows = new Map<string, WorkspaceOpened>()
  const row = (document: typeof alpha, revision = 1) => ({
    id: document.id, name: document.name, revision, hash: `hash-${revision}`, updatedAt: revision,
    deleted: false, documentJson: JSON.stringify(document),
  })
  rows.set(alpha.id, row(alpha))
  rows.set(beta.id, row(beta))
  const open = vi.fn(async ({ id }: { id: string }) => rows.has(id)
    ? { ...ok, ...rows.get(id)! }
    : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' })
  const bridge = {
    version: 1,
    workspace: { open, commit: async () => ({ ...ok }), list: async () => ({ ...ok, documents: [] }) },
    readRecovery: async () => ({ status: 'cancelled' }),
    clearRecovery: async () => ok,
    writeRecovery: async () => ok,
    setDirty: async () => {},
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  const session = new DesktopSession(bridge, editor, async () => 'discard')
  sessions.push(session)
  return { alpha, beta, editor, session }
}

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  interfacePreference.reset()
})

const zoomed = { x: -321.5, y: 88.25, zoom: 1.55 }
const atDefaultView = (editor: Editor) =>
  editor.state.view.x === 40 && editor.state.view.y === 40 && editor.state.view.zoom === 1

async function reopenAfterClose(uiMode: 'figma' | 'sketch', closeActive: boolean) {
  interfacePreference.set({ uiMode, rememberViewport: interfacePreference.getSnapshot().rememberViewport })
  const f = fixture()
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  f.editor.set({ view: { ...zoomed } })
  expect(await f.session.openWorkspace(f.beta.id)).toBe(true)
  if (closeActive) expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  expect(await f.session.closeWorkspaceTab(f.alpha.id)).toBe(true)
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  return f
}

it('switching between open tabs keeps the view while the restore preference is off', async () => {
  interfacePreference.set({ uiMode: 'figma', rememberViewport: false })
  const f = fixture()
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  f.editor.set({ view: { ...zoomed } })
  expect(await f.session.openWorkspace(f.beta.id)).toBe(true)
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  expect(f.editor.state.doc.id).toBe(f.alpha.id)
  expect(f.editor.state.view).toEqual(zoomed)
  expect(f.editor.initialFitSession).not.toBe(f.editor.sessionGeneration)
})

it('a closed inactive or active tab reopens at the default fit while the restore preference is off', async () => {
  interfacePreference.set({ rememberViewport: false })
  for (const uiMode of ['figma', 'sketch'] as const) {
    for (const closeActive of [false, true]) {
      const f = await reopenAfterClose(uiMode, closeActive)
      expect(f.editor.state.doc.id).toBe(f.alpha.id)
      expect(atDefaultView(f.editor)).toBe(true)
      expect(f.editor.initialFitSession).toBe(f.editor.sessionGeneration)
    }
  }
})

it('the same close and reopen restores the remembered view while the preference is on', async () => {
  interfacePreference.set({ rememberViewport: true })
  for (const closeActive of [false, true]) {
    const f = await reopenAfterClose('figma', closeActive)
    expect(f.editor.state.doc.id).toBe(f.alpha.id)
    expect(f.editor.state.view).toEqual(zoomed)
    expect(f.editor.initialFitSession).not.toBe(f.editor.sessionGeneration)
  }
})
