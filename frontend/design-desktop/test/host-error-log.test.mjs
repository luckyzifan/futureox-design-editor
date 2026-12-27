import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createHostErrorReporter, configureHostErrorLog, hostErrorLogEnabled, HOST_ERROR_LOG_ENV, HOST_ERROR_LOG_FILENAME,
  HOST_ERROR_LOG_MAX_ENTRIES, HOST_ERROR_LOG_MAX_BYTES, parseHostErrorLog, readHostErrorLogSnapshot, writeHostErrorLogExport,
} from '../src/host-error-log.mjs'

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'desktop-error-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = path.join(root, 'log')
  const log = path.join(directory, HOST_ERROR_LOG_FILENAME)
  const calls = []
  const sink = { warn: (...args) => calls.push(['warn', ...args]), error: (...args) => calls.push(['error', ...args]) }
  return { root, directory, log, calls, sink }
}

test('host error logging requires the explicit host flag, disabled hosts create no files', async t => {
  for (const value of [undefined, true, 1, '0', 'true', '1 '])
    assert.equal(hostErrorLogEnabled({ [HOST_ERROR_LOG_ENV]: value }), false)
  assert.equal(hostErrorLogEnabled({ [HOST_ERROR_LOG_ENV]: '1' }), true)
  assert.equal(hostErrorLogEnabled(new Proxy({}, { get() { throw Error() } })), false)
  const f = await fixture(t)
  createHostErrorReporter(f)('window-open')
  createHostErrorReporter({ ...f, enabled: '1' })('window-open')
  assert.deepEqual(await readdir(f.root), [])
  assert.deepEqual(f.calls[0], ['error', '[design-desktop] Could not open desktop window'])
})

test('neither console nor disk inspect exception data, stacks, context, or operation getters', async t => {
  const f = await fixture(t)
  const report = createHostErrorReporter({ ...f, enabled: true, now: () => 100 })
  let reads = 0
  const hostile = new Proxy({}, { get() { reads++; throw Error('secret') } })
  const raw = Object.assign(Error('user text /home/alice/private.fd'), { code: 'secret', cause: hostile })
  for (const key of [hostile, raw, '__proto__', 'constructor', 'unknown-id', 'x'.repeat(50000)]) report(key)
  assert.deepEqual(await readdir(f.root), [])
  report('window-state-save', raw, { message: 'raw', path: 'secret', nodeId: 'node', hostile })
  assert.equal(reads, 0)
  assert.deepEqual(f.calls, [['warn', '[design-desktop] Could not save window preferences']])
  assert.deepEqual(JSON.parse(await readFile(f.log, 'utf8')), { schema: 1, dropped: 0,
    entries: [{ time: 100, severity: 'warn', operation: 'window-state-save', suppressed: 0 }] })
})

test('repeats are bounded per operation and resume after the interval or a clock reset', async t => {
  const f = await fixture(t)
  let time = 1
  const report = createHostErrorReporter({ ...f, enabled: true, now: () => time })
  for (let i = 0; i < 20000; ++i) report('startup')
  report('shutdown')
  time = 5001
  report('startup')
  time = 0
  report('startup')
  assert.equal(f.calls.length, 4)
  assert.match(f.calls[2][1], /\(\+9999\)$/)
  assert.deepEqual(JSON.parse(await readFile(f.log, 'utf8')).entries.map(e => e.suppressed), [0, 0, 9999, 0])
})

test('opt-in snapshot has owner-only modes, entry and byte limits and no leftover files', async t => {
  const f = await fixture(t)
  let time = 0
  const report = createHostErrorReporter({ ...f, enabled: true, now: () => time += 5000 })
  for (let i = 0; i < HOST_ERROR_LOG_MAX_ENTRIES + 3; i++) report('plugin-storage-profile')
  const data = await readFile(f.log)
  assert.ok(data.length <= HOST_ERROR_LOG_MAX_BYTES)
  const { entries, dropped } = JSON.parse(data)
  assert.equal(dropped, 3)
  assert.equal(entries.length, HOST_ERROR_LOG_MAX_ENTRIES)
  assert.equal(entries[0].time, 20000)
  assert.deepEqual(await readdir(f.directory), [HOST_ERROR_LOG_FILENAME])
  if (process.platform !== 'win32') {
    assert.equal((await stat(f.log)).mode & 0o777, 0o600)
    assert.equal((await stat(f.directory)).mode & 0o777, 0o700)
  }
})

test('no stale content carries over and sink failures never mask application errors', async t => {
  const f = await fixture(t)
  await mkdir(f.directory, { mode: 0o700 })
  await writeFile(f.log, '{"entries":[{"message":"secret"}]}')
  const report = createHostErrorReporter({ ...f, enabled: true, sink: { error() { throw Error() } } })
  report('startup')
  assert.equal((await readFile(f.log, 'utf8')).includes('secret'), false)
  const blocked = createHostErrorReporter({ ...f, directory: f.log, enabled: true })
  blocked('startup')
  blocked('window-open')
  assert.equal(f.calls.length, 2)
})

test('a linked diagnostics directory cannot redirect writes', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t)
  await symlink(f.root, f.directory)
  createHostErrorReporter({ ...f, enabled: true })('shutdown')
  assert.deepEqual(await readdir(f.root), ['log'])
})

test('host diagnostic record events stay disabled unless the host switch enables them (#5984)', async t => {
  const f = await fixture(t)
  const records = []
  createHostErrorReporter({ ...f, enabled: false, now: () => 100, onRecord: row => records.push(row) })('window-state-save')
  createHostErrorReporter({ ...f, now: () => 100, onRecord: row => records.push(row) })('window-state-save')
  assert.deepEqual(records, [])
  const enabled = createHostErrorReporter({ ...f, enabled: true, now: () => 200, onRecord: row => records.push(row) })
  enabled('window-state-save')
  enabled('window-open')
  assert.deepEqual(records, [
    { time: 200, severity: 'warn', operation: 'window-state-save', suppressed: 0 },
    { time: 200, severity: 'error', operation: 'window-open', suppressed: 0 },
  ])
})

test('a linked host error log file is rejected without overwriting its target (#5984)', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t)
  await mkdir(f.directory, { mode: 0o700 })
  const victim = path.join(f.root, 'victim.txt')
  await writeFile(victim, 'keep')
  await symlink(victim, f.log)
  createHostErrorReporter({ ...f, enabled: true, now: () => 500 })('window-state-save')
  assert.equal(await readFile(victim, 'utf8'), 'keep')
  assert.equal((await lstat(f.log)).isSymbolicLink(), true)
  assert.deepEqual(await readdir(f.directory), [HOST_ERROR_LOG_FILENAME])
})

test('expanded host error vocabulary and preparation error sanitizer reject host paths and OS errors', async t => {
  const { sanitizePreparationError } = await import('../src/preparation.mjs')
  const f = await fixture(t)
  const report = createHostErrorReporter({ ...f, enabled: true, now: () => 500 })
  const expanded = [
    'native-render-shm-cleanup', 'native-render-transport', 'native-render-binary',
    'preparation-fatal', 'automation-error-dialog', 'plugin-storage-registry',
    'plugin-storage-evict', 'recent-documents-read', 'recent-documents-persist',
    'skills-scan', 'peer-merge-commit', 'memory-cache-clear', 'memory-sampler-close',
    'memory-large-document-trim', 'memory-large-document-dispose', 'memory-sketch-dispose',
  ]
  for (const op of expanded) report(op)
  assert.equal(f.calls.length, expanded.length)
  assert.deepEqual(JSON.parse(await readFile(f.log, 'utf8')).entries.map(e => e.operation), expanded)
  assert.equal(
    sanitizePreparationError(new Error('spawn /opt/private/bin ENOENT')),
    'Native preparation failed',
  )
  assert.equal(
    sanitizePreparationError(new Error('PERMISSION DENIED (os error 13)'), 'Fallback'),
    'Fallback',
  )
  assert.equal(
    sanitizePreparationError(new Error('DOCUMENT_TOO_LARGE: limit reached')),
    'DOCUMENT_TOO_LARGE: limit reached',
  )
})

test('every literal desktop host report operation belongs to the shared vocabulary', async t => {
  const f = await fixture(t)
  const report = createHostErrorReporter({ ...f, enabled: false, now: () => 500 })
  const sources = await Promise.all([
    'main.mjs', 'ipc-plugin-handlers.mjs', 'native-render.mjs', 'native-render-shm.mjs',
    'automation-bridge.mjs', 'preparation.mjs', 'plugin-storage-host.mjs',
    'recent-documents.mjs', 'skills-host.mjs', 'figma-mcp-host.mjs',
  ].map(async file => [file, await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')]))
  const operations = new Set()
  for (const [, source] of sources) {
    for (const match of source.matchAll(/\b(?:hostErrors|report[A-Za-z0-9_]*Error|reportError)\(\s*['"]([a-z0-9-]+)['"]/g))
      operations.add(match[1])
  }
  assert.ok(operations.size > 20)
  const unknown = []
  for (const operation of operations) {
    const before = f.calls.length
    report(operation)
    if (f.calls.length === before) unknown.push(operation)
  }
  assert.deepEqual(unknown, [])
})

test('configured host log receives reports from module-default reporters in one bounded snapshot', async t => {
  const f = await fixture(t)
  const shared = configureHostErrorLog({ enabled: true, directory: f.directory, sink: f.sink, now: () => 500 })
  try {
    createHostErrorReporter()('preparation-fatal')
    createHostErrorReporter()('plugin-scan')
    shared('figma-mcp-start')
    assert.equal(f.calls.length, 3)
    assert.deepEqual(f.calls.map(call => call[1]), [
      '[design-desktop] Native preparation session failed',
      '[design-desktop] Local plugin scan skipped',
      '[design-desktop] Local Figma MCP loopback endpoint unavailable',
    ])
    const data = JSON.parse(await readFile(f.log, 'utf8'))
    assert.deepEqual(data.entries.map(entry => entry.operation), [
      'preparation-fatal', 'plugin-scan', 'figma-mcp-start',
    ])
  } finally {
    configureHostErrorLog({ enabled: false, sink: { warn() {}, error() {} } })
  }
})

test('plugin storage purge failures are reported with fixed warning vocabulary and rate limiting (#5144)', async t => {
  const f = await fixture(t)
  let time = 100
  const report = createHostErrorReporter({ ...f, enabled: true, now: () => time })
  report('plugin-storage-purge', new Error('synthetic private path or plugin data'))
  report('plugin-storage-purge')
  time = 5100
  report('plugin-storage-purge')
  assert.deepEqual(f.calls, [
    ['warn', '[design-desktop] Local plugin storage purge failed'],
    ['warn', '[design-desktop] Local plugin storage purge failed (+1)'],
  ])
  assert.deepEqual(JSON.parse(await readFile(f.log, 'utf8')), { schema: 1, dropped: 0, entries: [
    { time: 100, severity: 'warn', operation: 'plugin-storage-purge', suppressed: 0 },
    { time: 5100, severity: 'warn', operation: 'plugin-storage-purge', suppressed: 1 },
  ] })
})


test('host error log snapshot is bounded, content-free and export refuses symlink targets (#6135)', async t => {
  const f = await fixture(t)
  assert.deepEqual(readHostErrorLogSnapshot(f.directory, 1000), { schema: 1, dropped: 0, entries: [] })
  createHostErrorReporter({ ...f, enabled: true, now: () => 100 })('window-state-save')
  assert.deepEqual(readHostErrorLogSnapshot(f.directory, 1000), {
    schema: 1, dropped: 0,
    entries: [{ time: 100, severity: 'warning', operation: 'window-state-save', suppressed: 0 }],
  })
  const parsed = parseHostErrorLog(JSON.stringify({
    schema: 1, dropped: 2,
    entries: [
      { time: 100, severity: 'error', operation: 'window-open', suppressed: 3, message: 'secret', path: '/private' },
      { operation: 'unknown-operation' },
      { operation: '__proto__' },
    ],
  }), 1000)
  assert.deepEqual(parsed.entries, [{ time: 100, severity: 'error', operation: 'window-open', suppressed: 3 }])
  assert.equal(JSON.stringify(parsed).includes('secret'), false)
  assert.equal(JSON.stringify(parsed).includes('/private'), false)
  const target = path.join(f.root, 'host-errors.json')
  const exported = await writeHostErrorLogExport(target, JSON.stringify(parsed), 2000)
  assert.equal(exported.exportedAt, 2000)
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')).entries, parsed.entries)
  if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o777, 0o600)
  const victim = path.join(f.root, 'victim-host.json'); await writeFile(victim, 'keep')
  const link = path.join(f.root, 'link-host.json'); await symlink(victim, link)
  await assert.rejects(writeHostErrorLogExport(link, JSON.stringify(parsed), 2000))
  assert.equal(await readFile(victim, 'utf8'), 'keep')
  assert.throws(() => parseHostErrorLog('{"schema":1,"entries":[],"dropped":0,"secret":"x"}'.replace('"entries":[]', `"entries":[${Array(129).fill('{}').join(',')}]`)))
})

test('pre-existing non-owner-only directory is tightened and transient write failures recover (#5436)', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t)
  await mkdir(f.directory, { mode: 0o755 })
  await chmod(f.directory, 0o755)
  const report = createHostErrorReporter({ ...f, enabled: true, now: () => 500 })
  report('window-state-save')
  assert.equal((await stat(f.directory)).mode & 0o777, 0o700)
  assert.equal((await stat(f.log)).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(await readFile(f.log, 'utf8')).entries.map(e => e.operation), ['window-state-save'])

  // A transient directory collision (file where the log dir belongs) must not
  // permanently silence later reports once the path becomes usable again.
  const blockedRoot = path.join(f.root, 'transient')
  const blockedDir = path.join(blockedRoot, 'log')
  await mkdir(blockedRoot, { mode: 0o700 })
  await writeFile(blockedDir, 'temporary obstruction')
  const retry = createHostErrorReporter({ ...f, directory: blockedDir, enabled: true, now: () => 900 })
  retry('startup')
  await rm(blockedDir, { force: true })
  await mkdir(blockedDir, { mode: 0o700 })
  retry('shutdown')
  const recovered = JSON.parse(await readFile(path.join(blockedDir, HOST_ERROR_LOG_FILENAME), 'utf8'))
  assert.deepEqual(recovered.entries.map(e => e.operation), ['startup', 'shutdown'])
  assert.deepEqual(f.calls.slice(-2).map(c => c[1]), [
    '[design-desktop] Desktop startup failed',
    '[design-desktop] Backend termination did not complete within the timeout',
  ])
})
