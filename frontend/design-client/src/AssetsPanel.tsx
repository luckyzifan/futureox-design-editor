import { memo, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Folder, LayoutGrid, LibraryBig, List, Search } from 'lucide-react'
import { ActionContextMenu } from './ActionContextMenu'
import type { Editor } from './engine'
import { componentSources, family } from './components'
import { dispatchEditorCommand } from './editor-commands'
import { usePropertyText } from './property-interface-messages'
import { useInterfacePreferences } from './interface-preference'
import { armComponentPlacement, cancelComponentPlacement } from './component-placement'
import { beginComponentDrag, endComponentDrag } from './component-drag'
import { componentPreviewShapes } from './component-chrome'
import { activateTool } from './tool-activation'
import { hasPendingEdits } from './pending-edits'
import type { DesignDocument, DesignNode } from './model'

type AssetGroup = {
  key: string
  name: string
  kind: 'set' | 'folder'
  setId?: string
  items: DesignNode[]
}

const ComponentMiniPreview = memo(function ComponentMiniPreview({ doc, item }: { doc: DesignDocument; item: DesignNode }) {
  const shapes = useMemo(() => componentPreviewShapes(doc, item.id), [doc, item.id])
  const fills = useMemo(() => shapes.map(shape => shape.fill).filter(color => color !== 'none').join(' '), [shapes])
  return (
    <span className="component-asset-preview" data-testid="component-asset-preview" data-preview-fills={fills} aria-hidden="true">
      <svg viewBox={`0 0 ${Math.max(item.width, 1)} ${Math.max(item.height, 1)}`} preserveAspectRatio="xMidYMid meet" focusable="false">
        {shapes.map((shape, index) => <g key={index} transform={`matrix(${shape.matrix.join(' ')})`}>
          {shape.kind === 'ellipse'
            ? <ellipse cx={shape.width / 2} cy={shape.height / 2} rx={Math.max(shape.width, 0.01) / 2} ry={Math.max(shape.height, 0.01) / 2}
              fill={shape.fill} fillOpacity={shape.opacity} stroke={shape.stroke} strokeWidth={shape.strokeWidth} />
            : <rect width={shape.width} height={shape.height} rx={shape.radius}
              fill={shape.fill} fillOpacity={shape.opacity} stroke={shape.stroke} strokeWidth={shape.strokeWidth} />}
        </g>)}
      </svg>
    </span>
  )
})

export function AssetsPanel({ editor, onOpenLibraries }: { editor: Editor; onOpenLibraries?: () => void }) {
  const { tr } = usePropertyText()
  const { locale } = useInterfacePreferences()
  const [search, setSearch] = useState('')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [collapsedSets, setCollapsedSets] = useState<Record<string, boolean>>({})
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [menu, setMenu] = useState<{
    id: string; targetId: string; point: { x: number; y: number }; trigger: HTMLButtonElement
    document: string; page: string; session: number
  } | null>(null)
  const doc = editor.state.doc
  const parents = useMemo(() => editor.parentMap(doc), [editor, doc])
  const indexedSources = useMemo(() => {
    const sources = componentSources(doc)
    return sources.map(node => {
      const setNode = family(doc, node.id, parents)
      return {
        node,
        setNode,
        searchText: `${node.name} ${setNode?.name || ''}`.toLowerCase(),
      }
    })
  }, [doc, parents])
  const familyById = useMemo(
    () => new Map(indexedSources.map(entry => [entry.node.id, entry.setNode])),
    [indexedSources],
  )
  const { setCards, folders, singles } = useMemo(() => {
    const needle = search.toLowerCase()
    const bySet = new Map<string, AssetGroup>()
    const folderBuckets = new Map<string, DesignNode[]>()
    const ungrouped: DesignNode[] = []
    for (const entry of indexedSources) {
      if (needle && !entry.searchText.includes(needle)) continue
      const { node: item, setNode } = entry
      if (setNode) {
        const key = `set:${setNode.id}`
        const existing = bySet.get(key)
        if (existing) existing.items.push(item)
        else bySet.set(key, { key, name: setNode.name, kind: 'set', setId: setNode.id, items: [item] })
        continue
      }
      const lastSlash = item.name.lastIndexOf('/')
      const folderPath = lastSlash > 0
        ? item.name.slice(0, lastSlash).split('/').map(s => s.trim()).filter(Boolean).join(' / ')
        : ''
      if (folderPath) {
        const bucket = folderBuckets.get(folderPath)
        if (bucket) bucket.push(item)
        else folderBuckets.set(folderPath, [item])
      } else {
        ungrouped.push(item)
      }
    }
    const folderGroups: AssetGroup[] = []
    for (const [folderPath, bucket] of folderBuckets) {
      if (bucket.length >= 2) folderGroups.push({ key: `folder:${folderPath}`, name: folderPath, kind: 'folder', items: bucket })
      else ungrouped.push(...bucket)
    }
    return { setCards: [...bySet.values()], folders: folderGroups, singles: ungrouped }
  }, [indexedSources, search])
  const currentMenu = menu && editor.sessionGeneration === menu.session &&
    doc.id === menu.document && editor.state.page === menu.page &&
    doc.nodes[menu.id]?.component && doc.nodes[menu.targetId] ? menu : null
  const openMenu = (id: string, trigger: HTMLButtonElement, x: number, y: number, targetId = id) => {
    cancelComponentPlacement(editor)
    setMenu({ id, targetId, trigger, point: { x, y }, document: doc.id, page: editor.state.page, session: editor.sessionGeneration })
  }
  const place = async () => {
    setMenu(null)
    if (!currentMenu) return
    await activateTool(editor, 'select')
    if (editor.sessionGeneration !== currentMenu.session || editor.state.doc.id !== currentMenu.document ||
        editor.state.page !== currentMenu.page || hasPendingEdits(editor)) return
    if (armComponentPlacement(editor, currentMenu.id)) {
      document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
      editor.notify(tr('点击画布放置组件实例，按 Esc 取消'))
    }
  }
  const reveal = () => {
    setMenu(null)
    if (!currentMenu) return
    // The command router leaves keyboard ownership with a focused menu.
    currentMenu.trigger.focus({ preventScroll: true })
    void dispatchEditorCommand(editor, 'jump-to-node', { nodeId: currentMenu.id })
  }
  const beginRenameAsset = () => {
    if (!currentMenu) return
    const target = editor.state.doc.nodes[currentMenu.targetId]
    setMenu(null)
    if (!target || target.locked || editor.state.busy || editor.interactionActive) return
    setRenamingId(target.id)
    setRenameDraft(target.name)
  }
  const commitRenameAsset = (id: string) => {
    const trimmed = renameDraft.trim()
    setRenamingId(null)
    if (!trimmed || trimmed.length > 200 || editor.state.busy || editor.interactionActive) return
    const current = editor.state.doc.nodes[id]
    if (!current || current.locked || current.name === trimmed) return
    editor.change('重命名组件', draft => {
      const target = draft.nodes[id]
      if (target) target.name = trimmed
    })
  }
  const duplicateAsset = () => {
    if (!currentMenu) return
    const id = currentMenu.targetId
    const target = editor.state.doc.nodes[id]
    setMenu(null)
    if (!target || target.locked || editor.state.busy || editor.interactionActive) return
    const ownerPage = editor.state.doc.pages.find(p => {
      const stack = [...p.children]
      while (stack.length) {
        const cur = stack.pop()!
        if (cur === id) return true
        const n = editor.state.doc.nodes[cur]
        if (n?.children?.length) stack.push(...n.children)
      }
      return false
    })
    if (ownerPage && editor.state.page !== ownerPage.id) editor.switchPage(ownerPage.id)
    editor.select([id])
    editor.duplicate()
  }
  const deleteAsset = () => {
    if (!currentMenu) return
    const id = currentMenu.targetId
    const target = editor.state.doc.nodes[id]
    setMenu(null)
    if (!target || target.locked || editor.state.busy || editor.interactionActive) return
    editor.removeNodes([id], '删除组件')
  }
  const renderRenameForm = (id: string, item: DesignNode) => (
    <div key={id} className="component-asset component-asset-renaming" data-testid="asset-rename-form">
      <ComponentMiniPreview doc={doc} item={item} />
      <input
        type="text"
        autoFocus
        aria-label={locale === 'en' ? 'Rename component' : '重命名组件'}
        value={renameDraft}
        maxLength={200}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setRenameDraft(event.currentTarget.value)}
        onBlur={() => commitRenameAsset(id)}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Enter') {
            event.preventDefault()
            commitRenameAsset(id)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            setRenamingId(null)
          }
        }}
      />
    </div>
  )
  const renderCard = (n: DesignNode, groupedPrefix?: string) => {
    const shortName = groupedPrefix && n.name.startsWith(groupedPrefix)
      ? n.name.slice(groupedPrefix.length).replace(/^[\s/=-]+/, '') || n.name
      : n.name
    if (renamingId === n.id) {
      return renderRenameForm(n.id, n)
    }
    return (
    <button
      className="component-asset has-preview"
      draggable
      key={n.id}
      aria-label={n.name}
      aria-haspopup="menu"
      onContextMenu={event => {
        event.preventDefault(); event.stopPropagation()
        const box = event.currentTarget.getBoundingClientRect()
        if (event.clientX || event.clientY) openMenu(n.id, event.currentTarget, event.clientX, event.clientY)
        else openMenu(n.id, event.currentTarget, box.left, box.bottom)
      }}
      onKeyDown={event => {
        if (!(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return
        event.preventDefault(); event.stopPropagation()
        const box = event.currentTarget.getBoundingClientRect()
        openMenu(n.id, event.currentTarget, box.left, box.bottom)
      }}
      onDragStart={(e) => {
        beginComponentDrag(editor, n.id)
        e.dataTransfer.setData('application/x-forma-component', n.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onDragEnd={() => endComponentDrag()}
      onClick={() => editor.insertComponent(n.id)}
    >
      <ComponentMiniPreview doc={doc} item={n} />
      <span className="component-asset-meta">
        <strong title={n.name} data-component-icon="main"><span aria-hidden="true">❖</span> {shortName}</strong>
        <small title={familyById.get(n.id)?.name || tr('本地组件')}>
          {familyById.get(n.id)?.name || tr('本地组件')}
          {Object.keys(n.component!.variants).length
            ? ` · ${Object.values(n.component!.variants).join(' / ')}`
            : ''}
        </small>
      </span>
    </button>
    )
  }
  return (
    <div className="assets-panel">
      <div className="assets-search">
        {onOpenLibraries && <Search size={15} aria-hidden="true" />}
        <input aria-label={tr('搜索组件')} placeholder={tr('搜索本地组件…')} value={search}
          onChange={event => setSearch(event.currentTarget.value)} />
        <button type="button" className="icon-btn" data-testid="assets-view-toggle"
          aria-label={({ en: viewMode === 'grid' ? 'Switch to list view' : 'Switch to grid view', 'zh-CN': viewMode === 'grid' ? '切换列表视图' : '切换网格视图' })[locale]}
          aria-pressed={viewMode === 'list'}
          onClick={() => setViewMode(prev => prev === 'grid' ? 'list' : 'grid')}>
          {viewMode === 'grid' ? <List size={14} aria-hidden="true" /> : <LayoutGrid size={14} aria-hidden="true" />}
        </button>
      </div>
      {onOpenLibraries && <button type="button" className="assets-library-entry" onClick={onOpenLibraries}>
        <LibraryBig size={15} aria-hidden="true" />{locale === 'en' ? 'Libraries' : '资源库'}
      </button>}
      <button
        className="text-button"
        disabled={!editor.state.selection.length}
        onClick={() => void dispatchEditorCommand(editor, 'create-component')}
      >
        {tr('◇ 从选择创建组件')}
      </button>
      {!onOpenLibraries && <p className="muted">{tr('点击插入，或拖入画布')}</p>}
      <div className={`assets-collection assets-view-${viewMode}`} data-assets-view={viewMode}>
      {setCards.map(group => {
        const representative = group.items[0]
        if (!representative) return null
        const setId = group.setId ?? representative.id
        const badgeText = ({ en: `${group.items.length} ${group.items.length === 1 ? 'variant' : 'variants'}`, 'zh-CN': `${group.items.length} 个变体` })[locale]
        return (
          <div key={group.key} className="component-set-group" data-testid="component-set-group" data-asset-kind="component-set">
            {renamingId === setId ? renderRenameForm(setId, representative) : <button
              type="button"
              className="component-asset has-preview"
              draggable
              aria-label={group.name}
              onContextMenu={event => {
                event.preventDefault()
                event.stopPropagation()
                openMenu(representative.id, event.currentTarget, event.clientX, event.clientY, setId)
              }}
              onDragStart={e => {
                beginComponentDrag(editor, representative.id)
                e.dataTransfer.setData('application/x-forma-component', representative.id)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              onDragEnd={() => endComponentDrag()}
              onClick={() => editor.insertComponent(representative.id)}
            >
              <ComponentMiniPreview doc={doc} item={representative} />
              <span className="component-asset-meta">
                <strong title={group.name} data-component-icon="main"><span aria-hidden="true">❖</span> {group.name}</strong>
                <span className="component-variant-badge" data-testid="component-variant-badge">{badgeText}</span>
              </span>
            </button>}
          </div>
        )
      })}
      {folders.map(group => {
        const expanded = !collapsedSets[group.key]
        const countText = ({ en: `${group.items.length}`, 'zh-CN': `${group.items.length} 个组件` })[locale]
        return (
          <div key={group.key} className="component-folder-group" data-testid="component-folder-group" data-asset-kind="folder">
            <button
              type="button"
              className="component-set-header"
              aria-expanded={expanded}
              onClick={() => setCollapsedSets(prev => ({ ...prev, [group.key]: !prev[group.key] }))}
            >
              {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              <Folder size={13} aria-hidden="true" />
              <span className="component-set-title" title={group.name}>{group.name}</span>
              <span className="component-folder-count">{countText}</span>
            </button>
            {expanded && (
              <div className="component-set-variants">
                {group.items.map(item => {
                  const lastSlash = item.name.lastIndexOf('/')
                  const leafPrefix = lastSlash > 0 ? item.name.slice(0, lastSlash) : undefined
                  return renderCard(item, leafPrefix)
                })}
              </div>
            )}
          </div>
        )
      })}
      {singles.map(item => renderCard(item))}
      </div>
      {currentMenu && (() => {
        const assetNode = doc.nodes[currentMenu.targetId]
        const assetLocked = !assetNode || assetNode.locked || editor.state.busy || editor.interactionActive
        return <ActionContextMenu className="asset-context-menu" point={currentMenu.point} returnFocus={currentMenu.trigger}
          label={tr('组件操作')} onClose={() => setMenu(null)}>
          <button type="button" role="menuitem" data-menu-command="insert-instance" onClick={() => void place()}>{tr('插入实例')}</button>
          <button type="button" role="menuitem" data-menu-command="go-to-main-component" onClick={reveal}>{tr('查看主组件')}</button>
          <div role="separator" />
          <button type="button" role="menuitem" data-menu-command="rename-component" disabled={assetLocked} onClick={beginRenameAsset}>
            {locale === 'en' ? 'Rename' : '重命名'}
          </button>
          <button type="button" role="menuitem" data-menu-command="duplicate-component" disabled={assetLocked} onClick={duplicateAsset}>
            {locale === 'en' ? 'Duplicate' : '创建副本'}
          </button>
          <div role="separator" />
          <button type="button" role="menuitem" data-menu-command="delete-component" className="context-danger" disabled={assetLocked} onClick={deleteAsset}>
            {locale === 'en' ? 'Delete' : '删除'}
          </button>
        </ActionContextMenu>
      })()}
      {!setCards.length && !folders.length && !singles.length && <div className="assets-empty">
        <p className="muted">{tr('暂无匹配的组件')}</p>
        <div className="assets-empty-actions">
          {onOpenLibraries && <button type="button" onClick={onOpenLibraries}>{locale === 'en' ? 'Browse libraries' : '浏览资源库'}</button>}
          <button type="button" disabled={!editor.state.selection.length}
            onClick={() => void dispatchEditorCommand(editor, 'create-component')}>
            {tr('◇ 从选择创建组件')}
          </button>
        </div>
      </div>}
    </div>
  )
}
