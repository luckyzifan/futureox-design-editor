import { ChevronRight, Component as ComponentIcon, Folder, LogIn } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { ActionContextMenu } from './ActionContextMenu'
import { deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { allParents } from './geometry'
import { isProtectedPage } from './protected-node'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { SketchLibraryActions } from './SketchLibraryActions'
import { assetLink, editLibrary } from './sketch-library-links'
import { sketchAssetDisabled } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { sketchCssAttributes } from './automation/export'
import { desktopBridge } from './desktop'
import { ConfirmAssetRemoval } from './ConfirmAssetRemoval'
import { canManageAssets, copyAssets, removeAssets } from './sketch-asset-actions'
import { family, switchVariant as switchComponentVariant } from './components'
import { variantMembers } from './sketch-variants'
import { AssetField, SketchAssetInspector, type AssetPreviewBackdrop } from './SketchAssetInspector'
import { colorCopyValueFormats, formatColorCopyValue, rememberColorCopyFormat, writeClipboardText } from './color-copy-value'
import { assetPage, SketchAssetPreview } from './SketchAssetPreview'
import { sketchAssetVariants } from './sketch-variants'
import type { SketchComponentCategory } from './SketchComponentsView'
import { SketchCategoryGlyph, type SketchComponentsViewMode } from './sketch-component-categories'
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
const ASSET_VIRTUAL_THRESHOLD = 30
const ASSET_SECTION_HEADER_HEIGHT = 44
const ASSET_ITEM_ROW_HEIGHT = 340
const ASSET_LIST_ITEM_ROW_HEIGHT = 64
const ASSET_VIRTUAL_OVERSCAN_PX = 320
const ASSET_DEFAULT_COLUMNS = 3

function assetColumnCount(width: number, list = false): number {
  if (list) return 1
  if (!(Number.isFinite(width) && width > 0)) return ASSET_DEFAULT_COLUMNS
  const tile = 265
  const gap = 40
  return Math.max(1, Math.floor((width + gap) / (tile + gap)))
}

function rowAtOffset(offsets: readonly number[], y: number): number {
  let low = 0
  let high = Math.max(0, offsets.length - 2)
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (offsets[mid] <= y) low = mid
    else high = mid - 1
  }
  return low
}

export function SketchAssetBrowser({
  editor,
  doc,
  items: sourceItems,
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
  insertMany,
  returnToCanvas,
  initialAssetId,
  sourceFilter,
  viewMode,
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
  insertMany?: (items: Asset[]) => void
  returnToCanvas: () => void
  initialAssetId?: string
  sourceFilter?: ReactNode
  viewMode?: SketchComponentsViewMode
}) {
  const libraryRevision = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const items = useMemo(
    () => sourceItems.filter(item => !sketchAssetDisabled(doc, category, item.id)),
    [sourceItems, doc, category, libraryRevision],
  )
  const t = (zh: string, english: string) => (en ? english : zh)
  const list = useRef<HTMLDivElement>(null)
  const name = useRef<HTMLInputElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [columns, setColumns] = useState(ASSET_DEFAULT_COLUMNS)
  const [viewportHeight, setViewportHeight] = useState(480)
  const [fallbackCompact, setFallbackCompact] = useState(false)
  const compact = viewMode ? viewMode === 'list' : fallbackCompact
  const [revealRequest, setRevealRequest] = useState<{ id: string } | null>(null)
  const pendingFocus = useRef<string | null>(null)
  const folderName = useRef<HTMLInputElement>(null)
  const dragged = useRef<{ snapshot: DesignDocument; items: Asset[] } | null>(null)
  const [folder, setFolder] = useState('')
  const [previewBackdrop, setPreviewBackdrop] = useState<AssetPreviewBackdrop>('app')
  const [variantPreview, setVariantPreview] = useState<{ assetId: string; variantId?: string }>()
  const [hoverPreview, setHoverPreview] = useState<{ assetId: string; variantId: string }>()
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; path: string }>()
  const [dragOver, setDragOver] = useState<string>()
  const folderDrag = useRef<string | null>(null)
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
  const parents = useMemo(() => allParents(doc), [doc])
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
  const visible = useMemo(() => sections.flatMap(([, rows]) => rows), [sections])
  const visibleIndex = useMemo(() => new Map(visible.map((item, index) => [item.id, index])), [visible])
  const selectedIds = new Set(selected)
  const targets = visible.filter(a => selectedIds.has(a.id))
  const readOnly = !!editor?.readOnly
  const pageProtected = !!editor && isProtectedPage(editor.state.doc, editor.state.page)
  const editableRows = (rows: Asset[]) =>
    readOnly ? [] : rows.filter(a => editableAsset(doc, category, a.id)?.name === a.name)
  const canEdit = (rows: Asset[]) =>
    !!editor && !readOnly && rows.length > 0 && rows.every(a => editableAsset(doc, category, a.id)?.name === a.name)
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
    if (!editor || editor.authoredDocument !== doc || !editor.switchPage(assetPage(doc, item.id, parents))) return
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
      const ids = action.slice(7).split(',').filter(Boolean)
      const found = [...new Set(ids)]
        .map(id => items.find(a => a.id === id))
        .filter((item): item is Asset => !!item)
      if (!found.length) return false
      let path = directory(found[0].name)
      while (path && !found.every(item => within(item.name, path))) path = directory(path)
      setFolder(path)
      setExpanded(previous => {
        const next = new Set(previous)
        for (let dir = path; dir; dir = directory(dir)) next.add(dir)
        return next
      })
      setSelected(found.map(item => item.id))
      setAnchor(found[0].id)
      setRevealRequest({ id: found[0].id })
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
      } else if (!targets.length && parent && editableRows(items.filter(a => within(a.name, parent))).length)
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
    } else if (action === 'undo') {
      if (!readOnly) editor.undo()
    } else if (action === 'redo') {
      if (!readOnly) editor.redo()
    } else return false
    return true
  }
  async function copyCss(items: Asset[]) {
    if (!editor || !items.length) return false
    const texts: string[] = []
    const slug = (name: string) => leaf(name).trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-').replace(/^-+|-+$/g, '') || 'asset'
    for (const item of items) {
      const className = slug(item.name)
      if (category === 'color') {
        const c = item.color && colorFields(item.color, doc.colorManagement?.documentSpace)
        const value = c
          ? (c.space === 'display-p3'
              ? `color(display-p3 ${c.channels.map(n => +n.toFixed(6)).join(' ')}${c.alpha < 1 ? ` / ${+c.alpha.toFixed(6)}` : ''})`
              : c.alpha < 1
                ? `rgba(${c.bytes[0]}, ${c.bytes[1]}, ${c.bytes[2]}, ${+c.alpha.toFixed(4)})`
                : '#' + c.hex)
          : item.color ?? '#000000'
        texts.push(`.${className} {\n  color: ${value};\n}`)
      } else if (category === 'layer' || category === 'text') {
        const style = doc.designSystem?.styles[item.id]
        const lines: string[] = []
        if (style?.kind === 'text' && style.value && typeof style.value === 'object') {
          const value = style.value as Record<string, unknown>
          if (typeof value.fontFamily === 'string') lines.push(`font-family: ${value.fontFamily};`)
          if (typeof value.fontSize === 'number') lines.push(`font-size: ${value.fontSize}px;`)
          if (typeof value.color === 'string') lines.push(`color: ${value.color};`)
        } else {
          const paints = Array.isArray(style?.value) ? style.value as Array<{ color?: string; opacity?: number; visible?: boolean }> : []
          const paintRow = paints.find(row => row.visible !== false && typeof row.color === 'string')
          if (paintRow?.color) lines.push(`background-color: ${paintRow.color};`)
          if (style?.sketchCorners?.radii?.some((n: number) => n > 0)) lines.push(`border-radius: ${style.sketchCorners.radii.map((n: number) => `${n}px`).join(' ')};`)
        }
        texts.push(`.${className} {\n${(lines.length ? lines : ['/* No directly exportable CSS properties */']).map(line => '  ' + line).join('\n')}\n}`)
      } else {
        const node = doc.nodes[item.id]
        if (!node) continue
        const pageId = assetPage(doc, item.id, parents)
        const result = pageId ? sketchCssAttributes(doc, pageId, [item.id], { includeLayoutDimensions: false }) : undefined
        if (result?.text) texts.push(result.text)
        else texts.push(`.${className} {\n  width: ${node.width}px;\n  height: ${node.height}px;\n}`)
      }
    }
    const text = texts.join('\n\n')
    if (!text) return false
    try {
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({ text })
        if (result.status === 'cancelled') return false
        if (result.status !== 'ok') throw new Error(result.message)
      } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
      else return false
      editor.notify(t('已拷贝 CSS 代码', 'Copied CSS code'), { key: 'codeCopied', format: 'css' })
      return true
    } catch (error) {
      editor.notify(error instanceof Error ? error.message : String(error), { key: 'designImportFailed', error: error instanceof Error ? error.message : String(error) })
      return false
    }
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
    setScrollTop(0)
    if (list.current) list.current.scrollTop = 0
  }, [needle])
  useLayoutEffect(() => {
    const host = list.current
    if (!host) return
    const viewRoot = host.closest<HTMLElement>('[data-view-mode], .sketch-components-view')
    let width = 0
    let height = 0
    const update = (nextWidth: number, nextHeight: number) => {
      width = nextWidth
      height = nextHeight
      const nextCompact = viewMode ? viewMode === 'list' : host.closest('[data-view-mode="list"]') !== null
      if (!viewMode) setFallbackCompact(previous => (previous === nextCompact ? previous : nextCompact))
      const nextColumns = assetColumnCount(nextWidth, nextCompact)
      setColumns(previous => (previous === nextColumns ? previous : nextColumns))
      if (nextHeight > 0) setViewportHeight(previous => (previous === nextHeight ? previous : nextHeight))
    }
    const rect = host.clientWidth > 0 && host.clientHeight > 0 ? undefined : host.getBoundingClientRect()
    update(host.clientWidth || rect?.width || 0, host.clientHeight || rect?.height || 0)
    const observers: Array<{ disconnect(): void }> = []
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(entries => {
        const entry = entries[0]
        if (!entry) return
        update(entry.contentRect.width, entry.contentRect.height)
      })
      observer.observe(host)
      observers.push(observer)
    }
    if (!viewMode && viewRoot && typeof MutationObserver === 'function') {
      const observer = new MutationObserver(() => update(width, height))
      observer.observe(viewRoot, { attributes: true, attributeFilter: ['data-view-mode'] })
      observers.push(observer)
    }
    return () => {
      for (const observer of observers) observer.disconnect()
    }
  }, [viewMode, visible.length, needle, folder])
  const layoutColumns = compact ? 1 : columns
  const virtualRows = useMemo(() => {
    type VirtualRow =
      | { kind: 'header'; key: string; path: string; height: number }
      | { kind: 'items'; key: string; height: number; entries: { item: Asset; index: number }[] }
    const rows: VirtualRow[] = []
    const itemRowHeight = compact ? ASSET_LIST_ITEM_ROW_HEIGHT : ASSET_ITEM_ROW_HEIGHT
    let index = 0
    for (const [path, sectionRows] of sections) {
      rows.push({ kind: 'header', key: `header:${path}`, path, height: ASSET_SECTION_HEADER_HEIGHT })
      for (let start = 0; start < sectionRows.length; start += layoutColumns) {
        const chunk = sectionRows.slice(start, start + layoutColumns)
        rows.push({
          kind: 'items',
          key: `items:${path}:${start}`,
          height: itemRowHeight,
          entries: chunk.map(item => ({ item, index: index++ })),
        })
      }
    }
    return rows
  }, [sections, layoutColumns, compact])
  const rowOffsets = useMemo(() => {
    const offsets = new Array<number>(virtualRows.length + 1)
    let offset = 0
    for (let index = 0; index < virtualRows.length; index++) {
      offsets[index] = offset
      offset += virtualRows[index].height
    }
    offsets[virtualRows.length] = offset
    return offsets
  }, [virtualRows])
  const rowByIndex = useMemo(() => {
    const map = new Map<number, number>()
    virtualRows.forEach((row, rowIndex) => {
      if (row.kind === 'items') for (const entry of row.entries) map.set(entry.index, rowIndex)
    })
    return map
  }, [virtualRows])
  const virtualized = visible.length > ASSET_VIRTUAL_THRESHOLD
  const firstRow = virtualized
    ? Math.min(Math.max(0, virtualRows.length - 1), rowAtOffset(rowOffsets, Math.max(0, scrollTop - ASSET_VIRTUAL_OVERSCAN_PX)))
    : 0
  const lastRow = virtualized
    ? Math.min(virtualRows.length, Math.max(firstRow + 1, rowAtOffset(rowOffsets, scrollTop + viewportHeight + ASSET_VIRTUAL_OVERSCAN_PX) + 1))
    : virtualRows.length
  useLayoutEffect(() => {
    if (!revealRequest) return
    const index = visibleIndex.get(revealRequest.id)
    if (index === undefined) return
    if (virtualized) {
      const targetRow = rowByIndex.get(index)
      const host = list.current
      if (targetRow !== undefined && host) {
        const top = rowOffsets[targetRow]
        const bottom = top + virtualRows[targetRow].height
        const viewHeight = Math.max(1, host.clientHeight || viewportHeight)
        if (top < host.scrollTop || bottom > host.scrollTop + viewHeight)
          host.scrollTop = top < host.scrollTop ? top : bottom - viewHeight
        setScrollTop(host.scrollTop)
      }
    }
    pendingFocus.current = revealRequest.id
    setRevealRequest(null)
  }, [revealRequest, visibleIndex, virtualized, rowByIndex, rowOffsets, virtualRows, viewportHeight])
  useLayoutEffect(() => {
    const focusId = pendingFocus.current
    if (!focusId) return
    const host = list.current
    if (!host) return
    const card = [...host.querySelectorAll<HTMLButtonElement>('.asset-select')].find(item => item.dataset.assetId === focusId)
    if (!card) return
    pendingFocus.current = null
    card.focus()
  }, [visible, virtualRows, firstRow, lastRow, columns, scrollTop, revealRequest])

  const branches = new Set(folders.map(directory))
  const shown = (path: string) => {
    for (let p = directory(path); p; p = directory(p)) if (!expanded.has(p)) return false
    return true
  }
  const finishFolder = () => {
    setRenaming(undefined)
    focusList()
  }
  const selectedVariantPreview = targets.length === 1 && variantPreview?.assetId === targets[0].id
    ? variantPreview.variantId
    : undefined
  const canInsert = !readOnly && !pageProtected && (!!editor || category === 'symbols')
  const canInsertSelection = targets.length > 0 && canInsert
  return (
    <div
      className="sketch-asset-body"
      data-view-mode={compact ? 'list' : 'grid'}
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
      {canInsertSelection && (
        <button
          type="button"
          className="asset-new asset-place"
          aria-label={t('置入', 'Insert')}
          title={targets.length > 1
            ? t(`置入 ${targets.length} 个资源`, `Insert ${targets.length} assets`)
            : t('置入', 'Insert')}
          data-color={category === 'color' || undefined}
          data-count={targets.length}
          onClick={() => {
            if (targets.length === 1) insert(targets[0])
            else if (insertMany) insertMany(targets)
            else targets.forEach(item => insert(item))
          }}
        >
          <LogIn size={18} />
          {targets.length > 1 && <span className="asset-place-count" aria-hidden="true">{targets.length}</span>}
        </button>
      )}
      <aside className="sketch-asset-folders">
        <h3>{title}</h3>
        {sourceFilter}
        {(folders.some(path => branches.has(path)) || expanded.size > 0) && (
          <div className="asset-groups-heading">
            <span>{t('资源编组', 'Asset groups')}</span>
            <button type="button" data-testid="collapse-all-groups" aria-label={t('折叠所有编组', 'Collapse All Groups')}
              title={t('折叠所有编组', 'Collapse All Groups')} disabled={!expanded.size}
              onClick={() => setExpanded(new Set())}>{t('折叠所有编组', 'Collapse All Groups')}</button>
          </div>
        )}
        <nav aria-label={t('资源编组', 'Asset groups')}>
          {['', ...folders.filter(shown)].map(path => (
            <div
              key={path}
              className="asset-directory"
              data-active={path === parent || undefined}
              data-drop-target={dragOver === path || undefined}
              style={{ paddingInlineStart: Math.min(8, path.split('/').length - 1) * 14 }}
              onContextMenu={event => {
                if (!path) return
                event.preventDefault()
                setFolderMenu({ x: event.clientX, y: event.clientY, path })
              }}
              onDragOver={e => {
                if (dragged.current || folderDrag.current) {
                  e.preventDefault()
                  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
                  if (dragOver !== path) setDragOver(path)
                }
              }}
              onDragLeave={e => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(previous => previous === path ? undefined : previous)
              }}
              onDrop={e => {
                const drag = dragged.current
                if (drag && drag.snapshot === doc) {
                  e.preventDefault()
                  dragged.current = null
                  setDragOver(undefined)
                  move(drag.items, path)
                  return
                }
                const movingFolder = folderDrag.current
                if (movingFolder && movingFolder !== path && !within(path, movingFolder)) {
                  e.preventDefault()
                  folderDrag.current = null
                  setDragOver(undefined)
                  const rows = editableRows(items.filter(a => within(a.name, movingFolder)))
                  if (!editor || !rows.length) return
                  const targetParent = within(movingFolder, path) ? path : path
                  const nextPath = joined(targetParent, leaf(movingFolder))
                  if (renameAssets(editor, doc, category, rows, a => nextPath + a.name.slice(movingFolder.length))) {
                    if (folder === movingFolder || within(folder, movingFolder)) setFolder(nextPath + folder.slice(movingFolder.length))
                  }
                }
              }}
            >
              {path && branches.has(path) && (
                <button
                  className="asset-chevron"
                  type="button"
                  aria-label={path}
                  aria-expanded={expanded.has(path)}
                  onClick={event => {
                    const next = new Set(expanded)
                    if (event.altKey) {
                      const descendants = folders.filter(item => item === path || within(item, path))
                      const allOpen = descendants.every(item => next.has(item))
                      for (const item of descendants) {
                        if (allOpen) next.delete(item)
                        else next.add(item)
                      }
                    } else if (!next.delete(path)) next.add(path)
                    setExpanded(next)
                  }}
                >
                  <ChevronRight size={12} />
                </button>
              )}
              {path && path === renaming ? (
                <div onBlur={event => { if (!deferBlurForEditableContextMenu(event, () => setRenaming(undefined))) setRenaming(undefined) }}>
                  <AssetField
                    field={folderName}
                    label={t('编组名称', 'Group name')}
                    value={leaf(path)}
                    finish={finishFolder}
                    commit={value => {
                      const prefix = joined(directory(path), value)
                      const rows = editableRows(items.filter(a => within(a.name, path)))
                      if (
                        !editor ||
                        !rows.length ||
                        !renameAssets(
                          editor,
                          doc,
                          category,
                          rows,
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
                    setScrollTop(0)
                    if (list.current) list.current.scrollTop = 0
                  }}
                  onDoubleClick={() => {
                    if (path && editableRows(items.filter(a => within(a.name, path))).length) setRenaming(path)
                  }}
                  draggable={!!path && editableRows(items.filter(a => within(a.name, path))).length > 0}
                  onDragStart={event => {
                    if (!path) return
                    folderDrag.current = path
                    if (event.dataTransfer) {
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('application/x-futureox-folder', path)
                    }
                  }}
                  onDragEnd={() => {
                    folderDrag.current = null
                    setDragOver(undefined)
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
      {(() => {
        const renderAssetItem = (item: Asset, index: number) => {
          const c = item.color && colorFields(item.color, doc.colorManagement?.documentSpace)
          const assetNode = doc.nodes[item.id]
          const variantSet = category === 'symbols' && assetNode?.component
            ? family(doc, item.id, parents) : undefined
          const isVariant = !!variantSet?.componentSet
          const variantEntries = assetNode?.component ? Object.entries(assetNode.component.variants) : []
          const variantInfo = category === 'symbols' ? sketchAssetVariants(doc, item.id, parents) : undefined
          const variantCount = variantInfo && variantInfo.members.length > 1 ? variantInfo.members.length : undefined
          const override = selectedVariantPreview && targets.length === 1 && item.id === targets[0].id &&
            variantInfo?.members.includes(selectedVariantPreview)
            ? selectedVariantPreview
            : undefined
          const hovered = variantInfo && hoverPreview?.assetId === item.id && variantInfo.members.includes(hoverPreview.variantId)
            ? hoverPreview.variantId
            : undefined
          const activePreviewVariant = override ?? hovered
          const hoverVariant = (clientX: number, currentTarget: HTMLElement) => {
            if (!variantInfo || variantInfo.members.length < 2) return
            const rect = currentTarget.getBoundingClientRect()
            if (!(rect.width > 0)) return
            const ratio = Math.max(0, Math.min(0.999999, (clientX - rect.left) / rect.width))
            const next = variantInfo.members[Math.min(variantInfo.members.length - 1, Math.floor(ratio * variantInfo.members.length))]
            setHoverPreview(previous => (
              previous?.assetId === item.id && previous.variantId === next ? previous : { assetId: item.id, variantId: next }
            ))
          }
          const clearHover = () => setHoverPreview(previous => (previous?.assetId === item.id ? undefined : previous))
          return (
            <li key={item.id}>
              <button
                className="asset-select"
                type="button"
                aria-label={item.name}
                aria-pressed={selectedIds.has(item.id)}
                data-asset-id={item.id}
                data-asset-index={index}
                onClick={e => choose(item, e.shiftKey, e.metaKey || e.ctrlKey)}
                onDoubleClick={() => (source || assetLink(doc, category, item.id) ? reveal(item) : name.current?.focus())}
                draggable={canEdit([item])}
                onDragStart={e => {
                  const rows = selectedIds.has(item.id) ? targets : [item]
                  if (!canEdit(rows)) {
                    e.preventDefault()
                    return
                  }
                  dragged.current = { snapshot: doc, items: rows }
                  if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('application/x-futureox-asset', item.id)
                  }
                }}
                onDragEnd={() => {
                  dragged.current = null
                  setDragOver(undefined)
                }}
                onContextMenu={e => {
                  e.preventDefault()
                  if (!selectedIds.has(item.id)) choose(item)
                  setMenu({ x: e.clientX, y: e.clientY })
                }}
              >
                <span
                  className="asset-preview"
                  data-preview-backdrop={previewBackdrop}
                  data-variant-count={variantCount}
                  data-variant-id={activePreviewVariant ?? (variantCount ? item.id : undefined)}
                  data-variant-index={variantInfo && variantCount
                    ? Math.max(0, variantInfo.members.indexOf(activePreviewVariant ?? item.id))
                    : undefined}
                  onPointerMove={event => hoverVariant(event.clientX, event.currentTarget)}
                  onMouseMove={event => hoverVariant(event.clientX, event.currentTarget)}
                  onPointerEnter={event => hoverVariant(event.clientX, event.currentTarget)}
                  onMouseEnter={event => hoverVariant(event.clientX, event.currentTarget)}
                  onPointerLeave={clearHover}
                  onMouseLeave={clearHover}
                  onPointerOut={event => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearHover()
                  }}
                  onMouseOut={event => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearHover()
                  }}
                >
                  <SketchAssetPreview doc={doc} item={item} category={category} icon={icon} parents={parents} backdrop={previewBackdrop === 'app' ? undefined : previewBackdrop} variantId={activePreviewVariant}
                    onVariantHover={variantId => {
                      if (!variantId) {
                        clearHover()
                        return
                      }
                      setHoverPreview(previous => (
                        previous?.assetId === item.id && previous.variantId === variantId ? previous : { assetId: item.id, variantId }
                      ))
                    }} />
                </span>
                {isVariant && <span className="asset-variant-icon" data-testid={`asset-variant-icon-${item.id}`}
                  aria-label={t('变体','Variant')} title={t('变体','Variant')}><ComponentIcon size={13} /></span>}
                <span className="asset-name">{leaf(item.name)}</span>
                {isVariant && variantEntries.length > 0 && <span className="asset-variant-properties"
                  data-testid={`asset-variant-properties-${item.id}`}>
                  {variantEntries.map(([key, value]) => `${key}: ${value}`).join(' · ')}
                </span>}
                <small>{c ? '#' + c.hex + ' — ' + c.percent + '%' : item.detail}</small>
              </button>
              {actions(item)}
            </li>
          )
        }
        return (
          <div
            id={id + '-panel'}
            role="tabpanel"
            aria-labelledby={id + '-' + category}
            ref={list}
            className="sketch-asset-list"
            data-view-mode={compact ? 'list' : 'grid'}
            tabIndex={0}
            onScroll={e => { if (virtualized) setScrollTop(e.currentTarget.scrollTop) }}
            onClick={e => {
              if (!(e.target as HTMLElement).closest('li')) clear()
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
              const activeElement = globalThis.document.activeElement
              const activeCard = activeElement instanceof Element ? activeElement.closest<HTMLElement>('[data-asset-id]') : null
              const current = activeCard?.dataset.assetId ? visibleIndex.get(activeCard.dataset.assetId) ?? -1 : -1
              let next =
                e.key === 'End'
                  ? visible.length - 1
                  : e.key === 'Home' || current < 0
                    ? 0
                    : e.key === 'ArrowLeft' || e.key === 'ArrowRight'
                      ? current + (e.key === 'ArrowRight' ? 1 : -1)
                      : current + (e.key === 'ArrowDown' ? columns : -columns)
              next = Math.max(0, Math.min(visible.length - 1, next))
              e.preventDefault()
              choose(visible[next], e.shiftKey)
              const focusId = visible[next].id
              if (virtualized) {
                const targetRow = rowByIndex.get(next)
                const host = list.current
                if (targetRow !== undefined && host) {
                  const top = rowOffsets[targetRow]
                  const bottom = top + virtualRows[targetRow].height
                  const viewHeight = Math.max(1, host.clientHeight || viewportHeight)
                  if (top < host.scrollTop) host.scrollTop = top
                  else if (bottom > host.scrollTop + viewHeight) host.scrollTop = bottom - viewHeight
                  setScrollTop(host.scrollTop)
                }
              }
              const host = list.current
              const card = host ? [...host.querySelectorAll<HTMLButtonElement>('.asset-select')].find(item => item.dataset.assetId === focusId) : undefined
              if (card) card.focus()
              else pendingFocus.current = focusId
            }}
          >
            {!visible.length && (
              <div className="sketch-asset-empty" data-testid="sketch-asset-empty">
                <div className="sketch-asset-empty-icon" data-testid="sketch-asset-empty-icon" aria-hidden="true">
                  <SketchCategoryGlyph category={category} size={48} />
                </div>
                {category === 'symbols' && !needle ? (
                  <>
                    <p className="sketch-asset-empty-title">{t('没有组件', 'No Components')}</p>
                    <p className="muted sketch-asset-empty-hint">{t('本文档不包含任何组件。您可以在画布上创建。', 'This document does not contain any Components. You can create them on the Canvas.')}</p>
                    <button
                      type="button"
                      className="sketch-asset-empty-action"
                      data-testid="sketch-assets-go-to-canvas"
                      onClick={returnToCanvas}
                    >
                      {t('转到画布', 'Go to Canvas')}
                    </button>
                  </>
                ) : !needle ? (
                  <>
                    <p className="sketch-asset-empty-title">
                      {category === 'text' ? t('没有文本样式', 'No Text Styles')
                        : category === 'layer' ? t('没有图层样式', 'No Layer Styles')
                          : category === 'color' ? t('没有颜色变量', 'No Color Variables')
                            : category === 'frames' ? t('没有画框模板', 'No Frame Templates')
                              : t('没有图形模板', 'No Graphic Templates')}
                    </p>
                    <p className="muted sketch-asset-empty-hint">{empty}</p>
                  </>
                ) : (
                  <p className="muted">{empty}</p>
                )}
              </div>
            )}
            {virtualized ? (
              <div className="asset-virtual-rows" style={{ position: 'relative', height: rowOffsets[virtualRows.length] }}>
                {virtualRows.slice(firstRow, lastRow).map((row, offset) => {
                  const rowIndex = firstRow + offset
                  if (row.kind === 'header') {
                    return (
                      <section key={row.key} style={{ position: 'absolute', top: rowOffsets[rowIndex], left: 0, right: 0, height: row.height }}>
                        {row.path && <h3 style={{ margin: 0 }}>{row.path}</h3>}
                      </section>
                    )
                  }
                  return (
                    <section key={row.key} style={{ position: 'absolute', top: rowOffsets[rowIndex], left: 0, right: 0, height: row.height }}>
                      <ul data-list-mode={compact || undefined} style={compact ? {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                        listStyle: 'none',
                        margin: 0,
                        padding: 0,
                      } : {
                        display: 'grid',
                        gridTemplateColumns: compact ? 'minmax(0, 1fr)' : `repeat(${columns}, minmax(0, 1fr))`,
                        gap: compact ? '4px' : '26px 40px',
                        listStyle: 'none',
                        margin: 0,
                        padding: 0,
                      }}>
                        {row.entries.map(({ item, index }) => renderAssetItem(item, index))}
                      </ul>
                    </section>
                  )
                })}
              </div>
            ) : sections.map(([path, rows]) => (
              <section key={path}>
                {path && <h3>{path}</h3>}
                <ul data-list-mode={compact || undefined} style={compact ? {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  listStyle: 'none',
                  margin: 0,
                  padding: 0,
                } : undefined}>
                  {rows.map(item => renderAssetItem(item, visibleIndex.get(item.id) ?? 0))}
                </ul>
              </section>
            ))}
          </div>
        )
      })()}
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
        previewBackdrop={previewBackdrop}
        onPreviewBackdrop={setPreviewBackdrop}
        reveal={targets.length === 1 && (source || assetLink(doc, category, targets[0].id)) ? () => reveal(targets[0]) : undefined}
        variantPreviewId={selectedVariantPreview}
        onVariantPreview={variantId => {
          if (targets.length !== 1) return
          setVariantPreview({ assetId: targets[0].id, ...(variantId ? { variantId } : {}) })
        }}
        describe={value => !!editor && describeAssets(editor, doc, category, targets, value)}
        rename={value =>
          !!editor && renameAssets(editor, doc, category, targets, a => joined(directory(a.name), value))
        }
      >
        {editor && category === 'symbols' && targets.length === 1 && (() => {
          const target = doc.nodes[targets[0].id]
          const variantSet = target?.component ? family(doc, target.id, parents) : undefined
          if (!variantSet?.componentSet) return null
          const members = variantMembers(doc, variantSet)
          const defaultMember = members.length ? doc.nodes[members[0]] : undefined
          const defaultComponent = defaultMember?.component
          if (!defaultComponent) return null
          const resetLabel = en ? 'Reset to default variant' : '重置为默认变体'
          return <button type="button" data-testid="sketch-asset-reset-default-variant"
            aria-label={resetLabel} disabled={!editable}
            onClick={() => {
              const instances = editor.topSelection().filter(id => !!doc.nodes[id]?.instance && !doc.nodes[id]?.instanceOrigin)
              if (!instances.length) {
                editor.select([defaultMember.id])
                return
              }
              editor.change('重置为默认变体', draft => {
                for (const id of instances) {
                  const node = draft.nodes[id]
                  const source = node?.instance ? draft.nodes[node.instance.componentId] : undefined
                  if (!source?.component) continue
                  for (const axis of Object.keys(source.component.variants)) {
                    const value = defaultComponent.variants[axis]
                    if (value === undefined) continue
                    switchComponentVariant(draft, id, axis, value, en ? 'en' : 'zh-CN')
                  }
                }
              })
            }}>{resetLabel}</button>
        })()}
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
      {folderMenu && (
        <ActionContextMenu
          label={t('资源编组', 'Asset group')}
          point={folderMenu}
          returnFocus={list.current}
          onClose={() => setFolderMenu(undefined)}
        >
          <button
            type="button"
            role="menuitem"
            disabled={!editableRows(items.filter(a => within(a.name, folderMenu.path))).length}
            onClick={() => {
              const path = folderMenu.path
              setFolderMenu(undefined)
              if (path) setRenaming(path)
            }}
          >
            {t('重命名编组', 'Rename Group')}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!editableRows(items.filter(a => within(a.name, folderMenu.path))).length}
            onClick={() => {
              const path = folderMenu.path
              setFolderMenu(undefined)
              if (!editor || !path) return
              const rows = editableRows(items.filter(a => within(a.name, path)))
              if (!rows.length) return
              if (renameAssets(editor, doc, category, rows, a => joined(directory(directory(a.name)), leaf(a.name)))) {
                setFolder(directory(path))
                focusList()
              }
            }}
          >
            {t('取消编组', 'Ungroup')}
          </button>
        </ActionContextMenu>
      )}
      {menu && (
        <ActionContextMenu
          label={title}
          point={menu}
          returnFocus={list.current}
          onClose={() => setMenu(undefined)}
        >
          {targets.length === 1 && (
            <button type="button" role="menuitem" data-menu-command="asset-insert" disabled={!canInsert}
              onClick={() => { if (!canInsert) return; const item = targets[0]; setMenu(undefined); insert(item) }}>
              {t('置入', 'Insert')}
            </button>
          )}
          {targets.length > 0 && (
            <button type="button" role="menuitem" data-menu-command="asset-copy-css" onClick={() => { void copyCss(targets); setMenu(undefined) }}>
              {t('拷贝 CSS 代码', 'Copy CSS')}
            </button>
          )}
          {targets.length === 1 && (source || assetLink(doc, category, targets[0].id)) && (
            <button type="button" role="menuitem" onClick={() => reveal(targets[0])}>
              {assetLink(doc, category, targets[0].id) ? t('在组件库中打开', 'Open in Library') : t('编辑来源', 'Edit Source')}
            </button>
          )}
          {targets.length === 1 && targets[0].color && colorCopyValueFormats.map(option => (
            <button key={option.value} type="button" role="menuitem" data-menu-command={`copy-value-${option.value}`}
              onClick={() => {
                setMenu(undefined)
                rememberColorCopyFormat(option.value)
                const text = formatColorCopyValue(targets[0].color ?? '', 1, option.value, doc.colorManagement?.documentSpace)
                void writeClipboardText(text).then(
                  () => editor?.notify(t(`已复制 ${text}`, `Copied ${text}`)),
                  (reason) => { if ((reason as Error)?.name !== 'AbortError') editor?.notify(t('无法拷贝颜色', 'Could not copy color')) },
                )
              }}>
              {t('拷贝值', 'Copy Value')} · {option.label}
            </button>
          ))}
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
