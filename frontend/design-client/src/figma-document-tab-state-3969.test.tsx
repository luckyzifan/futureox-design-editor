// @vitest-environment jsdom
// Regression contract for #3969: switching away from an open Figma workspace
// tab and back restores both the expanded layer tree and the selected layer.
// Deleted nodes are filtered from the restored selection and disclosure map.
// jsdom proves the DOM/engine/session contract only; no Electron window ran.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import type { DesktopBridge, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { Layers, type LayerDisclosures } from './Layers'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const

function tabFixture() {
  const alpha = blank('web-dev-figma-resources__07-saas-modern.fig')
  const beta = blank('tailwindcss-sketch-kit')
  const frame = node('frame', 0, 0, 320, 180)
  frame.name = '07-coworking'
  const group = node('group', 16, 16, 80, 40)
  group.name = 'workspace gallery'
  const rootLayer = node('rectangle', 220, 16, 40, 40)
  rootLayer.name = 'other layer'
  const goneFrame = node('frame', 360, 0, 160, 120)
  goneFrame.name = 'removed frame'
  const goneChild = node('rectangle', 8, 8, 24, 24)
  goneFrame.children = [goneChild.id]
  frame.children = [group.id, rootLayer.id]
  alpha.nodes = {
    [frame.id]: frame, [group.id]: group, [rootLayer.id]: rootLayer,
    [goneFrame.id]: goneFrame, [goneChild.id]: goneChild,
  }
  alpha.pages[0].children = [frame.id, goneFrame.id]

  const editor = new Editor(blank())
  const rows = new Map<string, WorkspaceOpened>()
  const row = (document: DesignDocument, revision = 1) => ({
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
    documentCodec: { decode: async (json: string) => JSON.parse(json), encode: async (document: DesignDocument) => JSON.stringify(document) },
    workspace: { open, commit: async () => ({ ...ok, ...row(alpha, 2) }), list: async () => ({ ...ok, documents: [] }) },
    readRecovery: async () => ({ status: 'cancelled' }),
    clearRecovery: async () => ok,
    writeRecovery: async () => ok,
    setDirty: async () => {},
  } as unknown as DesktopBridge
  const session = new DesktopSession(bridge, editor, async (): Promise<LeaveDecision> => 'discard')
  sessions.push(session)
  return { alpha, beta, frame, group, rootLayer, goneFrame, editor, rows, row, session }
}

let root: Root | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  sessions.splice(0).forEach(session => session.dispose())
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

test('Figma workspace tab switches restore expanded layers and selection, filtering deleted IDs', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const f = tabFixture()
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  const disclosures = { current: undefined as LayerDisclosures | undefined }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<Layers editor={f.editor} showPages={false} rememberDisclosures={disclosures} />)
  })
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-layer-id="${id}"]`)
  const expand = async (id: string) => {
    const button = rowOf(id)?.querySelector<HTMLButtonElement>('button.disclosure')
    expect(button, `disclosure ${id}`).not.toBeNull()
    await act(async () => { button!.click() })
  }
  expect(rowOf(f.frame.id)).not.toBeNull()
  expect(rowOf(f.group.id)).toBeNull()
  await expand(f.frame.id)
  await expand(f.goneFrame.id)
  expect(rowOf(f.frame.id)?.getAttribute('aria-expanded')).toBe('true')
  expect(rowOf(f.group.id)).not.toBeNull()
  expect(rowOf(f.rootLayer.id)).not.toBeNull()
  expect(rowOf(f.goneFrame.id)?.getAttribute('aria-expanded')).toBe('true')
  await act(async () => { f.editor.select([f.group.id, f.rootLayer.id]) })
  expect(rowOf(f.group.id)?.getAttribute('aria-selected')).toBe('true')
  expect(rowOf(f.rootLayer.id)?.getAttribute('aria-selected')).toBe('true')

  await act(async () => { expect(await f.session.openWorkspace(f.beta.id)).toBe(true) })
  expect(f.editor.state.doc.id).toBe(f.beta.id)
  await act(async () => { expect(await f.session.openWorkspace(f.alpha.id)).toBe(true) })
  expect(f.editor.state.doc.id).toBe(f.alpha.id)
  expect(f.editor.state.selection).toEqual([f.group.id, f.rootLayer.id])
  expect(rowOf(f.frame.id)?.getAttribute('aria-expanded')).toBe('true')
  expect(rowOf(f.group.id)?.getAttribute('aria-selected')).toBe('true')
  expect(rowOf(f.rootLayer.id)?.getAttribute('aria-selected')).toBe('true')
  expect(rowOf(f.goneFrame.id)?.getAttribute('aria-expanded')).toBe('true')

  await act(async () => { expect(await f.session.openWorkspace(f.beta.id)).toBe(true) })
  const revised: DesignDocument = structuredClone(f.alpha)
  delete revised.nodes[f.group.id]
  delete revised.nodes[f.goneFrame.id]
  delete revised.nodes[f.goneFrame.children[0]]
  revised.nodes[f.frame.id].children = revised.nodes[f.frame.id].children.filter(id => id !== f.group.id)
  revised.pages[0].children = revised.pages[0].children.filter(id => id !== f.goneFrame.id)
  f.rows.set(f.alpha.id, f.row(revised, 2))
  await act(async () => { expect(await f.session.openWorkspace(f.alpha.id)).toBe(true) })
  expect(f.editor.state.selection).toEqual([f.rootLayer.id])
  expect(rowOf(f.group.id)).toBeNull()
  expect(rowOf(f.goneFrame.id)).toBeNull()
  expect(rowOf(f.frame.id)?.getAttribute('aria-expanded')).toBe('true')
  expect(rowOf(f.rootLayer.id)?.getAttribute('aria-selected')).toBe('true')
  const cached = disclosures.current?.documents?.get(f.alpha.id)
  expect(cached?.figma.get(f.frame.id)).toBe(true)
  expect(cached?.figma.has(f.group.id)).toBe(false)
  expect(cached?.figma.has(f.goneFrame.id)).toBe(false)
})
