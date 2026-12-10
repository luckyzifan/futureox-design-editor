import { useMemo, useState } from 'react'
import { dispatchEditorCommand } from './editor-commands'
import { devBoxModel, devExportRows, devHandoffCode, devTokenRows, type DevSyntax } from './dev-handoff'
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

export function DevInspector({ editor, document, page, selection, locale }: {
  editor: Editor; document: DesignDocument; page: string; selection: string[]; locale: string
}) {
  const [syntax, setSyntax] = useState<DevSyntax>('css')
  const [message, setMessage] = useState('')
  const en = locale === 'en'
  const formatNumber = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 3 })
  const layers = selection.flatMap(id => document.nodes[id] ?? [])
  const handoff = layers.filter(devStatusApplies)
  const marked = handoff.length > 0 && handoff.every(layer => layer.devStatus === 'ready' || layer.devStatus === 'completed')
  const locked = handoff.some(layer => devStatusLocked(document, layer.id))
  const selectionKey = selection.join('\0')
  const code = useMemo(() => devHandoffCode(document, page, selection, syntax), [document, page, selection, selectionKey, syntax])
  const tokens = layers.flatMap(layer => devTokenRows(document, layer))
  const exports = layers.flatMap(layer => devExportRows(layer).map(row => ({ ...row, name: layer.name })))
  const copyLabel = syntax === 'css' ? (en ? 'Copy CSS' : '复制 CSS')
    : syntax === 'swiftui' ? (en ? 'Copy SwiftUI' : '复制 SwiftUI')
    : (en ? 'Copy Compose' : '复制 Compose')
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
        {[
          ['X', layer.transform[4]], ['Y', layer.transform[5]],
          [en ? 'Width' : '宽度', layer.width], [en ? 'Height' : '高度', layer.height],
          [en ? 'Opacity' : '不透明度', `${formatNumber(layer.opacity * 100)}%`],
          ...(layer.layout ? [[en ? 'Gap' : '间距', layer.layout.gap]] : []),
          ...(layer.kind === 'text' ? [
            [en ? 'Font' : '字体', document.fonts?.[layer.textStyle?.fontId ?? 'default']?.family ?? 'Inter'],
            [en ? 'Font size' : '字号', layer.fontSize],
          ] : []),
          ...layer.fills.flatMap(fill => fill.visible && fill.kind === 'solid' && fill.color
            ? [[en ? 'Fill' : '填充', fill.color]] : []),
          ...Object.entries(layer.bindings || {}).flatMap(([path, variableId]) => {
            const web = document.designSystem?.variables[variableId]?.codeSyntax?.WEB
            return web ? [[en ? `${path} web code` : `${path} Web 代码名`, web]] : []
          }),
        ].map(([label, value], index) => <div key={`${label}:${index}`}><dt>{label}</dt>
          <dd>{typeof value === 'number' ? formatNumber(value) : value}</dd></div>)}
      </dl>
    </section>)}
    {tokens.length > 0 && <section aria-label={en ? 'Tokens' : '变量'} data-testid="dev-tokens">
      <h3>{en ? 'Tokens' : '变量'}</h3>
      <ul>
        {tokens.map(token => <li key={`${token.path}:${token.name}`}>
          <span>{token.name}</span>
          {token.web && <code>{token.web}</code>}
          {token.ios && <code>{token.ios}</code>}
          {token.android && <code>{token.android}</code>}
        </li>)}
      </ul>
    </section>}
    <section aria-label={en ? 'Code' : '代码'} data-testid="dev-code-panel">
      <h3>{en ? 'Code' : '代码'}</h3>
      <div className="dev-code-tabs" role="tablist" aria-label={en ? 'Code syntax' : '代码语法'}>
        {([['css', 'CSS'], ['swiftui', 'SwiftUI'], ['compose', 'Compose']] as const).map(([id, label]) =>
          <button key={id} type="button" role="tab" aria-pressed={syntax === id} data-testid={`dev-syntax-${id}`}
            onClick={() => { setSyntax(id); setMessage('') }}>{label}</button>)}
      </div>
      {code.text && <pre data-testid="dev-code" aria-label={syntax === 'css' ? (en ? 'Generated CSS' : '生成的 CSS') : syntax}>{code.text}</pre>}
      <button type="button" disabled={!code.text} onClick={async () => {
        try {
          await navigator.clipboard.writeText(code.text)
          setMessage(en ? 'Copied' : '已复制')
        } catch {
          setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板')
        }
      }}>{copyLabel}</button>
      {(message || code.error) && <p role="status">{message || code.error}</p>}
    </section>
    <section aria-label={en ? 'Export' : '切图'} data-testid="dev-export">
      <h3>{en ? 'Export' : '切图'}</h3>
      {exports.length
        ? <ul>{exports.map(row => <li key={`${row.name}:${row.format}:${row.suffix}`}>{row.name} · {row.format} @{row.scale}x{row.suffix ? ` ${row.suffix}` : ''}</li>)}</ul>
        : <p>{en ? 'No export settings on the selection.' : '选区没有切图设置。'}</p>}
      <button type="button" onClick={() => void dispatchEditorCommand(editor, 'copy-as-png')}>{en ? 'Copy PNG' : '复制 PNG'}</button>
    </section>
  </div>
}
