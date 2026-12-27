import { isPlainKey, useModalEscape } from './modal-keyboard'
import { NumericDraftControl, DraftSlider } from './NumericDraftControl'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppSelect } from './AppSelect'
import type { CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import {
  applyFigmaVectorOperation,
  bindFigmaVectorDialog,
  figmaVectorOperationIsCurrent,
  previewFigmaVectorOperation,
  validFigmaVectorValue,
  type FigmaOffsetJoin,
  type FigmaVectorOperationTarget,
} from './figma-vector-menu'
import { matrixString, multiply, worldMatrix } from './geometry'
import { useEditorReadOnly } from './editor-selectors'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { kernelSvgPaths } from './kernel/picking'

type Preview = { amount: number; join: FigmaOffsetJoin; path?: string; matrix?: string; failed?: true }

const isEnglishLocale = (locale: string | undefined) =>
  typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim())

export function FigmaVectorOperationToolbar({ editor, view, locale, focusCanvas }: {
  editor: Editor
  view: CanvasCamera
  locale: InterfaceLocale | (string & {})
  focusCanvas: () => void
}) {
  const [open, setOpen] = useState<{ id: number; target: FigmaVectorOperationTarget } | null>(null)
  const nextId = useRef(0)
  const { uiMode } = useInterfacePreferences()
  const readOnly = useEditorReadOnly(editor)
  useEffect(() => bindFigmaVectorDialog(editor, target => setOpen({ id: ++nextId.current, target })), [editor])
  useEffect(() => {
    if (!open) return
    const invalidate = () => {
      if (!figmaVectorOperationIsCurrent(editor, open.target))
        setOpen(current => current === open ? null : current)
    }
    const unsubscribe = editor.subscribe(invalidate)
    invalidate()
    return unsubscribe
  }, [editor, open, uiMode, readOnly])
  if (!open || !figmaVectorOperationIsCurrent(editor, open.target)) return null
  return <Operation key={open.id} editor={editor} target={open.target} view={view} locale={locale}
    onClose={() => { setOpen(null); focusCanvas() }} />
}

function Operation({ editor, target, view, locale, onClose }: {
  editor: Editor
  target: FigmaVectorOperationTarget
  view: CanvasCamera
  locale: InterfaceLocale | (string & {})
  onClose: () => void
}) {
  const [raw, setRaw] = useState(String(target.defaultValue))
  const [join, setJoin] = useState<FigmaOffsetJoin>('round')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [failed, setFailed] = useState(false)
  const busy = useSyncExternalStore(editor.subscribe, () => editor.state.busy || editor.interactionActive)
  const first = useRef<HTMLInputElement>(null)
  const valueId = useId()
  const en = isEnglishLocale(locale)
  const label = (zh: string, text: string) => (en ? text : zh)
  const simplify = target.kind === 'simplify'
  const title = simplify ? label('简化矢量', 'Simplify vector') : label('偏移矢量', 'Offset vector')
  const field = simplify ? label('阈值', 'Threshold') : label('距离', 'Amount')
  const amount = raw.trim() ? Number(raw) : Number.NaN
  const valid = validFigmaVectorValue(target, amount)
  const extent = simplify ? 100 : Math.max(100, valid ? Math.abs(amount) : 0)
  const previewFailed = preview?.amount === amount && preview.join === join && preview.failed
  useLayoutEffect(() => { first.current?.focus({ preventScroll: true }) }, [])
  useModalEscape(true, onClose)
  useEffect(() => {
    if (!valid) return
    const frame = requestAnimationFrame(() => {
      if (!figmaVectorOperationIsCurrent(editor, target)) return
      try {
        const node = previewFigmaVectorOperation(target, amount, join)
        if (!node) { setPreview({ amount, join }); return }
        const paths = kernelSvgPaths(node)
        if (!paths) throw new Error('Vector preview unavailable')
        const parents = editor.parentMap(target.document)
        const parent = worldMatrix(target.document, parents.get(target.id) ?? '', parents)
        setPreview({ amount, join, path: paths.stroke || paths.fill, matrix: matrixString(multiply(parent, node.transform)) })
      } catch {
        setPreview({ amount, join, failed: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, target, amount, join, valid])
  const adjust = (value: string) => { setRaw(value); setFailed(false) }
  return <>
    {valid && preview?.path && <svg className="figma-vector-operation-preview" aria-hidden="true"
      data-testid="figma-vector-operation-preview" data-value={preview.amount} data-join={preview.join}
      width="100%" height="100%">
      <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
        <path d={preview.path} transform={preview.matrix} fill="none" stroke="var(--workspace-accent)"
          strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </g>
    </svg>}
    <form className="figma-vector-operation-tools" aria-label={title} data-testid="figma-vector-operation" data-operation={target.kind}
      onPointerDown={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation()
        if (!isPlainKey(event) || event.repeat) {
          if (event.key === 'Enter') event.preventDefault()
          return
        }
        if (event.key === 'Escape') { event.preventDefault(); onClose() }
      }}
      onSubmit={event => {
        event.preventDefault()
        if (!valid || previewFailed || busy) return
        try {
          const result = applyFigmaVectorOperation(editor, target, amount, join)
          if (result?.status === 'committed' || result?.status === 'unchanged') { onClose(); return }
        } catch { /* Report the command's validation failure beside its inputs. */ }
        setFailed(true)
      }}
      noValidate>
      <div className="figma-vector-operation-fields">
        <label htmlFor={valueId}>{field}</label>
        <NumericDraftControl ref={first} id={valueId} value={raw}
          min={simplify ? 0 : -10000} max={simplify ? 100 : 10000} step={simplify ? 1 : 0.5}
          onValue={adjust} />
        <DraftSlider label={simplify ? label('简化阈值', 'Simplification threshold') : label('偏移距离', 'Offset distance')}
          min={simplify ? 0 : -extent} max={extent} step={simplify ? 1 : 0.5}
          value={valid ? amount : target.defaultValue} onValue={adjust} />
        {!simplify && <AppSelect<FigmaOffsetJoin>
          ariaLabel={label('连接方式', 'Join')}
          triggerTestId="figma-vector-operation-join"
          value={join}
          minMenuWidth={140}
          options={[
            { value: 'round', label: label('圆角', 'Round') },
            { value: 'square', label: label('直角', 'Square'), disabled: !target.offsetJoins },
            { value: 'miter', label: label('尖角', 'Miter'), disabled: !target.offsetJoins },
            { value: 'bevel', label: label('斜角', 'Bevel'), disabled: !target.offsetJoins },
          ]}
          onChange={next => { setJoin(next); setFailed(false) }}
        />}
      </div>
      <div className="figma-vector-operation-actions">
        <button type="button" onClick={onClose}>{label('取消', 'Cancel')}</button>
        <button type="submit" disabled={!valid || previewFailed || busy}>{label('完成', 'Done')}</button>
      </div>
      {(!valid || previewFailed || failed) && <span className="figma-vector-operation-status" role="alert">
        {!valid ? label('请输入有效的参数。', 'Enter a valid amount.')
          : label('无法按当前参数处理选中的路径。', 'The selected path cannot use these settings.')}
      </span>}
    </form>
  </>
}
