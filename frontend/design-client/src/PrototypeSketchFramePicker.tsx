import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { isCompositionKey, isPlainKey, modalTabStops } from './modal-keyboard'
import { ChevronDown } from 'lucide-react'
import type { DesignNode } from './model'
import type { sketchPreviewFrames } from './sketch-prototype-actions'

export type SketchFrameGroups = ReturnType<typeof sketchPreviewFrames>

function collapse(details: HTMLDetailsElement) {
  hovered.delete(details)
  details.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(nested => {
    hovered.delete(nested)
    nested.open = false
  })
  details.open = false
}

function dismiss(details: HTMLDetailsElement) {
  collapse(details)
  details.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true })
}

function navigate(event: ReactKeyboardEvent<HTMLDetailsElement>) {
  const root = event.currentTarget
  if (!isPlainKey(event)) return
  if (event.key === 'Escape' && root.open) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) dismiss(root)
    return
  }
  if (!['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
  const target = event.target as HTMLElement
  const group = target.closest<HTMLDetailsElement>('details')
  if (!group) return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'ArrowLeft') {
    if (group !== root) dismiss(group)
    return
  }
  if (event.key === 'ArrowRight') {
    if (target.tagName !== 'SUMMARY') return
    group.open = true
    modalTabStops(group)[1]?.focus()
    return
  }
  root.open = true
  const items = modalTabStops(root).slice(1) // Skip the root summary.
  const index = items.indexOf(target)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : event.key === 'ArrowUp' ? (index <= 0 ? items.length - 1 : index - 1)
    : index + 1 === items.length ? 0 : index + 1
  items[next]?.focus()
}

// The player can re-render between enter and leave. Preserve the source
// of each disclosure, leaving manually expanded groups alone.
const hovered = new WeakSet<HTMLDetailsElement>()
const hoverDisclosure = {
  onPointerEnter(event: React.PointerEvent<HTMLDetailsElement>) {
    if (event.pointerType === 'touch' || event.currentTarget.open) return
    event.currentTarget.open = true
    hovered.add(event.currentTarget)
  },
  onPointerLeave(event: React.PointerEvent<HTMLDetailsElement>) {
    if (event.pointerType !== 'touch' && hovered.delete(event.currentTarget)) collapse(event.currentTarget)
  },
}

/** Sketch's preview frame menu keeps the current page directly selectable and
 * nests every other page under one "Other pages" disclosure. A native select
 * cannot express that second level, so this disclosure menu owns the picker. */
export function SketchFramePicker({ picker, current, locale, className, onSelect }: {
  picker: SketchFrameGroups
  current: string
  locale: 'zh-CN' | 'en' | (string & {})
  className?: string
  onSelect: (id: string) => void
}) {
  const root = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const details = root.current
    if (!details) return
    const close = () => { if (details.open) collapse(details) }
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(details)) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (!details.open || event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) dismiss(details)
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', escape)
    }
  }, [])
  const en = typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim())
  const currentPage = picker.pages[0]
  const otherPages = picker.pages.slice(1)
  const label = en ? 'Preview frame' : '预览画框'
  const frame = picker.starts.find(node => node.id === current) ??
    picker.pages.flatMap(group => group.frames).find(node => node.id === current)
  const choose = (id: string) => {
    const details = root.current
    if (details) collapse(details)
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
    data-testid="prototype-frame-picker" data-current={current} onKeyDown={navigate}
    onToggle={event => { if (event.target === event.currentTarget && !event.currentTarget.open) collapse(event.currentTarget) }}>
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
        {...hoverDisclosure}>
        <summary aria-haspopup="menu">{en ? 'Other Pages' : '其他页面'}</summary>
        {otherPages.map(group => <details key={group.page.id} className="prototype-frame-picker-page"
          {...hoverDisclosure}>
          <summary>{group.page.name}</summary>
          {group.frames.map(item)}
        </details>)}
      </details>}
    </div>
  </details>
}
