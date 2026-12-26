import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHostDiagnosticLog } from '../src/host-diagnostic-log.mjs'
import { appendDiagnosticSync } from '../src/diagnostic-file.mjs'

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'design-host-diagnostic-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = path.join(root, 'diagnostics')
  const file = path.join(directory, 'local-errors-v1.json')
  return { root, directory, file }
}

const row = (requestId, code = 'STORAGE_ERROR', component = 'workspace') => ({
  time: 1000, severity: 'error', component, code, requestId,
})
const snapshot = records => JSON.stringify({ schema: 1, dropped: 0, records })

test('renderer snapshot and direct host record merge without overwriting each other (#6135)', async t => {
  const f = await fixture(t)
  const log = createHostDiagnosticLog({ enabled: true, directory: f.directory, now: () => 1000 })
  assert.equal((await log.write(snapshot([row('diag-aaaaaaaaaaaaaaaa-1')]))).ok, true)
  log.record({ component: 'runtime', code: 'UNCAUGHT_ERROR', severity: 'error', message: 'secret /Users/alice/private.fd' }, { direct: true })
  await log.flush()
  const parsed = JSON.parse(await readFile(f.file, 'utf8'))
  assert.equal(parsed.records.length, 2)
  assert.equal(parsed.records[0].requestId, 'diag-aaaaaaaaaaaaaaaa-1')
  assert.match(parsed.records[1].requestId, /^diag-[a-f0-9]{16}-1$/)
  assert.notEqual(parsed.records[1].requestId, parsed.records[0].requestId)
  assert.equal(parsed.records[1].code, 'UNCAUGHT_ERROR')
  assert.equal(JSON.stringify(parsed).includes('secret'), false)
  assert.equal(JSON.stringify(parsed).includes('/Users/'), false)
})

test('two window writers sharing one profile merge every row under the cross-process lock (#6135)', async t => {
  const f = await fixture(t)
  const windowA = createHostDiagnosticLog({ enabled: true, directory: f.directory, session: 'aaaaaaaaaaaaaaaa', now: () => 1000 })
  const windowB = createHostDiagnosticLog({ enabled: true, directory: f.directory, session: 'bbbbbbbbbbbbbbbb', now: () => 1000 })
  const idA = 'diag-aaaaaaaaaaaaaaaa-11'
  const idB = 'diag-bbbbbbbbbbbbbbbb-22'
  const [a, b] = await Promise.all([
    windowA.write(snapshot([row(idA)])),
    windowB.write(snapshot([row(idB)])),
  ])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  await Promise.all([windowA.flush(), windowB.flush()])
  const parsed = JSON.parse(await readFile(f.file, 'utf8'))
  assert.deepEqual(parsed.records.map(entry => entry.requestId).sort(), [idA, idB])
  assert.deepEqual(await readdir(f.directory), ['local-errors-v1.json'])
})

test('fatal crash sync append persists before any promise can run and stays bounded (#6135)', async t => {
  const f = await fixture(t)
  const log = createHostDiagnosticLog({ enabled: true, directory: f.directory, session: 'cccccccccccccccc', now: () => 1000 })
  await log.write(snapshot([row('diag-9999999999999999-1')]))
  assert.equal(log.recordFatalSync({ component: 'runtime', code: 'UNCAUGHT_ERROR', severity: 'error', message: '/Volumes/private/secret.fd token=1' }), true)
  const parsed = JSON.parse(readFileSync(f.file, 'utf8'))
  assert.deepEqual(parsed.records.map(entry => entry.code), ['STORAGE_ERROR', 'UNCAUGHT_ERROR'])
  assert.equal(JSON.stringify(parsed).includes('secret'), false)
  assert.equal(JSON.stringify(parsed).includes('token'), false)
  if (process.platform !== 'win32') {
    assert.equal((await stat(f.file)).mode & 0o777, 0o600)
    assert.equal((await stat(f.directory)).mode & 0o777, 0o700)
  }
  assert.equal(appendDiagnosticSync(f.directory, { component: 'runtime', code: 'TIMEOUT', severity: 'error' }).records.length, 3)
})

test('explicit clear empty snapshot resets the persisted log; disabled hosts create nothing (#6135)', async t => {
  const f = await fixture(t)
  const log = createHostDiagnosticLog({ enabled: true, directory: f.directory, session: 'dddddddddddddddd' })
  await log.write(snapshot([row('diag-dddddddddddddddd-1')]))
  await log.write(snapshot([]))
  const parsed = JSON.parse(await readFile(f.file, 'utf8'))
  assert.equal(parsed.records.length, 0)
  assert.equal(parsed.dropped, 0)
  const offDir = path.join(f.root, 'off')
  const off = createHostDiagnosticLog({ enabled: false, directory: offDir })
  const reply = await off.write(snapshot([row('diag-eeeeeeeeeeeeeeee-1')]))
  assert.deepEqual(reply, { ok: false, error: { code: 'PERMISSION_DENIED' } })
  assert.equal(off.recordFatalSync({ component: 'runtime', code: 'UNCAUGHT_ERROR' }), false)
  await assert.rejects(stat(offDir), { code: 'ENOENT' })
})

test('invalid directories stay inactive and sustained failures are sampled at fixed intervals', async t => {
  const { directory } = await fixture(t)
  assert.equal(createHostDiagnosticLog({ directory: directory + '\0bad', enabled: true }).active, false)
  let time = 1000
  const seen = []
  const log = createHostDiagnosticLog({ enabled: true, directory, now: () => time,
    dedupeWindowMs: 1000, canPush: () => true, push: row => seen.push(row.time) })
  for (let i = 0; i <= 10; i++, time += 600) {
    log.record({ component: 'runtime', code: 'UNCAUGHT_ERROR', severity: 'error' })
  }
  assert.deepEqual(seen, [1000, 2200, 3400, 4600, 5800, 7000])
})

test('fatal append during an async diagnostic update preserves the lock and both records', async t => {
  const { diagnosticFileAdapter } = await import('../src/diagnostic-file.mjs')
  const f = await fixture(t)
  const adapter = diagnosticFileAdapter(f.directory)
  const lockPath = path.join(f.directory, '.local-errors-v1.lock')
  await adapter.update(async () => {
    const before = await stat(lockPath)
    appendDiagnosticSync(f.directory, row('diag-aaaaaaaaaaaaaaaa-1', 'TIMEOUT'))
    assert.equal((await stat(lockPath)).ino, before.ino)
    return JSON.parse(snapshot([row('diag-bbbbbbbbbbbbbbbb-2')]))
  })
  assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).records.map(item => item.code).sort(), ['STORAGE_ERROR', 'TIMEOUT'])
  assert.deepEqual(await readdir(f.directory), ['local-errors-v1.json'])
})

test('an interrupted update leaves a bounded sanitized journal for the next process', async t => {
  const { spawnSync } = await import('node:child_process')
  const { diagnosticFileAdapter } = await import('../src/diagnostic-file.mjs')
  const f = await fixture(t)
  const source = new URL('../src/diagnostic-file.mjs', import.meta.url).href
  const script = [
    'const { diagnosticFileAdapter, appendDiagnosticSync } = await import(process.argv[1])',
    'await diagnosticFileAdapter(process.argv[2]).update(() => {',
    '  appendDiagnosticSync(process.argv[2], { component: "runtime", code: "TIMEOUT", severity: "error", message: "discard me" })',
    '  process.exit(73)',
    '})',
  ].join('\n')
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, source, f.directory], { timeout: 10000 })
  assert.equal(result.status, 73)
  const adapter = diagnosticFileAdapter(f.directory)
  const raw = await adapter.read()
  assert.ok(!raw.includes('discard me'))
  assert.equal(JSON.parse(raw).records[0].code, 'TIMEOUT')
  const { utimes } = await import('node:fs/promises')
  await utimes(path.join(f.directory, '.local-errors-v1.lock'), new Date(0), new Date(0))
  await adapter.update(current => current)
  assert.deepEqual(await readdir(f.directory), ['local-errors-v1.json'])
  assert.equal(JSON.parse(await adapter.read()).records.length, 1)
})
