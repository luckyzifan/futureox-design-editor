/** Lightweight image generation surface opened from the assistant toolbar,
 * inspector quick actions and ⌘K. It is intentionally separate from the full
 * model/settings dialog: when the host image service is not configured the
 * embedded form opens its connection guidance; when configured it lands
 * directly on generation controls. */
import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { ImagePlus, X } from 'lucide-react'
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import type { InterfaceLocale } from '../interface-preference'
import { modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from '../modal-keyboard'
import { DesignImageAssistant } from './DesignImageAssistant'

const COPY: Readonly<Record<InterfaceLocale, { title: string; close: string; hint: string }>> = {
  'zh-CN': {
    title: '图像生成',
    close: '关闭图像生成',
    hint: '连接本机宿主配置的图像服务后，可直接生成多图方案、改图或分离图层；无需打开完整设置。',
  },
  en: {
    title: 'Image generation',
    close: 'Close image generation',
    hint: 'Once the host-configured image service is connected, generate variants, edit images, or isolate layers right here without opening full settings.',
  },
}

export function ImageAssistantDialog({ editor, desktop, locale, onClose }: {
  editor: Editor
  desktop?: DesktopBridge | null
  locale: InterfaceLocale
  onClose(): void
}) {
  const text = COPY[locale] ?? COPY['zh-CN']
  const modal = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(modal, closeButton)
  useModalEscape(true, onClose)
  return createPortal(
    <div className="image-assistant-backdrop" role="presentation"
      {...modalBackdropProps(onClose)}>
      <section ref={modal} className="image-assistant-dialog" role="dialog" aria-modal="true"
        aria-label={text.title} data-testid="image-assistant-dialog" data-image-assistant="lightweight" tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <header className="image-assistant-dialog-head">
          <div className="image-assistant-dialog-title">
            <ImagePlus size={15} />
            <h2>{text.title}</h2>
          </div>
          <button ref={closeButton} type="button" className="nomi-icon-btn" aria-label={text.close} onClick={onClose}>
            <X size={14} />
          </button>
        </header>
        <p className="image-assistant-dialog-hint">{text.hint}</p>
        <div className="image-assistant-dialog-body">
          <DesignImageAssistant editor={editor} bridge={desktop?.designAi} />
        </div>
      </section>
    </div>,
    document.body,
  )
}
