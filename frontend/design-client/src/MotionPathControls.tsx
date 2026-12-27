import { changeMotion, motionReadOnly } from './motion-editing'
import { useEffect, useState } from 'react'
import type { AnimationClip, Easing } from './animation'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { drawOnPath, recordPathTrim, samplePathTrim, supportsDrawOn, supportsPathTrim } from './motion-tracks'

function clampTrimPercent(value: number) {
  return Math.max(0, Math.min(100, value))
}

function formatTrimPercent(ratio: number) {
  return String(Math.round(clampTrimPercent(ratio * 100) * 100) / 100)
}

export function MotionPathControls({ editor, clip, nodeId, time, easing }: {
  editor: Editor; clip: AnimationClip; nodeId: string; time: number; easing: Easing
}) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const editorReadOnly = useEditorReadOnly(editor)
  const panel = useEditorPanelSlice(editor, state => ({ doc: state.doc, page: state.page }))
  const track = clip.motion?.pathTrims?.find(candidate => candidate.nodeId === nodeId)
  const sampled = samplePathTrim(track, time)
  const [startText, setStartText] = useState(() => formatTrimPercent(sampled[0]))
  const [endText, setEndText] = useState(() => formatTrimPercent(sampled[1]))
  useEffect(() => {
    const [nextStart, nextEnd] = samplePathTrim(track, time)
    setStartText(formatTrimPercent(nextStart))
    setEndText(formatTrimPercent(nextEnd))
  }, [track, time, nodeId, clip.id])
  const node = panel.doc.nodes[nodeId]
  const keyTrack = clip.tracks.find(candidate => candidate.nodeId === nodeId)
  if (!supportsPathTrim(node, keyTrack)) return null
  const locked = editorReadOnly || motionReadOnly(editor, clip.pageId, panel.doc) ||
    isEffectivelyLocked(panel.doc, nodeId, editor.parentMap(panel.doc))
  const parsePercent = (raw: string, fallbackRatio: number) => {
    const trimmed = raw.trim()
    if (!trimmed) return clampTrimPercent(Math.round(fallbackRatio * 10000) / 100)
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? clampTrimPercent(parsed) : clampTrimPercent(Math.round(fallbackRatio * 10000) / 100)
  }
  const updateDraft = (raw: string, setText: (next: string) => void) => {
    if (raw.trim() === '') {
      setText('')
      return
    }
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) {
      const clamped = clampTrimPercent(parsed)
      setText(clamped === parsed ? raw : String(clamped))
      return
    }
    setText(raw)
  }
  const changes = (kind: 'start' | 'end' | 'draw') => {
    if (locked) return
    const percent = kind === 'start'
      ? parsePercent(startText, sampled[0])
      : kind === 'end'
        ? parsePercent(endText, sampled[1])
        : 0
    if (kind === 'start') setStartText(String(percent))
    else if (kind === 'end') setEndText(String(percent))
    changeMotion(editor, clip.pageId, en ? 'Edit path trim' : '编辑路径修剪', draft => {
      const target = draft.animations?.find(value => value.id === clip.id)
      if (!target || target.pageId !== editor.state.page || !draft.nodes[nodeId]) throw Error('Motion target changed')
      if (kind === 'draw') drawOnPath(draft, target, nodeId, easing)
      else recordPathTrim(draft, target, nodeId, kind, percent / 100, time, easing)
    })
  }
  return <fieldset className="motion-extension" data-testid="motion-path-trim" disabled={locked}>
    <legend>{en ? 'Path trim' : '路径修剪'}</legend>
    {supportsDrawOn(node) && <button type="button" onClick={() => changes('draw')}>{en ? 'Draw on' : '绘制路径'}</button>}
    <label>{en ? 'Start (%)' : '起点 (%)'} <input type="number" name="motion-trim-start" min={0} max={100} value={startText}
      onChange={event => updateDraft(event.currentTarget.value, setStartText)}
      onBlur={() => setStartText(String(parsePercent(startText, sampled[0])))} /></label>
    <button type="button" onClick={() => changes('start')}>{en ? 'Record start' : '记录起点'}</button>
    <label>{en ? 'End (%)' : '终点 (%)'} <input type="number" name="motion-trim-end" min={0} max={100} value={endText}
      onChange={event => updateDraft(event.currentTarget.value, setEndText)}
      onBlur={() => setEndText(String(parsePercent(endText, sampled[1])))} /></label>
    <button type="button" onClick={() => changes('end')}>{en ? 'Record end' : '记录终点'}</button>
    {track && <button type="button" onClick={() => {
      if (locked) return
      changeMotion(editor, clip.pageId, en ? 'Remove path trim' : '移除路径修剪', draft => {
        if (isEffectivelyLocked(draft, nodeId)) {
          throw Error(en ? 'Animation layer is locked. Unlock it first.' : '动画图层已锁定，请先解锁')
        }
        const motion = draft.animations?.find(value => value.id === clip.id)?.motion
        if (motion) motion.pathTrims = motion.pathTrims?.filter(candidate => candidate.nodeId !== nodeId)
      })
    }}>{en ? 'Remove trim' : '移除修剪'}</button>}
  </fieldset>
}
