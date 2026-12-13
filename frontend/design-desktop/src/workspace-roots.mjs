import path from 'node:path'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { renameWithRetry } from './atomic-replace.mjs'

export const WORKSPACE_DIRECTORY = '.futureox-workspace'
export const WORKSPACE_SELECTION = 'workspace-selection-v1.json'
const MARKER = 'workspace-root-v1.json'
const MAX_SELECTION_BYTES = 16 * 1024
const failure = (code = 'WORKSPACE_ROOT_INVALID') => Object.assign(new Error(code), { code })
const identity = stat => ({ dev: String(stat.dev), ino: String(stat.ino), birth: String(stat.birthtimeNs) })
const sameIdentity = (left, right) => ['dev', 'ino', 'birth'].every(key => left?.[key] === right?.[key])
const workspaceCopy = {
  'zh-CN': {
    peers: '请先关闭其他本机窗口，再切换工作区。',
    stale: '所选目录已变化，请重新选择。当前工作区未切换。',
    restart: '无法重新启动。当前工作区已保留，请稍后重试。',
    invalid: '无法打开所选本地工作区。请检查目录权限和数据库，原工作区与设计已保留。',
    timeout: '工作区检查超时。大型工作区在系统繁忙时可能需要更久，可重试。原工作区与设计已保留。',
    cancelled: '已取消工作区检查，原工作区与设计已保留。',
    permissions: '无法读写工作区，请检查目录权限。原工作区与设计已保留。',
    database: '工作区数据库未通过打开或版本检查。原工作区与设计已保留。',
    defaultName: '原默认工作区',
    chooseTitle: '选择本地工作区目录（无需 Git 仓库）',
    chooseButton: '使用此工作区',
    unreadable: '上次工作区记录无法读取，请重新选择。原文件不会移动或删除。',
    resume: '继续上次工作区',
    choose: '选择本地目录…',
    defaultWorkspace: '打开原默认工作区',
    quit: '退出',
    startupTitle: '选择本地工作区',
    startupMessage: '从哪个本地目录开始？',
    previousDetail: root => `上次目录：${root}\n画布文件、版本和本地索引存储在所选目录的 ${WORKSPACE_DIRECTORY} 中。`,
    freshDetail: `工作区是本地目录，无需 Git。画布文件、版本和本地索引存储在目录的 ${WORKSPACE_DIRECTORY} 中。已有设计可从原默认工作区打开。`,
    notOpened: '工作区未打开',
    rechoose: '重新选择',
    openingTitle: '正在打开本地工作区',
    slowMessage: '工作区检查已用时 15 秒。大型数据库可能需要更久。',
    slowDetail: '正在检查本地数据库和目录。首次启动响应最多等待 150 秒，取消不会切换工作区。',
    continueButton: '继续',
    cancelCheck: '取消检查',
    timeoutTitle: '工作区检查超时',
    retry: '重试',
    backToChoose: '返回选择',
  },
  en: {
    peers: 'Close the other local windows before switching workspaces.',
    stale: 'The selected folder changed. Choose it again. The current workspace was not switched.',
    restart: 'The app could not restart. The current workspace was kept. Try again later.',
    invalid: 'The selected local workspace could not be opened. Check the folder permissions and database. The original workspace and designs were kept.',
    timeout: 'The workspace check timed out. Try again. The original workspace and designs were kept.',
    cancelled: 'The workspace check was canceled. The original workspace and designs were kept.',
    permissions: 'The workspace could not be read or written. Check folder permissions. The original workspace and designs were kept.',
    database: 'The workspace database failed its open or version check. The original workspace and designs were kept.',
    defaultName: 'Original default workspace',
    chooseTitle: 'Choose a local workspace folder (no Git repository required)',
    chooseButton: 'Use this workspace',
    unreadable: 'The previous workspace record could not be read. Choose again. The original files were not moved or deleted.',
    resume: 'Continue previous workspace',
    choose: 'Choose a local folder…',
    defaultWorkspace: 'Open the original default workspace',
    quit: 'Quit',
    startupTitle: 'Choose a local workspace',
    startupMessage: 'Which local folder should be used?',
    previousDetail: root => `Previous folder: ${root}\nCanvas files, versions, and the local index are stored in ${WORKSPACE_DIRECTORY} inside the selected folder.`,
    freshDetail: `A workspace is a local folder. Git is not required. Canvas files, versions, and the local index are stored in ${WORKSPACE_DIRECTORY}. Existing designs can be opened from the original default workspace.`,
    notOpened: 'Workspace was not opened',
    rechoose: 'Choose again',
    openingTitle: 'Opening local workspace',
    slowMessage: 'Checking the workspace has taken 15 seconds. Large databases can take longer.',
    slowDetail: 'Checking the local database and folder. Startup waits up to 150 seconds; canceling keeps the current workspace.',
    continueButton: 'Continue',
    cancelCheck: 'Cancel check',
    timeoutTitle: 'Workspace check timed out',
    retry: 'Retry',
    backToChoose: 'Back to chooser',
  },
}
const workspaceText = locale => workspaceCopy[locale === 'en' ? 'en' : 'zh-CN']
export function workspaceRootError(error, locale = 'zh-CN') {
  const code = typeof error?.code === 'string' ? error.code : 'WORKSPACE_ROOT_INVALID'
  const text = workspaceText(locale)
  if (code === 'BACKEND_TIMEOUT') return { status: 'error', code, message: text.timeout }
  if (code === 'WORKSPACE_PROBE_CANCELLED') return { status: 'error', code, message: text.cancelled }
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return { status: 'error', code, message: text.permissions }
  if (['WORKSPACE_CORRUPT', 'CATALOG_CORRUPT', 'WORKSPACE_UNAVAILABLE', 'CATALOG_UNAVAILABLE',
    'WORKSPACE_FUTURE_SCHEMA', 'WORKSPACE_MIGRATION', 'WORKSPACE_INVALID'].includes(code))
    return { status: 'error', code, message: text.database }
  return { status: 'error', code, message: code === 'WORKSPACE_ROOT_PEERS' ? text.peers
    : code === 'WORKSPACE_ROOT_STALE' ? text.stale
      : code === 'WORKSPACE_ROOT_RESTART' ? text.restart
        : text.invalid }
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

/** Only the main process constructs roots. Renderer input is an opaque, expiring selection ID. */
export class WorkspaceRoots {
  constructor({ profileRoot, dialog, getWindow = () => undefined, probe = async () => {}, canSwitch = () => true, locale = () => 'zh-CN' }) {
    this.profileRoot = profileRoot
    this.dialog = dialog
    this.getWindow = getWindow
    this.probe = probe
    this.canSwitch = canSwitch
    this.locale = locale
    this.pending = undefined
    this.current = undefined
  }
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
    if (expected && (expected.rootPath !== rootPath || !sameIdentity(expected.rootIdentity, rootIdentity))) throw failure('WORKSPACE_ROOT_STALE')
    const storagePath = actualKind === 'default' ? rootPath : path.join(rootPath, WORKSPACE_DIRECTORY)
    if (actualKind !== 'default') {
      let created = false
      try { await mkdir(storagePath, { mode: 0o700 }); created = true }
      catch (error) { if (error.code !== 'EEXIST') throw error }
      await directory(storagePath)
      const markerPath = path.join(storagePath, MARKER)
      if (created) {
        const fd = await open(markerPath, 'wx', 0o600)
        try { await fd.writeFile(JSON.stringify({ version: 1, application: 'futureox-workspace', id: randomUUID() })); await fd.sync() }
        finally { await fd.close() }
      }
      const marker = await smallJson(markerPath)
      if (marker?.version !== 1 || marker.application !== 'futureox-workspace' || typeof marker.id !== 'string' || !/^[0-9a-f-]{36}$/.test(marker.id)) throw failure()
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
    const rootPath = path.basename(resolvedStorage) === WORKSPACE_DIRECTORY ? path.dirname(resolvedStorage) : resolvedStorage
    const rootIdentity = await directory(rootPath)
    const root = { kind: 'peer', rootPath, storagePath: resolvedStorage, rootIdentity, storageIdentity }
    await this.verify(root)
    this.current = root
    return root
  }
  async verify(root) {
    if (!sameIdentity(root.rootIdentity, await directory(root.rootPath)) || !sameIdentity(root.storageIdentity, await directory(root.storagePath))) throw failure('WORKSPACE_ROOT_STALE')
    for (const basename of ['workspace-v1.sqlite3', 'catalog-v1.sqlite3']) {
      const filename = path.join(root.storagePath, basename)
      const stat = await regularFile(filename)
      if (stat && stat.size) {
        const fd = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
        try {
          const header = Buffer.alloc(16)
          const { bytesRead } = await fd.read(header, 0, 16, 0)
          if (bytesRead !== 16 || header.toString('utf8') !== 'SQLite format 3\0') throw failure('WORKSPACE_INVALID')
        } finally { await fd.close() }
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
    if (saved.kind === 'directory' && (typeof saved.rootPath !== 'string' || !path.isAbsolute(saved.rootPath) || !saved.rootIdentity || !saved.storageIdentity)) throw failure()
    return saved
  }
  async persist(root) {
    await this.verifyProfile(); await this.verify(root)
    await atomicJson(this.selectionFile, { version: 1, kind: root.kind, ...(root.kind === 'directory' ? { rootPath: root.rootPath, rootIdentity: root.rootIdentity, storageIdentity: root.storageIdentity } : {}) })
  }
  async chooseDirectory() {
    const text = this.text()
    const options = { title: text.chooseTitle, properties: ['openDirectory', 'createDirectory'], buttonLabel: text.chooseButton }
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
          const text = this.text()
          const choice = await this.dialog.showMessageBox({
            type: 'info', title: text.openingTitle,
            message: text.slowMessage,
            detail: text.slowDetail,
            buttons: [text.continueButton, text.cancelCheck], defaultId: 0, cancelId: 1, noLink: true,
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
      const text = this.text()
      const retry = await this.dialog.showMessageBox({
        type: 'warning', title: text.timeoutTitle, message: workspaceRootError(outcome, this.locale()).message,
        buttons: [text.retry, text.backToChoose], defaultId: 0, cancelId: 1, noLink: true,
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
    try { previous = await this.saved() } catch { warning = this.text().unreadable }
    // A readable saved selection resumes directly instead of asking on every
    // launch. The picker still covers first run, unreadable records and failed
    // resumes (missing directory, stale identity or store-open failure); switching later keeps the
    // existing staged workspace command.
    if (!warning && previous) {
      try {
        const selected = previous.kind === 'directory' ? previous.rootPath : undefined
        const resumed = await this.prepare(selected, previous.kind === 'directory' ? previous : undefined, { resumeExisting: true })
        return await accept(resumed, false)
      } catch (error) { warning = workspaceRootError(error, this.locale()).message }
    }
    while (true) {
      const text = this.text()
      const hasPrevious = previous?.kind === 'directory'
      const choices = [...(hasPrevious ? ['resume'] : []), 'choose', 'default', 'quit']
      const buttons = choices.map(id => id === 'resume' ? text.resume : id === 'choose' ? text.choose : id === 'default' ? text.defaultWorkspace : text.quit)
      const answer = await this.dialog.showMessageBox({
        type: 'question', title: text.startupTitle, message: text.startupMessage,
        detail: warning || (hasPrevious ? text.previousDetail(previous.rootPath) : text.freshDetail),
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
        warning = workspaceRootError(error, this.locale()).message
        if (!['BACKEND_TIMEOUT', 'WORKSPACE_PROBE_CANCELLED'].includes(error?.code)) {
          const text = this.text()
          await this.dialog.showMessageBox({ type: 'error', title: text.notOpened, message: warning, buttons: [text.rechoose], noLink: true })
        }
      }
    }
  }
  text() { return workspaceText(this.locale()) }
  status() { return { status: 'ok', displayName: this.current.kind === 'default' ? this.text().defaultName : path.basename(this.current.rootPath), isDefault: this.current.kind === 'default', canSwitch: this.canSwitch() } }
  async stage(useDefault = false) {
    this.pending = undefined
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    const selected = useDefault ? undefined : await this.chooseDirectory()
    if (!useDefault && selected === undefined) return { status: 'cancelled' }
    const root = await this.prepare(selected)
    // A user-initiated switch still proves the candidate stores open in a
    // short-lived candidate backend before the current root is abandoned and
    // the app relaunches. Startup instead retains its verified backend.
    if (root.storagePath !== this.current.storagePath) await this.probe(this.config(root))
    await this.verify(root)
    const selectionId = randomUUID()
    this.pending = { selectionId, root, expires: Date.now() + 10 * 60_000 }
    return { status: 'ok', selectionId, displayName: root.kind === 'default' ? this.text().defaultName : path.basename(root.rootPath), isDefault: root.kind === 'default' }
  }
  async take(selectionId) {
    if (!this.canSwitch()) throw failure('WORKSPACE_ROOT_PEERS')
    const pending = this.pending
    this.pending = undefined
    if (typeof selectionId !== 'string' || selectionId !== pending?.selectionId || Date.now() > pending.expires) throw failure('WORKSPACE_ROOT_STALE')
    await this.verify(pending.root)
    return pending.root
  }
}
