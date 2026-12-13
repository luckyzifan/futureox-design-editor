// Regression tests for #2663: cross-entity cloud merge conflicts, bounded exponential backoff,
// terminal error state, and DesktopPet respecting disabled/unavailable host status.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { blank, node, paint, uid, type DesignDocument } from './model'
import { Backend, BackendError } from './persistence'
import { CloudWorkspace, type WorkspaceJournal } from './cloud-workspace'
import { workspacePatch, workspacePatchesConflict } from './workspace-patch'
import { DesktopPet } from './desktop-pet'
import type { DesktopBridge } from './desktop'

const api = vi.hoisted(() => ({
  changes: vi.fn(),
  getVersion: vi.fn(),
  edit: vi.fn(),
  save: vi.fn(),
  get: vi.fn(),
}))

vi.mock('./persistence', () => ({
  Backend: class {
    list() { return Promise.resolve([]) }
    get(...args: unknown[]) { return api.get(...args) }
    getVersion(...args: unknown[]) { return api.getVersion(...args) }
    changes(...args: unknown[]) { return api.changes(...args) }
    edit(...args: unknown[]) { return api.edit(...args) }
    save(...args: unknown[]) { return api.save(...args) }
  },
  BackendError: class extends Error {
    constructor(readonly status: number, message: string) { super(message) }
  },
}))

const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('#2663 cross-entity cloud merge conflict detection & bounded retry', () => {
  test('workspacePatchesConflict catches deleting a variable bound concurrently on a node', () => {
    const base = blank('Var Conflict')
    base.schemaVersion = 4
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#112233')]
    base.nodes[rect.id] = rect
    base.pages[0].children = [rect.id]
    const system = base.designSystem = emptySystem()
    system.collections.c1 = { name: 'Colors', modes: ['light'], defaultMode: 'light' }
    system.variables.v1 = { name: 'Primary', collection: 'c1', kind: 'color', values: { light: '#112233' } }

    const remote = structuredClone(base)
    delete remote.designSystem!.variables.v1

    const local = structuredClone(base)
    local.nodes[rect.id].bindings = { 'fills.0.color': 'v1' }

    const localPatch = workspacePatch(base, local)
    const remotePatch = workspacePatch(base, remote)
    expect(workspacePatchesConflict(localPatch, remotePatch)).toBe(true)
    expect(workspacePatchesConflict(remotePatch, localPatch)).toBe(true)
  })

  test('workspacePatchesConflict catches deleting a node concurrently targeted by a comment review', () => {
    const base = blank('Review Conflict')
    const r1 = node('rectangle', 0, 0, 60, 60)
    const r2 = node('rectangle', 80, 0, 60, 60)
    base.nodes[r1.id] = r1
    base.nodes[r2.id] = r2
    base.pages[0].children = [r1.id, r2.id]

    const remote = structuredClone(base)
    delete remote.nodes[r2.id]
    remote.pages[0].children = [r1.id]

    const local = structuredClone(base)
    local.reviews = [{
      id: uid(),
      pageId: base.pages[0].id,
      nodeId: r2.id,
      position: { x: 10, y: 10 },
      kind: 'comment',
      resolved: false,
      messages: [{ id: uid(), author: 'Local', text: 'Check r2', createdAt: 1000 }],
    }]

    const localPatch = workspacePatch(base, local)
    const remotePatch = workspacePatch(base, remote)
    expect(workspacePatchesConflict(localPatch, remotePatch)).toBe(true)
    expect(workspacePatchesConflict(remotePatch, localPatch)).toBe(true)
  })

  test('CloudWorkspace stops immediately with 409 on cross-entity delete/review conflict instead of retrying install every 2s', async () => {
    vi.useFakeTimers()
    const base = blank('No Retry Loop')
    const r1 = node('rectangle', 0, 0, 60, 60)
    const r2 = node('rectangle', 80, 0, 60, 60)
    base.nodes[r1.id] = r1
    base.nodes[r2.id] = r2
    base.pages[0].children = [r1.id, r2.id]

    const remote = structuredClone(base)
    delete remote.nodes[r2.id]
    remote.pages[0].children = [r1.id]

    const localWithComment = structuredClone(base)
    localWithComment.reviews = [{
      id: uid(),
      pageId: base.pages[0].id,
      nodeId: r2.id,
      position: { x: 10, y: 10 },
      kind: 'comment',
      resolved: false,
      messages: [{ id: uid(), author: 'Local', text: 'Keep r2', createdAt: 1000 }],
    }]

    let currentDoc: DesignDocument = base
    const publish = vi.fn()
    const install = vi.fn(async (_expected: DesignDocument, next: DesignDocument) => {
      currentDoc = next
      return next
    })
    let resolveChanges!: (value: { revision: number; patch: ReturnType<typeof workspacePatch> | null }) => void
    api.changes.mockImplementationOnce(() => new Promise(resolve => { resolveChanges = resolve }))
    api.changes.mockImplementation(async (_id, rev) => ({ revision: rev, patch: null }))

    const workspace = new CloudWorkspace(publish)
    workspace.attach(new Backend())
    disposers.push(
      workspace.watch(base.id, { read: () => currentDoc, install }),
      () => workspace.disconnect(),
    )
    workspace.link({ id: base.id, name: base.name, revision: 1, document: structuredClone(base), updatedAt: '' }, base)

    await vi.advanceTimersByTimeAsync(1)
    // While remote change poll is in flight, local user adds comment referencing r2.
    currentDoc = localWithComment
    resolveChanges({ revision: 2, patch: workspacePatch(base, remote) })

    await vi.advanceTimersByTimeAsync(120_000)
    expect(install).toHaveBeenCalledTimes(0)
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' }))
    await expect(workspace.sync(currentDoc)).rejects.toMatchObject({ status: 409 })
  })

  test('CloudWorkspace uses bounded exponential backoff and enters terminal error state instead of looping every 2s forever', async () => {
    vi.useFakeTimers()
    const base = blank('Backoff Test')
    const rect = node('rectangle', 0, 0, 50, 50)
    base.nodes[rect.id] = rect
    base.pages[0].children = [rect.id]

    let currentDoc = base
    const publish = vi.fn()
    const install = vi.fn(async (_e: DesignDocument, next: DesignDocument) => next)
    api.changes.mockImplementation(async (_id, rev) => ({ revision: rev, patch: null }))
    api.edit.mockRejectedValue(new BackendError(503, 'Service unavailable'))

    const workspace = new CloudWorkspace(publish)
    workspace.attach(new Backend())
    disposers.push(
      workspace.watch(base.id, { read: () => currentDoc, install }),
      () => workspace.disconnect(),
    )
    workspace.link({ id: base.id, name: base.name, revision: 1, document: structuredClone(base), updatedAt: '' }, base)

    const edited = structuredClone(base)
    edited.nodes[rect.id].name = 'Updated'
    currentDoc = edited
    workspace.localSaved(edited)

    // Attempt 1 (initial at t=0)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.edit).toHaveBeenCalledTimes(1)
    // Retry 1 scheduled for t=2000ms (still 1 at t=1999)
    await vi.advanceTimersByTimeAsync(1998)
    expect(api.edit).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.edit).toHaveBeenCalledTimes(2)
    // Retry 2 scheduled for t=6000ms (+4000ms, not +2000ms!)
    await vi.advanceTimersByTimeAsync(3999)
    expect(api.edit).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.edit).toHaveBeenCalledTimes(3)
    // Advance through remaining retries (8s + 16s + 32s) + 10 minutes: must cap at 6 total attempts (1 initial + 5 retries).
    await vi.advanceTimersByTimeAsync(600_000)
    expect(api.edit).toHaveBeenCalledTimes(6)
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error', error: 'Service unavailable' }))
  })

  test('CloudWorkspace bounds restore() failures instead of retrying corrupt journal every 2s forever', async () => {
    vi.useFakeTimers()
    const base = blank('Restore Backoff')
    const read = vi.fn(async () => { throw new Error('Corrupt cursor') })
    const journal: WorkspaceJournal = {
      read,
      write: async () => {},
      localRevision: () => 1,
      localVersion: async () => base,
    }
    const publish = vi.fn()
    const workspace = new CloudWorkspace(publish)
    workspace.attach(new Backend(), journal)
    disposers.push(
      workspace.watch(base.id, { read: () => base, install: async (_e, next) => next }),
      () => workspace.disconnect(),
    )

    await vi.advanceTimersByTimeAsync(600_000)
    expect(read).toHaveBeenCalledTimes(6)
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error', error: 'Corrupt cursor' }))
  })
})

describe('#2663 DesktopPet respects unavailable/off host status', () => {
  test('stops firing petEvent IPC and 250ms navigation timers when host returns mode=off / phase=unavailable', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => 'active'),
      setItem: vi.fn(),
    })
    const petEvent = vi.fn()
    const petConfigure = vi.fn(async () => ({
      ok: false,
      mode: 'off' as const,
      phase: 'unavailable' as const,
      revision: 1,
    }))
    const pet = new DesktopPet(() => ({ petEvent, petConfigure }) as unknown as DesktopBridge)
    pet.start()
    await Promise.resolve()
    await Promise.resolve()

    expect(pet.statusSnapshot()).toBe('unavailable')
    pet.event('edit')
    pet.event('save')
    pet.navigate()
    pet.releaseNavigation()
    vi.advanceTimersByTime(1000)

    expect(petEvent).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
