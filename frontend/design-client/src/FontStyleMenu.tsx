import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { wholeRowsHeight } from './canvas-menu-model'

export type FontStyleMenuItem = {
  key: string
  label: string
}

const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 4
/** Row height + the 1px flex gap used by `.figma-font-style-menu`. */
const ROW_PITCH = 31
/** Two 4px paddings plus the two 1px borders of `.figma-font-style-menu`. */
const MENU_FRAME = 10
const MIN_WIDTH = 132
const MIN_BELOW = 3 * ROW_PITCH + MENU_FRAME

/**
 * Place the app-owned style list inside the visible window. A native select
 * popup is drawn by Chromium outside the DOM and cannot be clamped or scrolled,
 * so on Linux it painted rows past the window bottom (#3027, #3028). Prefer the
 * room below the trigger; open above when that room cannot hold a few rows. The
 * returned `maxHeight` is a budget, later narrowed to whole rows.
 */
export function fontStyleMenuPlacement(
  anchor: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  rowCount: number,
  viewport?: { width: number; height: number },
): { left: number; top: number; width: number; maxHeight: number } {
  const viewW = viewport?.width ?? (typeof window === 'undefined' ? 1280 : window.innerWidth || 1280)
  const viewH = viewport?.height ?? (typeof window === 'undefined' ? 800 : window.innerHeight || 800)
  const availableWidth = Math.max(1, viewW - VIEWPORT_MARGIN * 2)
  const width = Math.min(Math.max(anchor.width, MIN_WIDTH), availableWidth)
  const left = Math.max(VIEWPORT_MARGIN, Math.min(anchor.left, viewW - width - VIEWPORT_MARGIN))
  const naturalHeight = Math.max(ROW_PITCH + MENU_FRAME, rowCount * ROW_PITCH + MENU_FRAME)
  const belowTop = anchor.bottom + ANCHOR_GAP
  const roomBelow = viewH - belowTop - VIEWPORT_MARGIN
  const aboveBottom = anchor.top - ANCHOR_GAP
  const roomAbove = aboveBottom - VIEWPORT_MARGIN
  if (roomBelow < Math.min(naturalHeight, MIN_BELOW) && roomAbove > roomBelow) {
    const maxHeight = Math.max(ROW_PITCH + MENU_FRAME, Math.min(naturalHeight, roomAbove))
    return { left, top: Math.max(VIEWPORT_MARGIN, aboveBottom - maxHeight), width, maxHeight }
  }
  // Keep at least one row visible even when the trigger sits on the bottom edge.
  const top = Math.max(
    VIEWPORT_MARGIN,
    Math.min(belowTop, viewH - VIEWPORT_MARGIN - (ROW_PITCH + MENU_FRAME)),
  )
  const room = Math.max(ROW_PITCH + MENU_FRAME, viewH - top - VIEWPORT_MARGIN)
  return { left, top, width, maxHeight: Math.min(naturalHeight, room) }
}

/**
 * Narrow the placement budget to the bottom edge of the last whole row, so the
 * window border never slices a style label. Falls back to the budget when the
 * host has no layout engine (jsdom) or no row fits.
 */
export function wholeRowMenuHeight(
  rows: readonly { top: number; height: number }[],
  room: number,
  frame = MENU_FRAME,
): number {
  if (!rows.some(row => row.height > 0)) return room
  const cut = wholeRowsHeight(rows, Math.max(0, room - frame), 0)
  return cut > 0 ? Math.min(room, cut + frame) : room
}

export function FontStyleMenu({
  items,
  valueKey,
  onSelect,
  label,
  triggerTestId,
  menuTestId,
  className,
  disabled = false,
}: {
  items: readonly FontStyleMenuItem[]
  valueKey: string
  onSelect: (key: string) => void
  label: string
  triggerTestId: string
  menuTestId: string
  className?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
  const [rowBound, setRowBound] = useState<number | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([])
  const selectedIndex = Math.max(0, items.findIndex(item => item.key === valueKey))
  const selectedLabel = items[selectedIndex]?.label ?? ''

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    setPlacement(null)
    setRowBound(null)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [])

  const measureAndPlace = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const next = fontStyleMenuPlacement({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width || trigger.offsetWidth || MIN_WIDTH,
      height: rect.height || trigger.offsetHeight || 28,
    }, items.length)
    setPlacement(previous => previous?.left === next.left && previous.top === next.top
      && previous.width === next.width && previous.maxHeight === next.maxHeight ? previous : next)
    const menu = menuRef.current
    if (!menu) {
      setRowBound(null)
      return
    }
    const style = window.getComputedStyle(menu)
    const frame = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
    const rows = Array.from(menu.children, row => row instanceof HTMLElement
      ? { top: row.offsetTop, height: row.offsetHeight }
      : { top: 0, height: 0 })
    const bound = wholeRowMenuHeight(rows, next.maxHeight, frame)
    setRowBound(previous => previous === bound ? previous : bound)
  }, [items.length])

  useLayoutEffect(() => {
    if (!open) return
    measureAndPlace()
    const onResize = () => measureAndPlace()
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && menuRef.current?.contains(target)) return
      measureAndPlace()
    }
    window.addEventListener('resize', onResize)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', onResize)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open, measureAndPlace])

  useLayoutEffect(() => {
    if (!open) return
    const selected = optionRefs.current[selectedIndex]
    selected?.focus({ preventScroll: true })
    selected?.scrollIntoView?.({ block: 'nearest' })
  }, [open, selectedIndex])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [close, open])

  const focusOption = (index: number) => {
    const options = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [])
    if (options.length === 0) return
    const target = options[Math.max(0, Math.min(options.length - 1, index))]
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
  }

  const choose = (key: string) => {
    if (disabled || !items.some(item => item.key === key)) return
    onSelect(key)
    close(true)
  }

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    const options = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [])
    const focusedIndex = options.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      focusOption(focusedIndex + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      focusOption(focusedIndex - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      event.stopPropagation()
      focusOption(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      focusOption(options.length - 1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      const option = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[role="option"]')
      if (!option) return
      event.preventDefault()
      event.stopPropagation()
      choose(option.dataset.styleKey ?? '')
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'Tab') {
      close(false)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid={triggerTestId}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={className}
        disabled={disabled || items.length === 0}
        onClick={() => (open ? close(true) : setOpen(true))}
      >
        <span className="figma-font-style-select-label">{selectedLabel || 'Regular'}</span>
        <span aria-hidden="true" className="figma-font-style-select-chevron">▾</span>
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          aria-label={label}
          data-testid={menuTestId}
          className="figma-font-style-menu"
          style={{
            left: placement?.left ?? VIEWPORT_MARGIN,
            top: placement?.top ?? 48,
            width: placement?.width ?? MIN_WIDTH,
            maxHeight: rowBound ?? placement?.maxHeight,
            overflowY: 'auto',
            visibility: placement ? 'visible' : 'hidden',
          }}
          onPointerDown={event => event.stopPropagation()}
          onKeyDown={handleMenuKeyDown}
        >
          {items.map((item, index) => (
            <button
              key={item.key}
              ref={element => { optionRefs.current[index] = element }}
              type="button"
              role="option"
              aria-selected={item.key === valueKey}
              data-style-key={item.key}
              className={`figma-font-style-menu-row${item.key === valueKey ? ' is-selected' : ''}`}
              onClick={() => choose(item.key)}
            >
              <span className="figma-font-style-menu-check" aria-hidden="true">
                {item.key === valueKey ? '✓' : ''}
              </span>
              <span className="figma-font-style-menu-label">{item.label}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}
