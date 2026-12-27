import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AppSelect } from '../AppSelect'
import type { Editor } from '../engine'
import { useEditorReadOnly } from '../editor-selectors'
import { useFigmaDevMode } from '../figma-dev-mode'
import type { InterfaceLocale } from '../interface-preference'
import {
  captureDesignAiOwner,
  designAiAnchor,
  importDesignAiLayers,
  importDesignAiVariants,
  normalizeDesignAiVariants,
  pngImageDimensions,
  selectedDesignAiImage,
} from './import-layers'
import { imageWriteBlockReason } from './image-ai-actions'
import type { DesignAiBridge, DesignAiModel, DesignAiResult, DesignAiVariant, DesignAiVariantCount } from './types'
import {
  commitExpandedImage,
  commitExpandedImageContent,
  commitTracedImage,
  expandAspectFor,
  expandedSize,
  selectedImageNode,
  traceSelectedImage,
  type ExpandAspect,
} from './image-operations'
import type { VectorizeMode, VectorizeResult } from './bitmap-vectorize'
import { consumeImageAssistantRequest, subscribeImageAssistant, type ImageAssistantMode } from './image-assistant-session'
import {
  createUnsupportedFeatureDiagnostic,
  type UnsupportedFeatureDiagnostic,
} from './unsupported-features'
import { useProfessionalDialogText } from '../professional-dialog-messages'

export { designAiAnchor }

type AssistantMode = 'generate' | 'decompose' | 'isolate-object' | 'edit' | 'object-edit' | 'erase-object' | 'expand' | 'vectorize' | 'remove-background'

const ISOLATE_OBJECT_PROMPT = '分离主体：识别并分离画面中的主要对象，输出独立的透明前景主体图层，保持原构图、颜色、边缘与细节不变。'

const IMAGE_ASSISTANT_COPY: Readonly<Record<InterfaceLocale, {
  expandedMirror: (aspect: ExpandAspect, width: number, height: number) => string
  expandedTransparent: (aspect: ExpandAspect, width: number, height: number) => string
  expandPreviewSize: (width: number, height: number, nextW: number, nextH: number) => string
  expandedDone: (width: number, height: number) => string
  expandCancelled: string
  expandFailed: string
  traceReading: string
  tracePreview: (colors: number, paths: number) => string
  traceEmpty: string
  traceFailed: string
  traceCommitted: (groups: number, paths: number) => string
  traceCommitFailed: string
  traceCancelled: string
  isolatingSubject: string
  addedLayersCloseHint: (count: number) => string
  addedLayers: (count: number) => string
  generatingVariants: (count: number) => string
  generatedVariantsReady: (count: number) => string
  insertedVariants: (variants: number, layers: number) => string
  removeBgRunning: string
  removeBgCancelled: string
  removeBgAdded: (count: number) => string
  removeBgFailed: string
  removeBgOption: string
  removeBgReady: string
  removeBgSelectImage: string
  removeBgUnavailable: string
  removeBgActionBusy: string
  removeBgAction: string
  variantCountOption: (count: number) => string
  insertSelected: (count: number) => string
  insertAll: (count: number) => string
  selectVariant: (index: number) => string
  variantTitle: (index: number) => string
}>> = {
  'zh-CN': {
    expandedMirror: (aspect, width, height) => `已按 ${aspect} 镜像延伸边缘并扩展到 ${Math.round(width)}×${Math.round(height)}，原图区域像素不变，可单步撤销。`,
    expandedTransparent: (aspect, width, height) => `已按 ${aspect} 扩展到 ${Math.round(width)}×${Math.round(height)}，原图像素保留，可单步撤销。`,
    expandPreviewSize: (width, height, nextW, nextH) => `当前 ${Math.round(width)}×${Math.round(height)} · 扩展后 ${Math.round(nextW)}×${Math.round(nextH)}`,
    expandedDone: (width, height) => `已扩展到 ${Math.round(width)}×${Math.round(height)}`,
    expandCancelled: '已取消扩图，原图保持不变。',
    expandFailed: '扩图失败，原图没有改动。',
    traceReading: '正在读取原图像素并描摹轮廓…',
    tracePreview: (colors, paths) => `预览：${colors} 个颜色映射，${paths} 条可编辑路径。提交前原图不变。`,
    traceEmpty: '没有找到可描摹的实色区域，原图没有改动。',
    traceFailed: '矢量化失败，原图没有改动。',
    traceCommitted: (groups, paths) => `已添加 ${groups} 组独立矢量路径（${paths} 条轮廓），可单步撤销。`,
    traceCommitFailed: '矢量化没有提交，原图没有改动。',
    traceCancelled: '已取消矢量预览，原图没有改动。',
    isolatingSubject: '正在分离主体…',
    addedLayersCloseHint: count => `已添加 ${count} 个独立图层。关闭面板即可继续编辑。`,
    addedLayers: count => `已添加 ${count} 个独立图层。`,
    generatingVariants: count => `正在一次生成 ${count} 张设计方案…`,
    generatedVariantsReady: count => `已生成 ${count} 张设计方案。可勾选任意方案或全部一次添加到画布（单步可撤销）。`,
    insertedVariants: (variants, layers) => `已一次添加 ${variants} 张方案（共 ${layers} 个图层），可单步撤销。`,
    removeBgRunning: '正在调用 macOS 本机 Vision 离线抠图…',
    removeBgCancelled: '抠图任务已取消。',
    removeBgAdded: count => `已离线添加 ${count} 个透明抠图图层，可单步撤销。`,
    removeBgFailed: '本机离线抠图失败，原图未改动。',
    removeBgOption: '一键抠图去背景（本机离线）',
    removeBgReady: 'macOS 本机 Vision 已就绪：全程离线执行、不上传云端，输出透明背景 PNG 新图层，原图保持不变。',
    removeBgSelectImage: '请先选中一个未锁定、含嵌入式 PNG / JPEG 图片填充的图层。',
    removeBgUnavailable: '本机离线抠图需要 macOS 14 及以上系统与 Vision 运行时。',
    removeBgActionBusy: '正在本机抠图…',
    removeBgAction: '一键离线抠图',
    variantCountOption: count => `${count} 张`,
    insertSelected: count => `添加已选 (${count} 张)`,
    insertAll: count => `全部添加到画布 (${count} 张)`,
    selectVariant: index => `选择方案 ${index}`,
    variantTitle: index => `方案 ${index}`,
  },
  en: {
    expandedMirror: (aspect, width, height) => `Expanded to ${Math.round(width)}×${Math.round(height)} (${aspect}) with mirrored edges. Source pixels stay unchanged (undoable).`,
    expandedTransparent: (aspect, width, height) => `Expanded to ${Math.round(width)}×${Math.round(height)} (${aspect}). Source pixels stay preserved (undoable).`,
    expandPreviewSize: (width, height, nextW, nextH) => `Current ${Math.round(width)}×${Math.round(height)} · Expanded ${Math.round(nextW)}×${Math.round(nextH)}`,
    expandedDone: (width, height) => `Expanded to ${Math.round(width)}×${Math.round(height)}`,
    expandCancelled: 'Image expand cancelled; the original image was not changed.',
    expandFailed: 'Image expand failed; the original image was not changed.',
    traceReading: 'Reading source pixels and tracing contours…',
    tracePreview: (colors, paths) => `Preview: ${colors} color ${colors === 1 ? 'mapping' : 'mappings'}, ${paths} editable ${paths === 1 ? 'path' : 'paths'}. Original image stays unchanged until committed.`,
    traceEmpty: 'No traceable solid regions were found; the original image was not changed.',
    traceFailed: 'Vectorization failed; the original image was not changed.',
    traceCommitted: (groups, paths) => `Added ${groups} vector path ${groups === 1 ? 'group' : 'groups'} (${paths} ${paths === 1 ? 'contour' : 'contours'}), undoable in one step.`,
    traceCommitFailed: 'Vectorization was not committed; the original image was not changed.',
    traceCancelled: 'Vector preview cancelled; the original image was not changed.',
    isolatingSubject: 'Isolating subject…',
    addedLayersCloseHint: count => `Added ${count} separate ${count === 1 ? 'layer' : 'layers'}. Close this panel to continue editing.`,
    addedLayers: count => `Added ${count} separate ${count === 1 ? 'layer' : 'layers'}.`,
    generatingVariants: count => `Generating ${count} design variants…`,
    generatedVariantsReady: count => `Generated ${count} design variants. Select any variant or insert all onto the canvas in one undo step.`,
    insertedVariants: (variants, layers) => `Added ${variants} variants (${layers} layers total) in one undo step.`,
    removeBgRunning: 'Running on-device macOS Vision foreground mask…',
    removeBgCancelled: 'Background removal cancelled.',
    removeBgAdded: count => `Added ${count} cutout ${count === 1 ? 'layer' : 'layers'} offline (undoable).`,
    removeBgFailed: 'Offline background removal failed; the original image was not changed.',
    removeBgOption: 'Remove background (Offline macOS Vision)',
    removeBgReady: 'On-device macOS Vision is ready. Runs 100% offline with zero cloud uploads; original layer stays untouched.',
    removeBgSelectImage: 'Select an unlocked layer with an embedded PNG or JPEG fill first.',
    removeBgUnavailable: 'Offline background removal requires macOS 14+ with Apple Vision runtime.',
    removeBgActionBusy: 'Removing background…',
    removeBgAction: 'Remove background offline',
    variantCountOption: count => `${count} ${count === 1 ? 'variant' : 'variants'}`,
    insertSelected: count => `Insert selected (${count})`,
    insertAll: count => `Insert all (${count})`,
    selectVariant: index => `Select variant ${index}`,
    variantTitle: index => `Variant ${index}`,
  },
}

export function DesignImageAssistant({ editor, bridge }: { editor: Editor; bridge?: DesignAiBridge }) {
  const { locale, tr } = useProfessionalDialogText()
  const copy = IMAGE_ASSISTANT_COPY[locale]
  const editorReadOnly = useEditorReadOnly(editor)
  const devMode = useFigmaDevMode()
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? (() => editor.state))
  const [configured, setConfigured] = useState(false), [localVision, setLocalVision] = useState(false), [key, setKey] = useState(''), [savingKey, setSavingKey] = useState(false)
  const [mode, setMode] = useState<AssistantMode>('generate')
  const [model, setModel] = useState<DesignAiModel>('pro'), [size, setSize] = useState<'1K' | '1.5K' | '2K'>('2K')
  const [count, setCount] = useState<DesignAiVariantCount>(1)
  const [prompt, setPrompt] = useState(''), [split, setSplit] = useState(true)
  const [busy, setBusy] = useState(false), [stage, setStage] = useState(''), [error, setError] = useState('')
  const [unsupported, setUnsupported] = useState<UnsupportedFeatureDiagnostic | null>(null)
  const [result, setResult] = useState<DesignAiResult | null>(null), [inserted, setInserted] = useState(false)
  const [pickedIndices, setPickedIndices] = useState<number[]>([])
  const [expandAspect, setExpandAspect] = useState<ExpandAspect>('1:1')
  const [expandFill, setExpandFill] = useState<'mirror' | 'transparent'>('mirror')
  const [traceMode, setTraceMode] = useState<VectorizeMode>('color')
  const [trace, setTrace] = useState<VectorizeResult | null>(null)
  const [expanded, setExpanded] = useState<{ width: number; height: number } | null>(null)
  const generation = useRef(0), request = useRef<string | null>(null)
  const keyDetailsRef = useRef<HTMLDetailsElement>(null)
  const prevConfiguredRef = useRef<boolean | null>(null)
  const documentKey = `${editor.sessionGeneration}:${editor.state.doc.id}`
  const shownDocument = useRef(documentKey)
  useEffect(() => {
    if (prevConfiguredRef.current === configured) return
    prevConfiguredRef.current = configured
    if (keyDetailsRef.current) keyDetailsRef.current.open = !configured
  }, [configured])
  useEffect(() => {
    if (shownDocument.current === documentKey) return
    shownDocument.current = documentKey
    generation.current += 1
    if (request.current) void bridge?.cancel({ requestId: request.current }).catch(() => undefined)
    request.current = null
    setResult(null)
    setInserted(false)
    setPickedIndices([])
    setTrace(null)
    setExpanded(null)
    setBusy(false)
    setStage('')
    setError('')
    setUnsupported(null)
  }, [documentKey, bridge])
  void editorReadOnly
  void devMode
  const writeBlockReason = imageWriteBlockReason(editor, locale)
  const selectedImage = selectedImageNode(editor)
  const remoteImage = selectedDesignAiImage(editor)
  const expandPreview = selectedImage ? expandedSize(selectedImage.node.width, selectedImage.node.height, expandAspect) : null

  const variants = useMemo<DesignAiVariant[]>(() => (result ? normalizeDesignAiVariants(result) : []), [result])
  const activeUnsupported = mode === 'object-edit' || mode === 'erase-object'
    ? createUnsupportedFeatureDiagnostic('ai_object_select_inpaint')
    : unsupported

  useEffect(() => {
    const apply = (next: ImageAssistantMode) => {
      setMode(next)
      setTrace(null)
      setExpanded(null)
      setError('')
      setStage('')
      const image = selectedImageNode(editor)
      if (next === 'expand' && image) setExpandAspect(expandAspectFor(image.node.width, image.node.height))
    }
    const pending = consumeImageAssistantRequest()
    if (pending) apply(pending)
    return subscribeImageAssistant(apply)
  }, [editor])

  useEffect(() => {
    let current = true
    void bridge?.status().then(status => {
      if (current && status.status === 'ok') {
        setConfigured(status.configured)
        setLocalVision(status.localRemoveBackground === true)
      }
    }).catch(() => { if (current) setError('无法读取图片服务状态。') })
    return () => { current = false; generation.current++; if (request.current) void bridge?.cancel({ requestId: request.current }).catch(err => { void err }) }
  }, [bridge])

  const configure = async () => {
    if (!bridge) return
    setSavingKey(true); setError(''); setUnsupported(null)
    try {
      const response = await bridge.configure({ apiKey: key.trim() })
      setKey('')
      if (response.status !== 'ok') throw new Error('message' in response ? response.message : '连接已取消。')
      setConfigured(response.configured)
    } catch (failure) { setError(failure instanceof Error ? failure.message : '连接失败。') }
    finally { setSavingKey(false) }
  }

  const cancel = () => {
    generation.current++
    if (request.current) void bridge?.cancel({ requestId: request.current }).catch(err => { void err })
    request.current = null; setBusy(false); setStage(tr('已取消。已生成的结果可手动添加；服务端可能仍在处理请求。'))
  }

  const commitExpand = async () => {
    if (!selectedImage || busy || writeBlockReason) return
    const owner = captureDesignAiOwner(editor)
    generation.current += 1
    const token = generation.current
    setBusy(true); setError(''); setStage('')
    try {
      owner()
      const size = expandFill === 'mirror'
        ? await commitExpandedImageContent(editor, selectedImage.node, expandAspect)
        : commitExpandedImage(editor, selectedImage.node, expandAspect)
      if (generation.current !== token) return
      setExpanded(size)
      setStage(expandFill === 'mirror'
        ? copy.expandedMirror(expandAspect, size.width, size.height)
        : copy.expandedTransparent(expandAspect, size.width, size.height))
    } catch (failure) {
      if (generation.current === token) setError(failure instanceof Error ? failure.message : copy.expandFailed)
    } finally {
      if (generation.current === token) setBusy(false)
    }
  }

  const previewTrace = async () => {
    if (!selectedImage || busy || writeBlockReason) return
    const token = ++generation.current
    setBusy(true); setError(''); setTrace(null); setStage(copy.traceReading)
    try {
      const output = await traceSelectedImage(editor, selectedImage, traceMode)
      if (generation.current !== token) return
      setTrace(output)
      setStage(output.pathCount
        ? copy.tracePreview(output.palette.length, output.pathCount)
        : copy.traceEmpty)
    } catch (failure) {
      if (generation.current === token) setError(failure instanceof Error ? failure.message : copy.traceFailed)
    } finally {
      if (generation.current === token) setBusy(false)
    }
  }

  const commitTrace = async () => {
    if (!selectedImage || !trace || busy || writeBlockReason) return
    const owner = captureDesignAiOwner(editor)
    generation.current += 1
    const token = generation.current
    setBusy(true); setError('')
    try {
      owner()
      const committed = commitTracedImage(editor, selectedImage.node, trace)
      if (generation.current !== token) return
      setTrace(null)
      setInserted(true)
      setStage(copy.traceCommitted(committed.groupCount, trace.pathCount))
    } catch (failure) {
      if (generation.current === token) setError(failure instanceof Error ? failure.message : copy.traceCommitFailed)
    } finally {
      if (generation.current === token) setBusy(false)
    }
  }

  const start = async (splitTargetUri?: string) => {
    if (!bridge || busy || writeBlockReason) return
    if ((mode === 'object-edit' || mode === 'erase-object') && !splitTargetUri) {
      setUnsupported(createUnsupportedFeatureDiagnostic('ai_object_select_inpaint'))
      return
    }
    const token = ++generation.current
    const current = () => { if (generation.current !== token) throw new DOMException('Cancelled', 'AbortError') }
    const owner = captureDesignAiOwner(editor)
    let generated = false
    setBusy(true); setError(''); setUnsupported(null); setInserted(false)
    const invoke = async (kind: 'generate' | 'decompose', text: string, image?: string, variantCount?: DesignAiVariantCount) => {
      current()
      const id = crypto.randomUUID(); request.current = id
      const reply = await bridge.run({
        requestId: id,
        mode: kind,
        prompt: text,
        model,
        size,
        ...(kind === 'generate' && variantCount ? { count: variantCount } : {}),
        ...(image ? { image } : {}),
      })
      current(); request.current = null
      if (reply.status === 'cancelled') throw new DOMException('Cancelled', 'AbortError')
      if (reply.status !== 'ok') {
        if (reply.code === 'unsupported_feature') {
          const feature = reply.feature === 'ai_video_reference' ? 'ai_video_reference' : 'ai_object_select_inpaint'
          setUnsupported(createUnsupportedFeatureDiagnostic(feature))
          throw new DOMException(reply.message, 'UnsupportedFeatureError')
        }
        throw new Error(reply.message)
      }
      return reply.result
    }
    try {
      owner()
      const anchor = designAiAnchor(editor)
      let output: DesignAiResult
      if (splitTargetUri || mode === 'decompose' || mode === 'isolate-object') {
        const image = splitTargetUri || remoteImage
        if (!image) throw new Error('请先选中一个 PNG / JPEG 图片图层。')
        setStage(mode === 'isolate-object' ? copy.isolatingSubject : tr('正在拆分图片…'))
        output = await invoke('decompose', splitTargetUri ? '' : mode === 'isolate-object' ? ISOLATE_OBJECT_PROMPT : prompt, image)
        current(); setResult(output); setPickedIndices([0]); setStage(tr('正在添加到画布…'))
        const imported = await importDesignAiLayers(editor, output, anchor, () => { current(); owner() }, pngImageDimensions)
        current(); setInserted(true); setStage(copy.addedLayersCloseHint(imported.count))
        return
      }
      if (mode === 'edit' && !remoteImage) throw new Error('请先选中一个未锁定的 PNG / JPEG 图片图层。')
      setStage(
        count > 1
          ? copy.generatingVariants(count)
          : mode === 'edit' ? tr('正在根据描述修改原图…') : tr('正在生成设计图片…'),
      )
      output = await invoke('generate', prompt, mode === 'edit' ? remoteImage : undefined, count)
      generated = true
      const outVariants = normalizeDesignAiVariants(output)
      setResult(output)
      setPickedIndices(outVariants.map((_, index) => index))
      if (outVariants.length > 1) {
        current()
        setStage(copy.generatedVariantsReady(outVariants.length))
        return
      }
      if (split) {
        setStage(tr('图片已生成，正在拆成独立图层…'))
        output = await invoke('decompose', '', outVariants[0].layers[0].uri)
      }
      current(); setResult(output); setPickedIndices([0]); setStage(tr('正在添加到画布…'))
      const imported = await importDesignAiLayers(editor, output, anchor, () => { current(); owner() }, pngImageDimensions)
      current(); setInserted(true); setStage(copy.addedLayersCloseHint(imported.count))
    } catch (failure) {
      if (generation.current !== token) return
      if (failure instanceof DOMException && failure.name === 'UnsupportedFeatureError') {
        setStage('')
      } else if (failure instanceof DOMException && failure.name === 'AbortError') {
        setStage(tr('任务已取消。'))
      } else {
        setError(failure instanceof Error ? failure.message : '图片任务失败。')
        setStage(generated ? tr('已保留生成的图片。可添加到画布，或重试分层。') : '')
      }
    } finally { if (generation.current === token) { request.current = null; setBusy(false) } }
  }

  const insertVariants = async (indices: readonly number[]) => {
    if (!variants.length || busy || writeBlockReason) return
    const chosen = indices.map(i => variants[i]).filter((v): v is DesignAiVariant => Boolean(v))
    if (!chosen.length) return
    const token = ++generation.current
    setBusy(true); setError('')
    try {
      const owner = captureDesignAiOwner(editor)
      const imported = await importDesignAiVariants(
        editor,
        chosen,
        designAiAnchor(editor),
        () => {
          if (generation.current !== token) throw new DOMException('Cancelled', 'AbortError')
          owner()
        },
        pngImageDimensions,
      )
      setInserted(true)
      setStage(
        imported.variantCount > 1
          ? copy.insertedVariants(imported.variantCount, imported.count)
          : copy.addedLayers(imported.count),
      )
    } catch (failure) { if (generation.current === token) setError(failure instanceof Error ? failure.message : '添加失败。') }
    finally { if (generation.current === token) setBusy(false) }
  }

  const togglePicked = (index: number) => {
    setPickedIndices(prev => (prev.includes(index) ? prev.filter(i => i !== index) : [...prev, index].sort((a, b) => a - b)))
  }

  const runLocalRemoveBackground = async () => {
    if (!bridge || !remoteImage || busy || writeBlockReason) return
    const token = ++generation.current
    const owner = captureDesignAiOwner(editor)
    const anchor = designAiAnchor(editor)
    setBusy(true); setError(''); setUnsupported(null); setInserted(false)
    try {
      owner()
      setStage(copy.removeBgRunning)
      const id = crypto.randomUUID()
      request.current = id
      const reply = await bridge.run({
        requestId: id,
        mode: 'remove-background',
        provider: 'local',
        image: remoteImage,
      })
      if (generation.current !== token) return
      if (reply.status === 'cancelled') {
        setStage(copy.removeBgCancelled)
        return
      }
      if (reply.status !== 'ok') throw new Error(reply.message)
      setResult(reply.result)
      setPickedIndices([0])
      const imported = await importDesignAiLayers(
        editor,
        reply.result,
        anchor,
        () => {
          if (generation.current !== token) throw new DOMException('Cancelled', 'AbortError')
          owner()
        },
        pngImageDimensions,
        '本机抠图',
      )
      if (generation.current !== token) return
      setInserted(true)
      setStage(copy.removeBgAdded(imported.count))
    } catch (failure) {
      if (generation.current !== token) return
      if (failure instanceof DOMException && failure.name === 'AbortError') {
        setStage(copy.removeBgCancelled)
      } else {
        setError(failure instanceof Error ? failure.message : copy.removeBgFailed)
        setStage('')
      }
    } finally {
      if (generation.current === token) { request.current = null; setBusy(false) }
    }
  }

  const isMultiVariantResult = variants.length > 1
  const localMode = mode === 'expand' || mode === 'vectorize' || mode === 'remove-background'
  const canGenerate = Boolean(
    bridge &&
      configured &&
      !writeBlockReason &&
      !busy &&
      !savingKey &&
      mode !== 'object-edit' &&
      mode !== 'erase-object' &&
      !localMode &&
      (mode === 'decompose' || mode === 'isolate-object' || prompt.trim()) &&
      (mode === 'generate' || remoteImage),
  )

  return <div className="design-ai-image-panel">
    <p>{tr('先生成画面，再拆成独立图层。移动、缩放、透明度和图片效果均可继续编辑。')}</p>
    {!bridge && <p role="status">{tr('请使用桌面版连接图片服务。当前浏览器不会发送生成请求。')}</p>}
    {writeBlockReason && <p role="status">{writeBlockReason}</p>}
    {bridge && <details ref={keyDetailsRef}>
      <summary>{tr(configured ? '图片服务已连接 · 更换密钥' : '连接火山方舟')}</summary>
      <div className="design-ai-key-row"><input type="password" aria-label={tr('火山方舟 API Key')} placeholder={tr('API 密钥')} value={key}
        autoComplete="off" onChange={event => setKey(event.target.value)} disabled={busy || savingKey}/>
        <button type="button" onClick={() => void configure()} disabled={!key.trim() || busy || savingKey}>{tr('连接')}</button></div>
      <small>{tr('密钥仅保留在本次桌面会话。提示词和选中的原图会发送给火山方舟。')}</small>
    </details>}
    <div className="design-ai-options">
      <label>{tr('操作')}<AppSelect ariaLabel={tr('操作')} value={mode} minMenuWidth={200} onChange={next => {
        const value = next as AssistantMode
        setMode(value)
        setUnsupported(null)
        setTrace(null)
        setExpanded(null)
        if (value === 'expand' && selectedImage) setExpandAspect(expandAspectFor(selectedImage.node.width, selectedImage.node.height))
      }} disabled={busy} options={[
        { value: 'generate', label: tr('生成设计') },
        { value: 'decompose', label: tr('拆分选中原图') },
        { value: 'isolate-object', label: tr('分离主体（Isolate object）') },
        { value: 'edit', label: tr('修改选中原图') },
        { value: 'expand', label: tr('按比例扩图（本机）') },
        { value: 'vectorize', label: tr('位图转可编辑矢量（本机）') },
        { value: 'remove-background', label: copy.removeBgOption },
        { value: 'erase-object', label: tr('擦除对象（Erase object）') },
        { value: 'object-edit', label: tr('对象点选局部重绘（暂不支持）') },
      ]} /></label>
      {!localMode && <label>{tr('模型')}<AppSelect ariaLabel={tr('模型')} value={model} onChange={next => setModel(next as DesignAiModel)} disabled={busy} options={[
        { value: 'pro', label: 'Seedream 5.0 Pro' }, { value: 'flash', label: 'Seedream 5.0 Flash' },
      ]} /></label>}
      {!localMode && mode !== 'decompose' && mode !== 'isolate-object' && mode !== 'object-edit' && mode !== 'erase-object' && <label>{tr('分辨率')}<AppSelect ariaLabel={tr('分辨率')} value={size} onChange={next => setSize(next as typeof size)} disabled={busy} options={[
        { value: '1K', label: '1K' }, { value: '1.5K', label: '1.5K' }, { value: '2K', label: '2K' },
      ]} /></label>}
      {(mode === 'generate' || mode === 'edit') && <label>{tr('生成张数')}<AppSelect ariaLabel={tr('生成张数')} value={String(count)} onChange={next => {
        const value = Number(next) as DesignAiVariantCount
        setCount(value)
        if (value > 1) setSplit(false)
      }} disabled={busy} options={[
        { value: '1', label: copy.variantCountOption(1) },
        { value: '2', label: copy.variantCountOption(2) },
        { value: '4', label: copy.variantCountOption(4) },
      ]} /></label>}
    </div>
    {activeUnsupported && (
      <div
        className="design-ai-unsupported"
        role="alert"
        data-error-code={activeUnsupported.code}
        data-unsupported-feature={activeUnsupported.feature}
      >
        {locale === 'en' ? activeUnsupported.messageEn : activeUnsupported.message}
      </div>
    )}
    {(mode === 'decompose' || mode === 'edit' || mode === 'isolate-object') && <small>{tr(remoteImage
      ? '将使用选中图层的原始图片；新结果另建画板，保留原图。'
      : '先关闭面板，选中一个未锁定的 PNG / JPEG 图片图层，再回来操作（WebP / GIF 仅支持本机扩图与矢量描摹）。')}</small>}
    {(mode === 'expand' || mode === 'vectorize') && <small>{tr(selectedImage
      ? '本机操作：不调用图片生成服务。扩图可选镜像延伸或透明画布；预览、取消和提交后的撤销都不改变源图层的原始像素。'
      : '先关闭面板，选中一个未锁定的 PNG / JPEG / WebP / GIF 图片图层，再回来操作。')}</small>}
    {mode === 'remove-background' && (
      <div className="design-ai-local-op" data-local-op="remove-background" data-local-vision={localVision ? 'ready' : 'unavailable'}>
        <small role="status">
          {localVision
            ? (remoteImage ? copy.removeBgReady : copy.removeBgSelectImage)
            : copy.removeBgUnavailable}
        </small>
        <div className="design-ai-actions">
          <button
            type="button"
            className="primary"
            data-local-action="remove-background"
            disabled={busy || Boolean(writeBlockReason) || !localVision || !remoteImage || !bridge}
            onClick={() => void runLocalRemoveBackground()}
          >
            {busy ? copy.removeBgActionBusy : copy.removeBgAction}
          </button>
          {busy && <button type="button" onClick={cancel}>{tr('取消')}</button>}
        </div>
      </div>
    )}
    {mode === 'expand' && selectedImage && expandPreview && (
      <div className="design-ai-local-op" data-local-op="expand">
        <label>{tr('目标比例')}<AppSelect ariaLabel={tr('目标比例')} value={expandAspect} disabled={busy}
          onChange={next => { setExpandAspect(next as ExpandAspect); setExpanded(null) }} options={[
            { value: '1:1', label: '1:1' }, { value: '4:3', label: '4:3' }, { value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' },
          ]} /></label>
        <label>{tr('新增区域')}<AppSelect ariaLabel={tr('新增区域')} value={expandFill} disabled={busy}
          onChange={next => { setExpandFill(next === 'transparent' ? 'transparent' : 'mirror'); setExpanded(null) }} options={[
            { value: 'mirror', label: tr('镜像延伸原图内容') }, { value: 'transparent', label: tr('透明画布') },
          ]} /></label>
        <small role="status">
          {copy.expandPreviewSize(selectedImage.node.width, selectedImage.node.height, expandPreview.width, expandPreview.height)}
        </small>
        <div className="design-ai-expand-preview" aria-label={tr('扩图预览')}
          style={{ aspectRatio: `${expandPreview.width} / ${expandPreview.height}` }}>
          <img src={selectedImage.uri} alt={tr('扩图预览')} style={{ objectFit: 'contain' }} />
        </div>
        <div className="design-ai-actions">
          <button type="button" className="primary" disabled={busy || Boolean(writeBlockReason)} onClick={() => void commitExpand()}>{tr('提交扩图')}</button>
          <button type="button" disabled={busy} onClick={() => { setExpanded(null); setStage(copy.expandCancelled) }}>{tr('取消')}</button>
        </div>
        {expanded && <p role="status">{copy.expandedDone(expanded.width, expanded.height)}</p>}
      </div>
    )}
    {mode === 'vectorize' && selectedImage && (
      <div className="design-ai-local-op" data-local-op="vectorize">
        <label>{tr('颜色映射')}<AppSelect ariaLabel={tr('颜色映射')} value={traceMode} disabled={busy}
          onChange={next => { setTraceMode(next as VectorizeMode); setTrace(null) }} options={[
            { value: 'color', label: tr('彩色') }, { value: 'grayscale', label: tr('灰度') }, { value: 'mono', label: tr('黑白') },
          ]} /></label>
        <div className="design-ai-actions">
          <button type="button" className="primary" disabled={busy || Boolean(writeBlockReason)} onClick={() => void previewTrace()}>{tr('生成矢量预览')}</button>
          {trace && <button type="button" disabled={busy || Boolean(writeBlockReason)} onClick={() => void commitTrace()}>{tr('提交为矢量路径')}</button>}
          {trace && <button type="button" disabled={busy} onClick={() => { setTrace(null); setStage(copy.traceCancelled) }}>{tr('取消预览')}</button>}
        </div>
        {trace?.approximation && <small role="status">{tr('照片或渐变会近似为纯色轮廓；需要精确渐变的区域请保留原图。')}</small>}
        {trace && (
          <div className="design-ai-trace-preview" data-path-count={trace.pathCount}>
            <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(trace.svg)}`} alt={tr('矢量预览')} />
            <div className="design-ai-palette" aria-label={tr('颜色映射预览')}>
              {trace.palette.map(entry => (
                <span key={entry.color} className="design-ai-palette-chip" title={`${entry.color} · ${entry.count}px · ${entry.pathCount} 路径`}>
                  <i style={{ background: entry.color }} />{entry.color} · {entry.pathCount}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    )}
    {mode !== 'object-edit' && mode !== 'erase-object' && mode !== 'isolate-object' && !localMode && (
      <label>{tr('设计描述')}<textarea aria-label={tr('设计描述')} rows={4} maxLength={6000} value={prompt} disabled={busy}
        onChange={event => setPrompt(event.target.value)} placeholder={tr(mode === 'decompose' ? '可留空自动分层，也可指定要拆出的主体、文字或装饰…' : '例如：为咖啡品牌设计一张秋日海报，暖棕配色，留出标题空间…')}/></label>
    )}
    {(mode === 'generate' || mode === 'edit') && count === 1 && (
      <label className="design-ai-check"><input type="checkbox" checked={split} disabled={busy} onChange={event => setSplit(event.target.checked)}/>{tr('生成后自动分层（两次模型请求）')}</label>
    )}
    {!localMode && <div className="design-ai-actions">
      <button type="button" className="primary" onClick={() => void start()} disabled={!canGenerate}>
        {tr(mode === 'isolate-object' ? '开始分离' : mode === 'decompose' ? '开始分层' : '开始生成')}
      </button>
      {busy && <button type="button" onClick={cancel}>{tr('取消')}</button>}
      {!isMultiVariantResult && result && !inserted && (
        <button type="button" disabled={busy || Boolean(writeBlockReason)} onClick={() => void insertVariants([0])}>{tr('添加到当前画布')}</button>
      )}
      {!isMultiVariantResult && result?.layers.length === 1 && mode !== 'isolate-object' && mode !== 'erase-object' && (
        <button type="button" disabled={busy || Boolean(writeBlockReason) || !configured} onClick={() => void start(result.layers[0].uri)}>{tr('拆分生成结果')}</button>
      )}
      {isMultiVariantResult && (
        <>
          <button
            type="button"
            disabled={busy || Boolean(writeBlockReason) || pickedIndices.length === 0}
            onClick={() => void insertVariants(pickedIndices)}
          >
            {copy.insertSelected(pickedIndices.length)}
          </button>
          <button
            type="button"
            disabled={busy || Boolean(writeBlockReason)}
            onClick={() => void insertVariants(variants.map((_, i) => i))}
          >
            {copy.insertAll(variants.length)}
          </button>
        </>
      )}
    </div>}
    {stage && <p role="status" aria-live="polite">{stage}</p>}
    {error && <p role="alert">{tr(error)}</p>}
    {!localMode && result && !isMultiVariantResult && <div className="design-ai-result">
      <div className="design-ai-image-preview" aria-label={tr('生成结果预览')} style={{ aspectRatio: `${result.width} / ${result.height}` }}>
        {[...result.layers].sort((a,b) => a.zIndex-b.zIndex).map(layer => <img key={layer.zIndex} src={layer.uri} alt={layer.name} style={{
          left: `${layer.x / result.width * 100}%`, top: `${layer.y / result.height * 100}%`, width: `${layer.width / result.width * 100}%`, height: `${layer.height / result.height * 100}%`,
        }}/>)}</div>
      <small>{result.layers.length} {tr('个图片图层 · 分层文字仍是图片，可用文字工具重新排版。')}</small>
    </div>}
    {!localMode && isMultiVariantResult && (
      <div className="design-ai-variant-grid" aria-label={tr('多图生成变体列表')}>
        {variants.map((variant, index) => {
          const checked = pickedIndices.includes(index)
          const cover = variant.layers[0]
          return (
            <div key={index} className={`design-ai-variant-card${checked ? ' is-picked' : ''}`} data-variant-index={index}>
              <label className="design-ai-variant-check">
                <input
                  type="checkbox"
                  aria-label={copy.selectVariant(index + 1)}
                  checked={checked}
                  disabled={busy}
                  onChange={() => togglePicked(index)}
                />
                <span>{copy.variantTitle(index + 1)} · {variant.width}×{variant.height}</span>
              </label>
              <div className="design-ai-image-preview" style={{ aspectRatio: `${variant.width} / ${variant.height}` }}>
                {cover && <img src={cover.uri} alt={cover.name} style={{ left: 0, top: 0, width: '100%', height: '100%' }} />}
              </div>
              <div className="design-ai-actions">
                <button type="button" disabled={busy || Boolean(writeBlockReason)} onClick={() => void insertVariants([index])}>
                  {tr('添加到画布')}
                </button>
                <button type="button" disabled={busy || Boolean(writeBlockReason) || !configured || !cover} onClick={() => cover && void start(cover.uri)}>
                  {tr('拆分为图层')}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    )}
  </div>
}
