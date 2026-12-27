import { ImportOwner } from './import-ownership'
import { HostFileInput } from './HostFileInput'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { editLibrary, librarySource } from './sketch-library-links'
import { uninstallLibrary, type LibraryPackage } from './design-system'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { desktopBridge } from './desktop'
import { pickedFileSourceToken } from './host-picked-files'
import { shortcutPlatform } from './shortcut-profiles'
import { useSketchLibraryPreferences, writeSketchLibraryPreferences } from './sketch-library-preferences'
import type { DesignDocument } from './model'
import { isProtectedPage, pageDivider } from './fig-document'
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

function revealLibraryLabel(platform: ReturnType<typeof shortcutPlatform>, locale: InterfaceLocale, detailed = false) {
  if (platform === 'mac') {
    return detailed
      ? libraryMessage(locale, '在访达中显示组件库文件', 'Show the library file in Finder')
      : libraryMessage(locale, '在访达中显示', 'Show in Finder')
  }
  if (platform === 'windows') {
    return detailed
      ? libraryMessage(locale, '在文件资源管理器中显示组件库文件', 'Show the library file in File Explorer')
      : libraryMessage(locale, '在文件资源管理器中显示', 'Show in File Explorer')
  }
  return detailed
    ? libraryMessage(locale, '在文件管理器中显示组件库文件', 'Show the library file in File Manager')
    : libraryMessage(locale, '在文件管理器中显示', 'Show in File Manager')
}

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
  const readOnly = useEditorReadOnly(editor)
  const editorBusy = useSyncExternalStore(
    editor.subscribe,
    () => editor.state.busy || editor.interactionActive,
    () => editor.state.busy || editor.interactionActive,
  )
  const records = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRecords, () => EMPTY_RECORDS)
  const platform = shortcutPlatform()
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
  }, [imports])
  const [target, setTarget] = useState<string | 'new'>('new')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errorSource, setErrorSource] = useState<'import' | 'uninstall' | null>(null)
  const [notice, setNotice] = useState('')
  const preferences = useSketchLibraryPreferences()
  const [missing, setMissing] = useState<Record<string, true>>({})
  const [dragActive, setDragActive] = useState(false)
  const updatePreferences = (patch: Parameters<typeof writeSketchLibraryPreferences>[0]) => {
    writeSketchLibraryPreferences(patch)
  }
  useEffect(() => {
    const bridge = desktopBridge()
    const check = bridge?.pickedFileExists
    let alive = true
    const verify = async () => {
      const next: Record<string, true> = {}
      if (check) {
        for (const record of records) {
          if (!record.sourceToken) continue
          try {
            const result = await check({ token: record.sourceToken })
            if (result.status === 'ok' && !result.exists) next[record.id.toLowerCase()] = true
          } catch (failure) { void failure }
        }
      }
      if (alive) setMissing(next)
    }
    void verify()
    return () => { alive = false }
  }, [records])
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
  const visibleEntries = preferences.enabledOnly
    ? entries.filter(entry => entry.record?.enabled !== false)
    : entries
  const actionBlocked = busy || readOnly || editorBusy
  const isActionBlockedNow = () => busy || readOnly || editor.readOnly || editor.state.busy || editor.interactionActive
  const dropLibraryFile = (file: File | undefined) => {
    if (!file || isActionBlockedNow()) return
    imports.invalidate()
    setTarget('new')
    setError('')
    setErrorSource(null)
    void importFile(file, 'new')
  }

  const chooseFile = (id: string | 'new') => {
    if (isActionBlockedNow()) return
    imports.invalidate()
    setTarget(id)
    setError('')
    setErrorSource(null)
    picker.current?.click()
  }

  const importFile = async (file: File, pickedTarget: string | 'new' = target) => {
    if (readOnly || editor.readOnly || editor.state.busy || editor.interactionActive) return
    const request = imports.begin(editor)
    setBusy(true)
    setError('')
    setErrorSource(null)
    setNotice('')
    try {
      const existing = pickedTarget !== 'new' ? entries.find(entry => entry.id.toLowerCase() === pickedTarget.toLowerCase()) : undefined
      if (existing?.installedDigest && pickedTarget !== 'new') {
        const prepared = await prepareSketchLibraryFile(editor, file, locale, request, { expectedId: pickedTarget })
        if (!request.isCurrent()) return
        if (prepared.package.digest === existing.installedDigest) {
          applySketchLibraryUpdatePackage(editor, editor.authoredDocument, prepared.package, {
            file,
            locale,
            designSnapshot: prepared.sourceFormat === 'fig' || prepared.sourceFormat === 'fd',
          })
          if (existing.record?.digest) clearSketchLibraryWorkingId(existing.id, existing.record.digest)
          setMissing(previous => { const next = { ...previous }; delete next[existing.id.toLowerCase()]; return next })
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
        expectedId: pickedTarget === 'new' ? undefined : pickedTarget,
      })
      if (!request.isCurrent()) return
      if (existing?.record?.digest) clearSketchLibraryWorkingId(existing.id, existing.record.digest)
      setMissing(previous => { const next = { ...previous }; delete next[result.package.id.toLowerCase()]; if (existing) delete next[existing.id.toLowerCase()]; return next })
      if (pickedTarget === 'new') setNotice(tr('组件库已导入'))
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
    if (!entry.record || isActionBlockedNow()) return
    setSketchLibraryEnabled(entry.id, enabled)
    if (enabled) applyRegisteredSketchLibraries(editor)
  }

  const uninstall = (entry: Entry) => {
    if (isActionBlockedNow()) return
    setError('')
    setErrorSource(null)
    setNotice('')
    if (entry.installedDigest) {
      let done = false
      const library = editor.authoredDocument.designSystem?.libraries[entry.id]
      if (library?.pageId === editor.state.page) {
        const currentDoc = editor.state.doc
        const fallback =
          currentDoc.pages.find(page =>
            page.id !== library.pageId && !pageDivider(page) && !isProtectedPage(currentDoc, page.id),
          ) ??
          currentDoc.pages.find(page =>
            page.id !== library.pageId && !pageDivider(page),
          )
        if (!fallback || !editor.switchPage(fallback.id) || editor.state.page === library.pageId) {
          setError(tr('无法卸载组件库，请检查引用或先完成当前操作'))
          setErrorSource('uninstall')
          return
        }
      }
      if (libraryIsReferenced(editor.authoredDocument, entry.id)) {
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
    if (isActionBlockedNow()) return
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
    if (isActionBlockedNow()) return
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
    setMissing(previous => { const next = { ...previous }; delete next[pkg.id.toLowerCase()]; delete next[pending.existing.id.toLowerCase()]; return next })
    setPendingUpdate(undefined)
    setNotice(tr('组件库已更新'))
  }

  return (
    <>
    <section className="sketch-libraries-manager" aria-label={tr('组件库')} data-compact={compact || undefined}
      data-testid="sketch-libraries-manager" data-drag-active={!readOnly && dragActive || undefined}
      onDragOver={event => {
        if (isActionBlockedNow() || !event.dataTransfer?.types?.includes('Files')) return
        event.preventDefault()
        setDragActive(true)
      }}
      onDragLeave={event => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setDragActive(false)
      }}
      onDrop={event => {
        event.preventDefault()
        setDragActive(false)
        if (isActionBlockedNow()) return
        const files = [...(event.dataTransfer?.files ?? [])]
        const file = files.find(item => /\.sketch$/i.test(item.name)) ?? files[0]
        dropLibraryFile(file)
      }}>
      <div className="dialog-toolbar">
        <button type="button" className="dialog-btn primary" disabled={actionBlocked} onClick={() => chooseFile('new')}>
          {tr('添加组件库…')}
        </button>
        <HostFileInput
          ref={picker}
          hidden
          disabled={actionBlocked}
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
      <div className="sketch-library-filters">
        <label className="check-row">
          <input type="checkbox" data-testid="sketch-libraries-enabled-only" checked={preferences.enabledOnly}
            onChange={event => updatePreferences({ enabledOnly: event.currentTarget.checked })} />
          <span>{libraryMessage(locale, '仅显示已启用', 'Show Enabled Only')}</span>
        </label>
        <label className="check-row">
          <input type="checkbox" data-testid="sketch-libraries-auto-update" checked={preferences.autoUpdate}
            onChange={event => updatePreferences({ autoUpdate: event.currentTarget.checked })} />
          <span>{libraryMessage(locale, '自动更新', 'Auto Update')}</span>
        </label>
      </div>
      <p className="dialog-status-note" data-testid="sketch-libraries-drop-hint">
        {libraryMessage(locale, '可拖入 .sketch 组件库文件以添加。', 'Drop a .sketch library file here to add it.')}
      </p>
      {error && <p role="alert" className="dialog-status-note">{error}</p>}
      {!entries.length && (
        <p className="dialog-status-note">
          {tr('还没有组件库。添加本地组件库文件（.fdlib / .fig / .fd / .sketch）后可在新文档中自动使用。')}
        </p>
      )}
      {entries.length > 0 && visibleEntries.length === 0 && (
        <p className="dialog-status-note">{libraryMessage(locale, '没有已启用的组件库。', 'No enabled libraries.')}</p>
      )}
      {visibleEntries.length > 0 && (
        <div className="dialog-list">
          {visibleEntries.map(entry => {
            const record = entry.record
            const source = librarySource(editor, entry.id) ?? (record ? sketchLibrarySourceFile(entry.id, record.digest) : undefined)
            const availableFile = source?.file
            const newerRelease = !!entry.installedDigest && !!record && record.digest !== entry.installedDigest
            const updateAvailable = preferences.autoUpdate && (newerRelease || (!!record && !!availableFile && sketchLibraryHasUpdate(record, {
              size: availableFile.size,
              lastModified: availableFile.lastModified,
            })))
            const referenced = !!entry.installedDigest && libraryIsReferenced(doc, entry.id)
            const hasEditSource = !!(source && (source.file || source.workingId)) || !!record?.packageJson
            const sourceToken = record?.sourceToken ?? pickedFileSourceToken(source?.file)
            const sourceMissing = !!record && (!!missing[entry.id.toLowerCase()] ||
              (!!record.sourceName && !record.sourceToken && !source?.file))
            return (
              <div className="local-file-row sketch-library-row" data-library-id={entry.id} key={entry.id} data-missing-library={sourceMissing || undefined}>
                <div className="sketch-library-row-main">
                  <LibraryThumbnail entry={entry} record={record} />
                  <strong>{entry.name}</strong>
                  <span className="dialog-badge">
                    {entry.installedDigest ? tr('已安装') : tr('可用')} · v{entry.installedVersion ?? entry.version}
                  </span>
                  {sourceMissing && <span className="dialog-badge" data-missing-library>{libraryMessage(locale, '组件库缺失', 'Missing Library')}</span>}
                  {updateAvailable && <span className="dialog-badge" data-update-available>{tr('存在可用更新')}</span>}
                  {record?.sourceName && <small>{record.sourceName}</small>}
                </div>
                {sourceMissing && (
                  <p role="alert" className="dialog-status-note" data-testid={`sketch-library-missing-${entry.id}`}>
                    {libraryMessage(locale, '组件库缺失：组件库文件已移动或删除，请重新定位以恢复。', 'Missing Library: the library file was moved or deleted. Locate it to recover.')}
                  </p>
                )}
                {record && (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={record.enabled}
                      disabled={actionBlocked}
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
                      disabled={actionBlocked || !record || !sketchLibraryPackage(record.id, record.digest)}
                      onClick={() => openUpdate(entry)}
                    >
                      {tr('更新组件…')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="dialog-btn"
                    data-testid={`sketch-library-reveal-${entry.id}`}
                    disabled={busy || !sourceToken || !desktopBridge()?.revealPickedFile}
                    onClick={() => {
                      if (!sourceToken) return
                      void desktopBridge()?.revealPickedFile?.({ token: sourceToken })
                    }}
                    title={revealLibraryLabel(platform, locale, true)}
                  >
                    {revealLibraryLabel(platform, locale)}
                  </button>
                  <button
                    type="button"
                    className="dialog-btn"
                    data-testid={`sketch-library-relocate-${entry.id}`}
                    disabled={actionBlocked}
                    onClick={() => chooseFile(entry.id)}
                    title={tr('重新定位组件库文件…')}
                  >
                    {tr('重新定位组件库文件…')}
                  </button>
                  {(entry.installedDigest || record) && (
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={actionBlocked || !hasEditSource}
                      onClick={() => {
                        if (isActionBlockedNow()) return
                        editLibrary(editor, { category: 'symbols', library: entry.id, id: '' }, { fromHome: true })
                      }}
                    >
                      {tr('编辑组件库')}
                    </button>
                  )}
                  {entry.installedDigest && (
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={actionBlocked}
                      title={referenced && !sketchMode ? tr('解除当前文档中的引用后卸载组件库') : undefined}
                      onClick={() => uninstall(entry)}
                    >
                      {referenced && !sketchMode ? tr('解绑并卸载') : tr('卸载组件库')}
                    </button>
                  )}
                  {!entry.installedDigest && record && (
                    <button type="button" className="dialog-btn" disabled={actionBlocked} onClick={() => uninstall(entry)}>
                      {tr('从本机组件库移除')}
                    </button>
                  )}
                  {entry.installedDigest && record && (
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={actionBlocked}
                      onClick={() => {
                        if (isActionBlockedNow()) return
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
    {pendingUpdate && !readOnly && (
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
