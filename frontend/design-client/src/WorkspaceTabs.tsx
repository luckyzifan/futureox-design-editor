import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronsDownUp, ChevronsUpDown, File, CirclePlus, X } from 'lucide-react'
import type { DesktopSession } from './desktop-session'
import { useInterfacePreferences } from './interface-preference'
import type { Editor } from './engine'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { commitPendingEdits } from './pending-edits'
import { DraftInput } from './DraftInput'
import { blank } from './model'

const sketchOrders = new WeakMap<DesktopSession, string[]>()

export function WorkspaceTabs({ session, activeId, sidebar = false, editor, onOpenNewTab, newDocumentTab, onActivateDocument }: {
  session: DesktopSession; activeId: string; sidebar?: boolean; editor?: Editor; onOpenNewTab?: () => void
  newDocumentTab?: { selected: boolean; select: () => void; close: () => void }
  onActivateDocument?: () => void
}) {
  const tabs = useSyncExternalStore(session.subscribeTabs, session.tabsSnapshot)
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(true)
  const listId = useId()
  async function open(work: () => Promise<boolean>) { if (busy) return; setBusy(true); try { await work() } finally { setBusy(false) } }
  const newDocument = () => void open(() => session.replace(blank()))
  const activateDocument = (id: string) => {
    if (id === activeId) { void session.requestWorkspaceTab(id); onActivateDocument?.(); return }
    void open(async () => {
      const switched = await session.requestWorkspaceTab(id)
      if (switched) onActivateDocument?.()
      return switched
    })
  }
  const [renaming, rename] = useState<string>()
  useEffect(() => rename(undefined), [activeId])
  const drag = useRef<string | null>(null)
  // Reordering in the Sketch document list does not rearrange Figma's tab strip.
  const [order, setOrder] = useState(() => sketchOrders.get(session) ?? [])
  const rank = new Map(order.map((id, i) => [id, i]))
  const shown = sidebar && order.length ? [...tabs].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length)) : tabs
  useEffect(() => {
    if (!sidebar || !editor) return
    const switchDocument = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !event.ctrlKey || event.altKey || event.metaKey ||
          event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          shortcutTargetOwnsKeyboard(event.target) || busy || editor.state.busy || editor.interactionActive ||
          document.querySelector('.home-route-active')) return
      const available = shown.filter(tab => tab.id === activeId || tab.persisted)
      const index = available.findIndex(tab => tab.id === activeId)
      if (index < 0 || available.length < 2) return
      event.preventDefault()
      const step = event.shiftKey ? -1 : 1
      activateDocument(available[(index + step + available.length) % available.length].id)
    }
    window.addEventListener('keydown', switchDocument)
    return () => window.removeEventListener('keydown', switchDocument)
  }, [activeId, busy, editor, session, shown, sidebar])
  const newLabel = en ? (sidebar ? 'New document' : 'New document tab') : (sidebar ? '新建文档' : '新建文档标签')
  const tabLabel = onOpenNewTab ? (en ? 'Open new tab' : '打开新标签页') : newLabel
  const chooserLabel = en ? 'New design' : '新建设计'
  const closeChooserLabel = en ? 'Close new design tab' : '关闭新建设计标签'
  const docsLabel = en ? 'Documents' : '文档'
  const disclosureLabel = en ? (expanded ? 'Hide Document List' : 'Show Document List') : (expanded ? '隐藏文档列表' : '显示文档列表')
  return <nav className={sidebar ? 'workspace-tabs sketch-document-list' : 'workspace-tabs'}
    data-workspace-tabs data-document-chooser-strip={newDocumentTab?.selected || undefined}
    aria-label={sidebar ? docsLabel : en ? 'Design document tabs' : '设计文档标签'}>
    {sidebar && <div className="sketch-documents-header">
      <button type="button" aria-label={disclosureLabel} title={disclosureLabel} aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(value => !value)}>{docsLabel}{expanded ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}</button>
      <button type="button" title={newLabel} aria-label={newLabel} disabled={busy} onClick={newDocument}><CirclePlus size={16} /></button>
    </div>}
    <div role="tablist" id={listId} aria-label={sidebar ? docsLabel : undefined} aria-orientation={sidebar ? 'vertical' : undefined}
      onKeyDown={sidebar ? event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) ||
            !(event.target instanceof HTMLButtonElement) || event.target.getAttribute('role') !== 'tab') return
        const enabled = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'))
        const at = enabled.indexOf(event.target)
        if (at < 0) return
        event.preventDefault()
        event.stopPropagation()
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 :
          (at + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length
        enabled[next]?.focus()
      } : undefined}
      hidden={sidebar && !expanded}>
      {shown.map(tab => {
        const selected = tab.id === activeId && !newDocumentTab?.selected
        const canRename = sidebar && selected && !!editor && !editor.state.busy && !busy
        return <div key={tab.id} className={selected ? 'workspace-tab active' : 'workspace-tab'}
          draggable={sidebar && !renaming || undefined}
          onDragStart={sidebar ? event => {
            drag.current = tab.id
            event.dataTransfer.setData('application/x-futureox-document-tab', tab.id)
            event.dataTransfer.effectAllowed = 'move'
          } : undefined}
          onDragOver={sidebar ? event => { if (drag.current) event.preventDefault() } : undefined}
          onDragEnd={sidebar ? () => { drag.current = null } : undefined}
          onDrop={sidebar ? event => {
            const id = drag.current
            if (!id || id === tab.id || !shown.some(item => item.id === id)) return
            event.preventDefault(); drag.current = null
            const rect = event.currentTarget.getBoundingClientRect()
            const ids = shown.map(item => item.id).filter(item => item !== id)
            ids.splice(ids.indexOf(tab.id) + Number(event.clientY >= rect.top + rect.height / 2), 0, id)
            sketchOrders.set(session, ids)
            setOrder(ids)
          } : undefined}>
          {editor && selected && renaming === tab.id
            ? <span className="sketch-document-rename"
                onBlur={() => { if (commitPendingEdits(editor)) rename(undefined) }}
                onKeyDown={event => {
                  if (event.key === 'Escape' && event.defaultPrevented && !event.nativeEvent.isComposing) {
                    event.stopPropagation(); rename(undefined)
                  }
                }}>
                <DraftInput editor={editor} autoFocus onFocus={event => event.currentTarget.select()}
                  aria-label={en ? 'Document name' : '文档名称'} value={editor.state.doc.name}
                  normalize={value => value.trim()} validate={value => !!value && editor.state.doc.id === tab.id}
                  onCommit={name => editor.change('重命名文档', draft => { draft.name = name })} />
              </span>
            : <button type="button" role="tab" aria-selected={selected} disabled={busy || (!tab.persisted && tab.id !== activeId)}
            tabIndex={sidebar && tab.id !== activeId ? -1 : undefined}
            title={sidebar ? tab.name : undefined} onClick={() => activateDocument(tab.id)}
            onDoubleClick={canRename ? () => { if (commitPendingEdits(editor!)) rename(tab.id) } : undefined}>
            {sidebar && <File size={13} aria-hidden="true" />}<span>{tab.name}</span>
          </button>}
          <button type="button" className="workspace-tab-close" aria-label={en ? `Close ${tab.name}` : `关闭文档 ${tab.name}`}
            disabled={busy} onClick={() => void open(() => session.closeWorkspaceTab(tab.id))}>{sidebar ? <X size={13} /> : '×'}</button>
        </div>
      })}
      {newDocumentTab && <div className={newDocumentTab.selected ? 'workspace-tab active' : 'workspace-tab'}>
        <button type="button" role="tab" aria-selected={newDocumentTab.selected} disabled={busy}
          onClick={newDocumentTab.select}>{chooserLabel}</button>
        <button type="button" className="workspace-tab-close" aria-label={closeChooserLabel}
          disabled={busy} onClick={newDocumentTab.close}>×</button>
      </div>}
    </div>
    {!sidebar && <button type="button" className="workspace-tab-new" aria-label={tabLabel} title={tabLabel}
      disabled={busy} onClick={onOpenNewTab ?? newDocument}>＋</button>}
  </nav>
}
