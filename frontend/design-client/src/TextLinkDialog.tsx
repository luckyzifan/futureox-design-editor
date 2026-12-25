import { useEffect, useState, type FormEvent } from 'react'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { modalKeyDown } from './modal-keyboard'
import { translateProfessional } from './professional-dialog-messages'
import { styleTextRange } from './text'
import { normalizeSafePrototypeUrl } from './safe-url'

type TextLinkRequest = {
  editor: Editor
  textIds: string[]
  currentLink: string
}

const listeners = new Set<(request: TextLinkRequest) => void>()

const copy = {
  'zh-CN': {
    title: '创建链接',
    label: '链接 URL',
    placeholder: 'https://example.com',
    hint: '留空并确定可移除现有链接。仅支持 http://、https:// 或 mailto: 链接。',
    invalid: '仅支持 http://、https:// 或 mailto: 链接',
    readOnly: '当前文档为只读，无法修改文本链接',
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

export function applyTextLinkToNodes(editor: Editor, textIds: readonly string[], rawUrl: string): boolean {
  const checked = validateTextLinkUrl(rawUrl)
  if (!checked.ok) return false
  if (editor.readOnly) return false
  const parents = editor.parentMap(editor.state.doc)
  const liveIds = textIds.filter(id => {
    const node = editor.state.doc.nodes[id]
    return node?.kind === 'text' && !isEffectivelyLocked(editor.state.doc, id, parents)
  })
  if (!liveIds.length) return false
  const link = checked.url
  const versionBefore = editor.state.version
  editor.lastChangeOutcome = 'idle'
  editor.update(liveIds, n => {
    if (n.text.length > 0) styleTextRange(n, 0, n.text.length, { link })
  }, link ? '创建文本链接' : '移除文本链接')
  const outcome = editor.lastChangeOutcome as Editor['lastChangeOutcome']
  if (outcome === 'rejected') return false
  if (editor.state.version === versionBefore && outcome !== 'unchanged') return false
  return true
}

export function requestTextLinkDialog(editor: Editor, textIds: string[], currentLink: string): void {
  if (!textIds.length || editor.readOnly) return
  const parents = editor.parentMap(editor.state.doc)
  const editableIds = textIds.filter(id => {
    const node = editor.state.doc.nodes[id]
    return node?.kind === 'text' && !isEffectivelyLocked(editor.state.doc, id, parents)
  })
  if (!editableIds.length) return
  const request: TextLinkRequest = { editor, textIds: editableIds, currentLink }
  for (const listener of listeners) listener(request)
}

export function TextLinkDialog({ editor }: { editor: Editor }) {
  const { locale, uiMode } = useInterfacePreferences()
  const text = copy[locale]
  const [request, setRequest] = useState<TextLinkRequest | null>(null)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onRequest = (next: TextLinkRequest) => {
      if (next.editor !== editor) return
      setRequest(next)
      setValue(next.currentLink || 'https://')
      setError(null)
    }
    listeners.add(onRequest)
    return () => { listeners.delete(onRequest) }
  }, [editor])
  // A pending link dialog is dismissed when the shell switches layouts; the
  // dialog stays available in both layouts and can be opened again there.
  useEffect(() => {
    setRequest(null)
    setError(null)
  }, [uiMode])

  if (!request) return null

  const close = () => {
    setRequest(null)
    setError(null)
  }

  const commit = (raw: string) => {
    const checked = validateTextLinkUrl(raw)
    if (!checked.ok) {
      setError(text.invalid)
      return
    }
    const readOnlyNow = request.editor.readOnly
    if (!applyTextLinkToNodes(request.editor, request.textIds, raw)) {
      const reason = readOnlyNow && request.editor.readOnlyMessage
        ? translateProfessional(request.editor.readOnlyMessage, locale)
        : (readOnlyNow ? text.readOnly : text.blocked)
      setError(reason)
      return
    }
    close()
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    commit(value)
  }

  return (
    <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) close() }}>
      <section
        className="remote-modal text-link-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={text.title}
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
              type="text"
              inputMode="url"
              autoFocus
              value={value}
              placeholder={text.placeholder}
              aria-label={text.label}
              onFocus={e => e.currentTarget.select()}
              onChange={e => { setValue(e.target.value); if (error) setError(null) }}
            />
          </label>
          <p style={{ margin: 0, fontSize: 11, opacity: 0.72 }}>{text.hint}</p>
          {error && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--danger, #d93025)' }}>{error}</p>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            {request.currentLink && (
              <button type="button" className="dialog-btn" onClick={() => commit('')}>{text.remove}</button>
            )}
            <button type="button" className="dialog-btn" onClick={close}>{text.cancel}</button>
            <button type="submit" className="dialog-btn primary">{text.confirm}</button>
          </div>
        </form>
      </section>
    </div>
  )
}
