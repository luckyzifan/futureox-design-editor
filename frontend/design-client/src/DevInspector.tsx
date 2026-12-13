import { useCallback, useEffect, useState } from 'react'
import { devBoxModel, devExportRows, devHandoffCode, devTokenRows, type DevSyntax } from './dev-handoff'
import { dispatchEditorCommand } from './editor-commands'
import { selectionParentBounds } from './canvas-view'
import { desktopBridge } from './desktop'
import { devStatusApplies, devStatusLocked, setDevStatus } from './dev-status'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'

function BoxModel({ node, locale }: { node: DesignNode; locale: string }) {
  const box = devBoxModel(node)
  const en = locale === 'en'
  const format = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 3 })
  return <div className="dev-box-model" data-testid="dev-box-model" data-width={box.width} data-height={box.height}
    data-padding={box.padding.join(',')} data-border={box.border} data-gap={box.gap ?? ''}>
    <div className="dev-box-caption">{en ? 'Border' : '描边'} {format(box.border)}</div>
    <div className="dev-box-pad" data-edge="top">{format(box.padding[0])}</div>
    <div className="dev-box-middle">
      <span data-edge="left">{format(box.padding[3])}</span>
      <div className="dev-box-content">{format(box.width)} × {format(box.height)}</div>
      <span data-edge="right">{format(box.padding[1])}</span>
    </div>
    <div className="dev-box-pad" data-edge="bottom">{format(box.padding[2])}</div>
    {box.gap !== null && <div className="dev-box-caption">{en ? 'Gap' : '间距'} {format(box.gap)}</div>}
  </div>
}

/** Bounded selection-scoped code preview shown in Figma Dev Mode. The
 * workspace clipboard is a host capability: design-app:// windows deny the
 * browser clipboard API, so the desktop bridge is tried first and the web
 * fallback is kept for tabs. */
export function DevInspector({ editor, document, page, selection, locale, syntax, onSyntaxChange }: {
  editor: Editor; document: DesignDocument; page: string; selection: string[]; locale: string
  syntax: DevSyntax; onSyntaxChange: (syntax: DevSyntax) => void
}) {
  const [code, setCode] = useState('')
  const [message, setMessage] = useState('')
  const syntaxLabel = { css: 'CSS', swiftui: 'SwiftUI', compose: 'Compose' }[syntax]
  const en = locale === 'en'
  const formatNumber = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 3 })
  const layers = selection.flatMap(id => document.nodes[id] ?? [])
  const handoff = layers.filter(devStatusApplies)
  const marked = handoff.length > 0 && handoff.every(layer => layer.devStatus === 'ready' || layer.devStatus === 'completed')
  const locked = handoff.some(layer => devStatusLocked(document, layer.id))
  const generate = useCallback(() => {
    const result = devHandoffCode(document, page, selection, syntax)
    setCode(result.text)
    setMessage(result.error ?? '')
  }, [document, page, selection, syntax])
  useEffect(() => { generate() }, [generate])
  const exports = layers.flatMap(layer => devExportRows(layer).map((row, index) => ({
    ...row, key: layer.id + ':' + index, name: layer.name,
  })))
  if (!layers.length) return <div className="dev-inspector">
    <p>{en ? 'Select a layer to inspect its properties.' : '选择图层以检查属性。'}</p>
  </div>
  return <div className="dev-inspector">
    {handoff.length > 0 && <section aria-label={en ? 'Ready for dev' : '待开发'}>
      <h3>{en ? 'Ready for dev' : '待开发'}</h3>
      <label className="dev-status-toggle">
        <input type="checkbox" role="switch" data-testid="dev-status-toggle"
          aria-label={en ? 'Toggle ready for dev status' : '切换待开发状态'}
          checked={marked} disabled={locked}
          onChange={() => { setDevStatus(editor, handoff.map(layer => layer.id), marked ? null : 'ready') }} />
        <span>{marked
          ? (handoff.every(layer => layer.devStatus === 'completed')
            ? (en ? 'Completed' : '已完成')
            : (en ? 'Ready for dev' : '待开发'))
          : (en ? 'Mark as ready for dev' : '标为待开发')}</span>
      </label>
    </section>}
    {layers.map(layer => <section key={layer.id} aria-label={layer.name}>
      <h3>{layer.name}</h3>
      <BoxModel node={layer} locale={locale} />
      <dl>
        {(() => {
          // Rotated layers expose their parent-space bounding box, not the raw
          // local translation column of the affine matrix.
          const bounds = selectionParentBounds(document, layer.id)
          return [
          ['X', bounds.x], ['Y', bounds.y],
          [en ? 'Width' : '宽度', layer.width], [en ? 'Height' : '高度', layer.height],
          [en ? 'Opacity' : '不透明度', `${formatNumber(layer.opacity * 100)}%`],
          ...(layer.layout ? [[en ? 'Gap' : '间距', layer.layout.gap]] : []),
          ...(layer.kind === 'text' ? [
            [en ? 'Font' : '字体', document.fonts?.[layer.textStyle?.fontId ?? 'default']?.family ?? 'Inter'],
            [en ? 'Font size' : '字号', layer.fontSize],
          ] : []),
          ...layer.fills.flatMap(fill => fill.visible && fill.kind === 'solid' && fill.color
            ? [[en ? 'Fill' : '填充', fill.color]] : []),
          ...devTokenRows(document, layer).flatMap(token => [
            [token.path, token.name],
            ...(token.web ? [['Web', token.web]] : []),
            ...(token.ios ? [['iOS', token.ios]] : []),
            ...(token.android ? [['Android', token.android]] : []),
          ]),
        ].map(([label, value], index) => <div key={`${label}:${index}`}><dt>{label}</dt>
          <dd>{typeof value === 'number' ? formatNumber(value) : value}</dd></div>)
        })()}
      </dl>
    </section>)}
    <section aria-label={en ? 'Code' : '代码'}>
      <h3>{en ? 'Code' : '代码'}</h3>
      <div className="dev-code-tabs" role="group" aria-label={en ? 'Code syntax' : '代码语法'}>
        {([['css', 'CSS'], ['swiftui', 'SwiftUI'], ['compose', 'Compose']] as const).map(([id, label]) =>
          <button type="button" key={id} aria-pressed={syntax === id}
            onClick={() => { setMessage(''); onSyntaxChange(id) }}>{label}</button>)}
      </div>
      {syntax === 'css' && <button type="button" onClick={generate}>{en ? 'Generate CSS' : '生成 CSS'}</button>}
      {code && <>
        <pre aria-label={syntax === 'css' ? (en ? 'Generated CSS' : '生成的 CSS') : syntax === 'swiftui' ? 'SwiftUI' : 'Compose'}>{code}</pre>
        <button type="button" onClick={async () => {
          const clipboard = desktopBridge()?.clipboard
          if (clipboard) {
            try {
              const result = await clipboard.write({ text: code })
              if (result.status === 'ok') setMessage(en ? syntaxLabel + ' copied' : '已复制 ' + syntaxLabel)
              else setMessage(result.status === 'cancelled' ? (en ? 'Copy cancelled' : '已取消复制') : result.message)
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
            return
          }
          if (!navigator.clipboard?.writeText) { setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板'); return }
          try {
            await navigator.clipboard.writeText(code)
            setMessage(en ? syntaxLabel + ' copied' : '已复制 ' + syntaxLabel)
          } catch {
            setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板')
          }
        }}>{en ? 'Copy ' + syntaxLabel : '复制 ' + syntaxLabel}</button>
      </>}
      {message && <p role="status">{message}</p>}
    </section>
    <section aria-label={en ? 'Export' : '切图'} className="dev-export">
      <h3>{en ? 'Export' : '切图'}</h3>
      {exports.length > 0 && <ul>{exports.map(row => <li key={row.key}>
        {row.name} · {row.format} @{row.scale}x{row.suffix ? ' ' + row.suffix : ''}
      </li>)}</ul>}
      <button type="button" onClick={() => void dispatchEditorCommand(editor, 'copy-as-png')}>{en ? 'Copy PNG' : '复制 PNG'}</button>
    </section>
  </div>
}