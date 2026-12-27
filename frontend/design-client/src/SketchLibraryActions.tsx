import { BookOpen, FolderOpen, Ellipsis, CircleArrowOutUpRight, RotateCcw, Scaling, Unlink } from 'lucide-react'
import { HostFileInput } from './HostFileInput'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { canDetachSketchSymbols, detachSketchSymbols } from './sketch-detach'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { isProtectedPage } from './protected-node'
import { isEffectivelyLocked } from './layer-lock'
import { instanceHasChanges } from './components'
import { ActionContextMenu } from './ActionContextMenu'
import { desktopBridge } from './desktop'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { ImportOwner } from './import-ownership'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { importSketchLibraryFile } from './sketch-library-operations'
import {
  assetLink,
  editLibrary,
  librarySource,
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
  const readOnly = useEditorReadOnly(editor)
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument, () => editor.authoredDocument)
  const page = useSyncExternalStore(editor.subscribe, () => editor.state.page, () => editor.state.page)
  const busyOrActive = useSyncExternalStore(
    editor.subscribe,
    () => editor.state.busy || editor.interactionActive,
    () => editor.state.busy || editor.interactionActive,
  )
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
  const link = assetLink(doc, category, id)
  if (!link && !instance) return null
  const parents = editor.parentMap(doc)
  const instanceBlocked = !!instance && (
    isEffectivelyLocked(doc, instance, parents) ||
    isNodeOnProtectedPage(doc, instance, parents)
  )
  const mutationBlocked = Boolean(
    readOnly || editor.readOnly || busyOrActive || editor.state.busy || editor.interactionActive ||
    (instance ? instanceBlocked : isProtectedPage(doc, page)),
  )
  const isMutationBlockedNow = () => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive || editor.authoredDocument !== doc) return true
    if (instance) {
      const currentParents = editor.parentMap(doc)
      return isEffectivelyLocked(doc, instance, currentParents) || isNodeOnProtectedPage(doc, instance, currentParents)
    }
    return isProtectedPage(doc, editor.state.page)
  }
  const source = link && librarySource(editor, link.library)
  const missingMaster = !!instance && !doc.nodes[id]?.component
  const missingLibrary = (!!link && !source) || missingMaster
  const unavailable = (!!link || missingMaster) && !(
    !!link && source && (source.file || source.workingId || source.packageJson) && desktopBridge()?.workspace
  )
  const linkTargetExists = !!link && (
    category === 'symbols' || category === 'frames' || category === 'graphics'
      ? !!doc.nodes[link.id]
      : true
  )
  const locateLabel = en ? 'Locate Library…' : '定位组件库文件…'
  async function locate(file: File) {
    if (!link || isMutationBlockedNow()) return
    const request = owner.begin(editor)
    const selection = editor.state.selection.join()
    const session = editor.sessionGeneration
    try {
      if (file.size > 32 * 1024 * 1024)
        throw Error(en ? 'Invalid library file' : '组件库文件无效')
      if (!/\.(sketch|fdlib|fig|fd)$/i.test(file.name))
        throw Error(en ? 'Invalid library file' : '组件库文件无效')
      if (
        isMutationBlockedNow() ||
        editor.state.selection.join() !== selection ||
        interfacePreference.getSnapshot().uiMode !== 'sketch'
      )
        return
      const result = await importSketchLibraryFile(editor, file, locale, request, { expectedId: link.library })
      if (
        editor.authoredDocument.id !== doc.id ||
        editor.sessionGeneration !== session ||
        editor.state.selection.join() !== selection ||
        editor.readOnly ||
        editor.state.busy ||
        editor.interactionActive ||
        interfacePreference.getSnapshot().uiMode !== 'sketch'
      )
        return
      const current = editor.authoredDocument
      const installed = Object.entries(current.designSystem?.libraries ?? {})
        .find(([libId]) => libId.toLowerCase() === result.package.id.toLowerCase())
      const attached = assetLink(current, category, id)
      if (!installed || (category === 'symbols' || category === 'frames' || category === 'graphics') &&
          (attached?.library?.toLowerCase() !== result.package.id.toLowerCase() || !attached.remote))
        throw Error(en ? 'The source asset is missing.' : '库中找不到来源。')
      editor.notify(en ? 'Library attached.' : '已定位组件库')
    } catch (cause) {
      if (request.isCurrent()) editor.notify(String(cause))
    } finally {
      request.finish()
    }
  }
  const title = link ? (en ? 'Edit in Library' : '在组件库中编辑') : en ? 'Edit Component' : '编辑组件'
  const sizeLabel = en ? 'Preserve dimensions when replacing' : '替换时保留当前尺寸'
  const resetLabel = en ? 'Reset all overrides' : '重置全部覆盖'
  const hasOverrides = !!instance && instanceHasChanges(doc, instance)
  const canReset = () => {
    if (!instance || !hasOverrides || editor.readOnly || editor.state.busy || editor.interactionActive ||
        editor.authoredDocument !== doc) return false
    const parents = editor.parentMap(doc)
    return !isEffectivelyLocked(doc,instance,parents) && !isNodeOnProtectedPage(doc,instance,parents)
  }
  const unlinkLabel = en ? 'Unlink from Library' : '与组件库取消关联'
  const canUnlink = link
    ? linkTargetExists || (missingMaster && !!instance)
    : missingMaster && !!instance
  const canUnlinkNow = canUnlink && !mutationBlocked
  const unlink = () => {
    setMenu(undefined)
    if (isMutationBlockedNow()) return
    if (!link || !linkTargetExists) {
      if (instance && missingMaster) detachSketchSymbols(editor, 'instance', [instance])
      return
    }
    const local = unlinkAsset(editor, doc, link)
    if (local) onUnlink?.(local)
  }
  return (
    <div className="sketch-source-actions">
      {instance && <b>{en ? 'Instance' : '实例'}</b>}
      {missingLibrary && (
        <b className="sketch-missing-library-badge" data-testid="sketch-missing-library">
          {en ? 'Missing Library' : '缺少组件库'}
        </b>
      )}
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
      {instance && (
        <button
          type="button"
          data-testid="sketch-instance-reset-overrides"
          aria-label={resetLabel}
          title={resetLabel}
          disabled={!canReset()}
          onClick={() => {
            if (!canReset()) return
            setMenu(undefined)
            editor.resetInstance(instance)
          }}
        >
          <RotateCcw size={16} />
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
      {link && unavailable && (
        <>
          <HostFileInput
            hidden
            disabled={mutationBlocked}
            ref={picker}
            aria-label={locateLabel}
            accept=".sketch,.fdlib,.fig,.fd"
            onFiles={files => {
              const f = files[0]
              if (f) void locate(f)
            }}
          />
          <button
            type="button"
            disabled={mutationBlocked}
            aria-label={locateLabel}
            title={locateLabel}
            onClick={() => { if (!isMutationBlockedNow()) picker.current?.click() }}
          >
            <FolderOpen size={16} />
          </button>
        </>
      )}
      {canUnlink && (!instance || missingLibrary) && (
        <button type="button" disabled={!canUnlinkNow} title={unlinkLabel} aria-label={unlinkLabel} onClick={unlink}>
          <Unlink size={16} />
        </button>
      )}
      {instance && missingLibrary && (
        <button
          type="button"
          title={en ? 'Detach Instance' : '分离实例'}
          aria-label={en ? 'Detach Instance' : '分离实例'}
          disabled={!canDetachSketchSymbols(editor, [instance])}
          onClick={() => detachSketchSymbols(editor, 'instance', [instance])}
        >
          <CircleArrowOutUpRight size={16} />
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
            disabled={!canReset()}
            onClick={() => {
              if (!canReset()) return
              setMenu(undefined)
              editor.resetInstance(instance)
            }}
          >
            {en ? 'Reset Overrides' : '重设覆盖'}
          </button>
          {canUnlink && (
            <button type="button" role="menuitem" disabled={!canUnlinkNow} onClick={unlink}>
              {unlinkLabel}
            </button>
          )}
        </ActionContextMenu>
      )}
    </div>
  )
}
