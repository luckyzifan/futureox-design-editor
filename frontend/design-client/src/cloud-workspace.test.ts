import { afterEach, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from './model'
import { Backend, BackendError, type RemoteEditReceipt } from './persistence'
import { CloudWorkspace, type WorkspaceJournal } from './cloud-workspace'
import { applyWorkspacePatch, workspacePatch } from './workspace-patch'

const api = vi.hoisted(() => ({
  changes: vi.fn(),
  getVersion: vi.fn(),
  edit: vi.fn(),
  save: vi.fn(),
}))
vi.mock('./persistence', () => ({
  Backend: class {
    list() { return Promise.resolve([]) }
    getVersion(...args: unknown[]) { return api.getVersion(...args) }
    changes(...args: unknown[]) { return api.changes(...args) }
    edit(...args: unknown[]) { return api.edit(...args) }
    save(...args: unknown[]) { return api.save(...args) }
  },
  BackendError: class extends Error {
    constructor(readonly status: number, message: string) { super(message) }
  },
}))

/** Content-free deterministic counters for the tick work: workspacePatch
 * invocations and the node/root key width each invocation scanned.
 * Baseline `4f9caaff5`: a confirmed journal edit paid 2 comparisons, a
 * journal link 1, and idle polls kept a fixed 750ms cadence (13 polls/10s). */
const probes = vi.hoisted(() => ({ patchCalls: 0, comparedKeys: 0 }))
vi.mock('./workspace-patch', async importOriginal => {
  const actual = await importOriginal<typeof import('./workspace-patch')>()
  return {
    ...actual,
    workspacePatch: (before: DesignDocument, after: DesignDocument) => {
      probes.patchCalls++
      probes.comparedKeys += Object.keys(before.nodes).length + Object.keys(after.nodes).length +
        Object.keys(before).length + Object.keys(after).length
      return actual.workspacePatch(before, after)
    },
  }
})

const close: (() => void)[] = []
afterEach(() => {
  for (const dispose of close.splice(0)) dispose()
  vi.resetAllMocks()
  vi.useRealTimers()
})

async function fixture(journal?: WorkspaceJournal) {
  vi.useFakeTimers()
  api.changes.mockImplementation(async (_id, revision) => ({ revision, patch: null }))
  api.edit.mockImplementation(async (_id, revision) => ({ revision: revision + 1 }))
  const base = blank(), layers = [node('rectangle', 0, 0), node('rectangle', 40, 0), node('rectangle', 80, 0)]
  for (const layer of layers) base.nodes[layer.id] = layer
  base.pages[0].children = layers.map(layer => layer.id)
  let document = base, busy = false
  const publish = vi.fn(), workspace = new CloudWorkspace(publish)
  const install = vi.fn(async (expected: DesignDocument, next: DesignDocument, signal: AbortSignal) => {
    if (signal.aborted || busy || document !== expected) return
    document = next
    workspace.localSaved(next)
    return next
  })
  workspace.attach(new Backend(), journal)
  const stop = workspace.watch(base.id, { read: () => busy ? undefined : document, install })
  close.push(stop, () => workspace.disconnect())
  const serverDocument = JSON.parse(JSON.stringify(base)) as DesignDocument
  workspace.link({ id: base.id, name: base.name, revision: 1, document: serverDocument, updatedAt: '' }, base)
  const name = (doc: DesignDocument, index: number, value: string) => {
    const id = layers[index].id
    return { ...doc, nodes: { ...doc.nodes, [id]: { ...doc.nodes[id], name: value } } }
  }
  // Probes accumulate module-wide, so every fixture starts from a clean count.
  probes.patchCalls = 0
  probes.comparedKeys = 0
  return { base, layers, workspace, publish, install, name,
    current: () => document,
    write(next: DesignDocument) { document = next; workspace.localSaved(next) },
    busy(value: boolean) { busy = value },
    resetProbes() { probes.patchCalls = 0; probes.comparedKeys = 0 },
  }

}

const journal: WorkspaceJournal = {
  read: async () => null,
  write: async () => {},
  localRevision: () => 7,
  localVersion: async () => { throw Error('unexpected localVersion read') },
}

test('a peer update waits for the editor to be available and its local save does not echo', async () => {
  const f = await fixture()
  f.busy(true)
  const peer = f.name(f.base, 0, 'remote')
  api.changes.mockResolvedValueOnce({ revision: 2, patch: workspacePatch(f.base, peer) })
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.current()).toBe(f.base)
  expect(api.changes).not.toHaveBeenCalled()
  f.busy(false)
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.current()).toEqual(peer)
  expect(f.install).toHaveBeenCalledOnce()
  expect(api.edit).not.toHaveBeenCalled()
  expect(f.publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'saved', revision: 2 }))
})

test('retry sends the same committed local patch and operation identity', async () => {
  const f = await fixture()
  api.edit.mockRejectedValueOnce(new BackendError(503, 'retry'))
  f.write(f.name(f.base, 0, 'local'))
  await vi.advanceTimersByTimeAsync(1)
  expect(f.publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' }))
  await vi.advanceTimersByTimeAsync(2100)
  expect(api.edit).toHaveBeenCalledTimes(2)
  expect(api.edit.mock.calls[1].slice(0, 4)).toEqual(api.edit.mock.calls[0].slice(0, 4))
  expect(f.publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'saved', revision: 2 }))
})

test('a merged receipt keeps later disjoint local edits and submits only those edits next', async () => {
  const f = await fixture()
  const first = f.name(f.base, 0, 'mine'), peerAndFirst = f.name(first, 1, 'peer')
  let ack!: (receipt: RemoteEditReceipt) => void
  api.edit.mockImplementationOnce(() => new Promise(resolve => { ack = resolve }))
  f.write(first)
  await vi.advanceTimersByTimeAsync(1)
  f.write(f.name(first, 2, 'later'))
  ack({ revision: 3, merged: { id: f.base.id, name: f.base.name, revision: 3, document: peerAndFirst, updatedAt: '' } })
  await vi.advanceTimersByTimeAsync(100)
  expect(f.current()).toEqual(f.name(peerAndFirst, 2, 'later'))
  expect(api.edit).toHaveBeenCalledTimes(2)
  expect(api.edit.mock.calls[1][1]).toBe(3)
  expect(Object.keys(api.edit.mock.calls[1][3].nodes)).toEqual([f.layers[2].id])
})

test('the workspace transport preserves authored null separately from deletion', () => {
  const base = blank(), withNull = { ...base, fdCompatibility: null }
  expect(applyWorkspacePatch(base, workspacePatch(base, withNull))).toEqual(withNull)
  const removed = applyWorkspacePatch(withNull, workspacePatch(withNull, base))
  expect(Object.hasOwn(removed, 'fdCompatibility')).toBe(false)
})

test('an interrupted desktop request resumes from the exact server and SQLite revisions', async () => {
  const f = await fixture()
  f.workspace.disconnect()
  const requestId = crypto.randomUUID()
  const submitted = f.name(f.base, 0, 'already sent'), later = f.name(submitted, 1, 'edited offline')
  const write = vi.fn(async () => {})
  const localVersion = vi.fn(async () => submitted)
  f.write(later)
  api.getVersion.mockResolvedValue({
    id: f.base.id, name: f.base.name, revision: 1, document: f.base, updatedAt: '',
  })
  f.workspace.attach(new Backend(), {
    read: async () => ({ revision: 1, pending: { localRevision: 7, requestId } }),
    write,
    localVersion,
    localRevision: document => document === later ? 8 : undefined,
  })
  await vi.advanceTimersByTimeAsync(200)
  expect(api.getVersion).toHaveBeenCalledWith(f.base.id, 1, expect.any(AbortSignal))
  expect(localVersion).toHaveBeenCalledWith(f.base.id, 7)
  expect(api.edit.mock.calls[0].slice(0, 4)).toEqual([f.base.id, 1, requestId, workspacePatch(f.base, submitted)])
  expect(api.edit.mock.calls[1][1]).toBe(2)
  expect(api.edit.mock.calls[1][3]).toEqual(workspacePatch(submitted, later))
  expect(write).toHaveBeenLastCalledWith(f.base.id, { revision: 3 })
})

test('idle ticks stay identity-short-circuited and back off with a bounded ladder', async () => {
  const f = await fixture()
  await vi.advanceTimersByTimeAsync(1)
  expect(probes.patchCalls).toBe(0)
  f.resetProbes()
  api.changes.mockClear()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(probes.patchCalls).toBe(0)
  expect(api.changes).toHaveBeenCalledTimes(5)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(api.changes).toHaveBeenCalledTimes(15)
})

test('a journal link pays one comparison, then stays identity-short-circuited while idle', async () => {
  const f = await fixture(journal)
  await vi.advanceTimersByTimeAsync(1)
  expect(probes.patchCalls).toBe(1)
  f.resetProbes()
  api.changes.mockClear()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(probes.patchCalls).toBe(0)
  expect(api.changes).toHaveBeenCalledTimes(5)
})

test('a confirmed journal edit skips the post-receipt deep comparison and stays identity-shared', async () => {
  const f = await fixture(journal)
  await vi.advanceTimersByTimeAsync(1)
  f.resetProbes()
  api.changes.mockClear()
  f.write(f.name(f.base, 0, 'local'))
  await vi.advanceTimersByTimeAsync(1)
  expect(api.edit).toHaveBeenCalledTimes(1)
  expect(probes.patchCalls).toBe(1)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(api.edit).toHaveBeenCalledTimes(1)
  expect(probes.patchCalls).toBe(1)
  expect(api.changes).toHaveBeenCalledTimes(6)
  const second = f.name(f.current(), 1, 'peer')
  const expected = workspacePatch(f.current(), second)
  f.write(second)
  await vi.advanceTimersByTimeAsync(1)
  expect(api.edit.mock.calls[1][3]).toEqual(expected)
})

test('a journal merged receipt still merges disjoint later edits into the peer document', async () => {
  const f = await fixture(journal)
  await vi.advanceTimersByTimeAsync(1)
  f.resetProbes()
  const first = f.name(f.base, 0, 'mine'), peerAndFirst = f.name(first, 1, 'peer')
  let ack!: (receipt: RemoteEditReceipt) => void
  api.edit.mockImplementationOnce(() => new Promise(resolve => { ack = resolve }))
  f.write(first)
  await vi.advanceTimersByTimeAsync(1)
  f.write(f.name(first, 2, 'later'))
  ack({ revision: 3, merged: { id: f.base.id, name: f.base.name, revision: 3, document: peerAndFirst, updatedAt: '' } })
  await vi.advanceTimersByTimeAsync(100)
  expect(f.current()).toEqual(f.name(peerAndFirst, 2, 'later'))
  expect(api.edit).toHaveBeenCalledTimes(2)
  expect(api.edit.mock.calls[1][1]).toBe(3)
  expect(Object.keys(api.edit.mock.calls[1][3].nodes)).toEqual([f.layers[2].id])
  f.resetProbes()
  api.changes.mockClear()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(probes.patchCalls).toBe(0)
  expect(api.changes).toHaveBeenCalledTimes(5)
})

test('a journal merged receipt with no later edits settles to zero deep comparisons', async () => {
  const f = await fixture(journal)
  await vi.advanceTimersByTimeAsync(1)
  f.resetProbes()
  const first = f.name(f.base, 0, 'mine'), peerAndFirst = f.name(first, 1, 'peer')
  let ack!: (receipt: RemoteEditReceipt) => void
  api.edit.mockImplementationOnce(() => new Promise(resolve => { ack = resolve }))
  f.write(first)
  await vi.advanceTimersByTimeAsync(1)
  ack({ revision: 3, merged: { id: f.base.id, name: f.base.name, revision: 3, document: peerAndFirst, updatedAt: '' } })
  await vi.advanceTimersByTimeAsync(100)
  expect(f.current()).toEqual(peerAndFirst)
  expect(api.edit).toHaveBeenCalledTimes(1)
  f.resetProbes()
  api.changes.mockClear()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(probes.patchCalls).toBe(0)
  expect(api.changes).toHaveBeenCalledTimes(5)
})

test('a journal conflicting merged receipt still stops the lane with 409', async () => {
  const f = await fixture(journal)
  await vi.advanceTimersByTimeAsync(1)
  const first = f.name(f.base, 0, 'mine'), mine2 = f.name(first, 0, 'mine2'), peerOnly = f.name(first, 0, 'peer')
  let ack!: (receipt: RemoteEditReceipt) => void
  api.edit.mockImplementationOnce(() => new Promise(resolve => { ack = resolve }))
  f.write(first)
  await vi.advanceTimersByTimeAsync(1)
  f.write(mine2)
  ack({ revision: 3, merged: { id: f.base.id, name: f.base.name, revision: 3, document: peerOnly, updatedAt: '' } })
  await vi.advanceTimersByTimeAsync(100)
  expect(f.publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' }))
  await expect(f.workspace.sync(f.current())).rejects.toMatchObject({ status: 409 })
})

test('a local edit ends the idle ladder immediately and restores the 750ms cadence', async () => {
  const f = await fixture()
  await vi.advanceTimersByTimeAsync(16_000)
  f.write(f.name(f.base, 0, 'local'))
  await vi.advanceTimersByTimeAsync(1)
  expect(api.edit).toHaveBeenCalledTimes(1)
  api.changes.mockClear()
  await vi.advanceTimersByTimeAsync(800)
  expect(api.changes).toHaveBeenCalledTimes(1)
})

test('sync and re-watch reset the idle ladder to an immediate tick', async () => {
  const f = await fixture()
  await vi.advanceTimersByTimeAsync(16_000)
  api.changes.mockClear()
  await f.workspace.sync(f.current())
  await vi.advanceTimersByTimeAsync(1)
  expect(api.changes).toHaveBeenCalledTimes(1)
  api.changes.mockClear()
  close.push(f.workspace.watch(f.base.id, { read: () => f.current(), install: f.install }))
  await vi.advanceTimersByTimeAsync(1)
  expect(api.changes).toHaveBeenCalledTimes(1)
})
