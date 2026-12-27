import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import {
  MAX_STREAM_TEXT_BYTES,
  createDesignAgentHost,
  resolveDesignAgentBinary,
} from '../src/design-agent-host.mjs'
import { STARTUP_MEMORY } from '../src/document-capacity.mjs'
import {
  maxGpuWorkingBudgetMiB,
  selectGpuWorkingBudgetMiB,
} from '../src/gpu-working-budget.mjs'
import {
  LEGACY_MIGRATION_MARKER,
  planLegacyUserDataMigration,
  runLegacyUserDataMigration,
} from '../src/legacy-user-data.mjs'
import { LOCAL_PEER_LIFECYCLE_CHANNEL } from '../src/local-peer-lifecycle.mjs'
import {
  attachTransferredSourceDocuments,
  mergePeerSourceDocuments,
  rendererSourceTransfer,
  resolveRendererMergeDocuments,
} from '../src/local-peer-merge.mjs'
import {
  desktopMemoryBudgetCeilingMib,
  selectMemoryGovernorPolicy,
} from '../src/memory-policy.mjs'
import {
  NativePreparationFrame,
  PREPARATION_TOTAL_BYTES,
} from '../src/preparation-frame.mjs'
import { attachSketchMcp } from '../src/sketch-mcp-host.mjs'
import { windowsJumpListTasks } from '../src/windows-shell.mjs'
import { revealWorkspaceLibrary } from '../src/workspace-reveal.mjs'

const MiB = 1024 * 1024
const GiB = 1024 * MiB

function scratch(t, prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// ---------- Issue #7988 ----------

test('#7988 memory-policy rejects invalid explicit constrained values fail-closed', () => {
  for (const constrained of [0, -1024, -500, Number.NaN, Number.POSITIVE_INFINITY, 1.5, 512, null, '1024']) {
    assert.throws(
      () => desktopMemoryBudgetCeilingMib({ total: 16 * GiB, constrained }),
      TypeError,
      `ceiling should reject constrained=${String(constrained)}`,
    )
    assert.throws(
      () => selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, total: 16 * GiB, constrained }),
      TypeError,
      `policy should reject constrained=${String(constrained)}`,
    )
  }
  // Unconstrained host startup sample (STARTUP_MEMORY) stays valid.
  const startupPolicy = selectMemoryGovernorPolicy({ ...STARTUP_MEMORY, documentMemoryBytes: 512 * MiB })
  assert.ok(startupPolicy.rendererBudgetBytes >= 512 * MiB)
})

test('#7988 design-agent-host dispose clears in-flight starting promise so immediate restart succeeds', async () => {
  let spawnCount = 0
  let firstHealthEntered = Promise.withResolvers()
  let releaseFirstHealth = Promise.withResolvers()
  const children = []
  const spawnProcess = () => {
    const id = ++spawnCount
    const proc = Object.assign(new EventEmitter(), {
      pid: 40000 + id,
      exitCode: null,
      signalCode: null,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {
        if (proc.exitCode !== null) return
        proc.exitCode = 0
        proc.emit('close', 0, 'SIGTERM')
        proc.emit('exit', 0, 'SIGTERM')
      },
    })
    children.push(proc)
    return proc
  }

  let healthCalls = 0
  const host = createDesignAgentHost({
    bin: '/fake/agent',
    port: 41988,
    readyTimeoutMs: 4000,
    pollMs: 10,
    spawnProcess,
    async fetchImpl(url) {
      const pathname = new URL(url).pathname
      if (pathname === '/health') {
        const call = ++healthCalls
        if (call === 1) {
          firstHealthEntered.resolve()
          await releaseFirstHealth.promise
          return new Response(JSON.stringify({ ok: false }), { status: 503 })
        }
        const activeChild = children.at(-1)
        return new Response(
          JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: activeChild.pid }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (pathname === '/v1/providers') {
        return new Response(
          JSON.stringify({ providers: [{ id: 'local', kind: 'local', active: true }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (pathname === '/v1/ccswitch') {
        return new Response(
          JSON.stringify({ present: false, providers: [] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 404 })
    },
  })

  try {
    const first = host.status()
    await firstHealthEntered.promise
    host.dispose()
    const second = host.status()
    const secondResult = await second
    assert.equal(spawnCount, 2)
    assert.equal(secondResult.status, 'ok')

    // Let the disposed first startup unwind; it must not poison the live second instance.
    releaseFirstHealth.resolve()
    const firstResult = await first
    assert.equal(firstResult.status, 'error')

    const thirdResult = await host.status()
    assert.equal(thirdResult.status, 'ok')
    assert.equal(spawnCount, 2)
  } finally {
    releaseFirstHealth.resolve()
    host.dispose()
  }
})

test('#7988 design-agent-host enforces MAX_STREAM_TEXT_BYTES total cap on streaming SSE responses', async () => {
  let cancelled = 0
  const chunkPayload = `data: {"type":"delta","text":"${'a'.repeat(16 * 1024)}"}\n\n`
  const chunkBytes = new TextEncoder().encode(chunkPayload)
  const totalChunksNeeded = Math.ceil((MAX_STREAM_TEXT_BYTES + 256 * 1024) / chunkBytes.byteLength)

  const spawnProcess = () => Object.assign(new EventEmitter(), {
    pid: 42001,
    exitCode: null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill() {
      this.exitCode = 0
      this.emit('close', 0, 'SIGTERM')
    },
  })

  let emittedChunks = 0
  const stream = new ReadableStream({
    pull(controller) {
      if (emittedChunks >= totalChunksNeeded) {
        controller.close()
        return
      }
      emittedChunks++
      controller.enqueue(chunkBytes)
    },
    cancel() {
      cancelled++
    },
  })

  const host = createDesignAgentHost({
    bin: '/fake/agent',
    port: 41989,
    readyTimeoutMs: 4000,
    pollMs: 10,
    spawnProcess,
    async fetchImpl(url) {
      const pathname = new URL(url).pathname
      if (pathname === '/health') {
        return new Response(
          JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: 42001 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (pathname === '/v1/chat/stream') {
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response('{}', { status: 200 })
    },
  })

  try {
    const result = await host.stream({ streamId: 'oversized-sse' }, () => {})
    assert.equal(result.status, 'error')
    assert.equal(result.code, 'AGENT_STREAM_LIMIT')
    assert.equal(cancelled, 1)
    assert.equal(stream.locked, false)
  } finally {
    host.dispose()
  }
})

test('#7988 resolveDesignAgentBinary rejects whitespace-only and NUL/newline DESIGN_AGENT_BIN values', async () => {
  for (const bad of ['   ', '\t\n', '/bad\0bin', '/bad\nbin', '/bad\rbin']) {
    assert.throws(
      () => resolveDesignAgentBinary({ env: { DESIGN_AGENT_BIN: bad }, resourcesRoot: '/app/dist' }),
      TypeError,
      `should reject DESIGN_AGENT_BIN=${JSON.stringify(bad)}`,
    )
  }
  assert.equal(
    resolveDesignAgentBinary({ env: { DESIGN_AGENT_BIN: '' }, resourcesRoot: '/app/dist', platform: 'linux' }),
    path.join('/app/dist', 'bin', 'futureox-design-agent'),
  )
  assert.equal(
    resolveDesignAgentBinary({ env: { DESIGN_AGENT_BIN: ' /opt/agent ' }, resourcesRoot: '/app/dist' }),
    '/opt/agent',
  )
  const badHost = createDesignAgentHost({ bin: '/bad\0bin', port: 41990, readyTimeoutMs: 500 })
  try {
    const res = await badHost.status()
    assert.equal(res.status, 'error')
    assert.equal(res.code, 'AGENT_BIN')
  } finally {
    badHost.dispose()
  }
})

test('#7988 legacy-user-data rejects dangling symlink beside regular files and rolls back partial directory copies', t => {
  const root = scratch(t, 'legacy-7988-')
  const appData = path.join(root, 'AppData')
  const tampered = path.join(appData, 'Forma Local')
  const userData = path.join(appData, 'futureox-desgin')
  mkdirSync(tampered, { recursive: true })
  symlinkSync(path.join(root, 'does-not-exist'), path.join(tampered, 'catalog-v1.sqlite3'))
  writeFileSync(path.join(tampered, 'window-state-v1.json'), '{"ok":true}')

  assert.throws(() => planLegacyUserDataMigration({ appData, userData }), { code: 'ELOOP' })

  // Directory copy mid-failure rollback test (POSIX non-root chmod on staged child or unreadable file).
  if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
    const root2 = scratch(t, 'legacy-7988-dir-')
    const appData2 = path.join(root2, 'AppData')
    const valid = path.join(appData2, 'Forma Local')
    const userData2 = path.join(appData2, 'futureox-desgin')
    mkdirSync(path.join(valid, 'recovery-v1', 'sub'), { recursive: true })
    writeFileSync(path.join(valid, 'workspace-v1.sqlite3'), 'db')
    writeFileSync(path.join(valid, 'recovery-v1', 'a.json'), '{}')
    writeFileSync(path.join(valid, 'recovery-v1', 'sub', 'b.json'), '{}')
    const plan = planLegacyUserDataMigration({ appData: appData2, userData: userData2 })
    assert.ok(plan)
    // Make userData2/recovery-v1 fail mid-copy by pre-placing a file at recovery-v1?
    // That triggers EEXIST before mkdir; instead verify pre-existing recovery-v1 is untouched
    // AND verify rollback when a later entry fails after recovery-v1 was published.
    mkdirSync(userData2, { recursive: true })
    writeFileSync(path.join(userData2, 'window-state-v1.json'), 'existing')
    writeFileSync(path.join(valid, 'window-state-v1.json'), 'legacy')
    const plan2 = planLegacyUserDataMigration({ appData: appData2, userData: path.join(appData2, 'target2') })
    mkdirSync(path.join(appData2, 'target2'), { recursive: true })
    // Place racing window-state-v1.json so recovery-v1 is published first and then rolled back.
    writeFileSync(path.join(appData2, 'target2', 'window-state-v1.json'), 'race')
    assert.throws(() => runLegacyUserDataMigration(plan2), { code: 'EEXIST' })
    assert.equal(existsSync(path.join(appData2, 'target2', 'recovery-v1')), false)
    assert.equal(existsSync(path.join(appData2, 'target2', 'workspace-v1.sqlite3')), false)
    assert.equal(existsSync(path.join(appData2, 'target2', LEGACY_MIGRATION_MARKER)), false)
    assert.equal(readdirSync(path.join(appData2, 'target2')).some(name => name.endsWith('.tmp')), false)

    // True mid-directory-copy failure: deny read permission on a nested directory? That fails in staging;
    // instead test making entry.to read-only after creation isn't possible externally, so test a plan
    // whose directory entry has a racing pre-existing file at recovery-v1 (must NOT delete pre-existing).
    const preTarget = path.join(appData2, 'target3')
    const plan3 = planLegacyUserDataMigration({ appData: appData2, userData: preTarget })
    mkdirSync(path.join(preTarget, 'recovery-v1'), { recursive: true })
    writeFileSync(path.join(preTarget, 'recovery-v1', 'keep.txt'), 'keep')
    assert.throws(() => runLegacyUserDataMigration(plan3), { code: 'EEXIST' })
    assert.equal(existsSync(path.join(preTarget, 'recovery-v1', 'keep.txt')), true)
    assert.equal(existsSync(path.join(preTarget, 'workspace-v1.sqlite3')), false)

    // True mid-directory-copy failure: stagePath fits under PATH_MAX, entry.to is created and
    // copies 00-first.json, then the deep child exceeds PATH_MAX during cpSync -> rollback must
    // delete the partially created entry.to and earlier published files.
    const pathLimit = process.platform === 'darwin' ? 1024 : 4096
    const midRoot = scratch(t, 'legacy-7988-mid-')
    const midSrc = path.join(midRoot, 'src')
    const midUser = path.join(midRoot, 'dst')
    const midRec = path.join(midSrc, 'recovery-v1')
    mkdirSync(midRec, { recursive: true })
    writeFileSync(path.join(midSrc, 'workspace-v1.sqlite3'), 'ws')
    writeFileSync(path.join(midRec, '00-first.json'), '{"copied":true}')
    // Approximate staging prefix length: midUser + '/.legacy-migration-<pid>-<24hex>.tmp/0/'
    const approxStageBase = midUser.length + 70
    const deepSegments = []
    let relLen = 0
    while (approxStageBase + relLen + 180 < pathLimit) {
      deepSegments.push('d'.repeat(160))
      relLen += 161
    }
    const tailLen = Math.max(10, pathLimit - approxStageBase - relLen - 40)
    const deepDir = path.join(midRec, ...deepSegments)
    mkdirSync(deepDir, { recursive: true })
    writeFileSync(path.join(deepDir, 'z'.repeat(Math.min(tailLen, 200))), 'deep')

    const longTargetParent = path.join(midUser, 'p'.repeat(180))
    const partialDirTarget = path.join(longTargetParent, 'recovery-v1')
    const midPlan = {
      source: midSrc,
      userData: midUser,
      marker: path.join(midUser, LEGACY_MIGRATION_MARKER),
      entries: [
        { kind: 'file', from: path.join(midSrc, 'workspace-v1.sqlite3'), to: path.join(midUser, 'workspace-v1.sqlite3') },
        { kind: 'dir', from: midRec, to: partialDirTarget },
      ],
    }
    assert.throws(() => runLegacyUserDataMigration(midPlan), err => err?.code === 'ENAMETOOLONG')
    assert.equal(existsSync(partialDirTarget), false, 'partially created directory must be removed on rollback')
    assert.equal(existsSync(path.join(midUser, 'workspace-v1.sqlite3')), false)
    assert.equal(existsSync(path.join(midUser, LEGACY_MIGRATION_MARKER)), false)
    assert.equal(readdirSync(midUser).some(name => name.endsWith('.tmp')), false)
  }
})

test('#7988 windowsJumpListTasks matches BCP-47 English locales like en-US and en-GB', () => {
  const execPath = 'C:\\Program Files\\Futureox\\Futureox.exe'
  for (const locale of ['en', 'en-US', 'en-GB', 'en_AU', 'EN-us', ' en-CA ']) {
    const tasks = windowsJumpListTasks({ execPath, locale })
    assert.equal(tasks[0].title, 'New Design', locale)
    assert.equal(tasks[1].title, 'Open Design File…', locale)
  }
  for (const locale of ['zh-CN', 'zh', 'fr-FR', 'enigma', '', undefined]) {
    const tasks = windowsJumpListTasks({ execPath, locale })
    assert.equal(tasks[0].title, '新建设计', String(locale))
    assert.equal(tasks[1].title, '打开设计文件…', String(locale))
  }
})

test('#7988 revealWorkspaceLibrary rejects directories/symlinks and catches shell errors without leaking paths', t => {
  const root = scratch(t, 'reveal-7988-')
  const dir = path.join(root, 'folder')
  const file = path.join(root, 'workspace-v1.sqlite3')
  const liveLink = path.join(root, 'link.sqlite3')
  const deadLink = path.join(root, 'dangling.sqlite3')
  mkdirSync(dir)
  writeFileSync(file, 'sqlite')
  symlinkSync(file, liveLink)
  symlinkSync(path.join(root, 'missing.sqlite3'), deadLink)

  let calls = 0
  const shell = { showItemInFolder() { calls++ } }
  for (const rejected of [dir, liveLink, deadLink]) {
    const res = revealWorkspaceLibrary(shell, rejected)
    assert.equal(res.status, 'error')
    assert.equal(res.code, 'WORKSPACE_REVEAL_UNAVAILABLE')
    assert.equal(JSON.stringify(res).includes(root), false)
  }
  assert.equal(calls, 0)

  const failingShell = {
    showItemInFolder(target) {
      throw new Error(`DBus failure revealing ${target}`)
    },
  }
  const failed = revealWorkspaceLibrary(failingShell, file)
  assert.equal(failed.status, 'error')
  assert.equal(failed.code, 'WORKSPACE_REVEAL_UNAVAILABLE')
  assert.equal(JSON.stringify(failed).includes(root), false)
  assert.equal(JSON.stringify(failed).includes('DBus'), false)
})

// ---------- Issue #8014 ----------

function encodeFpr1(metadataBytes, binaryBytes = new Uint8Array(0)) {
  const total = 12 + metadataBytes.length + binaryBytes.length
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  out[0] = 0x46; out[1] = 0x50; out[2] = 0x52; out[3] = 0x31
  view.setUint32(4, metadataBytes.length, true)
  view.setUint32(8, binaryBytes.length, true)
  out.set(metadataBytes, 12)
  out.set(binaryBytes, 12 + metadataBytes.length)
  return out
}

test('#8014 NativePreparationFrame handles single-chunk Uint8Array, preserves received on overflow, enforces fatal UTF-8, and rejects undefined id', () => {
  const payload = new Uint8Array([10, 20, 30, 40])
  const metadata = new TextEncoder().encode(JSON.stringify({ id: 42, encoding: 'u8', label: '中文' }))
  const singleUint8 = encodeFpr1(metadata, payload)
  assert.equal(Buffer.isBuffer(singleUint8), false)

  // Single-chunk pure Uint8Array (zero byteOffset)
  const frame1 = new NativePreparationFrame()
  assert.equal(frame1.append(singleUint8), true)
  const decoded1 = frame1.decode(42)
  assert.deepEqual(decoded1.reply, { id: 42, label: '中文', value: payload })

  // Subarray Uint8Array with non-zero byteOffset
  const padded = new Uint8Array(singleUint8.length + 17)
  padded.set(singleUint8, 9)
  const sliced = padded.subarray(9, 9 + singleUint8.length)
  const frame2 = new NativePreparationFrame()
  assert.equal(frame2.append(sliced), true)
  assert.deepEqual(frame2.decode(42).reply, { id: 42, label: '中文', value: payload })

  // Rejecting an oversized chunk must not mutate frame.received
  const frame3 = new NativePreparationFrame()
  assert.equal(frame3.append(singleUint8.subarray(0, 6)), false)
  assert.equal(frame3.received, 6)
  assert.throws(
    () => frame3.append(new Uint8Array(PREPARATION_TOTAL_BYTES)),
    /Native preparation frame exceeds limit/,
  )
  assert.equal(frame3.received, 6)
  assert.equal(frame3.parts.length, 1)

  // Fatal UTF-8 rejects invalid 0xFF byte inside JSON metadata
  const badUtf8 = new Uint8Array([0x7b, 0x22, 0x69, 0x64, 0x22, 0x3a, 0x37, 0x2c, 0x22, 0x73, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])
  const frame4 = new NativePreparationFrame()
  assert.equal(frame4.append(encodeFpr1(badUtf8)), true)
  assert.throws(() => frame4.decode(7), TypeError)

  // Missing reply.id must never match decode(undefined)
  const noId = new TextEncoder().encode(JSON.stringify({ ok: true }))
  const frame5 = new NativePreparationFrame()
  assert.equal(frame5.append(encodeFpr1(noId)), true)
  assert.throws(() => frame5.decode(undefined), /Native preparation sequence mismatch/)
})

test('#8014 gpu-working-budget handles available=0, non-integer constrained, and constrained ceiling forwarding', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    assert.equal(
      maxGpuWorkingBudgetMiB({ platform, total: 64 * GiB, available: 0 }),
      256,
      `${platform} available=0 must not fall back to total`,
    )
  }
  // Missing available still falls back to total.
  assert.equal(maxGpuWorkingBudgetMiB({ platform: 'win32', total: 64 * GiB }), 4096)

  // Fractional constrained must not collapse Windows 32 GiB auto budget to 256 MiB.
  const win32 = {
    platform: 'win32',
    arch: 'x64',
    total: 32 * GiB,
    available: 16 * GiB,
    constrained: 16 * GiB + 0.5,
    viewport: { width: 1920, height: 1080 },
    scaleFactor: 2,
  }
  assert.equal(selectGpuWorkingBudgetMiB('auto', win32), 768)

  // Ceiling forwards constrained so a cgroup limit narrower than total caps automatic budget.
  const constrainedWin = {
    platform: 'win32',
    arch: 'x64',
    total: 64 * GiB,
    available: 32 * GiB,
    constrained: 5 * GiB,
    viewport: { width: 3840, height: 2160 },
    scaleFactor: 2,
  }
  assert.equal(selectGpuWorkingBudgetMiB('auto', constrainedWin), 1280)
  assert.equal(maxGpuWorkingBudgetMiB(constrainedWin), 1280)
})

test('#8014 local-peer-merge projects sourceless documents and preserves/verifies immutable across handoff', async () => {
  const extraDoc = { id: '10000000-0000-4000-8000-000000000001', name: 'Untitled', secret: 'leak', extra: 123 }
  const projected = resolveRendererMergeDocuments([extraDoc], () => null)
  assert.deepEqual(projected, [{ id: extraDoc.id, name: extraDoc.name }])
  assert.equal('secret' in projected[0], false)
  assert.equal('extra' in projected[0], false)

  const transferred = rendererSourceTransfer(
    'handle-1',
    { path: '/tmp/locked.fd', readonly: true, immutable: true, externalLock: true, dirty: false, externalChanged: false },
    'source-key-1',
  )
  assert.equal(transferred.immutable, true)
  assert.equal(transferred.readonly, true)
  assert.equal(transferred.externalLock, true)

  const docsWithImmutable = [{
    id: '10000000-0000-4000-8000-000000000002',
    name: 'Locked',
    source: { path: path.resolve('locked.fd'), hash: null, readonly: false, immutable: true, externalLock: false },
  }]
  assert.throws(
    () => attachTransferredSourceDocuments(docsWithImmutable, () => ({ handle: 'h1', displayName: 'locked.fd', immutable: false })),
    { code: 'SOURCE_UNAVAILABLE' },
  )

  const child = Object.assign(new EventEmitter(), {
    connected: true,
    exitCode: null,
    signalCode: null,
    send(message) {
      if (message.type === 'merge-request') {
        queueMicrotask(() => child.emit('message', {
          channel: LOCAL_PEER_LIFECYCLE_CHANNEL,
          type: 'merge-response',
          requestId: message.requestId,
          ok: true,
          documents: docsWithImmutable,
        }))
      }
    },
  })
  const grants = new Map()
  const merged = await mergePeerSourceDocuments([child], {
    grants,
    portableSourceKey: () => 'k1',
    releaseGrant: async handle => grants.delete(handle),
    grant(_p, _h, _d, _pend, _src, access) {
      grants.set('h-imm', { ...access })
      return 'h-imm'
    },
  })
  assert.equal(merged.ok, true)
  assert.equal(merged.documents[0].source.immutable, true)
  assert.equal(grants.get('h-imm').immutable, true)
})

test('#8014 attachSketchMcp closes and removes prior session host when switching sessionId without bridge.close', async () => {
  const bridge = {
    active: { sessionId: 's1' },
    close() { this.active = null },
    connection() { return this.active },
    status() { return this.active ?? { enabled: false } },
  }
  const closed = []
  const sketch = attachSketchMcp(bridge, async config => ({
    url: `http://localhost:31200/${config.sessionId}`,
    close: async () => { closed.push(config.sessionId) },
  }))

  const first = await sketch.afterEnable({ sessionId: 's1', token: 'tok-1' })
  assert.equal(first.sketchMcp.url, 'http://localhost:31200/s1')
  assert.deepEqual(closed, [])

  // Switch active session directly without calling bridge.close()
  bridge.active = { sessionId: 's2' }
  const second = await sketch.afterEnable({ sessionId: 's2', token: 'tok-2' })
  assert.equal(second.sketchMcp.url, 'http://localhost:31200/s2')
  assert.deepEqual(closed, ['s1'], 'prior session host must be closed before starting the new session')

  await bridge.close()
  assert.deepEqual(closed, ['s1', 's2'])
})
