import { useCallback, useEffect, useState } from 'react'
import { EXPORT_LIMITS, exportDesignCode } from './automation/export'
import { selectionParentBounds } from './canvas-view'
import { desktopBridge } from './desktop'
import { devStatusApplies, devStatusLocked, setDevStatus } from './dev-status'
import type { Editor } from './engine'
import type { DesignDocument } from './model'

/** Bounded selection-scoped CSS preview shown in Figma Dev Mode. The
 * workspace clipboard is a host capability: design-app:// windows deny the
 * browser clipboard API, so the desktop bridge is tried first and the web
 * fallback is kept for tabs. */
export function DevInspector({ editor, document, page, selection, locale }: {
  editor: Editor; document: DesignDocument; page: string; selection: string[]; locale: string
}) {
  const [code, setCode] = useState('')
  const [message, setMessage] = useState('')
  const en = locale === 'en'
  const formatNumber = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 3 })
  const layers = selection.flatMap(id => document.nodes[id] ?? [])
  const handoff = layers.filter(devStatusApplies)
  const marked = handoff.length > 0 && handoff.every(layer => layer.devStatus === 'ready' || layer.devStatus === 'completed')
  const locked = handoff.some(layer => devStatusLocked(document, layer.id))
  const generate = useCallback(() => {
    if (!selection.length) { setCode(''); setMessage(''); return }
    // Dev Mode inspects a selection subtree, not an MCP export. Use the full
    // bounded export budget so a 210-child frame still shows its own CSS.
    try { setCode(exportDesignCode(document, { pageId: page, nodeIds: selection, maxNodes: EXPORT_LIMITS.nodes }).css); setMessage('') }
    catch (error) { setCode(''); setMessage(error instanceof Error ? error.message : String(error)) }
  }, [document, page, selection])
  useEffect(() => { generate() }, [generate])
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
          ...Object.entries(layer.bindings || {}).flatMap(([path, variableId]) => {
            const web = document.designSystem?.variables[variableId]?.codeSyntax?.WEB
            return web ? [[en ? `${path} web code` : `${path} Web 代码名`, web]] : []
          }),
        ].map(([label, value], index) => <div key={`${label}:${index}`}><dt>{label}</dt>
          <dd>{typeof value === 'number' ? formatNumber(value) : value}</dd></div>)
        })()}
      </dl>
    </section>)}
    <section aria-label="CSS">
      <h3>CSS</h3>
      <button type="button" onClick={generate}>{en ? 'Generate CSS' : '生成 CSS'}</button>
      {code && <>
        <pre aria-label={en ? 'Generated CSS' : '生成的 CSS'}>{code}</pre>
        <button type="button" onClick={async () => {
          const clipboard = desktopBridge()?.clipboard
          if (clipboard) {
            try {
              const result = await clipboard.write({ text: code })
              if (result.status === 'ok') setMessage(en ? 'CSS copied' : '已复制 CSS')
              else setMessage(result.status === 'cancelled' ? (en ? 'Copy cancelled' : '已取消复制') : result.message)
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
            return
          }
          if (!navigator.clipboard?.writeText) { setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板'); return }
          try {
            await navigator.clipboard.writeText(code)
            setMessage(en ? 'CSS copied' : '已复制 CSS')
          } catch {
            setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板')
          }
        }}>{en ? 'Copy CSS' : '复制 CSS'}</button>
      </>}
      {message && <p role="status">{message}</p>}
    </section>
  </div>
}