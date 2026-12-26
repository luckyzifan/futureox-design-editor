import { useState } from 'react'
import { AppSelect } from './AppSelect'
import { timelineRatio, timelineTimeAt } from './animation'

// Quantize from the absolute timestamp, never by accumulating rounded frame lengths.
export function snapTimelineTime(ms: number, duration: number, increment: number) {
  const raw = Math.min(duration, Math.max(0, ms))
  const nearest = increment > 0 ? Math.round(raw / increment) * increment : raw
  return duration - raw < Math.abs(nearest - raw) ? duration : Math.min(duration, Math.round(nearest))
}

export function useTimelineGrid(design: boolean, duration: number, fps: number, locale: 'en' | 'zh-CN') {
  const [frames, setFrames] = useState(false)
  const [spacing, setSpacing] = useState(0)
  const text = {
    en: { units: 'Time units', milliseconds: 'Milliseconds', frames: 'Frames', grid: 'Timeline grid', off: 'Grid off', prefix: 'Grid ', collapse: 'Collapse all', expand: 'Expand all' },
    'zh-CN': { units: '时间单位', milliseconds: '毫秒', frames: '帧', grid: '时间轴网格', off: '关闭网格', prefix: '网格 ', collapse: '全部折叠', expand: '全部展开' },
  }[locale]
  const frame = Number.isFinite(fps) && fps > 0 ? 1000 / fps : 0
  const increment = frames ? spacing * frame : spacing
  const label = (ms: number) => frames && frame > 0 ? Math.round(ms / frame) + 'f' : Math.round(ms) + 'ms'
  const timeAt = (x: number, width: number) => design
    ? snapTimelineTime(timelineRatio(x, width) * duration, duration, increment)
    : timelineTimeAt(x, width, duration)
  const style = design && increment > 0 && duration > 0 && Number.isFinite(duration) ? {
    backgroundImage: 'linear-gradient(to right, color-mix(in srgb, var(--workspace-accent) 22%, transparent) 1px, transparent 1px)',
    backgroundSize: `${100 * increment / duration}% 100%`,
  } : undefined
  const controls = design && <div className="motion-grid-controls">
    <AppSelect ariaLabel={text.units} triggerTestId="motion-time-units"
      value={frames ? 'frames' : 'ms'} options={[
        { value: 'ms', label: text.milliseconds },
        { value: 'frames', label: text.frames + ` · ${fps} fps` },
      ]}
      onChange={next => {
        if (frames !== (next === 'frames')) setSpacing(0)
        setFrames(next === 'frames')
      }} />
    <AppSelect ariaLabel={text.grid} triggerTestId="motion-time-grid"
      value={String(spacing)} options={[
        { value: '0', label: text.off },
        ...(frames ? [1, 2, 5, 10] : [10, 50, 100, 250, 500]).map(value => ({
          value: String(value), label: text.prefix + value + (frames ? 'f' : 'ms'),
        })),
      ]} onChange={next => setSpacing(Number(next))} />
  </div>
  return { timeAt, text, label, controls, style, increment, frames }
}
