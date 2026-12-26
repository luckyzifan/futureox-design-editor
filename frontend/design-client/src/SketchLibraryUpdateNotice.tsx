import { useState, useSyncExternalStore } from 'react'
import { sketchLibraryDisabledForDocument } from './sketch-library-external'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { applySketchLibraryUpdatePackage, availableSketchLibraryUpdates } from './sketch-library-updates'
import { SketchLibraryUpdateDialog } from './SketchLibraryUpdateDialog'
import { clearSketchLibraryWorkingId, subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision } from './sketch-library-registry'
import { useSketchLibraryPreferences } from './sketch-library-preferences'

export function SketchLibraryUpdateNotice({ editor, enabled }: { editor: Editor; enabled: boolean }) {
  const { locale } = useInterfacePreferences()
  const readOnly = useSyncExternalStore(editor.subscribe, () => editor.readOnly, () => editor.readOnly)
  const en = locale === 'en'
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument, () => editor.authoredDocument)
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const [open, setOpen] = useState(false)
  const { autoUpdate } = useSketchLibraryPreferences()
  if (!enabled || !autoUpdate || readOnly) return null
  const updates = availableSketchLibraryUpdates(doc)
  const update = updates[0]
  if (!update) return null
  return (
    <>
      <button
        type="button"
        className="dialog-btn sketch-library-update-notice"
        data-testid="sketch-library-update-notice"
        aria-label={en ? 'Component Updates Available' : '组件更新可用'}
        title={en
          ? `${update.name} v${update.latestVersion} is available (installed v${update.installedVersion})`
          : `${update.name} v${update.latestVersion} 可用（已安装 v${update.installedVersion}）`}
        onClick={() => setOpen(true)}
      >
        {en ? 'Updates Available' : '组件更新可用'}
        {updates.length > 1 ? ` (${updates.length})` : ''}
      </button>
      {open && (
        <SketchLibraryUpdateDialog
          previous={update.previous}
          next={update.next}
          locale={locale}
          onCancel={() => setOpen(false)}
          onApply={pkg => {
            if (editor.readOnly || sketchLibraryDisabledForDocument(doc, pkg.id)) return
            const applied = applySketchLibraryUpdatePackage(editor, doc, pkg, { locale })
            if (applied) {
              clearSketchLibraryWorkingId(update.id, update.installedDigest)
              editor.notify(en ? 'Library components updated' : '组件库组件已更新', { key: 'sketchLibraryUpdated' })
            }
            setOpen(false)
          }}
        />
      )}
    </>
  )
}
