import type { ComponentProps, ReactNode } from 'react'
import { House, Plus, Settings } from 'lucide-react'
import { AppMenuBar } from './AppMenuBar'

type Props = ComponentProps<typeof AppMenuBar> & {
  home: boolean
  chooser: boolean
  name: string
  onHome: () => void
  children?: ReactNode
}

// The editor header occupies the middle of this row when tabs are inline.
// Home and the document chooser own a separate strip while the canvas is inert.
export function DesktopTitleBar({ home, chooser, name, children, onHome, ...menu }: Props) {
  const en = menu.locale === 'en'
  const homeLabel = en ? 'Home' : '主页'
  const newLabel = en ? 'New design' : '新建设计'
  const settings = en ? 'Settings' : '设置'
  return <div className="desktop-titlebar" data-desktop-titlebar>
    <button type="button" className="desktop-home" title={homeLabel} aria-label={homeLabel}
      aria-current={home && !chooser ? 'page' : undefined} disabled={menu.disabled}
      onClick={onHome}><House size={15} aria-hidden /></button>
    {home && (children || <button type="button" className="desktop-new" title={newLabel}
      aria-label={newLabel} disabled={menu.disabled} onClick={() => menu.onCommand('new')}><Plus size={16} aria-hidden /></button>)}
    {!home && <span className="desktop-window-name">{name}</span>}
    {home ? <button type="button" aria-label={settings} title={settings} className="desktop-settings"
      disabled={menu.disabled} onClick={() => menu.onCommand('settings')}><Settings size={15} aria-hidden /></button>
      : <AppMenuBar {...menu} compact />}
  </div>
}
