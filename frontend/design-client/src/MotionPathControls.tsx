import { changeMotion, motionReadOnly } from './motion-editing'
import { useEffect, useState } from 'react'
import type { AnimationClip, Easing } from './animation'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { drawOnPath, recordPathTrim, samplePathTrim, supportsDrawOn, supportsPathTrim } from './motion-tracks'

export function MotionPathControls({ editor, clip, nodeId, time, easing }: {
  editor: Editor; clip: AnimationClip; nodeId: string; time: number; easing: Easing
}) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const track = clip.motion?.pathTrims?.find(candidate => candidate.nodeId === nodeId)
  const sampled = samplePathTrim(track, time)
  const [start, setStart] = useState(() => Math.round(sampled[0] * 10000) / 100)
  const [end, setEnd] = useState(() => Math.round(sampled[1] * 10000) / 100)
  useEffect(() => {
    const [nextStart, nextEnd] = samplePathTrim(track, time)
    setStart(Math.round(nextStart * 10000) / 100)
    setEnd(Math.round(nextEnd * 10000) / 100)
  }, [track, time])
  const node = editor.state.doc.nodes[nodeId]
  const keyTrack = clip.tracks.find(candidate => candidate.nodeId === nodeId)
  if (!supportsPathTrim(node, keyTrack)) return null
  const locked = motionReadOnly(editor, clip.pageId) || isEffectivelyLocked(editor.state.doc, nodeId, editor.parentMap(editor.state.doc))
  const changes = (kind: 'start' | 'end' | 'draw') => {
    if (locked) return
    changeMotion(editor, clip.pageId, en ? 'Edit path trim' : '编辑路径修剪', draft => {
      const target = draft.animations?.find(value => value.id === clip.id)
      if (!target || target.pageId !== editor.state.page || !draft.nodes[nodeId]) throw Error('Motion target changed')
      if (kind === 'draw') drawOnPath(draft, target, nodeId, easing)
      else recordPathTrim(draft, target, nodeId, kind, (kind === 'start' ? start : end) / 100, time, easing)
    })
  }
  return <fieldset className="motion-extension" data-testid="motion-path-trim" disabled={locked}>
    <legend>{en ? 'Path trim' : '路径修剪'}</legend>
    {supportsDrawOn(node) && <button type="button" onClick={() => changes('draw')}>{en ? 'Draw on' : '绘制路径'}</button>}
    <label>{en ? 'Start (%)' : '起点 (%)'} <input type="number" name="motion-trim-start" min={0} max={100} value={start}
      onChange={event => { if (Number.isFinite(event.target.valueAsNumber)) setStart(event.target.valueAsNumber) }} /></label>
    <button type="button" onClick={() => changes('start')}>{en ? 'Record start' : '记录起点'}</button>
    <label>{en ? 'End (%)' : '终点 (%)'} <input type="number" name="motion-trim-end" min={0} max={100} value={end}
      onChange={event => { if (Number.isFinite(event.target.valueAsNumber)) setEnd(event.target.valueAsNumber) }} /></label>
    <button type="button" onClick={() => changes('end')}>{en ? 'Record end' : '记录终点'}</button>
    {track && <button type="button" onClick={() => {
      if (locked) return
      changeMotion(editor, clip.pageId, en ? 'Remove path trim' : '移除路径修剪', draft => {
        if (isEffectivelyLocked(draft, nodeId)) throw Error('动画图层已锁定，请先解锁')
        const motion = draft.animations?.find(value => value.id === clip.id)?.motion
        if (motion) motion.pathTrims = motion.pathTrims?.filter(candidate => candidate.nodeId !== nodeId)
      })
    }}>{en ? 'Remove trim' : '移除修剪'}</button>}
  </fieldset>
}
