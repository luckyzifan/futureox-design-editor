import { useRef } from 'react'
import { ChevronDown } from 'lucide-react'
import type { DesignNode } from './model'
import type { sketchPreviewFrames } from './sketch-prototype-actions'

export type SketchFrameGroups = ReturnType<typeof sketchPreviewFrames>

/** Sketch's preview frame menu keeps the current page directly selectable and
 * nests every other page under one "Other pages" disclosure. A native select
 * cannot express that second level, so this disclosure menu owns the picker. */
export function SketchFramePicker({ picker, current, locale, className, onSelect }: {
  picker: SketchFrameGroups
  current: string
  locale: 'zh-CN' | 'en'
  className?: string
  onSelect: (id: string) => void
}) {
  const root = useRef<HTMLDetailsElement>(null)
  const en = locale === 'en'
  const currentPage = picker.pages[0]
  const otherPages = picker.pages.slice(1)
  const label = en ? 'Preview frame' : '预览画框'
  const frame = picker.pages.flatMap(group => group.frames).find(node => node.id === current)
  const choose = (id: string) => {
    const details = root.current
    details?.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(nested => { nested.open = false })
    if (details) details.open = false
    const more = details?.closest<HTMLDetailsElement>('.prototype-window-more')
    if (more) more.open = false
    onSelect(id)
  }
  const item = (node: DesignNode) => (
    <button key={node.id} type="button" role="menuitem" data-frame-id={node.id}
      aria-current={node.id === current ? 'true' : undefined}
      className={node.id === current ? 'is-current' : undefined}
      onClick={() => choose(node.id)}><span>{node.name || node.id}</span></button>
  )
  return <details ref={root} className={`prototype-frame-picker${className ? ` ${className}` : ''}`}
    data-testid="prototype-frame-picker" data-current={current}>
    <summary aria-label={label} title={label}>
      <span>{frame?.name || current}</span><ChevronDown size={13} aria-hidden="true" />
    </summary>
    <div className="prototype-frame-picker-menu" role="menu" aria-label={label}>
      {!!picker.starts.length && <div className="prototype-frame-picker-group" role="group" aria-label={en ? 'Start Points' : '起点'}>
        <span className="prototype-frame-picker-heading">{en ? 'Start Points' : '起点'}</span>
        {picker.starts.map(item)}
      </div>}
      {!!currentPage?.frames.length && <div className="prototype-frame-picker-group" role="group"
        aria-label={en ? `Current Page · ${currentPage.page.name}` : `当前页 · ${currentPage.page.name}`}>
        <span className="prototype-frame-picker-heading">{en ? 'Current Page' : '当前页'} · {currentPage.page.name}</span>
        {currentPage.frames.map(item)}
      </div>}
      {!!otherPages.length && <details className="prototype-frame-picker-pages"
        onPointerEnter={event => { if (event.currentTarget instanceof HTMLDetailsElement) event.currentTarget.open = true }}>
        <summary aria-haspopup="menu">{en ? 'Other Pages' : '其他页面'}</summary>
        {otherPages.map(group => <details key={group.page.id} className="prototype-frame-picker-page"
          onPointerEnter={event => { if (event.currentTarget instanceof HTMLDetailsElement) event.currentTarget.open = true }}>
          <summary>{group.page.name}</summary>
          {group.frames.map(item)}
        </details>)}
      </details>}
    </div>
  </details>
}
