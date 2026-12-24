import { useMemo, useSyncExternalStore } from 'react'
import { unmatchedEditableSourceFontUsage } from './font-management'
import type { Editor } from './engine'
import { useEditorPanelSlice } from './editor-selectors'
import { sketchLibraryRecords, sketchLibraryUpdates, subscribeSketchLibraryRegistry } from './sketch-library-registry'

export function SketchToolbarNotices({ editor, locale, onOpenFonts, onOpenLibraries, hidden = false }: {
  editor: Editor
  locale: 'zh-CN' | 'en'
  onOpenFonts: () => void
  onOpenLibraries: () => void
  hidden?: boolean
}) {
  const en = locale === 'en'
  const doc = useEditorPanelSlice(editor, panel => panel.doc)
  const records = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRecords, () => [])
  const missingFontCount = useMemo(() => unmatchedEditableSourceFontUsage(doc).length, [doc])
  const libraryUpdates = useMemo(() => sketchLibraryUpdates(doc.designSystem?.libraries), [doc, records])
  if (hidden || (!missingFontCount && !libraryUpdates.length)) return null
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
          onClick={onOpenLibraries}
        >
          {en ? `Library updates (${libraryUpdates.length})` : `组件库更新 (${libraryUpdates.length})`}
        </button>
      )}
    </div>
  )
}
