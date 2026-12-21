import { useState } from 'react'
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
import { NumberField } from './fields'
import { AppSelect } from './AppSelect'

/** Shared by the Web and Electron inspector. Embedded source is a snapshot;
 * selecting a new source replaces that snapshot without losing the guide. */
export function VectorBrushPanel({ editor, node }: { editor: Editor; node: DesignNode }) {
  const { tr } = useProfessionalDialogText()
  const [source, setSource] = useState('')
  const [sourceJson, setSourceJson] = useState('')
  const [open, setOpen] = useState(false)
  if (node.kind !== 'vector' || !node.network) return null
  const brush = node.vectorBrush
  const update = (change: Partial<VectorBrush>) =>
    editor.updateProperties(
      [node.id],
      n => {
        if (n.vectorBrush) Object.assign(n.vectorBrush, change)
      },
      '修改矢量笔刷',
    )
  const attempt = (action: () => void) => {
    try {
      action()
    } catch (error) {
      editor.notify(String(error))
    }
  }
  const doc = editor.state.doc
  const candidates =
    open || brush
      ? Object.values(doc.nodes).filter(n => isCompoundBrushCandidate(doc, n, node.id))
      : []

  return (
    <details className="vector-brush-panel" onToggle={event => setOpen(event.currentTarget.open)}>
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
        disabled={!source}
        onClick={() =>
          attempt(() => {
            const payload = extractBrushSourcePayload(editor.state.doc, source, kernelSvgPaths)
            editor.updateProperties(
              [node.id],
              n => {
                n.network!.fillRule = 'nonzero'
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
          <AppSelect<VectorBrush['mode']>
            ariaLabel={tr('矢量笔刷模式')}
            value={brush.mode}
            options={[
              { value: 'scatter', label: tr('Scatter 散布') },
              { value: 'stretch', label: tr('Stretch 拉伸') },
            ]}
            onChange={mode => attempt(() => update({ mode }))}
          />
          <AppSelect<'forward' | 'backward'>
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
          <NumberField label={tr('笔刷宽度')} historyLabel="笔刷宽度" unit="length" value={brush.width} min={0.001} max={10000} onChange={width => update({ width })} />
          {brush.mode === 'scatter' && (
            <>
              <NumberField label={tr('散布间距')} historyLabel="散布间距" value={brush.spacing} min={0.001} max={1e7} onChange={spacing => update({ spacing })} />
              <NumberField label={tr('随机种子')} historyLabel="随机种子" value={brush.seed} min={0} max={4294967295} onChange={seed => update({ seed: Math.round(seed) })} />
              <NumberField label={tr('旋转角度')} historyLabel="旋转角度" unit="angle" value={(brush.rotation * 180) / Math.PI} min={-360} max={360} onChange={v => update({ rotation: (v * Math.PI) / 180 })} />
              <NumberField label={tr('旋转随机范围')} historyLabel="旋转随机范围" unit="angle" value={(brush.rotationVariance * 180) / Math.PI} min={0} max={360} onChange={v => update({ rotationVariance: (v * Math.PI) / 180 })} />
              <NumberField label={tr('缩放随机范围 %')} historyLabel="缩放随机范围 %" unit="percent" value={brush.scaleVariance * 100} min={0} max={99} onChange={v => update({ scaleVariance: v / 100 })} />
              <NumberField label={tr('法线散布范围')} historyLabel="法线散布范围" value={brush.scatter} min={0} max={10000} onChange={scatter => update({ scatter })} />
              <label>
                <input type="checkbox" checked={brush.followTangent} onChange={e => update({ followTangent: e.target.checked })} />
                {tr('跟随路径方向')}
              </label>
            </>
          )}
          <NumberField
            label={tr('倾角旋转影响 °')}
            historyLabel="倾角旋转影响 °"
            unit="angle"
            value={((brush.tiltAngle ?? 0) * 180) / Math.PI}
            min={-360}
            max={360}
            onChange={v =>
              editor.updateProperties(
                [node.id],
                n => {
                  if (!n.vectorBrush) return
                  const rad = (v * Math.PI) / 180
                  if (Math.abs(rad) < 1e-9) delete n.vectorBrush.tiltAngle
                  else n.vectorBrush.tiltAngle = rad
                },
                '修改笔刷倾角旋转',
              )
            }
          />
          <NumberField
            label={tr('倾角粗细影响 %')}
            historyLabel="倾角粗细影响 %"
            unit="percent"
            value={(brush.tiltScale ?? 0) * 100}
            min={-95}
            max={200}
            onChange={v =>
              editor.updateProperties(
                [node.id],
                n => {
                  if (!n.vectorBrush) return
                  const sc = v / 100
                  if (Math.abs(sc) < 1e-9) delete n.vectorBrush.tiltScale
                  else n.vectorBrush.tiltScale = sc
                },
                '修改笔刷倾角粗细',
              )
            }
          />
          <details>
            <summary>{tr('编辑嵌入源网络')}</summary>
            <button onClick={() => setSourceJson(JSON.stringify(brush.source, null, 2))}>{tr('载入源数据')}</button>
            <textarea aria-label={tr('笔刷源网络 JSON')} value={sourceJson} onChange={e => setSourceJson(e.target.value)} />
            <button onClick={() => attempt(() => update({ source: JSON.parse(sourceJson) }))}>{tr('保存源编辑')}</button>
          </details>
          <button onClick={() => editor.updateProperties([node.id], n => { delete n.vectorBrush }, '移除矢量笔刷')}>
            {tr('移除笔刷，保留路径')}
          </button>
          <button
            onClick={() =>
              attempt(() => {
                const paths = kernelSvgPaths(node)
                if (!paths) throw new Error('矢量内核尚未就绪')
                const network = pathNetwork(paths.fill)
                editor.updateProperties(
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
    </details>
  )
}
