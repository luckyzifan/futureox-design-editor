import { useEffect, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AnchoredMenu } from './anchored-menu'
import type { PropertiesTab } from './prototype-chrome'

type LeftPanel = { panelRef: Ref<HTMLDivElement>; title?: ReactNode; actions: ReactNode; navigation: ReactNode; resize: ReactNode; children: ReactNode; inactive?: boolean }

function FigmaLayersWorkspace({ panelRef, title, actions, navigation, resize, children, inactive }: LeftPanel) {
  return <div ref={panelRef} className="adaptive-layers-shell" data-workspace-host="figma-layers">
    {title && <div className="layers-document-title">
      <div className="workspace-sidebar-document" inert={inactive}>{title}</div>
      {actions}
    </div>}
    <div className="workspace-sidebar-content" inert={inactive}>{navigation}{children}</div>
    {!title && actions}{resize}
  </div>
}

function SketchLayersWorkspace({ panelRef, navigation, resize, children }: LeftPanel) {
  return <div ref={panelRef} className="adaptive-layers-shell" data-workspace-host="sketch-layers">
    {navigation}{children}{resize}
  </div>
}

type RightPanel = {
  panelRef: Ref<HTMLDivElement>
  label: string
  resize: ReactNode
  children: ReactNode
  agent: ReactNode
}
type InspectorTabs = {
  tab: PropertiesTab
  onTab: (tab: PropertiesTab) => void | boolean
  titles: Record<PropertiesTab, string>
}

function PropertyTabs({ label, tab, onTab, titles }: InspectorTabs & { label: string }) {
  return <div className="properties-tab-buttons" role="tablist" aria-label={label} onKeyDown={event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const next = event.key === 'Home' ? 'design' : event.key === 'End' ? 'prototype' : tab === 'design' ? 'prototype' : 'design'
    if (onTab(next) !== false) document.getElementById(`${next}-properties-tab`)?.focus()
  }}>
    {(['design', 'prototype'] as const).map(value =>
      <button key={value} type="button" role="tab" id={`${value}-properties-tab`} tabIndex={tab === value ? 0 : -1}
        aria-selected={tab === value} aria-controls={`${value}-properties`} onClick={() => onTab(value)}>{titles[value]}</button>)}
  </div>
}

function PropertyTabContent({ tab, children }: { tab: PropertiesTab; children: ReactNode }) {
  return <div className="properties-content" id={`${tab}-properties`} role="tabpanel" aria-labelledby={`${tab}-properties-tab`}>
    {children}
  </div>
}

export function FigmaPropertiesWorkspace({ panelRef, label, resize, children, agent, tab, onTab, titles, zoom, actions, inactive, inspect }: RightPanel & InspectorTabs & {
  zoom: ReactNode
  actions: ReactNode
  inactive?: boolean
  inspect?: string
}) {
  return <div ref={panelRef} className="properties-workspace" data-workspace-host="figma-inspector" inert={inactive}>
    {resize}
    {actions && <div className="figma-properties-actions">{actions}</div>}
    <div className="properties-tabs">
      {inspect ? <h2 className="dev-inspector-title">{inspect}</h2> : <PropertyTabs label={label} tab={tab} onTab={onTab} titles={titles} />}
      {zoom}
    </div>
    {inspect ? <div className="properties-content" aria-label={inspect}>{children}</div>
      : <PropertyTabContent tab={tab}>{children}</PropertyTabContent>}
    {agent}
  </div>
}

export function SketchPropertiesWorkspace({ panelRef, label, resize, children, agent, titles, documentView, tab = 'design', onTab, prototype }:
  RightPanel & Pick<InspectorTabs, 'titles'> & { documentView: boolean; tab?: PropertiesTab; onTab?: InspectorTabs['onTab']; prototype?: ReactNode }) {
  const layered = !documentView && !!onTab
  return <div ref={panelRef} className="properties-workspace" data-workspace-host="sketch-inspector">
    {resize}
    {layered && onTab && <div className="properties-tabs">
      <PropertyTabs label={label} tab={tab} onTab={onTab} titles={titles} />
    </div>}
    {layered
      ? <PropertyTabContent tab={tab}>{tab === 'prototype' ? prototype : children}</PropertyTabContent>
      : <div className="properties-content" role="region" aria-label={documentView ? label : titles.design}>{children}</div>}
    {agent}
  </div>
}

type FileMenuProps = { anchor: HTMLElement | null; close: () => void; children: ReactNode }
function FileMenuPortal({ anchor, close, children, className }: FileMenuProps & { className: string }) {
  useEffect(() => {
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      close()
      if (anchor?.isConnected) anchor.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', dismissOnEscape, true)
    return () => window.removeEventListener('keydown', dismissOnEscape, true)
  }, [anchor, close])
  return createPortal(<>
    <div className="menu-scrim" onClick={close} />
    <AnchoredMenu anchor={anchor} className={`file-menu ${className}`} prefer="below">{children}</AnchoredMenu>
  </>, document.body)
}

function FigmaFileMenu(props: FileMenuProps) {
  return <FileMenuPortal {...props} className="figma-file-menu" />
}

function SketchFileMenu(props: FileMenuProps) {
  return <FileMenuPortal {...props} className="sketch-file-menu" />
}

export const workspaceLayoutHosts = {
  figma: { Layers: FigmaLayersWorkspace, FileMenu: FigmaFileMenu },
  sketch: { Layers: SketchLayersWorkspace, FileMenu: SketchFileMenu },
}
