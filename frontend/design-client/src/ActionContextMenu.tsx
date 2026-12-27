import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { clampContextMenu } from './canvas-menu-model'
import { useInterfacePreferences } from './interface-preference'
import { isPlainKey } from './modal-keyboard'
import { useBodyOverlayPresence } from './workspace-body-state'

function hasOpenPopoverHost(returnFocus?: HTMLElement | null): boolean {
  if (returnFocus?.closest?.('[popover]')) return true
  if (typeof document === 'undefined') return false
  try {
    return !!document.querySelector('[popover]:popover-open')
  } catch (error) {
    void error
    return false
  }
}

export function ActionContextMenu({ point, label, className, returnFocus, onClose, children }: {
  point: { x: number; y: number }
  label: string
  className?: string
  returnFocus?: HTMLElement | null
  onClose: () => void
  children: ReactNode
}) {
  const { uiMode } = useInterfacePreferences()
  const topLayer = hasOpenPopoverHost(returnFocus)
  useBodyOverlayPresence('canvasContextMenuOpen', !topLayer)
  const root = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  const restore = useRef(false)
  const previousUiMode = useRef(uiMode)
  const [position, setPosition] = useState(point)
  close.current = onClose

  useEffect(() => {
    if (previousUiMode.current === uiMode) return
    previousUiMode.current = uiMode
    close.current()
  }, [uiMode])

  useLayoutEffect(() => {
    const menu = root.current
    if (!topLayer || !menu) return
    try { menu.showPopover?.() } catch (error) { void error }
    return () => {
      try {
        if (typeof menu.matches === 'function' && menu.matches(':popover-open')) menu.hidePopover?.()
      } catch (error) { void error }
    }
  }, [topLayer])

  useLayoutEffect(() => {
    const menu = root.current
    if (!menu) return
    setPosition(clampContextMenu(point, menu.getBoundingClientRect(), {
      width: window.innerWidth, height: window.innerHeight,
    }))
    const first = menu.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? menu
    first.focus({ preventScroll: true })
  }, [point.x, point.y, topLayer])

  useLayoutEffect(() => () => {
    if (restore.current && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
  }, [returnFocus])

  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close.current()
    }
    const dismiss = () => close.current()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('wheel', outside, { capture: true, passive: true })
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('wheel', outside, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [])

  return createPortal(<div ref={root} popover={topLayer ? 'manual' : undefined} role="menu" tabIndex={-1} aria-label={label}
    data-ui-mode={uiMode}
    className={['canvas-context-menu', className].filter(Boolean).join(' ')}
    style={{ left: position.x, top: position.y }}
    onPointerDown={event => event.stopPropagation()}
    onPointerMove={event => {
      if (event.pointerType !== 'mouse') return
      const item = (event.target as Element | null)?.closest<HTMLElement>('[role^="menuitem"]:not(:disabled)')
      if (item && document.activeElement !== item) item.focus({ preventScroll: true })
    }}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Escape') {
        if (!isPlainKey(event)) return
        event.preventDefault()
        restore.current = true
        close.current()
        return
      }
      if (event.key === 'Tab') { close.current(); return }
      if (!isPlainKey(event) || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')]
      if (!items.length) return
      const index = items.indexOf(document.activeElement as HTMLElement)
      const next = event.key === 'Home' ? 0
        : event.key === 'End' ? items.length - 1
        : index < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[next].focus({ preventScroll: true })
    }}>
    {children}
  </div>, document.body)
}
