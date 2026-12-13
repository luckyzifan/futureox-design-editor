import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, LibraryBig, Search } from 'lucide-react'
import { ActionContextMenu } from './ActionContextMenu'
import type { Editor } from './engine'
import { componentSources, family } from './components'
import { dispatchEditorCommand } from './editor-commands'
import { usePropertyText } from './property-interface-messages'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { armComponentPlacement, cancelComponentPlacement } from './component-placement'
import { activateTool } from './tool-activation'
import { hasPendingEdits } from './pending-edits'
import type { DesignDocument, DesignNode } from './model'

type AssetGroup = {
  key: string
  name: string
  items: DesignNode[]
}

function ComponentMiniPreview({ doc, item }: { doc: DesignDocument; item: DesignNode }) {
  const w = Math.max(1, item.width)
  const h = Math.max(1, item.height)
  const scale = Math.min(30 / w, 22 / h)
  const rw = Math.max(8, Math.round(w * scale))
  const rh = Math.max(6, Math.round(h * scale))
  const x = Math.round((36 - rw) / 2)
  const y = Math.round((28 - rh) / 2)
  const fill = item.fills.find(p => p.visible && p.opacity > 0)
  const stroke = item.strokes.find(s => s.visible && s.width > 0 && s.paint.visible)
  const fillColor = fill?.kind === 'solid' ? fill.color : fill ? '#d8e6ff' : '#ffffff'
  const strokeColor = stroke?.paint.kind === 'solid' ? stroke.paint.color : '#9747ff'
  const radius = Math.min(rw / 2, rh / 2, Math.round((item.radii?.[0] ?? 0) * scale))
  const children = item.children.slice(0, 4).map(id => doc.nodes[id]).filter((child): child is DesignNode => !!child && child.visible)
  return (
    <span className="component-asset-preview" data-testid="component-asset-preview" aria-hidden="true">
      <svg viewBox="0 0 36 28" focusable="false">
        <rect
          x={x}
          y={y}
          width={rw}
          height={rh}
          rx={item.kind === 'ellipse' ? rw / 2 : radius}
          ry={item.kind === 'ellipse' ? rh / 2 : radius}
          fill={fillColor}
          fillOpacity={fill?.opacity ?? 0.9}
          stroke={strokeColor}
          strokeWidth="1.2"
        />
        {children.map(child => {
          const cw = Math.max(2, Math.min(rw - 2, child.width * scale))
          const ch = Math.max(2, Math.min(rh - 2, child.height * scale))
          const cx = x + Math.max(1, Math.min(rw - cw - 1, child.transform[4] * scale))
          const cy = y + Math.max(1, Math.min(rh - ch - 1, child.transform[5] * scale))
          const cf = child.fills.find(p => p.visible && p.opacity > 0)
          const color = child.kind === 'text' ? (cf?.color || '#333333') : (cf?.kind === 'solid' ? cf.color : '#9747ff88')
          return child.kind === 'ellipse'
            ? <ellipse key={child.id} cx={cx + cw / 2} cy={cy + ch / 2} rx={cw / 2} ry={ch / 2} fill={color} />
            : <rect key={child.id} x={cx} y={cy} width={cw} height={child.kind === 'text' ? Math.min(3, ch) : ch} rx="1" fill={color} />
        })}
      </svg>
    </span>
  )
}

export function AssetsPanel({ editor, onOpenLibraries }: { editor: Editor; onOpenLibraries?: () => void }) {
  const { tr } = usePropertyText()
  const { uiMode, locale } = useInterfacePreferences()
  const [search, setSearch] = useState('')
  const [collapsedSets, setCollapsedSets] = useState<Record<string, boolean>>({})
  const [menu, setMenu] = useState<{
    id: string; point: { x: number; y: number }; trigger: HTMLButtonElement
    document: string; page: string; session: number
  } | null>(null)
  const doc = editor.state.doc
  const items = componentSources(doc).filter(
    (n) =>
      `${n.name} ${family(doc, n.id)?.name || ''}`.toLowerCase().includes(search.toLowerCase()),
  )
  const { groups, singles } = useMemo(() => {
    const bySet = new Map<string, AssetGroup>()
    const prefixBuckets = new Map<string, DesignNode[]>()
    const ungrouped: DesignNode[] = []
    for (const item of items) {
      const setNode = family(doc, item.id)
      if (setNode) {
        const key = `set:${setNode.id}`
        const existing = bySet.get(key)
        if (existing) existing.items.push(item)
        else bySet.set(key, { key, name: setNode.name, items: [item] })
        continue
      }
      const slash = item.name.indexOf('/')
      const prefix = slash > 0 ? item.name.slice(0, slash).trim() : ''
      if (prefix) {
        const bucket = prefixBuckets.get(prefix)
        if (bucket) bucket.push(item)
        else prefixBuckets.set(prefix, [item])
      } else {
        ungrouped.push(item)
      }
    }
    for (const [prefix, bucket] of prefixBuckets) {
      if (bucket.length >= 2) bySet.set(`prefix:${prefix}`, { key: `prefix:${prefix}`, name: prefix, items: bucket })
      else ungrouped.push(...bucket)
    }
    return { groups: [...bySet.values()], singles: ungrouped }
  }, [doc, items])
  const currentMenu = uiMode === 'figma' && menu && editor.sessionGeneration === menu.session &&
    doc.id === menu.document && editor.state.page === menu.page && doc.nodes[menu.id]?.component ? menu : null
  const openMenu = (id: string, trigger: HTMLButtonElement, x: number, y: number) => {
    cancelComponentPlacement(editor)
    setMenu({ id, trigger, point: { x, y }, document: doc.id, page: editor.state.page, session: editor.sessionGeneration })
  }
  const place = async () => {
    setMenu(null)
    if (!currentMenu) return
    await activateTool(editor, 'select')
    if (interfacePreference.getSnapshot().uiMode !== 'figma' ||
        editor.sessionGeneration !== currentMenu.session || editor.state.doc.id !== currentMenu.document ||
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
  const renderCard = (n: DesignNode, groupedPrefix?: string) => {
    const shortName = groupedPrefix && n.name.startsWith(groupedPrefix)
      ? n.name.slice(groupedPrefix.length).replace(/^[\s/=-]+/, '') || n.name
      : n.name
    return (
    <button
      className="component-asset has-preview"
      draggable
      key={n.id}
      aria-label={n.name}
      aria-haspopup={uiMode === 'figma' ? 'menu' : undefined}
      onContextMenu={event => {
        if (uiMode !== 'figma') return
        event.preventDefault(); event.stopPropagation()
        const box = event.currentTarget.getBoundingClientRect()
        if (event.clientX || event.clientY) openMenu(n.id, event.currentTarget, event.clientX, event.clientY)
        else openMenu(n.id, event.currentTarget, box.left, box.bottom)
      }}
      onKeyDown={event => {
        if (uiMode !== 'figma' || !(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return
        event.preventDefault(); event.stopPropagation()
        const box = event.currentTarget.getBoundingClientRect()
        openMenu(n.id, event.currentTarget, box.left, box.bottom)
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-forma-component', n.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={() => editor.insertComponent(n.id)}
    >
      <ComponentMiniPreview doc={doc} item={n} />
      <span className="component-asset-meta">
        <strong title={n.name}><span aria-hidden="true">{uiMode === 'figma' ? '❖' : '◇'}</span> {shortName}</strong>
        <small title={family(doc, n.id)?.name || tr('本地组件')}>
          {family(doc, n.id)?.name || tr('本地组件')}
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
      {groups.map(group => {
        const expanded = !collapsedSets[group.key]
        return (
          <div key={group.key} className="component-set-group" data-testid="component-set-group">
            <button
              type="button"
              className="component-set-header"
              aria-expanded={expanded}
              onClick={() => setCollapsedSets(prev => ({ ...prev, [group.key]: !prev[group.key] }))}
            >
              {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              <span className="component-set-title" title={group.name}>❖ {group.name}</span>
              <span className="component-variant-badge" data-testid="component-variant-badge">
                {locale === 'en'
                  ? `${group.items.length} ${group.items.length === 1 ? 'variant' : 'variants'}`
                  : `${group.items.length} 个变体`}
              </span>
            </button>
            {expanded && (
              <div className="component-set-variants">
                {group.items.map(item => renderCard(item, group.key.startsWith('prefix:') ? group.name : undefined))}
              </div>
            )}
          </div>
        )
      })}
      {singles.map(item => renderCard(item))}
      {currentMenu && <ActionContextMenu point={currentMenu.point} returnFocus={currentMenu.trigger}
        label={tr('组件操作')} onClose={() => setMenu(null)}>
        <button type="button" role="menuitem" onClick={() => void place()}>{tr('插入实例')}</button>
        <button type="button" role="menuitem" onClick={reveal}>{tr('查看主组件')}</button>
      </ActionContextMenu>}
      {!items.length && <p className="muted">{tr('暂无匹配的组件')}</p>}
    </div>
  )
}
