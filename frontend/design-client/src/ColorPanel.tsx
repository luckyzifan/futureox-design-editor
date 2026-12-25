import { AppSelect } from './AppSelect'
import { DraftInput } from './DraftInput'
import { NumberField } from './fields'
import { useFigmaDevMode } from './figma-dev-mode'
import { useInterfacePreferences } from './interface-preference'
import { fillHeading, useProfessionalDialogText } from './professional-dialog-messages'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { modalKeyDown } from './modal-keyboard'
import type { Editor } from './engine'
import type { Paint } from './model'
import { clearBindingOverride } from './components'
import { commitExportEdits, type ExportOwner, type ExportRequest } from './export-ownership'
import {
  colorSpaceName,
  colorSpaces,
  defaultColorSettings,
  validColor,
  withDocumentSpace,
  type ColorOutput,
  type ColorSpace,
} from './color'
import { rewriteDocumentColorsForSpace, type PickerSpace } from './color-field'
import { FontManagementPanel } from './FontManagementPanel'
import { DocumentGeneralSettings, SketchDocumentLibraries } from './SketchDocumentSettingsPanels'
export type DocumentSettingsTab = 'general' | 'color' | 'fonts' | 'libraries'
const GRADIENT_PAINT_KINDS = new Set<Paint['kind']>(['linear', 'radial', 'angular', 'diamond'])
function isGradientPaint(fill: Paint | undefined): boolean {
  return !!fill && GRADIENT_PAINT_KINDS.has(fill.kind) && fill.stops.length > 0
}
export function ColorPanel({
  editor,
  onClose,
  exports,
  initialTab = 'color',
}: {
  editor: Editor
  onClose: () => void
  exports: ExportOwner
  /** Sketch's Document Settings opens on Fonts; the Color menu opens on Color. */
  initialTab?: DocumentSettingsTab
}) {
  const { tr, locale } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const en = locale === 'en'
  const [tab, setTab] = useState<DocumentSettingsTab>(initialTab)
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot),
    settings = s.doc.colorManagement
  const readOnly = editor.readOnly || (uiMode === 'figma' && devMode)
  const readOnlyNotice = tr(editor.readOnlyMessage || '当前文档为只读，无法修改文档设置。')
  const selected = s.selection.length === 1 ? s.doc.nodes[s.selection[0]] : undefined
  const paint = selected?.fills[0]
  const gradientFill = isGradientPaint(paint)
  const editableColorFill = !!paint && (paint.kind === 'solid' || gradientFill)
  const extendedColorValue = paint ? (gradientFill ? paint.stops[0].color : paint.color) : ''
  const boundPath = selected && editableColorFill
    ? gradientFill
      ? (selected.bindings?.['fills.0.stops.0.color']
          ? 'fills.0.stops.0.color'
          : selected.bindings?.['fills.0.color'] ? 'fills.0.color' : undefined)
      : (selected.bindings?.['fills.0.color'] ? 'fills.0.color' : undefined)
    : undefined
  const boundVariableId = boundPath ? selected?.bindings?.[boundPath] : undefined
  const boundVariableName = boundVariableId
    ? s.doc.designSystem?.variables?.[boundVariableId]?.name || boundVariableId
    : undefined
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [sdrToneMap, setSdrToneMap] = useState<'clip' | 'reinhard'>('clip')
  const [exportDepth, setExportDepth] = useState<'8' | '16'>('16')
  const [pendingSpace, setPendingSpace] = useState<ColorSpace | null>(null)
  const dialog = useRef<HTMLElement>(null)
  const spaceSelect = useRef<HTMLButtonElement>(null)
  const extendedColorReset = useRef<(() => void) | null>(null)
  const exportRequest = useRef<ExportRequest | null>(null)
  useEffect(() => {
    setError('')
  }, [selected?.id, boundVariableId])
  useEffect(() => {
    if (readOnly) setPendingSpace(null)
  }, [readOnly])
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
  }, [Boolean(settings), busy, pendingSpace])
  const change = (
    key: 'referenceWhiteNits' | 'peakLuminanceNits',
    value: number,
  ) => {
    try {
      const result = editor.change('修改色彩管理', (d) => {
        d.colorManagement = { ...(d.colorManagement || defaultColorSettings()), [key]: value }
        d.schemaVersion = Math.max(d.schemaVersion, 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
      })
      if (result.status === 'rejected') { setError(result.message); return }
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }
  const canConvert = (next: ColorSpace) => {
    const current = settings?.documentSpace
    return !!current && current !== next && (current === 'srgb' || current === 'display-p3') && (next === 'srgb' || next === 'display-p3')
  }
  const applySpace = (next: ColorSpace, mode: 'assign' | 'convert') => {
    try {
      const result = editor.change(mode === 'convert' ? '转换文档色彩空间' : '指定文档色彩空间', (d) => {
        const current = (d.colorManagement || defaultColorSettings()).documentSpace
        if ((current === 'srgb' || current === 'display-p3') && (next === 'srgb' || next === 'display-p3')) {
          rewriteDocumentColorsForSpace(d, current as PickerSpace, next, mode === 'convert' ? 'convert' : 'assign')
        }
        d.colorManagement = withDocumentSpace(d.colorManagement, next)
        d.schemaVersion = Math.max(d.schemaVersion, 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
      })
      if (result.status === 'rejected') { setError(result.message); return }
      setPendingSpace(null)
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
  async function outputEight() {
    let request: ExportRequest | null = null
    try {
      if (!commitExportEdits(editor)) return
      request = exports.begin(editor, 'color:8-bit')
      if (!request) return
      exportRequest.current = request
      setBusy(true)
      const { exportImage } = await import('./export')
      if (!request.isCurrent()) return
      const out: ColorOutput = {
        space: settings?.compositingSpace === 'display-p3' ? 'display-p3' : 'srgb',
        toneMap: sdrToneMap,
        bitDepth: 8,
      }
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
        aria-label={tr('文档设置')}
        tabIndex={-1}
        className="remote-modal dialog-structured color-modal"
        onKeyDown={(e) => modalKeyDown(e, () => {
          if (tab === 'color' && pendingSpace) {
            setPendingSpace(null)
            spaceSelect.current?.focus({ preventScroll: true })
            return
          }
          closePanel()
        })}
      >
        <div className="dialog-header">
          <div className="dialog-header-title">
            <h2>{tr('文档设置')}</h2>
            <div className="dialog-tabs" role="tablist" aria-label={tr('文档设置')}>
              <button type="button" role="tab" id="document-settings-general-tab"
                aria-selected={tab === 'general'} aria-controls="document-settings-general-panel"
                className={tab === 'general' ? 'active' : undefined} onClick={() => { setPendingSpace(null); setTab('general') }}>
                {en ? 'General' : '通用'}
              </button>
              <button type="button" role="tab" id="document-settings-color-tab"
                aria-selected={tab === 'color'} aria-controls="document-settings-color-panel"
                className={tab === 'color' ? 'active' : undefined} onClick={() => { setPendingSpace(null); setTab('color') }}>
                {tr('色彩与 HDR')}
              </button>
              <button type="button" role="tab" id="document-settings-fonts-tab"
                aria-selected={tab === 'fonts'} aria-controls="document-settings-fonts-panel"
                className={tab === 'fonts' ? 'active' : undefined} onClick={() => { setPendingSpace(null); setTab('fonts') }}>
                {tr('字体')}
              </button>
              <button type="button" role="tab" id="document-settings-libraries-tab"
                aria-selected={tab === 'libraries'} aria-controls="document-settings-libraries-panel"
                className={tab === 'libraries' ? 'active' : undefined} onClick={() => { setPendingSpace(null); setTab('libraries') }}>
                {tr('组件库')}
              </button>
            </div>
          </div>
          <button type="button" className="dialog-close-btn" aria-label={tr('关闭文档设置')} onClick={closePanel}>
            ×
          </button>
        </div>
        <div className="dialog-body">
          {readOnly && (
            <p role="status" className="dialog-status-note" data-testid="color-panel-readonly-notice">
              {readOnlyNotice}
            </p>
          )}
          {tab === 'general' ? (
            <div role="tabpanel" id="document-settings-general-panel" aria-labelledby="document-settings-general-tab">
              <DocumentGeneralSettings editor={editor} />
            </div>
          ) : tab === 'libraries' ? (
            <div role="tabpanel" id="document-settings-libraries-panel" aria-labelledby="document-settings-libraries-tab">
              <SketchDocumentLibraries editor={editor} />
            </div>
          ) : tab === 'fonts' ? (
            <div role="tabpanel" id="document-settings-fonts-panel" aria-labelledby="document-settings-fonts-tab">
              {/* No ids prop: follow the live editor selection so Apply to
                  selected text counts the selected text layers (#4727). */}
              <FontManagementPanel editor={editor} />
            </div>
          ) : !settings ? (
            <div className="dialog-card">
              <p className="dialog-status-note">
                {tr('启用后使用线性光混合与渐变，并保留广色域及 HDR 高光。现有重叠、渐变的外观可能改变，可通过撤销恢复。')}
              </p>
              <div className="dialog-footer-end">
                <button
                  type="button"
                  className="dialog-btn primary"
                  disabled={readOnly || busy || s.busy || editor.interactionActive}
                  onClick={() => {
                    try {
                      const result = editor.change('启用色彩管理', (d) => {
                        d.schemaVersion = Math.max(d.schemaVersion, 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
                        d.rasterProfile = 'figma'
                        d.colorManagement = defaultColorSettings()
                      })
                      if (result.status === 'rejected') {
                        setError(result.message || '无法启用广色域 / HDR')
                        return
                      }
                      setError('')
                    } catch (e) {
                      setError(String(e))
                    }
                  }}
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
                    <AppSelect
                      triggerRef={spaceSelect}
                      ariaLabel={tr('默认颜色空间')}
                      disabled={readOnly || busy || s.busy || editor.interactionActive}
                      value={pendingSpace ?? settings.documentSpace}
                      options={colorSpaces.map((space) => ({ value: space, label: colorSpaceName(space) }))}
                      onChange={(nextValue) => {
                        if (readOnly) return
                        const next = nextValue as ColorSpace
                        if (!colorSpaces.includes(next)) return
                        setPendingSpace(next === settings.documentSpace ? null : next)
                      }}
                    />
                  </label>
                </div>
                {pendingSpace && <div className="color-space-choice" role="group" aria-label={tr('更改文档色彩空间')}>
                  <p>{tr('指定保留颜色数值，外观可能改变。转换会把未标记的 Hex 换算到新的色彩空间，以尽量保持外观。')}</p>
                  <p>{colorSpaceName(settings.documentSpace)} → {colorSpaceName(pendingSpace)}</p>
                  {!canConvert(pendingSpace) && <p>{tr('转换仅支持 sRGB 与 Display P3。')}</p>}
                  <div className="dialog-footer-end">
                    <button type="button" className="dialog-btn" onClick={() => setPendingSpace(null)}>{tr('取消')}</button>
                    <button type="button" className="dialog-btn" disabled={readOnly || !canConvert(pendingSpace)} onClick={() => applySpace(pendingSpace, 'convert')}>{tr('转换')}</button>
                    <button type="button" className="dialog-btn primary" disabled={readOnly} onClick={() => applySpace(pendingSpace, 'assign')}>{tr('指定')}</button>
                  </div>
                </div>}
                <div className="dialog-grid-2">
                  <NumberField
                    label={tr('参考白 nits')}
                    historyLabel="参考白 nits"
                    disabled={readOnly || busy || s.busy}
                    value={settings.referenceWhiteNits}
                    min={1}
                    max={Math.min(1000, settings.peakLuminanceNits)}
                    onChange={(v) => change('referenceWhiteNits', v)}
                  />
                  <NumberField
                    label={tr('峰值亮度 nits')}
                    historyLabel="峰值亮度 nits"
                    disabled={readOnly || busy || s.busy}
                    value={settings.peakLuminanceNits}
                    min={Math.max(2, settings.referenceWhiteNits)}
                    max={10000}
                    onChange={(v) => change('peakLuminanceNits', v)}
                  />
                </div>
              </div>
              <div className="dialog-card">
                {paint && selected ? (
                  editableColorFill ? (
                    <>
                      <strong className="dialog-card-title">{fillHeading(selected.name, locale)}</strong>
                      {gradientFill && (
                        <p className="dialog-status-note">{tr('当前为渐变填充，此处编辑首个色标颜色。')}</p>
                      )}
                      {boundVariableName && boundPath && (
                        <div className="dialog-row" data-testid="color-panel-bound-variable">
                          <p className="dialog-status-note">
                            {tr(`当前填充已绑定颜色变量「${boundVariableName}」，请先解除绑定后再编辑扩展颜色。`)}
                          </p>
                          <button
                            type="button"
                            className="dialog-btn"
                            disabled={readOnly || busy || s.busy}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              const result = editor.change('解绑颜色变量', (doc) => {
                                const target = doc.nodes[selected.id]
                                if (!target?.bindings?.[boundPath]) return
                                delete target.bindings[boundPath]
                                if (!Object.keys(target.bindings).length) delete target.bindings
                                clearBindingOverride(doc, selected.id, boundPath)
                              })
                              if (result.status === 'rejected') { setError(result.message); return }
                              setError('')
                              extendedColorReset.current?.()
                            }}
                          >
                            {tr('解除绑定')}
                          </button>
                        </div>
                      )}
                      <DraftInput
                        aria-label={tr('扩展颜色')}
                        disabled={readOnly || busy || s.busy}
                        value={extendedColorValue}
                        editor={editor}
                        resetRef={extendedColorReset}
                        validate={(value) => validColor(value, true)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') setError('')
                        }}
                        onCommit={(value) => {
                          if (readOnly || editor.readOnly) {
                            setError(editor.readOnlyMessage || '当前文档为只读，无法修改文档设置。')
                            return
                          }
                          if (boundVariableName) {
                            setError(`当前填充已绑定颜色变量「${boundVariableName}」，请先解除绑定后再编辑扩展颜色。`)
                            return
                          }
                          editor.lastChangeOutcome = 'idle'
                          editor.update([selected.id], (n) => {
                            const fill = n.fills[0]
                            if (!fill) return
                            fill.color = value
                            if (isGradientPaint(fill)) {
                              fill.stops[0] = { ...fill.stops[0], color: value }
                            }
                            if (n.styleRefs?.fills) {
                              delete n.styleRefs.fills
                              if (!Object.keys(n.styleRefs).length) delete n.styleRefs
                            }
                          }, '修改扩展颜色')
                          if ((editor.lastChangeOutcome as Editor['lastChangeOutcome']) === 'rejected') {
                            setError(editor.readOnlyMessage || '当前文档为只读，无法修改文档设置。')
                            return
                          }
                          setError('')
                        }}
                      />
                    </>
                  ) : (
                    <>
                      <strong className="dialog-card-title">{fillHeading(selected.name, locale)}</strong>
                      <p className="dialog-status-note">{tr('当前首个填充不支持扩展颜色编辑。')}</p>
                    </>
                  )
                ) : (
                  <p className="dialog-status-note">{tr('选择一个带填充的图层可编辑扩展颜色。')}</p>
                )}
              </div>
              <div className="dialog-card">
                <strong className="dialog-card-title">{tr(exportDepth === '8' ? '导出 8 位 PNG' : '导出 16 位 PNG')}</strong>
                <div className="dialog-row">
                  <label>
                    {tr('导出色深')}{' '}
                    <AppSelect
                      ariaLabel={tr('导出色深')}
                      value={exportDepth}
                      options={[
                        { value: '8', label: '8-bit' },
                        { value: '16', label: '16-bit' },
                      ]}
                      onChange={next => setExportDepth(next === '8' ? '8' : '16')}
                    />
                  </label>
                  <label>
                    {tr('SDR 高光映射')}{' '}
                    <AppSelect
                      ariaLabel={tr('SDR 高光映射')}
                      value={sdrToneMap}
                      options={[
                        { value: 'clip', label: tr('裁剪到目标范围') },
                        { value: 'reinhard', label: tr('Reinhard 亮度压缩') },
                      ]}
                      onChange={next => setSdrToneMap(next as 'clip' | 'reinhard')}
                    />
                  </label>
                </div>
                <div className="dialog-pill-group">
                  {exportDepth === '8' ? (
                    <button type="button" className="dialog-btn" disabled={busy} onClick={() => void outputEight()}>{tr('导出 8 位 PNG')}</button>
                  ) : (
                    (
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
                        {colorSpaceName(space)}
                      </button>
                    ))
                  )}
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
