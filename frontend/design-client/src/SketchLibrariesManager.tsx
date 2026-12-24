import { ImportOwner } from './import-ownership'
import { HostFileInput } from './HostFileInput'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { editLibrary, librarySource } from './sketch-library-links'
import { uninstallLibrary, type LibraryPackage } from './design-system'
import { useInterfacePreferences } from './interface-preference'
import type { DesignDocument } from './model'
import { embeddedSketchLibraries } from './sketch-library-external'
import {
  detachAndUninstallLibrary,
  importSketchLibraryFile,
  libraryIsReferenced,
  libraryMessage,
  prepareSketchLibraryFile,
  releaseLibraryKeepingInstances,
} from './sketch-library-operations'
import {
  applyRegisteredSketchLibraries,
  clearSketchLibraryWorkingId,
  removeSketchLibrary,
  setSketchLibraryEnabled,
  sketchLibraryHasUpdate,
  sketchLibraryPackage,
  sketchLibraryRecords,
  sketchLibrarySourceFile,
  subscribeSketchLibraryRegistry,
  type SketchLibraryRecord,
} from './sketch-library-registry'
import { applySketchLibraryUpdatePackage } from './sketch-library-updates'
import { SketchLibraryUpdateDialog } from './SketchLibraryUpdateDialog'
import { SketchAssetPreview } from './SketchAssetPreview'
import { documentThumbnailId } from './sketch-thumbnail'

type Entry = {
  id: string
  name: string
  version: number
  digest: string
  installedVersion?: number
  installedDigest?: string
  record?: SketchLibraryRecord
}

const EMPTY_RECORDS: readonly SketchLibraryRecord[] = []

function LibraryThumbnail({ entry, record }: { entry: Entry; record?: SketchLibraryRecord }) {
  const pkg = record ? sketchLibraryPackage(record.id, record.digest) : undefined
  const document = pkg?.document
  const thumbnailId = document ? documentThumbnailId(document) : undefined
  const node = thumbnailId && document ? document.nodes[thumbnailId] : undefined
  return (
    <span className="sketch-library-thumbnail" data-testid={`sketch-library-thumbnail-${entry.id}`} aria-hidden="true">
      {document && node
        ? <SketchAssetPreview doc={document} item={{ id: node.id, name: node.name }} category="frames" icon={<span>▦</span>} />
        : <span>▦</span>}
    </span>
  )
}

export function SketchLibrariesManager({ editor, compact = false }: { editor: Editor; compact?: boolean }) {
  const { tr, locale } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const sketchMode = uiMode === 'sketch'
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument, () => editor.authoredDocument)
  const records = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRecords, () => EMPTY_RECORDS)
  const picker = useRef<HTMLInputElement>(null)
  const [imports] = useState(() => new ImportOwner())
  useEffect(() => {
    imports.activate()
    return () => imports.dispose()
  }, [imports, editor])
  useEffect(() => {
    const input = picker.current
    const onCancel = () => { imports.invalidate(); setBusy(false) }
    input?.addEventListener('cancel', onCancel)
    return () => input?.removeEventListener('cancel', onCancel)
  })
  const [target, setTarget] = useState<string | 'new'>('new')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errorSource, setErrorSource] = useState<'import' | 'uninstall' | null>(null)
  const [notice, setNotice] = useState('')
  const [pendingUpdate, setPendingUpdate] = useState<{
    previous?: DesignDocument
    next: LibraryPackage
    file?: File
    existing: Entry
    sourceFormat?: 'fig' | 'fd'
  }>()
  const installed = doc.designSystem?.libraries ?? {}
  const entries = useMemo(() => {
    const map = new Map<string, Entry>()
    for (const record of records) {
      map.set(record.id.toLowerCase(), {
        id: record.id,
        name: record.name,
        version: record.version,
        digest: record.digest,
        record,
      })
    }
    for (const [id, library] of Object.entries(installed)) {
      const key = id.toLowerCase()
      const current = map.get(key)
      map.set(key, {
        id,
        name: library.name || current?.name || id,
        version: Math.max(library.version, current?.version ?? library.version),
        digest: current?.digest ?? library.digest,
        installedVersion: library.version,
        installedDigest: library.digest,
        record: current?.record ?? records.find(record => record.id.toLowerCase() === key),
      })
    }
    for (const embedded of embeddedSketchLibraries(doc)) {
      const key = embedded.id.toLowerCase()
      if (map.has(key)) continue
      map.set(key, {
        id: embedded.id,
        name: embedded.name || embedded.id,
        version: 0,
        digest: '',
        record: records.find(record => record.id.toLowerCase() === key),
      })
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  }, [installed, records, doc])

  const chooseFile = (id: string | 'new') => {
    imports.invalidate()
    setTarget(id)
    setError('')
    setErrorSource(null)
    picker.current?.click()
  }

  const importFile = async (file: File) => {
    const request = imports.begin(editor)
    setBusy(true)
    setError('')
    setErrorSource(null)
    setNotice('')
    try {
      const existing = target !== 'new' ? entries.find(entry => entry.id.toLowerCase() === target.toLowerCase()) : undefined
      if (existing?.installedDigest && target !== 'new') {
        const prepared = await prepareSketchLibraryFile(editor, file, locale, request, { expectedId: target })
        if (!request.isCurrent()) return
        if (prepared.package.digest === existing.installedDigest) {
          applySketchLibraryUpdatePackage(editor, editor.authoredDocument, prepared.package, {
            file,
            locale,
            designSnapshot: prepared.sourceFormat === 'fig' || prepared.sourceFormat === 'fd',
          })
          if (existing.record?.digest) clearSketchLibraryWorkingId(existing.id, existing.record.digest)
          setNotice(tr('组件库已是最新版本'))
          return
        }
        const previous = sketchLibraryPackage(existing.id, existing.installedDigest)?.document
        setPendingUpdate({
          previous,
          next: prepared.package,
          file,
          existing,
          ...(prepared.sourceFormat ? { sourceFormat: prepared.sourceFormat } : {}),
        })
        return
      }
      const result = await importSketchLibraryFile(editor, file, locale, request, {
        expectedId: target === 'new' ? undefined : target,
      })
      if (!request.isCurrent()) return
      if (existing?.record?.digest) clearSketchLibraryWorkingId(existing.id, existing.record.digest)
      if (target === 'new') setNotice(tr('组件库已导入'))
      else if (result.updated) setNotice(tr('组件库已更新'))
      else setNotice(tr('组件库已是最新版本'))
    } catch (reason) {
      if (!request.isCurrent()) return
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(tr(message) || message)
      setErrorSource('import')
    } finally {
      request.finish()
      if (request.isLatest()) setBusy(false)
    }
  }

  const toggleEnabled = (entry: Entry, enabled: boolean) => {
    if (!entry.record) return
    setSketchLibraryEnabled(entry.id, enabled)
    if (enabled) applyRegisteredSketchLibraries(editor)
  }

  const uninstall = (entry: Entry) => {
    setError('')
    setErrorSource(null)
    setNotice('')
    if (entry.installedDigest) {
      let done = false
      const library = editor.authoredDocument.designSystem?.libraries[entry.id]
      if (library?.pageId === editor.state.page) {
        const fallback = editor.state.doc.pages.find(page => page.id !== library.pageId)
        if (fallback) editor.switchPage(fallback.id)
      }
      if (libraryIsReferenced(doc, entry.id)) {
        done = sketchMode
          ? releaseLibraryKeepingInstances(editor, editor.authoredDocument, entry.id, locale)
          : detachAndUninstallLibrary(editor, editor.authoredDocument, entry.id, locale)
      } else {
        try {
          const result = editor.change('卸载组件库', draft => {
            uninstallLibrary(draft, entry.id)
          })
          done = result.status === 'committed'
        } catch {
          done = false
        }
      }
      if (done) setNotice(tr('已卸载组件库'))
      else {
        setError(tr('无法卸载组件库，请检查引用或先完成当前操作'))
        setErrorSource('uninstall')
      }
    } else if (entry.record) {
      removeSketchLibrary(entry.id)
      setNotice(tr('已从本机组件库移除'))
    }
  }

  const openUpdate = (entry: Entry) => {
    const record = entry.record
    if (!record || !entry.installedDigest) return
    const next = sketchLibraryPackage(record.id, record.digest)
    if (!next) {
      setError(libraryMessage(locale, '该组件库缺少可用的本地包。', 'This library has no local package available.'))
      return
    }
    const source = librarySource(editor, entry.id) ?? sketchLibrarySourceFile(entry.id, record.digest)
    const previous = sketchLibraryPackage(entry.id, entry.installedDigest)?.document
    setError('')
    setNotice('')
    setPendingUpdate({
      previous,
      next,
      ...(source?.file ? { file: source.file } : {}),
      existing: entry,
    })
  }

  const applyUpdate = async (pkg: LibraryPackage) => {
    const pending = pendingUpdate
    if (!pending) return
    const applied = applySketchLibraryUpdatePackage(editor, editor.authoredDocument, pkg, {
      ...(pending.file ? { file: pending.file } : {}),
      locale,
      designSnapshot: pending.sourceFormat === 'fig' || pending.sourceFormat === 'fd',
    })
    if (!applied) {
      setError(tr('无法更新组件库，请检查引用或先完成当前操作'))
      setErrorSource('import')
      return
    }
    if (pending.existing.installedDigest) clearSketchLibraryWorkingId(pending.existing.id, pending.existing.installedDigest)
    if (pending.existing.record?.digest) clearSketchLibraryWorkingId(pending.existing.id, pending.existing.record.digest)
    setPendingUpdate(undefined)
    setNotice(tr('组件库已更新'))
  }

  return (
    <>
    <section className="sketch-libraries-manager" aria-label={tr('组件库')} data-compact={compact || undefined}>
      <div className="dialog-toolbar">
        <button type="button" className="dialog-btn primary" disabled={busy} onClick={() => chooseFile('new')}>
          {tr('添加组件库…')}
        </button>
        <HostFileInput
          ref={picker}
          hidden
          data-testid="sketch-library-file-input"
          accept=".sketch,.fdlib,.fig,.fd"
          aria-label={tr('选择组件库文件')}
          onFiles={files => {
            const file = files[0]
            if (file) void importFile(file)
          }}
        />
        {notice && <span role="status" className="dialog-status-note">{notice}</span>}
      </div>
      {error && <p role="alert" className="dialog-status-note">{error}</p>}
      {!entries.length && (
        <p className="dialog-status-note">
          {tr('还没有组件库。添加本地组件库文件（.fdlib / .fig / .fd / .sketch）后可在新文档中自动使用。')}
        </p>
      )}
      {entries.length > 0 && (
        <div className="dialog-list">
          {entries.map(entry => {
            const record = entry.record
            const source = librarySource(editor, entry.id) ?? (record ? sketchLibrarySourceFile(entry.id, record.digest) : undefined)
            const availableFile = source?.file
            const newerRelease = !!entry.installedDigest && !!record && record.digest !== entry.installedDigest
            const updateAvailable = newerRelease || (!!record && !!availableFile && sketchLibraryHasUpdate(record, {
              size: availableFile.size,
              lastModified: availableFile.lastModified,
            }))
            const referenced = !!entry.installedDigest && libraryIsReferenced(doc, entry.id)
            const hasEditSource = !!(source && (source.file || source.workingId)) || !!record?.packageJson
            return (
              <div className="local-file-row sketch-library-row" data-library-id={entry.id} key={entry.id}>
                <div className="sketch-library-row-main">
                  <LibraryThumbnail entry={entry} record={record} />
                  <strong>{entry.name}</strong>
                  <span className="dialog-badge">
                    {entry.installedDigest ? tr('已安装') : tr('可用')} · v{entry.installedVersion ?? entry.version}
                  </span>
                  {updateAvailable && <span className="dialog-badge" data-update-available>{tr('存在可用更新')}</span>}
                  {record?.sourceName && <small>{record.sourceName}</small>}
                </div>
                {record && (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={record.enabled}
                      aria-label={`${tr('在新建文档中启用')} ${entry.name}`}
                      onChange={event => toggleEnabled(entry, event.currentTarget.checked)}
                    />
                    <span>{tr('在新建文档中启用')}</span>
                  </label>
                )}
                <div className="sketch-library-row-actions">
                  {updateAvailable && entry.installedDigest && (
                    <button
                      type="button"
                      className="dialog-btn primary"
                      data-testid={`sketch-library-update-${entry.id}`}
                      disabled={busy || !record || !sketchLibraryPackage(record.id, record.digest)}
                      onClick={() => openUpdate(entry)}
                    >
                      {tr('更新组件…')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="dialog-btn"
                    disabled={busy}
                    onClick={() => chooseFile(entry.id)}
                    title={tr('重新定位组件库文件…')}
                  >
                    {tr('重新定位组件库文件…')}
                  </button>
                  {(entry.installedDigest || record) && (
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={busy || !hasEditSource}
                      onClick={() => editLibrary(editor, { category: 'symbols', library: entry.id, id: '' }, { fromHome: true })}
                    >
                      {tr('编辑组件库')}
                    </button>
                  )}
                  {entry.installedDigest && (
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={busy}
                      title={referenced && !sketchMode ? tr('解除当前文档中的引用后卸载组件库') : undefined}
                      onClick={() => uninstall(entry)}
                    >
                      {referenced && !sketchMode ? tr('解绑并卸载') : tr('卸载组件库')}
                    </button>
                  )}
                  {!entry.installedDigest && record && (
                    <button type="button" className="dialog-btn" disabled={busy} onClick={() => uninstall(entry)}>
                      {tr('从本机组件库移除')}
                    </button>
                  )}
                  {entry.installedDigest && record && (
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={busy}
                      onClick={() => {
                        removeSketchLibrary(entry.id)
                        setNotice(tr('已从本机组件库移除'))
                      }}
                    >
                      {tr('从本机组件库移除')}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {(busy || (error && errorSource === 'import')) && (
        <p className="dialog-status-note" role="status">
          {busy
            ? tr('正在处理组件库…')
            : sketchMode
              ? tr('请选择有效的本地 .sketch 组件库文件')
              : tr('请选择有效的本地组件库文件（.fdlib / .fig / .fd / .sketch）')}
        </p>
      )}
      <p className="dialog-status-note">
        {libraryMessage(locale, '组件库保存在本机；启用的库会自动安装到新文档，并保留外部库的版本、修改时间与内容校验值。',
          'Libraries stay local; enabled libraries install into new documents automatically, keeping each external library version, modification time and content digest.')}
      </p>
    </section>
    {pendingUpdate && (
      <SketchLibraryUpdateDialog
        previous={pendingUpdate.previous}
        next={pendingUpdate.next}
        locale={locale}
        onCancel={() => setPendingUpdate(undefined)}
        onApply={pkg => void applyUpdate(pkg)}
      />
    )}
    </>
  )
}
