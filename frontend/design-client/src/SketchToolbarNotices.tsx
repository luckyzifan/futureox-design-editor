import { useMemo, useState, useSyncExternalStore } from 'react'
import { unmatchedEditableSourceFontUsage } from './font-management'
import { sketchLibraryDisabledForDocument } from './sketch-library-external'
import type { Editor } from './engine'
import { useEditorPanelSlice } from './editor-selectors'
import { clearSketchLibraryWorkingId, sketchLibraryRecords, sketchLibraryUpdates, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { applySketchLibraryUpdatePackage, availableSketchLibraryUpdates } from './sketch-library-updates'
import { SketchLibraryUpdateDialog } from './SketchLibraryUpdateDialog'
import { useSketchLibraryPreferences } from './sketch-library-preferences'

export function SketchToolbarNotices({ editor, locale, onOpenFonts, onOpenLibraries, onOpenComments, hidden = false }: {
  editor: Editor
  locale: 'zh-CN' | 'en'
  onOpenFonts: () => void
  onOpenLibraries: () => void
  onOpenComments?: () => void
  hidden?: boolean
}) {
  const readOnly = useSyncExternalStore(editor.subscribe, () => editor.readOnly, () => editor.readOnly)
  const en = locale === 'en'
  const doc = useEditorPanelSlice(editor, panel => panel.doc)
  const records = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRecords, () => [])
  const missingFontCount = useMemo(() => unmatchedEditableSourceFontUsage(doc).length, [doc])
  const { autoUpdate } = useSketchLibraryPreferences()
  const libraryUpdates = useMemo(() => autoUpdate && !readOnly
    ? sketchLibraryUpdates(doc.designSystem?.libraries).filter(item => !sketchLibraryDisabledForDocument(doc, item.id))
    : [], [doc, records, autoUpdate, readOnly])
  const availableUpdate = useMemo(() => libraryUpdates.length ? availableSketchLibraryUpdates(doc)[0] : undefined, [doc, libraryUpdates])
  const [updateOpen, setUpdateOpen] = useState(false)
  const commentCount = useMemo(() => (doc.reviews ?? []).filter(review => review.kind === 'comment' && !review.resolved).length, [doc])
  if (hidden || (!missingFontCount && !libraryUpdates.length && !(commentCount && onOpenComments))) return null
  return (
    <div className="sketch-toolbar-notices">
      {missingFontCount > 0 && (
        <button
          type="button"
          className="header-missing-fonts-badge"
          data-testid="header-missing-fonts-badge"
          title={en ? `${missingFontCount} missing font(s) — click to replace` : `${missingFontCount} 个缺失字体 — 点击替换`}
          onClick={onOpenFonts}
        >
          {en ? `Missing fonts (${missingFontCount})` : `缺失字体 (${missingFontCount})`}
        </button>
      )}
      {libraryUpdates.length > 0 && (
        <button
          type="button"
          className="header-library-updates-badge"
          data-testid="header-library-updates-badge"
          title={en ? `${libraryUpdates.length} library update(s) available` : `${libraryUpdates.length} 个组件库有可用更新`}
          onClick={() => {
            if (availableUpdate) setUpdateOpen(true)
            else onOpenLibraries()
          }}
        >
          {en ? `Library updates (${libraryUpdates.length})` : `组件库更新 (${libraryUpdates.length})`}
        </button>
      )}
      {updateOpen && availableUpdate && (
        <SketchLibraryUpdateDialog
          previous={availableUpdate.previous}
          next={availableUpdate.next}
          locale={locale}
          onCancel={() => setUpdateOpen(false)}
          onApply={pkg => {
            if (editor.readOnly || sketchLibraryDisabledForDocument(doc, pkg.id)) return
            const applied = applySketchLibraryUpdatePackage(editor, doc, pkg, { locale })
            if (applied) {
              clearSketchLibraryWorkingId(availableUpdate.id, availableUpdate.installedDigest)
              editor.notify(en ? 'Library components updated' : '组件库组件已更新', { key: 'sketchLibraryUpdated' })
            }
            setUpdateOpen(false)
          }}
        />
      )}
      {commentCount > 0 && onOpenComments && (
        <button
          type="button"
          className="header-comments-badge"
          data-testid="header-comments-badge"
          aria-label={en ? `Comments (${commentCount} open)` : `评论（${commentCount} 条未解决）`}
          title={en ? `${commentCount} open comment(s)` : `${commentCount} 条未解决评论`}
          onClick={onOpenComments}
        >
          {en ? `Comments (${commentCount})` : `评论 (${commentCount})`}
        </button>
      )}
    </div>
  )
}
