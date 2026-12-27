import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Layers, Plus, Trash2, X } from 'lucide-react'
import type { Editor } from '../engine'
import { useEditorPanelSlice, useEditorReadOnly } from '../editor-selectors'
import { isProtectedPage } from '../fig-document'
import { useFigmaDevMode } from '../figma-dev-mode'
import { useInterfacePreferences } from '../interface-preference'
import { screenToWorld, worldToScreen } from '../canvas-camera'
import { editableOwnsKeyboard, menuOverlayOwnsEscape, modalOwnsKeyboard } from '../modal-keyboard'
import { commitPendingEdits } from '../pending-edits'
import { findNodePageId } from './design-changes'
import { aiWriteBlocked } from './write-access'
import {
  MAX_ANNOTATION_NOTE_LENGTH,
  MAX_ANNOTATION_QUEUE_ITEMS,
  addAnnotation,
  addAnnotationsForSelection,
  annotationQueueCopy,
  annotationQueueIssues,
  annotationQueueSnapshot,
  annotationWorldPoint,
  anchorFromWorldPoint,
  clearAnnotationQueue,
  closeAnnotationQueue,
  locateAnnotation,
  removeAnnotation,
  sendAnnotationQueue,
  setActiveAnnotation,
  subscribeAnnotationQueue,
  syncAnnotationQueueDocument,
  updateAnnotation,
} from './annotation-queue'
import './annotation-queue.css'

const queueHosts: symbol[] = []
const queueHostListeners = new Set<() => void>()

type CanvasClipRect = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

const FOREGROUND_OVERLAY_SELECTOR = [
  '[role="dialog"]:not(.ai-annotation-queue)',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '.command-search-dialog',
  '.settings-dialog',
  '.frame-preset-panel',
  '.nomi-model-popover',
  '.nomi-settings-modal',
  '.nomi-template-dialog',
  '.nomi-ctx-ring-tip',
  '.selection-ai-options-dialog',
  '.nomi-lightbox',
  '.property-color-popover',
  '.figma-font-popover',
  '.figma-shared-style-popover',
  '.variable-picker',
  '.sketch-customize-toolbar-popover',
  '.app-suggest-menu',
  '.app-select-menu',
  '.menu-select-menu',
  '.editable-context-menu',
  '[data-composer-palette]',
  '[data-popover]:not(.ai-annotation-queue)',
  '.comment-popover',
  '.sketch-fade-popup',
  '.file-menu',
  '.app-menu-dropdown',
  'details[open] .sketch-layer-filter-options',
  'details.workspace-actions[open]',
  'details[open].view-menu',
].join(', ')

function foregroundOverlayOwnsEscape(target: EventTarget | null): boolean {
  if (modalOwnsKeyboard(target) || modalOwnsKeyboard(document.activeElement) || menuOverlayOwnsEscape()) {
    return true
  }
  const targetElement = target instanceof Element ? target : null
  if (targetElement?.closest('.rich-text-editor')) return true
  if (targetElement && !targetElement.closest('.ai-annotation-queue') && editableOwnsKeyboard(targetElement)) {
    return true
  }
  return [...document.querySelectorAll(FOREGROUND_OVERLAY_SELECTOR)].some(
    element => !element.closest('details:not([open]), [hidden], [inert], [aria-hidden="true"]'),
  )
}

function visibleCanvasClipRect(canvas: HTMLElement | null): CanvasClipRect {
  if (!canvas) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  const rect = canvas.getBoundingClientRect()
  let left = rect.left
  let top = rect.top
  let right = rect.right
  let bottom = rect.bottom
  const shell = canvas.closest<HTMLElement>('.editor-shell')
  if (shell) {
    const header = shell.querySelector<HTMLElement>(':scope > .editor-header')
    if (header && !header.hidden) {
      const box = header.getBoundingClientRect()
      if (box.width > 0 && box.height > 0 && box.left < right && box.right > left &&
          box.top <= top + 1 && box.bottom > top && box.bottom < bottom) {
        top = box.bottom
      }
    }
    const leftSidebar = shell.querySelector<HTMLElement>('.adaptive-layers-shell')
    if (leftSidebar && !leftSidebar.hidden) {
      const box = leftSidebar.getBoundingClientRect()
      if (box.width > 0 && box.height > 0 && box.top < bottom && box.bottom > top &&
          box.left <= left + 1 && box.right > left && box.right < right) {
        left = box.right
      }
    }
    const rightSidebar = shell.querySelector<HTMLElement>('.properties-workspace')
    if (rightSidebar && !rightSidebar.hidden) {
      const box = rightSidebar.getBoundingClientRect()
      if (box.width > 0 && box.height > 0 && box.top < bottom && box.bottom > top &&
          box.right >= right - 1 && box.left < right && box.left > left) {
        right = box.left
      }
    }
  }
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)
  return { left, top, right: left + width, bottom: top + height, width, height }
}
function emitQueueHosts() {
  for (const listener of [...queueHostListeners]) listener()
}
function subscribeQueueHosts(listener: () => void) {
  queueHostListeners.add(listener)
  return () => { queueHostListeners.delete(listener) }
}
function claimQueueHost(id: symbol) {
  if (!queueHosts.includes(id)) {
    queueHosts.push(id)
    emitQueueHosts()
  }
  return () => {
    const index = queueHosts.indexOf(id)
    if (index >= 0) {
      queueHosts.splice(index, 1)
      emitQueueHosts()
    }
  }
}

/** Global canvas annotation queue overlay. Mounted by CommandSearch so it is
 * available even before the lazy assistant dock has been opened. */
export function AnnotationQueueHost({ editor }: { editor: Editor }) {
  const { locale, uiMode } = useInterfacePreferences()
  const readOnly = useEditorReadOnly(editor)
  const devMode = useFigmaDevMode()
  const copy = annotationQueueCopy(locale)
  const queue = useSyncExternalStore(subscribeAnnotationQueue, annotationQueueSnapshot, annotationQueueSnapshot)
  const panel = useEditorPanelSlice(editor, slice => ({
    docId: slice.doc.id,
    page: slice.page,
    selection: slice.selection,
    version: slice.version,
  }))
  const writeBlocked = readOnly || (uiMode === 'figma' && devMode) || aiWriteBlocked(editor)
  const view = useSyncExternalStore(editor.subscribeCamera, () => editor.effectiveView(), () => editor.effectiveView())
  const panelRef = useRef<HTMLElement>(null)
  const [hostId] = useState(() => Symbol('annotation-queue-host'))
  const isOwner = useSyncExternalStore(subscribeQueueHosts, () => queueHosts[0] === hostId, () => queueHosts[0] === hostId)
  const [notice, setNotice] = useState('')
  const [, setLayoutTick] = useState(0)

  useEffect(() => claimQueueHost(hostId), [hostId])

  useEffect(() => {
    syncAnnotationQueueDocument(editor)
  }, [editor, panel.docId])

  useEffect(() => {
    if (!queue.open || !isOwner) return
    const bump = () => setLayoutTick(current => current + 1)
    window.addEventListener('resize', bump)
    const host = document.querySelector<HTMLElement>('[data-testid="canvas"]')
    let observer: ResizeObserver | undefined
    if (host && typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(bump)
      observer.observe(host)
    }
    return () => {
      window.removeEventListener('resize', bump)
      observer?.disconnect()
    }
  }, [queue.open, isOwner])

  useEffect(() => {
    if (!queue.open || !isOwner || !queue.activeId) return
    const field = panelRef.current?.querySelector<HTMLTextAreaElement>(
      `[data-annotation-id="${queue.activeId}"] textarea`,
    )
    field?.focus({ preventScroll: true })
  }, [queue.open, queue.activeId, isOwner])

  useEffect(() => {
    if (!queue.open || !isOwner) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || event.isPrimary === false) return
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-ai-annotation-ui], .ai-annotation-pin')) return
      const host = target.closest<HTMLElement>('[data-testid="canvas"]')
      if (!host) return
      if (editor.state.busy || editor.interactionActive || aiWriteBlocked(editor)) return
      if (!commitPendingEdits(editor)) return
      if (aiWriteBlocked(editor)) return
      const rect = host.getBoundingClientRect()
      const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top }
      const world = screenToWorld(editor.effectiveView(), screen)
      const hit = editor.hit(world, true)
      if (!hit) return
      const hitPageId = findNodePageId(editor, hit) ?? editor.state.page
      if (isProtectedPage(editor.state.doc, hitPageId)) return
      const local = anchorFromWorldPoint(editor, hit, world)
      if (!local) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      editor.select([hit])
      const added = addAnnotation(editor, hit, '', local)
      setNotice(added ? '' : copy.limitReached(MAX_ANNOTATION_QUEUE_ITEMS))
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [queue.open, editor, copy, isOwner])

  useEffect(() => {
    if (!queue.open || !isOwner) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (foregroundOverlayOwnsEscape(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) closeAnnotationQueue()
    }
    const onWindowEscape = (event: KeyboardEvent) => {
      if (event.target !== window) return
      handleEscape(event)
    }
    document.addEventListener('keydown', handleEscape, false)
    window.addEventListener('keydown', onWindowEscape, false)
    return () => {
      document.removeEventListener('keydown', handleEscape, false)
      window.removeEventListener('keydown', onWindowEscape, false)
    }
  }, [queue.open, isOwner])

  useEffect(() => { if (!queue.open) setNotice('') }, [queue.open])

  if (!isOwner || !queue.open || queue.docId !== panel.docId || typeof document === 'undefined') return null

  const doc = editor.state.doc
  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
  const rect = canvas?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }
  const clip = visibleCanvasClipRect(canvas)
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : clip.width
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : clip.height
  const anchorLeft = clip.width > 0 ? clip.left : rect.left
  const anchorTop = clip.height > 0 ? clip.top : rect.top
  const panelLeft = Math.max(8, Math.min(anchorLeft + 12, Math.max(8, viewportWidth - 332)))
  const panelTop = Math.max(8, Math.min(anchorTop + 12, Math.max(8, viewportHeight - 420)))
  const issues = queue.items.length > 0 ? annotationQueueIssues(editor, queue.items, locale) : []
  const statusText = notice || issues[0] || ''
  const pageName = (pageId: string) => doc.pages.find(page => page.id === pageId)?.name || pageId

  const markers = clip.width > 0 && clip.height > 0
    ? queue.items.map((item, index) => {
      const world = annotationWorldPoint(editor, item)
      if (!world) return null
      const pageId = doc.nodes[item.nodeId] ? findNodePageId(editor, item.nodeId) ?? item.pageId : item.pageId
      if (pageId !== panel.page) return null
      const screen = worldToScreen(view, world)
      const viewportX = rect.left + screen.x
      const viewportY = rect.top + screen.y
      if (viewportX < clip.left || viewportX > clip.right || viewportY < clip.top || viewportY > clip.bottom) {
        return null
      }
      return (
        <button
          key={item.id}
          type="button"
          className={`ai-annotation-pin${queue.activeId === item.id ? ' is-active' : ''}`}
          data-testid="ai-annotation-pin"
          data-annotation-id={item.id}
          aria-label={copy.pinLabel(index + 1, item.nodeName)}
          title={`${item.nodeName}${item.note.trim() ? ` · ${item.note.trim()}` : ''}`}
          style={{ left: viewportX - clip.left, top: viewportY - clip.top }}
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            locateAnnotation(editor, item)
            setNotice('')
          }}
        >
          {index + 1}
        </button>
      )
    }).filter(Boolean)
    : []

  return createPortal(
    <>
      {markers.length > 0 && (
        <div
          className="ai-annotation-pin-layer"
          data-testid="ai-annotation-pin-layer"
          data-ui-mode={uiMode}
          style={{ left: clip.left, top: clip.top, width: clip.width, height: clip.height }}
        >
          {markers}
        </div>
      )}
      <section
        ref={panelRef}
        className="ai-annotation-queue"
        data-testid="ai-annotation-queue"
        data-ai-annotation-ui=""
        data-ui-mode={uiMode}
        aria-label={copy.title}
        style={{ position: 'fixed', left: panelLeft, top: panelTop, width: 320, zIndex: 72 }}
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (foregroundOverlayOwnsEscape(event.target)) return
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) closeAnnotationQueue()
        }}
      >
        <header className="ai-annotation-queue-head">
          <strong>
            <Layers size={13} aria-hidden="true" />
            <span>{copy.title}</span>
            <span className="ai-annotation-queue-count">{queue.items.length}/{MAX_ANNOTATION_QUEUE_ITEMS}</span>
          </strong>
          <button type="button" className="ai-annotation-btn ai-annotation-icon-btn" aria-label={copy.close} title={copy.close} onClick={closeAnnotationQueue}>
            <X size={11} aria-hidden="true" />
          </button>
        </header>
        <p className="ai-annotation-queue-hint">{copy.hint}</p>
        <div className="ai-annotation-queue-actions">
          <button
            type="button"
            className="ai-annotation-btn"
            data-testid="ai-annotation-add-selection"
            disabled={writeBlocked || panel.selection.length === 0 || queue.items.length >= MAX_ANNOTATION_QUEUE_ITEMS}
            title={writeBlocked ? copy.readOnlyBlocked : panel.selection.length === 0 ? copy.addSelectionDisabled : undefined}
            onClick={() => {
              if (aiWriteBlocked(editor)) {
                setNotice(copy.readOnlyBlocked)
                return
              }
              const result = addAnnotationsForSelection(editor)
              setNotice(result.skipped > 0 ? copy.limitReached(MAX_ANNOTATION_QUEUE_ITEMS) : '')
            }}
          >
            <Plus size={11} aria-hidden="true" />
            <span>{copy.addSelection(panel.selection.length)}</span>
          </button>
        </div>
        {queue.items.length === 0 ? (
          <p className="ai-annotation-queue-empty">{copy.empty}</p>
        ) : (
          <ul className="ai-annotation-queue-list">
            {queue.items.map((item, index) => {
              const node = doc.nodes[item.nodeId]
              const pageId = node ? findNodePageId(editor, item.nodeId) ?? item.pageId : item.pageId
              return (
                <li
                  key={item.id}
                  className={`ai-annotation-item${queue.activeId === item.id ? ' is-active' : ''}${node ? '' : ' is-missing'}`}
                  data-annotation-id={item.id}
                >
                  <div className="ai-annotation-item-head">
                    <button
                      type="button"
                      className="ai-annotation-layer"
                      data-testid="ai-annotation-locate"
                      disabled={!node}
                      title={copy.locate(item.nodeName)}
                      onClick={() => {
                        if (locateAnnotation(editor, item)) setNotice('')
                      }}
                    >
                      <Layers size={11} aria-hidden="true" />
                      <span>{item.nodeName}</span>
                      <code>{copy.pagePrefix} {pageName(pageId)}</code>
                    </button>
                    <button
                      type="button"
                      className="ai-annotation-btn ai-annotation-icon-btn"
                      data-testid="ai-annotation-remove"
                      aria-label={copy.remove(index)}
                      title={copy.remove(index)}
                      onClick={() => removeAnnotation(item.id)}
                    >
                      <Trash2 size={11} aria-hidden="true" />
                    </button>
                  </div>
                  {!node && <span className="ai-annotation-missing">{copy.layerMissing}</span>}
                  <textarea
                    data-testid="ai-annotation-note"
                    aria-label={copy.noteLabel(index)}
                    value={item.note}
                    maxLength={MAX_ANNOTATION_NOTE_LENGTH}
                    rows={2}
                    placeholder={copy.notePlaceholder}
                    onChange={event => {
                      updateAnnotation(item.id, { note: event.target.value })
                      if (notice) setNotice('')
                    }}
                    onFocus={() => setActiveAnnotation(item.id)}
                  />
                </li>
              )
            })}
          </ul>
        )}
        {statusText && <p className="ai-annotation-queue-status" role="status">{statusText}</p>}
        <footer className="ai-annotation-queue-foot">
          <button
            type="button"
            className="ai-annotation-btn"
            data-testid="ai-annotation-clear"
            disabled={queue.items.length === 0}
            onClick={() => {
              clearAnnotationQueue()
              setNotice('')
            }}
          >
            {copy.clear}
          </button>
          <button
            type="button"
            className="primary ai-annotation-queue-send"
            data-testid="ai-annotation-send"
            disabled={writeBlocked || queue.items.length === 0 || issues.length > 0}
            title={writeBlocked ? copy.readOnlyBlocked : undefined}
            onClick={() => {
              const result = sendAnnotationQueue(editor, locale)
              if (!result.sent) setNotice(result.reason || copy.empty)
            }}
          >
            {copy.send(queue.items.length)}
          </button>
        </footer>
      </section>
    </>,
    document.body,
  )
}
