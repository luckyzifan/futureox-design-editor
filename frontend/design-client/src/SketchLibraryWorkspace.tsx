import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CornerUpLeft, BookOpen } from 'lucide-react'
import { boundedErrorCode } from './bounded-error'
import { jumpToNode } from './canvas-navigation'
import { desktopBridge } from './desktop'
import type { DesktopSession } from './desktop-session'
import { prepareSketchLibrary, publishLibrary, type LibraryPackage } from './design-system'
import type { Editor } from './engine'
import { exportSketchInWorker, importFileInWorker } from './import-file-worker'
import { importStep, type ImportOwner, type ImportRequest } from './import-ownership'
import { interfacePreference, useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { uid, type DesignDocument } from './model'
import { commitPendingEdits } from './pending-edits'
import { resourceLimits } from './resource-budget'
import { sketchExportFailureText } from './sketch-export-failure-text'
import { bindLibraryActions, librarySource, type LinkedAsset } from './sketch-library-links'
import { loadLibraryDocumentForEdit } from './sketch-library-operations'
import type { SketchComponentCategory as Category } from './SketchComponentsView'
import { applySketchLibraryUpdatePackage } from './sketch-library-updates'
import { SketchLibraryUpdateDialog } from './SketchLibraryUpdateDialog'
import {
  applyRegisteredSketchLibraries,
  clearSketchLibraryWorkingId,
  registerSketchLibrary,
  setSketchLibraryWorkingId,
  sketchLibraryPackage,
  sketchLibraryRecord,
  sketchLibraryRegistryRevision,
  sketchLibrarySourceFile,
  subscribeSketchLibraryRegistry,
} from './sketch-library-registry'

type Origin = Pick<Editor['state'], 'page' | 'selection' | 'view'> & {
  id: string
  category?: Category
  asset?: string
}
type Trail = { origin: Origin; current: string; library?: { id: string; digest: string; file?: File; consumerInstalled?: boolean; consumerVersion?: number } }
type Props = {
  editor: Editor
  session?: DesktopSession | null
  imports: ImportOwner
  show: (category?: Category, asset?: string) => void
  category?: Category
  ready: () => boolean
  readyFromHome?: () => boolean
  open: (doc: DesignDocument, request: ImportRequest) => Promise<boolean>
}

function locate(editor: Editor, id: string) {
  const host = document.querySelector('[data-testid=canvas]')
  jumpToNode(editor, id, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
}

class SketchLibraryWorkspaceError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function sketchLibraryWorkspaceFailureText(cause: unknown, locale: InterfaceLocale): string {
  const exportText = sketchExportFailureText(cause, locale)
  if (exportText) return exportText
  if (cause instanceof SketchLibraryWorkspaceError) return cause.message
  const en = locale === 'en'
  switch (boundedErrorCode(cause)) {
    case 'PERMISSION_DENIED':
      return en
        ? 'Permission denied while accessing the library. Check file access and try again.'
        : '访问组件库时权限不足，请检查文件访问权限后重试。'
    case 'NOT_FOUND':
      return en
        ? 'The library file could not be found. Relocate it and try again.'
        : '未找到组件库文件，请重新定位后重试。'
    case 'QUOTA_EXCEEDED':
      return en
        ? 'The library exceeds the supported size limit.'
        : '组件库超出支持的大小限制。'
    case 'INVALID_DATA':
      return en
        ? 'The library file is invalid and could not be processed.'
        : '组件库文件无效，无法处理。'
    case 'TIMEOUT':
      return en
        ? 'The library operation timed out. Try again.'
        : '组件库操作超时，请重试。'
    case 'ABORTED':
      return en
        ? 'The library operation was cancelled.'
        : '组件库操作已取消。'
    default:
      return en
        ? 'Could not complete the library operation. Try again.'
        : '无法完成组件库操作，请重试。'
  }
}

// The existing save sheet owns the destination and overwrite confirmation.
// Publish the consumer update only on a receipt for this exact Blob download.
export async function saveSketchLibrary(
  file: File,
  signal: AbortSignal,
  locale: InterfaceLocale = interfacePreference.getSnapshot().locale,
) {
  const desktop = desktopBridge()
  const onSketchDownload = desktop?.onSketchDownload
  if (!onSketchDownload || signal.aborted) return false
  const en = locale === 'en'
  const url = URL.createObjectURL(file)
  let stop: (() => void) | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    return await new Promise<boolean>((resolve, reject) => {
      stop = onSketchDownload(state => {
        if (state.url === url) resolve(state.completed)
      })
      abort = () => resolve(false)
      timeout = setTimeout(
        () => reject(new SketchLibraryWorkspaceError(
          'TIMEOUT',
          en ? 'No save confirmation was received. The library was not refreshed.' : '未收到存储结果，组件库未刷新',
        )),
        300000,
      )
      signal.addEventListener('abort', abort, { once: true })
      const a = document.createElement('a')
      a.href = url
      a.download = file.name
      a.click()
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    stop?.()
    clearTimeout(timeout)
    URL.revokeObjectURL(url)
  }
}

export function useSketchLibraryWorkspace({ editor, session, imports, open, ready, readyFromHome, show, category }: Props) {
  const { uiMode, locale } = useInterfacePreferences()
  const en = locale === 'en'
  const sketchMode = uiMode === 'sketch'
  const [trail, setTrail] = useState<Trail>()
  const [busy, setBusy] = useState(false)
  const [pendingUpdate, setPendingUpdate] = useState<{
    base: DesignDocument
    previous?: DesignDocument
    next: LibraryPackage
    file?: File
    workingId?: string
    origin: Origin
  }>()
  const lock = useRef(false)
  const registryRevision = useSyncExternalStore(
    subscribeSketchLibraryRegistry,
    sketchLibraryRegistryRevision,
    () => 0,
  )
  const documentId = editor.authoredDocument.id
  const sessionGeneration = editor.sessionGeneration
  useEffect(() => {
    if (!ready()) return
    applyRegisteredSketchLibraries(editor)
  }, [editor, ready, registryRevision, documentId, sessionGeneration])
  const active = trail?.current === editor.state.doc.id ? trail : undefined
  const canStart = (fromHome = false) => !lock.current && (fromHome ? (readyFromHome ?? ready)() : ready()) && commitPendingEdits(editor)
  const location = (asset?: string): Origin => {
    const { doc, page, view, selection } = editor.state
    return { id: doc.id, page, view, selection: [...selection], category, asset }
  }
  function restore(origin: Origin) {
    if (origin.id !== editor.authoredDocument.id) return
    if (editor.switchPage(origin.page)) {
      const materialized = editor.state.doc.nodes
      editor.select(origin.selection.filter(id => !!materialized[id]))
      editor.set({ view: origin.view, tool: 'select' })
    }
    show(origin.category, origin.asset)
  }
  async function task(run: (request: ImportRequest) => Promise<void>, fromHome = false) {
    if (!canStart(fromHome)) return false
    setBusy(true)
    lock.current = true
    const request = imports.begin(editor)
    try {
      await run(request)
      return true
    } catch (cause) {
      if (request.isLatest()) {
        const message = sketchLibraryWorkspaceFailureText(cause, locale)
        editor.notify(message, { key: 'sketchExportFailed', error: message })
      }
      return false
    } finally {
      request.finish()
      lock.current = false
      setBusy(false)
    }
  }
  function edit(link: LinkedAsset, fromHome = false): Promise<boolean> {
    const base = editor.authoredDocument
    const library = base.designSystem?.libraries[link.library]
    const record = sketchLibraryRecord(link.library)
    const effectiveName = library?.name ?? record?.name
    const effectiveDigest = library?.digest ?? record?.digest
    const source = librarySource(editor, link.library) ?? (effectiveDigest ? sketchLibrarySourceFile(link.library, effectiveDigest) : undefined)
    const persistedPkg = effectiveDigest ? sketchLibraryPackage(link.library, effectiveDigest) : undefined
    if (!effectiveDigest || !effectiveName || active?.library) return Promise.resolve(false)
    if (!session?.supportsWorkspace) {
      editor.notify(
        en ? 'Editing a library requires the local desktop workspace.' : '编辑组件库需要本机桌面工作区。',
        { key: 'sketchLibraryWorkspaceUnavailable' },
      )
      return Promise.resolve(false)
    }
    const sourceFile = source?.file
    if (!sourceFile && !source?.workingId && !persistedPkg) {
      editor.notify(
        sketchMode
          ? (en ? 'The library source file is not available. Locate the .sketch file first.' : '组件库来源文件不可用，请先重新定位 .sketch 库文件。')
          : (en ? 'The library source file is not available. Relocate the library file first.' : '组件库来源文件不可用，请先重新定位组件库文件。'),
        { key: 'sketchLibrarySourceUnavailable' },
      )
      return Promise.resolve(false)
    }
    return task(async request => {
      const origin = location(category ? link.id : undefined)
      let workingId = source?.workingId
      if (workingId) {
        const opened = await session.openWorkspace(workingId)
        if (!opened) {
          clearSketchLibraryWorkingId(link.library, effectiveDigest)
          workingId = undefined
          if (!sourceFile && !persistedPkg) {
            throw new SketchLibraryWorkspaceError(
              'NOT_FOUND',
              sketchMode
                ? (en ? 'The library working copy is missing. Locate the .sketch source file again.' : '组件库工作副本已失效，请重新定位来源文件。')
                : (en ? 'The library working copy is missing. Relocate the library source file again.' : '组件库工作副本已失效，请重新定位组件库文件。'),
            )
          }
        }
      }
      if (!workingId) {
        let document: DesignDocument
        if (sourceFile) {
          const loaded = await importStep(request, () =>
            loadLibraryDocumentForEdit(sourceFile, effectiveName, base, request.signal),
          )
          if (
            loaded.package.id.toLowerCase() !== link.library.toLowerCase() ||
            loaded.package.digest !== effectiveDigest ||
            base !== editor.authoredDocument
          )
            throw new SketchLibraryWorkspaceError('INVALID_DATA', en ? 'The source changed. Install it again.' : '来源组件库已更改，请重新安装。')
          document = loaded.document
        } else if (persistedPkg) {
          if (base !== editor.authoredDocument)
            throw new SketchLibraryWorkspaceError('INVALID_DATA', en ? 'The source changed. Install it again.' : '来源组件库已更改，请重新安装。')
          document = persistedPkg.document
        } else {
          throw new SketchLibraryWorkspaceError('NOT_FOUND', en ? 'The library working copy is missing. Relocate the library source file again.' : '组件库工作副本已失效，请重新定位来源文件。')
        }
        workingId = uid()
        if (!(await open({ ...document, id: workingId }, request))) return
        setSketchLibraryWorkingId(link.library, effectiveDigest, workingId)
      }
      if (!request.isLatest() || editor.authoredDocument.id !== workingId) return
      setTrail({
        origin,
        current: workingId,
        library: {
          id: link.library,
          digest: effectiveDigest,
          ...(sourceFile ? { file: sourceFile } : {}),
          consumerInstalled: !!library,
          ...(library ? { consumerVersion: library.version } : {}),
        },
      })
      if (link.remote && editor.authoredDocument.nodes[link.remote]) {
        show()
        locate(editor, link.remote)
      } else show(link.remote ? link.category : undefined, link.remote)
    }, fromHome)
  }
  const openLibrary = (libraryId: string) =>
    edit({ category: 'symbols', library: libraryId, id: '' }, true)
  useLayoutEffect(() => {
    return bindLibraryActions(editor, {
      edit: (link, options) => { void edit(link, options?.fromHome === true) },
      visit: id => {
        if (!canStart()) return
        if (!active) setTrail({ origin: location(), current: editor.authoredDocument.id })
        show()
        locate(editor, id)
      },
    })
  })
  async function back() {
    if (!active || !canStart()) return
    if (!active.library) {
      restore(active.origin)
      setTrail(undefined)
      return
    }
    await task(async r => {
      if (!(await session?.openWorkspace(active.origin.id)) || !r.isLatest()) return
      restore(active.origin)
      setTrail(undefined)
    })
  }
  function save() {
    const lib = active?.library
    if (!lib || !session) return false
    const saveAsSketch = sketchMode || !!lib.file?.name.toLowerCase().endsWith('.sketch')
    void task(async request => {
      const doc = editor.authoredDocument
      const valid = () => request.isCurrent() && editor.authoredDocument === doc
      if (!saveAsSketch) {
        const previous = sketchLibraryRecord(lib.id)
        const nextVersion = Math.max(previous?.version ?? 1, lib.consumerVersion ?? 0) + 1
        const release = await importStep(request, () => publishLibrary({ ...doc, id: lib.id }, nextVersion, false))
        if (!valid()) return
        const fileName = lib.file?.name ?? `${doc.name || 'Library'}-v${release.version}.fdlib`
        const file = new File([JSON.stringify(release)], fileName, { type: 'application/json' })
        if (lib.consumerInstalled) {
          if (!(await session.openWorkspace(active.origin.id)) || !request.isLatest()) return
          const consumer = editor.authoredDocument
          const generation = editor.sessionGeneration
          if (consumer.id !== active.origin.id || consumer.designSystem?.libraries[lib.id]?.digest !== lib.digest)
            throw new SketchLibraryWorkspaceError('INVALID_DATA', en ? 'Library saved. Document changed, update skipped.' : '库文件已存储。文档已更改，未更新。')
          if (
            !request.isLatest() ||
            editor.sessionGeneration !== generation ||
            editor.authoredDocument !== consumer ||
            editor.state.busy ||
            editor.interactionActive
          )
            return
          const previous = sketchLibraryPackage(lib.id, lib.digest)?.document
          setPendingUpdate({ base: consumer, previous, next: release, file, workingId: active.current, origin: active.origin })
          return
        } else {
          registerSketchLibrary({
            id: lib.id,
            name: release.name,
            version: release.version,
            digest: release.digest,
            file,
            workingId: active.current,
            package: release,
            enabled: previous?.enabled ?? true,
          })
        }
        setTrail(undefined)
        editor.notify(en ? 'Library saved and updated' : '组件库已存储并更新', { key: 'sketchLibraryUpdated' })
        return
      }
      // A File obtained from the picker becomes unreadable when replaced.
      const sourceFile = lib.file
      if (sourceFile) await importStep(request, () => sourceFile.slice(0, 1).arrayBuffer())
      const bytes = await importStep(request, () => exportSketchInWorker({ ...doc, id: lib.id }, request.signal))
      const libraryLimit = resourceLimits().maxSketchLibrarySaveBytes
      if (bytes.byteLength > libraryLimit) throw new SketchLibraryWorkspaceError('QUOTA_EXCEEDED', en ? `The library exceeds ${Math.round(libraryLimit / 1024 / 1024)} MB` : `组件库超过 ${Math.round(libraryLimit / 1024 / 1024)} MB`)
      const fileName = lib.file?.name ?? `${doc.name || 'Library'}.sketch`
      const file = new File([new Uint8Array(bytes).buffer], fileName, { type: 'application/zip' })
      const loaded = await importStep(request, () =>
        importFileInWorker(file, doc.name, 'sketch-library', request.signal),
      )
      if (loaded.document.id !== lib.id) throw new SketchLibraryWorkspaceError('INVALID_DATA', en ? 'The library ID changed' : '组件库标识已变化')
      if (!valid() || !(await saveSketchLibrary(file, request.signal, locale)) || !valid()) return
      if (lib.consumerInstalled) {
        if (!(await session.openWorkspace(active.origin.id)) || !request.isLatest()) return
        const consumer = editor.authoredDocument
        const generation = editor.sessionGeneration
        if (consumer.id !== active.origin.id || consumer.designSystem?.libraries[lib.id]?.digest !== lib.digest)
          throw new SketchLibraryWorkspaceError('INVALID_DATA', en ? 'Library saved. Document changed, update skipped.' : '库文件已存储。文档已更改，未更新。')
        let release = await prepareSketchLibrary(loaded.document, consumer)
        const nextVersion = Math.max(
          sketchLibraryRecord(lib.id)?.version ?? 1,
          consumer.designSystem?.libraries[lib.id]?.version ?? lib.consumerVersion ?? 0,
        ) + 1
        if (release.version < nextVersion) release = { ...release, version: nextVersion }
        if (
          !request.isLatest() ||
          editor.sessionGeneration !== generation ||
          editor.authoredDocument !== consumer ||
          editor.state.busy ||
          editor.interactionActive
        )
          return
        const previous = sketchLibraryPackage(lib.id, lib.digest)?.document
        setPendingUpdate({ base: consumer, previous, next: release, file, workingId: active.current, origin: active.origin })
        return
      } else {
        const previous = sketchLibraryRecord(lib.id)
        const nextVersion = Math.max(previous?.version ?? 1, lib.consumerVersion ?? 0) + 1
        const candidate = await publishLibrary({ ...loaded.document, id: lib.id }, nextVersion, true)
        registerSketchLibrary({
          id: lib.id,
          name: candidate.name,
          version: candidate.version,
          digest: candidate.digest,
          file,
          workingId: active.current,
          package: candidate,
          enabled: previous?.enabled ?? true,
        })
      }
      setTrail(undefined)
      editor.notify(en ? 'Library saved and updated' : '组件库已存储并更新', { key: 'sketchLibraryUpdated' })
    })
    return true
  }
  const saveAction = useRef(save)
  useLayoutEffect(() => {
    saveAction.current = save
  })
  function finishPendingUpdate(pkg?: LibraryPackage) {
    const pending = pendingUpdate
    if (!pending) return
    setPendingUpdate(undefined)
    if (pkg) {
      const applied = applySketchLibraryUpdatePackage(editor, pending.base, pkg, {
        ...(pending.file ? { file: pending.file } : {}),
        ...(pending.workingId ? { workingId: pending.workingId } : {}),
        locale,
      })
      if (applied) editor.notify(en ? 'Library saved and updated' : '组件库已存储并更新', { key: 'sketchLibraryUpdated' })
      else {
        const message = en ? 'Could not update the linked document.' : '无法更新关联文档中的组件库。'
        editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
      }
    }
    restore(pending.origin)
    setTrail(undefined)
  }
  const updateDialog = pendingUpdate ? (
    <SketchLibraryUpdateDialog
      previous={pendingUpdate.previous}
      next={pendingUpdate.next}
      locale={locale}
      onCancel={() => finishPendingUpdate()}
      onApply={pkg => finishPendingUpdate(pkg)}
    />
  ) : undefined
  const trailBar = active && (
    <div className="sketch-library-trail">
      <button type="button" onClick={() => void back()} disabled={busy}>
        <CornerUpLeft size={14} />
        {active.origin.category
          ? en
            ? 'Back to Assets'
            : '返回到资源'
          : active.origin.selection.length
            ? en
              ? 'Back to Instance'
              : '返回到实例'
            : en
              ? 'Back to Document'
              : '返回文档'}
      </button>
      {active.library && (
        <button
          type="button"
          onClick={save}
          disabled={busy}
          title={
            sketchMode
              ? (en
                  ? 'Choose a .sketch file to save. Update this document after saving.'
                  : '选择要存储的 .sketch 文件，再更新此文档。')
              : (en
                  ? 'Save library changes and update linked documents.'
                  : '保存组件库更改并更新关联文档。')
          }
        >
          <BookOpen size={14} />
          {en ? 'Save and Update Library…' : '存储并更新组件库…'}
        </button>
      )}
    </div>
  )
  return { bar: <>{trailBar}{updateDialog}</>, saveAction, library: active?.library, openLibrary }
}
