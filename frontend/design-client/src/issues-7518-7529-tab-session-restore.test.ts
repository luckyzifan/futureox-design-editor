// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAMERA_STATE_KEY } from './camera-state'
import type { DesktopBridge, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { DesktopSession } from './desktop-session'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument, type Page } from './model'
import {
  WORKSPACE_SESSION_KEY,
  readPersistedWorkspaceSession,
  workspaceSessionStorageKey,
} from './workspace-session-restore'

const sessions: DesktopSession[] = []
const editors: Editor[] = []
const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const

function trackEditor(doc: DesignDocument = blank()) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeTwoPageDoc(
  docName: string,
  page1Name: string,
  marker1Name: string,
  page2Name: string,
  marker2Name: string,
) {
  const doc = blank(docName)
  const page1 = doc.pages[0]
  page1.name = page1Name
  const frame1 = node('frame', 20, 20, 260, 180)
  frame1.name = `${page1Name} Frame`
  const marker1 = node('rectangle', 30, 30, 80, 48)
  marker1.name = marker1Name
  frame1.children = [marker1.id]
  doc.nodes[frame1.id] = frame1
  doc.nodes[marker1.id] = marker1
  page1.children = [frame1.id]

  const page2: Page = { ...blank().pages[0], name: page2Name }
  const marker2 = node('rectangle', 100, 120, 140, 60)
  marker2.name = marker2Name
  const secondary2 = node('ellipse', 320, 120, 60, 60)
  secondary2.name = `${marker2Name} Secondary`
  doc.nodes[marker2.id] = marker2
  doc.nodes[secondary2.id] = secondary2
  page2.children = [marker2.id, secondary2.id]
  doc.pages.push(page2)

  return { doc, page1Id: page1.id, page2Id: page2.id, frame1Id: frame1.id, marker1Id: marker1.id, marker2Id: marker2.id, secondary2Id: secondary2.id }
}

function createWorkspaceHarness(options?: {
  withHead?: boolean
  workspaceId?: string | null
  workspaceRootError?: boolean
}) {
  const rows = new Map<string, WorkspaceOpened>()
  const putRow = (document: DesignDocument, revision = 1): WorkspaceOpened => {
    const row: WorkspaceOpened = {
      id: document.id,
      name: document.name,
      revision,
      hash: `hash-${document.id}-${revision}`,
      updatedAt: revision * 1000,
      deleted: false,
      documentJson: JSON.stringify(document),
    }
    rows.set(document.id, row)
    return row
  }

  const head = vi.fn(async ({ id }: { id: string }) => {
    const row = rows.get(id)
    if (!row || row.deleted) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    const meta: WorkspaceDocument = {
      id: row.id,
      name: row.name,
      revision: row.revision,
      hash: row.hash,
      updatedAt: row.updatedAt,
      deleted: row.deleted,
    }
    return { ...ok, ...meta }
  })
  const open = vi.fn(async ({ id }: { id: string }) => {
    const row = rows.get(id)
    if (!row || row.deleted) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    return { ...ok, ...row }
  })
  const commit = vi.fn(async (req: { documentJson: string; expectedRevision: number | null; mutationId: string }) => {
    const parsed = JSON.parse(req.documentJson) as DesignDocument
    const prior = rows.get(parsed.id)
    if ((prior?.revision ?? null) !== req.expectedRevision) {
      return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'conflict' }
    }
    const next = putRow(parsed, (prior?.revision ?? 0) + 1)
    return { ...ok, ...next }
  })
  const list = vi.fn(async () => ({
    ...ok,
    documents: [...rows.values()].filter(r => !r.deleted),
  }))
  const store: WorkspaceBridge = {
    list,
    open,
    commit,
    ...(options?.withHead !== false ? { head } : {}),
    trash: vi.fn(async ({ id, deleted = true }) => {
      const row = rows.get(id)
      if (!row) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      const updated = { ...row, deleted }
      rows.set(id, updated)
      return { ...ok, ...updated }
    }),
    revisions: vi.fn(async ({ id }) => ({ ...ok, revisions: rows.has(id) ? [rows.get(id) as WorkspaceOpened] : [] })),
    restore: vi.fn(async ({ id, expectedRevision }) => {
      const row = rows.get(id)
      if (!row) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      return { ...ok, ...row, revision: expectedRevision + 1 }
    }),
  }

  const createBridge = (workspaceIdOverride?: string | null, workspaceRootErrorOverride?: boolean): DesktopBridge => {
    const wsId = workspaceIdOverride !== undefined ? workspaceIdOverride : options?.workspaceId
    const rootErr = workspaceRootErrorOverride !== undefined ? workspaceRootErrorOverride : options?.workspaceRootError
    const workspaceRoot = wsId !== undefined || rootErr
      ? {
          status: vi.fn(async () => rootErr
            ? { status: 'error' as const, code: 'WORKSPACE_ROOT_FAILED', message: 'failed' }
            : { status: 'ok' as const, displayName: 'Workspace', isDefault: true, canSwitch: true, ...(wsId ? { workspaceId: wsId } : {}) }),
          select: vi.fn(async () => cancelled),
          useDefault: vi.fn(async () => cancelled),
          activate: vi.fn(async () => cancelled),
        }
      : undefined
    return {
      version: 1,
      workspace: store,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      live: {
        initial: vi.fn(async () => ({ ...ok, documentId: null, sessionId: 'primary-session', canOpenWindow: true })),
        observe: vi.fn(async () => ({ ...ok, viewHash: 'v1', peers: [] })),
        openWindow: vi.fn(async () => ({ ...ok, windowId: 'win-2' })),
      },
      readRecovery: vi.fn(async () => cancelled),
      writeRecovery: vi.fn(async () => ok),
      clearRecovery: vi.fn(async () => ok),
      setDirty: vi.fn(async () => {}),
    } as unknown as DesktopBridge
  }

  const spawn = (workspaceIdOverride?: string | null, workspaceRootErrorOverride?: boolean) => {
    const bridge = createBridge(workspaceIdOverride, workspaceRootErrorOverride)
    const editor = trackEditor(blank())
    const session = new DesktopSession(bridge, editor, async () => 'discard')
    sessions.push(session)
    return { bridge, editor, session }
  }

  return { rows, putRow, store, head, open, commit, list, spawn }
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
})

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  editors.splice(0).forEach(editor => editor.dispose())
  localStorage.clear()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#7518 open-tab round-trip preserves per-page camera and selection across Figma & Sketch regardless of rememberViewport', () => {
  it.each([
    ['figma', false],
    ['figma', true],
    ['sketch', false],
    ['sketch', true],
  ] as const)('A(P1->P2) -> B -> A(P2->P1) and swapped B->A->B preserve camera and selection in %s mode (rememberViewport=%s)', async (uiMode, rememberViewport) => {
    interfacePreference.set({ uiMode, rememberViewport })
    const harness = createWorkspaceHarness()
    const docA = makeTwoPageDoc('Doc A', 'Exploration', 'Exploration Marker', 'Delivery', 'Delivery Marker')
    const docB = makeTwoPageDoc('Doc B', 'Overview', 'Overview Marker', 'Review', 'Review Beacon')
    harness.putRow(docA.doc)
    harness.putRow(docB.doc)

    const { editor, session } = harness.spawn()
    await session.start(undefined, { deferLatest: true })

    const viewA1 = { x: -500, y: 31, zoom: 1.412 }
    const viewA2 = { x: -120.5, y: 84.25, zoom: 2 }
    const viewB1 = { x: 215, y: -90, zoom: 1.75 }
    const viewB2 = { x: -42, y: 164, zoom: 0.85 }

    // 1. Open A: configure Page 1 (Exploration) & Page 2 (Delivery)
    expect(await session.openWorkspace(docA.doc.id)).toBe(true)
    expect(editor.state.page).toBe(docA.page1Id)
    editor.select([docA.marker1Id])
    editor.setViewCoalesced(viewA1)
    expect(editor.switchPage(docA.page2Id)).toBe(true)
    editor.select([docA.marker2Id])
    editor.set({ view: viewA2 })

    // Control: direct in-document round-trip P2 -> P1 -> P2
    expect(editor.switchPage(docA.page1Id)).toBe(true)
    expect(editor.state.view).toEqual(viewA1)
    expect(editor.state.selection).toEqual([docA.marker1Id])
    expect(editor.switchPage(docA.page2Id)).toBe(true)
    expect(editor.state.view).toEqual(viewA2)
    expect(editor.state.selection).toEqual([docA.marker2Id])

    // 2. Open B: configure both pages of B as well
    expect(await session.openWorkspace(docB.doc.id)).toBe(true)
    expect(editor.state.page).toBe(docB.page1Id)
    editor.select([docB.marker1Id])
    editor.set({ view: viewB1 })
    expect(editor.switchPage(docB.page2Id)).toBe(true)
    editor.select([docB.marker2Id])
    editor.set({ view: viewB2 })

    // 3. Return to still-open tab A: active page (Delivery) AND other page (Exploration) both retain camera & selection
    expect(await session.requestWorkspaceTab(docA.doc.id)).toBe(true)
    expect(editor.state.doc.id).toBe(docA.doc.id)
    expect(editor.state.page).toBe(docA.page2Id)
    expect(editor.state.view).toEqual(viewA2)
    expect(editor.state.selection).toEqual([docA.marker2Id])
    expect(editor.pageView(docA.page1Id)).toEqual(viewA1)

    expect(editor.switchPage(docA.page1Id)).toBe(true)
    expect(editor.state.view).toEqual(viewA1)
    expect(editor.state.selection).toEqual([docA.marker1Id])

    // 4. Swap A and B: return to still-open tab B, then switch to B's Page 1 (Overview)
    expect(await session.requestWorkspaceTab(docB.doc.id)).toBe(true)
    expect(editor.state.doc.id).toBe(docB.doc.id)
    expect(editor.state.page).toBe(docB.page2Id)
    expect(editor.state.view).toEqual(viewB2)
    expect(editor.state.selection).toEqual([docB.marker2Id])

    expect(editor.switchPage(docB.page1Id)).toBe(true)
    expect(editor.state.view).toEqual(viewB1)
    expect(editor.state.selection).toEqual([docB.marker1Id])

    // 5. Return to A once more: A stays on Exploration (its last active page) and Delivery is still retained
    expect(await session.requestWorkspaceTab(docA.doc.id)).toBe(true)
    expect(editor.state.page).toBe(docA.page1Id)
    expect(editor.state.view).toEqual(viewA1)
    expect(editor.state.selection).toEqual([docA.marker1Id])
    expect(editor.switchPage(docA.page2Id)).toBe(true)
    expect(editor.state.view).toEqual(viewA2)
    expect(editor.state.selection).toEqual([docA.marker2Id])
  })

  it('filters deleted nodes on other pages across tab switches and clears per-page open-tab state when the tab closes (#4044 & #7498)', async () => {
    interfacePreference.set({ uiMode: 'figma', rememberViewport: false })
    const harness = createWorkspaceHarness()
    const docA = makeTwoPageDoc('Doc A', 'Exploration', 'Exploration Marker', 'Delivery', 'Delivery Marker')
    const docB = makeTwoPageDoc('Doc B', 'Overview', 'Overview Marker', 'Review', 'Review Beacon')
    harness.putRow(docA.doc)
    harness.putRow(docB.doc)

    const { editor, session } = harness.spawn()
    await session.start(undefined, { deferLatest: true })

    const viewA1 = { x: -330, y: 45, zoom: 1.8 }
    const viewA2 = { x: -80, y: 120, zoom: 2.2 }

    expect(await session.openWorkspace(docA.doc.id)).toBe(true)
    editor.select([docA.marker1Id, docA.frame1Id])
    editor.set({ view: viewA1 })
    expect(editor.switchPage(docA.page2Id)).toBe(true)
    editor.select([docA.marker2Id])
    editor.set({ view: viewA2 })

    expect(await session.openWorkspace(docB.doc.id)).toBe(true)

    // Simulate newer revision of A where marker1 was deleted externally while A stayed open
    const updatedA = structuredClone(docA.doc)
    delete updatedA.nodes[docA.marker1Id]
    updatedA.nodes[docA.frame1Id].children = []
    harness.putRow(updatedA, 2)

    expect(await session.requestWorkspaceTab(docA.doc.id)).toBe(true)
    expect(editor.switchPage(docA.page1Id)).toBe(true)
    expect(editor.state.view).toEqual(viewA1)
    expect(editor.state.selection).toEqual([docA.frame1Id])

    // Closing tab A clears its open-tab state -> reopening with rememberViewport=false resets to default fit & empty selection
    expect(await session.closeWorkspaceTab(docA.doc.id)).toBe(true)
    expect(await session.openWorkspace(docA.doc.id)).toBe(true)
    expect(editor.state.page).toBe(docA.page1Id)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    expect(editor.state.selection).toEqual([])
    expect(editor.initialFitSession).toBe(editor.sessionGeneration)
    expect(editor.switchPage(docA.page2Id)).toBe(true)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    expect(editor.state.selection).toEqual([])
  })
})

describe('#7529 clean desktop restart restores open tabs and active-page valid selections when rememberViewport is enabled', () => {
  it('Figma desktop repro: enabling rememberViewport before clean quit restores open tabs A & B, active pages, cameras, and valid selections', async () => {
    // Starts in Figma mode with rememberViewport OFF (matches #7529 steps 1-3!)
    interfacePreference.set({ uiMode: 'figma', rememberViewport: false })
    const harness = createWorkspaceHarness({ workspaceId: 'ws-figma-7529' })
    const docA = makeTwoPageDoc('Doc A', 'Exploration', 'Exploration Marker', 'Delivery', 'Delivery Marker')
    const docB = makeTwoPageDoc('Doc B', 'Overview', 'Overview Marker', 'Review', 'Review Beacon')
    harness.putRow(docA.doc)
    harness.putRow(docB.doc)

    const viewA = { x: -240, y: -110, zoom: 2 }
    const viewB = { x: -85, y: 62, zoom: 1 }

    // Session 1: open A & B, set active pages, selections, cameras, save both
    const first = harness.spawn()
    await first.session.start(undefined, { deferLatest: true })

    expect(await first.session.openWorkspace(docA.doc.id)).toBe(true)
    expect(first.editor.switchPage(docA.page2Id)).toBe(true)
    first.editor.select([docA.marker2Id])
    first.editor.set({ view: viewA })
    expect(await first.session.save()).toBe(true)

    expect(await first.session.openWorkspace(docB.doc.id)).toBe(true)
    first.editor.select([docB.marker1Id])
    expect(first.editor.switchPage(docB.page2Id)).toBe(true)
    first.editor.select([docB.marker2Id])
    first.editor.set({ view: viewB })
    expect(await first.session.save()).toBe(true)

    // Step 3: enable rememberViewport in Settings right before clean quit
    interfacePreference.set({ rememberViewport: true })
    expect(await first.session.requestClose()).toBe(true)
    expect(first.session.closeReady).toBe(true)
    first.session.dispose()
    first.editor.dispose()

    // Session 2: brand-new Electron process starts with deferLatest: true (App.tsx boot contract)
    const second = harness.spawn()
    const onOpened = vi.fn()
    expect(await second.session.start(onOpened, { deferLatest: true })).toBe(true)

    // Home dismissed; both A & B tabs restored in original order with B active
    expect(onOpened).toHaveBeenCalledTimes(1)
    expect(second.session.tabsSnapshot().map(tab => tab.id)).toEqual([docA.doc.id, docB.doc.id])
    expect(second.session.tabsSnapshot().every(tab => tab.persisted)).toBe(true)
    expect(second.editor.state.doc.id).toBe(docB.doc.id)
    expect(second.editor.state.page).toBe(docB.page2Id)
    expect(second.editor.state.view).toEqual(viewB)
    expect(second.editor.preservedViewSession).toBe(second.editor.sessionGeneration)
    expect(second.editor.state.selection).toEqual([docB.marker2Id])

    // Cold-start non-active page of B has empty selection (matching Figma Desktop note in #7529)
    expect(second.editor.switchPage(docB.page1Id)).toBe(true)
    expect(second.editor.state.selection).toEqual([])
    expect(second.editor.switchPage(docB.page2Id)).toBe(true)
    expect(second.editor.state.selection).toEqual([docB.marker2Id])

    // Switching to restored inactive tab A restores Delivery page, 200% camera, and Delivery Marker selection
    expect(await second.session.requestWorkspaceTab(docA.doc.id)).toBe(true)
    expect(second.editor.state.doc.id).toBe(docA.doc.id)
    expect(second.editor.state.page).toBe(docA.page2Id)
    expect(second.editor.state.view).toEqual(viewA)
    expect(second.editor.preservedViewSession).toBe(second.editor.sessionGeneration)
    expect(second.editor.state.selection).toEqual([docA.marker2Id])
    expect(second.session.tabsSnapshot().map(tab => tab.id)).toEqual([docA.doc.id, docB.doc.id])
  })

  it('preserves an unvisited restored tab across a second restart and handles pagehide quit', async () => {
    interfacePreference.set({ uiMode: 'figma', rememberViewport: true })
    const harness = createWorkspaceHarness({ withHead: false })
    const docA = makeTwoPageDoc('Doc A', 'P1', 'M1', 'Delivery', 'Delivery Marker')
    const docB = makeTwoPageDoc('Doc B', 'P1', 'M1', 'Review', 'Review Beacon')
    harness.putRow(docA.doc)
    harness.putRow(docB.doc)

    const viewA = { x: -400, y: 20, zoom: 2.5 }
    const viewB = { x: 10, y: -30, zoom: 1.25 }

    const first = harness.spawn()
    await first.session.start(undefined, { deferLatest: true })
    expect(await first.session.openWorkspace(docA.doc.id)).toBe(true)
    expect(first.editor.switchPage(docA.page2Id)).toBe(true)
    first.editor.select([docA.marker2Id])
    first.editor.set({ view: viewA })

    expect(await first.session.openWorkspace(docB.doc.id)).toBe(true)
    expect(first.editor.switchPage(docB.page2Id)).toBe(true)
    first.editor.select([docB.marker2Id])
    first.editor.set({ view: viewB })

    // Simulate clean exit via window pagehide (e.g. SIGTERM on clean window)
    window.dispatchEvent(new Event('pagehide'))
    first.session.dispose()
    first.editor.dispose()

    // Restart 1: do NOT click tab A; quit cleanly again via requestClose()
    const second = harness.spawn()
    const onOpened2 = vi.fn()
    expect(await second.session.start(onOpened2, { deferLatest: true })).toBe(true)
    expect(onOpened2).toHaveBeenCalledTimes(1)
    expect(second.session.tabsSnapshot().map(tab => tab.id)).toEqual([docA.doc.id, docB.doc.id])
    expect(await second.session.requestClose()).toBe(true)
    second.session.dispose()
    second.editor.dispose()

    // Restart 2: clicking tab A still restores A's Delivery page, camera, and selection
    const third = harness.spawn()
    expect(await third.session.start(undefined, { deferLatest: true })).toBe(true)
    expect(await third.session.requestWorkspaceTab(docA.doc.id)).toBe(true)
    expect(third.editor.state.page).toBe(docA.page2Id)
    expect(third.editor.state.view).toEqual(viewA)
    expect(third.editor.state.selection).toEqual([docA.marker2Id])
  })

  it('negative controls: deleted nodes filtered, protected/divider pages rejected, deleted docs skipped fail-closed, and rememberViewport=false never auto-reopens', async () => {
    interfacePreference.set({ uiMode: 'figma', rememberViewport: true })
    const harness = createWorkspaceHarness({ workspaceId: 'ws-guards' })
    const docA = makeTwoPageDoc('Doc A', 'Exploration', 'Exploration Marker', 'Delivery', 'Delivery Marker')
    const docB = makeTwoPageDoc('Doc B', 'Overview', 'Overview Marker', 'Review', 'Review Beacon')
    const protectedPage: Page = { ...blank().pages[0], name: 'External Library' }
    const dividerPage: Page = { ...blank().pages[0], name: '---' }
    const protectedNode = node('rectangle', 0, 0, 50, 50)
    docA.doc.nodes[protectedNode.id] = protectedNode
    protectedPage.children = [protectedNode.id]
    docA.doc.pages.push(dividerPage, protectedPage)
    docA.doc.schemaVersion = 4
    docA.doc.designSystem = {
      styles: {},
      collections: {},
      variables: {},
      activeModes: {},
      ...(docA.doc.designSystem ?? {}),
      libraries: {
        extLib: {
          name: 'Ext Lib',
          version: 1,
          digest: 'a'.repeat(64),
          componentIds: [],
          nodeMap: {},
          pageId: protectedPage.id,
        },
      },
    }
    harness.putRow(docA.doc)
    harness.putRow(docB.doc)

    // 1. Deleted node in restored selection is filtered out while surviving sibling stays selected
    const s1 = harness.spawn()
    await s1.session.start(undefined, { deferLatest: true })
    expect(await s1.session.openWorkspace(docA.doc.id)).toBe(true)
    expect(s1.editor.switchPage(docA.page2Id)).toBe(true)
    s1.editor.select([docA.marker2Id, docA.secondary2Id])
    s1.editor.set({ view: { x: -50, y: -60, zoom: 1.5 } })
    expect(await s1.session.openWorkspace(docB.doc.id)).toBe(true)
    expect(await s1.session.requestClose()).toBe(true)
    s1.session.dispose()
    s1.editor.dispose()

    // Delete marker2 from A AND delete B completely from SQLite before restart
    const mutatedA = structuredClone(docA.doc)
    delete mutatedA.nodes[docA.marker2Id]
    mutatedA.pages[1].children = [docA.secondary2Id]
    harness.putRow(mutatedA, 2)
    harness.rows.delete(docB.doc.id)

    const s2 = harness.spawn()
    const onOpened2 = vi.fn()
    expect(await s2.session.start(onOpened2, { deferLatest: true })).toBe(true)
    expect(onOpened2).toHaveBeenCalledTimes(1)
    // B was deleted -> skipped fail-closed, falls back to surviving A with only valid secondary2 selected
    expect(s2.session.tabsSnapshot().map(tab => tab.id)).toEqual([docA.doc.id])
    expect(s2.editor.state.doc.id).toBe(docA.doc.id)
    expect(s2.editor.state.page).toBe(docA.page2Id)
    expect(s2.editor.state.selection).toEqual([docA.secondary2Id])
    expect(s2.session.status.error).toBeUndefined()
    // Pruned manifest no longer contains deleted doc B
    expect(readPersistedWorkspaceSession('ws-guards')?.tabs.map(t => t.id)).toEqual([docA.doc.id])
    s2.session.dispose()
    s2.editor.dispose()

    // 2. Protected page & divider page injected into storage are rejected fail-closed
    const key = workspaceSessionStorageKey('ws-guards') as string
    localStorage.setItem(key, JSON.stringify({
      version: 1,
      activeId: docA.doc.id,
      tabs: [{ id: docA.doc.id, pageId: protectedPage.id, selection: [protectedNode.id] }],
    }))
    localStorage.removeItem(CAMERA_STATE_KEY)
    const s3 = harness.spawn()
    expect(await s3.session.start(undefined, { deferLatest: true })).toBe(true)
    expect(s3.editor.state.doc.id).toBe(docA.doc.id)
    expect(s3.editor.state.page).not.toBe(protectedPage.id)
    expect(s3.editor.state.page).not.toBe(dividerPage.id)
    expect(s3.editor.state.selection).toEqual([])
    s3.session.dispose()
    s3.editor.dispose()

    localStorage.setItem(key, JSON.stringify({
      version: 1,
      activeId: docA.doc.id,
      tabs: [{ id: docA.doc.id, pageId: dividerPage.id, selection: [docA.marker1Id] }],
    }))
    const s3b = harness.spawn()
    expect(await s3b.session.start(undefined, { deferLatest: true })).toBe(true)
    expect(s3b.editor.state.page).toBe(docA.page1Id)
    expect(s3b.editor.state.selection).toEqual([])
    s3b.session.dispose()
    s3b.editor.dispose()

    // 3. Workspace scope isolation: another workspaceId does NOT inherit ws-guards's open tabs
    const otherWs = harness.spawn('ws-other')
    const onOpenedOther = vi.fn()
    expect(await otherWs.session.start(onOpenedOther, { deferLatest: true })).toBe(true)
    expect(onOpenedOther).not.toHaveBeenCalled()
    otherWs.session.dispose()
    otherWs.editor.dispose()

    // Failed workspaceRoot.status() fails closed (never reads or writes)
    const brokenWs = harness.spawn(null, true)
    const onOpenedBroken = vi.fn()
    expect(await brokenWs.session.start(onOpenedBroken, { deferLatest: true })).toBe(true)
    expect(onOpenedBroken).not.toHaveBeenCalled()
    brokenWs.session.dispose()
    brokenWs.editor.dispose()

    // 4. All persisted tabs deleted -> stays on Home cleanly & clears stale manifest
    harness.rows.delete(docA.doc.id)
    const s4 = harness.spawn()
    const onOpened4 = vi.fn()
    expect(await s4.session.start(onOpened4, { deferLatest: true })).toBe(true)
    expect(onOpened4).not.toHaveBeenCalled()
    expect(s4.session.status.error).toBeUndefined()
    expect(readPersistedWorkspaceSession('ws-guards')).toBeUndefined()
    s4.session.dispose()
    s4.editor.dispose()

    // 5. rememberViewport=false (Figma fresh default / #4044): does NOT persist or auto-reopen tabs
    harness.putRow(docA.doc)
    harness.putRow(docB.doc)
    interfacePreference.set({ uiMode: 'figma', rememberViewport: false })
    const s5 = harness.spawn()
    await s5.session.start(undefined, { deferLatest: true })
    expect(await s5.session.openWorkspace(docA.doc.id)).toBe(true)
    expect(s5.editor.switchPage(docA.page2Id)).toBe(true)
    s5.editor.select([docA.marker2Id])
    s5.editor.set({ view: { x: -200, y: -100, zoom: 3 } })
    expect(await s5.session.openWorkspace(docB.doc.id)).toBe(true)
    expect(await s5.session.requestClose()).toBe(true)
    expect(readPersistedWorkspaceSession('ws-guards')).toBeUndefined()
    s5.session.dispose()
    s5.editor.dispose()

    const s6 = harness.spawn()
    const onOpened6 = vi.fn()
    expect(await s6.session.start(onOpened6, { deferLatest: true })).toBe(true)
    expect(onOpened6).not.toHaveBeenCalled()
    expect(await s6.session.openWorkspace(docA.doc.id)).toBe(true)
    expect(s6.editor.state.page).toBe(docA.page1Id)
    expect(s6.editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    expect(s6.editor.state.selection).toEqual([])
    expect(s6.editor.initialFitSession).toBe(s6.editor.sessionGeneration)
    s6.session.dispose()
    s6.editor.dispose()

    // 6. Closing a restored inactive tab before visiting it clears its seeded selection so later manual reopen stays clean
    interfacePreference.set({ uiMode: 'figma', rememberViewport: true })
    const s7 = harness.spawn()
    await s7.session.start(undefined, { deferLatest: true })
    expect(await s7.session.openWorkspace(docA.doc.id)).toBe(true)
    expect(s7.editor.switchPage(docA.page2Id)).toBe(true)
    s7.editor.select([docA.marker2Id])
    s7.editor.set({ view: { x: -180, y: -90, zoom: 2 } })
    expect(await s7.session.openWorkspace(docB.doc.id)).toBe(true)
    expect(await s7.session.requestClose()).toBe(true)
    s7.session.dispose()
    s7.editor.dispose()

    const s8 = harness.spawn()
    expect(await s8.session.start(undefined, { deferLatest: true })).toBe(true)
    expect(s8.session.tabsSnapshot().map(tab => tab.id)).toEqual([docA.doc.id, docB.doc.id])
    expect(await s8.session.closeWorkspaceTab(docA.doc.id)).toBe(true)
    expect(readPersistedWorkspaceSession('ws-guards')?.tabs.map(t => t.id)).toEqual([docB.doc.id])
    expect(await s8.session.openWorkspace(docA.doc.id)).toBe(true)
    expect(s8.editor.state.selection).toEqual([])
    expect(s8.editor.state.view).toEqual({ x: -180, y: -90, zoom: 2 })
    s8.session.dispose()
    s8.editor.dispose()

    // 7. Corrupted storage JSON never throws and fails closed to Home
    localStorage.setItem(WORKSPACE_SESSION_KEY, '{corrupt-json')
    const plainHarness = createWorkspaceHarness()
    plainHarness.putRow(docA.doc)
    const s9 = plainHarness.spawn()
    const onOpened9 = vi.fn()
    expect(await s9.session.start(onOpened9, { deferLatest: true })).toBe(true)
    expect(onOpened9).not.toHaveBeenCalled()
  })
})
