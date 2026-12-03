import { BookOpen, Ellipsis, SquarePen, Unlink } from 'lucide-react'
import { useRef, useState } from 'react'
import { ActionContextMenu } from './ActionContextMenu'
import { desktopBridge } from './desktop'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { assetLink, editLibrary, librarySource, unlinkAsset, visitSketchSource } from './sketch-library-links'
import type { SketchComponentCategory } from './SketchComponentsView'

/** A symbol in the embedded table is enough to unlink, never enough to
 * grant access to the file that originally supplied it. */
export function SketchLibraryActions({
  editor,
  category,
  id,
  instance,
  onUnlink,
}: {
  editor: Editor
  category: SketchComponentCategory
  id: string
  instance?: string
  onUnlink?: (id: string) => void
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const trigger = useRef<HTMLButtonElement>(null)
  if (uiMode !== 'sketch') return null
  const en = locale === 'en'
  const doc = editor.authoredDocument
  const link = assetLink(doc, category, id)
  if (!link && !instance) return null
  const file = link && librarySource(editor, link.library)
  const unavailable = !!link && !(file && desktopBridge()?.workspace)
  const title = link ? (en ? 'Edit in Library' : '在组件库中编辑') : en ? 'Edit Component' : '编辑组件'
  const unlinkLabel = en ? 'Unlink from Library' : '与组件库取消关联'
  const unlink = () => {
    setMenu(undefined)
    if (!link) return
    const local = unlinkAsset(editor, doc, link)
    if (local) onUnlink?.(local)
  }
  return (
    <div className="sketch-source-actions">
      {instance && <b>{en ? 'Instance' : '实例'}</b>}
      <button
        type="button"
        aria-label={title}
        disabled={unavailable}
        title={unavailable ? (en ? 'The source library cannot be edited' : '无法编辑来源组件库') : title + ' · ⌘⏎'}
        onClick={() => (link ? editLibrary(editor, link) : visitSketchSource(editor, id, instance!))}
      >
        {link ? <BookOpen size={16} /> : <SquarePen size={16} />}
        {!instance && title}
      </button>
      {!instance && link && (
        <button type="button" title={unlinkLabel} aria-label={unlinkLabel} onClick={unlink}>
          <Unlink size={16} />
        </button>
      )}
      {instance && (
        <button
          ref={trigger}
          type="button"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          aria-label={en ? 'More options' : '更多选项'}
          onClick={e => {
            const button = e.currentTarget.getBoundingClientRect()
            setMenu({ x: button.right, y: button.bottom })
          }}
        >
          <Ellipsis size={17} />
        </button>
      )}
      {instance && menu && (
        <ActionContextMenu
          point={menu}
          label={en ? 'Instance' : '实例'}
          returnFocus={trigger.current}
          onClose={() => setMenu(undefined)}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(undefined)
              editor.detachInstance(instance)
            }}
          >
            {en ? 'Detach Instance' : '分离实例'}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={
              !Object.keys(doc.nodes[instance]?.instance?.overrides ?? {}).length &&
              !Object.keys(doc.nodes[instance]?.instance?.propertyValues ?? {}).length
            }
            onClick={() => {
              setMenu(undefined)
              editor.resetInstance(instance)
            }}
          >
            {en ? 'Reset Overrides' : '重设覆盖'}
          </button>
          {link && (
            <button type="button" role="menuitem" onClick={unlink}>
              {unlinkLabel}
            </button>
          )}
        </ActionContextMenu>
      )}
    </div>
  )
}
