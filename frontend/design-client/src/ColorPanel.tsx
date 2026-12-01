import { DraftInput } from './DraftInput'
import { NumberField } from './fields'
import { fillHeading, useProfessionalDialogText } from './professional-dialog-messages'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { commitExportEdits, type ExportOwner, type ExportRequest } from './export-ownership'
import {
  colorSpaces,
  defaultColorSettings,
  validColor,
  type ColorOutput,
  type ColorSpace,
} from './color'
export function ColorPanel({
  editor,
  onClose,
  exports,
}: {
  editor: Editor
  onClose: () => void
  exports: ExportOwner
}) {
  const { tr, locale } = useProfessionalDialogText()
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot),
    settings = s.doc.colorManagement
  const selected = s.selection.length === 1 ? s.doc.nodes[s.selection[0]] : undefined
  const paint = selected?.fills[0]
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [sdrToneMap, setSdrToneMap] = useState<'clip' | 'reinhard'>('clip')
  const dialog = useRef<HTMLElement>(null)
  const exportRequest = useRef<ExportRequest | null>(null)
  useLayoutEffect(() => {
    const previous = document.activeElement
    dialog.current?.focus()
    return () => {
      if (exportRequest.current) exports.cancel(exportRequest.current)
      exportRequest.current = null
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [exports])
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.contains(document.activeElement)) {
      dialog.current.focus()
    }
  }, [Boolean(settings), busy])
  const change = (
    key: 'documentSpace' | 'referenceWhiteNits' | 'peakLuminanceNits',
    value: string | number,
  ) => {
    try {
      editor.change('修改色彩管理', (d) => {
        d.colorManagement = { ...(d.colorManagement || defaultColorSettings()), [key]: value }
        if (key === 'documentSpace' && value !== 'display-p3') delete d.colorManagement.compositingSpace
        d.schemaVersion = Math.max(d.schemaVersion, 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
      })
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }
  function closePanel() {
    if (exportRequest.current) exports.cancel(exportRequest.current)
    exportRequest.current = null
    onClose()
  }
  async function output(space: ColorSpace) {
    let request: ExportRequest | null = null
    try {
      if (!commitExportEdits(editor)) return
      request = exports.begin(editor, `color:${space}:${sdrToneMap}`)
      if (!request) return
      exportRequest.current = request
      setBusy(true)
      const out: ColorOutput = {
        space,
        toneMap: ['rec2100-pq', 'rec2100-hlg'].includes(space) ? 'none' : sdrToneMap,
      }
      const { exportImage } = await import('./export')
      if (!request.isCurrent()) return
      const asset = await exportImage(request.document, request.page, 'png', 1, out, request.signal)
      if (!exports.publish(request, asset)) return
      onClose()
    } catch (error) {
      if (!request || request.isCurrent()) setError(String(error))
    } finally {
      if (request) exports.finish(request)
      if (request && exportRequest.current === request) {
        exportRequest.current = null
        setBusy(false)
      }
    }
  }
  return (
    <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget && !busy) closePanel() }}>
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={tr('色彩与 HDR')}
        tabIndex={-1}
        className="remote-modal dialog-structured color-modal"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') closePanel()
          if (e.key === 'Tab') {
            const items = [
              ...(dialog.current?.querySelectorAll<HTMLElement>(
                'button:not(:disabled),input,select,a[href]',
              ) || []),
            ]
            const first = items[0],
              last = items.at(-1)
            if (
              e.shiftKey &&
              (document.activeElement === first || document.activeElement === dialog.current)
            ) {
              e.preventDefault()
              last?.focus()
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault()
              first?.focus()
            }
          }
        }}
      >
        <div className="dialog-header">
          <div className="dialog-header-title">
            <h2>{tr('色彩与 HDR')}</h2>
          </div>
          <button type="button" className="dialog-close-btn" aria-label={tr('关闭色彩面板')} onClick={closePanel}>
            ×
          </button>
        </div>
        <div className="dialog-body">
          {!settings ? (
            <div className="dialog-card">
              <p className="dialog-status-note">
                {tr('启用后使用线性光混合与渐变，并保留广色域及 HDR 高光。现有重叠、渐变的外观可能改变，可通过撤销恢复。')}
              </p>
              <div className="dialog-footer-end">
                <button
                  type="button"
                  className="dialog-btn primary"
                  onClick={() =>
                    editor.change('启用色彩管理', (d) => {
                      d.schemaVersion = Math.max(d.schemaVersion, 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
                      d.rasterProfile = 'figma'
                      d.colorManagement = defaultColorSettings()
                    })
                  }
                >
                  {tr('启用广色域 / HDR')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="dialog-card">
                <strong className="dialog-card-title">{tr('文档色彩空间')}</strong>
                <div className="dialog-row">
                  <label>
                    {tr('默认颜色空间')}{' '}
                    <select
                      aria-label={tr('默认颜色空间')}
                      value={settings.documentSpace}
                      onChange={(e) => change('documentSpace', e.target.value)}
                    >
                      {colorSpaces.map((space) => (
                        <option key={space}>{space}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="dialog-grid-2">
                  <NumberField
                    label={tr('参考白 nits')}
                    historyLabel="参考白 nits"
                    value={settings.referenceWhiteNits}
                    min={1}
                    max={Math.min(1000, settings.peakLuminanceNits)}
                    onChange={(v) => change('referenceWhiteNits', v)}
                  />
                  <NumberField
                    label={tr('峰值亮度 nits')}
                    historyLabel="峰值亮度 nits"
                    value={settings.peakLuminanceNits}
                    min={Math.max(2, settings.referenceWhiteNits)}
                    max={10000}
                    onChange={(v) => change('peakLuminanceNits', v)}
                  />
                </div>
              </div>
              <div className="dialog-card">
                {paint && selected ? (
                  <>
                    <strong className="dialog-card-title">{fillHeading(selected.name, locale)}</strong>
                    <DraftInput aria-label={tr('扩展颜色')} value={paint.color} editor={editor}
                      validate={(value) => validColor(value, true)}
                      onCommit={(value) => editor.update([selected.id], (n) => { n.fills[0].color = value }, '修改扩展颜色')} />
                  </>
                ) : (
                  <p className="dialog-status-note">{tr('选择一个带填充的图层可编辑扩展颜色。')}</p>
                )}
              </div>
              <div className="dialog-card">
                <strong className="dialog-card-title">{tr('导出 16 位 PNG')}</strong>
                <div className="dialog-row">
                  <label>
                    {tr('SDR 高光映射')}{' '}
                    <select
                      aria-label={tr('SDR 高光映射')}
                      value={sdrToneMap}
                      onChange={(e) => setSdrToneMap(e.target.value as 'clip' | 'reinhard')}
                    >
                      <option value="clip">{tr('裁剪到目标范围')}</option>
                      <option value="reinhard">{tr('Reinhard 亮度压缩')}</option>
                    </select>
                  </label>
                </div>
                <div className="dialog-pill-group">
                  {(
                    [
                      'srgb',
                      'display-p3',
                      'a98-rgb',
                      'prophoto-rgb',
                      'rec2100-pq',
                      'rec2100-hlg',
                    ] as ColorSpace[]
                  ).map((space) => (
                    <button
                      type="button"
                      className="dialog-btn"
                      key={space}
                      disabled={busy}
                      onClick={() => void output(space)}
                    >
                      {space}
                    </button>
                  ))}
                </div>
              </div>
              <details className="dialog-details">
                <summary>{tr('色彩与 HDR 说明')}</summary>
                <div className="dialog-details-body">
                  <p>{tr('Hex 颜色按默认空间解释；带 color() 标记的颜色保持自身空间。')}</p>
                  {paint && selected && (
                    <p>
                      {tr('例如 color(display-p3 1 0 0)，或 color(srgb-linear 4 1 0 / 0.8)。线性值 1 表示参考白，4 表示四倍参考白。')}
                    </p>
                  )}
                  <p>
                    {tr('HDR 显示取决于浏览器与屏幕能力；不支持时保留浮点内容并显示 SDR 预览。PQ / HLG 文件包含 BT.2020 与传递函数标记。')}
                  </p>
                </div>
              </details>
            </>
          )}
          {error && <p role="alert">{tr(error)}</p>}
        </div>
      </section>
    </div>
  )
}
