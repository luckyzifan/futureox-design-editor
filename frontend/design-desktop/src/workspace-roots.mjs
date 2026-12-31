import path from 'node:path'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { renameWithRetry } from './atomic-replace.mjs'
import { desktopText } from './native-locale.mjs'
import { createHostMessageBox } from './dialog-box.mjs'

export const WORKSPACE_DIRECTORY = '.futureox-workspace'
export const WORKSPACE_SELECTION = 'workspace-selection-v1.json'
const MARKER = 'workspace-root-v1.json'
const MAX_SELECTION_BYTES = 16 * 1024
const failure = (code = 'WORKSPACE_ROOT_INVALID') => Object.assign(new Error(code), { code })
const identity = stat => ({ dev: String(stat.dev), ino: String(stat.ino), birth: String(stat.birthtimeNs) })
const validIdentity = value => value && typeof value === 'object' && !Array.isArray(value) &&
  ['dev','ino','birth'].every(key => Object.hasOwn(value,key) && typeof value[key] === 'string' && /^-?[0-9]{1,32}$/.test(value[key]))
const sameIdentity = (left, right) => ['dev', 'ino', 'birth'].every(key => left?.[key] === right?.[key])
const textFor = locale => desktopText[locale] ?? desktopText['zh-CN']
const publicRoot = (root, locale = 'zh-CN') => ({ displayName: root.kind === 'default' ? textFor(locale).workspaceDefaultName : path.basename(root.rootPath), isDefault: root.kind === 'default' })
// Opaque, stable workspace scope for renderer-side local metadata. It is a
// hash of the canonical storage directory, never a renderer-visible path.
const workspaceScopeId = root => createHash('sha256').update(root.storagePath).digest('hex')

async function verifyMarker(storagePath) {
  const marker = await smallJson(path.join(storagePath, MARKER),true)
  if (marker?.version !== 1 || marker.application !== 'futureox-workspace' ||
      typeof marker.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(marker.id)) throw failure()
}

async function directory(filename) {
  const stat = await lstat(filename, { bigint: true })
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(filename) !== filename) throw failure()
  return identity(stat)
}
async function regularFile(filename, optional = true) {
  try {
    const stat = await lstat(filename)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw failure()
    return stat
  } catch (error) { if (optional && error.code === 'ENOENT') return undefined; throw error }
}
const ROLLBACK_JOURNAL_MAGIC = Buffer.from([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7])
async function hasHotRollbackJournal(filename) {
  const journal = `${filename}-journal`
  const stat = await regularFile(journal)
  if (!stat || stat.size < ROLLBACK_JOURNAL_MAGIC.length) return false
  const fd = await open(journal, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const header = Buffer.alloc(ROLLBACK_JOURNAL_MAGIC.length)
    const { bytesRead } = await fd.read(header, 0, header.length, 0)
    return bytesRead === header.length && header.equals(ROLLBACK_JOURNAL_MAGIC)
  } finally { await fd.close() }
}
async function smallJson(filename, optional = false) {
  const stat = await regularFile(filename, optional)
  if (!stat) return undefined
  if (stat.size > MAX_SELECTION_BYTES) throw failure()
  const fd = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const pinned = await fd.stat()
    if (pinned.dev !== stat.dev || pinned.ino !== stat.ino || pinned.size > MAX_SELECTION_BYTES) throw failure()
    const bytes = Buffer.alloc(MAX_SELECTION_BYTES + 1)
    const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0)
    if (bytesRead > MAX_SELECTION_BYTES) throw failure()
    return JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'))
  } finally { await fd.close() }
}
async function atomicJson(filename, value) {
  await regularFile(filename)
  const temporary = `${filename}.${randomUUID()}.tmp`
  let fd
  try {
    fd = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
    await fd.writeFile(`${JSON.stringify(value)}\n`); await fd.sync(); await fd.close(); fd = undefined
    await regularFile(filename)
    await renameWithRetry(temporary, filename)
  } finally { await fd?.close(); await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}

const KNOWN_WORKSPACE_ROOT_CODES = new Set([
  'BACKEND_TIMEOUT',
  'WORKSPACE_PROBE_CANCELLED',
  'EACCES', 'EPERM', 'EROFS',
  'WORKSPACE_CORRUPT', 'CATALOG_CORRUPT', 'WORKSPACE_UNAVAILABLE', 'CATALOG_UNAVAILABLE',
  'WORKSPACE_FUTURE_SCHEMA', 'WORKSPACE_MIGRATION', 'WORKSPACE_INVALID',
  'WORKSPACE_ROOT_PEERS', 'WORKSPACE_ROOT_STALE', 'WORKSPACE_ROOT_RESTART',
  'WORKSPACE_ROOT_UNAVAILABLE', 'WORKSPACE_ROOT_BUSY', 'WORKSPACE_ROOT_INVALID',
])

export function workspaceRootError(error, locale = 'zh-CN') {
  const rawCode = typeof error?.code === 'string' ? error.code : 'WORKSPACE_ROOT_INVALID'
  const code = KNOWN_WORKSPACE_ROOT_CODES.has(rawCode) ? rawCode : 'WORKSPACE_ROOT_INVALID'
  const t = textFor(locale)
  if (code === 'BACKEND_TIMEOUT') return { status: 'error', code, message: t.workspaceErrorTimeout }
  if (code === 'WORKSPACE_PROBE_CANCELLED') return { status: 'error', code, message: t.workspaceErrorCancelled }
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return { status: 'error', code, message: t.workspaceErrorPermissions }
  if (['WORKSPACE_CORRUPT', 'CATALOG_CORRUPT', 'WORKSPACE_UNAVAILABLE', 'CATALOG_UNAVAILABLE',
    'WORKSPACE_FUTURE_SCHEMA', 'WORKSPACE_MIGRATION', 'WORKSPACE_INVALID'].includes(code))
    return { status: 'error', code, message: t.workspaceErrorDatabase }
  return { status: 'error', code, message: code === 'WORKSPACE_ROOT_PEERS'
    ? t.workspaceErrorPeers
    : code === 'WORKSPACE_ROOT_STALE' ? t.workspaceErrorStale
      : code === 'WORKSPACE_ROOT_RESTART' ? t.workspaceErrorRestart
        : t.workspaceErrorInvalid }
}

/** Only the main process constructs roots. Renderer input is an opaque, expiring selection ID. */
export class WorkspaceRoots {
  constructor({ profileRoot, primaryProfileRoot = profileRoot, dialog, messageBox, getWindow = () => undefined, probe = async () => {}, canSwitch = () => true, getLocale, locale }) {
    this.profileRoot = profileRoot
    this.primaryProfileRoot = primaryProfileRoot
    this.dialog = dialog
    this.messageBox = typeof messageBox === 'function' ? messageBox : createHostMessageBox({ dialog })
    this.getWindow = getWindow
    this.probe = probe
    this.canSwitch = canSwitch
    this.getLocale = getLocale ?? locale ?? (() => 'zh-CN')
    this.pending = undefined
    this.current = undefined
  }
  #locale() { return this.getLocale?.() ?? 'zh-CN' }
  #text() { return textFor(this.#locale()) }
  async initialize() {
    await mkdir(this.profileRoot, { recursive: true, mode: 0o700 })
    this.profileRoot = await realpath(this.profileRoot)
    this.profileIdentity = await directory(this.profileRoot)
    this.selectionFile = path.join(this.profileRoot, WORKSPACE_SELECTION)
  }
  async verifyProfile() {
    if (!sameIdentity(this.profileIdentity, await directory(this.profileRoot))) throw failure('WORKSPACE_ROOT_STALE')
  }
  async prepare(selected, expected, { resumeExisting = false } = {}) {
    const kind = selected === undefined ? 'default' : 'directory'
    if (selected !== undefined && (typeof selected !== 'string' || !path.isAbsolute(selected) || selected.includes('\0'))) throw failure()
    const rootPath = selected === undefined ? this.profileRoot : await realpath(selected)
    // Choosing the original profile itself must reopen legacy data, never nest a new empty database.
    const actualKind = rootPath === this.profileRoot ? 'default' : kind
    const rootIdentity = await directory(rootPath)
    if (actualKind !== 'default') {
      for (let dir = rootPath; ; dir = path.dirname(dir)) {
        if (path.basename(dir) === WORKSPACE_DIRECTORY) throw failure()
        if (path.dirname(dir) === dir) break
      }
      if (await regularFile(path.join(rootPath, MARKER))) throw failure()
    }
    if (expected && (expected.rootPath !== rootPath || !sameIdentity(expected.rootIdentity, rootIdentity))) throw failure('WORKSPACE_ROOT_STALE')
    const storagePath = actualKind === 'default' ? rootPath : path.join(rootPath, WORKSPACE_DIRECTORY)
    if (actualKind !== 'default') {
      if (!expected) {
        try { await mkdir(storagePath, { mode: 0o700 }) }
        catch (error) { if (error.code !== 'EEXIST') throw error }
      }
      await directory(storagePath)
      // The picker may retry an interrupted first creation, but a missing
      // marker never authorizes adopting an existing data directory.
      if (!expected && !(await readdir(storagePath)).length) {
        const markerPath = path.join(storagePath, MARKER)
        const fd = await open(markerPath, 'wx', 0o600).catch(error => {
          if (error.code !== 'EEXIST') throw error
        })
        if (fd) {
          try { await fd.writeFile(JSON.stringify({ version: 1, application: 'futureox-workspace', id: randomUUID() })); await fd.sync() }
          finally { await fd.close() }
        }
      }
      await verifyMarker(storagePath)
    }
    const storageIdentity = await directory(storagePath)
    if (expected?.storageIdentity && !sameIdentity(expected.storageIdentity, storageIdentity)) throw failure('WORKSPACE_ROOT_STALE')
    const root = { kind: actualKind, rootPath, storagePath, rootIdentity, storageIdentity }
    await this.verify(root)
    // Probe only our new random file; never truncate or replace an existing user file.
    const writable = path.join(storagePath, `.workspace-write-check-${randomUUID()}`)
    try {
      const fd = await open(writable, 'wx', 0o600)
      try { await fd.writeFile('workspace write check'); await fd.sync() }
      finally { await fd.close(); await unlink(writable) }
    } catch (error) {
      // Resume a previously verified database through the sidecar's SQLite
      // recovery probe. Selecting a different root still requires a write.
      if (!resumeExisting || error.code !== 'ENOSPC' || !(await regularFile(this.config(root).workspaceDb))?.size) throw error
    }
    await mkdir(path.join(storagePath, 'recovery-v1'), { recursive: true, mode: 0o700 })
    await directory(path.join(storagePath, 'recovery-v1'))
    await this.verify(root)
    return root
  }
  async attachPeer(storagePath) {
    if (typeof storagePath !== 'string' || !path.isAbsolute(storagePath) || storagePath.includes('\0')) throw failure()
    const resolvedStorage = await realpath(storagePath)
    const storageIdentity = await directory(resolvedStorage)
    // Only the host's original profile predates markers. Never accept a
    // markerless arbitrary folder as another local window's storage.
    let isPrimaryDefault = false
    if (path.basename(resolvedStorage) === WORKSPACE_DIRECTORY) {
      await verifyMarker(resolvedStorage)
    } else {
      if (resolvedStorage !== await realpath(this.primaryProfileRoot)) throw failure()
      isPrimaryDefault = true
    }
    const rootPath = isPrimaryDefault ? resolvedStorage : path.dirname(resolvedStorage)
    const rootIdentity = await directory(rootPath)
    const root = { kind: isPrimaryDefault ? 'default' : 'peer', rootPath, storagePath: resolvedStorage, rootIdentity, storageIdentity }
    await this.verify(root)
    this.pending = undefined
    this.current = root
    return root
  }
  async verify(root) {
    if (!sameIdentity(root.rootIdentity, await directory(root.rootPath)) || !sameIdentity(root.storageIdentity, await directory(root.storagePath))) throw failure('WORKSPACE_ROOT_STALE')
    for (const basename of ['workspace-v1.sqlite3', 'catalog-v1.sqlite3']) {
      const filename = path.join(root.storagePath, basename)
      const stat = await regularFile(filename)
      if (stat) {
        const fd = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
        let validHeader = false
        try {
          const header = Buffer.alloc(16)
          const { bytesRead } = await fd.read(header, 0, 16, 0)
          validHeader = bytesRead === 16 && header.toString('utf8') === 'SQLite format 3\0'
        } finally { await fd.close() }
        // A torn main-database first page is recoverable when SQLite has a
        // valid hot rollback journal and will restore it on writable open.
        if (!validHeader && !(await hasHotRollbackJournal(filename))) throw failure('WORKSPACE_INVALID')
      }
      for (const suffix of ['-wal', '-shm', '-journal']) await regularFile(`${filename}${suffix}`)
    }
    try { await directory(path.join(root.storagePath, 'recovery-v1')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    return root
  }
  config(root) {
    return { recoveryDir: path.join(root.storagePath, 'recovery-v1'), catalogDb: path.join(root.storagePath, 'catalog-v1.sqlite3'), workspaceDb: path.join(root.storagePath, 'workspace-v1.sqlite3') }
  }
  async saved() {
    const saved = await smallJson(this.selectionFile, true)
    if (!saved) return undefined
    if (saved.version !== 1 || !['default', 'directory'].includes(saved.kind)) throw failure()
    if (saved.kind === 'directory' && (typeof saved.rootPath !== 'string' || !path.isAbsolute(saved.rootPath) || saved.rootPath.includes('\0') ||
        !validIdentity(saved.rootIdentity) || !validIdentity(saved.storageIdentity))) throw failure()
    return saved
  }
  async persist(root) {
    await this.verifyProfile(); await this.verify(root)
    await atomicJson(this.selectionFile, { version: 1, kind: root.kind, ...(root.kind === 'directory' ? { rootPath: root.rootPath, rootIdentity: root.rootIdentity, storageIdentity: root.storageIdentity } : {}) })
  }
  async chooseDirectory() {
    const t = this.#text()
    const options = { title: t.workspaceChooseDirTitle, properties: ['openDirectory', 'createDirectory'], buttonLabel: t.workspaceUseThis }
    const window = this.getWindow()
    const selection = await (window ? this.dialog.showOpenDialog(window, options) : this.dialog.showOpenDialog(options))
    return selection.canceled || selection.filePaths.length !== 1 ? undefined : selection.filePaths[0]
  }
  async probeStartup(root, openStores = (config, signal) => this.probe(config, signal)) {
    for (;;) {
      // A retry is a new admission, including the saved directory identity.
      await this.verify(root)
      const controller = new AbortController()
      let discard
      const result = Promise.resolve().then(() => openStores(this.config(root), controller.signal))
        .then(release => { discard = release; return null }, error => error ?? failure())
      let timer, outcome
      try {
        const slow = Symbol('slow')
        outcome = await Promise.race([result, new Promise(resolve => {
          timer = setTimeout(() => resolve(slow), 15_000)
        })])
        if (outcome === slow) {
          // On macOS a parentless native dialog must be dismissed by the
          // user. Keep its text valid even if verification finishes meanwhile.
          const t = this.#text()
          const choice = await this.messageBox(undefined, {
            type: 'info', title: t.workspaceOpeningTitle,
            message: t.workspaceSlowMessage,
            detail: t.workspaceSlowDetail,
            buttons: [t.workspaceContinueButton, t.workspaceCancelCheck], defaultId: 0, cancelId: 1, noLink: true,
          })
          if (choice.response !== 0) controller.abort()
          outcome = await result
          if (controller.signal.aborted && outcome?.code !== 'WORKSPACE_ROOT_BUSY') throw failure('WORKSPACE_PROBE_CANCELLED')
        }
      } finally {
        clearTimeout(timer)
        if (typeof outcome === 'symbol') { controller.abort(); await result }
        // The store may have finished opening while the slow-start dialog
        // waited for a choice. A cancelled or failed dialog cannot adopt it.
        if (controller.signal.aborted && typeof discard === 'function') await discard()
      }
      if (outcome === null) return discard
      if (outcome?.code !== 'BACKEND_TIMEOUT') throw outcome
      const t = this.#text()
      const retry = await this.messageBox(undefined, {
        type: 'warning', title: t.workspaceTimeoutTitle, message: workspaceRootError(outcome, this.#locale()).message,
        buttons: [t.workspaceRetry, t.workspaceBackToChoose], defaultId: 0, cancelId: 1, noLink: true,
      })
      if (retry.response !== 0) throw outcome
    }
  }
  async startup({ isolated = false, openStores } = {}) {
    await this.initialize()
    if (isolated) { this.current = await this.prepare(); return this.current }
    // The host may keep the verified sidecar for this session. Release it if
    // the directory changes during the open or the selection cannot be saved.
    const accept = async (root, remember) => {
      const discard = await this.probeStartup(root, openStores)
      try {
        await this.verify(root)
        if (remember) await this.persist(root)
      } catch (error) {
        if (typeof discard === 'function') await discard()
        throw error
      }
      this.current = root
      return root
    }
    let previous, warning = ''
    try { previous = await this.saved() } catch { warning = this.#text().workspaceUnreadableWarning }
    // A readable saved selection resumes directly instead of asking on every
    // launch. The picker still covers first run, unreadable records and failed
    // resumes (missing directory, stale identity or store-open failure); switching later keeps the
    // existing staged workspace command.
    if (!warning && previous) {
      try {
        const selected = previous.kind === 'directory' ? previous.rootPath : undefined
        const resumed = await this.prepare(selected, previous.kind === 'directory' ? previous : undefined, { resumeExisting: true })
        return await accept(resumed, false)
      } catch (error) { warning = workspaceRootError(error, this.#locale()).message }
    }
    while (true) {
      const t = this.#text()
      const hasPrevious = previous?.kind === 'directory'
      const choices = [...(hasPrevious ? ['resume'] : []), 'choose', 'default', 'quit']
      const buttons = choices.map(id => id === 'resume' ? t.workspaceResumePrevious : id === 'choose' ? t.workspaceChooseLocalDir : id === 'default' ? t.workspaceOpenDefault : t.quit)
      const answer = await this.messageBox(undefined, {
        type: 'question', title: t.workspaceStartupTitle, message: t.workspaceStartupMessage,
        detail: warning || (hasPrevious ? t.workspaceStartupPreviousDetail(previous.rootPath, WORKSPACE_DIRECTORY) : t.workspaceStartupFreshDetail(WORKSPACE_DIRECTORY)),
        buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true,
      })
      const choice = choices[answer.response]
      if (!choice || choice === 'quit') return undefined
      try {
        let root
        if (choice === 'resume') root = await this.prepare(previous.rootPath, previous, { resumeExisting: true })
        else if (choice === 'default') root = await this.prepare()
        else {
          const selected = await this.chooseDirectory()
          if (selected === undefined) continue
          root = await this.prepare(selected)
        }
        return await accept(root, true)
      } catch (error) {
        warning = workspaceRootError(error, this.#locale()).message
        if (!['BACKEND_TIMEOUT', 'WORKSPACE_PROBE_CANCELLED'].includes(error?.code)) {
          const t = this.#text()
          await this.messageBox(undefined, { type: 'error', title: t.workspaceNotOpenedTitle, message: warning, buttons: [t.workspaceChooseAgain], noLink: true })
        }
      }
    }
  }
  status() {
    if (!this.current) throw failure('WORKSPACE_ROOT_UNAVAILABLE')
    return { status: 'ok', ...publicRoot(this.current, this.#locale()), canSwitch: this.canSwitch(), workspaceId: workspaceScopeId(this.current) }
  }
  async stage(useDefault = false) {
    if (typeof useDefault !== 'boolean') throw failure('WORKSPACE_ROOT_INVALID')
    if (!this.current) throw failure('WORKSPACE_ROOT_UNAVAILABLE')
    this.pending = undefined
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    const selected = useDefault ? undefined : await this.chooseDirectory()
    if (!useDefault && selected === undefined) return { status: 'cancelled' }
    if (!this.current) throw failure('WORKSPACE_ROOT_UNAVAILABLE')
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    const root = await this.prepare(selected)
    if (!this.current) throw failure('WORKSPACE_ROOT_UNAVAILABLE')
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    // A user-initiated switch still proves the candidate stores open in a
    // short-lived candidate backend before the current root is abandoned and
    // the app relaunches. Startup instead retains its verified backend.
    let discard
    try {
      if (root.storagePath !== this.current.storagePath) {
        discard = await this.probe(this.config(root))
      }
    } finally {
      if (typeof discard === 'function') await discard()
    }
    if (!this.current) throw failure('WORKSPACE_ROOT_UNAVAILABLE')
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    await this.verify(root)
    if (!this.current) throw failure('WORKSPACE_ROOT_UNAVAILABLE')
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    const selectionId = randomUUID()
    this.pending = { selectionId, root, expires: Date.now() + 10 * 60_000 }
    return { status: 'ok', selectionId, ...publicRoot(root, this.#locale()) }
  }
  async take(selectionId) {
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    const pending = this.pending
    if (!pending) throw failure('WORKSPACE_ROOT_STALE')
    if (Date.now() > pending.expires) {
      this.pending = undefined
      throw failure('WORKSPACE_ROOT_STALE')
    }
    if (typeof selectionId !== 'string' || selectionId !== pending.selectionId) throw failure('WORKSPACE_ROOT_STALE')
    this.pending = undefined
    await this.verify(pending.root)
    return pending.root
  }
}
