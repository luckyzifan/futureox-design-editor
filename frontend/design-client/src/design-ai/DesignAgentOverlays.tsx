import {
  Children,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Sparkles, X } from 'lucide-react'
import type { Editor } from '../engine'
import { modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from '../modal-keyboard'
import { AgentSettings, type AgentSettingsSectionId } from './AgentSettings'
import { placeFixedPopoverAboveAnchor } from './ModelPickerPopover'

/** Settings dialog: owns focus, traps Tab, closes on Escape and restores the opener. */
export function AgentSettingsModal({ section, editor, locale, onClose }: {
  section: AgentSettingsSectionId
  editor: Editor
  locale: 'zh-CN' | 'en'
  onClose(): void
}) {
  const modal = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(modal, closeButton)
  useModalEscape(true, onClose)
  return createPortal(
    <div className="nomi-settings-backdrop" role="presentation" {...modalBackdropProps(onClose)}>
      <section ref={modal} className="nomi-settings-modal" role="dialog" aria-modal="true"
        aria-label={locale === 'en' ? 'AI Design Assistant Local Settings' : 'AI 设计助手本地设置'} tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <header className="nomi-settings-modal-head">
          <div className="nomi-settings-modal-title">
            <Sparkles size={15} />
            <h2>{locale === 'en' ? 'AI Design Assistant Settings (Local-first)' : 'AI 设计助手设置（本地优先）'}</h2>
          </div>
          <button ref={closeButton} type="button" className="nomi-icon-btn"
            aria-label={locale === 'en' ? 'Close settings' : '关闭设置'} onClick={onClose}>
            <X size={14} />
          </button>
        </header>
        <div className="nomi-settings-modal-body">
          <AgentSettings initialSection={section} editor={editor} />
        </div>
      </section>
    </div>,
    document.body,
  )
}

/** Image lightbox uses the same modal keyboard contract: Escape closes, focus stays inside.
 * Portaled to <body> so the floating dock's `overflow: hidden` and its scroll
 * containers cannot clip the viewport-fixed overlay (#3090). */
export function ImageLightbox({ src, locale, onClose }: { src: string; locale: 'zh-CN' | 'en'; onClose(): void }) {
  const dialog = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, closeButton)
  useModalEscape(true, onClose)
  return createPortal(<div ref={dialog} className="nomi-lightbox" role="dialog" aria-modal="true" aria-label={locale === 'en' ? 'Image preview' : '图片预览'} tabIndex={-1}
    onKeyDown={event => modalKeyDown(event, onClose)}
    {...modalBackdropProps(onClose)}>
    <img src={src} alt={locale === 'en' ? 'Full-size preview' : '大图预览'} />
    <button ref={closeButton} type="button" className="nomi-lightbox-close" aria-label={locale === 'en' ? 'Close image preview' : '关闭图片预览'} onClick={onClose}>×</button>
  </div>, document.body)
}

/** Composer `/` and `@` completion palettes open upwards above the input box.
 * The composer is its own `overflow-y: auto` scroll container capped at 48% of
 * the panel, so an absolutely positioned palette was clipped by that container
 * (the top rows were invisible and could not be clicked). Like the model picker,
 * the palette is portaled to <body> and placed in viewport coordinates; CSS owns
 * `position: fixed`, this component owns `left`/`top`/`width` and re-measures on
 * scroll, resize and while the match list shrinks. */
export function ComposerPalette({ anchor, active, className, label, onDismiss, children }: {
  anchor: RefObject<HTMLDivElement | null>
  active: boolean
  className?: string
  label: string
  onDismiss?: () => void
  children: ReactNode
}) {
  const palette = useRef<HTMLDivElement>(null)
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  const [blurred, setBlurred] = useState(false)
  const [box, setBox] = useState<{ left: number; top: number; width: number | null } | null>(null)
  const visible = active && !blurred
  const childCount = Children.count(children)

  useEffect(() => {
    if (!active) setBlurred(false)
  }, [active])

  const measure = useCallback(() => {
    const anchorElement = anchor.current
    if (!visible || !anchorElement) return
    const rect = anchorElement.getBoundingClientRect()
    const own = palette.current?.getBoundingClientRect()
    // The palette spans the composer box. Height comes from the rendered list so
    // a shrinking match count keeps the palette flush with the input; jsdom and
    // the first layout pass report zero rects, so fall back to the 260px cap.
    const width = Math.round(rect.width)
    const height = Math.round(own && own.height > 0 ? own.height : 260)
    const placed = placeFixedPopoverAboveAnchor(
      rect,
      { width, height },
      { width: window.innerWidth, height: window.innerHeight },
      'left',
      6,
      8,
    )
    setBox(current => current && current.left === placed.left && current.top === placed.top && current.width === (width > 0 ? width : null)
      ? current
      : { ...placed, width: width > 0 ? width : null })
  }, [visible, anchor])
  useLayoutEffect(() => {
    if (visible) measure()
  }, [visible, measure, childCount])
  useEffect(() => {
    if (!visible) return
    const onBlur = () => {
      setBlurred(true)
      onDismissRef.current?.()
    }
    window.addEventListener('resize', measure)
    window.addEventListener('blur', onBlur)
    document.addEventListener('scroll', measure, true)
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(measure)
      if (anchor.current) observer.observe(anchor.current)
      if (palette.current) observer.observe(palette.current)
    }
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('scroll', measure, true)
      observer?.disconnect()
    }
  }, [visible, measure, anchor])
  if (!visible) return null
  return createPortal(
    <div
      ref={palette}
      className={`nomi-slash-palette${className ? ` ${className}` : ''}`}
      role="listbox"
      aria-label={label}
      data-composer-palette=""
      style={box ? { left: box.left, top: box.top, width: box.width ?? undefined } : undefined}
    >
      {children}
    </div>,
    document.body,
  )
}
