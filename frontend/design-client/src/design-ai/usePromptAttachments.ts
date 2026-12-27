import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DesktopBridge } from '../desktop'
import type { ToolExecutionImage } from './mcp-tool-bridge'
import { bytesForFile } from '../host-picked-files'
import { createUnsupportedFeatureDiagnostic, type UnsupportedFeatureDiagnostic } from './unsupported-features'
import {
  admitPromptAttachment,
  attachmentCopy,
  attachmentNotice,
  canExtractVideoFrames,
  classifyPromptAttachmentFile,
  countPromptAttachments,
  countVisualAttachmentSlots,
  decodeTextAttachmentBytes,
  extractPdfText,
  extractVideoFrames,
  isPdfSignature,
  MAX_DOCUMENT_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_MEDIA_ATTACHMENTS,
  MAX_PROMPT_ATTACHMENTS,
  MAX_VIDEO_FRAMES,
  newAttachmentId,
  PromptAttachmentError,
  type AttachmentCounts,
  type AttachmentLocale,
  type PromptAttachment,
  type PromptAttachmentKind,
} from './prompt-attachments'
import { truncateText } from './text-bounds'

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new PromptAttachmentError('attachment_read_failed', 'Attachment did not produce a data URL'))
    }
    reader.onerror = () => reject(new PromptAttachmentError('attachment_read_failed', 'Attachment read failed'))
    reader.readAsDataURL(file)
  })
}

function readFileBytes(file: File): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(new Uint8Array(reader.result))
      else if (ArrayBuffer.isView(reader.result)) resolve(new Uint8Array(reader.result.buffer, reader.result.byteOffset, reader.result.byteLength))
      else reject(new PromptAttachmentError('attachment_read_failed', 'Attachment did not produce bytes'))
    }
    reader.onerror = () => reject(new PromptAttachmentError('attachment_read_failed', 'Attachment read failed'))
    reader.readAsArrayBuffer(file)
  })
}

export type PromptAttachmentsController = {
  attachments: PromptAttachment[]
  counts: AttachmentCounts
  addFiles(files: FileList | readonly File[]): Promise<void>
  appendToolImages(images: readonly ToolExecutionImage[]): { accepted: number; overflow: number }
  removeAttachment(id: string): void
  clearAttachments(): void
  setAttachments: React.Dispatch<React.SetStateAction<PromptAttachment[]>>
}

export function usePromptAttachments({
  locale,
  desktop,
  setError,
  setUnsupportedDiagnostic,
}: {
  locale: AttachmentLocale
  desktop?: DesktopBridge | null
  setError: (value: string) => void
  setUnsupportedDiagnostic: (value: UnsupportedFeatureDiagnostic | null) => void
}): PromptAttachmentsController {
  const [attachments, setAttachments] = useState<PromptAttachment[]>([])
  const mounted = useRef(true)
  const clearGeneration = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const attachmentsRef = useRef<PromptAttachment[]>(attachments)
  useEffect(() => { attachmentsRef.current = attachments }, [attachments])
  const counts = useMemo(() => countPromptAttachments(attachments), [attachments])
  const copy = attachmentCopy(locale)

  const addAttachments = useCallback((incoming: PromptAttachment[]) => {
    if (!incoming.length) return
    setAttachments(prev => {
      let next = [...prev]
      for (const attachment of incoming) {
        const current = countPromptAttachments(next)
        const usedVisualSlots = countVisualAttachmentSlots(next)
        const neededSlots = attachment.kind === 'video'
          ? Math.max(1, attachment.frames.length)
          : attachment.kind === 'image' ? 1 : 0
        if (neededSlots > 0 && usedVisualSlots + neededSlots > MAX_IMAGE_ATTACHMENTS) continue
        const admission = admitPromptAttachment(attachment.kind, attachment.bytes, current, usedVisualSlots)
        if (admission.ok) next = [...next, attachment].slice(0, MAX_PROMPT_ATTACHMENTS)
      }
      return next
    })
  }, [])

  const addFiles = useCallback(async (input: FileList | readonly File[]) => {
    const incoming = Array.from(input)
    if (!incoming.length) return
    const generation = clearGeneration.current
    const isCurrent = () => mounted.current && clearGeneration.current === generation
    const notices: string[] = []
    let sawVideoUnavailable = false
    let sawUnsupported = false
    let sawSupportedNonVideo = false
    const planned: Array<{ file: File; kind: PromptAttachmentKind; index: number }> = []
    const countsSnapshot = countPromptAttachments(attachmentsRef.current)
    const pendingCounts: AttachmentCounts = { ...countsSnapshot }
    let plannedVisualSlots = countVisualAttachmentSlots(attachmentsRef.current)
    const imageTooLarge = { count: 0 }
    const overflowByKind: Partial<Record<PromptAttachmentKind | 'total', number>> = {}

    for (const file of incoming) {
      const kind = classifyPromptAttachmentFile(file)
      if (kind !== 'unsupported' && kind !== 'video') sawSupportedNonVideo = true
      if (kind === 'video' && !canExtractVideoFrames()) {
        sawVideoUnavailable = true
        continue
      }
      if ((kind === 'image' || kind === 'video') && plannedVisualSlots >= MAX_IMAGE_ATTACHMENTS) {
        overflowByKind[kind === 'video' ? 'image' : kind] = (overflowByKind[kind === 'video' ? 'image' : kind] ?? 0) + 1
        continue
      }
      const admission = admitPromptAttachment(kind, file.size, pendingCounts, plannedVisualSlots)
      if (!admission.ok) {
        if (kind === 'unsupported' || admission.reason === 'unsupported') {
          sawUnsupported = true
          continue
        }
        if (admission.reason === 'too_large') {
          if (kind === 'image') imageTooLarge.count += 1
          else notices.push(attachmentNotice(locale, 'too_large', kind, file.size, pendingCounts))
          continue
        }
        if (pendingCounts.total >= MAX_PROMPT_ATTACHMENTS) {
          overflowByKind.total = (overflowByKind.total ?? 0) + 1
        } else {
          overflowByKind[kind] = (overflowByKind[kind] ?? 0) + 1
        }
        continue
      }
      if (kind === 'unsupported') continue
      planned.push({ file, kind, index: planned.length })
      pendingCounts.total += 1
      if (kind === 'image') { pendingCounts.images += 1; plannedVisualSlots += 1 }
      else if (kind === 'video') { pendingCounts.media += 1; plannedVisualSlots += 1 }
      else if (kind === 'audio') pendingCounts.media += 1
      else pendingCounts.documents += 1
    }

    const existingVisualSlots = countVisualAttachmentSlots(attachmentsRef.current)
    const plannedImages = planned.filter(item => item.kind === 'image').length
    const plannedVideos = planned.filter(item => item.kind === 'video')
    const availableVideoFrames = Math.max(0, MAX_IMAGE_ATTACHMENTS - existingVisualSlots - plannedImages)
    let extraFrames = Math.max(0, availableVideoFrames - plannedVideos.length)
    const videoFrameBudgets = new Map<File, number>()
    for (const video of plannedVideos) {
      const extra = Math.min(MAX_VIDEO_FRAMES - 1, extraFrames)
      videoFrameBudgets.set(video.file, 1 + extra)
      extraFrames -= extra
    }
    const runnable = planned
    if (imageTooLarge.count > 0) notices.unshift(copy.tooLarge('image', Math.round(MAX_IMAGE_ATTACHMENT_BYTES / (1024 * 1024))))
    if (overflowByKind.image) notices.unshift(copy.overflow('image'))
    if (overflowByKind.total) notices.unshift(copy.totalOverflow)
    for (const kind of ['pdf', 'text', 'json', 'code', 'video', 'audio'] as const) {
      if (overflowByKind[kind]) notices.push(copy.overflow(kind))
    }
    if (sawUnsupported) notices.push(copy.unsupported)
    if (notices.length) setError(notices.filter(Boolean).join(' '))
    else if (planned.length) setError('')
    if (sawVideoUnavailable) setUnsupportedDiagnostic(createUnsupportedFeatureDiagnostic('ai_video_reference'))
    else if (sawSupportedNonVideo) setUnsupportedDiagnostic(null)

    const imageReads = new Map<File, Promise<{ ok: true; data: string } | { ok: false; error: unknown }>>()
    for (const item of runnable) {
      if (item.kind === 'image') {
        imageReads.set(item.file, readFileAsDataUrl(item.file).then(
          data => ({ ok: true as const, data }),
          error => ({ ok: false as const, error }),
        ))
      }
    }
    for (const { file, kind } of runnable) {
      try {
        if (kind === 'image') {
          const read = await imageReads.get(file)
          if (!read) throw new PromptAttachmentError('attachment_read_failed', 'Image read did not start')
          if (!read.ok) throw read.error
          const data = read.data
          if (!isCurrent()) return
          addAttachments([{
            id: newAttachmentId(),
            kind: 'image',
            name: file.name || 'image',
            mimeType: file.type || 'image/png',
            bytes: file.size,
            createdAt: Date.now(),
            data,
          }])
          continue
        }
        const bytes = await readFileBytes(file)
        if (!isCurrent()) return
        if (kind === 'pdf') {
          if (!isPdfSignature(bytes)) throw new PromptAttachmentError('attachment_pdf_invalid', 'Invalid PDF')
          const extracted = extractPdfText(bytes)
          if (extracted.warning === 'no_extractable_text') setError(copy.pdfNoText)
          addAttachments([{
            id: newAttachmentId(),
            kind: 'pdf',
            name: file.name || 'document.pdf',
            mimeType: 'application/pdf',
            bytes: bytes.byteLength,
            createdAt: Date.now(),
            text: extracted.text,
            pageCount: extracted.pageCount,
            truncated: extracted.truncated,
            ...(extracted.warning ? { warning: copy.pdfNoText } : {}),
          }])
          continue
        }
        if (kind === 'video') {
          const extracted = await extractVideoFrames(new Blob([bytesForFile(bytes)], { type: file.type || 'video/mp4' }), {
            maxFrames: videoFrameBudgets.get(file) ?? 1,
          })
          if (!isCurrent()) return
          let transcript: string | undefined
          let transcriptStatus: 'transcribed' | 'unavailable' | undefined
          if (desktop?.designAttachments?.transcribeAudio) {
            const result = await desktop.designAttachments.transcribeAudio({ name: file.name || 'video', mimeType: file.type || 'video/mp4', bytes }).catch(() => null)
            if (!isCurrent()) return
            if (result?.status === 'ok') {
              transcript = truncateText(result.text, 40_000)
              transcriptStatus = 'transcribed'
            }
          }
          addAttachments([{
            id: newAttachmentId(),
            kind: 'video',
            name: file.name || 'video.mp4',
            mimeType: file.type || 'video/mp4',
            bytes: bytes.byteLength,
            createdAt: Date.now(),
            durationSec: extracted.durationSec,
            frames: extracted.frames,
            trimmed: extracted.trimmed,
            ...(transcript ? { transcript, transcriptStatus } : {}),
          }])
          continue
        }
        if (kind === 'audio') {
          let transcript = ''
          let transcriptStatus: 'transcribed' | 'unavailable' = 'unavailable'
          if (desktop?.designAttachments?.transcribeAudio) {
            const result = await desktop.designAttachments.transcribeAudio({ name: file.name || 'audio', mimeType: file.type || 'audio/mpeg', bytes }).catch(() => null)
            if (!isCurrent()) return
            if (result?.status === 'ok' && typeof result.text === 'string') {
              transcript = truncateText(result.text, 40_000)
              transcriptStatus = 'transcribed'
            } else {
              setError(copy.audioFailed)
            }
          } else {
            if (!isCurrent()) return
            setError(copy.audioUnavailable)
          }
          if (!isCurrent()) return
          addAttachments([{
            id: newAttachmentId(),
            kind: 'audio',
            name: file.name || 'audio',
            mimeType: file.type || 'audio/mpeg',
            bytes: bytes.byteLength,
            createdAt: Date.now(),
            transcript,
            transcriptStatus,
          }])
          continue
        }
        const decoded = decodeTextAttachmentBytes(bytes)
        if (!isCurrent()) return
        addAttachments([{
          id: newAttachmentId(),
          kind,
          name: file.name || 'document.txt',
          mimeType: file.type || (kind === 'json' ? 'application/json' : 'text/plain'),
          bytes: bytes.byteLength,
          createdAt: Date.now(),
          text: decoded.text,
          truncated: decoded.truncated,
        }])
      } catch (error) {
        if (!isCurrent()) return
        if (error instanceof PromptAttachmentError) {
          if (error.code === 'attachment_pdf_invalid') setError(copy.pdfInvalid)
          else if (error.code === 'attachment_pdf_encrypted') setError(copy.pdfEncrypted)
          else if (error.code === 'attachment_binary_text') setError(copy.binaryText)
          else if (error.code === 'video_extraction_unavailable') {
            setUnsupportedDiagnostic(createUnsupportedFeatureDiagnostic('ai_video_reference'))
          } else if (error.code === 'video_extraction_failed') setError(copy.videoFailed)
          else if (error.code === 'audio_transcription_failed') setError(copy.audioFailed)
          else if (error.code === 'attachment_too_large') setError(attachmentNotice(locale, 'too_large', kind, file.size))
          else setError(copy.readFailed)
        } else {
          setError(copy.readFailed)
        }
      }
    }
  }, [addAttachments, copy, desktop?.designAttachments, locale, setError, setUnsupportedDiagnostic])

  const appendToolImages = useCallback((images: readonly ToolExecutionImage[]) => {
    const current = countPromptAttachments(attachmentsRef.current)
    const visualRoom = Math.max(0, MAX_IMAGE_ATTACHMENTS - countVisualAttachmentSlots(attachmentsRef.current))
    const totalRoom = Math.max(0, MAX_PROMPT_ATTACHMENTS - current.total)
    const room = Math.min(visualRoom, totalRoom)
    const accepted = images.slice(0, room)
    const overflow = images.length - accepted.length
    if (overflow > 0) {
      setError(
        totalRoom < visualRoom
          ? copy.totalOverflow
          : attachmentNotice(locale, 'overflow', 'image', 0, current),
      )
    }
    if (accepted.length) {
      addAttachments(accepted.map(image => ({
        id: newAttachmentId(),
        kind: 'image' as const,
        name: 'Canvas screenshot',
        mimeType: image.mimeType || 'image/png',
        bytes: image.data.length,
        createdAt: Date.now(),
        data: image.data,
      })))
      if (overflow === 0) setError('')
    }
    return { accepted: accepted.length, overflow }
  }, [addAttachments, copy, locale, setError])

  const removeAttachment = useCallback((id: string) => {
    setAttachments(prev => prev.filter(item => item.id !== id))
  }, [])
  const clearAttachments = useCallback(() => {
    clearGeneration.current += 1
    attachmentsRef.current = []
    setAttachments([])
  }, [])

  return { attachments, counts, addFiles, appendToolImages, removeAttachment, clearAttachments, setAttachments }
}

export const PROMPT_ATTACHMENT_LIMITS = {
  MAX_DOCUMENT_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_MEDIA_ATTACHMENTS,
  MAX_PROMPT_ATTACHMENTS,
} as const
