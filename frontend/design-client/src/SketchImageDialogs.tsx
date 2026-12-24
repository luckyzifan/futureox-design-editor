import { useEffect, useRef, useState } from 'react'
import { SketchListOptionsDialog } from './SketchListOptionsDialog'
import type { Editor } from './engine'
import { HostFileInput } from './HostFileInput'
import { RASTER_MIME_ACCEPT } from './embedded-raster'
import { imageData } from './image-import'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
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

export function SketchImageDialogs({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'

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
      setReduceState({ scope: req.scope, loading: true, doc, epoch, version, targetNodeIds })
      void analyzeImageSizeReduction(doc, targetNodeIds)
        .then(plan => {
          if (request !== reduceRequest.current) return
          setReduceState(prev => (prev ? { ...prev, loading: false, plan } : null))
        })
        .catch(error => {
          if (request !== reduceRequest.current) return
          setReduceState(prev => (prev ? { ...prev, loading: false, error: error instanceof Error ? error.message : String(error) } : null))
        })
    })
    return () => {
      reduceRequest.current += 1
      unsubscribe()
    }
  }, [editor])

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
  useModalOwnership(reduceDialog, reduceCancel, undefined, reduceState !== null)
  const bgDialog = useRef<HTMLDivElement>(null)
  const bgClose = useRef<HTMLButtonElement>(null)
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
        setBgState(prev => (prev ? { ...prev, running: false, progress: 0, error: result.message } : null))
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
            editor.notify(error instanceof Error ? error.message : String(error))
          }
        }}
      />

      {reduceState && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setReduceState(null)}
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
                  onClick={() => {
                    if (editor.readOnly) {
                      setReduceState(null)
                      editor.notify(en ? 'Read-only document cannot be modified.' : '只读文档无法修改。', { key: 'imageReduceReadOnly' })
                      return
                    }
                    const saved = reduceState.plan!.totalSavedBytes
                    const ok = applyImageSizeReduction(
                      editor,
                      reduceState.plan!,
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
        </div>
      )}

      {bgState && (
        <div
          className="modal-backdrop"
          role="presentation"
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
                <progress
                  aria-label={en ? 'Remove Background progress' : '移除背景进度'}
                  value={bgState.progress}
                  max={100}
                />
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
        </div>
      )}
    </>
  )
}
