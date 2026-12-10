import { useState } from 'react'
import { exportDesignCode } from './automation/export'
import { generateDevCode, type DevCodePlatform, type DevCodeUnit } from './dev-codegen'
import { devStatusApplies, devStatusLocked, setDevStatus } from './dev-status'
import type { Editor } from './engine'
import type { DesignDocument } from './model'

const LANG_LABELS: Record<DevCodePlatform, string> = {
  css: 'CSS',
  scss: 'SCSS',
  tailwind: 'Tailwind CSS',
  swiftui: 'iOS (SwiftUI)',
  compose: 'Android (Compose)',
}

export function DevInspector({ editor, document, page, selection, locale }: {
  editor: Editor; document: DesignDocument; page: string; selection: string[]; locale: string
}) {
  const [code, setCode] = useState('')
  const [message, setMessage] = useState('')
  const [language, setLanguage] = useState<DevCodePlatform>('css')
  const [unit, setUnit] = useState<DevCodeUnit>('px')
  const [unitScale, setUnitScale] = useState<number>(1)
  const en = locale === 'en'
  const formatNumber = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 3 })
  const layers = selection.flatMap(id => document.nodes[id] ?? [])
  const handoff = layers.filter(devStatusApplies)
  const marked = handoff.length > 0 && handoff.every(layer => layer.devStatus === 'ready' || layer.devStatus === 'completed')
  const allCompleted = handoff.length > 0 && handoff.every(layer => layer.devStatus === 'completed')
  const locked = handoff.some(layer => devStatusLocked(document, layer.id))
  if (!layers.length) return <div className="dev-inspector">
    <p>{en ? 'Select a layer to inspect its properties.' : '选择图层以检查属性。'}</p>
  </div>
  const langTitle = LANG_LABELS[language]
  return <div className="dev-inspector">
    {handoff.length > 0 && <section aria-label={en ? 'Ready for dev' : '待开发'}>
      <h3>{en ? 'Ready for dev' : '待开发'}</h3>
      <label className="dev-status-toggle">
        <input type="checkbox" role="switch" data-testid="dev-status-toggle"
          aria-label={en ? 'Toggle ready for dev status' : '切换待开发状态'}
          checked={marked} disabled={locked}
          onChange={() => { setDevStatus(editor, handoff.map(layer => layer.id), marked ? null : 'ready') }} />
        <span>{marked
          ? (allCompleted
            ? (en ? 'Completed' : '已完成')
            : (en ? 'Ready for dev' : '待开发'))
          : (en ? 'Mark as ready for dev' : '标为待开发')}</span>
      </label>
      <div className="dev-status-actions">
        <button
          type="button"
          data-testid="dev-status-completed"
          disabled={locked}
          aria-pressed={allCompleted}
          onClick={() => {
            setDevStatus(editor, handoff.map(layer => layer.id), allCompleted ? 'ready' : 'completed')
          }}
        >
          {allCompleted ? (en ? 'Mark ready' : '恢复待开发') : (en ? 'Mark completed' : '标为已完成')}
        </button>
      </div>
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
            const syntax = document.designSystem?.variables[variableId]?.codeSyntax
            if (!syntax) return []
            const rows: [string, string][] = []
            if (syntax.WEB) rows.push([en ? `${path} web code` : `${path} Web 代码名`, syntax.WEB])
            if (syntax.iOS) rows.push([en ? `${path} iOS code` : `${path} iOS 代码名`, syntax.iOS])
            if (syntax.ANDROID) rows.push([en ? `${path} Android code` : `${path} Android 代码名`, syntax.ANDROID])
            return rows
          }),
        ].map(([label, value], index) => <div key={`${label}:${index}`}><dt>{label}</dt>
          <dd>{typeof value === 'number' ? formatNumber(value) : value}</dd></div>)}
      </dl>
    </section>)}
    <section aria-label={langTitle}>
      <h3>{langTitle}</h3>
      <div className="dev-codegen-controls">
        <select
          data-testid="dev-code-lang"
          aria-label={en ? 'Code language' : '代码语言'}
          value={language}
          onChange={(e) => {
            const nextLang = e.target.value as DevCodePlatform
            setLanguage(nextLang)
            if (nextLang === 'swiftui') setUnit('pt')
            else if (nextLang === 'compose') setUnit('dp')
            else if (unit === 'pt' || unit === 'dp') setUnit('px')
          }}
        >
          <option value="css">CSS</option>
          <option value="scss">SCSS</option>
          <option value="tailwind">Tailwind CSS</option>
          <option value="swiftui">iOS (SwiftUI)</option>
          <option value="compose">Android (Compose)</option>
        </select>
        <select
          data-testid="dev-code-unit"
          aria-label={en ? 'Unit' : '单位'}
          value={unit}
          onChange={(e) => setUnit(e.target.value as DevCodeUnit)}
        >
          <option value="px">px</option>
          <option value="rem">rem</option>
          <option value="pt">pt</option>
          <option value="dp">dp</option>
        </select>
        <select
          data-testid="dev-code-scale"
          aria-label={en ? 'Unit scale' : '缩放倍率'}
          value={String(unitScale)}
          onChange={(e) => setUnitScale(Number(e.target.value))}
        >
          <option value="1">1x</option>
          <option value="2">2x</option>
          <option value="3">3x</option>
        </select>
      </div>
      <button type="button" data-testid="dev-generate-code" onClick={() => {
        try {
          const generated = language === 'css' && unit === 'px' && unitScale === 1
            ? exportDesignCode(document, { pageId: page, nodeIds: selection }).css
            : generateDevCode(document, { pageId: page, nodeIds: selection, platform: language, unit, unitScale })
          setCode(generated)
          setMessage('')
        } catch (error) {
          setCode('')
          setMessage(error instanceof Error ? error.message : String(error))
        }
      }}>{en ? `Generate ${langTitle}` : `生成 ${langTitle}`}</button>
      {code && <>
        <pre data-testid="dev-generated-code" aria-label={en ? `Generated ${langTitle}` : `生成的 ${langTitle}`}>{code}</pre>
        <button type="button" onClick={async () => {
          try {
            await navigator.clipboard.writeText(code)
            setMessage(en ? `${langTitle} copied` : `已复制 ${langTitle}`)
          } catch {
            setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板')
          }
        }}>{en ? `Copy ${langTitle}` : `复制 ${langTitle}`}</button>
      </>}
      {message && <p role="status">{message}</p>}
    </section>
  </div>
}
