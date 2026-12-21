import { ChevronRight, Folder, LogIn } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ActionContextMenu } from './ActionContextMenu'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { SketchLibraryActions } from './SketchLibraryActions'
import { assetLink, editLibrary } from './sketch-library-links'
import { ConfirmAssetRemoval } from './ConfirmAssetRemoval'
import { canManageAssets, copyAssets, removeAssets } from './sketch-asset-actions'
import { AssetField, SketchAssetInspector } from './SketchAssetInspector'
import { assetPage, SketchAssetPreview } from './SketchAssetPreview'
import type { SketchComponentCategory } from './SketchComponentsView'
import {
  collator,
  describeAssets,
  colorFields,
  directories,
  directory,
  editableAsset,
  groupPath,
  joined,
  leaf,
  renameAssets,
  within,
  type Asset,
} from './sketch-assets'

export type AssetCommandRef = RefObject<((command: string) => boolean) | null>
const ASSET_RENDER_BATCH = 48

export function SketchAssetBrowser({
  editor,
  doc,
  items,
  category,
  id,
  title,
  icon,
  needle,
  empty,
  en,
  commandRef,
  actions,
  insert,
  returnToCanvas,
  initialAssetId,
  sourceFilter,
}: {
  editor?: Editor
  doc: DesignDocument
  items: Asset[]
  category: SketchComponentCategory
  id: string
  title: string
  icon: ReactNode
  needle: string
  empty: string
  en: boolean
  commandRef?: AssetCommandRef
  actions: (item: Asset) => ReactNode
  insert: (item: Asset) => void
  returnToCanvas: () => void
  initialAssetId?: string
  sourceFilter?: ReactNode
}) {
  const t = (zh: string, english: string) => (en ? english : zh)
  const list = useRef<HTMLDivElement>(null)
  const name = useRef<HTMLInputElement>(null)
  const folderName = useRef<HTMLInputElement>(null)
  const dragged = useRef<{ snapshot: DesignDocument; items: Asset[] } | null>(null)
  const [folder, setFolder] = useState('')
  const [renderLimit, setRenderLimit] = useState(ASSET_RENDER_BATCH)
  const pendingFocus = useRef<string | null>(null)
  const [expanded, setExpanded] = useState(new Set<string>())
  const [renaming, setRenaming] = useState<string>()
  const [selected, setSelected] = useState<string[]>(() => (initialAssetId && items.some(a => a.id === initialAssetId) ? [initialAssetId] : []))
  const [anchor, setAnchor] = useState(() => (initialAssetId && items.some(a => a.id === initialAssetId) ? initialAssetId : ''))
  useEffect(() => {
    if (initialAssetId && items.some(a => a.id === initialAssetId)) {
      setSelected([initialAssetId])
      setAnchor(initialAssetId)
    }
  }, [initialAssetId, items])
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const [removal, setRemoval] = useState<{ doc: DesignDocument; items: Asset[] }>()
  const folders = useMemo(() => directories(items), [items])
  const parent = folders.includes(folder) ? folder : ''
  const sections = useMemo(() => {
    const groups = new Map<string, Asset[]>()
    for (const item of items) {
      if (
        !within(item.name, parent) ||
        !(item.name + ' ' + (item.keywords ?? '') + ' ' + (item.detail ?? '')).toLocaleLowerCase().includes(needle)
      )
        continue
      const path = directory(item.name)
      if (!groups.has(path)) groups.set(path, [])
      groups.get(path)!.push(item)
    }
    for (const group of groups.values()) group.sort((a, b) => collator.compare(leaf(a.name), leaf(b.name)))
    return [...groups].sort(([a], [b]) => collator.compare(a, b))
  }, [parent, items, needle])
  const visible = sections.flatMap(([, rows]) => rows)
  const renderedCount = Math.min(visible.length, Math.max(ASSET_RENDER_BATCH, renderLimit))
  const renderedSections: [string, Asset[]][] = []
  {
    let remaining = renderedCount
    for (const [path, rows] of sections) {
      if (remaining <= 0) break
      const renderedRows = rows.slice(0, remaining)
      remaining -= renderedRows.length
      if (renderedRows.length) renderedSections.push([path, renderedRows])
    }
  }
  useEffect(() => {
    setRenderLimit(ASSET_RENDER_BATCH)
    pendingFocus.current = null
  }, [parent, needle, category])
  useLayoutEffect(() => {
    const id = pendingFocus.current
    if (!id) return
    const card = list.current?.querySelector<HTMLButtonElement>(`[data-asset-id="${id}"]`)
    if (!card) return
    pendingFocus.current = null
    card.focus()
  }, [renderedCount])
  const selectedIds = new Set(selected)
  const targets = visible.filter(a => selectedIds.has(a.id))
  const canEdit = (rows: Asset[]) =>
    !!editor && rows.length > 0 && rows.every(a => editableAsset(doc, category, a.id)?.name === a.name)
  const editable = canEdit(targets)
  const local = editable && canManageAssets(doc, category, targets)
  const focusList = () => list.current?.focus({ preventScroll: true })
  const clear = () => {
    setSelected([])
    setAnchor('')
    setMenu(undefined)
  }
  const reveal = (item: Asset) => {
    const link = assetLink(doc, category, item.id)
    if (link && editor) {
      editLibrary(editor, link)
      return
    }
    if (!editor || editor.authoredDocument !== doc || !editor.switchPage(assetPage(doc, item.id))) return
    editor.select([item.id])
    returnToCanvas()
    editor.requestReveal([item.id])
  }
  const source = category === 'symbols' || category === 'frames' || category === 'graphics'
  function choose(item: Asset, shift = false, add = false) {
    const start = visible.findIndex(row => row.id === anchor)
    if (shift && start !== -1) {
      const end = visible.indexOf(item)
      const range = visible.slice(Math.min(start, end), Math.max(start, end) + 1).map(a => a.id)
      setSelected(add ? [...new Set([...selected, ...range])] : range)
    } else {
      setAnchor(item.id)
      setSelected(
        !add
          ? [item.id]
          : selectedIds.has(item.id)
            ? selected.filter(id => id !== item.id)
            : [...selected, item.id],
      )
    }
  }
  function move(rows: Asset[], path: string) {
    if (!editor || !renameAssets(editor, doc, category, rows, a => joined(path, leaf(a.name)))) return
    setSelected(rows.map(a => a.id))
    if (path !== parent && !within(path, parent)) setFolder(path)
    setExpanded(previous => new Set([...previous, directory(path)]))
    focusList()
  }
  function command(action: string) {
    if (action.startsWith('reveal:')) {
      const id = action.slice(7)
      const item = items.find(a => a.id === id)
      if (!item) return false
      setFolder('')
      setSelected([id])
      setAnchor(id)
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLElement>('.asset-select[aria-pressed=true]')?.focus(),
      )
      return true
    }
    if (action === 'edit-selection' && targets.length === 1 && editor) {
      const link = assetLink(doc, category, targets[0].id)
      if (link) editLibrary(editor, link)
      else if (source) reveal(targets[0])
      return true
    }
    if (
      ![
        'select-all',
        'sketch-deselect',
        'duplicate',
        'delete',
        'rename',
        'group',
        'ungroup',
        'undo',
        'redo',
      ].includes(action)
    )
      return false
    if (!editor || editor.interactionActive || editor.state.busy) return true
    setMenu(undefined)
    if (action === 'select-all') setSelected(visible.map(a => a.id))
    else if (action === 'sketch-deselect') clear()
    else if (action === 'duplicate') {
      if (local && copyAssets(editor, doc, category, targets)) {
        clear()
        focusList()
      }
    } else if (action === 'delete') {
      if (local) setRemoval({ doc, items: targets })
    } else if (action === 'rename') {
      if (editable) {
        name.current?.focus()
        name.current?.select()
      } else if (!targets.length && parent && canEdit(items.filter(a => within(a.name, parent))))
        setRenaming(parent)
    } else if (action === 'group') {
      if (editable) move(targets, groupPath(targets, folders, t('编组', 'Group')))
    } else if (action === 'ungroup') {
      if (
        editable &&
        renameAssets(editor, doc, category, targets, a => joined(directory(directory(a.name)), leaf(a.name)))
      ) {
        setFolder(directory(parent))
        focusList()
      }
    } else if (action === 'undo') editor.undo()
    else if (action === 'redo') editor.redo()
    else return false
    return true
  }
  useLayoutEffect(() => {
    if (commandRef) commandRef.current = command
    return () => {
      if (commandRef) commandRef.current = null
    }
  })
  useLayoutEffect(() => {
    folderName.current?.focus()
  }, [renaming])
  useLayoutEffect(() => {
    clear()
    if (list.current) list.current.scrollTop = 0
  }, [needle])

  const branches = new Set(folders.map(directory))
  const shown = (path: string) => {
    for (let p = directory(path); p; p = directory(p)) if (!expanded.has(p)) return false
    return true
  }
  const finishFolder = () => {
    setRenaming(undefined)
    focusList()
  }
  return (
    <div
      className="sketch-asset-body"
      onKeyDown={event => {
        if (
          shortcutTargetOwnsKeyboard(event.target) ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          event.altKey ||
          (event.ctrlKey && event.metaKey)
        )
          return
        const mod = shortcutPlatform() === 'mac' ? event.metaKey : event.ctrlKey
        if (mod && !event.repeat) {
          const action =
            event.code === 'KeyZ'
              ? event.shiftKey
                ? 'redo'
                : 'undo'
              : event.code === 'KeyG'
                ? event.shiftKey
                  ? 'ungroup'
                  : 'group'
                : event.shiftKey
                  ? ''
                  : event.code === 'KeyA'
                    ? 'select-all'
                    : event.code === 'KeyR'
                      ? 'rename'
                      : event.code === 'Enter'
                        ? 'edit-selection'
                        : event.code === 'KeyD'
                          ? 'duplicate'
                          : ''
          if (!action) return
          command(action)
        } else if (!event.metaKey && !event.ctrlKey && event.key === 'Escape') clear()
        else if (
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.repeat &&
          (event.key === 'Backspace' || event.key === 'Delete')
        )
          command('delete')
        else return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {targets.length === 1 && editor && (
        <button
          type="button"
          className="asset-new asset-place"
          aria-label={t('置入', 'Insert')}
          title={t('置入', 'Insert')}
          data-color={category === 'color' || undefined}
          onClick={() => insert(targets[0])}
        >
          <LogIn size={18} />
        </button>
      )}
      <aside className="sketch-asset-folders">
        <h3>{title}</h3>
        {sourceFilter}
        <nav aria-label={t('资源编组', 'Asset groups')}>
          {['', ...folders.filter(shown)].map(path => (
            <div
              key={path}
              className="asset-directory"
              data-active={path === parent || undefined}
              style={{ paddingInlineStart: Math.min(8, path.split('/').length - 1) * 14 }}
              onDragOver={e => {
                if (dragged.current) {
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                }
              }}
              onDrop={e => {
                const drag = dragged.current
                if (!drag || drag.snapshot !== doc) return
                e.preventDefault()
                dragged.current = null
                move(drag.items, path)
              }}
            >
              {path && branches.has(path) && (
                <button
                  className="asset-chevron"
                  type="button"
                  aria-label={path}
                  aria-expanded={expanded.has(path)}
                  onClick={() => {
                    const next = new Set(expanded)
                    if (!next.delete(path)) next.add(path)
                    setExpanded(next)
                  }}
                >
                  <ChevronRight size={12} />
                </button>
              )}
              {path && path === renaming ? (
                <div onBlur={() => setRenaming(undefined)}>
                  <AssetField
                    field={folderName}
                    label={t('编组名称', 'Group name')}
                    value={leaf(path)}
                    finish={finishFolder}
                    commit={value => {
                      const prefix = joined(directory(path), value)
                      if (
                        !editor ||
                        !renameAssets(
                          editor,
                          doc,
                          category,
                          items.filter(a => within(a.name, path)),
                          a => prefix + a.name.slice(path.length),
                        )
                      )
                        return false
                      setFolder(prefix)
                      setRenaming(undefined)
                      return true
                    }}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className="asset-folder"
                  aria-current={parent === path || undefined}
                  title={path || undefined}
                  onClick={() => {
                    setFolder(path)
                    clear()
                    if (list.current) list.current.scrollTop = 0
                  }}
                  onDoubleClick={() => {
                    if (path && canEdit(items.filter(a => within(a.name, path)))) setRenaming(path)
                  }}
                >
                  {path ? <Folder size={16} /> : icon}
                  <span>{path ? leaf(path) : t('所有', 'All ') + (en && title === 'Component' ? 'Components' : title)}</span>
                </button>
              )}
            </div>
          ))}
        </nav>
      </aside>
      <div
        id={id + '-panel'}
        role="tabpanel"
        aria-labelledby={id + '-' + category}
        ref={list}
        className="sketch-asset-list"
        tabIndex={0}
        onClick={e => {
          if (!(e.target as HTMLElement).closest('li')) clear()
        }}
        onScroll={event => {
          const el = event.currentTarget
          if (renderedCount >= visible.length) return
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 160)
            setRenderLimit(count => Math.min(visible.length, Math.max(ASSET_RENDER_BATCH, count) + ASSET_RENDER_BATCH))
        }}
        onKeyDown={e => {
          if (
            e.metaKey ||
            e.ctrlKey ||
            e.altKey ||
            !visible.length ||
            !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)
          )
            return
          const cards = [...list.current!.querySelectorAll<HTMLButtonElement>('.asset-select')]
          const active = globalThis.document.activeElement as HTMLButtonElement | null
          const current = cards.indexOf(active as HTMLButtonElement)
          const logical = visible.findIndex(item => item.id === active?.dataset.assetId)
          const fromIndex = current >= 0 ? current : logical
          let next =
            e.key === 'End'
              ? visible.length - 1
              : e.key === 'Home' || fromIndex < 0
                ? 0
                : fromIndex + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 1)
          if (current >= 0 && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            const from = cards[current].getBoundingClientRect()
            const candidates = cards
              .map((c, index) => ({ index, rect: c.getBoundingClientRect() }))
              .filter(({ rect }) => (e.key === 'ArrowUp' ? rect.top < from.top : rect.top > from.top))
              .sort(
                (a, b) =>
                  Math.abs(a.rect.top - from.top) - Math.abs(b.rect.top - from.top) ||
                  Math.abs(a.rect.left - from.left) - Math.abs(b.rect.left - from.left),
              )
            next = candidates[0]?.index ?? (e.key === 'ArrowDown' && visible.length > cards.length ? current + 1 : current)
          }
          next = Math.max(0, Math.min(visible.length - 1, next))
          e.preventDefault()
          choose(visible[next], e.shiftKey)
          if (cards[next]) cards[next].focus()
          else {
            pendingFocus.current = visible[next].id
            setRenderLimit(limit => Math.max(limit, next + 1))
          }
        }}
      >
        {!visible.length && <p className="muted">{empty}</p>}
        {renderedSections.map(([path, rows]) => (
          <section key={path}>
            {path && <h3>{path}</h3>}
            <ul>
              {rows.map(item => {
                const c = item.color && colorFields(item.color, doc.colorManagement?.documentSpace)
                return (
                  <li key={item.id}>
                    <button
                      className="asset-select"
                      data-asset-id={item.id}
                      type="button"
                      aria-label={item.name}
                      aria-pressed={selectedIds.has(item.id)}
                      onClick={e => choose(item, e.shiftKey, e.metaKey || e.ctrlKey)}
                      onDoubleClick={() => (source ? reveal(item) : name.current?.focus())}
                      draggable={canEdit([item])}
                      onDragStart={e => {
                        const rows = selectedIds.has(item.id) ? targets : [item]
                        if (!canEdit(rows)) {
                          e.preventDefault()
                          return
                        }
                        dragged.current = { snapshot: doc, items: rows }
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('application/x-futureox-asset', item.id)
                      }}
                      onDragEnd={() => {
                        dragged.current = null
                      }}
                      onContextMenu={e => {
                        e.preventDefault()
                        if (!selectedIds.has(item.id)) choose(item)
                        setMenu({ x: e.clientX, y: e.clientY })
                      }}
                    >
                      <span className="asset-preview">
                        <SketchAssetPreview doc={doc} item={item} category={category} icon={icon} />
                      </span>
                      <span className="asset-name">{leaf(item.name)}</span>
                      <small>{c ? '#' + c.hex + ' — ' + c.percent + '%' : item.detail}</small>
                    </button>
                    {actions(item)}
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
        {renderedCount < visible.length && <div className="asset-list-sentinel" aria-hidden="true" />}
      </div>
      <SketchAssetInspector
        key={JSON.stringify(targets.map(a => a.id))}
        items={targets}
        doc={doc}
        editor={editor}
        en={en}
        title={title}
        editable={editable}
        nameRef={name}
        finish={focusList}
        reveal={source && !assetLink(doc, category, targets[0]?.id ?? '') ? () => reveal(targets[0]) : undefined}
        describe={value => !!editor && describeAssets(editor, doc, category, targets, value)}
        rename={value =>
          !!editor && renameAssets(editor, doc, category, targets, a => joined(directory(a.name), value))
        }
      >
        {editor && targets.length === 1 && (
          <SketchLibraryActions
            editor={editor}
            category={category}
            id={targets[0].id}
            onUnlink={id => {
              setSelected([id])
              setAnchor(id)
            }}
          />
        )}
      </SketchAssetInspector>
      {removal && editor && (
        <ConfirmAssetRemoval
          category={category}
          count={removal.items.length}
          en={en}
          close={() => setRemoval(undefined)}
          focus={list.current}
          remove={() => {
            if (!removeAssets(editor, removal.doc, category, removal.items)) return false
            clear()
            return true
          }}
        />
      )}
      {menu && (
        <ActionContextMenu
          label={title}
          point={menu}
          returnFocus={list.current}
          onClose={() => setMenu(undefined)}
        >
          {source && targets.length === 1 && (
            <button type="button" role="menuitem" onClick={() => reveal(targets[0])}>
              {t('编辑来源', 'Edit Source')}
            </button>
          )}
          {[
            ['rename', t('重命名', 'Rename'), formatShortcutCombo('Mod+R', shortcutPlatform())],
            ['group', t('编组', 'Group'), formatShortcutCombo('Mod+G', shortcutPlatform())],
            ['ungroup', t('取消编组', 'Ungroup'), formatShortcutCombo('Mod+Shift+G', shortcutPlatform())],
          ].map(([action, label, key]) => (
            <button
              key={action}
              type="button"
              role="menuitem"
              disabled={!editable || (action === 'ungroup' && targets.every(a => !directory(a.name)))}
              onClick={() => command(action)}
            >
              {label}
              <kbd>{key}</kbd>
            </button>
          ))}
          <button type="button" role="menuitem" disabled={!local} onClick={() => command('duplicate')}>
            {t('复制', 'Duplicate')}
            <kbd>{formatShortcutCombo('Mod+D', shortcutPlatform())}</kbd>
          </button>
          <button type="button" role="menuitem" disabled={!local} onClick={() => command('delete')}>
            {t('删除', 'Delete')}
            <kbd>{formatShortcutCombo('Backspace', shortcutPlatform())}</kbd>
          </button>
        </ActionContextMenu>
      )}
    </div>
  )
}
