import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { mkdtemp, mkdir, readFile, writeFile, rm, rename, symlink, link, realpath, chmod } from 'node:fs/promises'
import { WorkspaceRoots, WORKSPACE_DIRECTORY, WORKSPACE_SELECTION, workspaceRootError } from '../src/workspace-roots.mjs'

async function fixture(t) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'workspace-selection-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const profile = path.join(base, 'profile'), first = path.join(base, 'first'), second = path.join(base, 'second')
  await Promise.all([profile, first, second].map(root => mkdir(root)))
  const prompts = [], opens = [], choices = [], selected = [], probes = []
  const dialog = {
    async showMessageBox(prompt) { prompts.push(prompt); return { response: choices.shift() ?? prompt.cancelId } },
    async showOpenDialog(prompt) { opens.push(prompt); const result = selected.shift(); return result ? { canceled: false, filePaths: [result] } : { canceled: true, filePaths: [] } },
  }
  const roots = new WorkspaceRoots({ profileRoot: profile, dialog, probe: async config => probes.push(config) })
  return { base, profile, first, second, prompts, opens, choices, selected, probes, roots, dialog }
}

test('first startup without a saved selection still asks; cancellation opens no database', async t => {
  const f = await fixture(t)
  assert.equal(await f.roots.startup(), undefined)
  assert.equal(f.prompts.length, 1)
  assert.equal(f.probes.length, 0)
  await assert.rejects(readFile(path.join(f.profile, WORKSPACE_SELECTION)), { code: 'ENOENT' })
  assert.deepEqual(f.prompts[0].buttons, ['选择本地目录…', '打开原默认工作区', '退出'])
})

test('startup retries a rejected SQLite root before publishing or saving the choice', async t => {
  const f = await fixture(t)
  const observations = []
  f.choices.push(0, 0, 0)
  f.selected.push(f.first, f.second)
  const openStores = async ({ workspaceDb }) => {
    observations.push(workspaceDb)
    assert.equal(f.roots.current, undefined)
    await assert.rejects(readFile(f.roots.selectionFile), { code: 'ENOENT' })
    if (workspaceDb.startsWith(f.first + path.sep)) throw Object.assign(new Error(), { code: 'WORKSPACE_FUTURE_SCHEMA' })
  }
  const root = await f.roots.startup({ openStores })
  assert.equal(root.rootPath, f.second)
  assert.equal(observations.length, 2)
  assert.deepEqual(f.prompts.map(prompt => prompt.type), ['question', 'error', 'question'])
  assert.equal(JSON.parse(await readFile(f.roots.selectionFile, 'utf8')).rootPath, f.second)
})

test('failed store-open on resume offers the picker and keeps the saved selection on cancellation', async t => {
  const f = await fixture(t)
  await f.roots.initialize()
  const selected = await f.roots.prepare(f.first)
  await f.roots.persist(selected)
  const before = await readFile(f.roots.selectionFile)
  f.choices.push(3)
  const root = await f.roots.startup({ openStores: async () => { throw new Error('SQLite open failed') } })
  assert.equal(root, undefined)
  assert.equal(f.roots.current, undefined)
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0].detail, /无法打开/)
  assert.deepEqual(await readFile(f.roots.selectionFile), before)
})

test('startup releases an opened candidate if its directory changes before adoption', async t => {
  const f = await fixture(t)
  f.choices.push(0, 0, 2)
  f.selected.push(f.first)
  let closed = 0
  const root = await f.roots.startup({ openStores: async () => {
    await rename(f.first, f.first + '-moved')
    await mkdir(f.first)
    return async () => { closed++ }
  } })
  assert.equal(root, undefined)
  assert.equal(closed, 1)
  assert.equal(f.roots.current, undefined)
  await assert.rejects(readFile(f.roots.selectionFile), { code: 'ENOENT' })
})

test('cancelled folder picker returns to startup choices, then explicit default preserves legacy data', async t => {
  const f = await fixture(t)
  await writeFile(path.join(f.profile, 'legacy-design.fd'), 'legacy unchanged')
  f.choices.push(0, 1)
  const root = await f.roots.startup()
  assert.equal(root.storagePath, f.profile)
  assert.equal(f.prompts.length, 2)
  assert.equal(f.probes.length, 1)
  assert.equal(await readFile(path.join(f.profile, 'legacy-design.fd'), 'utf8'), 'legacy unchanged')
  assert.equal(JSON.parse(await readFile(path.join(f.profile, WORKSPACE_SELECTION), 'utf8')).kind, 'default')
})

test('chosen local directory stages distinct SQLite/recovery/catalog paths and is never a Git requirement', async t => {
  const f = await fixture(t)
  await f.roots.startup({ isolated: true })
  f.selected.push(f.first)
  const result = await f.roots.stage()
  assert.deepEqual(Object.keys(result).sort(), ['displayName', 'isDefault', 'selectionId', 'status'])
  assert.equal(result.displayName, 'first'); assert.equal(result.isDefault, false)
  assert.equal(f.roots.status().isDefault, true)
  await assert.rejects(readFile(path.join(f.profile, WORKSPACE_SELECTION)), { code: 'ENOENT' })
  const root = await f.roots.take(result.selectionId)
  const storage = path.join(f.first, WORKSPACE_DIRECTORY)
  assert.deepEqual(f.roots.config(root), { recoveryDir: path.join(storage, 'recovery-v1'), catalogDb: path.join(storage, 'catalog-v1.sqlite3'), workspaceDb: path.join(storage, 'workspace-v1.sqlite3') })
  assert.equal(f.probes.length, 1)
  assert.match(f.opens[0].title, /无需 Git/)
  await f.roots.persist(root)
  assert.equal(JSON.parse(await readFile(path.join(f.profile, WORKSPACE_SELECTION), 'utf8')).rootPath, f.first)
  await assert.rejects(f.roots.take(result.selectionId), { code: 'WORKSPACE_ROOT_STALE' })
})

test('restart resumes the last workspace without prompting; a missing directory falls back to the picker', async t => {
  const f = await fixture(t)
  await f.roots.startup({ isolated: true })
  const selected = await f.roots.prepare(f.first); await f.roots.persist(selected)
  const next = new WorkspaceRoots({ profileRoot: f.profile, dialog: f.dialog, probe: async config => f.probes.push(config) })
  const resumed = await next.startup()
  assert.equal(resumed.storagePath, selected.storagePath)
  assert.equal(f.prompts.length, 0)
  assert.equal(f.probes.length, 1)
  // The saved directory disappearing must return to an explicit choice, not
  // silently open the default workspace.
  await rename(f.first, `${f.first}-gone`)
  const third = new WorkspaceRoots({ profileRoot: f.profile, dialog: f.dialog, probe: async config => f.probes.push(config) })
  assert.equal(await third.startup(), undefined)
  assert.equal(f.prompts.length, 1)
  assert.deepEqual(f.prompts[0].buttons, ['继续上次工作区', '选择本地目录…', '打开原默认工作区', '退出'])
  assert.equal(f.probes.length, 1)
})

test('choosing the legacy profile directly maps to original data rather than nested blank storage', async t => {
  const f = await fixture(t); await f.roots.startup({ isolated: true })
  f.selected.push(f.profile)
  const result = await f.roots.stage()
  assert.equal(result.isDefault, true)
  assert.equal((await f.roots.take(result.selectionId)).storagePath, f.profile)
  assert.equal(f.probes.length, 0)
})

test('arbitrary relative paths, files, unowned hidden directories, and database symlinks are rejected', async t => {
  const f = await fixture(t); await f.roots.startup({ isolated: true })
  await assert.rejects(f.roots.prepare('relative'))
  await writeFile(path.join(f.base, 'file'), 'file')
  await assert.rejects(f.roots.prepare(path.join(f.base, 'file')))
  await mkdir(path.join(f.second, WORKSPACE_DIRECTORY))
  await writeFile(path.join(f.second, WORKSPACE_DIRECTORY, 'keep.txt'), 'keep me')
  await assert.rejects(f.roots.prepare(f.second))
  assert.equal(await readFile(path.join(f.second, WORKSPACE_DIRECTORY, 'keep.txt'), 'utf8'), 'keep me')
  const first = await f.roots.prepare(f.first)
  const victim = path.join(f.base, 'victim'); await writeFile(victim, 'must not touch')
  await symlink(victim, path.join(first.storagePath, 'workspace-v1.sqlite3'))
  await assert.rejects(f.roots.verify(first))
  assert.equal(await readFile(victim, 'utf8'), 'must not touch')
})

test('database hardlinks, non-SQLite contents, WAL symlinks and recovery directory symlinks fail closed', async t => {
  const f = await fixture(t); await f.roots.startup({ isolated: true })
  const root = await f.roots.prepare(f.first), db = path.join(root.storagePath, 'workspace-v1.sqlite3')
  const victim = path.join(f.base, 'victim'); await writeFile(victim, 'SQLite format 3\0')
  await link(victim, db); await assert.rejects(f.roots.verify(root)); await rm(db)
  await writeFile(db, 'not SQLite'); await assert.rejects(f.roots.verify(root)); await rm(db)
  await symlink(victim, `${db}-wal`); await assert.rejects(f.roots.verify(root)); await rm(`${db}-wal`)
  await rm(path.join(root.storagePath, 'recovery-v1'), { recursive: true })
  await symlink(f.second, path.join(root.storagePath, 'recovery-v1'))
  await assert.rejects(f.roots.verify(root))
})

test('a torn database header is admitted only with a valid hot rollback journal', async t => {
  const f = await fixture(t); await f.roots.startup({ isolated: true })
  const root = await f.roots.prepare(f.first), db = path.join(root.storagePath, 'workspace-v1.sqlite3')
  await writeFile(db, Buffer.from([0xde, 0xad, 0xbe, 0xef, 0, 1, 2, 3]))
  await assert.rejects(f.roots.verify(root), { code: 'WORKSPACE_INVALID' })
  const journal = `${db}-journal`
  await writeFile(journal, Buffer.from([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7, 0, 0, 0, 0]))
  await f.roots.verify(root)
  await writeFile(journal, Buffer.from('not-a-hot-journal'))
  await assert.rejects(f.roots.verify(root), { code: 'WORKSPACE_INVALID' })
  await writeFile(journal, Buffer.from([0xd9, 0xd5, 0x05, 0xf9]))
  await assert.rejects(f.roots.verify(root), { code: 'WORKSPACE_INVALID' })
})

test('staged identity replacement and symlink retargeting cannot activate a different root', async t => {
  const f = await fixture(t); await f.roots.startup({ isolated: true })
  f.selected.push(f.first)
  const staged = await f.roots.stage()
  await rename(f.first, `${f.first}-old`); await mkdir(f.first)
  await assert.rejects(f.roots.take(staged.selectionId), { code: 'WORKSPACE_ROOT_STALE' })
  await rm(f.first, { recursive: true }); await symlink(`${f.first}-old`, f.first)
  await assert.rejects(f.roots.verify({ ...f.roots.current, rootPath: f.first }))
  await assert.rejects(readFile(path.join(f.profile, WORKSPACE_SELECTION)), { code: 'ENOENT' })
})

test('new selection/cancel invalidates earlier capability; expired capability cannot activate', async t => {
  const f = await fixture(t); await f.roots.startup({ isolated: true })
  f.selected.push(f.first); const old = await f.roots.stage()
  assert.deepEqual(await f.roots.stage(), { status: 'cancelled' })
  await assert.rejects(f.roots.take(old.selectionId), { code: 'WORKSPACE_ROOT_STALE' })
  f.selected.push(f.second); const next = await f.roots.stage()
  f.roots.pending.expires = Date.now() - 1
  await assert.rejects(f.roots.take(next.selectionId), { code: 'WORKSPACE_ROOT_STALE' })
})

test('open peer windows block both staging and activation without consuming a native folder choice', async t => {
  const f = await fixture(t); await f.roots.startup({ isolated: true })
  f.roots.canSwitch = () => false
  await assert.rejects(f.roots.stage(), { code: 'WORKSPACE_ROOT_PEERS' })
  assert.equal(f.opens.length, 0)
  await assert.rejects(f.roots.take('invalid'), { code: 'WORKSPACE_ROOT_PEERS' })
})

test('corrupt saved selection or missing prior directory requires explicit recovery choice', async t => {
  const f = await fixture(t)
  await writeFile(path.join(f.profile, WORKSPACE_SELECTION), '{bad json')
  f.choices.push(1)
  const root = await f.roots.startup()
  assert.equal(root.kind, 'default'); assert.match(f.prompts[0].detail, /无法读取/)
  const selected = await f.roots.prepare(f.first); await f.roots.persist(selected)
  await rename(f.first, `${f.first}-moved`)
  f.choices.push(0, 0, 2) // Last workspace fails; acknowledge; explicitly choose legacy.
  const next = await f.roots.startup()
  assert.equal(next.kind, 'default')
  assert.ok(f.prompts.some(prompt => prompt.title === '工作区未打开'))
})

test('SQLite probe failure leaves saved selection unchanged and does not return activation capability', async t => {
  const f = await fixture(t); const current = await f.roots.startup({ isolated: true }); await f.roots.persist(current)
  const before = await readFile(path.join(f.profile, WORKSPACE_SELECTION), 'utf8')
  f.roots.probe = async () => { throw Object.assign(new Error('Future schema'), { code: 'WORKSPACE_FUTURE_SCHEMA' }) }
  f.selected.push(f.first)
  await assert.rejects(f.roots.stage(), { code: 'WORKSPACE_FUTURE_SCHEMA' })
  assert.equal(f.roots.pending, undefined)
  assert.equal(await readFile(path.join(f.profile, WORKSPACE_SELECTION), 'utf8'), before)
})

test('selection preference symlinks and changed profile identity are never followed for writes', async t => {
  const f = await fixture(t); const current = await f.roots.startup({ isolated: true })
  const victim = path.join(f.base, 'victim'); await writeFile(victim, 'keep')
  await symlink(victim, path.join(f.profile, WORKSPACE_SELECTION))
  await assert.rejects(f.roots.persist(current)); assert.equal(await readFile(victim, 'utf8'), 'keep')
  await rm(path.join(f.profile, WORKSPACE_SELECTION))
  await rename(f.profile, `${f.profile}-old`); await mkdir(f.profile)
  await assert.rejects(f.roots.persist(current), { code: 'WORKSPACE_ROOT_STALE' })
})


test('read-only selected directory fails staging without granting a root or changing current selection', async t => {
  if (process.getuid?.() === 0) { t.skip('Filesystem permission negative control needs an unprivileged process'); return }
  const f = await fixture(t); const current = await f.roots.startup({ isolated: true }); await f.roots.persist(current)
  const before = await readFile(f.roots.selectionFile, 'utf8')
  // Directory mode bits do not enforce write protection on NTFS. Attempt a
  // real write to a read-only store during the candidate's startup probe.
  const windows = process.platform === 'win32'
  const target = windows ? f.roots.config(await f.roots.prepare(f.second)).workspaceDb : f.second
  if (windows) {
    await writeFile(target, 'SQLite format 3\0')
    f.roots.probe = ({ workspaceDb }) => writeFile(workspaceDb, 'unexpected write')
  }
  await chmod(target, windows ? 0o400 : 0o500)
  try {
    f.selected.push(f.second)
    await assert.rejects(f.roots.stage(), error => error.code === 'EACCES' || (windows && error.code === 'EPERM'))
    if (windows) assert.equal(await readFile(target, 'utf8'), 'SQLite format 3\0')
    assert.equal(f.roots.pending, undefined)
    assert.equal(await readFile(f.roots.selectionFile, 'utf8'), before)
  } finally { await chmod(target, windows ? 0o600 : 0o700) }
})

test('a timed-out default workspace retries the same verified root and retains the saved selection', async t => {
  const f = await fixture(t)
  await f.roots.startup({ isolated: true })
  await f.roots.persist(f.roots.current)
  const selection = path.join(f.profile, WORKSPACE_SELECTION)
  const original = await readFile(selection)
  const probes = []
  const roots = new WorkspaceRoots({ profileRoot: f.profile, dialog: f.dialog, probe: async config => {
    probes.push(config)
    if (probes.length === 1) throw Object.assign(new Error('private path'), { code: 'BACKEND_TIMEOUT' })
  } })
  f.choices.push(0)
  assert.equal((await roots.startup()).storagePath, f.profile)
  assert.equal(probes.length, 2)
  assert.deepEqual(probes[0], probes[1])
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0].message, /超时/)
  assert.doesNotMatch(f.prompts[0].message, /private path|权限/)
  assert.deepEqual(await readFile(selection), original)
})

test('slow startup offers cancellation while the cold probe is still running, without adopting its root', async t => {
  const f = await fixture(t)
  await f.roots.startup({ isolated: true })
  await f.roots.persist(f.roots.current)
  const selection = path.join(f.profile, WORKSPACE_SELECTION)
  const original = await readFile(selection)
  const started = Promise.withResolvers()
  const roots = new WorkspaceRoots({ profileRoot: f.profile, dialog: f.dialog, probe: async (config, signal) => {
    started.resolve(signal)
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  f.choices.push(1)
  const opening = roots.startup()
  const signal = await started.promise
  t.mock.timers.tick(14_999)
  assert.equal(f.prompts.length, 0)
  t.mock.timers.tick(1)
  assert.equal(await opening, undefined)
  assert.equal(signal.aborted, true)
  assert.equal(roots.current, undefined)
  assert.equal(f.prompts[0].buttons[1], '取消检查')
  assert.deepEqual(await readFile(selection), original)
})

test('permission, startup timeout and database errors have distinct content-free guidance', () => {
  const message = code => workspaceRootError({ code, message: 'sensitive text' }).message
  assert.match(message('EPERM'), /权限/)
  assert.match(message('BACKEND_TIMEOUT'), /超时/)
  assert.match(message('WORKSPACE_FUTURE_SCHEMA'), /版本检查/)
  assert.doesNotMatch(message('CATALOG_UNAVAILABLE'), /sensitive text/)
})

for (const choice of ['continue', 'cancel', 'dialog-error']) {
  test(`a store that opens during slow-start confirmation follows the final choice (${choice})`, async t => {
    const f = await fixture(t)
    await f.roots.startup({ isolated: true })
    await f.roots.persist(f.roots.current)
    const selection = await readFile(f.roots.selectionFile)
    const started = Promise.withResolvers(), opened = Promise.withResolvers()
    const prompted = Promise.withResolvers(), answer = Promise.withResolvers()
    const dialog = {
      ...f.dialog,
      async showMessageBox(prompt) {
        if (prompt.type !== 'info') return { response: prompt.cancelId }
        prompted.resolve()
        return answer.promise
      },
    }
    const roots = new WorkspaceRoots({ profileRoot: f.profile, dialog })
    let discarded = 0
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const opening = roots.startup({ openStores: async (_config, signal) => {
      started.resolve(signal)
      return opened.promise
    } })
    const signal = await started.promise
    t.mock.timers.tick(15_000)
    await prompted.promise
    opened.resolve(async () => { discarded++ })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(roots.current, undefined)
    if (choice === 'dialog-error') answer.reject(new Error('Dialog closed'))
    else answer.resolve({ response: choice === 'continue' ? 0 : 1 })
    assert.equal((await opening)?.storagePath, choice === 'continue' ? f.profile : undefined)
    assert.equal(signal.aborted, choice !== 'continue')
    assert.equal(discarded, choice === 'continue' ? 0 : 1)
    assert.deepEqual(await readFile(f.roots.selectionFile), selection)
  })
}

test('the default workspace display name follows the host-resolved interface locale (#4730)', async t => {
  const f = await fixture(t)
  const build = async (name, getLocale) => {
    const profile = path.join(f.base, name)
    await mkdir(profile)
    const roots = new WorkspaceRoots({ profileRoot: profile, dialog: f.dialog, probe: async () => {}, getLocale })
    await roots.startup({ isolated: true })
    return roots
  }
  const en = await build('profile-en', () => 'en')
  const zh = await build('profile-zh', () => 'zh-CN')
  const switched = await build('profile-switched', () => 'zh-CN')
  try {
    // The Settings badge renders this label; the host owns the locale, so the
    // default name resolves per status read instead of being fixed text.
    assert.equal(en.status().displayName, 'Original default workspace')
    assert.equal(zh.status().displayName, '原默认工作区')
    switched.getLocale = () => 'en'
    assert.equal(switched.status().displayName, 'Original default workspace')
  } finally {
    for (const roots of [en, zh, switched]) roots.current = undefined
  }
})

test('#7677 startup is required, interrupted empty creation recovers but stale markers never grant access',async t=>{
  const f=await fixture(t)
  await f.roots.initialize()
  assert.throws(()=>f.roots.status(),{code:'WORKSPACE_ROOT_UNAVAILABLE'})
  await assert.rejects(f.roots.stage(true),{code:'WORKSPACE_ROOT_UNAVAILABLE'})
  await assert.rejects(f.roots.attachPeer(f.first),{code:'WORKSPACE_ROOT_INVALID'})
  await mkdir(path.join(f.first,WORKSPACE_DIRECTORY))
  const prepared=await f.roots.prepare(f.first)
  await f.roots.persist(prepared)
  const valid=await f.roots.saved()
  for(const patch of [{rootPath:f.first+'\0x'},{storageIdentity:{}},{rootIdentity:{dev:'x',ino:'y',birth:'z'}}]) {
    await writeFile(path.join(f.profile,WORKSPACE_SELECTION),JSON.stringify({...valid,...patch}))
    await assert.rejects(f.roots.saved(),{code:'WORKSPACE_ROOT_INVALID'})
  }
  const marker=path.join(prepared.storagePath,'workspace-root-v1.json')
  await rm(marker)
  await assert.rejects(f.roots.prepare(f.first,valid),{code:'WORKSPACE_ROOT_INVALID'})
})

test('#7677 stale same-process lock releases without dropping protected UTF-8 and absolute-path checks',async t=>{
  const { diagnosticFileAdapter, writeDiagnosticExport }=await import('../src/diagnostic-file.mjs')
  const {first}=await fixture(t)
  const adapter=diagnosticFileAdapter(first)
  await writeFile(path.join(first,'.local-errors-v1.lock'),String(process.pid)+'\n',{mode:0o600})
  const raw=JSON.stringify({schema:1,dropped:0,records:[]})
  await adapter.write(raw)
  assert.deepEqual(JSON.parse(await adapter.read()),JSON.parse(raw))
  await writeFile(path.join(first,'local-errors-v1.json'),Buffer.from([0xff]))
  await assert.rejects(adapter.read(),/encoded data|UTF-8|utf-8/)
  await assert.rejects(writeDiagnosticExport('local.json',raw),/destination/)
})
