import { useEffect, useState } from 'react'
import { frameRateHudEnabled, latestFrameHudSample, MAX_FRAME_HUD_INTERVAL_MS, subscribeFrameHud } from './kernel/frame-hud'
import { useProfessionalDialogText } from './professional-dialog-messages'

/** Small opt-in frame-cadence HUD. Default off: it renders nothing unless the
 * existing host render-diagnostics switch is on (the same switch that owns
 * FrameMeasurements), so a closed HUD polls nothing and never updates React.
 * Only three bounded software-observed numbers are shown; values are rAF
 * cadence observations, not the display's physical refresh rate or photon
 * latency, and no document/node identifier is ever displayed. */
export function FrameRateHud() {
  return frameRateHudEnabled() ? <FrameRateReadout /> : null
}

function FrameRateReadout() {
  const { locale } = useProfessionalDialogText()
  const [sample, setSample] = useState(latestFrameHudSample)
  useEffect(() => {
    setSample(latestFrameHudSample())
    return subscribeFrameHud(() => setSample(latestFrameHudSample()))
  }, [])
  const upperBound = (ms: number | undefined) => {
    if (ms === undefined) return '—'
    if (ms === MAX_FRAME_HUD_INTERVAL_MS) return locale === 'en' ? '120 s (cap)' : '120 s（上限）'
    return `≤${ms.toFixed(2)} ms`
  }
  const canvasLabel = { en: 'input→canvas P95', 'zh-CN': '输入→画布 P95' }
  const title = locale === 'en'
    ? 'Software rAF, worker submission and accepted canvas handoff. Physical scanout is not measured. P95 values are bucket upper bounds, capped at 120 s. — means no sample.'
    : '软件 rAF 回调、工作线程提交及画布接收时间，未测量物理屏幕扫描。P95 为分桶上界，封顶 120 秒；— 表示无样本。'
  return <aside aria-label={locale === 'en' ? 'Frame cadence' : '帧节奏'} data-frame-hud="1" title={title}
    style={{ position: 'fixed', zIndex: 1100, right: 12, bottom: 12, background: '#171d29d9', color: '#eef2f9',
      padding: '6px 10px', borderRadius: 8, font: '12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
      pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}>
    <span>{locale === 'en' ? 'UI rAF' : '界面 rAF'} {sample?.uiRafHz === undefined ? '—' : `${sample.uiRafHz.toFixed(0)} Hz`}</span>
    <span> · {locale === 'en' ? 'rAF gap P95' : 'rAF 间隔 P95'} {upperBound(sample?.uiIntervalP95Ms)}</span>
    <span> · {locale === 'en' ? 'input→submit P95' : '输入→提交 P95'} {upperBound(sample?.inputToSubmitP95Ms)}</span>
    {sample?.inputToCanvasP95Ms !== undefined && <span> · {canvasLabel[locale]} {upperBound(sample.inputToCanvasP95Ms)}</span>}
  </aside>
}
