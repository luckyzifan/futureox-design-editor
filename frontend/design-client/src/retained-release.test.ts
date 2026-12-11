import { deflateSync, inflateSync } from 'node:zlib'
import { afterEach, expect, test, vi } from 'vitest'
import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
import type { DesktopBridge, DesktopResult, WorkspaceBridge, WorkspaceDocument } from './desktop'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import { Editor } from './engine'
import { blank } from './model'
import type { CodecDelta } from './resident-document-encoder'
import { RETAINED_DOCUMENT_RELEASE_ATTEMPTS, releaseRetainedHomeMemory, scheduleRetainedRelease } from './retained-release'
// @ts-expect-error ESM desktop worker codec module.
import { ResidentDocumentCodec } from '../../design-desktop/src/resident-document-codec.mjs'

const ok = { status: 'ok' } as const

/** Timers in the order they were armed; `fire` runs the oldest one. */
function timerQueue() {
  let next = 1
  const pending = new Map<number, () => void>()
  const delays: number[] = []
  return {
    delays,
    pending: () => pending.size,
    setTimer: (run: () => void, delayMs: number) => { delays.push(delayMs); const id = next++; pending.set(id, run); return id },
    clearTimer: (id: number) => { pending.delete(id) },
    fire: () => {
      const oldest = pending.entries().next().value as [number, () => void] | undefined
      if (!oldest) throw new Error('no timer is pending')
      pending.delete(oldest[0])
      oldest[1]()
    },
  }
}

test('a home that can release does so once, after the idle delay', () => {
  const queue = timerQueue(), release = vi.fn(() => true)
  scheduleRetainedRelease(release, { ...queue, delayMs: 1500 })
  expect(release).not.toHaveBeenCalled()
  queue.fire()
  expect(release).toHaveBeenCalledOnce()
  expect(queue.pending()).toBe(0)
  expect(queue.delays).toEqual([1500])
})

test('a refused release is tried again on the next idle until the session accepts it', () => {
  const queue = timerQueue()
  const release = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true)
  scheduleRetainedRelease(release, { ...queue, delayMs: 1500 })
  queue.fire(); queue.fire(); queue.fire()
  expect(release).toHaveBeenCalledTimes(3)
  expect(queue.pending()).toBe(0)
  expect(queue.delays).toEqual([1500, 1500, 1500])
})

test('a home that never becomes releasable stops at the bound', () => {
  const queue = timerQueue(), release = vi.fn(() => false)
  scheduleRetainedRelease(release, { ...queue, delayMs: 1500 })
  for (let i = 0; i < RETAINED_DOCUMENT_RELEASE_ATTEMPTS; i++) queue.fire()
  expect(release).toHaveBeenCalledTimes(RETAINED_DOCUMENT_RELEASE_ATTEMPTS)
  expect(queue.pending()).toBe(0)
})

test('leaving the home drops the attempts still pending', () => {
  const queue = timerQueue()
  const release = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
  const leave = scheduleRetainedRelease(release, { ...queue, delayMs: 1500 })
  queue.fire()
  expect(queue.pending()).toBe(1)
  leave()
  expect(queue.pending()).toBe(0)
  // Leaving again after the last attempt changes nothing.
  leave()
  expect(release).toHaveBeenCalledOnce()
})

test('leaving the home before the idle is over releases nothing', () => {
  const queue = timerQueue(), release = vi.fn(() => true)
  scheduleRetainedRelease(release, { ...queue, delayMs: 1500 })()
  expect(queue.pending()).toBe(0)
  expect(release).not.toHaveBeenCalled()
})

test('a home without a desktop session releases the components once', () => {
  const releaseComponents = vi.fn()
  expect(releaseRetainedHomeMemory(undefined, releaseComponents)()).toBe(true)
  expect(releaseComponents).toHaveBeenCalledOnce()
})

test('a busy or transitioning session is asked for nothing', () => {
  for (const status of [{ busy: true, transitioning: false }, { busy: false, transitioning: true }]) {
    const session = { status, releaseRetainedDocumentMemory: vi.fn(() => true) }
    const releaseComponents = vi.fn()
    expect(releaseRetainedHomeMemory(session, releaseComponents)()).toBe(false)
    expect(session.releaseRetainedDocumentMemory).not.toHaveBeenCalled()
    expect(releaseComponents).not.toHaveBeenCalled()
  }
})

test('a session that holds its mirror back answers false while the components still go', () => {
  const session = {
    status: { busy: false, transitioning: false },
    releaseRetainedDocumentMemory: vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
  }
  const releaseComponents = vi.fn()
  const release = releaseRetainedHomeMemory(session, releaseComponents)
  expect(release()).toBe(false)
  expect(releaseComponents).toHaveBeenCalledOnce()
  expect(release()).toBe(true)
  expect(releaseComponents).toHaveBeenCalledTimes(2)
})

const sessions: DesktopSession[] = []
afterEach(() => {
  sessions.splice(0).forEach((session) => session.dispose())
  vi.useRealTimers()
})
const turn = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

/** A workspace document saved by full commits only, so every save is encoded
 * by the resident codec and reuses its mirror from the second save on. */
function workspaceSession() {
  const doc = blank('Alpha')
  const row = (name: string, revision: number): WorkspaceDocument =>
    ({ id: doc.id, name, revision, hash: 'a'.repeat(64), updatedAt: revision, deleted: false })
  const codec = new ResidentDocumentCodec(2 ** 20)
  const reset = vi.fn(async () => true)
  const installs: boolean[] = []
  let held: Promise<DesktopResult<WorkspaceDocument>> | undefined
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [] })),
    open: vi.fn(async () => ({ ...ok, ...row(doc.name, 1), documentJson: JSON.stringify(doc) })),
    commit: vi.fn(async () => { throw new Error('the deflate commit is the one in use') }),
    commitDeflate: vi.fn(async ({ documentDeflate, expectedRevision }) =>
      held ?? { ...ok, ...row(JSON.parse(inflateSync(documentDeflate).toString('utf8')).name, expectedRevision + 1) }),
    trash: vi.fn(async () => { throw new Error('unused') }),
    revisions: vi.fn(async () => ({ ...ok, revisions: [] })),
    restore: vi.fn(async () => { throw new Error('unused') }),
  }
  const bridge = {
    version: 1,
    documentCodec: {
      encoding: 'json-stringify-v1', decoding: 'json-parse-v1',
      encode: vi.fn(async (value: unknown) => JSON.stringify(value)),
      decode: vi.fn(async (json: string) => JSON.parse(json)),
      encodeIncremental: vi.fn(async (request: CodecDelta) => {
        installs.push(request.install)
        const { owner, sequence, json } = codec.encode(request)
        return { owner, sequence, documentDeflate: new Uint8Array(deflateSync(json)) }
      }),
      reset,
    },
    workspace: store,
    readRecovery: vi.fn(async () => ({ status: 'cancelled' as const })),
    acceptRecovery: vi.fn(async () => ok),
    writeRecovery: vi.fn(async () => ok),
    writeRecoveryDeflate: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'export:1', displayName: 'export.fd' })),
    setDirty: vi.fn(async () => {}),
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  const confirm = vi.fn(async (): Promise<LeaveDecision> => 'discard')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  return {
    doc, editor, session, store, reset, installs, row,
    holdCommits: (promise: Promise<DesktopResult<WorkspaceDocument>>) => { held = promise },
  }
}

test('a release refused for an autosave still in flight is made once that autosave has landed', async () => {
  vi.useFakeTimers()
  const h = workspaceSession()
  await h.session.start()
  await h.session.openWorkspace(h.doc.id)
  h.editor.change('Rename', d => { d.name = 'Renamed' })
  expect(await h.session.save()).toBe(true)
  expect(h.installs).toEqual([true])

  const commit = deferred<DesktopResult<WorkspaceDocument>>()
  h.holdCommits(commit.promise)
  h.editor.change('Rename again', d => { d.name = 'Renamed twice' })
  await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 500)
  await turn()
  // The autosave encoded against the retained mirror. Its commit is in flight and
  // the session is idle, exactly what the home sees a moment later.
  expect(h.installs).toEqual([true, false])
  expect(h.store.commitDeflate).toHaveBeenCalledTimes(2)
  expect(h.session.status.busy).toBe(false)

  const queue = timerQueue()
  const leave = scheduleRetainedRelease(releaseRetainedHomeMemory(h.session, () => {}), { ...queue, delayMs: 1500 })
  // Adopting the document already reset the codec once; only this stay counts.
  h.reset.mockClear()
  queue.fire()
  // The mirror backs the write that is still in flight: it is not dropped under it.
  expect(h.reset).not.toHaveBeenCalled()

  commit.resolve({ ...ok, ...h.row('Renamed twice', 2) })
  await vi.advanceTimersByTimeAsync(0)
  await turn()
  expect(h.session.dirty).toBe(false)
  queue.fire()
  expect(h.reset).toHaveBeenCalledOnce()
  leave()
  expect(queue.pending()).toBe(0)

  // The released mirror is not reused: the next encode installs a new one.
  h.editor.change('Rename once more', d => { d.name = 'Renamed thrice' })
  expect(await h.session.save()).toBe(true)
  expect(h.installs.slice(-1)).toEqual([true])
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
