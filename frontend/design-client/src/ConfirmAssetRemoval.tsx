import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import type { SketchComponentCategory } from './SketchComponentsView'

export function ConfirmAssetRemoval({
  category,
  count,
  en,
  remove,
  close,
  focus,
}: {
  category: SketchComponentCategory
  count: number
  en: boolean
  remove: () => boolean
  close: () => void
  focus: HTMLElement | null
}) {
  const modal = useRef<HTMLElement>(null),
    cancel = useRef<HTMLButtonElement>(null),
    pointerDismissed = useRef(false)
  const [failed, setFailed] = useState(false)
  useModalOwnership(modal, cancel, focus)
  useModalEscape(true, close)
  const template = category === 'frames' || category === 'graphics'
  const label =
    category === 'symbols'
      ? '组件'
      : category === 'color'
        ? '颜色变量'
        : category === 'layer'
          ? '图层样式'
          : category === 'text'
            ? '字符样式'
            : '模板'
  const type =
    category === 'symbols'
      ? 'component'
      : category === 'color'
        ? 'color variable'
        : category === 'layer'
          ? 'layer style'
          : category === 'text'
            ? 'text style'
            : 'template'
  const title = en
    ? count === 1
      ? 'Delete this ' + type + '?'
      : 'Delete these ' + count + ' ' + type + 's?'
    : count > 1
      ? '确定要删除这 ' + count + ' 个' + label + '吗？'
      : category === 'color'
        ? '您确定要删除该颜色变量吗？'
        : '确定要删除' + (template ? '这个' : category === 'symbols' ? '该' : '此') + label + '吗？'
  const message =
    category === 'symbols'
      ? en
        ? 'All instances will be detached and the sources deleted.'
        : '该组件的所有实例将被分离，组件来源将被删除。'
      : template
        ? en
          ? 'Templates already inserted will not be affected.'
          : '已经置入的模板将不受影响。'
        : category === 'color'
          ? en
            ? 'Layers using these variables keep their current colors.'
            : '应用了该颜色变量的图层将保持现有的颜色。'
          : en
            ? 'Layers using this style will be detached and the style deleted.'
            : '应用了此样式的图层将被分离，' + label + '将被删除。'
  return createPortal(
    <div
      className="modal-backdrop sketch-library-backdrop"
      onPointerDownCapture={e => {
        if (e.target === e.currentTarget) dismissModalBackdrop(e, close, pointerDismissed)
      }}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => dismissModalBackdrop(e, close, pointerDismissed)}
    >
      <section
        className="remote-modal sketch-library-preview"
        ref={modal}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label={title}
        onKeyDown={e => modalKeyDown(e, close)}
      >
        <h2>{title}</h2>
        <p>{message}</p>
        {failed && (
          <p role="alert">
            {en
              ? 'The document changed or a dependent resource still needs this asset.'
              : '文档已更改或其他资源仍引用该资源，未删除。'}
          </p>
        )}
        <div className="remote-actions">
          <button type="button" ref={cancel} onClick={close}>
            {en ? 'Cancel' : '取消'}
          </button>
          <button
            type="button"
            className="danger"
            data-destructive="true"
            disabled={failed}
            onClick={() => {
              if (remove()) close()
              else setFailed(true)
            }}
          >
            {en ? 'Delete' : '删除'}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
