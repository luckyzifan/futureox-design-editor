import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { translateProfessional } from './professional-dialog-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { styleTextRange } from './text'
import { normalizeSafePrototypeUrl } from './safe-url'

type TextLinkRequest = {
  editor: Editor
  textIds: string[]
  currentLink: string
  session: number
  docId: string
}

type TextLinkRejectReason = 'invalid' | 'read-only' | 'protected' | 'locked' | 'empty' | 'no-targets' | 'rejected'

const listeners = new Set<(request: TextLinkRequest) => void>()

const copy = {
  'zh-CN': {
    title: '创建链接',
    label: '链接 URL',
    placeholder: 'https://example.com',
    hint: '留空并确定可移除现有链接。仅支持 http://、https:// 或 mailto: 链接。',
    invalid: '仅支持 http://、https:// 或 mailto: 链接',
    readOnly: '当前文档为只读，无法修改文本链接',
    protectedTarget: '受保护的外部组件库或系统页面中的文本链接不可修改',
    emptyText: '空文本图层无法添加链接，请先输入文字',
    blocked: '无法修改所选文本链接，请先解锁图层及其父级后重试',
    remove: '移除链接',
    cancel: '取消',
    confirm: '确定',
    close: '关闭',
  },
  en: {
    title: 'Create Link',
    label: 'Link URL',
    placeholder: 'https://example.com',
    hint: 'Leave empty and confirm to remove an existing link. Only http://, https://, and mailto: URLs are supported.',
    invalid: 'Only http://, https://, and mailto: links are supported',
    readOnly: 'This document is read-only. Text links cannot be modified.',
    protectedTarget: 'Text links on protected external library or system pages cannot be modified.',
    emptyText: 'Cannot add a link to an empty text layer. Enter text first.',
    blocked: 'Could not update the text link. Unlock the layer and its parent layers, then try again.',
    remove: 'Remove link',
    cancel: 'Cancel',
    confirm: 'Confirm',
    close: 'Close',
  },
} as const

export function validateTextLinkUrl(raw: string): { ok: true; url: string | undefined } | { ok: false } {
  if (!raw.trim()) return { ok: true, url: undefined }
  const url = normalizeSafePrototypeUrl(raw)
  if (!url) return { ok: false }
  return { ok: true, url }
}

function applyTextLinkResult(
  editor: Editor,
  textIds: readonly string[],
  rawUrl: string,
): { ok: true } | { ok: false; reason: TextLinkRejectReason } {
  const checked = validateTextLinkUrl(rawUrl)
  if (!checked.ok) return { ok: false, reason: 'invalid' }
  if (editor.readOnly) return { ok: false, reason: 'read-only' }
  if (!textIds.length) return { ok: false, reason: 'no-targets' }
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  if (textIds.some(id => doc.nodes[id] && protectedNodeReason(doc, id, scope) !== null)) {
    return { ok: false, reason: 'protected' }
  }
  if (textIds.some(id => doc.nodes[id] && isEffectivelyLocked(doc, id, parents))) {
    return { ok: false, reason: 'locked' }
  }
  const liveIds = textIds.filter(id => doc.nodes[id]?.kind === 'text')
  if (!liveIds.length) return { ok: false, reason: 'no-targets' }
  if (liveIds.some(id => doc.nodes[id].text.length === 0)) {
    return { ok: false, reason: 'empty' }
  }
  const link = checked.url
  const versionBefore = editor.state.version
  editor.lastChangeOutcome = 'idle'
  editor.update(liveIds, n => {
    styleTextRange(n, 0, n.text.length, { link })
  }, link ? '创建文本链接' : '移除文本链接')
  const outcome = editor.lastChangeOutcome as Editor['lastChangeOutcome']
  if (outcome === 'rejected') return { ok: false, reason: editor.readOnly ? 'read-only' : 'rejected' }
  if (editor.state.version === versionBefore && outcome !== 'unchanged') return { ok: false, reason: 'rejected' }
  return { ok: true }
}

export function applyTextLinkToNodes(editor: Editor, textIds: readonly string[], rawUrl: string): boolean {
  return applyTextLinkResult(editor, textIds, rawUrl).ok
}

export function requestTextLinkDialog(editor: Editor, textIds: string[], currentLink: string): void {
  if (!textIds.length || editor.readOnly) return
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  if (textIds.some(id => doc.nodes[id] && (
    protectedNodeReason(doc, id, scope) !== null || isEffectivelyLocked(doc, id, parents)
  ))) return
  const editableIds = textIds.filter(id => doc.nodes[id]?.kind === 'text')
  if (!editableIds.length || editableIds.some(id => doc.nodes[id].text.length === 0)) return
  const request: TextLinkRequest = {
    editor,
    textIds: editableIds,
    currentLink,
    session: editor.sessionGeneration,
    docId: doc.id,
  }
  for (const listener of listeners) listener(request)
}

export function TextLinkDialog({ editor }: { editor: Editor }) {
  const { locale, uiMode } = useInterfacePreferences()
  const text = copy[locale]
  const editorReadOnly = useEditorReadOnly(editor)
  const [request, setRequest] = useState<TextLinkRequest | null>(null)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pointerDismissed = useRef(false)

  const close = useCallback(() => {
    pointerDismissed.current = false
    setRequest(null)
    setError(null)
  }, [])

  useModalOwnership(backdropRef, inputRef, undefined, Boolean(request))
  useModalEscape(Boolean(request), close)

  useEffect(() => {
    const onRequest = (next: TextLinkRequest) => {
      if (next.editor !== editor) return
      pointerDismissed.current = false
      setRequest(next)
      setValue(next.currentLink || 'https://')
      setError(null)
    }
    listeners.add(onRequest)
    return () => { listeners.delete(onRequest) }
  }, [editor])
  // Dismiss any pending dialog immediately if another document or session loads.
  useEffect(() => {
    if (!request) return
    const syncSession = () => {
      if (
        request.editor.sessionGeneration !== request.session ||
        request.editor.state.doc.id !== request.docId
      ) {
        close()
      }
    }
    syncSession()
    return request.editor.subscribe(syncSession)
  }, [request, close])
  // A pending link dialog is dismissed when the shell switches layouts; the
  // dialog stays available in both layouts and can be opened again there.
  useEffect(() => {
    close()
  }, [uiMode, close])

  if (!request) return null

  const readOnlyNow = editorReadOnly || request.editor.readOnly
  const readOnlyNotice = readOnlyNow
    ? (request.editor.readOnlyMessage
        ? translateProfessional(request.editor.readOnlyMessage, locale)
        : text.readOnly)
    : null

  const commit = (raw: string) => {
    if (
      request.editor.sessionGeneration !== request.session ||
      request.editor.state.doc.id !== request.docId
    ) {
      close()
      return
    }
    const checked = validateTextLinkUrl(raw)
    if (!checked.ok) {
      setError(text.invalid)
      return
    }
    const isReadOnly = request.editor.readOnly
    const result = applyTextLinkResult(request.editor, request.textIds, raw)
    if (!result.ok) {
      const reason = result.reason === 'read-only' || isReadOnly
        ? (request.editor.readOnlyMessage
            ? translateProfessional(request.editor.readOnlyMessage, locale)
            : text.readOnly)
        : result.reason === 'protected'
          ? text.protectedTarget
          : result.reason === 'empty'
            ? text.emptyText
            : text.blocked
      setError(reason)
      return
    }
    close()
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (readOnlyNow) return
    commit(value)
  }

  const alertMessage = error ?? readOnlyNotice
  const modal = (
    <div
      ref={backdropRef}
      className="modal-backdrop"
      onPointerDown={e => {
        e.stopPropagation()
        dismissModalBackdrop(e, close, pointerDismissed)
      }}
      onClick={e => dismissModalBackdrop(e, close, pointerDismissed)}
    >
      <section
        className="remote-modal text-link-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={text.title}
        tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, close)}
      >
        <h2>
          {text.title}
          <button type="button" aria-label={text.close} onClick={close}>×</button>
        </h2>
        <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
            <span>{text.label}</span>
            <input
              ref={inputRef}
              type="text"
              inputMode="url"
              autoFocus
              disabled={readOnlyNow}
              value={value}
              placeholder={text.placeholder}
              aria-label={text.label}
              onFocus={e => e.currentTarget.select()}
              onChange={e => { setValue(e.target.value); if (error) setError(null) }}
            />
          </label>
          <p style={{ margin: 0, fontSize: 11, opacity: 0.72 }}>{text.hint}</p>
          {alertMessage && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--workspace-danger, #d93025)' }}>{alertMessage}</p>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            {request.currentLink && (
              <button type="button" className="dialog-btn" disabled={readOnlyNow} onClick={() => commit('')}>{text.remove}</button>
            )}
            <button type="button" className="dialog-btn" onClick={close}>{text.cancel}</button>
            <button type="submit" className="dialog-btn primary" disabled={readOnlyNow}>{text.confirm}</button>
          </div>
        </form>
      </section>
    </div>
  )
  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal
}
