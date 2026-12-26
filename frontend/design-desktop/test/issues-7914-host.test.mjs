import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { listDialogDirectory, resolveInitialDialogLocation, resolveSaveTargetFilename } from '../src/linux-file-dialog.mjs'
import { ensureLinuxFdMimeRegistered } from '../src/linux-mime.mjs'
import { LOCAL_PEER_LIFECYCLE_CHANNEL } from '../src/local-peer-lifecycle.mjs'
import * as peerMerge from '../src/local-peer-merge.mjs'
import { terminateNativeProcessTree } from '../src/native-plugin-process.mjs'
import { createSpeechToTextHost, parseSpeechPolicyText } from '../src/speech-host.mjs'
import { probeUnixDomainSocket } from '../src/unix-domain-socket.mjs'

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'host-7914-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const documents = [1, 2].map(index => ({
  id: '10000000-0000-4000-8000-00000000000' + index, name: 'Doc ' + index,
  source: { path: path.resolve(index + '.fd'), readonly: true, hash: null },
}))
test('a failed or widened source binding cannot silently turn into an unbound or writable document', () => {
  for (const result of [null, { handle: 'wrong', readonly: false }]) {
    assert.throws(() => peerMerge.attachTransferredSourceDocuments(documents, () => result), { code: 'SOURCE_UNAVAILABLE' })
  }
})
test('peer merge stages source grants before committing and rolls back if installation fails', async () => {
  const sent = []
  const child = Object.assign(new EventEmitter(), {
    connected: true, exitCode: null, signalCode: null,
    send(message) {
      sent.push(message.type)
      if (message.type === 'merge-request') queueMicrotask(() => child.emit('message', {
        channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: message.requestId, ok: true, documents,
      }))
    },
  })
  for (const fail of [true, false]) {
    sent.length = 0
    const grants = new Map()
    const merged = await peerMerge.mergePeerSourceDocuments([child], {
      grants, portableSourceKey: () => 'key', releaseGrant: async handle => grants.delete(handle),
      grant(_path, _hash, _dir, _pending, _source, access) {
        if (fail && grants.size) return null
        const handle = 'handle-' + grants.size
        grants.set(handle, { ...access })
        return handle
      },
    })
    assert.deepEqual(sent, ['merge-request', fail ? 'merge-abort' : 'merge-commit'])
    assert.equal(merged.ok, !fail)
    assert.equal(grants.size, fail ? 0 : 2)
    if (!fail) {
      assert.ok(merged.documents.every(doc => doc.source.readonly === true && !('path' in doc.source)))
      assert.ok([...grants.values()].every(grant => grant.readonly === true && grant.accepted))
    }
  }
})
test('open starts at the parent of an existing file and listings omit linked entries', async t => {
  const root = await scratch(t)
  const dir = path.join(root, 'in')
  await mkdir(dir)
  const file = path.join(dir, 'design.fd')
  await writeFile(file, '')
  if (process.platform !== 'win32') await symlink(file, path.join(dir, 'link.fd'))
  const { initialDir } = resolveInitialDialogLocation({ mode: 'open', defaultPath: file })
  assert.equal(initialDir, dir)
  const listing = await listDialogDirectory(initialDir)
  assert.deepEqual(listing.entries.map(entry => entry.name), ['design.fd'])
})
test('save filenames reject control characters and device names before trimming', () => {
  for (const name of ['a\nb', 'ok\t', '\rt', 'a\x7fb', 'con', 'NUL.fd', 'lpt9.txt', 'COM2']) {
    assert.equal(resolveSaveTargetFilename(name, ['fd']), null)
  }
  assert.equal(resolveSaveTargetFilename('Community', ['fd']), 'Community.fd')
})
test('failed MIME refresh reports failure and retries even if a previous cache exists', async t => {
  const dir = await scratch(t)
  await mkdir(path.join(dir, 'mime'))
  const cache = path.join(dir, 'mime', 'mime.cache')
  await writeFile(cache, 'stale')
  await utimes(cache, 1000, 1000)
  const options = { platform: 'linux', env: { XDG_DATA_HOME: dir }, runUpdateMimeDatabase: async () => false }
  for (let i = 0; i < 2; i++) assert.equal((await ensureLinuxFdMimeRegistered(options)).registered, false)
})
test('speech rejects explicit malformed engines and oversized policies', async t => {
  for (const engine of [false, null, 42, '', '   ']) assert.equal(parseSpeechPolicyText(JSON.stringify({ enabled: true, engine })).code, 'SPEECH_POLICY_ENGINE')
  assert.equal(parseSpeechPolicyText('{"enabled":true}').engine, 'system-dictation')
  const policyPath = path.join(await scratch(t), 'policy.json')
  const host = createSpeechToTextHost({ policyPath })
  await writeFile(policyPath, ' '.repeat(8193))
  assert.equal((await host.status()).code, 'SPEECH_POLICY_TOO_LARGE')
  await writeFile(policyPath, '{"enabled":true,"engine":"web-speech"}')
  assert.equal((await host.status()).engine, 'web-speech')
})
test('a refused synchronous Linux socket operation is classified like an asynchronous one', async () => {
  const deny = () => { throw Object.assign(new Error(), { code: 'EACCES' }) }
  const refused = { available: false, code: 'EACCES' }
  assert.deepEqual(await probeUnixDomainSocket({ platform: 'linux', makeDirectory: deny }), refused)
  assert.deepEqual(await probeUnixDomainSocket({
    platform: 'linux', createServer: () => Object.assign(new EventEmitter(), { listen: deny, close: done => done() }),
  }), refused)
})
test('non-leader plugin cleanup falls back to the child and never targets pid 1', async t => {
  const signals = []
  t.mock.method(process, 'kill', pid => { signals.push(pid); throw Object.assign(new Error(), { code: 'ESRCH' }) })
  for (const pid of [1, 4321]) {
    await terminateNativeProcessTree({ pid, kill: signal => signals.push(signal) }, { platform: 'linux' })
  }
  assert.deepEqual(signals, [-4321, 'SIGKILL'])
})
