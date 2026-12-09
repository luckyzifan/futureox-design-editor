import { useEffect, useState } from 'react'
import { frameRateHudEnabled, latestFrameHudSample, subscribeFrameHud } from './kernel/frame-hud'
import { useProfessionalDialogText } from './professional-dialog-messages'

/** Small opt-in frame-cadence HUD. Default off: it renders nothing unless the
 * existing host render-diagnostics switch is on (the same switch that owns
 * FrameMeasurements), so a closed HUD polls nothing and never updates React.
 * Only three bounded software-observed numbers are shown; values are rAF
 * cadence observations, not the display's physical refresh rate or photon
 * latency, and no document/node identifier is ever displayed. */
export function FrameRateHud() {
  const { locale } = useProfessionalDialogText()
  const enabled = frameRateHudEnabled()
  const [sample, setSample] = useState(latestFrameHudSample)
  useEffect(() => {
    if (!enabled) return
    setSample(latestFrameHudSample())
    return subscribeFrameHud(() => setSample(latestFrameHudSample()))
  }, [enabled])
  if (!enabled) return null
  const value = (number: number | undefined, digits: number) =>
    number === undefined ? '—' : number.toFixed(digits)
  const title = locale === 'en'
    ? 'Software rAF cadence while render diagnostics are on; not physical display refresh or photon latency.'
    : '渲染诊断开启时的软件 rAF 节奏；不是屏幕物理刷新率或光子延迟。'
  return <aside aria-label={locale === 'en' ? 'Frame cadence' : '帧节奏'} data-frame-hud="1" title={title}
    style={{ position: 'fixed', zIndex: 1100, right: 12, bottom: 12, background: '#171d29d9', color: '#eef2f9',
      padding: '6px 10px', borderRadius: 8, font: '12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
      pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}>
    <span>{locale === 'en' ? 'UI' : '界面'} {value(sample?.uiFps, 0)} fps</span>
    <span> · {locale === 'en' ? 'interval P95' : '帧间距 P95'} {value(sample?.uiIntervalP95Ms, 1)} ms</span>
    <span> · {locale === 'en' ? 'input→present P95' : '输入→呈现 P95'} {value(sample?.inputPresentP95Ms, 1)} ms</span>
  </aside>
}