import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  HOST_ERROR_LOG_ENV,
  HOST_ERROR_LOG_FILENAME,
  HOST_ERROR_MAX_CONSOLE_LINE_CHARS,
  HOST_ERROR_MAX_MESSAGE_CHARS,
  createHostErrorReporter,
  hostErrorLogEnabled,
  normalizeHostError,
  redactHostErrorText,
  sanitizeHostErrorContext,
} from '../src/host-error-log.mjs'

function fakeConsole() {
  const calls = []
  return {
    calls,
    warn(...args) { calls.push({ level: 'warn', args }) },
    error(...args) { calls.push({ level: 'error', args }) },
  }
}

test('host error logging is off by default and emits one concise redacted console line', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'host-error-log-off-'))
  try {
    assert.equal(hostErrorLogEnabled({}), false)
    assert.equal(hostErrorLogEnabled({ [HOST_ERROR_LOG_ENV]: 'true' }), false)
    assert.equal(hostErrorLogEnabled({ [HOST_ERROR_LOG_ENV]: '0' }), false)
    assert.equal(hostErrorLogEnabled({ [HOST_ERROR_LOG_ENV]: '1' }), true)
    assert.equal(hostErrorLogEnabled(new Proxy({}, { get() { throw new Error('blocked') } })), false)

    const sink = fakeConsole()
    const reporter = createHostErrorReporter({
      enabled: false,
      directory: path.join(root, 'error-log'),
      sink,
      now: () => 1000,
    })
    const docId = '123e4567-e89b-12d3-a456-426614174000'
    const error = Object.assign(
      new Error(`Failed reading /Users/alice/private/${docId}.fd token=supersecret123 ${'x'.repeat(600)}`),
      { code: 'WORKSPACE_WRITE_FAILED' },
    )
    error.stack = `Error: raw stack ${'y'.repeat(500)}`
    reporter.warn('Could not save window preferences', error, {
      operation: 'window-state-save',
      documentId: docId,
      path: '/Users/alice/private/doc.fd',
    })

    assert.equal(sink.calls.length, 1)
    const call = sink.calls[0]
    assert.equal(call.level, 'warn')
    assert.equal(call.args.length, 1)
    assert.equal(typeof call.args[0], 'string')
    const line = call.args[0]
    assert.ok(line.startsWith('[design-desktop] warn: Could not save window preferences [WORKSPACE_WRITE_FAILED]'))
    assert.ok(line.length <= HOST_ERROR_MAX_CONSOLE_LINE_CHARS)
    assert.equal(line.includes('\n'), false)
    assert.equal(line.includes('supersecret123'), false)
    assert.equal(line.includes('/Users/alice'), false)
    assert.equal(line.includes(docId), false)
    assert.equal(line.includes('raw stack'), false)
    assert.equal(existsSync(path.join(root, 'error-log')), false)
    assert.deepEqual(await readdir(root), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('errors normalize into bounded structured code/message/cause with redaction and hostile getters', () => {
  const secret = `ghp_${'a'.repeat(30)}`
  const root = Object.assign(
    new Error(`open /home/alice/project/secret.fd failed Authorization: Bearer ${secret} token=hunter2 doc=123e4567-e89b-12d3-a456-426614174000`),
    { code: 'WORKSPACE_WRITE_FAILED' },
  )
  root.cause = Object.assign(new TypeError(`inner failure ${secret}`), { code: 'EACCES' })
  const normalized = normalizeHostError(root)
  assert.deepEqual(Object.keys(normalized), ['code', 'message', 'cause'])
  assert.equal(normalized.code, 'WORKSPACE_WRITE_FAILED')
  assert.ok(normalized.message.includes('open'))
  assert.equal(normalized.message.includes('alice'), false)
  assert.equal(normalized.message.includes(secret), false)
  assert.equal(normalized.message.includes('hunter2'), false)
  assert.equal(normalized.message.includes('123e4567'), false)
  assert.deepEqual(Object.keys(normalized.cause), ['code', 'message'])
  assert.equal(normalized.cause.code, 'EACCES')
  assert.equal(normalized.cause.message.includes(secret), false)

  assert.deepEqual(normalizeHostError(new Error('plain failure')), { code: 'ERROR', message: 'plain failure' })
  assert.deepEqual(normalizeHostError('boom'), { code: 'UNKNOWN_ERROR', message: 'boom' })
  assert.deepEqual(normalizeHostError(undefined), { code: 'UNKNOWN_ERROR', message: '' })
  assert.deepEqual(normalizeHostError({ code: 'BACKEND_TIMEOUT', message: 'slow' }), {
    code: 'BACKEND_TIMEOUT',
    message: 'slow',
  })
  assert.deepEqual(normalizeHostError({ code: 'BAD CODE WITH SPACES', message: 'x' }), {
    code: 'ERROR',
    message: 'x',
  })
  assert.deepEqual(normalizeHostError({ code: `ghp_${'c'.repeat(30)}`, message: 'x' }), {
    code: 'REDACTED',
    message: 'x',
  })

  const hostile = new Proxy({}, { get() { throw new Error('hostile getter') } })
  assert.doesNotThrow(() => normalizeHostError(hostile))
  assert.deepEqual(normalizeHostError(hostile), { code: 'ERROR', message: '' })

  const cyclic = Object.assign(new Error('loop'), { code: 'LOOP' })
  cyclic.cause = cyclic
  const cyclicNormalized = normalizeHostError(cyclic)
  assert.equal(cyclicNormalized.code, 'LOOP')
  assert.equal(cyclicNormalized.cause, undefined)

  const chained = new Error('root')
  chained.cause = Object.assign(new Error('first cause'), {
    cause: Object.assign(new Error('second cause'), { cause: new Error('third cause') }),
  })
  const chainedNormalized = normalizeHostError(chained)
  assert.equal(chainedNormalized.cause.message, 'first cause')
  assert.equal(chainedNormalized.cause.cause.message, 'second cause')
  assert.equal(chainedNormalized.cause.cause.cause, undefined)

  const long = normalizeHostError(new Error('z'.repeat(100_000)))
  assert.ok(long.message.length <= HOST_ERROR_MAX_MESSAGE_CHARS)
  assert.ok(long.message.endsWith('...'))

  assert.equal(redactHostErrorText('Authorization: Bearer abcdef123456'), 'Authorization: [redacted]')
  assert.equal(redactHostErrorText('FUTUREOX_DESIGN_BRIDGE_TOKEN=abc123'), 'FUTUREOX_DESIGN_BRIDGE_TOKEN=[redacted]')
  assert.equal(redactHostErrorText('https://user:pass@example.test/path'), 'https://[redacted]@example.test/path')
  assert.equal(redactHostErrorText(`-----BEGIN PRIVATE KEY-----\n${secret}\n-----END PRIVATE KEY-----`), '[redacted]')
  assert.equal(redactHostErrorText('data:image/png;base64,AAAA'), '[redacted]')
  assert.equal(redactHostErrorText('open /tmp/private/doc.fd'), 'open <path>')
})

test('context sanitization keeps only allowlisted bounded scalars', () => {
  assert.deepEqual(sanitizeHostErrorContext({
    operation: 'window-state-save',
    phase: 'shutdown',
    platform: 'darwin',
    attempt: 2,
    enabled: true,
    documentId: '123e4567-e89b-12d3-a456-426614174000',
    path: '/Users/alice/private/doc.fd',
    rawPayload: { text: 'secret' },
    token: 'secret',
  }), {
    operation: 'window-state-save',
    phase: 'shutdown',
    platform: 'darwin',
  })
  const longContext = sanitizeHostErrorContext({ scope: `failed at /Users/alice/doc.fd ${'z'.repeat(400)}` })
  assert.ok(longContext.scope.startsWith('failed at <path> '))
  assert.ok(longContext.scope.length <= 200)
  assert.ok(longContext.scope.endsWith('...'))
  assert.equal(sanitizeHostErrorContext(null), undefined)
  assert.equal(sanitizeHostErrorContext(['operation']), undefined)
  assert.equal(sanitizeHostErrorContext({ documentId: 'x' }), undefined)
  const throwing = new Proxy({}, { ownKeys() { throw new Error('blocked') } })
  assert.equal(sanitizeHostErrorContext(throwing), undefined)
})

test('identical repeated errors dedupe in console with bounded state and resume after the window', () => {
  const sink = fakeConsole()
  let time = 10_000
  const reporter = createHostErrorReporter({
    enabled: false,
    sink,
    now: () => time,
    dedupeWindowMs: 1000,
  })
  const error = Object.assign(new Error('disk full /tmp/a'), { code: 'ENOSPC' })
  reporter.warn('Could not save', error)
  reporter.warn('Could not save', error)
  reporter.warn('Could not save', error)
  assert.equal(sink.calls.length, 1)

  time += 1000
  reporter.warn('Could not save', error)
  assert.equal(sink.calls.length, 2)
  assert.ok(sink.calls[1].args[0].includes('[ENOSPC] (x3): disk full <path>'))

  reporter.warn('Could not save', Object.assign(new Error('disk full /tmp/a'), { code: 'EACCES' }))
  assert.equal(sink.calls.length, 3)

  for (let i = 0; i < 70; i += 1) {
    reporter.error('Bulk error', Object.assign(new Error(`variant-${i}`), { code: 'EIO' }))
  }
  const before = sink.calls.length
  reporter.warn('Could not save', error)
  assert.equal(sink.calls.length, before + 1, 'oldest dedupe entry is evicted once the bounded map is full')
})

test('opt-in log persists full redacted detail with owner-only modes and bounded entries/bytes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'host-error-log-on-'))
  try {
    const directory = path.join(root, 'error-log')
    const sink = fakeConsole()
    const time = 1_700_000_000_000
    const secret = `ghp_${'b'.repeat(30)}`
    const error = Object.assign(
      new Error(`open /Users/alice/Notes/secret.fd failed Authorization: Bearer ${secret} doc=123e4567-e89b-12d3-a456-426614174000`),
      { code: 'EACCES' },
    )
    error.stack = `Error: failed\n    at open (/Users/alice/app/src/main.mjs:10:2)\n    token=${secret}`
    const reporter = createHostErrorReporter({
      enabled: true,
      directory,
      scope: 'desktop-main',
      sink,
      now: () => time,
      dedupeWindowMs: 0,
    })
    reporter.error('Could not open design', error, {
      operation: 'open',
      phase: 'startup',
      documentId: '123e4567-e89b-12d3-a456-426614174000',
      path: '/Users/alice/Notes/secret.fd',
      token: 'abc',
    })

    const file = path.join(directory, HOST_ERROR_LOG_FILENAME)
    const raw = await readFile(file, 'utf8')
    const parsed = JSON.parse(raw)
    assert.equal(parsed.schema, 1)
    assert.equal(parsed.dropped, 0)
    assert.equal(parsed.entries.length, 1)
    const [entry] = parsed.entries
    assert.equal(entry.time, time)
    assert.equal(entry.severity, 'error')
    assert.equal(entry.scope, 'desktop-main')
    assert.equal(entry.summary, 'Could not open design')
    assert.equal(entry.code, 'EACCES')
    assert.ok(entry.message.includes('open'))
    assert.ok(entry.stack.includes('\n'))
    assert.ok(entry.stack.includes('<path>'))
    assert.deepEqual(entry.context, { operation: 'open', phase: 'startup' })
    for (const canary of [secret, 'alice', '123e4567', 'documentId', '/Users/', 'Notes']) {
      assert.equal(raw.includes(canary), false, `persisted log leaked ${canary}`)
    }
    if (process.platform !== 'win32') {
      assert.equal((await stat(directory)).mode & 0o777, 0o700)
      assert.equal((await stat(file)).mode & 0o777, 0o600)
    }
    assert.deepEqual(await readdir(directory), [HOST_ERROR_LOG_FILENAME])

    const cappedDirectory = path.join(root, 'capped')
    const capped = createHostErrorReporter({
      enabled: true,
      directory: cappedDirectory,
      sink: fakeConsole(),
      now: () => time,
      maxEntries: 3,
    })
    for (let i = 0; i < 5; i += 1) {
      capped.error('Bounded error', Object.assign(new Error(`failure ${i}`), { code: 'EIO' }))
    }
    const cappedParsed = JSON.parse(await readFile(path.join(cappedDirectory, HOST_ERROR_LOG_FILENAME), 'utf8'))
    assert.deepEqual(cappedParsed.entries.map(item => item.message), ['failure 2', 'failure 3', 'failure 4'])
    assert.equal(cappedParsed.dropped, 2)
    assert.deepEqual(await readdir(cappedDirectory), [HOST_ERROR_LOG_FILENAME])

    const byteDirectory = path.join(root, 'bytes')
    const tiny = createHostErrorReporter({
      enabled: true,
      directory: byteDirectory,
      sink: fakeConsole(),
      now: () => time,
      maxEntries: 100,
      maxBytes: 600,
    })
    tiny.error('Huge payload', Object.assign(new Error('x'.repeat(5000)), { code: 'EIO' }))
    const tinyRaw = await readFile(path.join(byteDirectory, HOST_ERROR_LOG_FILENAME), 'utf8')
    assert.ok(Buffer.byteLength(tinyRaw, 'utf8') <= 600)
    assert.deepEqual(JSON.parse(tinyRaw).entries, [])

    const envDirectory = path.join(root, 'env')
    const envSink = fakeConsole()
    const disabled = createHostErrorReporter({ env: {}, directory: envDirectory, sink: envSink })
    disabled.warn('Not persisted', new Error('x'))
    assert.equal(existsSync(envDirectory), false)
    const enabled = createHostErrorReporter({
      env: { [HOST_ERROR_LOG_ENV]: '1' },
      directory: envDirectory,
      sink: envSink,
      now: () => time,
      dedupeWindowMs: 0,
    })
    enabled.warn('Persisted', Object.assign(new Error('ok'), { code: 'EIO' }))
    assert.equal((JSON.parse(await readFile(path.join(envDirectory, HOST_ERROR_LOG_FILENAME), 'utf8'))).entries.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('log failures and corrupt files never break reporting', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'host-error-log-failure-'))
  try {
    const blocker = path.join(root, 'blocked')
    await writeFile(blocker, 'not a directory')
    const sink = fakeConsole()
    const reporter = createHostErrorReporter({
      enabled: true,
      directory: path.join(blocker, 'nested'),
      sink,
      now: () => 1,
      dedupeWindowMs: 0,
    })
    assert.doesNotThrow(() => reporter.error('Could not save', Object.assign(new Error('disk /tmp/file'), { code: 'ENOSPC' })))
    assert.equal(sink.calls.length, 1)
    assert.ok(sink.calls[0].args[0].includes('Could not save'))
    assert.doesNotThrow(() => reporter.error('Second failure', new Error('again')))
    assert.equal(sink.calls.length, 2)

    const throwingSink = { error() { throw new Error('sink down') }, warn() { throw new Error('sink down') } }
    assert.doesNotThrow(() => createHostErrorReporter({
      enabled: false,
      sink: throwingSink,
      dedupeWindowMs: 0,
    }).warn('Safe', new Error('x')))

    const directory = path.join(root, 'corrupt')
    await mkdir(directory)
    const file = path.join(directory, HOST_ERROR_LOG_FILENAME)
    await writeFile(file, '{not json')
    const recover = createHostErrorReporter({
      enabled: true,
      directory,
      sink: fakeConsole(),
      now: () => 5,
      dedupeWindowMs: 0,
      maxBytes: 500,
    })
    recover.warn('Recovered', Object.assign(new Error('ok'), { code: 'EIO' }))
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(parsed.entries.length, 1)
    assert.equal(parsed.entries[0].message, 'ok')

    await writeFile(file, 'x'.repeat(600))
    recover.warn('Oversized existing file resets', Object.assign(new Error('new'), { code: 'EIO' }))
    const reset = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(reset.entries.length, 1)
    assert.equal(reset.entries[0].message, 'new')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
