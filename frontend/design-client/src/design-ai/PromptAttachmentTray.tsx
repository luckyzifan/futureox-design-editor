import { forwardRef } from 'react'
import { BookOpen, X } from 'lucide-react'
import { HostFileInput } from '../HostFileInput'
import {
  attachmentLocaleFor,
  PROMPT_ATTACHMENT_ACCEPT,
  formatAttachmentTimestamp,
  isDocumentPromptAttachment,
  promptAttachmentDetail,
  promptAttachmentKindLabel,
  type PromptAttachment,
} from './prompt-attachments'
import type { MakeKit } from './make-kits-types'
import { MAKE_KIT_LIMITS } from './make-kits-types'

const TRAY_COPY = {
  'zh-CN': {
    kits: 'Make Kits',
    attachKit: (name: string) => `附带 Make Kit：${name}`,
    configureKits: '配置 Make Kits',
    attachments: '提示词附件',
    remove: (name: string) => `移除附件 ${name}`,
    openImage: (name: string) => `预览图片 ${name}`,
    videoFrames: (count: number) => `${count} 帧`,
    noFrames: '未抽帧',
  },
  en: {
    kits: 'Make Kits',
    attachKit: (name: string) => `Attach Make Kit: ${name}`,
    configureKits: 'Configure Make Kits',
    attachments: 'Prompt attachments',
    remove: (name: string) => `Remove attachment ${name}`,
    openImage: (name: string) => `Preview image ${name}`,
    videoFrames: (count: number) => `${count} frames`,
    noFrames: 'no frames',
  },
} as const

type HiddenInputProps = {
  onFiles: (files: File[]) => void
}

/** Hidden bounded file picker exposed for the composer's image/attachment button. */
export const PromptAttachmentFileInput = forwardRef<HTMLInputElement, HiddenInputProps>(function PromptAttachmentFileInput({ onFiles }, ref) {
  return (
    <HostFileInput
      ref={ref}
      accept={PROMPT_ATTACHMENT_ACCEPT}
      multiple
      hidden
      onFiles={files => { if (files.length) onFiles(files) }}
    />
  )
})

export function PromptContextTray({
  locale,
  attachments,
  kits,
  attachedKitIds,
  onToggleKit,
  onRemoveAttachment,
  onPreviewImage,
  onOpenKitsSettings,
}: {
  locale: 'zh-CN' | 'en'
  attachments: readonly PromptAttachment[]
  kits: readonly MakeKit[]
  attachedKitIds: readonly string[]
  onToggleKit: (id: string) => void
  onRemoveAttachment: (id: string) => void
  onPreviewImage: (src: string) => void
  onOpenKitsSettings: () => void
}) {
  const copy = TRAY_COPY[attachmentLocaleFor(locale)]
  const enabledKits = kits.filter(kit => kit.enabled)
  const enabledKitIds = new Set(enabledKits.map(kit => kit.id))
  const attached = attachedKitIds
    .filter(id => enabledKitIds.has(id))
    .slice(0, MAKE_KIT_LIMITS.maxAttachedKits)
  return (
    <div className="nomi-prompt-context-tray" data-testid="prompt-context-tray">
      <div className="nomi-kit-pill-bar" aria-label={copy.kits} data-testid="make-kit-bar">
          <button
            type="button"
            className="nomi-kit-pill nomi-kit-manage"
            onClick={onOpenKitsSettings}
            aria-label={copy.configureKits}
            title={copy.configureKits}
          >
            <BookOpen size={11} aria-hidden="true" />
            <span>{copy.kits}{kits.length > 0 ? ` (${kits.length})` : ''}</span>
          </button>
          {enabledKits.map(kit => {
            const active = attached.includes(kit.id)
            return (
              <button
                key={kit.id}
                type="button"
                className={`nomi-kit-pill${active ? ' is-active' : ''}`}
                data-make-kit={kit.id}
                aria-pressed={active}
                aria-label={copy.attachKit(kit.name)}
                title={`${kit.name}${kit.description ? ` · ${kit.description}` : ''}`}
                onClick={() => onToggleKit(kit.id)}
              >
                <span>{kit.name}</span>
              </button>
            )
          })}
      </div>
      {attachments.length > 0 && (
        <div className="nomi-attach-row" aria-label={copy.attachments} data-testid="prompt-attachment-row">
          {attachments.map((attachment, idx) => {
            const label = promptAttachmentKindLabel(attachment.kind, attachmentLocaleFor(locale))
            const detail = promptAttachmentDetail(attachment, attachmentLocaleFor(locale))
            const isImage = attachment.kind === 'image'
            const videoFrame = attachment.kind === 'video' && attachment.frames.length > 0 ? attachment.frames[0].dataUrl : null
            const preview = isImage ? attachment.data : videoFrame
            return (
              <div
                key={attachment.id}
                className={`nomi-attach-item is-${attachment.kind}`}
                data-attachment-kind={attachment.kind}
                data-attachment-id={attachment.id}
              >
                {preview ? (
                  <button
                    type="button"
                    className="nomi-attach-thumb-btn"
                    aria-label={copy.openImage(attachment.name)}
                    title={attachment.kind === 'video'
                      ? `${formatAttachmentTimestamp(attachment.durationSec)} · ${copy.videoFrames(attachment.frames.length)}`
                      : copy.openImage(attachment.name)}
                    onClick={() => onPreviewImage(isImage ? attachment.data : videoFrame ?? '')}
                  >
                    <img
                      src={preview}
                      alt={attachment.name}
                      className="nomi-attach-thumb"
                    />
                  </button>
                ) : (
                  <span className="nomi-attach-badge" aria-hidden="true">{label}</span>
                )}
                <span className="nomi-attach-meta">
                  <span className="nomi-attach-name" title={attachment.name}>{attachment.name}</span>
                  <span className="nomi-attach-detail">
                    {isImage ? label : label} · {detail || (attachment.kind === 'video' ? copy.noFrames : '')}
                  </span>
                </span>
                {isDocumentPromptAttachment(attachment) && !attachment.text && attachment.kind === 'pdf' && (
                  <span className="nomi-attach-warning" title={attachment.warning ?? ''}>!</span>
                )}
                <button
                  type="button"
                  className="nomi-attach-remove"
                  aria-label={copy.remove(attachment.name)}
                  onClick={() => onRemoveAttachment(attachment.id)}
                >
                  <X size={10} />
                </button>
                <span className="nomi-visually-hidden">{idx + 1}</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
