import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { RASTER_MIME_ACCEPT } from './embedded-raster'
import { imageData } from './image-import'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  formatBytes,
  replaceImageLayerSource,
  runHostBackgroundRemoval,
  subscribeReduceSizeDialog,
  subscribeRemoveBackgroundSheet,
  subscribeReplaceImagePicker,
  type BackgroundRemovalMode,
  type ImageReductionPlan,
} from './sketch-image-commands'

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

  useEffect(() => subscribeReduceSizeDialog(req => {
    if (req.editor !== editor) return
    const doc = editor.state.doc
    const epoch = editor.sessionGeneration
    const version = editor.state.version
    const targetNodeIds = req.scope === 'selection' ? [...editor.topSelection()] : undefined
    let active = true
    setReduceState({ scope: req.scope, loading: true, doc, epoch, version, targetNodeIds })
    void analyzeImageSizeReduction(doc, targetNodeIds)
      .then(plan => {
        if (!active) return
        setReduceState(prev => (prev ? { ...prev, loading: false, plan } : null))
      })
      .catch(error => {
        if (!active) return
        setReduceState(prev => (prev ? { ...prev, loading: false, error: error instanceof Error ? error.message : String(error) } : null))
      })
    return () => { active = false }
  }), [editor])

  // 3. Remove Background Sheet (cancellable progress UI, host-gated)
  const [bgState, setBgState] = useState<{
    mode: BackgroundRemovalMode
    running: boolean
    progress: number
    statusText: string
    error?: string
  } | null>(null)
  const bgAbort = useRef<AbortController | null>(null)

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
      <input
        ref={replaceInput}
        type="file"
        accept={RASTER_MIME_ACCEPT}
        hidden
        data-testid="sketch-image-replace-input"
        onChange={async event => {
          const file = event.currentTarget.files?.[0]
          const target = replaceTarget.current
          replaceTarget.current = null
          if (!file || !target) return
          if (editor.sessionGeneration !== target.session || editor.state.doc.id !== target.docId) return
          try {
            const loaded = await imageData(file)
            if (editor.sessionGeneration !== target.session || editor.state.doc.id !== target.docId) return
            replaceImageLayerSource(editor, target.nodeId, loaded.data)
          } catch (error) {
            editor.notify(error instanceof Error ? error.message : String(error))
          }
        }}
      />

      {reduceState && <ReduceSizeSheet state={reduceState} editor={editor} close={() => setReduceState(null)} />}
      {bgState && <RemoveBackgroundSheet state={bgState} close={() => { bgAbort.current?.abort(); setBgState(null) }} />}
    </>
  )
}

type ReduceState = {
  scope: 'selection' | 'document'
  loading: boolean
  plan?: ImageReductionPlan
  error?: string
  doc: Editor['state']['doc']
  epoch: number
  version: number
  targetNodeIds?: string[]
}

/** The two sheets are Sketch panels at body level, like the other Sketch
 * dialogs: a titled header, an inset body and an action row, with their own
 * card styling. They take keyboard ownership, so focus enters them and Esc
 * and Tab stay inside. */
function ReduceSizeSheet({ state, editor, close }: { state: ReduceState; editor: Editor; close: () => void }) {
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel)
  const title = state.scope === 'document'
    ? (en ? 'Reduce File Size' : '缩减文件大小')
    : (en ? 'Reduce Image Size' : '减少图像大小')
  const canReduce = !state.loading && !!state.plan && state.plan.totalSavedBytes > 0
  return createPortal(
    <div className="frame-preset-backdrop" onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }}>
      <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel" role="dialog" aria-modal="true"
        data-testid="sketch-reduce-size-dialog" aria-label={title} onKeyDown={event => modalKeyDown(event, close)}>
        <header><strong>{title}</strong></header>
        <div className="sketch-replacement-body">
          {state.loading ? (
            <p>
              {en
                ? 'Calculating how much space can be saved by scaling down images in the document. Please wait…'
                : '正在计算通过缩减图像尺寸可节省的文件空间，请稍候…'}
            </p>
          ) : state.error ? (
            <p role="alert">{state.error}</p>
          ) : state.plan && state.plan.totalSavedBytes > 0 ? (
            <>
              <p>
                {en
                  ? `File size will be reduced by about ${formatBytes(state.plan.totalSavedBytes, 'en')} across ${state.plan.items.length} image(s).`
                  : `文件大小将减少约 ${formatBytes(state.plan.totalSavedBytes, 'zh-CN')}（共 ${state.plan.items.length} 张图像）。`}
              </p>
              <ul className="sketch-reduce-size-list">
                {state.plan.items.slice(0, 8).map((item, idx) => (
                  <li key={idx}>
                    <span>{item.layerNames[0] || (en ? 'Image' : '图像')}</span>
                    <span>{item.naturalWidth}×{item.naturalHeight} → {item.targetWidth}×{item.targetHeight}</span>
                    <span>−{formatBytes(item.savedBytes, en ? 'en' : 'zh-CN')}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>{en ? 'Images are already at optimal size.' : '图像已处于最佳大小。'}</p>
          )}
          <div className="sketch-dialog-actions">
            <button ref={cancel} type="button" className="dialog-btn" onClick={close}>
              {en ? 'Cancel' : '取消'}
            </button>
            {canReduce && (
              <button
                type="button"
                className="dialog-btn primary"
                data-testid="sketch-reduce-size-confirm"
                onClick={() => {
                  const saved = state.plan!.totalSavedBytes
                  const ok = applyImageSizeReduction(
                    editor,
                    state.plan!,
                    state.doc,
                    state.epoch,
                    state.version,
                    state.targetNodeIds,
                  )
                  close()
                  if (ok) {
                    editor.notify(
                      en
                        ? `Reduced image size by ${formatBytes(saved, 'en')}.`
                        : `已缩减图像体积约 ${formatBytes(saved, 'zh-CN')}。`,
                    )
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
      </section>
    </div>,
    document.body,
  )
}

type BgState = {
  mode: BackgroundRemovalMode
  running: boolean
  progress: number
  statusText: string
  error?: string
}

function RemoveBackgroundSheet({ state, close }: { state: BgState; close: () => void }) {
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel)
  return createPortal(
    <div className="frame-preset-backdrop" onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }}>
      <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel" role="dialog" aria-modal="true"
        data-testid="sketch-remove-bg-sheet" aria-label={en ? 'Remove Background' : '移除背景'} onKeyDown={event => modalKeyDown(event, close)}>
        <header><strong>{en ? 'Remove Background' : '移除背景'}</strong></header>
        <div className="sketch-replacement-body">
          {state.running ? (
            <>
              <p>{state.statusText}</p>
              <progress
                aria-label={en ? 'Remove Background progress' : '移除背景进度'}
                value={state.progress}
                max={100}
              />
            </>
          ) : (
            <p role="alert">{state.error}</p>
          )}
          <div className="sketch-dialog-actions">
            <button ref={cancel} type="button" className="dialog-btn" data-testid="sketch-remove-bg-cancel" onClick={close}>
              {state.running ? (en ? 'Cancel' : '取消') : (en ? 'Close' : '关闭')}
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  )
}
