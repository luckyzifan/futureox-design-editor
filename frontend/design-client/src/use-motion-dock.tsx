import { useRef, useState } from 'react'
import { isPlainKey } from './modal-keyboard'
import { ChevronDown, ChevronUp, X } from 'lucide-react'

const labels = {
  en: { autoKey: 'Auto-keyframe', autoKeyHint: 'Record changes to selected tracked layers at the recording time', resize: 'Resize timeline', collapse: 'Collapse timeline', expand: 'Expand timeline', close: 'Exit Motion', export: 'Export options' },
  'zh-CN': { autoKey: '自动关键帧', autoKeyHint: '在记录时间自动记录选中轨道图层的属性更改', resize: '调整时间轴高度', collapse: '折叠时间轴', expand: '展开时间轴', close: '退出动效', export: '导出选项' },
}

export function useMotionDock(locale: 'zh-CN' | 'en') {
  const [height, setHeight] = useState(316)
  const [collapsed, setCollapsed] = useState(false)
  const [exportsOpen, setExportsOpen] = useState(false)
  const drag = useRef<{ id: number; height: number; y: number } | null>(null)
  const label = labels[locale]
  const title = collapsed ? label.expand : label.collapse
  const limit = typeof window === 'undefined' ? 580 : Math.max(230, Math.floor(window.innerHeight * 0.7))
  const resize = (next: number) => setHeight(Math.max(230, Math.min(next, limit)))
  const separator = !collapsed && <div role="separator" tabIndex={0} className="motion-dock-resize"
    aria-label={label.resize} aria-orientation="horizontal" aria-valuemin={230} aria-valuemax={limit}
    aria-valuenow={Math.min(height, limit)}
    onPointerDown={event => {
      if (drag.current || event.button !== 0 || !event.isPrimary || !Number.isFinite(event.pointerId)) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, height: Math.min(height, limit), y: event.clientY }
    }}
    onPointerMove={event => {
      const start = drag.current
      if (start && start.id === event.pointerId) resize(start.height + start.y - event.clientY)
    }}
    onPointerUp={event => {
      if (!drag.current || drag.current.id !== event.pointerId) return
      drag.current = null
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    }}
    onPointerCancel={event => {
      if (!drag.current || drag.current.id !== event.pointerId) return
      setHeight(drag.current.height)
      drag.current = null
    }}
    onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) drag.current = null }}
    onDoubleClick={() => resize(316)}
    onKeyDown={event => {
      if (!isPlainKey(event)) return
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        resize(height + (event.key === 'ArrowUp' ? 20 : -20))
      }
    }} />
  const toggle = <button type="button" aria-label={title} title={title} data-testid="motion-collapse" aria-expanded={!collapsed}
    onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>
  const exportOptions = <button type="button" data-testid="motion-export-options" aria-expanded={exportsOpen}
    onClick={() => setExportsOpen(!exportsOpen)}>{label.export}</button>
  return { expand: () => setCollapsed(false), autoKey: label.autoKey, autoKeyHint: label.autoKeyHint, height, collapsed, exportsOpen, separator, toggle, exportOptions,
    exit: <X aria-hidden="true" size={15} />, close: label.close }
}
