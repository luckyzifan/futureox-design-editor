import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import { useInterfacePreferences } from '../interface-preference'
import { isCompositionKey } from '../modal-keyboard'
import { commitPendingEdits } from '../pending-edits'
import {
  getAgentDock,
  openAgentDock,
  setAgentDockFloating,
  setAgentDockOpen,
  subscribeAgentDock,
} from './design-agent-dock'
import { AGENT_TARGET_EVENT, type AgentTargetDetail } from './target-event'
import DesignAgentPanel from './DesignAgentPanel'
import './design-agent.css'

type FloatingBounds = { x: number; y: number; width: number; height: number }

function defaultBounds(): FloatingBounds {
  if (typeof window === 'undefined') return { x: 24, y: 72, width: 420, height: 620 }
  const width = Math.max(320, Math.min(420, window.innerWidth - 32))
  const height = Math.max(360, Math.min(680, window.innerHeight - 96))
  return { x: Math.max(16, window.innerWidth - width - 24), y: 72, width, height }
}

/** The chat stays mounted while hidden so toggling the dock does not start a new session.
 * Owns AGENT_TARGET_EVENT subscription so both Figma and Sketch modes reliably open
 * and target the panel even when the left rail launcher is not mounted. */
export function DesignAgentDock({ editor, desktop, onImport, disabled = false }: {
  editor: Editor
  desktop?: DesktopBridge | null
  onImport?: (file: File, mode: 'open' | 'append') => void
  disabled?: boolean
}) {
  const { locale } = useInterfacePreferences()
  const dock = useSyncExternalStore(subscribeAgentDock, getAgentDock)
  const [bounds, setBounds] = useState<FloatingBounds>(() => defaultBounds())
  const drag = useRef<{
    mode: 'move' | 'resize'
    pointer: number
    x: number
    y: number
    bounds: FloatingBounds
    target: HTMLElement | null
  } | null>(null)
  const root = useRef<HTMLDivElement>(null)

  const releaseDrag = useCallback((restoreBounds = false) => {
    const active = drag.current
    if (!active) return
    drag.current = null
    if (active.target) {
      try {
        if (typeof active.target.hasPointerCapture === 'function' && active.target.hasPointerCapture(active.pointer)) {
          active.target.releasePointerCapture(active.pointer)
        }
      } catch (error) {
        void error
      }
    }
    if (restoreBounds) setBounds(active.bounds)
  }, [])
  useEffect(() => {
    if (disabled) setAgentDockOpen(false)
  }, [disabled])
  useEffect(() => {
    const onTarget = (event: Event) => {
      const detail = (event as CustomEvent<AgentTargetDetail>).detail
      if (!detail?.pageId || disabled) return
      if (!editor.state.busy && !editor.interactionActive && commitPendingEdits(editor)) openAgentDock(detail)
    }
    window.addEventListener(AGENT_TARGET_EVENT, onTarget)
    return () => window.removeEventListener(AGENT_TARGET_EVENT, onTarget)
  }, [disabled, editor])
  useEffect(() => {
    if (!dock.floating) return
    // Keep the detached chat inside the current viewport after a window resize.
    const clamp = () => setBounds(current => {
      if (typeof window === 'undefined') return current
      const width = Math.max(320, Math.min(current.width, window.innerWidth - 16))
      const height = Math.max(360, Math.min(current.height, window.innerHeight - 16))
      return {
        width,
        height,
        x: Math.max(8, Math.min(current.x, window.innerWidth - width - 8)),
        y: Math.max(8, Math.min(current.y, window.innerHeight - height - 8)),
      }
    })
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [dock.floating])
  useEffect(() => {
    if (!dock.floating || !dock.open) {
      releaseDrag(false)
      return
    }
    const onBlur = () => releaseDrag(false)
    const onKeyDown = (event: KeyboardEvent) => {
      if (!drag.current || event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      event.preventDefault()
      event.stopPropagation()
      releaseDrag(true)
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [dock.floating, dock.open, releaseDrag])
  useEffect(() => () => {
    releaseDrag(false)
  }, [releaseDrag])
  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dock.floating || event.button !== 0 || event.isPrimary === false) return
    const target = event.target as HTMLElement
    if (target.closest('button, input, textarea, select, a')) return
    if (!target.closest('.design-agent-header')) return
    event.preventDefault()
    drag.current = {
      mode: 'move',
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      bounds: { ...bounds },
      target: event.currentTarget,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch (error) {
      void error
    }
  }
  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dock.floating || event.button !== 0 || event.isPrimary === false) return
    event.preventDefault()
    event.stopPropagation()
    drag.current = {
      mode: 'resize',
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      bounds: { ...bounds },
      target: event.currentTarget,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch (error) {
      void error
    }
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = drag.current
    if (!active || active.pointer !== event.pointerId) return
    const dx = event.clientX - active.x
    const dy = event.clientY - active.y
    if (active.mode === 'move') {
      setBounds({
        ...active.bounds,
        x: Math.max(8, Math.min(active.bounds.x + dx, Math.max(8, window.innerWidth - active.bounds.width - 8))),
        y: Math.max(8, Math.min(active.bounds.y + dy, Math.max(8, window.innerHeight - active.bounds.height - 8))),
      })
    } else {
      setBounds({
        ...active.bounds,
        width: Math.max(320, Math.min(active.bounds.width + dx, Math.max(320, window.innerWidth - active.bounds.x - 8))),
        height: Math.max(360, Math.min(active.bounds.height + dy, Math.max(360, window.innerHeight - active.bounds.y - 8))),
      })
    }
  }
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) releaseDrag(false)
  }
  const maxResizeWidth = Math.max(320, (typeof window !== 'undefined' ? window.innerWidth : 1280) - bounds.x - 8)
  const maxResizeHeight = Math.max(360, (typeof window !== 'undefined' ? window.innerHeight : 800) - bounds.y - 8)
  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!dock.floating || isCompositionKey(event.nativeEvent)) return
    const step = event.shiftKey ? 40 : 16
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      setBounds(current => ({ ...current, width: Math.max(320, Math.min(current.width + step, maxResizeWidth)) }))
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      event.stopPropagation()
      setBounds(current => ({ ...current, width: Math.max(320, Math.min(current.width - step, maxResizeWidth)) }))
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      setBounds(current => ({ ...current, height: Math.max(360, Math.min(current.height + step, maxResizeHeight)) }))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      setBounds(current => ({ ...current, height: Math.max(360, Math.min(current.height - step, maxResizeHeight)) }))
    } else if (event.key === 'Home') {
      event.preventDefault()
      event.stopPropagation()
      setBounds(current => ({ ...current, width: 320, height: 360 }))
    } else if (event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      setBounds(current => ({ ...current, width: maxResizeWidth, height: maxResizeHeight }))
    }
  }
  return <div
    id="design-agent-dock"
    ref={root}
    className={`design-agent-dock${dock.floating ? ' is-floating' : ''}`}
    hidden={!dock.open}
    style={dock.floating ? { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height } : undefined}
    onPointerDown={beginDrag}
    onPointerMove={move}
    onPointerUp={endDrag}
    onPointerCancel={endDrag}
    onLostPointerCapture={endDrag}
  >
    <DesignAgentPanel
      editor={editor}
      desktop={desktop}
      initial={dock.initial}
      onImport={onImport}
      active={dock.open}
      focusSerial={dock.focusSerial}
      resumeSerial={dock.resumeSerial}
      floating={dock.floating}
      onToggleFloating={() => setAgentDockFloating(!dock.floating)}
      onClose={() => setAgentDockOpen(false)}
    />
    {dock.floating && (
      <div
        className="nomi-float-resize"
        role="separator"
        tabIndex={0}
        aria-label={locale === 'en' ? 'Resize assistant window' : '调整助手窗口大小'}
        aria-valuemin={320}
        aria-valuemax={Math.round(maxResizeWidth)}
        aria-valuenow={Math.round(bounds.width)}
        aria-valuetext={`${Math.round(bounds.width)} × ${Math.round(bounds.height)}`}
        onPointerDown={beginResize}
        onLostPointerCapture={endDrag}
        onKeyDown={onResizeKeyDown}
      />
    )}
  </div>
}
