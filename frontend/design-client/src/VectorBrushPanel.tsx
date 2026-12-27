import { useEffect, useRef, useState } from 'react'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { paint, type DesignNode } from './model'
import {
  defaultVectorBrush,
  extractBrushSourcePayload,
  isCompoundBrushCandidate,
  type VectorBrush,
} from './vector-brush'
import { kernelSvgPaths } from './kernel/picking'
import { pathNetwork } from './path-network'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { isEffectivelyLocked } from './layer-lock'
import { NumberField } from './fields'
import { AppSelect } from './AppSelect'

const MAX_EDITABLE_NETWORK_VERTICES = 10000
const MAX_EDITABLE_NETWORK_EDGES = 20000

const BRUSH_ERROR_MESSAGES: Record<string, Record<'zh-CN' | 'en', string>> = {
  '矢量笔刷源图形必须为闭合轮廓': {
    'zh-CN': '矢量笔刷源图形必须为闭合轮廓',
    en: 'Vector brush source must be a closed path.',
  },
  'Vector brush source must consist of closed contours': {
    'zh-CN': '矢量笔刷源图形必须为闭合轮廓',
    en: 'Vector brush source must consist of closed contours.',
  },
  'Vector brush source must contain closed filled contours': {
    'zh-CN': '矢量笔刷源图形必须包含闭合填充轮廓',
    en: 'Vector brush source must contain closed filled contours.',
  },
  'Invalid vector brush network identifiers': {
    'zh-CN': '矢量笔刷网络标识符无效',
    en: 'Invalid vector brush network identifiers.',
  },
  'Invalid vector brush coordinates': {
    'zh-CN': '矢量笔刷坐标无效',
    en: 'Invalid vector brush coordinates.',
  },
  'Invalid vector brush parameters': {
    'zh-CN': '矢量笔刷参数无效',
    en: 'Invalid vector brush parameters.',
  },
  'Vector brush input budget exceeded': {
    'zh-CN': '矢量笔刷源网络超出上限',
    en: 'Vector brush input budget exceeded.',
  },
  'Vector brush output budget exceeded': {
    'zh-CN': '矢量笔刷生成结果超出上限',
    en: 'Vector brush output budget exceeded.',
  },
  'Vector brush arc-length work budget exceeded': {
    'zh-CN': '矢量笔刷弧长计算超出预算',
    en: 'Vector brush arc-length work budget exceeded.',
  },
  'Vector brush stretch output budget exceeded': {
    'zh-CN': '矢量笔刷拉伸输出超出预算',
    en: 'Vector brush stretch output budget exceeded.',
  },
  'Vector brush stretch precision budget exceeded': {
    'zh-CN': '矢量笔刷拉伸精度计算超出预算',
    en: 'Vector brush stretch precision budget exceeded.',
  },
  '编组内未找到闭合填充图形子图层': {
    'zh-CN': '编组内未找到闭合填充图形子图层',
    en: 'No closed filled vector layers were found in the group.',
  },
  '矢量笔刷网络超出范围': {
    'zh-CN': '矢量笔刷网络超出范围',
    en: 'Vector brush network is invalid or exceeds limits.',
  },
  '矢量笔刷顶点无效': {
    'zh-CN': '矢量笔刷顶点无效',
    en: 'Vector brush contains invalid vertices.',
  },
  '矢量笔刷边无效': {
    'zh-CN': '矢量笔刷边无效',
    en: 'Vector brush contains invalid edges.',
  },
  '矢量笔刷填充区域无效': {
    'zh-CN': '矢量笔刷填充区域无效',
    en: 'Vector brush contains invalid filled regions.',
  },
  '矢量网络超过限制': {
    'zh-CN': '无法展开矢量笔刷：生成的轮廓超出可编辑矢量网络上限',
    en: 'Cannot expand vector brush: generated outline exceeds editable vector network limits.',
  },
  '矢量内核尚未就绪': {
    'zh-CN': '矢量内核尚未就绪',
    en: 'Vector kernel is not ready yet.',
  },
  '源图形已不存在': {
    'zh-CN': '源图形已不存在',
    en: 'Selected source layer no longer exists.',
  },
  '请选择闭合矢量或包含多色子图层的编组/画板作为笔刷源': {
    'zh-CN': '请选择闭合矢量或包含多色子图层的编组/画板作为笔刷源',
    en: 'Choose a closed vector shape or a group/frame containing closed filled shapes.',
  },
}

const EXPAND_EMPTY_MESSAGE: Record<'zh-CN' | 'en', string> = {
  'zh-CN': '无法展开矢量笔刷：未生成可编辑轮廓',
  en: 'Cannot expand vector brush: generated outline is empty.',
}

const FALLBACK_ERROR_MESSAGE: Record<'zh-CN' | 'en', string> = {
  'zh-CN': '矢量笔刷操作失败',
  en: 'Vector brush operation failed.',
}

const EXPAND_LIMIT_MESSAGE: Record<'zh-CN' | 'en', (vertices: number, edges: number) => string> = {
  'zh-CN': (vertices, edges) =>
    `无法展开矢量笔刷：轮廓包含 ${vertices} 个顶点、${edges} 条边，超出可编辑矢量上限（${MAX_EDITABLE_NETWORK_VERTICES} 顶点 / ${MAX_EDITABLE_NETWORK_EDGES} 边）`,
  en: (vertices, edges) =>
    `Cannot expand vector brush: outline has ${vertices} vertices and ${edges} edges, exceeding the editable vector limit (${MAX_EDITABLE_NETWORK_VERTICES} vertices / ${MAX_EDITABLE_NETWORK_EDGES} edges).`,
}

/** Shared by the Web and Electron inspector. Embedded source is a snapshot;
 * selecting a new source replaces that snapshot without losing the guide. */
export function VectorBrushPanel({ editor, node }: { editor: Editor; node: DesignNode }) {
  const { tr, locale } = useProfessionalDialogText()
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const panelState = useEditorPanelSlice(editor, state => ({ doc: state.doc, page: state.page, busy: state.busy }))
  const ownInteractionRef = useRef(false)
  if (!interactionActive && !editor.interactionActive) ownInteractionRef.current = false
  const [sourceState, setSourceState] = useState<{ nodeId: string; value: string }>(() => ({ nodeId: node.id, value: '' }))
  const [sourceJsonState, setSourceJsonState] = useState<{ nodeId: string; value: string }>(() => ({ nodeId: node.id, value: '' }))
  const [open, setOpen] = useState(false)
  const [errorState, setErrorState] = useState<{ nodeId: string; message: string } | null>(null)
  useEffect(() => {
    setSourceState({ nodeId: node.id, value: '' })
    setSourceJsonState({ nodeId: node.id, value: '' })
  }, [node.id])
  if (node.kind !== 'vector' || !node.network) return null
  const source = sourceState.nodeId === node.id ? sourceState.value : ''
  const sourceJson = sourceJsonState.nodeId === node.id ? sourceJsonState.value : ''
  const setSource = (value: string) => setSourceState({ nodeId: node.id, value })
  const setSourceJson = (value: string) => setSourceJsonState({ nodeId: node.id, value })
  const doc = panelState.doc
  const session = editor.sessionGeneration
  const canEditBase = () => {
    if (editorReadOnly || editor.readOnly || panelState.busy || editor.state.busy || editor.sessionGeneration !== session || editor.state.doc !== doc || !doc.nodes[node.id]) return false
    const parents = editor.parentMap(doc)
    return !isEffectivelyLocked(doc, node.id, parents) &&
      protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents)) === null
  }
  const canEdit = (allowOwnInteraction = false) => {
    if (!canEditBase()) return false
    if ((interactionActive || editor.interactionActive) && !(allowOwnInteraction && ownInteractionRef.current)) return false
    return true
  }
  const baseDisabled = !canEditBase()
  const disabled = !canEdit(true)
  const actionDisabled = !canEdit(false)
  const brush = node.vectorBrush
  const error = errorState?.nodeId === node.id ? errorState.message : ''
  const formatBrushError = (raw: string) => {
    const cleaned = raw.replace(/^Error:\s*/, '').trim()
    return BRUSH_ERROR_MESSAGES[cleaned]?.[locale] ?? (cleaned || FALLBACK_ERROR_MESSAGE[locale])
  }
  const reportFailure = (raw: string, beforeSerial?: number) => {
    const text = formatBrushError(raw)
    setErrorState({ nodeId: node.id, message: text })
    if (beforeSerial === undefined || editor.state.messageSerial === beforeSerial || editor.state.message !== text) {
      editor.notify(text)
    }
  }
  const update = (change: Partial<VectorBrush>) =>
    editor.updateProperties(
      [node.id],
      n => {
        if (n.vectorBrush) Object.assign(n.vectorBrush, change)
      },
      '修改矢量笔刷',
    )
  const attempt = (action: () => ReturnType<Editor['updateProperties']> | void, allowOwnInteraction = false) => {
    if (!canEdit(allowOwnInteraction)) return
    const beforeSerial = editor.state.messageSerial
    setErrorState(null)
    try {
      const result = action()
      if (result?.status === 'rejected') {
        reportFailure(result.message || editor.state.message, beforeSerial)
      }
    } catch (err) {
      reportFailure(err instanceof Error ? err.message : String(err))
    }
  }
  const candidates =
    open || brush
      ? (() => {
          const parents = editor.parentMap(doc)
          const protectedScope = createProtectedNodeScope(doc, parents)
          const pageIds = new Set(doc.pages.map(page => page.id))
          const currentPageId = editor.state.page
          const onCurrentPage: DesignNode[] = []
          const onOtherEditablePages: DesignNode[] = []
          for (const candidate of Object.values(doc.nodes)) {
            if (protectedNodeReason(doc, candidate.id, protectedScope) !== null) continue
            let cur: string | undefined = candidate.id
            const seen = new Set<string>()
            while (cur && doc.nodes[cur]) {
              if (seen.has(cur)) {
                cur = undefined
                break
              }
              seen.add(cur)
              cur = parents.get(cur)
            }
            if (!cur || !pageIds.has(cur) || protectedScope.protectedPages.has(cur)) continue
            if (!isCompoundBrushCandidate(doc, candidate, node.id, kernelSvgPaths)) continue
            if (cur === currentPageId) onCurrentPage.push(candidate)
            else onOtherEditablePages.push(candidate)
          }
          return [...onCurrentPage, ...onOtherEditablePages]
        })()
      : []

  const panel = (
    <details
      className="vector-brush-panel"
      onToggle={event => setOpen(event.currentTarget.open)}
      onPointerDownCapture={event => {
        if (event.button !== 0 || event.isPrimary === false || baseDisabled || editor.interactionActive) return
        const el = event.target instanceof Element ? event.target : null
        if (!el?.closest('input[type="range"], .number-scrub, [role="slider"]')) return
        ownInteractionRef.current = true
        queueMicrotask(() => {
          if (!editor.interactionActive) ownInteractionRef.current = false
        })
      }}
    >
      <summary>
        {tr('矢量笔刷')} {brush ? `· ${brush.mode}` : ''}
        {!!brush?.layers?.length && ` (${tr(`${brush.layers.length}色`)})`}
      </summary>
      <p>
        {tr(
          '支持单轮廓、奇偶孔洞与多色编组复合笔刷源，以及数位板真实倾角输入。Scatter 保留贝塞尔曲线；Stretch 在同向直线上是精确仿射，曲线与压感宽度沿有界弧长与法线映射。',
        )}
      </p>
      <AppSelect
        disabled={actionDisabled}
        ariaLabel={tr('笔刷源图形')}
        value={source}
        minMenuWidth={220}
        options={[
          { value: '', label: tr('选择闭合矢量或多色编组源') },
          ...candidates.map(n => ({
            value: n.id,
            label: `${n.name || n.id}${(n.kind === 'group' || n.kind === 'frame') ? ` (${tr('复合源')})` : ''}`,
          })),
        ]}
        onChange={setSource}
      />
      <button
        type="button"
        disabled={actionDisabled || !source}
        onClick={() =>
          attempt(() => {
            const currentDoc = editor.state.doc
            const scope = createProtectedNodeScope(currentDoc, editor.parentMap(currentDoc))
            if (protectedNodeReason(currentDoc, source, scope) !== null) throw new Error('源图形已不存在')
            const payload = extractBrushSourcePayload(currentDoc, source, kernelSvgPaths, node.id)
            return editor.updateProperties(
              [node.id],
              n => {
                if (n.network) n.network.fillRule = 'nonzero'
                if (brush) {
                  n.vectorBrush = {
                    ...brush,
                    source: payload.source,
                    ...(payload.layers ? { layers: payload.layers, sourceBounds: payload.sourceBounds } : {}),
                  }
                  if (!payload.layers) {
                    delete n.vectorBrush.layers
                    delete n.vectorBrush.sourceBounds
                  }
                } else {
                  n.vectorBrush = {
                    ...defaultVectorBrush(payload.source),
                    ...(payload.layers ? { layers: payload.layers, sourceBounds: payload.sourceBounds } : {}),
                  }
                }
                if (!n.fills.length) {
                  n.fills = [paint(payload.layers?.[0]?.color || '#426bdf')]
                }
              },
              '应用矢量笔刷',
            )
          })
        }
      >
        {tr(brush ? '替换源快照' : '应用 Scatter 笔刷')}
      </button>
      {brush && (
        <>
          {brush.layers && brush.layers.length > 0 && (
            <div className="brush-layers-summary" data-testid="compound-brush-layers" style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '4px 0' }}>
              <small>{tr('复合多色图层')} ({brush.layers.length}):</small>
              {brush.layers.map((layer, idx) => (
                <span
                  key={idx}
                  title={`${layer.color} (${Math.round(layer.opacity * 100)}%)`}
                  style={{
                    display: 'inline-block',
                    width: 12,
                    height: 12,
                    borderRadius: 3,
                    background: layer.color,
                    opacity: layer.opacity,
                    border: '1px solid rgba(128,128,128,0.45)',
                  }}
                />
              ))}
            </div>
          )}
          <AppSelect<VectorBrush['mode']> disabled={disabled}
            ariaLabel={tr('矢量笔刷模式')}
            value={brush.mode}
            options={[
              { value: 'scatter', label: tr('Scatter 散布') },
              { value: 'stretch', label: tr('Stretch 拉伸') },
            ]}
            onChange={mode => attempt(() => update({ mode }))}
          />
          <AppSelect<'forward' | 'backward'> disabled={disabled}
            ariaLabel={tr('笔刷方向')}
            value={brush.direction ?? 'forward'}
            options={[
              { value: 'forward', label: tr('正向 Forward') },
              { value: 'backward', label: tr('反向 Backward') },
            ]}
            onChange={direction =>
              attempt(() =>
                editor.updateProperties(
                  [node.id],
                  n => {
                    if (!n.vectorBrush) return
                    if (direction === 'backward') n.vectorBrush.direction = 'backward'
                    else delete n.vectorBrush.direction
                  },
                  '修改笔刷方向',
                ),
              )
            }
          />
          <NumberField disabled={disabled} label={tr('笔刷宽度')} historyLabel="笔刷宽度" unit="length" value={brush.width} min={0.001} max={10000} onChange={width => attempt(() => update({ width }), true)} />
          {brush.mode === 'scatter' && (
            <>
              <NumberField disabled={disabled} label={tr('散布间距')} historyLabel="散布间距" value={brush.spacing} min={0.001} max={1e7} onChange={spacing => attempt(() => update({ spacing }), true)} />
              <NumberField disabled={disabled} label={tr('随机种子')} historyLabel="随机种子" value={brush.seed} min={0} max={4294967295} onChange={seed => attempt(() => update({ seed: Math.round(seed) }), true)} />
              <NumberField disabled={disabled} label={tr('旋转角度')} historyLabel="旋转角度" unit="angle" value={(brush.rotation * 180) / Math.PI} min={-360} max={360} onChange={v => attempt(() => update({ rotation: (v * Math.PI) / 180 }), true)} />
              <NumberField disabled={disabled} label={tr('旋转随机范围')} historyLabel="旋转随机范围" unit="angle" value={(brush.rotationVariance * 180) / Math.PI} min={0} max={360} onChange={v => attempt(() => update({ rotationVariance: (v * Math.PI) / 180 }), true)} />
              <NumberField disabled={disabled} label={tr('缩放随机范围 %')} historyLabel="缩放随机范围 %" unit="percent" value={brush.scaleVariance * 100} min={0} max={99} onChange={v => attempt(() => update({ scaleVariance: v / 100 }), true)} />
              <NumberField disabled={disabled} label={tr('法线散布范围')} historyLabel="法线散布范围" value={brush.scatter} min={0} max={10000} onChange={scatter => attempt(() => update({ scatter }), true)} />
              <label>
                <input type="checkbox" disabled={actionDisabled} checked={brush.followTangent} onChange={e => attempt(() => update({ followTangent: e.target.checked }))} />
                {tr('跟随路径方向')}
              </label>
            </>
          )}
          <NumberField
            disabled={disabled}
            label={tr('倾角旋转影响 °')}
            historyLabel="倾角旋转影响 °"
            unit="angle"
            value={((brush.tiltAngle ?? 0) * 180) / Math.PI}
            min={-360}
            max={360}
            onChange={v =>
              attempt(() =>
                editor.updateProperties(
                  [node.id],
                  n => {
                    if (!n.vectorBrush) return
                    const rad = (v * Math.PI) / 180
                    if (Math.abs(rad) < 1e-9) delete n.vectorBrush.tiltAngle
                    else n.vectorBrush.tiltAngle = rad
                  },
                  '修改笔刷倾角旋转',
                ),
                true,
              )
            }
          />
          <NumberField
            disabled={disabled}
            label={tr('倾角粗细影响 %')}
            historyLabel="倾角粗细影响 %"
            unit="percent"
            value={(brush.tiltScale ?? 0) * 100}
            min={-95}
            max={200}
            onChange={v =>
              attempt(() =>
                editor.updateProperties(
                  [node.id],
                  n => {
                    if (!n.vectorBrush) return
                    const sc = v / 100
                    if (Math.abs(sc) < 1e-9) delete n.vectorBrush.tiltScale
                    else n.vectorBrush.tiltScale = sc
                  },
                  '修改笔刷倾角粗细',
                ),
                true,
              )
            }
          />
          <details>
            <summary>{tr('编辑嵌入源网络')}</summary>
            <button type="button" disabled={actionDisabled} onClick={() => setSourceJson(JSON.stringify(brush.source, null, 2))}>{tr('载入源数据')}</button>
            <textarea disabled={actionDisabled} aria-label={tr('笔刷源网络 JSON')} value={sourceJson} onChange={e => setSourceJson(e.target.value)} />
            <button type="button" disabled={actionDisabled} onClick={() => attempt(() => update({ source: JSON.parse(sourceJson) }))}>{tr('保存源编辑')}</button>
          </details>
          <button type="button" disabled={actionDisabled} onClick={() => attempt(() => editor.updateProperties([node.id], n => { delete n.vectorBrush }, '移除矢量笔刷'))}>
            {tr('移除笔刷，保留路径')}
          </button>
          <button
            type="button"
            disabled={actionDisabled}
            onClick={() =>
              attempt(() => {
                const paths = kernelSvgPaths(node)
                if (!paths) throw new Error('矢量内核尚未就绪')
                const network = pathNetwork(paths.fill)
                if (!network.edges.length) throw new Error(EXPAND_EMPTY_MESSAGE[locale])
                if (network.vertices.length > MAX_EDITABLE_NETWORK_VERTICES || network.edges.length > MAX_EDITABLE_NETWORK_EDGES) {
                  throw new Error(EXPAND_LIMIT_MESSAGE[locale](network.vertices.length, network.edges.length))
                }
                return editor.updateProperties(
                  [node.id],
                  n => {
                    n.network = network
                    delete n.vectorBrush
                    // The fitted pressure profile followed the open guide
                    // centerline. The expanded outline is its own closed
                    // silhouette, so keeping that profile would fail seam
                    // validation and distort the new shape.
                    for (const stroke of n.strokes) delete stroke.widthProfile
                  },
                  '展开矢量笔刷（可撤销）',
                )
              })
            }
          >
            {tr('展开为可编辑轮廓（可撤销）')}
          </button>
          <p>
            {tr(
              '保存保留路径、源快照、方向与随机种子。散布与曲线 Stretch 共用同一弧长预算；尖点按确定的法线转角闭合。支持多子路径、奇偶孔洞、多色编组源与数位板倾角调制。',
            )}
          </p>
        </>
      )}
      {error && (
        <p className="vector-brush-error" role="alert" data-testid="vector-brush-error">
          {error}
        </p>
      )}
    </details>
  )
  return disabled ? <fieldset disabled style={{ display:'contents' }}>{panel}</fieldset> : panel
}
