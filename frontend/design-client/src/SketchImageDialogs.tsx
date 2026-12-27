import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SketchListOptionsDialog } from './SketchListOptionsDialog'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { HostFileInput } from './HostFileInput'
import { RASTER_MIME_ACCEPT } from './embedded-raster'
import { imageData } from './image-import'
import { useInterfacePreferences } from './interface-preference'
import { dismissModalBackdrop, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { isProtectedPage } from './protected-node'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  replaceImageLayerSource,
  runHostBackgroundRemoval,
  subscribeReduceSizeDialog,
  subscribeRemoveBackgroundSheet,
  subscribeReplaceImagePicker,
  type BackgroundRemovalMode,
  type ImageReductionPlan,
} from './sketch-image-commands'
import { formatBytesDecimal } from './shared/format-helpers'

function safeRemoveBgError(
  result: { status: 'error' | 'unavailable'; code?: string },
  en: boolean,
): string {
  if (result.status === 'unavailable' || result.code === 'IMAGE_SEGMENTATION_UNAVAILABLE') {
    return en ? 'Local background removal is unavailable on this host.' : '当前设备暂不支持本地背景移除。'
  }
  switch (result.code) {
    case 'NO_IMAGE_FILL':
      return en ? 'The selected layer has no bitmap image.' : '所选图层没有位图图像。'
    case 'INVALID_SELECTION':
      return en ? 'Select unlocked image layers.' : '请选择未锁定的图像图层。'
    case 'INVALID_HOST_IMAGE':
      return en ? 'Returned image format is not supported.' : '返回的图像格式不受支持。'
    case 'STALE_SESSION':
      return en ? 'Document changed while removing background.' : '移除背景期间文档已变化，未应用更改。'
    case 'COMMIT_FAILED':
      return en ? 'Failed to apply background removal result.' : '应用背景移除结果失败。'
    default:
      return en ? 'Could not remove background. Please try again.' : '移除背景失败，请稍后重试。'
  }
}

export function SketchImageDialogs({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const editorState = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, busy: panel.busy, interactionActive: editor.interactionActive }),
  )
  const reduceProtectedPage = isProtectedPage(editorState.doc, editorState.page)
  const reduceBlocked = readOnly || reduceProtectedPage || editorState.busy || editorState.interactionActive

  // 1. Replace… hidden file picker
  const replaceInput = useRef<HTMLInputElement>(null)
  const replaceTarget = useRef<{ nodeId: string; session: number; docId: string } | null>(null)
  useEffect(() => subscribeReplaceImagePicker(req => {
    if (req.editor !== editor) return
    replaceTarget.current = { nodeId: req.nodeId, session: editor.sessionGeneration, docId: editor.state.doc.id }
    if (replaceInput.current) {
      replaceInput.current.value = ''
      replaceInput.current.click()
    }
  }), [editor])

  // 2. Reduce Image Size… / File > Reduce File Size… dialog
  const [reduceState, setReduceState] = useState<{
    scope: 'selection' | 'document'
    loading: boolean
    plan?: ImageReductionPlan
    error?: string
    doc: typeof editor.state.doc
    epoch: number
    version: number
    targetNodeIds?: string[]
  } | null>(null)

  const reduceRequest = useRef(0)
  useEffect(() => {
    const unsubscribe = subscribeReduceSizeDialog(req => {
      if (req.editor !== editor) return
      const doc = editor.state.doc
      const epoch = editor.sessionGeneration
      const version = editor.state.version
      const targetNodeIds = req.scope === 'selection' ? [...editor.topSelection()] : undefined
      const request = ++reduceRequest.current
      reducePointerDismissed.current = false
      reducePointerDownInside.current = false
      setReduceState({ scope: req.scope, loading: true, doc, epoch, version, targetNodeIds })
      void analyzeImageSizeReduction(doc, targetNodeIds)
        .then(plan => {
          if (request !== reduceRequest.current) return
          setReduceState(prev => (prev ? { ...prev, loading: false, plan } : null))
        })
        .catch(error => {
          void error
          if (request !== reduceRequest.current) return
          setReduceState(prev => (prev ? { ...prev, loading: false, error: en ? 'Could not analyze image sizes.' : '无法分析图像大小。' } : null))
        })
    })
    return () => {
      reduceRequest.current += 1
      unsubscribe()
    }
  }, [editor, en])

  // 3. Remove Background Sheet (cancellable progress UI, host-gated)
  const [bgState, setBgState] = useState<{
    mode: BackgroundRemovalMode
    running: boolean
    progress: number
    statusText: string
    error?: string
  } | null>(null)
  const bgAbort = useRef<AbortController | null>(null)

  // Both sheets go through the shared modal ownership + keyboard path so Esc
  // works wherever focus sits inside the card, like every other dialog (#3045).
  const reduceDialog = useRef<HTMLDivElement>(null)
  const reduceCancel = useRef<HTMLButtonElement>(null)
  const reducePointerDismissed = useRef(false)
  const reducePointerDownInside = useRef(false)
  useModalOwnership(reduceDialog, reduceCancel, undefined, reduceState !== null)
  const bgDialog = useRef<HTMLDivElement>(null)
  const bgClose = useRef<HTMLButtonElement>(null)
  const bgPointerDismissed = useRef(false)
  const bgPointerDownInside = useRef(false)
  const closeBackgroundSheet = () => {
    bgAbort.current?.abort()
    setBgState(null)
  }
  useModalOwnership(bgDialog, bgClose, undefined, bgState !== null)

  useEffect(() => subscribeRemoveBackgroundSheet(req => {
    if (req.editor !== editor) return
    bgAbort.current?.abort()
    const controller = new AbortController()
    bgAbort.current = controller
    bgPointerDismissed.current = false
    bgPointerDownInside.current = false
    setBgState({
      mode: req.mode,
      running: true,
      progress: 10,
      statusText: req.mode === 'people'
        ? (en ? 'Preparing person background removal…' : '正在准备人物背景移除…')
        : (en ? 'Preparing object background removal…' : '正在准备物体背景移除…'),
    })
    void runHostBackgroundRemoval(editor, req.mode, {
      signal: controller.signal,
      onProgress: (progress, statusText) => {
        if (!controller.signal.aborted) {
          setBgState(prev => (prev ? { ...prev, progress, statusText } : null))
        }
      },
    }).then(result => {
      if (controller.signal.aborted) return
      if (result.status === 'ok') {
        setBgState(null)
        editor.notify(req.mode === 'people'
          ? (en ? 'Removed background from people' : '已从人物移除背景')
          : (en ? 'Removed background from object' : '已从物体移除背景'))
      } else if (result.status === 'cancelled') {
        setBgState(null)
      } else {
        setBgState(prev => (prev ? { ...prev, running: false, progress: 0, error: safeRemoveBgError(result, en) } : null))
      }
    })
  }), [editor, en])

  useEffect(() => () => { bgAbort.current?.abort() }, [])

  return (
    <>
      <SketchListOptionsDialog editor={editor} />
      <HostFileInput
        ref={replaceInput}
        accept={RASTER_MIME_ACCEPT}
        hidden
        data-testid="sketch-image-replace-input"
        onFiles={async files => {
          const file = files[0]
          const target = replaceTarget.current
          replaceTarget.current = null
          if (!file || !target) return
          if (editor.sessionGeneration !== target.session || editor.state.doc.id !== target.docId) return
          try {
            const doc = editor.state.doc
            const maxPixels = doc.colorManagement ? 8_388_608 : 16_777_216
            const loaded = await imageData(file, maxPixels, doc.colorManagement)
            if (editor.sessionGeneration !== target.session || editor.state.doc.id !== target.docId) return
            replaceImageLayerSource(editor, target.nodeId, loaded.data)
          } catch (error) {
            void error
            editor.notify(en ? 'Could not replace image.' : '无法替换图像。')
          }
        }}
      />

      {reduceState && createPortal(
        <div
          className="modal-backdrop"
          role="presentation"
          onPointerDown={event => {
            event.stopPropagation()
            if (event.target !== event.currentTarget) {
              reducePointerDownInside.current = true
              return
            }
            reducePointerDownInside.current = false
            if (reduceState.loading) {
              event.preventDefault()
              return
            }
            dismissModalBackdrop(event, () => setReduceState(null), reducePointerDismissed, false)
          }}
          onClick={event => {
            event.stopPropagation()
            if (reducePointerDownInside.current) {
              reducePointerDownInside.current = false
              return
            }
            dismissModalBackdrop(event, () => setReduceState(null), reducePointerDismissed, reduceState.loading)
          }}
        >
          <div
            ref={reduceDialog}
            className="modal-card"
            role="dialog"
            aria-modal="true"
            tabIndex={-1}
            data-testid="sketch-reduce-size-dialog"
            aria-label={reduceState.scope === 'document'
              ? (en ? 'Reduce File Size' : '减小文件大小')
              : (en ? 'Reduce Image Size' : '减小图像大小')}
            onClick={e => e.stopPropagation()}
            onKeyDown={event => modalKeyDown(event, () => setReduceState(null))}
          >
            <h3>
              {reduceState.scope === 'document'
                ? (en ? 'Reduce File Size' : '减小文件大小')
                : (en ? 'Reduce Image Size' : '减小图像大小')}
            </h3>
            {reduceState.loading ? (
              <p>
                {en
                  ? 'Calculating how much space can be saved by scaling down images in the document. Please wait…'
                  : '正在计算通过缩减图像尺寸可节省的文件空间，请稍候…'}
              </p>
            ) : reduceState.error ? (
              <p role="alert">{reduceState.error}</p>
            ) : reduceState.plan && reduceState.plan.totalSavedBytes > 0 ? (
              <>
                <p>
                  {en
                    ? `File size will be reduced by about ${formatBytesDecimal(reduceState.plan.totalSavedBytes)} across ${reduceState.plan.items.length} image(s).`
                    : `文件大小将减少约 ${formatBytesDecimal(reduceState.plan.totalSavedBytes)}（共 ${reduceState.plan.items.length} 张图像）。`}
                </p>
                <ul className="sketch-reduce-size-list">
                  {reduceState.plan.items.slice(0, 8).map((item, idx) => (
                    <li key={idx}>
                      <span>{item.layerNames[0] || (item.removed ? (en ? 'Unused asset' : '未引用资源') : (en ? 'Image' : '图像'))}</span>
                      <span>{item.naturalWidth}×{item.naturalHeight} → {item.removed ? (en ? 'Remove' : '移除') : `${item.targetWidth}×${item.targetHeight}`}</span>
                      <span>−{formatBytesDecimal(item.savedBytes)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{en ? 'Images are already at optimal size.' : '图像已处于最佳大小。'}</p>
            )}
            <div className="modal-actions">
              <button type="button" ref={reduceCancel} onClick={() => setReduceState(null)}>
                {en ? 'Cancel' : '取消'}
              </button>
              {!reduceState.loading && reduceState.plan && reduceState.plan.totalSavedBytes > 0 && (
                <button
                  type="button"
                  data-testid="sketch-reduce-size-confirm"
                  disabled={reduceBlocked}
                  onClick={() => {
                    const plan = reduceState.plan
                    if (!plan) return
                    if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) {
                      setReduceState(null)
                      editor.notify(
                        editor.readOnly
                          ? (en ? 'Read-only document cannot be modified.' : '只读文档无法修改。')
                          : (en ? 'Protected page cannot be modified.' : '受保护页面无法修改。'),
                        { key: 'imageReduceReadOnly' },
                      )
                      return
                    }
                    const saved = plan.totalSavedBytes
                    const ok = applyImageSizeReduction(
                      editor,
                      plan,
                      reduceState.doc,
                      reduceState.epoch,
                      reduceState.version,
                      reduceState.targetNodeIds,
                    )
                    setReduceState(null)
                    if (ok) {
                      editor.notify(
                        en
                          ? `Reduced image size by ${formatBytesDecimal(saved)}.`
                          : `已缩减图像体积约 ${formatBytesDecimal(saved)}。`,
                      )
                    } else if (editor.readOnly) {
                      editor.notify(en ? 'Read-only document cannot be modified.' : '只读文档无法修改。', { key: 'imageReduceReadOnly' })
                    } else {
                      editor.notify(
                        en
                          ? 'Document changed before reduction could be applied.'
                          : '应用缩减前文档已变化，未修改图像。',
                      )
                    }
                  }}
                >
                  {en ? 'Reduce' : '缩减'}
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {bgState && createPortal(
        <div
          className="modal-backdrop"
          role="presentation"
          onPointerDown={event => {
            event.stopPropagation()
            if (event.target !== event.currentTarget) {
              bgPointerDownInside.current = true
              return
            }
            bgPointerDownInside.current = false
            if (bgState.running) {
              event.preventDefault()
              return
            }
            dismissModalBackdrop(event, closeBackgroundSheet, bgPointerDismissed, false)
          }}
          onClick={event => {
            event.stopPropagation()
            if (bgPointerDownInside.current) {
              bgPointerDownInside.current = false
              return
            }
            dismissModalBackdrop(event, closeBackgroundSheet, bgPointerDismissed, bgState.running)
          }}
        >
          <div
            ref={bgDialog}
            className="modal-card"
            role="dialog"
            aria-modal="true"
            tabIndex={-1}
            data-testid="sketch-remove-bg-sheet"
            aria-label={en ? 'Remove Background' : '移除背景'}
            onClick={e => e.stopPropagation()}
            onKeyDown={event => modalKeyDown(event, closeBackgroundSheet)}
          >
            <h3>{en ? 'Remove Background' : '移除背景'}</h3>
            {bgState.running ? (
              <>
                <p>{bgState.statusText}</p>
                <div
                  className="modal-progress-track"
                  role="progressbar"
                  data-testid="sketch-remove-bg-progress"
                  aria-label={en ? 'Remove Background progress' : '移除背景进度'}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.max(0, Math.min(100, Math.round(bgState.progress)))}
                >
                  <div
                    className="modal-progress-fill"
                    style={{ width: `${Math.max(0, Math.min(100, bgState.progress))}%` }}
                  />
                </div>
              </>
            ) : (
              <p role="alert">{bgState.error}</p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                ref={bgClose}
                data-testid="sketch-remove-bg-cancel"
                onClick={closeBackgroundSheet}
              >
                {bgState.running ? (en ? 'Cancel' : '取消') : (en ? 'Close' : '关闭')}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
