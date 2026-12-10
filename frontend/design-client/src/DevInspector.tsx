import { useState } from 'react'
import { devStatusApplies, devStatusLocked, setDevStatus } from './dev-status'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import {
  APPROXIMATE_HTML_NOTICE_EN,
  APPROXIMATE_HTML_NOTICE_ZH,
  copyDesignHtml,
  exportDesignHtmlZip,
  formatHtmlCssSnippet,
  sandboxedCodePreview,
  writeClipboardPlainText,
} from './html-handoff'

type CodeTab = 'css' | 'scss' | 'html'

export function DevInspector({ editor, document, page, selection, locale }: {
  editor: Editor; document: DesignDocument; page: string; selection: string[]; locale: string
}) {
  const [tab, setTab] = useState<CodeTab>('css')
  const [code, setCode] = useState('')
  const [previewDoc, setPreviewDoc] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const en = locale === 'en'
  const formatNumber = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 3 })
  const layers = selection.flatMap(id => document.nodes[id] ?? [])
  const handoff = layers.filter(devStatusApplies)
  const marked = handoff.length > 0 && handoff.every(layer => layer.devStatus === 'ready' || layer.devStatus === 'completed')
  const locked = handoff.some(layer => devStatusLocked(document, layer.id))
  const generateCode = async (nextTab: CodeTab) => {
    try {
      const { exportDesignCode } = await import('./automation/export')
      const result = exportDesignCode(document, {
        pageId: page,
        nodeIds: selection,
        syntax: nextTab === 'scss' ? 'scss' : 'css',
      })
      setTab(nextTab)
      setCode(
        nextTab === 'html'
          ? formatHtmlCssSnippet(result)
          : nextTab === 'scss'
            ? (result.scss ?? result.css)
            : result.css,
      )
      setPreviewDoc(prev => (prev ? sandboxedCodePreview(result) : null))
      setMessage('')
    } catch (error) {
      setCode('')
      setPreviewDoc(null)
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }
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
    <section aria-label="HTML / CSS">
      <h3>HTML / CSS</h3>
      <div role="tablist" aria-label={en ? 'Code format' : '代码格式'} style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
        {(['css', 'scss', 'html'] as const).map(item => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={tab === item}
            onClick={() => void generateCode(item)}
          >
            {item.toUpperCase()}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
        <button type="button" onClick={() => void generateCode('css')}>{en ? 'Generate CSS' : '生成 CSS'}</button>
        <button type="button" onClick={() => void generateCode('html')}>{en ? 'Generate HTML' : '生成 HTML'}</button>
        <button
          type="button"
          onClick={() => void (async () => {
            try {
              const { snippet } = await copyDesignHtml(document, { pageId: page, nodeIds: selection })
              setTab('html')
              setCode(snippet)
              setMessage(en ? 'HTML + CSS copied' : '已复制 HTML + CSS')
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
          })()}
        >
          {en ? 'Copy as HTML' : '复制为 HTML'}
        </button>
        <button
          type="button"
          onClick={() => void (async () => {
            try {
              const base = layers.length === 1 ? layers[0].name : document.name
              const out = await exportDesignHtmlZip(document, base, { pageId: page, nodeIds: selection })
              setMessage(
                out.status === 'cancelled'
                  ? (en ? 'Export cancelled' : '已取消导出')
                  : (en ? `Exported ${out.displayName ?? 'design-html.zip'}` : `已导出 ${out.displayName ?? 'design-html.zip'}`),
              )
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
          })()}
        >
          {en ? 'Export HTML ZIP' : '导出 HTML 包'}
        </button>
        <button
          type="button"
          onClick={() => void (async () => {
            if (previewDoc) {
              setPreviewDoc(null)
              return
            }
            try {
              const { exportDesignCode } = await import('./automation/export')
              const result = exportDesignCode(document, { pageId: page, nodeIds: selection })
              setPreviewDoc(sandboxedCodePreview(result))
              setMessage('')
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
          })()}
        >
          {previewDoc ? (en ? 'Hide preview' : '收起预览') : (en ? 'Preview HTML' : '预览 HTML')}
        </button>
      </div>
      <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>
        {en ? APPROXIMATE_HTML_NOTICE_EN : APPROXIMATE_HTML_NOTICE_ZH}
      </p>
      {previewDoc && (
        <iframe
          title={en ? 'Sandboxed HTML preview' : '沙箱 HTML 预览'}
          sandbox=""
          srcDoc={previewDoc}
          style={{ width: '100%', height: 200, border: '1px solid var(--workspace-border)', borderRadius: 6, background: '#fff', marginBottom: 6 }}
        />
      )}
      {code && <>
        <pre aria-label={tab === 'html' ? (en ? 'Generated HTML' : '生成的 HTML') : tab === 'scss' ? (en ? 'Generated SCSS' : '生成的 SCSS') : (en ? 'Generated CSS' : '生成的 CSS')}>{code}</pre>
        <button type="button" onClick={async () => {
          try {
            await writeClipboardPlainText(code)
            setMessage(tab === 'html' ? (en ? 'HTML copied' : '已复制 HTML') : tab === 'scss' ? (en ? 'SCSS copied' : '已复制 SCSS') : (en ? 'CSS copied' : '已复制 CSS'))
          } catch {
            setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板')
          }
        }}>{tab === 'html' ? (en ? 'Copy HTML' : '复制 HTML') : tab === 'scss' ? (en ? 'Copy SCSS' : '复制 SCSS') : (en ? 'Copy CSS' : '复制 CSS')}</button>
      </>}
      {message && <p role="status">{message}</p>}
    </section>
  </div>
}
