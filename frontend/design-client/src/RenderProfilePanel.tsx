import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import { editableOwnsKeyboard, modalKeyDown, modalOwnsKeyboard } from './modal-keyboard'
import { interfacePreference } from './interface-preference'
import { profileBars, renderProfile, type RenderProfileSample } from './kernel/render-profile'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { shortcutPlatform } from './shortcut-profiles'
import { desktopBridge } from './desktop'

const isSketchMode = () => interfacePreference.getSnapshot().uiMode === 'sketch'

type ProfileShortcut = { code: string; key: string; alt: boolean; display: string }
/** Windows reserves Ctrl+Shift+P for Figma pixel preview. Both Windows layouts use Ctrl+Alt+Shift+B.
 * Sketch on Windows/Linux uses a chord outside its layout shortcuts (Mod+Shift+P
 * rounds to pixel; Mod+Alt+Shift+P opens layout settings; Mod+Alt+Shift+F
 * switches to the Figma layout). */
export function renderProfileShortcut(): ProfileShortcut {
  const platform = shortcutPlatform()
  if (platform === 'windows' || isSketchMode()) {
    return platform === 'mac'
      ? { code: 'KeyP', key: 'p', alt: true, display: '⌥⇧⌘P' }
      : { code: 'KeyB', key: 'b', alt: true, display: 'Ctrl+Alt+Shift+B' }
  }
  return platform === 'mac'
    ? { code: 'KeyP', key: 'p', alt: false, display: '⇧⌘P' }
    : { code: 'KeyP', key: 'p', alt: false, display: 'Ctrl+Shift+P' }
}

const actionButtonStyle: React.CSSProperties = {
  background: '#253047',
  color: '#eef2f9',
  border: '1px solid #3c4a66',
  borderRadius: 6,
  padding: '4px 10px',
  fontSize: 12,
  cursor: 'pointer',
}

/** Diagnostic UI only: closed = no recording, no polling, no React updates. */
export function RenderProfilePanel() {
  const { locale, tr } = useProfessionalDialogText()
  const [open, setOpen] = useState(false)
  const [samples, setSamples] = useState<RenderProfileSample[]>([])
  const [paused, setPaused] = useState(false)
  const [selection, setSelection] = useState<number | null>(null)
  const [exportFailed, setExportFailed] = useState(false)
  const exporting = useRef<symbol | null>(null)
  const panelRef = useRef<HTMLElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat || e.getModifierState?.('AltGraph')) return
      if (open && e.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        return
      }
      const platform = shortcutPlatform()
      const shortcut = renderProfileShortcut()
      // Preserve the historical either-modifier acceptance on non-mac hosts
      // (synthetic and remapped keyboards), while rejecting both together.
      const primary = platform === 'mac'
        ? e.metaKey && !e.ctrlKey
        : (e.metaKey || e.ctrlKey) && !(e.metaKey && e.ctrlKey)
      const matchesKey = e.code ? e.code === shortcut.code : e.key.toLowerCase() === shortcut.key
      const insideSelf = e.target instanceof Node && !!panelRef.current?.contains(e.target)
      if (editableOwnsKeyboard(e.target) || !primary || !e.shiftKey || e.altKey !== shortcut.alt || !matchesKey ||
          (!insideSelf && modalOwnsKeyboard(e.target))) return
      e.preventDefault(); setOpen(v => !v)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    openerRef.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
    ;(closeButtonRef.current ?? panelRef.current)?.focus({ preventScroll: true })
    return () => {
      const opener = openerRef.current
      openerRef.current = null
      if (opener?.isConnected && opener !== document.body && !opener.closest('[inert]')) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    setExportFailed(false)
    renderProfile.start(); setPaused(false); setSelection(null); setSamples([])
    return () => { exporting.current = null; renderProfile.pause() }
  }, [open])
  useEffect(() => {
    if (!open || paused) return
    const timer = setInterval(() => setSamples(renderProfile.snapshot()), 500)
    return () => clearInterval(timer)
  }, [open, paused])
  if (!open) return null
  const selected = selection === null ? undefined : samples.find(s => s.id === selection)
  const sample = selected ?? samples.at(-1)
  const bars = sample ? profileBars(sample) : []
  const attributed = bars.reduce((sum, b) => sum + b.ms, 0)
  const extent = Math.max(attributed, sample?.total ?? 0, 0.001)
  const colors = ['#eebd64', '#f28f62', '#df7272', '#ad86c8']
  const saveTrace = async () => {
    const body = JSON.stringify({ schema: 2, units: 'ms', kind: 'stage-attribution',
      note: tr('阶段壁钟耗时；并行编译可与编码重叠，不等于 CPU 采样栈或屏幕光子延迟。'),
      samples: renderProfile.snapshot(), diagnostics: renderProfile.diagnostics() }, null, 2)
    const desktop = desktopBridge()
    if (desktop?.saveExportFile) {
      const result = await desktop.saveExportFile({ defaultName: 'render-profile.json', bytes: new TextEncoder().encode(body),
        filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (result.status !== 'ok' && result.status !== 'cancelled') throw Error('Export refused')
      return
    }
    const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }))
    const a = document.createElement('a'); a.href = url; a.download = 'render-profile.json'; a.click()
    // Give browsers and download managers time to start reading the Blob.
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
  const exportTrace = async () => {
    if (exporting.current) return
    const request = Symbol()
    exporting.current = request
    setExportFailed(false)
    try { await saveTrace() }
    catch { if (exporting.current === request) setExportFailed(true) }
    finally { if (exporting.current === request) exporting.current = null }
  }
  return createPortal(<aside
    ref={panelRef}
    className="render-profile-panel"
    role="dialog"
    tabIndex={-1}
    aria-label={tr('渲染性能火焰图')}
    onKeyDown={e => modalKeyDown(e, () => setOpen(false))}
    style={{position:'fixed',zIndex:1100,bottom:16,left:16,width:'min(760px, calc(100vw - 32px))',background:'var(--workspace-panel, #171d29)',color:'var(--workspace-text, #eef2f9)',border:'1px solid #33405a',padding:16,borderRadius:10,boxShadow:'0 6px 30px #0005',fontSize:12,colorScheme:'dark'}}
  >
    <div style={{display:'flex',gap:12,alignItems:'center',marginBottom:10}}>
      <strong style={{flex:1}}>{tr('渲染性能 · 阶段火焰图')}</strong>
      <button type="button" style={actionButtonStyle} onClick={() => { if (paused) { renderProfile.start(); setSelection(null); setPaused(false) } else { renderProfile.pause(); setPaused(true) } setSamples(renderProfile.snapshot()) }}>{tr(paused?'重新录制':'暂停')}</button>
      <button type="button" style={actionButtonStyle} onClick={() => void exportTrace()} disabled={!samples.length && !renderProfile.diagnostics().samples.length}>{tr('导出 JSON')}</button>
      <button type="button" ref={closeButtonRef} style={actionButtonStyle} aria-label={tr('关闭渲染性能火焰图')} onClick={() => setOpen(false)}>{tr('关闭')}</button>
    </div>
    {exportFailed && <p role="alert">{locale === 'en' ? 'Could not save the performance trace.' : '未能保存性能记录。'}</p>}
    <p>{renderProfileShortcut().display} · {tr('最多保留 512 次结果。横宽表示阶段耗时，子层包含在父层内；不是调用栈采样或时间轴。')}</p>
    <p>{tr('诊断日志记录缩放、DPR、请求与发布采样密度、缓存命中和错误分类；不记录文档内容、图片地址或原始错误文本。关闭面板即停止记录。')}</p>
    <AppSelect
      className="render-profile-sample-select"
      ariaLabel={tr('渲染样本')}
      value={selection !== null && selected ? String(selected.id) : ''}
      options={[
        { value: '', label: tr('跟随最新结果') },
        ...samples.map((s, i) => ({ value: String(s.id), label: `${i + 1} · ${tr(s.kind)} · ${s.total.toFixed(1)} ms` })),
      ]}
      onChange={next => setSelection(next === '' ? null : Number(next))}
      triggerStyle={{ width: '100%', marginBottom: 10, background: '#222b3d', color: '#eef2f9', border: '1px solid #3c4a66', borderRadius: 6, padding: '5px 8px', fontSize: 12 }}
      menuStyle={{ background: '#222b3d', color: '#eef2f9', borderColor: '#3c4a66' }}
    />
    {sample ? <>
      <div>{locale === 'en' ? 'This' : '本次'} {tr(sample.kind)}: {sample.total.toFixed(2)} ms · {sample.drawCalls ?? '—'} {locale === 'en' ? 'draws' : '次绘制'} · {sample.passPixels?.toLocaleString() ?? '—'} pass {locale === 'en' ? 'pixels' : '像素'}</div>
      {(sample.fieldUploadBytes!==undefined||sample.geometryUploadBytes!==undefined)&&<div>
        {tr('参数上传')} {sample.fieldUploadBytes===undefined?'—':`${(sample.fieldUploadBytes/1048576).toFixed(2)} MiB`} ·
        {tr('几何上传')} {sample.geometryUploadBytes===undefined?'—':`${(sample.geometryUploadBytes/1048576).toFixed(2)} MiB`}
      </div>}
      <div style={{display:'flex',height:32,marginTop:8}}>{bars.map((bar,i)=><div key={bar.name} title={`${tr(bar.name)}: ${bar.ms.toFixed(2)} ms`} style={{width:`${bar.ms/extent*100}%`,background:colors[i],color:'#17202b',overflow:'hidden',whiteSpace:'nowrap',padding:'7px 0',boxSizing:'border-box',borderRight:'1px solid #171d29'}}>{tr(bar.name)} {bar.ms.toFixed(1)}</div>)}</div>
      <div style={{display:'flex',height:30}}>{bars.map(bar=><div key={bar.name} style={{display:'flex',width:`${bar.ms/extent*100}%`}}>{bar.children?.map((child,i)=><div key={child.name} title={`${tr(child.name)}: ${child.ms.toFixed(2)} ms`} style={{width:`${bar.ms>0?child.ms/bar.ms*100:0}%`,background:colors[i],color:'#17202b',overflow:'hidden',whiteSpace:'nowrap',paddingTop:6,borderRight:'1px solid #171d29',boxSizing:'border-box'}}>{tr(child.name)} {child.ms.toFixed(1)}</div>)}</div>)}</div>
      <p>{attributed > sample.total + 1 ? tr('阶段有并行重叠或累计子任务，阶段总和不能当作响应延迟。') : tr(`其余排队、通信与准备：${Math.max(0,sample.total-attributed).toFixed(2)} ms。`)}</p>
    </> : <p>{tr('录制中。请缩放、平移或拖动对象。')}</p>}
  </aside>, document.body)
}
