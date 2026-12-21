import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CornerUpLeft, BookOpen } from 'lucide-react'
import { jumpToNode } from './canvas-navigation'
import { desktopBridge } from './desktop'
import type { DesktopSession } from './desktop-session'
import { installLibrary, prepareSketchLibrary } from './design-system'
import type { Editor } from './engine'
import { exportSketchInWorker, importFileInWorker } from './import-file-worker'
import { importStep, type ImportOwner, type ImportRequest } from './import-ownership'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { uid, type DesignDocument } from './model'
import { commitPendingEdits } from './pending-edits'
import { resourceLimits } from './resource-budget'
import { bindLibraryActions, librarySource, registerLibrarySource, type LinkedAsset } from './sketch-library-links'
import type { SketchComponentCategory as Category } from './SketchComponentsView'
import {
  applyRegisteredSketchLibraries,
  clearSketchLibraryWorkingId,
  setSketchLibraryWorkingId,
  sketchLibraryRegistryRevision,
  subscribeSketchLibraryRegistry,
} from './sketch-library-registry'

type Origin = Pick<Editor['state'], 'page' | 'selection' | 'view'> & {
  id: string
  category?: Category
  asset?: string
}
type Trail = { origin: Origin; current: string; library?: { id: string; digest: string; file?: File } }
type Props = {
  editor: Editor
  session?: DesktopSession | null
  imports: ImportOwner
  show: (category?: Category, asset?: string) => void
  category?: Category
  ready: () => boolean
  open: (doc: DesignDocument, request: ImportRequest) => Promise<boolean>
}

function locate(editor: Editor, id: string) {
  const host = document.querySelector('[data-testid=canvas]')
  jumpToNode(editor, id, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
}

// The existing save sheet owns the destination and overwrite confirmation.
// Publish the consumer update only on a receipt for this exact Blob download.
export async function saveSketchLibrary(file: File, signal: AbortSignal) {
  const desktop = desktopBridge()
  if (!desktop?.onSketchDownload || signal.aborted) return false
  const url = URL.createObjectURL(file)
  let stop: (() => void) | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    return await new Promise<boolean>((resolve, reject) => {
      stop = desktop.onSketchDownload!(state => {
        if (state.url === url) resolve(state.completed)
      })
      abort = () => resolve(false)
      timeout = setTimeout(() => reject(Error('未收到存储结果，组件库未刷新')), 300000)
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

export function useSketchLibraryWorkspace({ editor, session, imports, open, ready, show, category }: Props) {
  const { uiMode, locale } = useInterfacePreferences()
  const en = locale === 'en'
  const [trail, setTrail] = useState<Trail>()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const registryRevision = useSyncExternalStore(
    subscribeSketchLibraryRegistry,
    sketchLibraryRegistryRevision,
    () => 0,
  )
  const documentId = editor.authoredDocument.id
  const sessionGeneration = editor.sessionGeneration
  useEffect(() => {
    if (uiMode !== 'sketch' || !ready()) return
    applyRegisteredSketchLibraries(editor)
  }, [editor, uiMode, ready, registryRevision, documentId, sessionGeneration])
  const active = uiMode === 'sketch' && trail?.current === editor.state.doc.id ? trail : undefined
  const canStart = () => !lock.current && ready() && commitPendingEdits(editor)
  const location = (asset?: string): Origin => {
    const { doc, page, view, selection } = editor.state
    return { id: doc.id, page, view, selection: [...selection], category, asset }
  }
  function restore(origin: Origin) {
    if (origin.id !== editor.authoredDocument.id) return
    if (editor.switchPage(origin.page)) {
      editor.select(origin.selection.filter(id => !!editor.authoredDocument.nodes[id]))
      editor.set({ view: origin.view, tool: 'select' })
    }
    show(origin.category, origin.asset)
  }
  async function task(run: (request: ImportRequest) => Promise<void>) {
    if (!canStart()) return
    setBusy(true)
    lock.current = true
    const request = imports.begin(editor)
    try {
      await run(request)
    } catch (cause) {
      if (request.isLatest()) {
        const { sketchExportFailureText } = await import('./sketch-export-failure-text')
        editor.notify(sketchExportFailureText(cause, locale) ?? String(cause))
      }
    } finally {
      request.finish()
      lock.current = false
      setBusy(false)
    }
  }
  function edit(link: LinkedAsset) {
    const base = editor.authoredDocument
    const library = base.designSystem?.libraries[link.library]
    const source = librarySource(editor, link.library)
    if (!library || active?.library) return
    if (!session?.supportsWorkspace) {
      editor.notify(
        en ? 'Editing a library requires the local desktop workspace.' : '编辑组件库需要本机桌面工作区。',
        { key: 'sketchLibraryWorkspaceUnavailable' },
      )
      return
    }
    const sourceFile = source?.file
    if (!source || (!sourceFile && !source.workingId)) {
      editor.notify(
        en ? 'The library source file is not available. Locate the .sketch file first.' : '组件库来源文件不可用，请先重新定位 .sketch 库文件。',
        { key: 'sketchLibrarySourceUnavailable' },
      )
      return
    }
    void task(async request => {
      const origin = location(category ? link.id : undefined)
      let workingId = source.workingId
      if (workingId) {
        const opened = await session.openWorkspace(workingId)
        if (!opened) {
          clearSketchLibraryWorkingId(link.library, library.digest)
          workingId = undefined
          if (!sourceFile) {
            throw Error(en ? 'The library working copy is missing. Locate the .sketch source file again.' : '组件库工作副本已失效，请重新定位来源文件。')
          }
        }
      }
      if (!workingId) {
        if (!sourceFile) {
          throw Error(en ? 'The library working copy is missing. Locate the .sketch source file again.' : '组件库工作副本已失效，请重新定位来源文件。')
        }
        const { document } = await importStep(request, () =>
          importFileInWorker(sourceFile, library.name, 'sketch-library', request.signal),
        )
        const candidate = await importStep(request, () => prepareSketchLibrary(document, base))
        if (
          candidate.id !== link.library ||
          candidate.digest !== library.digest ||
          interfacePreference.getSnapshot().uiMode !== 'sketch' ||
          base !== editor.authoredDocument
        )
          throw Error(en ? 'The source changed. Install it again.' : '来源组件库已更改，请重新安装。')
        workingId = uid()
        if (!(await open({ ...document, id: workingId }, request))) return
        setSketchLibraryWorkingId(link.library, library.digest, workingId)
      }
      if (!request.isLatest() || editor.authoredDocument.id !== workingId) return
      setTrail({
        origin,
        current: workingId,
        library: { id: link.library, digest: library.digest, ...(sourceFile ? { file: sourceFile } : {}) },
      })
      if (link.remote && editor.authoredDocument.nodes[link.remote]) {
        show()
        locate(editor, link.remote)
      } else show(link.remote ? link.category : undefined, link.remote)
    })
  }
  useLayoutEffect(() => {
    if (uiMode !== 'sketch') return
    return bindLibraryActions(editor, {
      edit,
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
    void task(async request => {
      const doc = editor.authoredDocument
      const valid = () =>
        request.isCurrent() &&
        editor.authoredDocument === doc &&
        interfacePreference.getSnapshot().uiMode === 'sketch'
      // A File obtained from the picker becomes unreadable when replaced.
      const sourceFile = lib.file
      if (sourceFile) await importStep(request, () => sourceFile.slice(0, 1).arrayBuffer())
      const bytes = await importStep(request, () => exportSketchInWorker({ ...doc, id: lib.id }, request.signal))
      const libraryLimit = resourceLimits().maxSketchLibrarySaveBytes
      if (bytes.byteLength > libraryLimit) throw Error(en ? `The library exceeds ${Math.round(libraryLimit / 1024 / 1024)} MB` : `组件库超过 ${Math.round(libraryLimit / 1024 / 1024)} MB`)
      const fileName = lib.file?.name ?? `${doc.name || 'Library'}.sketch`
      const file = new File([new Uint8Array(bytes).buffer], fileName, { type: 'application/zip' })
      const loaded = await importStep(request, () =>
        importFileInWorker(file, doc.name, 'sketch-library', request.signal),
      )
      if (loaded.document.id !== lib.id) throw Error(en ? 'The library ID changed' : '组件库标识已变化')
      if (!valid() || !(await saveSketchLibrary(file, request.signal)) || !valid()) return
      if (!(await session.openWorkspace(active.origin.id)) || !request.isLatest()) return
      const consumer = editor.authoredDocument
      const generation = editor.sessionGeneration
      if (consumer.id !== active.origin.id || consumer.designSystem?.libraries[lib.id]?.digest !== lib.digest)
        throw Error(en ? 'Library saved. Document changed, update skipped.' : '库文件已存储。文档已更改，未更新。')
      const release = await prepareSketchLibrary(loaded.document, consumer)
      if (
        !request.isLatest() ||
        editor.sessionGeneration !== generation ||
        editor.authoredDocument !== consumer ||
        editor.state.busy ||
        editor.interactionActive ||
        interfacePreference.getSnapshot().uiMode !== 'sketch'
      )
        return
      const result = editor.change('更新组件库', draft => installLibrary(draft, release))
      if (result.status === 'rejected') throw Error(result.message)
      registerLibrarySource(editor, lib.id, file, active.current, release)
      restore(active.origin)
      setTrail(undefined)
      editor.notify(en ? 'Library saved and updated' : '组件库已存储并更新')
    })
    return true
  }
  const saveAction = useRef(save)
  useLayoutEffect(() => {
    saveAction.current = save
  })
  const bar = active && (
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
            en
              ? 'Choose a .sketch file to save. Update this document after saving.'
              : '选择要存储的 .sketch 文件，再更新此文档。'
          }
        >
          <BookOpen size={14} />
          {en ? 'Save and Update Library…' : '存储并更新组件库…'}
        </button>
      )}
    </div>
  )
  return { bar, saveAction, library: active?.library }
}
