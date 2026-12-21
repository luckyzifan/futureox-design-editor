import { BookOpen, FolderOpen, Ellipsis, CircleArrowOutUpRight, Scaling, Unlink } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { canDetachSketchSymbols, detachSketchSymbols } from './sketch-detach'
import { ActionContextMenu } from './ActionContextMenu'
import { desktopBridge } from './desktop'
import type { Editor } from './engine'
import { installLibrary, prepareSketchLibrary } from './design-system'
import { importFileInWorker } from './import-file-worker'
import { ImportOwner, importStep } from './import-ownership'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import {
  assetLink,
  editLibrary,
  librarySource,
  registerLibrarySource,
  unlinkAsset,
  visitSketchSource,
} from './sketch-library-links'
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
  const { locale, uiMode, sketchPreserveInstanceSize } = useInterfacePreferences()
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const picker = useRef<HTMLInputElement>(null)
  const [owner] = useState(() => new ImportOwner())
  useLayoutEffect(() => {
    owner.activate()
    return () => owner.dispose()
  }, [owner, editor, category, id, uiMode])
  const trigger = useRef<HTMLButtonElement>(null)
  if (uiMode !== 'sketch') return null
  const en = locale === 'en'
  const doc = editor.authoredDocument
  const link = assetLink(doc, category, id)
  if (!link && !instance) return null
  const source = link && librarySource(editor, link.library)
  const unavailable = !!link && !(source && (source.file || source.workingId) && desktopBridge()?.workspace)
  const locateLabel = en ? 'Locate Library…' : '定位组件库文件…'
  async function locate(file: File) {
    if (!link || editor.state.busy || editor.interactionActive) return
    const request = owner.begin(editor)
    const selection = editor.state.selection.join()
    try {
      if (!file.name.toLowerCase().endsWith('.sketch') || file.size > 32 * 1024 * 1024)
        throw Error(en ? 'Invalid library file' : '组件库文件无效')
      const imported = await importStep(request, () =>
        importFileInWorker(file, file.name.slice(0, -7), 'sketch-library', request.signal),
      )
      if (imported.document.id !== link.library)
        throw Error(en ? 'This is a different library.' : '与当前组件库标识不匹配。')
      const p = await importStep(request, () => prepareSketchLibrary(imported.document, doc))
      if (
        editor.authoredDocument !== doc ||
        editor.state.selection.join() !== selection ||
        editor.state.busy ||
        editor.interactionActive ||
        interfacePreference.getSnapshot().uiMode !== 'sketch'
      )
        return
      const changed = editor.change('定位组件库', draft => {
        installLibrary(draft, p)
        const attached = assetLink(draft, category, id)
        if (attached?.library !== p.id || !attached.remote)
          throw Error(en ? 'The source asset is missing.' : '库中找不到来源。')
      })
      if (changed.status === 'rejected') return
      registerLibrarySource(editor, p.id, file, undefined, p)
      editor.notify(en ? 'Library attached.' : '已定位组件库')
    } catch (cause) {
      if (request.isCurrent()) editor.notify(String(cause))
    } finally {
      request.finish()
    }
  }
  const title = link ? (en ? 'Edit in Library' : '在组件库中编辑') : en ? 'Edit Component' : '编辑组件'
  const sizeLabel = en ? 'Preserve dimensions when replacing' : '替换时保留当前尺寸'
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
      {instance && (
        <button
          type="button"
          aria-label={sizeLabel}
          title={sizeLabel}
          aria-pressed={sketchPreserveInstanceSize}
          onClick={() => interfacePreference.set({ sketchPreserveInstanceSize: !sketchPreserveInstanceSize })}
        >
          <Scaling size={16} />
        </button>
      )}
      <button
        type="button"
        aria-label={title}
        disabled={unavailable}
        title={unavailable ? (en ? 'The source library cannot be edited' : '无法编辑来源组件库') : `${title} · ${formatShortcutCombo('Mod+Enter', shortcutPlatform())}`}
        onClick={() => (link ? editLibrary(editor, link) : visitSketchSource(editor, id, instance!))}
      >
        {link ? <BookOpen size={16} /> : <CircleArrowOutUpRight size={16} />}
        {!instance && title}
      </button>
      {link && unavailable && desktopBridge()?.workspace && (
        <>
          <input
            hidden
            type="file"
            ref={picker}
            aria-label={locateLabel}
            accept=".sketch"
            onChange={e => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void locate(f)
            }}
          />
          <button
            type="button"
            aria-label={locateLabel}
            title={locateLabel}
            onClick={() => picker.current?.click()}
          >
            <FolderOpen size={16} />
          </button>
        </>
      )}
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
          {(['instance', 'contents'] as const).map(mode => (
            <button
              type="button"
              role="menuitem"
              key={mode}
              disabled={!canDetachSketchSymbols(editor, [instance])}
              onClick={() => {
                setMenu(undefined)
                detachSketchSymbols(editor, mode, [instance])
              }}
            >
              {mode === 'instance'
                ? en
                  ? 'Detach Instance'
                  : '分离实例'
                : en
                  ? 'Detach All Contents'
                  : '分离全部内容'}
              <kbd>{formatShortcutCombo(mode === 'instance' ? 'Mod+Shift+Y' : 'Mod+Alt+Shift+Y', shortcutPlatform())}</kbd>
            </button>
          ))}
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
