import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { preserveFigLabelBoxes } from './fig-label-boxes'
import { figFontCopy } from './fig-font-copy'
import type { DesignDocument } from './model'
import { pageOfNode } from './canvas-navigation'
import { dispatchEditorCommand } from './editor-commands'
import type { Editor } from './engine'
import type { FigExportAffectedLayer } from './fig-export-attribution'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

const warnings = {
  'discarded-motion-blur-effect': ['兼容副本将移除动态模糊效果。', 'The copy will omit motion blur.'],
  'discarded-zoom-blur-effect': ['兼容副本将移除缩放模糊效果。', 'The copy will omit zoom blur.'],
  'discarded-color-controls-effect': ['兼容副本将移除颜色调整效果。', 'The copy will omit color controls.'],
  'discarded-set-visibility-action': ['兼容副本将移除设置图层可见性的原型动作。', 'The copy will omit prototype actions that change layer visibility.'],
  'discarded-outline-mask-style': ['兼容副本将隐藏轮廓蒙版自身的填充、描边和效果。', 'Fills, strokes and effects on outline masks will be hidden in the copy.'],
  'discarded-unresolved-component-override': ['兼容副本将移除指向不存在图层的组件覆盖。', 'Component overrides whose target layer is missing will be removed from the copy.'],
  'discarded-display-p3-compositing-space': [
    '兼容副本将丢弃显式 Display P3 混合空间，重叠半透明图层的混合结果可能改变。重新打开后，复杂页面以高倍率导出 PNG 时可能超出合成内存上限。请保留 .fd 原稿，必要时分画板导出。',
    'The copy drops the explicit Display P3 compositing space. Overlapping translucent layers may blend differently. After reopening, exporting a complex page as a high-resolution PNG may exceed the compositing memory limit. Keep the .fd file and export individual frames if needed.',
  ],
  'discarded-sketch-gradient-interpolation': ['兼容副本将丢弃 Sketch 渐变插值模式，按标准 .fig 渐变导出。', 'The copy will drop the Sketch gradient interpolation mode and export a standard .fig gradient.'],
  'discarded-sketch-fade': ['兼容副本将移除可编辑的 Sketch 渐隐（Fade）效果。', 'The copy will omit editable Sketch Fade effects.'],
  'discarded-sketch-data': ['兼容副本将移除可编辑的 Sketch 数据绑定与数据集。', 'The copy will omit editable Sketch data bindings and datasets.'],
  'discarded-mask-chain-break': ['兼容副本将移除「忽略底层蒙版」设置，蒙版链可能继续影响后续图层。', 'The copy will drop “Ignore Underlying Mask” settings; the mask chain may continue affecting later layers.'],
  'discarded-sketch-corners': ['兼容副本将丢弃切角、自动同心圆角或共享样式圆角设置，改为普通圆角。', 'The copy will discard cut-corner, auto-corner or shared-style corner settings and use regular rounded corners.'],
  'discarded-mesh-gradient': ['兼容副本将把网格渐变降级为纯色或标准填充，外观可能改变。', 'The copy will downgrade mesh gradients to a solid or standard fill; appearance may change.'],
  'discarded-video-paint': ['兼容副本将把视频填充降级为静态封面图。', 'The copy will downgrade video fills to their static poster image.'],
  'discarded-gradient-spread': ['兼容副本将把渐变重复/反射展开方式重置为默认填充方式。', 'The copy will reset gradient repeat/reflect spread modes to the default pad mode.'],
  'discarded-pattern-tile-settings': ['兼容副本将重置自定义平铺尺寸、偏移或错位设置。', 'The copy will reset custom pattern tile size, offset or stagger settings.'],
  'discarded-dynamic-pattern': ['兼容副本将把动态图案填充降级为纯色填充。', 'The copy will downgrade dynamic pattern fills to solid fills.'],
  'discarded-gradient-blur': ['兼容副本将移除渐变模糊设置，模糊效果将变为普通模糊或移除。', 'The copy will omit gradient blur settings; the effect becomes a regular blur or is removed.'],
  'discarded-style-reference': ['兼容副本将移除指向无法写入的共享样式引用。', 'The copy will detach shared-style references that cannot be written.'],
  'discarded-component-override-style': ['兼容副本将移除组件实例覆盖中无法写入的共享样式引用。', 'The copy will drop unrepresentable shared-style references from component instance overrides.'],
  'discarded-unsupported-effect': ['兼容副本将移除 .fig 无法保留的效果。', 'The copy will omit effects that .fig cannot preserve.'],
  'discarded-unsupported-paint': ['兼容副本将把 .fig 无法保留的填充降级为纯色。', 'The copy will downgrade paints that .fig cannot preserve to a solid fill.'],
  'discarded-missing-image': ['兼容副本将把缺少图片数据的图片填充降级为纯色。', 'The copy will downgrade image paints missing image data to a solid fill.'],
  'discarded-shared-style': ['兼容副本将简化无法写入的共享样式。', 'The copy will simplify shared styles that cannot be written.'],
  'text-fixed-width-without-wrap-not-expressible-in-fig': ['固定宽度的不换行文字在 FIG 中可能换行。', 'Text set to a fixed width without wrapping may wrap in FIG.'],
  'stack-line-group-alignment-not-expressible-in-fig': ['换行布局无法保留独立的行组对齐方式，行的位置可能变化。', 'Wrapped rows may shift because FIG cannot keep separate row group alignment.'],
  'sketch-stack-preserve-space-when-hidden-not-expressible-in-fig': ['Sketch「隐藏时保留空间」无法在 FIG 中保留；隐藏项将不再占位，布局可能变化。', 'Sketch “preserve space when hidden” cannot be kept in FIG; hidden stack items will stop reserving space and the layout may change.'],
  'display-p3-compositing-space-not-expressible-in-fig': ['FIG 会保留 Display P3 色彩配置，但无法保留原混合方式，重叠的半透明颜色可能变化。要保留原外观，请使用 FD 或 Sketch。', 'FIG keeps the Display P3 color profile, but overlapping translucent colors may change. Use FD or Sketch to keep the original appearance.'],
  'glass-material-not-expressible-in-fig': ['FIG 无法保留液态玻璃材质设置，导出副本将使用默认玻璃材质。', 'FIG cannot preserve the liquid glass material; the copy will use the default glass material.'],
  'glass-tint-not-expressible-in-fig': ['FIG 无法保留液态玻璃染色设置，导出副本将移除该染色。', 'FIG cannot preserve the liquid glass tint; the copy will omit that tint.'],
  'color-controls-not-expressible-in-fig': ['FIG 无法保留附加在效果上的颜色调整设置，导出副本将移除该颜色调整。', 'FIG cannot preserve color controls attached to this effect; the copy will omit them.'],
  'texture-noise-not-expressible-in-fig': ['FIG 无法保留纹理的噪声变体设置，导出副本将使用默认噪声。', 'FIG cannot preserve the grain texture noise variant; the copy will use the default noise.'],
  'extended-variable-collection-not-expressible-in-fig': ['FIG 无法保留扩展变量集合的继承关系，导出副本中的集合将不再继承父集合。', 'FIG cannot preserve extended variable collection inheritance; collections in the copy will not inherit from their parent.'],
  'variable-collection-overrides-not-expressible-in-fig': ['FIG 无法保留扩展变量集合的稀疏覆盖值，导出副本将移除这些覆盖。', 'FIG cannot preserve sparse overrides on extended variable collections; the copy will omit those overrides.'],
  'document-animation-tracks-not-expressible-in-fig': ['FIG 无法原生表达文档动画轨道；Futureox 会在兼容信息中保留，原生 Figma 打开时可能不包含动画。', 'FIG cannot express document animation tracks natively; Futureox retains them in compatibility metadata, while native Figma may omit animations.'],
  'document-animation-tracks-retention-truncated': ['部分动画轨道超出兼容信息容量，未能随 .fig 保留。', 'Some animation tracks exceeded compatibility metadata capacity and were not retained in the .fig.'],
  'sketch-png-sampling-retention-truncated': ['兼容信息容量不足，无法保留 Sketch 的 PNG 采样方式。重新打开 FIG 后导出的 PNG 可能不同。', 'The FIG metadata limit prevents retaining Sketch PNG sampling. PNG exports may differ after reopening the FIG.'],
  'text-default-baseline-retained-for-futureox': ['部分文字的本地基线已保留在兼容信息中；原生 Figma 的排版可能不同。', 'Some local text baselines are retained for Futureox; native Figma typography may differ.'],
  'text-local-auto-line-box-retained-for-futureox': ['本地自动行高已保留供 Futureox 重新导入，Figma 原版显示可能不同。', 'Local automatic line metrics are retained for Futureox; Figma may display them differently.'],
  'text-line-box-retention-truncated': ['部分文字的首行基线信息无法保留。', 'Some first-line baselines cannot be preserved.'],
  'text-segment-and-paragraph-line-height-not-both-expressible-in-fig': ['局部行高将被段落行高替代。', 'Paragraph line height will replace line heights on individual text runs.'],
  'text-paragraph-line-height-range-not-expressible-in-fig': ['段落行高的上下限无法保留。', 'Paragraph line height limits cannot be preserved.'],
  'text-paragraph-list-not-expressible-in-fig': ['段落的列表格式无法保留。', 'Paragraph list formatting cannot be preserved.'],
  'compound-nonzero-exported-as-union-in-fig': ['部分非零环绕复合轮廓将按合并布尔导出到 FIG，在第三方工具中重叠填充可能略有差异。', 'Compound nonzero vector contours will export as union booleans in FIG, which may alter overlapping fills in other tools.'],
  'compound-evenodd-exported-as-xor-in-fig': ['部分奇偶环绕复合轮廓将按异或布尔导出到 FIG，在第三方工具中重叠填充可能略有差异。', 'Compound even-odd vector contours will export as exclude (XOR) booleans in FIG, which may alter overlapping fills in other tools.'],
  'mixed-boolean-operands-nested-in-fig': ['部分布尔组合包含混合的子路径运算，FIG 无法在单个扁平布尔图层中保留该结构；导出时将转换为嵌套布尔组以保持当前可见几何与可编辑性。', 'Combined shapes with mixed subpath boolean operators cannot stay in a single flat FIG boolean layer; they will export as nested boolean groups to preserve the visible geometry and editability.'],
  'boolean-operand-none-exported-as-compound-in-fig': ['部分布尔组合包含「无运算（None）」子路径，FIG 无法原生表达该子路径运算；导出时将按复合布尔路径写出，在原生 Figma 中重叠填充可能略有差异。', 'Combined shapes using a “None” subpath boolean operator cannot be expressed natively in FIG; they will export as compound booleans, and overlapping fills may differ in native Figma.'],
  'boolean-operand-override-not-expressible-in-fig': ['部分隐藏子路径带有与父布尔组合不同的子路径运算，FIG 无法单独保留隐藏子路径的运算覆盖；取消隐藏后其运算方式可能变化。', 'Hidden subpaths carry per-operand boolean overrides that differ from the exported boolean container; FIG cannot keep them separately, so their operation may change if unhidden.'],
  'sketch-instance-tint-omitted-in-fig': ['部分 Sketch 实例色罩无法转换为 FIG 可编辑的子图层填充覆盖，导出后其颜色可能不同。', 'Some Sketch instance tints cannot be converted to editable FIG child-fill overrides; their colors may differ after export.'],
  'group-clip-not-expressible-in-fig': ['兼容副本/FIG 无法表达组的裁剪，导出后该组的子图层裁剪可能变化。', 'The compatibility copy/FIG cannot express group clipping; child layers in the group may be clipped differently after export.'],
  'discarded-text-path': ['兼容副本会将路径文字降级为普通文字位置。', 'The copy will downgrade path text to a plain text position.'],
  'discarded-vector-brush': ['兼容副本将移除可编辑矢量笔刷。', 'The copy will omit editable vector brushes.'],
  'discarded-repeat': ['兼容副本将丢弃重复组设置，外观可能变化。', 'The copy will discard repeat-group settings; appearance may change.'],
  'discarded-slot-content': ['兼容副本将移除已填充的实例插槽内容。', 'Populated instance slot contents will be removed from the copy.'],
  'discarded-connector': ['兼容副本将移除连接线。', 'The copy will omit connectors.'],
  'discarded-whiteboard': ['兼容副本将移除白板内容（代码、便签、表格或白板图形）。', 'The copy will omit whiteboard content (code, sticky notes, tables, or whiteboard shapes).'],
  'discarded-overlay-settings': ['兼容副本将简化浮层原型设置，浮层位置或关闭行为可能变化。', 'The copy will simplify overlay prototype settings; overlay placement or close behavior may change.'],
  'discarded-overlay-position': ['兼容副本无法保留浮层的预设定位或关闭设置，浮层位置或行为可能变化。', 'The copy cannot keep preset overlay positioning or close settings; overlay placement or behavior may change.'],
  'discarded-prototype-action-outside-page': ['兼容副本将移除指向其他页面的原型动作或动画引用。', 'Prototype actions or animation references outside the exported page will be removed from the compatibility copy.'],
  'discarded-prototype-action': ['兼容副本将移除无法保存的原型动作。', 'Prototype actions that cannot be saved will be removed from the copy.'],
  'discarded-prototype-end-action': ['兼容副本将移除自定义的悬停或按下结束动作，恢复 .fig 原生的默认结束行为。', 'The copy will omit custom hover or press end actions and keep the native .fig release behavior.'],
  'discarded-prototype-easing': ['兼容副本将无法保留自定义原型缓动，过渡动画可能变化。', 'The copy cannot keep custom prototype easing; transition animation may change.'],
  'discarded-unsupported-feature': ['兼容副本将移除此 .fig 无法保留的功能。', 'A feature that .fig cannot preserve will be removed from the copy.'],
  'image-adjust-highlight-shadow-threshold-not-expressible-in-fig': ['FIG 无法保存图片调整的高光/阴影阈值。', 'FIG cannot keep the image adjustment highlight/shadow threshold.'],
  'document-comments-not-expressible-in-fig': ['评论未写入 FIG 副本；请保留 .fd 文件以保留评论。', 'Comments were not written to the FIG copy; keep the .fd file to retain comments.'],
  'export-preset-options-not-expressible-in-fig': ['部分导出预设选项无法在 FIG 中保留。', 'Some export preset options cannot be preserved in FIG.'],
} as const

type Choice = boolean | 'substitute' | 'fit-labels'
type Review = { messages: string[]; affected: readonly FigExportAffectedLayer[]; editor?: Editor; fonts?: boolean; labels?: number; finish: (accepted: Choice) => void }

export function locateFigExportAffectedLayer(editor: Editor, target: FigExportAffectedLayer): boolean {
  if (!target.nodeId || editor.interactionActive || editor.state.busy) return false
  const doc = editor.state.doc
  if (!doc.nodes[target.nodeId]) return false
  const targetPageId = target.pageId || pageOfNode(doc, target.nodeId)
  if (targetPageId && isProtectedPage(doc, targetPageId)) return false
  const parents = typeof editor.parentMap === 'function'
    ? editor.parentMap(doc)
    : new Map<string, string>([
        ...(doc.pages ?? []).flatMap(page => (page.children ?? []).map(child => [child, page.id] as const)),
        ...Object.values(doc.nodes ?? {}).flatMap(item => (item?.children ?? []).map(child => [child, item.id] as const)),
      ])
  if (protectedNodeReason(doc, target.nodeId, createProtectedNodeScope(doc, parents)) !== null) return false
  if (target.pageId && editor.state.page !== target.pageId) {
    if (!doc.pages.some(page => page.id === target.pageId)) return false
    if (!editor.switchPage(target.pageId)) return false
  }
  editor.select([target.nodeId])
  void dispatchEditorCommand(editor, 'center-selection')
  return true
}

export function figExportReviewMessage(note: string, en: boolean) {
  return Object.hasOwn(warnings, note)
    ? warnings[note as keyof typeof warnings][en ? 1 : 0]
    : en ? 'Some settings cannot be preserved in FIG.' : '部分设置无法在 FIG 中保留。'
}

function ReviewDialog({ review, en }: { review: Review; en: boolean }) {
  const backdrop = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const pointerDismissed = useRef(false)
  const [fitLabels, setFitLabels] = useState(true)
  const close = () => review.finish(false)
  useModalOwnership(backdrop, cancel)
  useModalEscape(true, close)
  const title = review.fonts ? (en ? 'Fonts for the FIG copy' : 'FIG 副本字体')
    : en ? 'Review FIG export changes' : '检查 FIG 导出差异'
  const heading = en ? 'Affected objects' : '受影响对象'
  return createPortal(<div
    ref={backdrop}
    className="frame-preset-backdrop"
    onPointerDown={e => {
      e.stopPropagation()
      dismissModalBackdrop(e, close, pointerDismissed)
    }}
    onClick={e => dismissModalBackdrop(e, close, pointerDismissed)}
  >
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={title} onKeyDown={e => modalKeyDown(e, close)}>
      <header><strong>{title}</strong></header>
      <div className="frame-preset-body">
        <ul>{review.messages.map(message => <li key={message}>{message}</li>)}</ul>
        {review.affected.length > 0 && <>
          <p className="dialog-status-note">{heading}</p>
          <ul className="fig-export-affected-layers" data-testid="fig-export-affected-layers" aria-label={heading}>
            {review.affected.map((entry, index) => {
              const nodeLabel = entry.nodeName || entry.nodeId
              const pageLabel = entry.pageName || entry.pageId
              const identity = nodeLabel ? `${pageLabel ? `${pageLabel} / ` : ''}${nodeLabel}` : (en ? 'Document' : '文档')
              const detail = `${entry.property} — ${figExportReviewMessage(entry.noteCode, en)}`
              const locateEditor = review.editor
              const key = `${entry.noteCode}:${entry.pageId}:${entry.nodeId}:${entry.property}:${index}`
              return <li key={key} data-node-id={entry.nodeId || undefined} data-property={entry.property} data-note-code={entry.noteCode}>
                {locateEditor && entry.nodeId
                  ? <button type="button" className="fig-export-affected-locate" title={entry.nodeId} onClick={() => { locateFigExportAffectedLayer(locateEditor, entry) }}>
                    <strong>{identity}</strong><span>{detail}</span>
                  </button>
                  : <span><strong>{identity}</strong><span>{detail}</span></span>}
              </li>
            })}
          </ul>
        </>}
        {!!review.labels && <label>
          <input type="checkbox" checked={fitLabels} onChange={e => setFitLabels(e.target.checked)} />
          {en ? 'Keep single-line text boxes fixed in the copy. Font size and spacing may shrink.'
            : '在兼容副本中固定单行文本框尺寸，必要时减小字号或字距。'}
        </label>}
        <div className="sketch-dialog-actions">
          <button ref={cancel} type="button" className="dialog-btn" onClick={close}>{en ? 'Cancel' : '取消'}</button>
          {review.fonts && <button type="button" className="dialog-btn" onClick={() => review.finish(review.labels && fitLabels ? 'fit-labels' : 'substitute')}>
            {en ? 'Use substitute fonts' : '使用兼容字体'}
          </button>}
          <button type="button" className="dialog-btn primary" onClick={() => review.finish(true)}>
            {review.fonts ? (en ? 'Keep original fonts' : '保留原字体') : (en ? 'Export anyway' : '继续导出')}
          </button>
        </div>
      </div>
    </section>
  </div>, document.body)
}

export function useFigExportReview(locale: string, editor?: Editor) {
  const [review, setReview] = useState<Review>()
  const pending = useRef<Review | undefined>(undefined)
  useEffect(() => () => pending.current?.finish(false), [])
  const en = locale === 'en'
  function approve(notes: readonly string[], signal: AbortSignal, affected: readonly FigExportAffectedLayer[] = []) {
    if (signal.aborted || pending.current) return false
    const messages = new Set<string>()
    for (const note of notes) {
      // Equal values stored in run styles need no loss-of-fidelity warning.
      if (note === 'text-paragraph-line-height-reexpressed-as-segment-line-height') continue
      messages.add(figExportReviewMessage(note, en))
    }
    const rows = affected
      .filter(entry => entry.noteCode !== 'text-paragraph-line-height-reexpressed-as-segment-line-height')
      .slice(0, 256)
    if (!messages.size && !rows.length) return true
    return present([...messages], rows, signal, false).then(choice => choice === true)
  }
  async function chooseFonts(doc: DesignDocument, signal: AbortSignal, pageId?: string) {
    if (signal.aborted || pending.current) return
    const copy = figFontCopy(doc, pageId)
    if (!copy) return doc
    const note = en
      ? `Fonts in ${copy.count} text layers could not be matched. You can keep the originals or substitute fonts in the copy only. Line breaks may change.`
      : `有 ${copy.count} 个文本图层的字体未匹配。可保留原字体，也可仅在副本中替换字体，换行可能变化。`
    const fit = en ? `Adjust the font size of ${copy.fitted} constrained headings to keep them on one line.`
      : `兼容副本会缩小 ${copy.fitted} 个限宽标题的字号，保持单行显示。`
    const choice = await present([note, ...copy.pairs, ...(copy.fitted ? [fit] : [])], [], signal, true, copy.labels.size)
    if (choice === 'fit-labels') return preserveFigLabelBoxes(copy.document, copy.labels, signal)
    return choice === 'substitute' ? copy.document : choice ? doc : undefined
  }
  function present(messages: string[], affected: Review['affected'], signal: AbortSignal, fonts: boolean, labels = 0) {
    return new Promise<Choice>(resolve => {
      const abort = () => finish(false)
      function finish(accepted: Choice) {
        if (pending.current?.finish !== finish) return
        signal.removeEventListener('abort', abort)
        pending.current = undefined
        setReview(undefined)
        resolve(signal.aborted ? false : accepted)
      }
      pending.current = { messages, affected, fonts, labels, editor, finish }
      signal.addEventListener('abort', abort, { once: true })
      setReview(pending.current)
    })
  }
  return { approve, chooseFonts, dialog: review && <ReviewDialog review={review} en={en} /> }
}
